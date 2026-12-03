//! 双向云备份同步核心引擎（功能设计 §4.4、架构 §6.2 / §6.3）：
//!
//! 1. **非正文无冲突自动合并**：`_trash/` 按 `trashId` 并集、`_meta/snapshots/` 按 `snapId` 并集、
//!    `_meta/daily_stats.json` 按 `date -> deviceId` 分桶并集、`_meta/book.json` 按 `docId` 并集；
//! 2. **移动识别前置折叠**：通过 `docId` 映射与 `SHA-256` 识别卷章批量重排/跨卷移动，
//!    在云端或本地执行两段式防撞搬迁，百章改序零假缺失；
//! 3. **三向哈希状态机**：区分「两边一致」「仅本地改（增量推送）」「仅云端改（确认/自动拉取）」
//!    「双端分叉（拦截并推送冲突 Diff）」与「单端意外缺失（拒绝静默删除）」。

use std::collections::{BTreeMap, HashMap, HashSet};
use std::fs;
use std::path::Path;
use std::sync::Arc;
use std::time::UNIX_EPOCH;

use chrono::{Local, TimeZone};

use crate::book::meta::{
    BookLayout, BookMeta, ASSISTANT_DIR_NAME, BOOK_FILE_NAME, DAILY_STATS_FILE_NAME,
    DRAFTS_DIR_NAME, META_DIR_NAME, SNAPSHOTS_DIR_NAME, TRASH_DIR_NAME,
};
use crate::book::trash::TrashEntry;
use crate::book::tree::{split_order_prefix, BookTreeStore};
use crate::config::workspace::{workspace_state_path, WorkspaceState};
use crate::doc::content_sha256;
use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::{atomic_write, rename_path_robust};
use crate::fs::echo_guard::EchoGuard;
use crate::fs::encoding::{decode_bytes, normalize_newlines};
use crate::snapshot::{create_snapshot, diff_texts, SnapshotKind};
use crate::stats::{count_text_words, DailyStats};
use crate::sync::ledger::{BaselineEntry, SyncBaseline, SyncLogLevel, SyncQueue};
use crate::sync::merge::{merge_book_meta, merge_daily_stats};
use crate::sync::target::{
    execute_two_phase_file_moves, resolve_safe_rel_path, scan_workspace_manifest, RemoteEntryMeta,
    SyncEntryKind, SyncTarget,
};
use crate::sync::types::{
    AppliedCloudDoc, CloudUpdateItem, MissingItem, MissingKind, SyncConflictItem, SyncOverview,
    SyncRunOptions, SyncStatusKind,
};

#[derive(Debug, Clone)]
pub(crate) struct DocLoc {
    pub doc_id: String,
    pub rel_path: String,
    pub title: String,
    pub location_label: String,
    pub updated_at: i64,
}

#[derive(Debug, Clone)]
pub(crate) struct BookIndex {
    pub folder: String,
    pub meta: BookMeta,
    pub docs_by_id: HashMap<String, DocLoc>,
    pub docs_by_rel: HashMap<String, DocLoc>,
}

impl BookIndex {
    pub fn from_meta(folder: &str, meta: BookMeta) -> Self {
        let mut docs_by_id = HashMap::new();
        let mut docs_by_rel = HashMap::new();
        for d in &meta.drafts {
            let rel = format!("{folder}/{DRAFTS_DIR_NAME}/{}", d.file_name);
            let loc = DocLoc {
                doc_id: d.doc_id.clone(),
                rel_path: rel.clone(),
                title: d.title.clone(),
                location_label: "灵感与草稿箱".to_string(),
                updated_at: d.updated_at,
            };
            docs_by_id.insert(d.doc_id.clone(), loc.clone());
            docs_by_rel.insert(rel, loc);
        }
        for v in &meta.volumes {
            for c in &v.chapters {
                let rel = format!("{folder}/{}/{}", v.folder_name, c.file_name);
                let loc = DocLoc {
                    doc_id: c.doc_id.clone(),
                    rel_path: rel.clone(),
                    title: c.title.clone(),
                    location_label: v.title.clone(),
                    updated_at: c.updated_at,
                };
                docs_by_id.insert(c.doc_id.clone(), loc.clone());
                docs_by_rel.insert(rel, loc);
            }
        }
        Self {
            folder: folder.to_string(),
            meta,
            docs_by_id,
            docs_by_rel,
        }
    }
}

/// 快路径增量推送：仅检查并推送 `PendingSet` / `intentional_deletes` 涉及的作品，不拉取无关作品。
pub fn push_pending_fast(
    workspace_root: &Path,
    target: &dyn SyncTarget,
    echo_guard: &Arc<EchoGuard>,
    device_id: &str,
    now_ms: i64,
) -> Result<SyncOverview> {
    let queue_path = SyncQueue::path_for(workspace_root);
    let queue = SyncQueue::load_or_default(&queue_path)?;
    if queue.pending_paths.is_empty()
        && queue.intentional_deletes.is_empty()
        && queue.intentional_deleted_books.is_empty()
    {
        return build_cached_overview(workspace_root, None);
    }
    run_sync_with_target(
        workspace_root,
        target,
        echo_guard,
        device_id,
        SyncRunOptions {
            force_hash_check: false,
            apply_clean_cloud_updates: false,
            push_only: true,
        },
        now_ms,
    )
}

/// 构造当前仅基于本地状态文件的轻量概览（无外部云目录 I/O）。
pub fn build_cached_overview(
    workspace_root: &Path,
    message_override: Option<String>,
) -> Result<SyncOverview> {
    let ws_state = WorkspaceState::load_or_default(&workspace_state_path(workspace_root))?;
    let queue = SyncQueue::load_or_default(&SyncQueue::path_for(workspace_root))?;
    let baseline = SyncBaseline::load_or_default(&SyncBaseline::path_for(workspace_root))?;
    let Some(sync_cfg) = ws_state.sync_target else {
        return Ok(SyncOverview::unlinked(queue.logs));
    };
    let pending_push = queue.pending_paths.len() + queue.intentional_deletes.len();
    let state = if pending_push > 0 {
        SyncStatusKind::PendingPush
    } else {
        SyncStatusKind::Connected
    };
    Ok(SyncOverview {
        state,
        cloud_path: Some(sync_cfg.path),
        check_on_open: sync_cfg.check_on_open,
        auto_pull_clean_updates: sync_cfg.auto_pull_clean_updates,
        last_synced_at: baseline.last_synced_at,
        pending_push_count: pending_push,
        pending_pull_count: 0,
        conflict_count: 0,
        missing_count: 0,
        message: message_override,
        pending_updates: Vec::new(),
        missing_items: Vec::new(),
        conflicts: Vec::new(),
        logs: queue.logs,
        auto_applied_updates: Vec::new(),
        workspace_changed: false,
    })
}

/// 执行一次完整的三向同步检查与增量同步。
pub fn run_sync_with_target(
    workspace_root: &Path,
    target: &dyn SyncTarget,
    echo_guard: &Arc<EchoGuard>,
    device_id: &str,
    options: SyncRunOptions,
    now_ms: i64,
) -> Result<SyncOverview> {
    let ws_state = WorkspaceState::load_or_default(&workspace_state_path(workspace_root))?;
    let queue_path = SyncQueue::path_for(workspace_root);
    let baseline_path = SyncBaseline::path_for(workspace_root);
    let mut queue = SyncQueue::load_or_default(&queue_path)?;
    let mut baseline = SyncBaseline::load_or_default(&baseline_path)?;

    let Some(sync_cfg) = ws_state.sync_target.clone() else {
        return Ok(SyncOverview::unlinked(queue.logs));
    };

    let auto_pull = options.apply_clean_cloud_updates || sync_cfg.auto_pull_clean_updates;
    let writable = target.probe_writable().unwrap_or(false);
    if !writable {
        let pending_push = queue.pending_paths.len() + queue.intentional_deletes.len();
        let reason = if pending_push > 0 {
            format!("本地有 {pending_push} 处修改尚未备份，云目录当前不可写入")
        } else {
            "云备份目录当前不可访问或不可写入".to_string()
        };
        queue.push_log(now_ms, SyncLogLevel::Warning, format!("同步暂停：{reason}"));
        let _ = queue.save(&queue_path);
        return Ok(SyncOverview {
            state: SyncStatusKind::PendingOffline,
            cloud_path: Some(sync_cfg.path),
            check_on_open: sync_cfg.check_on_open,
            auto_pull_clean_updates: sync_cfg.auto_pull_clean_updates,
            last_synced_at: baseline.last_synced_at,
            pending_push_count: pending_push,
            pending_pull_count: 0,
            conflict_count: 0,
            missing_count: 0,
            message: Some(reason),
            pending_updates: Vec::new(),
            missing_items: Vec::new(),
            conflicts: Vec::new(),
            logs: queue.logs,
            auto_applied_updates: Vec::new(),
            workspace_changed: false,
        });
    }

    let mut local_manifest = scan_workspace_manifest(workspace_root)?;
    let mut cloud_manifest = target.list_manifest()?;

    let mut local_books = load_local_books(workspace_root, &local_manifest);
    let mut cloud_books = load_cloud_books(target, &cloud_manifest);

    let mut workspace_changed = false;
    let mut pushed_count = 0usize;
    let mut pulled_count = 0usize;
    let mut pending_updates: Vec<CloudUpdateItem> = Vec::new();
    let mut missing_items: Vec<MissingItem> = Vec::new();
    let mut conflicts: Vec<SyncConflictItem> = Vec::new();
    let mut auto_applied_updates: Vec<AppliedCloudDoc> = Vec::new();

    // 1. 同步“软件内显式删除整个作品”至云端。
    let deleted_books: Vec<String> = queue.intentional_deleted_books.iter().cloned().collect();
    for book_id in deleted_books {
        if let Some(cloud_idx) = cloud_books.get(&book_id).cloned() {
            // 若云端自上次同步后毫无变化，同步删除；若云端有改动则保留缺失确认防止误删。
            target.delete_book_dir(&cloud_idx.folder)?;
            baseline.remove_book_prefix(&cloud_idx.folder);
            cloud_books.remove(&book_id);
        }
        queue.intentional_deleted_books.remove(&book_id);
    }

    // 2. 处理仅在单端存在的作品（新建作品推上云 / 云端新作品拉到本地）。
    let local_book_ids: Vec<String> = local_books.keys().cloned().collect();
    for book_id in &local_book_ids {
        if cloud_books.contains_key(book_id) {
            continue;
        }
        let Some(local_idx) = local_books.get(book_id).cloned() else {
            continue;
        };
        let was_in_base = baseline
            .entries
            .values()
            .any(|b| b.book_id.as_deref() == Some(book_id.as_str()));
        if !was_in_base {
            // 新作品整本推上云。
            for item in local_manifest
                .iter()
                .filter(|e| e.rel_path.starts_with(&format!("{}/", local_idx.folder)))
            {
                let bytes = read_local_bytes(workspace_root, &item.rel_path)?;
                let hash = content_sha256(&bytes);
                target.write_atomic(&item.rel_path, &bytes)?;
                let cloud_mtime = target_mtime_for(target, &item.rel_path).unwrap_or(now_ms);
                let doc_id = local_idx
                    .docs_by_rel
                    .get(&item.rel_path)
                    .map(|d| d.doc_id.clone());
                baseline.entries.insert(
                    item.rel_path.clone(),
                    BaselineEntry {
                        doc_id,
                        book_id: Some(book_id.clone()),
                        content_hash: hash,
                        size: item.size,
                        local_mtime_ms: item.mtime_ms,
                        cloud_mtime_ms: cloud_mtime,
                    },
                );
                queue.pending_paths.remove(&item.rel_path);
                pushed_count += 1;
            }
        } else {
            // 曾同步过的整部作品在云端全部消失 → 逐文档报 CloudMissing，绝不静默删书。
            for doc in local_idx.docs_by_id.values() {
                missing_items.push(MissingItem {
                    kind: MissingKind::CloudMissing,
                    rel_path: doc.rel_path.clone(),
                    book_id: book_id.clone(),
                    book_title: local_idx.meta.title.clone(),
                    doc_id: Some(doc.doc_id.clone()),
                    title: doc.title.clone(),
                    location_label: doc.location_label.clone(),
                });
            }
        }
    }

    let cloud_book_ids: Vec<String> = cloud_books.keys().cloned().collect();
    for book_id in &cloud_book_ids {
        if local_books.contains_key(book_id) {
            continue;
        }
        let Some(cloud_idx) = cloud_books.get(book_id).cloned() else {
            continue;
        };
        let was_in_base = baseline
            .entries
            .values()
            .any(|b| b.book_id.as_deref() == Some(book_id.as_str()));
        if !was_in_base && !options.push_only {
            // 另一台设备新建的作品：无本地同名文件夹冲突时拉取到本地。
            let dest_dir = workspace_root.join(&cloud_idx.folder);
            if !dest_dir.exists() {
                for item in cloud_manifest
                    .iter()
                    .filter(|e| e.rel_path.starts_with(&format!("{}/", cloud_idx.folder)))
                {
                    let bytes = target.read_bytes(&item.rel_path)?;
                    let hash = content_sha256(&bytes);
                    let abs = resolve_safe_rel_path(workspace_root, &item.rel_path)?;
                    echo_guard.record_write(&abs, &hash);
                    atomic_write(&abs, &bytes)?;
                    let local_mtime = local_mtime_for(&abs).unwrap_or(now_ms);
                    let doc_id = cloud_idx
                        .docs_by_rel
                        .get(&item.rel_path)
                        .map(|d| d.doc_id.clone());
                    baseline.entries.insert(
                        item.rel_path.clone(),
                        BaselineEntry {
                            doc_id,
                            book_id: Some(book_id.clone()),
                            content_hash: hash,
                            size: item.size,
                            local_mtime_ms: local_mtime,
                            cloud_mtime_ms: item.mtime_ms,
                        },
                    );
                    pulled_count += 1;
                }
                workspace_changed = true;
            }
        } else if was_in_base && !options.push_only {
            // 曾同步过的整部作品本地消失 → 逐文档报 LocalMissing，绝不静默删云端备份。
            for doc in cloud_idx.docs_by_id.values() {
                missing_items.push(MissingItem {
                    kind: MissingKind::LocalMissing,
                    rel_path: doc.rel_path.clone(),
                    book_id: book_id.clone(),
                    book_title: cloud_idx.meta.title.clone(),
                    doc_id: Some(doc.doc_id.clone()),
                    title: doc.title.clone(),
                    location_label: doc.location_label.clone(),
                });
            }
        }
    }

    // 3. 处理双端均存在的作品（先对齐因作品改名造成的文件夹名称变化，再分阶段同步）。
    let common_book_ids: Vec<String> = local_books
        .keys()
        .filter(|id| cloud_books.contains_key(*id))
        .cloned()
        .collect();

    for book_id in common_book_ids {
        let mut local_idx = local_books[&book_id].clone();
        let mut cloud_idx = cloud_books[&book_id].clone();

        // 若作品仅在某端改名（文件夹名不同），按较新的 updatedAt 对齐两侧文件夹名。
        if local_idx.folder != cloud_idx.folder {
            if local_idx.meta.updated_at >= cloud_idx.meta.updated_at {
                let old_prefix = format!("{}/", cloud_idx.folder);
                let new_prefix = format!("{}/", local_idx.folder);
                let moves: Vec<(String, String)> = cloud_manifest
                    .iter()
                    .filter(|e| e.rel_path.starts_with(&old_prefix))
                    .map(|e| {
                        (
                            e.rel_path.clone(),
                            format!("{new_prefix}{}", &e.rel_path[old_prefix.len()..]),
                        )
                    })
                    .collect();
                if !moves.is_empty() {
                    target.batch_move_entries(&moves)?;
                    let _ = target.delete_book_dir(&cloud_idx.folder);
                    rewrite_baseline_prefix(&mut baseline, &old_prefix, &new_prefix);
                    cloud_manifest = target.list_manifest()?;
                    cloud_books = load_cloud_books(target, &cloud_manifest);
                    if let Some(updated) = cloud_books.get(&book_id) {
                        cloud_idx = updated.clone();
                    }
                }
            } else if !options.push_only {
                let from_dir = workspace_root.join(&local_idx.folder);
                let to_dir = workspace_root.join(&cloud_idx.folder);
                if from_dir.is_dir() && !to_dir.exists() {
                    echo_guard.record_path_op(&from_dir);
                    echo_guard.record_path_op(&to_dir);
                    rename_path_robust(&from_dir, &to_dir)?;
                    let old_prefix = format!("{}/", local_idx.folder);
                    let new_prefix = format!("{}/", cloud_idx.folder);
                    rewrite_baseline_prefix(&mut baseline, &old_prefix, &new_prefix);
                    local_manifest = scan_workspace_manifest(workspace_root)?;
                    local_books = load_local_books(workspace_root, &local_manifest);
                    if let Some(updated) = local_books.get(&book_id) {
                        local_idx = updated.clone();
                    }
                    workspace_changed = true;
                }
            }
        }

        let book_folder = local_idx.folder.clone();
        let book_prefix = format!("{book_folder}/");

        // `push_only` 且该书既无 PendingSet 也无删除标记时，直接跳过，避免不必要扫描。
        if options.push_only
            && !queue
                .pending_paths
                .iter()
                .any(|p| p.starts_with(&book_prefix))
            && !queue
                .intentional_deletes
                .iter()
                .any(|p| p.starts_with(&book_prefix))
        {
            continue;
        }

        let mut local_map: HashMap<String, RemoteEntryMeta> = HashMap::new();
        for e in local_manifest
            .iter()
            .filter(|e| e.rel_path.starts_with(&book_prefix))
        {
            local_map.insert(e.rel_path.clone(), e.clone());
        }
        let mut cloud_map: HashMap<String, RemoteEntryMeta> = HashMap::new();
        for e in cloud_manifest
            .iter()
            .filter(|e| e.rel_path.starts_with(&book_prefix))
        {
            cloud_map.insert(e.rel_path.clone(), e.clone());
        }

        let phase_b_before = (pushed_count, pulled_count, workspace_changed);

        // --- Phase B1: 回收站 `_trash/` 按 trashId 幂等并集 ---
        let (local_trash_docs, cloud_trash_docs) = sync_trash_dir(
            workspace_root,
            target,
            echo_guard,
            &book_id,
            &book_folder,
            &local_map,
            &cloud_map,
            &mut baseline,
            &mut queue,
            options,
            now_ms,
            &mut pushed_count,
            &mut pulled_count,
            &mut workspace_changed,
        )?;

        // --- Phase B2: 快照 `_meta/snapshots/` 按 snapId 幂等并集 ---
        sync_snapshots_dir(
            workspace_root,
            target,
            echo_guard,
            &book_id,
            &book_prefix,
            &local_map,
            &cloud_map,
            &mut baseline,
            &mut queue,
            options,
            now_ms,
            &mut pushed_count,
            &mut pulled_count,
        )?;

        // --- Phase B3: 每日统计 `_meta/daily_stats.json` 按设备桶自动无损合并 ---
        sync_daily_stats_file(
            workspace_root,
            target,
            echo_guard,
            &book_id,
            &book_folder,
            &local_map,
            &cloud_map,
            &mut baseline,
            &mut queue,
            options,
            now_ms,
            &mut pushed_count,
            &mut pulled_count,
        )?;

        // --- Phase B4: `_worldbook/**` 设定台数据双向同步（含直删传播与双端分叉冲突保护） ---
        sync_worldbook_dir(
            workspace_root,
            target,
            echo_guard,
            &book_id,
            &local_idx.meta.title,
            &book_prefix,
            &local_map,
            &cloud_map,
            &mut baseline,
            &mut queue,
            options,
            now_ms,
            &mut pushed_count,
            &mut pulled_count,
            &mut conflicts,
            &mut workspace_changed,
        )?;

        // --- Phase B5: `_journal/**` 手账元数据双向同步（含直删传播与双端分叉冲突保护） ---
        sync_journal_dir(
            workspace_root,
            target,
            echo_guard,
            &book_id,
            &local_idx.meta.title,
            &book_prefix,
            &local_map,
            &cloud_map,
            &mut baseline,
            &mut queue,
            options,
            now_ms,
            &mut pushed_count,
            &mut pulled_count,
            &mut conflicts,
            &mut workspace_changed,
        )?;

        // 仅当 Phase B 确实改动过本地或云端条目时，才重扫清单供后续移动与三向对比。
        if (pushed_count, pulled_count, workspace_changed) != phase_b_before {
            local_manifest = scan_workspace_manifest(workspace_root)?;
            cloud_manifest = target.list_manifest()?;
            local_map.clear();
            for e in local_manifest
                .iter()
                .filter(|e| e.rel_path.starts_with(&book_prefix))
            {
                local_map.insert(e.rel_path.clone(), e.clone());
            }
            cloud_map.clear();
            for e in cloud_manifest
                .iter()
                .filter(|e| e.rel_path.starts_with(&book_prefix))
            {
                cloud_map.insert(e.rel_path.clone(), e.clone());
            }
        }

        // --- Phase C: 带 docId + SHA-256 移动识别前置折叠 ---
        let mut cloud_moves: Vec<(String, String)> = Vec::new();
        let mut local_moves: Vec<(String, String)> = Vec::new();
        let mut moved_doc_ids: HashSet<String> = HashSet::new();

        for (doc_id, l_loc) in &local_idx.docs_by_id {
            let Some(c_loc) = cloud_idx.docs_by_id.get(doc_id) else {
                continue;
            };
            let Some((base_path, base_entry)) = baseline.find_by_doc_id(doc_id) else {
                continue;
            };
            if l_loc.rel_path == c_loc.rel_path {
                continue;
            }
            let c_meta = cloud_map.get(&c_loc.rel_path);
            let l_meta = local_map.get(&l_loc.rel_path);
            let c_hash = c_meta.and_then(|m| {
                cloud_hash_prescreen(
                    target,
                    &c_loc.rel_path,
                    m,
                    &baseline,
                    options.force_hash_check,
                )
                .ok()
            });
            let l_hash = l_meta.and_then(|m| {
                local_hash_prescreen(
                    workspace_root,
                    &l_loc.rel_path,
                    m,
                    &baseline,
                    &queue.pending_paths,
                    options.force_hash_check,
                )
                .ok()
            });

            if l_loc.rel_path != base_path
                && c_loc.rel_path == base_path
                && c_hash.as_deref() == Some(base_entry.content_hash.as_str())
            {
                // 本地重排/改名/跨卷移动，云端未动 → 云端执行两段式防撞移动。
                cloud_moves.push((c_loc.rel_path.clone(), l_loc.rel_path.clone()));
                moved_doc_ids.insert(doc_id.clone());
            } else if !options.push_only
                && c_loc.rel_path != base_path
                && l_loc.rel_path == base_path
                && l_hash.as_deref() == Some(base_entry.content_hash.as_str())
            {
                // 云端重排/改名/跨卷移动，本地未动 → 本地执行两段式防撞移动。
                local_moves.push((l_loc.rel_path.clone(), c_loc.rel_path.clone()));
                moved_doc_ids.insert(doc_id.clone());
            }
        }

        if !cloud_moves.is_empty() {
            target.batch_move_entries(&cloud_moves)?;
            for (from, to) in &cloud_moves {
                if let Some(mut entry) = baseline.entries.remove(from) {
                    if let Ok(mtime) = target_mtime_for(target, to) {
                        entry.cloud_mtime_ms = mtime;
                    }
                    baseline.entries.insert(to.clone(), entry);
                }
                queue.pending_paths.remove(from);
            }
            // 清理云端因跨卷/卷重命名留下的空卷目录。
            for vol in &cloud_idx.meta.volumes {
                let rel_dir = format!("{book_folder}/{}", vol.folder_name);
                if !local_idx
                    .meta
                    .volumes
                    .iter()
                    .any(|lv| lv.folder_name == vol.folder_name)
                {
                    let _ = target.remove_empty_dir(&rel_dir);
                }
            }
            pushed_count += cloud_moves.len();
            cloud_manifest = target.list_manifest()?;
            cloud_map.clear();
            for e in cloud_manifest
                .iter()
                .filter(|e| e.rel_path.starts_with(&book_prefix))
            {
                cloud_map.insert(e.rel_path.clone(), e.clone());
            }
        }

        if !local_moves.is_empty() {
            let echo_paths: Vec<_> = local_moves
                .iter()
                .flat_map(|(f, t)| [workspace_root.join(f), workspace_root.join(t)])
                .collect();
            echo_guard.record_path_ops(echo_paths);
            execute_two_phase_file_moves(workspace_root, &local_moves)?;
            for (from, to) in &local_moves {
                if let Some(mut entry) = baseline.entries.remove(from) {
                    if let Ok(abs) = resolve_safe_rel_path(workspace_root, to) {
                        entry.local_mtime_ms = local_mtime_for(&abs).unwrap_or(now_ms);
                    }
                    baseline.entries.insert(to.clone(), entry);
                }
            }
            workspace_changed = true;
            pulled_count += local_moves.len();
            local_manifest = scan_workspace_manifest(workspace_root)?;
            local_map.clear();
            for e in local_manifest
                .iter()
                .filter(|e| e.rel_path.starts_with(&book_prefix))
            {
                local_map.insert(e.rel_path.clone(), e.clone());
            }
        }

        // --- Phase D: `.txt` 正文三向哈希裁决 ---
        let mut all_txt_paths: BTreeMap<String, ()> = BTreeMap::new();
        for (rel, m) in &local_map {
            if m.kind == SyncEntryKind::ContentTxt {
                all_txt_paths.insert(rel.clone(), ());
            }
        }
        for (rel, m) in &cloud_map {
            if m.kind == SyncEntryKind::ContentTxt {
                all_txt_paths.insert(rel.clone(), ());
            }
        }
        for (rel, b) in &baseline.entries {
            if rel.starts_with(&book_prefix) && is_content_txt_rel(rel) && b.book_id.is_some() {
                all_txt_paths.insert(rel.clone(), ());
            }
        }

        let mut excluded_from_merge: HashSet<String> = HashSet::new();
        excluded_from_merge.extend(local_trash_docs.iter().cloned());
        excluded_from_merge.extend(cloud_trash_docs.iter().cloned());
        excluded_from_merge.extend(queue.intentional_deleted_doc_ids.iter().cloned());

        let mut prefer_local_meta_docs: HashSet<String> = HashSet::new();

        for rel_path in all_txt_paths.keys() {
            let l_meta = local_map.get(rel_path);
            let c_meta = cloud_map.get(rel_path);
            let b_entry = baseline.entries.get(rel_path).cloned();

            let doc_id = local_idx
                .docs_by_rel
                .get(rel_path)
                .map(|d| d.doc_id.clone())
                .or_else(|| {
                    cloud_idx
                        .docs_by_rel
                        .get(rel_path)
                        .map(|d| d.doc_id.clone())
                })
                .or_else(|| b_entry.as_ref().and_then(|b| b.doc_id.clone()));

            let l_hash = match l_meta {
                Some(m) => Some(local_hash_prescreen(
                    workspace_root,
                    rel_path,
                    m,
                    &baseline,
                    &queue.pending_paths,
                    options.force_hash_check,
                )?),
                None => None,
            };
            let c_hash = match c_meta {
                Some(m) => Some(cloud_hash_prescreen(
                    target,
                    rel_path,
                    m,
                    &baseline,
                    options.force_hash_check,
                )?),
                None => None,
            };
            let b_hash = b_entry.as_ref().map(|b| b.content_hash.as_str());

            match (l_hash.as_deref(), c_hash.as_deref(), b_hash) {
                (Some(lh), Some(ch), _) if lh == ch => {
                    // 双端一致（含双方离线做出完全一致的修改）。
                    let lm = l_meta.map(|m| m.mtime_ms).unwrap_or(now_ms);
                    let cm = c_meta.map(|m| m.mtime_ms).unwrap_or(now_ms);
                    let size = l_meta.map(|m| m.size).unwrap_or(0);
                    baseline.entries.insert(
                        rel_path.clone(),
                        BaselineEntry {
                            doc_id,
                            book_id: Some(book_id.clone()),
                            content_hash: lh.to_string(),
                            size,
                            local_mtime_ms: lm,
                            cloud_mtime_ms: cm,
                        },
                    );
                    queue.pending_paths.remove(rel_path);
                }
                (Some(lh), Some(ch), Some(bh)) if lh != bh && ch == bh => {
                    // 仅本地改，云端未动 → 推送上云。
                    let bytes = read_local_bytes(workspace_root, rel_path)?;
                    target.write_atomic(rel_path, &bytes)?;
                    let cm = target_mtime_for(target, rel_path).unwrap_or(now_ms);
                    baseline.entries.insert(
                        rel_path.clone(),
                        BaselineEntry {
                            doc_id,
                            book_id: Some(book_id.clone()),
                            content_hash: lh.to_string(),
                            size: bytes.len() as u64,
                            local_mtime_ms: l_meta.map(|m| m.mtime_ms).unwrap_or(now_ms),
                            cloud_mtime_ms: cm,
                        },
                    );
                    queue.pending_paths.remove(rel_path);
                    pushed_count += 1;
                }
                (Some(lh), None, None) => {
                    // 本地新增正文 → 推上云。
                    let bytes = read_local_bytes(workspace_root, rel_path)?;
                    target.write_atomic(rel_path, &bytes)?;
                    let cm = target_mtime_for(target, rel_path).unwrap_or(now_ms);
                    baseline.entries.insert(
                        rel_path.clone(),
                        BaselineEntry {
                            doc_id,
                            book_id: Some(book_id.clone()),
                            content_hash: lh.to_string(),
                            size: bytes.len() as u64,
                            local_mtime_ms: l_meta.map(|m| m.mtime_ms).unwrap_or(now_ms),
                            cloud_mtime_ms: cm,
                        },
                    );
                    queue.pending_paths.remove(rel_path);
                    pushed_count += 1;
                }
                (Some(lh), Some(ch), Some(bh)) if lh == bh && ch != bh => {
                    // 仅云端有更新（本地自上次同步后未改动）。
                    if options.push_only {
                        continue;
                    }
                    let cloud_bytes = target.read_bytes(rel_path)?;
                    let (decoded, _) = decode_bytes(&cloud_bytes);
                    let cloud_text = normalize_newlines(&decoded);
                    let stats = count_text_words(&cloud_text);
                    if auto_pull {
                        if let Some(ref did) = doc_id {
                            let local_bytes = read_local_bytes(workspace_root, rel_path)?;
                            let (local_dec, _) = decode_bytes(&local_bytes);
                            let local_text = normalize_newlines(&local_dec);
                            let _ = create_snapshot(
                                workspace_root,
                                &book_id,
                                did,
                                &local_text,
                                SnapshotKind::PreCloudUpdate,
                                "云端更新前本地留存",
                                device_id,
                                now_ms,
                            );
                        }
                        let abs = resolve_safe_rel_path(workspace_root, rel_path)?;
                        let norm_bytes = cloud_text.as_bytes();
                        let new_hash = content_sha256(norm_bytes);
                        echo_guard.record_write(&abs, &new_hash);
                        atomic_write(&abs, norm_bytes)?;
                        baseline.entries.insert(
                            rel_path.clone(),
                            BaselineEntry {
                                doc_id: doc_id.clone(),
                                book_id: Some(book_id.clone()),
                                content_hash: new_hash.clone(),
                                size: norm_bytes.len() as u64,
                                local_mtime_ms: local_mtime_for(&abs).unwrap_or(now_ms),
                                cloud_mtime_ms: c_meta.map(|m| m.mtime_ms).unwrap_or(now_ms),
                            },
                        );
                        if let Some(did) = doc_id {
                            auto_applied_updates.push(AppliedCloudDoc {
                                book_id: book_id.clone(),
                                doc_id: did,
                                rel_path: rel_path.clone(),
                                content: cloud_text,
                                content_hash: new_hash,
                                word_count: stats.effective,
                                cjk_count: stats.cjk,
                            });
                        }
                        pulled_count += 1;
                        workspace_changed = true;
                    } else {
                        if let Some(ref did) = doc_id {
                            prefer_local_meta_docs.insert(did.clone());
                        }
                        let (title, loc_label) = describe_doc_location(
                            &local_idx,
                            &cloud_idx,
                            doc_id.as_deref(),
                            rel_path,
                        );
                        pending_updates.push(CloudUpdateItem {
                            rel_path: rel_path.clone(),
                            book_id: book_id.clone(),
                            book_title: local_idx.meta.title.clone(),
                            doc_id,
                            title,
                            location_label: loc_label,
                            cloud_mtime_ms: c_meta.map(|m| m.mtime_ms).unwrap_or(now_ms),
                            word_count: Some(stats.effective),
                            content_hash: ch.to_string(),
                        });
                    }
                }
                (None, Some(ch), None) => {
                    // 仅云端新增且基线无此文件 → 常规新增直接拉取建立基线，不打扰用户。
                    if options.push_only {
                        continue;
                    }
                    let cloud_bytes = target.read_bytes(rel_path)?;
                    let abs = resolve_safe_rel_path(workspace_root, rel_path)?;
                    echo_guard.record_write(&abs, ch);
                    atomic_write(&abs, &cloud_bytes)?;
                    baseline.entries.insert(
                        rel_path.clone(),
                        BaselineEntry {
                            doc_id,
                            book_id: Some(book_id.clone()),
                            content_hash: ch.to_string(),
                            size: cloud_bytes.len() as u64,
                            local_mtime_ms: local_mtime_for(&abs).unwrap_or(now_ms),
                            cloud_mtime_ms: c_meta.map(|m| m.mtime_ms).unwrap_or(now_ms),
                        },
                    );
                    pulled_count += 1;
                    workspace_changed = true;
                }
                (Some(_), Some(_), _) => {
                    // 双方各自修改（L!=B, C!=B, L!=C）或无基线时两端内容不同 → 冲突仲裁！
                    let local_bytes = read_local_bytes(workspace_root, rel_path)?;
                    let cloud_bytes = target.read_bytes(rel_path)?;
                    let local_text = normalize_newlines(&decode_bytes(&local_bytes).0);
                    let cloud_text = normalize_newlines(&decode_bytes(&cloud_bytes).0);
                    if local_text == cloud_text {
                        // 仅换行符差异：无需弹窗，直接对齐基线。
                        continue;
                    }
                    let did = doc_id.unwrap_or_else(|| rel_path.clone());
                    prefer_local_meta_docs.insert(did.clone());
                    let (title, loc_label) =
                        describe_doc_location(&local_idx, &cloud_idx, Some(&did), rel_path);
                    let local_updated = local_idx
                        .docs_by_id
                        .get(&did)
                        .map(|d| d.updated_at)
                        .or_else(|| l_meta.map(|m| m.mtime_ms))
                        .unwrap_or(now_ms);
                    let cloud_updated = cloud_idx
                        .docs_by_id
                        .get(&did)
                        .map(|d| d.updated_at)
                        .or_else(|| c_meta.map(|m| m.mtime_ms))
                        .unwrap_or(now_ms);
                    let diff = diff_texts(&local_text, &cloud_text);
                    conflicts.push(SyncConflictItem {
                        conflict_id: rel_path.clone(),
                        rel_path: rel_path.clone(),
                        book_id: book_id.clone(),
                        book_title: local_idx.meta.title.clone(),
                        doc_id: did,
                        title,
                        location_label: loc_label,
                        local_content: local_text,
                        cloud_content: cloud_text,
                        local_updated_at: local_updated,
                        cloud_updated_at: cloud_updated,
                        diff,
                    });
                }
                (Some(_), None, Some(_)) => {
                    // 云端缺少而本地存在：若确认是对方软删除且本地未改，同步删除本地正文；否则报 CloudMissing。
                    let is_cloud_trashed = doc_id
                        .as_ref()
                        .is_some_and(|id| cloud_trash_docs.contains(id));
                    if is_cloud_trashed && l_hash.as_deref() == b_hash && !options.push_only {
                        let abs = resolve_safe_rel_path(workspace_root, rel_path)?;
                        echo_guard.record_path_op(&abs);
                        let _ = fs::remove_file(&abs);
                        baseline.entries.remove(rel_path);
                        workspace_changed = true;
                    } else {
                        let (title, loc_label) = describe_doc_location(
                            &local_idx,
                            &cloud_idx,
                            doc_id.as_deref(),
                            rel_path,
                        );
                        missing_items.push(MissingItem {
                            kind: MissingKind::CloudMissing,
                            rel_path: rel_path.clone(),
                            book_id: book_id.clone(),
                            book_title: local_idx.meta.title.clone(),
                            doc_id,
                            title,
                            location_label: loc_label,
                        });
                    }
                }
                (None, Some(ch), Some(bh)) => {
                    // 本地缺少而云端存在：若本地主动软删/彻底删除且云端未改，推删除上云；否则报 LocalMissing。
                    let intentional = queue.intentional_deletes.contains(rel_path)
                        || doc_id
                            .as_ref()
                            .is_some_and(|id| queue.intentional_deleted_doc_ids.contains(id));
                    if intentional && ch == bh {
                        target.delete_entry(rel_path)?;
                        baseline.entries.remove(rel_path);
                        queue.intentional_deletes.remove(rel_path);
                        if let Some(ref did) = doc_id {
                            queue.intentional_deleted_doc_ids.remove(did);
                        }
                        pushed_count += 1;
                    } else if !options.push_only {
                        let (title, loc_label) = describe_doc_location(
                            &local_idx,
                            &cloud_idx,
                            doc_id.as_deref(),
                            rel_path,
                        );
                        missing_items.push(MissingItem {
                            kind: MissingKind::LocalMissing,
                            rel_path: rel_path.clone(),
                            book_id: book_id.clone(),
                            book_title: cloud_idx.meta.title.clone(),
                            doc_id,
                            title,
                            location_label: loc_label,
                        });
                    }
                }
                (None, None, Some(_)) => {
                    baseline.entries.remove(rel_path);
                    queue.intentional_deletes.remove(rel_path);
                }
                (None, None, None) => {}
            }
        }

        // --- Phase E: 合并并校准 `_meta/book.json` ---
        let book_meta_rel = format!("{book_folder}/{META_DIR_NAME}/{BOOK_FILE_NAME}");
        let local_book_fresh = BookMeta::load(
            &workspace_root
                .join(&book_folder)
                .join(META_DIR_NAME)
                .join(BOOK_FILE_NAME),
        )
        .unwrap_or_else(|_| local_idx.meta.clone());
        let cloud_book_fresh = target
            .read_bytes(&book_meta_rel)
            .ok()
            .and_then(|b| serde_json::from_slice::<BookMeta>(&b).ok())
            .unwrap_or_else(|| cloud_idx.meta.clone());

        let mut merged_meta = merge_book_meta(
            &local_book_fresh,
            &cloud_book_fresh,
            &excluded_from_merge,
            &prefer_local_meta_docs,
        );
        // 用磁盘真实 `.txt` 校准：若某章节因冲突或缺失被人为保留/删除，确保 book.json 与各自磁盘自洽。
        if merged_meta != local_book_fresh {
            let local_book_path = workspace_root
                .join(&book_folder)
                .join(META_DIR_NAME)
                .join(BOOK_FILE_NAME);
            echo_guard.record_path_op(&local_book_path);
            let mut store =
                BookTreeStore::open_with_echo(workspace_root, &book_id, echo_guard.clone())?;
            store.meta = merged_meta.clone();
            let _ = store.load_tree(now_ms, false);
            calibrate_meta_word_counts(workspace_root, &book_folder, &mut store.meta);
            store.save(now_ms)?;
            merged_meta = store.meta;
            workspace_changed = true;
        }
        // 只在云端没有被搁置冲突/待确认缺失阻止时写回 merged book.json。
        let has_book_missing_or_conflict = conflicts.iter().any(|c| c.book_id == book_id)
            || missing_items.iter().any(|m| m.book_id == book_id);
        if !has_book_missing_or_conflict {
            let cloud_bytes = serde_json::to_vec_pretty(&merged_meta)
                .map_err(|e| MewseError::internal_io(format!("序列化作品元数据失败：{e}")))?;
            let cloud_hash = content_sha256(&cloud_bytes);
            let existing_cloud_hash = cloud_map.get(&book_meta_rel).and_then(|m| {
                cloud_hash_prescreen(target, &book_meta_rel, m, &baseline, true).ok()
            });
            if existing_cloud_hash.as_deref() != Some(cloud_hash.as_str()) {
                target.write_atomic(&book_meta_rel, &cloud_bytes)?;
                pushed_count += 1;
            }
            let local_meta_abs = workspace_root
                .join(&book_folder)
                .join(META_DIR_NAME)
                .join(BOOK_FILE_NAME);
            let local_meta_bytes =
                fs::read(&local_meta_abs).unwrap_or_else(|_| cloud_bytes.clone());
            baseline.entries.insert(
                book_meta_rel,
                BaselineEntry {
                    doc_id: None,
                    book_id: Some(book_id.clone()),
                    content_hash: content_sha256(&local_meta_bytes),
                    size: local_meta_bytes.len() as u64,
                    local_mtime_ms: local_mtime_for(&local_meta_abs).unwrap_or(now_ms),
                    cloud_mtime_ms: target_mtime_for(
                        target,
                        &format!("{book_folder}/{META_DIR_NAME}/{BOOK_FILE_NAME}"),
                    )
                    .unwrap_or(now_ms),
                },
            );
        }
        queue
            .pending_paths
            .remove(&format!("{book_folder}/{META_DIR_NAME}/{BOOK_FILE_NAME}"));
    }

    // 4. 书库级 `_assistant/**`（V2 阶段三写作辅助：锦囊与描法词典）双向增量同步。
    sync_workspace_assistant_dir(
        workspace_root,
        target,
        echo_guard,
        &local_manifest,
        &cloud_manifest,
        &mut baseline,
        &mut queue,
        options,
        now_ms,
        &mut pushed_count,
        &mut pulled_count,
        &mut conflicts,
        &mut workspace_changed,
    )?;

    baseline.last_synced_at = Some(now_ms);
    baseline.save(&baseline_path)?;

    if pushed_count > 0 || pulled_count > 0 {
        let mut parts = Vec::new();
        if pushed_count > 0 {
            parts.push(format!("已备份推送 {pushed_count} 项"));
        }
        if pulled_count > 0 {
            parts.push(format!("已拉取更新 {pulled_count} 项"));
        }
        queue.push_log(now_ms, SyncLogLevel::Success, parts.join("，"));
    } else if !conflicts.is_empty() {
        queue.push_log(
            now_ms,
            SyncLogLevel::Warning,
            format!("检测到 {} 处双端版本冲突，等待处理", conflicts.len()),
        );
    } else if !pending_updates.is_empty() {
        queue.push_log(
            now_ms,
            SyncLogLevel::Info,
            format!("发现云端有 {} 个更新待确认", pending_updates.len()),
        );
    } else if !missing_items.is_empty() {
        queue.push_log(
            now_ms,
            SyncLogLevel::Warning,
            format!("发现 {} 处单端缺失，等待确认", missing_items.len()),
        );
    } else if !options.push_only {
        queue.push_log(now_ms, SyncLogLevel::Info, "云端检查完成：本地与云目录一致");
    }

    queue.save(&queue_path)?;

    let pending_push_count = queue.pending_paths.len() + queue.intentional_deletes.len();
    let pending_pull_count = pending_updates.len();
    let conflict_count = conflicts.len();
    let missing_count = missing_items.len();

    let (state, message) = if conflict_count > 0 {
        (
            SyncStatusKind::Conflict,
            Some(format!("检测到 {conflict_count} 处版本冲突，点击处理")),
        )
    } else if missing_count > 0 {
        (
            SyncStatusKind::PendingPull,
            Some(format!("发现 {missing_count} 处文件缺失，需要确认")),
        )
    } else if pending_pull_count > 0 {
        (
            SyncStatusKind::PendingPull,
            Some(format!("云端有 {pending_pull_count} 个文件较新，点击查看")),
        )
    } else if pending_push_count > 0 {
        (
            SyncStatusKind::PendingPush,
            Some(format!("有 {pending_push_count} 个本地修改等待备份")),
        )
    } else {
        (
            SyncStatusKind::Connected,
            Some("已连接到云端，本地修改将自动备份".to_string()),
        )
    };

    Ok(SyncOverview {
        state,
        cloud_path: Some(sync_cfg.path),
        check_on_open: sync_cfg.check_on_open,
        auto_pull_clean_updates: sync_cfg.auto_pull_clean_updates,
        last_synced_at: baseline.last_synced_at,
        pending_push_count,
        pending_pull_count,
        conflict_count,
        missing_count,
        message,
        pending_updates,
        missing_items,
        conflicts,
        logs: queue.logs,
        auto_applied_updates,
        workspace_changed,
    })
}

/* ============================== 子模块同步逻辑 ============================== */

#[allow(clippy::too_many_arguments)]
fn sync_trash_dir(
    workspace_root: &Path,
    target: &dyn SyncTarget,
    echo_guard: &Arc<EchoGuard>,
    book_id: &str,
    book_folder: &str,
    local_map: &HashMap<String, RemoteEntryMeta>,
    cloud_map: &HashMap<String, RemoteEntryMeta>,
    baseline: &mut SyncBaseline,
    queue: &mut SyncQueue,
    options: SyncRunOptions,
    now_ms: i64,
    pushed: &mut usize,
    pulled: &mut usize,
    workspace_changed: &mut bool,
) -> Result<(HashSet<String>, HashSet<String>)> {
    let trash_prefix = format!("{book_folder}/{TRASH_DIR_NAME}/");
    let mut all_paths: HashSet<String> = HashSet::new();
    for k in local_map.keys() {
        if k.starts_with(&trash_prefix) {
            all_paths.insert(k.clone());
        }
    }
    for k in cloud_map.keys() {
        if k.starts_with(&trash_prefix) {
            all_paths.insert(k.clone());
        }
    }
    for k in baseline.entries.keys() {
        if k.starts_with(&trash_prefix) {
            all_paths.insert(k.clone());
        }
    }

    // 排序保证先同步负载文件再同步 trash.json 提交标记。
    let mut ordered: Vec<String> = all_paths.into_iter().collect();
    ordered.sort_by(|a, b| {
        let a_meta = a.ends_with("/trash.json") as u8;
        let b_meta = b.ends_with("/trash.json") as u8;
        a_meta.cmp(&b_meta).then(a.cmp(b))
    });

    for rel in &ordered {
        let in_l = local_map.contains_key(rel);
        let in_c = cloud_map.contains_key(rel);
        let in_b = baseline.entries.contains_key(rel);
        match (in_l, in_c, in_b) {
            (true, false, false) => {
                let bytes = read_local_bytes(workspace_root, rel)?;
                let hash = content_sha256(&bytes);
                target.write_atomic(rel, &bytes)?;
                baseline.entries.insert(
                    rel.clone(),
                    BaselineEntry {
                        doc_id: None,
                        book_id: Some(book_id.to_string()),
                        content_hash: hash,
                        size: bytes.len() as u64,
                        local_mtime_ms: local_map[rel].mtime_ms,
                        cloud_mtime_ms: target_mtime_for(target, rel).unwrap_or(now_ms),
                    },
                );
                queue.pending_paths.remove(rel);
                *pushed += 1;
            }
            (false, true, false) => {
                if options.push_only {
                    continue;
                }
                let bytes = target.read_bytes(rel)?;
                let hash = content_sha256(&bytes);
                let abs = resolve_safe_rel_path(workspace_root, rel)?;
                echo_guard.record_write(&abs, &hash);
                atomic_write(&abs, &bytes)?;
                baseline.entries.insert(
                    rel.clone(),
                    BaselineEntry {
                        doc_id: None,
                        book_id: Some(book_id.to_string()),
                        content_hash: hash,
                        size: bytes.len() as u64,
                        local_mtime_ms: local_mtime_for(&abs).unwrap_or(now_ms),
                        cloud_mtime_ms: cloud_map[rel].mtime_ms,
                    },
                );
                *pulled += 1;
                *workspace_changed = true;
            }
            (false, true, true) => {
                // 本地已恢复或彻底删除。
                target.delete_entry(rel)?;
                baseline.entries.remove(rel);
                queue.intentional_deletes.remove(rel);
                *pushed += 1;
            }
            (true, false, true) => {
                if options.push_only {
                    continue;
                }
                // 另一端已恢复或彻底删除。
                let abs = resolve_safe_rel_path(workspace_root, rel)?;
                echo_guard.record_path_op(&abs);
                let _ = fs::remove_file(&abs);
                if let Some(parent) = abs.parent() {
                    if fs::read_dir(parent)
                        .map(|mut it| it.next().is_none())
                        .unwrap_or(false)
                    {
                        let _ = fs::remove_dir(parent);
                    }
                }
                baseline.entries.remove(rel);
                *pulled += 1;
                *workspace_changed = true;
            }
            (false, false, true) => {
                baseline.entries.remove(rel);
                queue.intentional_deletes.remove(rel);
            }
            (true, true, _) => {
                if !in_b {
                    let bytes = read_local_bytes(workspace_root, rel)?;
                    baseline.entries.insert(
                        rel.clone(),
                        BaselineEntry {
                            doc_id: None,
                            book_id: Some(book_id.to_string()),
                            content_hash: content_sha256(&bytes),
                            size: bytes.len() as u64,
                            local_mtime_ms: local_map[rel].mtime_ms,
                            cloud_mtime_ms: cloud_map[rel].mtime_ms,
                        },
                    );
                }
                queue.pending_paths.remove(rel);
            }
            (false, false, false) => {}
        }
    }

    let local_doc_ids = collect_trashed_doc_ids_local(workspace_root, book_folder);
    let cloud_doc_ids = collect_trashed_doc_ids_cloud(target, &trash_prefix, cloud_map);
    Ok((local_doc_ids, cloud_doc_ids))
}

#[allow(clippy::too_many_arguments)]
fn sync_snapshots_dir(
    workspace_root: &Path,
    target: &dyn SyncTarget,
    echo_guard: &Arc<EchoGuard>,
    book_id: &str,
    book_prefix: &str,
    local_map: &HashMap<String, RemoteEntryMeta>,
    cloud_map: &HashMap<String, RemoteEntryMeta>,
    baseline: &mut SyncBaseline,
    queue: &mut SyncQueue,
    options: SyncRunOptions,
    now_ms: i64,
    pushed: &mut usize,
    pulled: &mut usize,
) -> Result<()> {
    let snap_marker = format!("{book_prefix}{META_DIR_NAME}/{SNAPSHOTS_DIR_NAME}/");
    let mut all_paths: Vec<String> = local_map
        .keys()
        .chain(cloud_map.keys())
        .filter(|k| k.starts_with(&snap_marker))
        .cloned()
        .collect();
    all_paths.sort();
    all_paths.dedup();
    // 严格先写 .txt 再写 .json 提交标记。
    all_paths.sort_by(|a, b| {
        let a_meta = a.ends_with(".json") as u8;
        let b_meta = b.ends_with(".json") as u8;
        a_meta.cmp(&b_meta).then(a.cmp(b))
    });

    for rel in all_paths {
        let l_meta = local_map.get(&rel);
        let c_meta = cloud_map.get(&rel);
        match (l_meta, c_meta) {
            (Some(lm), None) => {
                let bytes = read_local_bytes(workspace_root, &rel)?;
                let hash = content_sha256(&bytes);
                target.write_atomic(&rel, &bytes)?;
                baseline.entries.insert(
                    rel.clone(),
                    BaselineEntry {
                        doc_id: None,
                        book_id: Some(book_id.to_string()),
                        content_hash: hash,
                        size: lm.size,
                        local_mtime_ms: lm.mtime_ms,
                        cloud_mtime_ms: target_mtime_for(target, &rel).unwrap_or(now_ms),
                    },
                );
                queue.pending_paths.remove(&rel);
                *pushed += 1;
            }
            (None, Some(cm)) => {
                if options.push_only {
                    continue;
                }
                let bytes = target.read_bytes(&rel)?;
                let hash = content_sha256(&bytes);
                let abs = resolve_safe_rel_path(workspace_root, &rel)?;
                echo_guard.record_write(&abs, &hash);
                atomic_write(&abs, &bytes)?;
                baseline.entries.insert(
                    rel.clone(),
                    BaselineEntry {
                        doc_id: None,
                        book_id: Some(book_id.to_string()),
                        content_hash: hash,
                        size: cm.size,
                        local_mtime_ms: local_mtime_for(&abs).unwrap_or(now_ms),
                        cloud_mtime_ms: cm.mtime_ms,
                    },
                );
                *pulled += 1;
            }
            (Some(lm), Some(cm)) => {
                let lh = local_hash_prescreen(
                    workspace_root,
                    &rel,
                    lm,
                    baseline,
                    &queue.pending_paths,
                    options.force_hash_check,
                )?;
                let ch =
                    cloud_hash_prescreen(target, &rel, cm, baseline, options.force_hash_check)?;
                if lh != ch {
                    // 按日滚动自动快照若同日两端有更新，取 mtime 较新者覆盖较旧者，不弹冲突。
                    if lm.mtime_ms >= cm.mtime_ms {
                        let bytes = read_local_bytes(workspace_root, &rel)?;
                        target.write_atomic(&rel, &bytes)?;
                        *pushed += 1;
                    } else if !options.push_only {
                        let bytes = target.read_bytes(&rel)?;
                        let abs = resolve_safe_rel_path(workspace_root, &rel)?;
                        echo_guard.record_write(&abs, &ch);
                        atomic_write(&abs, &bytes)?;
                        *pulled += 1;
                    }
                }
                queue.pending_paths.remove(&rel);
                baseline.entries.insert(
                    rel,
                    BaselineEntry {
                        doc_id: None,
                        book_id: Some(book_id.to_string()),
                        content_hash: if lm.mtime_ms >= cm.mtime_ms { lh } else { ch },
                        size: lm.size.max(cm.size),
                        local_mtime_ms: lm.mtime_ms,
                        cloud_mtime_ms: cm.mtime_ms,
                    },
                );
            }
            (None, None) => {}
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn sync_daily_stats_file(
    workspace_root: &Path,
    target: &dyn SyncTarget,
    echo_guard: &Arc<EchoGuard>,
    book_id: &str,
    book_folder: &str,
    local_map: &HashMap<String, RemoteEntryMeta>,
    cloud_map: &HashMap<String, RemoteEntryMeta>,
    baseline: &mut SyncBaseline,
    queue: &mut SyncQueue,
    options: SyncRunOptions,
    now_ms: i64,
    pushed: &mut usize,
    pulled: &mut usize,
) -> Result<()> {
    let rel = format!("{book_folder}/{META_DIR_NAME}/{DAILY_STATS_FILE_NAME}");
    let l_meta = local_map.get(&rel);
    let c_meta = cloud_map.get(&rel);
    if l_meta.is_none() && c_meta.is_none() {
        return Ok(());
    }
    let l_bytes = if l_meta.is_some() {
        Some(read_local_bytes(workspace_root, &rel)?)
    } else {
        None
    };
    let c_bytes = if c_meta.is_some() {
        target.read_bytes(&rel).ok()
    } else {
        None
    };

    if let (Some(lb), Some(cb)) = (&l_bytes, &c_bytes) {
        if lb == cb {
            queue.pending_paths.remove(&rel);
            baseline.entries.insert(
                rel,
                BaselineEntry {
                    doc_id: None,
                    book_id: Some(book_id.to_string()),
                    content_hash: content_sha256(lb),
                    size: lb.len() as u64,
                    local_mtime_ms: l_meta.map(|m| m.mtime_ms).unwrap_or(now_ms),
                    cloud_mtime_ms: c_meta.map(|m| m.mtime_ms).unwrap_or(now_ms),
                },
            );
            return Ok(());
        }
    }

    let local_stats = l_bytes
        .as_deref()
        .and_then(|b| serde_json::from_slice::<DailyStats>(b).ok())
        .unwrap_or_default();
    let cloud_stats = c_bytes
        .as_deref()
        .and_then(|b| serde_json::from_slice::<DailyStats>(b).ok())
        .unwrap_or_default();

    let merged = merge_daily_stats(&local_stats, &cloud_stats);
    let merged_bytes = serde_json::to_vec_pretty(&merged)
        .map_err(|e| MewseError::internal_io(format!("序列化合并统计失败：{e}")))?;
    let merged_hash = content_sha256(&merged_bytes);

    if merged != local_stats && !options.push_only {
        let abs = resolve_safe_rel_path(workspace_root, &rel)?;
        echo_guard.record_write(&abs, &merged_hash);
        atomic_write(&abs, &merged_bytes)?;
        *pulled += 1;
    }
    if merged != cloud_stats || c_bytes.is_none() {
        target.write_atomic(&rel, &merged_bytes)?;
        *pushed += 1;
    }
    queue.pending_paths.remove(&rel);
    let abs = resolve_safe_rel_path(workspace_root, &rel)?;
    baseline.entries.insert(
        rel.clone(),
        BaselineEntry {
            doc_id: None,
            book_id: Some(book_id.to_string()),
            content_hash: merged_hash,
            size: merged_bytes.len() as u64,
            local_mtime_ms: local_mtime_for(&abs).unwrap_or(now_ms),
            cloud_mtime_ms: target_mtime_for(target, &rel).unwrap_or(now_ms),
        },
    );
    Ok(())
}

#[allow(clippy::too_many_arguments)]
fn sync_worldbook_dir(
    workspace_root: &Path,
    target: &dyn SyncTarget,
    echo_guard: &Arc<EchoGuard>,
    book_id: &str,
    book_title: &str,
    book_prefix: &str,
    local_map: &HashMap<String, RemoteEntryMeta>,
    cloud_map: &HashMap<String, RemoteEntryMeta>,
    baseline: &mut SyncBaseline,
    queue: &mut SyncQueue,
    options: SyncRunOptions,
    now_ms: i64,
    pushed: &mut usize,
    pulled: &mut usize,
    conflicts: &mut Vec<SyncConflictItem>,
    workspace_changed: &mut bool,
) -> Result<()> {
    sync_metadata_dir(
        workspace_root,
        target,
        echo_guard,
        book_id,
        book_title,
        book_prefix,
        local_map,
        cloud_map,
        baseline,
        queue,
        options,
        now_ms,
        pushed,
        pulled,
        conflicts,
        workspace_changed,
        SyncEntryKind::Worldbook,
        crate::book::meta::WORLDBOOK_DIR_NAME,
        "设定台",
        friendly_worldbook_label,
    )
}

/// Phase B5：`_journal/**` 手账元数据双向同步。
///
/// 复用与 `_worldbook/**` 完全一致的三向哈希状态机：双端一致即校准基线、
/// 单端改动增量推送/拉取、单端缺失传播直删、双端分叉则生成冲突项
/// 并由 [`crate::sync::resolve`] 将未采纳一方备份至 `_meta/journal_conflicts/`。
#[allow(clippy::too_many_arguments)]
fn sync_journal_dir(
    workspace_root: &Path,
    target: &dyn SyncTarget,
    echo_guard: &Arc<EchoGuard>,
    book_id: &str,
    book_title: &str,
    book_prefix: &str,
    local_map: &HashMap<String, RemoteEntryMeta>,
    cloud_map: &HashMap<String, RemoteEntryMeta>,
    baseline: &mut SyncBaseline,
    queue: &mut SyncQueue,
    options: SyncRunOptions,
    now_ms: i64,
    pushed: &mut usize,
    pulled: &mut usize,
    conflicts: &mut Vec<SyncConflictItem>,
    workspace_changed: &mut bool,
) -> Result<()> {
    sync_metadata_dir(
        workspace_root,
        target,
        echo_guard,
        book_id,
        book_title,
        book_prefix,
        local_map,
        cloud_map,
        baseline,
        queue,
        options,
        now_ms,
        pushed,
        pulled,
        conflicts,
        workspace_changed,
        SyncEntryKind::Journal,
        crate::book::meta::JOURNAL_DIR_NAME,
        "手账",
        friendly_journal_label,
    )
}

/// 作品级元数据目录（`_worldbook/`、`_journal/`）通用的三向哈希同步实现。
#[allow(clippy::too_many_arguments)]
fn sync_metadata_dir(
    workspace_root: &Path,
    target: &dyn SyncTarget,
    echo_guard: &Arc<EchoGuard>,
    book_id: &str,
    book_title: &str,
    book_prefix: &str,
    local_map: &HashMap<String, RemoteEntryMeta>,
    cloud_map: &HashMap<String, RemoteEntryMeta>,
    baseline: &mut SyncBaseline,
    queue: &mut SyncQueue,
    options: SyncRunOptions,
    now_ms: i64,
    pushed: &mut usize,
    pulled: &mut usize,
    conflicts: &mut Vec<SyncConflictItem>,
    workspace_changed: &mut bool,
    kind: SyncEntryKind,
    dir_name: &str,
    location_label: &str,
    label_of: fn(&str) -> String,
) -> Result<()> {
    use crate::sync::target::classify_sync_path;

    let dir_marker = format!("/{dir_name}/");
    let mut paths: Vec<String> = local_map
        .values()
        .chain(cloud_map.values())
        .filter(|e| e.kind == kind)
        .map(|e| e.rel_path.clone())
        .collect();
    for rel in baseline.entries.keys() {
        if rel.starts_with(book_prefix)
            && rel.contains(&dir_marker)
            && classify_sync_path(rel) == Some(kind)
        {
            paths.push(rel.clone());
        }
    }
    paths.sort();
    paths.dedup();

    for rel in paths {
        let l_meta = local_map.get(&rel);
        let c_meta = cloud_map.get(&rel);
        let b_entry = baseline.entries.get(&rel).cloned();
        let b_hash = b_entry.as_ref().map(|b| b.content_hash.as_str());

        match (l_meta, c_meta) {
            (Some(lm), None) => {
                let lh = local_hash_prescreen(
                    workspace_root,
                    &rel,
                    lm,
                    baseline,
                    &queue.pending_paths,
                    options.force_hash_check,
                )?;
                if let Some(bh) = b_hash {
                    if lh == bh && !options.push_only {
                        // 对端已直删且本地自基线未改：同步删除本地设定文件。
                        let abs = resolve_safe_rel_path(workspace_root, &rel)?;
                        echo_guard.record_path_op(&abs);
                        let _ = fs::remove_file(&abs);
                        baseline.entries.remove(&rel);
                        queue.pending_paths.remove(&rel);
                        *pulled += 1;
                        *workspace_changed = true;
                        continue;
                    }
                }
                let bytes = read_local_bytes(workspace_root, &rel)?;
                let hash = content_sha256(&bytes);
                target.write_atomic(&rel, &bytes)?;
                baseline.entries.insert(
                    rel.clone(),
                    BaselineEntry {
                        doc_id: None,
                        book_id: Some(book_id.to_string()),
                        content_hash: hash,
                        size: lm.size,
                        local_mtime_ms: lm.mtime_ms,
                        cloud_mtime_ms: target_mtime_for(target, &rel).unwrap_or(now_ms),
                    },
                );
                queue.pending_paths.remove(&rel);
                *pushed += 1;
            }
            (None, Some(cm)) => {
                let ch =
                    cloud_hash_prescreen(target, &rel, cm, baseline, options.force_hash_check)?;
                let intentional = queue.intentional_deletes.contains(&rel);
                if intentional && b_hash.map_or(true, |bh| ch == bh) {
                    // 本地已直删且云端未改：传播删除至云端。
                    target.delete_entry(&rel)?;
                    baseline.entries.remove(&rel);
                    queue.intentional_deletes.remove(&rel);
                    *pushed += 1;
                    continue;
                }
                if options.push_only {
                    continue;
                }
                let bytes = target.read_bytes(&rel)?;
                let hash = content_sha256(&bytes);
                let abs = resolve_safe_rel_path(workspace_root, &rel)?;
                echo_guard.record_write(&abs, &hash);
                atomic_write(&abs, &bytes)?;
                baseline.entries.insert(
                    rel.clone(),
                    BaselineEntry {
                        doc_id: None,
                        book_id: Some(book_id.to_string()),
                        content_hash: hash,
                        size: cm.size,
                        local_mtime_ms: local_mtime_for(&abs).unwrap_or(now_ms),
                        cloud_mtime_ms: cm.mtime_ms,
                    },
                );
                queue.intentional_deletes.remove(&rel);
                *pulled += 1;
                *workspace_changed = true;
            }
            (Some(lm), Some(cm)) => {
                let lh = local_hash_prescreen(
                    workspace_root,
                    &rel,
                    lm,
                    baseline,
                    &queue.pending_paths,
                    options.force_hash_check,
                )?;
                let ch =
                    cloud_hash_prescreen(target, &rel, cm, baseline, options.force_hash_check)?;
                if lh == ch {
                    baseline.entries.insert(
                        rel.clone(),
                        BaselineEntry {
                            doc_id: None,
                            book_id: Some(book_id.to_string()),
                            content_hash: lh,
                            size: lm.size,
                            local_mtime_ms: lm.mtime_ms,
                            cloud_mtime_ms: cm.mtime_ms,
                        },
                    );
                    queue.pending_paths.remove(&rel);
                } else if b_hash.is_some_and(|bh| lh != bh && ch == bh) {
                    // 仅本地改，云端未动 → 推送上云。
                    let bytes = read_local_bytes(workspace_root, &rel)?;
                    target.write_atomic(&rel, &bytes)?;
                    baseline.entries.insert(
                        rel.clone(),
                        BaselineEntry {
                            doc_id: None,
                            book_id: Some(book_id.to_string()),
                            content_hash: lh,
                            size: lm.size,
                            local_mtime_ms: lm.mtime_ms,
                            cloud_mtime_ms: target_mtime_for(target, &rel).unwrap_or(now_ms),
                        },
                    );
                    queue.pending_paths.remove(&rel);
                    *pushed += 1;
                } else if b_hash.is_some_and(|bh| lh == bh && ch != bh) {
                    // 仅云端改，本地未动 → 原子拉取本地（非正文设定文件直接刷新）。
                    if options.push_only {
                        continue;
                    }
                    let bytes = target.read_bytes(&rel)?;
                    let abs = resolve_safe_rel_path(workspace_root, &rel)?;
                    echo_guard.record_write(&abs, &ch);
                    atomic_write(&abs, &bytes)?;
                    baseline.entries.insert(
                        rel.clone(),
                        BaselineEntry {
                            doc_id: None,
                            book_id: Some(book_id.to_string()),
                            content_hash: ch,
                            size: cm.size,
                            local_mtime_ms: local_mtime_for(&abs).unwrap_or(now_ms),
                            cloud_mtime_ms: cm.mtime_ms,
                        },
                    );
                    queue.pending_paths.remove(&rel);
                    *pulled += 1;
                    *workspace_changed = true;
                } else {
                    // 双端均已修改（或无基线且双端不一致）：拒绝静默覆盖，生成冲突项交由用户裁决。
                    let local_bytes = read_local_bytes(workspace_root, &rel)?;
                    let cloud_bytes = target.read_bytes(&rel)?;
                    let local_text = normalize_newlines(&decode_bytes(&local_bytes).0);
                    let cloud_text = normalize_newlines(&decode_bytes(&cloud_bytes).0);
                    if local_text == cloud_text {
                        baseline.entries.insert(
                            rel.clone(),
                            BaselineEntry {
                                doc_id: None,
                                book_id: Some(book_id.to_string()),
                                content_hash: lh,
                                size: lm.size,
                                local_mtime_ms: lm.mtime_ms,
                                cloud_mtime_ms: cm.mtime_ms,
                            },
                        );
                        queue.pending_paths.remove(&rel);
                        continue;
                    }
                    let diff = diff_texts(&local_text, &cloud_text);
                    conflicts.push(SyncConflictItem {
                        conflict_id: rel.clone(),
                        rel_path: rel.clone(),
                        book_id: book_id.to_string(),
                        book_title: book_title.to_string(),
                        doc_id: if kind == SyncEntryKind::Journal {
                            format!("journal:{rel}")
                        } else {
                            format!("worldbook:{rel}")
                        },
                        title: label_of(&rel),
                        location_label: location_label.to_string(),
                        local_content: local_text,
                        cloud_content: cloud_text,
                        local_updated_at: lm.mtime_ms,
                        cloud_updated_at: cm.mtime_ms,
                        diff,
                    });
                }
            }
            (None, None) => {
                baseline.entries.remove(&rel);
                queue.intentional_deletes.remove(&rel);
            }
        }
    }
    Ok(())
}

fn friendly_worldbook_label(rel: &str) -> String {
    let tail = rel
        .split_once(&format!("/{}/", crate::book::meta::WORLDBOOK_DIR_NAME))
        .map(|(_, s)| s)
        .unwrap_or(rel);
    match tail {
        "world/categories.json" => "世界书分类".to_string(),
        "characters/graph.json" => "人物关系网".to_string(),
        "plot/master_outline.md" => "全书总纲".to_string(),
        "plot/beats.json" => "自由剧情节点".to_string(),
        "plot/timelines.json" => "多时间轴".to_string(),
        other if other.starts_with("world/entries/") => {
            format!(
                "世界书词条 ({})",
                other.trim_start_matches("world/entries/")
            )
        }
        other if other.starts_with("characters/items/") => {
            format!(
                "人物卡档案 ({})",
                other.trim_start_matches("characters/items/")
            )
        }
        other => format!("设定文件 ({other})"),
    }
}

/// 手账元数据文件的可读标签（冲突仲裁与同步日志展示用）。
fn friendly_journal_label(rel: &str) -> String {
    let tail = rel
        .split_once(&format!("/{}/", crate::book::meta::JOURNAL_DIR_NAME))
        .map(|(_, s)| s)
        .unwrap_or(rel);
    match tail {
        "annotations.json" => "全书批注台账".to_string(),
        "foreshadows.json" => "全书伏笔台账".to_string(),
        "notes.json" => "灵感速记".to_string(),
        "check_prefs.json" => "体检忽略词表".to_string(),
        other if other.starts_with("chapters/") => format!(
            "章节手账 ({})",
            other
                .trim_start_matches("chapters/")
                .trim_end_matches(".json")
        ),
        other => format!("手账文件 ({other})"),
    }
}

/// 书库级写作辅助文件的可读标签（冲突仲裁与同步日志展示用）。
fn friendly_assistant_label(rel: &str) -> String {
    let prefix = format!("{ASSISTANT_DIR_NAME}/");
    let tail = rel.strip_prefix(&prefix).unwrap_or(rel);
    match tail {
        "pocket/words.json" => "锦囊 · 词语".to_string(),
        "pocket/sentences.json" => "锦囊 · 句子".to_string(),
        "pocket/paragraphs.json" => "锦囊 · 段落".to_string(),
        "pocket/ideas.json" => "锦囊 · 灵感".to_string(),
        "techniques/categories.json" => "描法词典 · 场景分类".to_string(),
        "techniques/items.json" => "描法词典 · 手法词条".to_string(),
        other => format!("写作辅助 ({other})"),
    }
}

/// 书库级 `_assistant/**` 双向增量同步：支持推送、拉取、直删传播与双端分叉冲突保护。
#[allow(clippy::too_many_arguments)]
fn sync_workspace_assistant_dir(
    workspace_root: &Path,
    target: &dyn SyncTarget,
    echo_guard: &Arc<EchoGuard>,
    local_manifest: &[RemoteEntryMeta],
    cloud_manifest: &[RemoteEntryMeta],
    baseline: &mut SyncBaseline,
    queue: &mut SyncQueue,
    options: SyncRunOptions,
    now_ms: i64,
    pushed: &mut usize,
    pulled: &mut usize,
    conflicts: &mut Vec<SyncConflictItem>,
    workspace_changed: &mut bool,
) -> Result<()> {
    use crate::sync::target::classify_sync_path;

    let mut local_map: HashMap<String, RemoteEntryMeta> = HashMap::new();
    for item in local_manifest
        .iter()
        .filter(|e| e.kind == SyncEntryKind::Assistant)
    {
        local_map.insert(item.rel_path.clone(), item.clone());
    }
    let mut cloud_map: HashMap<String, RemoteEntryMeta> = HashMap::new();
    for item in cloud_manifest
        .iter()
        .filter(|e| e.kind == SyncEntryKind::Assistant)
    {
        cloud_map.insert(item.rel_path.clone(), item.clone());
    }

    let dir_prefix = format!("{ASSISTANT_DIR_NAME}/");
    let mut paths: Vec<String> = local_map.keys().chain(cloud_map.keys()).cloned().collect();
    for rel in baseline.entries.keys() {
        if rel.starts_with(&dir_prefix) && classify_sync_path(rel) == Some(SyncEntryKind::Assistant)
        {
            paths.push(rel.clone());
        }
    }
    paths.sort();
    paths.dedup();

    for rel in paths {
        let l_meta = local_map.get(&rel);
        let c_meta = cloud_map.get(&rel);
        let b_entry = baseline.entries.get(&rel).cloned();
        let b_hash = b_entry.as_ref().map(|b| b.content_hash.as_str());

        match (l_meta, c_meta) {
            (Some(lm), None) => {
                let lh = local_hash_prescreen(
                    workspace_root,
                    &rel,
                    lm,
                    baseline,
                    &queue.pending_paths,
                    options.force_hash_check,
                )?;
                if let Some(bh) = b_hash {
                    if lh == bh && !options.push_only {
                        let abs = resolve_safe_rel_path(workspace_root, &rel)?;
                        echo_guard.record_path_op(&abs);
                        let _ = fs::remove_file(&abs);
                        baseline.entries.remove(&rel);
                        queue.pending_paths.remove(&rel);
                        *pulled += 1;
                        *workspace_changed = true;
                        continue;
                    }
                }
                let bytes = read_local_bytes(workspace_root, &rel)?;
                let hash = content_sha256(&bytes);
                target.write_atomic(&rel, &bytes)?;
                baseline.entries.insert(
                    rel.clone(),
                    BaselineEntry {
                        doc_id: None,
                        book_id: None,
                        content_hash: hash,
                        size: lm.size,
                        local_mtime_ms: lm.mtime_ms,
                        cloud_mtime_ms: target_mtime_for(target, &rel).unwrap_or(now_ms),
                    },
                );
                queue.pending_paths.remove(&rel);
                *pushed += 1;
            }
            (None, Some(cm)) => {
                let ch =
                    cloud_hash_prescreen(target, &rel, cm, baseline, options.force_hash_check)?;
                let intentional = queue.intentional_deletes.contains(&rel);
                if intentional && b_hash.map_or(true, |bh| ch == bh) {
                    target.delete_entry(&rel)?;
                    baseline.entries.remove(&rel);
                    queue.intentional_deletes.remove(&rel);
                    *pushed += 1;
                    continue;
                }
                if options.push_only {
                    continue;
                }
                let bytes = target.read_bytes(&rel)?;
                let hash = content_sha256(&bytes);
                let abs = resolve_safe_rel_path(workspace_root, &rel)?;
                echo_guard.record_write(&abs, &hash);
                atomic_write(&abs, &bytes)?;
                baseline.entries.insert(
                    rel.clone(),
                    BaselineEntry {
                        doc_id: None,
                        book_id: None,
                        content_hash: hash,
                        size: cm.size,
                        local_mtime_ms: local_mtime_for(&abs).unwrap_or(now_ms),
                        cloud_mtime_ms: cm.mtime_ms,
                    },
                );
                queue.intentional_deletes.remove(&rel);
                *pulled += 1;
                *workspace_changed = true;
            }
            (Some(lm), Some(cm)) => {
                let lh = local_hash_prescreen(
                    workspace_root,
                    &rel,
                    lm,
                    baseline,
                    &queue.pending_paths,
                    options.force_hash_check,
                )?;
                let ch =
                    cloud_hash_prescreen(target, &rel, cm, baseline, options.force_hash_check)?;
                if lh == ch {
                    baseline.entries.insert(
                        rel.clone(),
                        BaselineEntry {
                            doc_id: None,
                            book_id: None,
                            content_hash: lh,
                            size: lm.size,
                            local_mtime_ms: lm.mtime_ms,
                            cloud_mtime_ms: cm.mtime_ms,
                        },
                    );
                    queue.pending_paths.remove(&rel);
                } else if b_hash.is_some_and(|bh| lh != bh && ch == bh) {
                    let bytes = read_local_bytes(workspace_root, &rel)?;
                    target.write_atomic(&rel, &bytes)?;
                    baseline.entries.insert(
                        rel.clone(),
                        BaselineEntry {
                            doc_id: None,
                            book_id: None,
                            content_hash: lh,
                            size: lm.size,
                            local_mtime_ms: lm.mtime_ms,
                            cloud_mtime_ms: target_mtime_for(target, &rel).unwrap_or(now_ms),
                        },
                    );
                    queue.pending_paths.remove(&rel);
                    *pushed += 1;
                } else if b_hash.is_some_and(|bh| lh == bh && ch != bh) {
                    if options.push_only {
                        continue;
                    }
                    let bytes = target.read_bytes(&rel)?;
                    let abs = resolve_safe_rel_path(workspace_root, &rel)?;
                    echo_guard.record_write(&abs, &ch);
                    atomic_write(&abs, &bytes)?;
                    baseline.entries.insert(
                        rel.clone(),
                        BaselineEntry {
                            doc_id: None,
                            book_id: None,
                            content_hash: ch,
                            size: cm.size,
                            local_mtime_ms: local_mtime_for(&abs).unwrap_or(now_ms),
                            cloud_mtime_ms: cm.mtime_ms,
                        },
                    );
                    queue.pending_paths.remove(&rel);
                    *pulled += 1;
                    *workspace_changed = true;
                } else {
                    let local_bytes = read_local_bytes(workspace_root, &rel)?;
                    let cloud_bytes = target.read_bytes(&rel)?;
                    let local_text = normalize_newlines(&decode_bytes(&local_bytes).0);
                    let cloud_text = normalize_newlines(&decode_bytes(&cloud_bytes).0);
                    if local_text == cloud_text {
                        baseline.entries.insert(
                            rel.clone(),
                            BaselineEntry {
                                doc_id: None,
                                book_id: None,
                                content_hash: lh,
                                size: lm.size,
                                local_mtime_ms: lm.mtime_ms,
                                cloud_mtime_ms: cm.mtime_ms,
                            },
                        );
                        queue.pending_paths.remove(&rel);
                        continue;
                    }
                    let diff = diff_texts(&local_text, &cloud_text);
                    conflicts.push(SyncConflictItem {
                        conflict_id: rel.clone(),
                        rel_path: rel.clone(),
                        book_id: "__workspace__".to_string(),
                        book_title: "书库".to_string(),
                        doc_id: format!("assistant:{rel}"),
                        title: friendly_assistant_label(&rel),
                        location_label: "写作辅助".to_string(),
                        local_content: local_text,
                        cloud_content: cloud_text,
                        local_updated_at: lm.mtime_ms,
                        cloud_updated_at: cm.mtime_ms,
                        diff,
                    });
                }
            }
            (None, None) => {
                baseline.entries.remove(&rel);
                queue.intentional_deletes.remove(&rel);
            }
        }
    }
    Ok(())
}

/* ============================== 辅助读取与校准 ============================== */

pub(crate) fn load_local_books(
    workspace_root: &Path,
    manifest: &[RemoteEntryMeta],
) -> HashMap<String, BookIndex> {
    let mut folders: Vec<String> = manifest
        .iter()
        .filter(|e| e.kind == SyncEntryKind::BookMeta)
        .filter_map(|e| e.rel_path.split('/').next().map(str::to_string))
        .collect();
    folders.sort();
    folders.dedup();
    let mut map = HashMap::new();
    for folder in folders {
        let meta_file = workspace_root
            .join(&folder)
            .join(META_DIR_NAME)
            .join(BOOK_FILE_NAME);
        if let Ok(meta) = BookMeta::load(&meta_file) {
            map.insert(meta.book_id.clone(), BookIndex::from_meta(&folder, meta));
        }
    }
    map
}

pub(crate) fn load_cloud_books(
    target: &dyn SyncTarget,
    manifest: &[RemoteEntryMeta],
) -> HashMap<String, BookIndex> {
    let mut metas: Vec<String> = manifest
        .iter()
        .filter(|e| e.kind == SyncEntryKind::BookMeta)
        .map(|e| e.rel_path.clone())
        .collect();
    metas.sort();
    metas.dedup();
    let mut map = HashMap::new();
    for rel in metas {
        let Some(folder) = rel.split('/').next() else {
            continue;
        };
        if let Ok(bytes) = target.read_bytes(&rel) {
            if let Ok(meta) = serde_json::from_slice::<BookMeta>(&bytes) {
                map.insert(meta.book_id.clone(), BookIndex::from_meta(folder, meta));
            }
        }
    }
    map
}

pub(crate) fn read_local_bytes(workspace_root: &Path, rel_path: &str) -> Result<Vec<u8>> {
    let abs = resolve_safe_rel_path(workspace_root, rel_path)?;
    fs::read(&abs).map_err(|e| io_err("读取本地同步文件失败", &e))
}

pub(crate) fn local_mtime_for(abs: &Path) -> Result<i64> {
    let meta = fs::metadata(abs).map_err(|e| io_err("读取本地文件时间失败", &e))?;
    Ok(meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0))
}

pub(crate) fn target_mtime_for(target: &dyn SyncTarget, rel_path: &str) -> Result<i64> {
    let list = target.list_manifest()?;
    Ok(list
        .into_iter()
        .find(|e| e.rel_path == rel_path)
        .map(|e| e.mtime_ms)
        .unwrap_or(0))
}

fn local_hash_prescreen(
    workspace_root: &Path,
    rel_path: &str,
    meta: &RemoteEntryMeta,
    baseline: &SyncBaseline,
    pending_paths: &std::collections::BTreeSet<String>,
    force_hash: bool,
) -> Result<String> {
    if !force_hash && !pending_paths.contains(rel_path) {
        if let Some(base) = baseline.entries.get(rel_path) {
            if meta.size == base.size
                && meta.mtime_ms == base.local_mtime_ms
                && base.local_mtime_ms > 0
            {
                return Ok(base.content_hash.clone());
            }
        }
    }
    let bytes = read_local_bytes(workspace_root, rel_path)?;
    Ok(content_sha256(&bytes))
}

fn cloud_hash_prescreen(
    target: &dyn SyncTarget,
    rel_path: &str,
    meta: &RemoteEntryMeta,
    baseline: &SyncBaseline,
    force_hash: bool,
) -> Result<String> {
    if !force_hash {
        if let Some(base) = baseline.entries.get(rel_path) {
            if meta.size == base.size
                && meta.mtime_ms == base.cloud_mtime_ms
                && base.cloud_mtime_ms > 0
            {
                return Ok(base.content_hash.clone());
            }
        }
    }
    let bytes = target.read_bytes(rel_path)?;
    Ok(content_sha256(&bytes))
}

fn rewrite_baseline_prefix(baseline: &mut SyncBaseline, old_prefix: &str, new_prefix: &str) {
    let keys: Vec<String> = baseline
        .entries
        .keys()
        .filter(|k| k.starts_with(old_prefix))
        .cloned()
        .collect();
    for k in keys {
        if let Some(val) = baseline.entries.remove(&k) {
            let next_key = format!("{new_prefix}{}", &k[old_prefix.len()..]);
            baseline.entries.insert(next_key, val);
        }
    }
}

fn is_content_txt_rel(rel: &str) -> bool {
    let parts: Vec<&str> = rel.split('/').collect();
    if parts.len() != 3 {
        return false;
    }
    parts[1] != META_DIR_NAME
        && parts[1] != TRASH_DIR_NAME
        && rel.to_ascii_lowercase().ends_with(".txt")
}

fn collect_trashed_doc_ids_local(workspace_root: &Path, book_folder: &str) -> HashSet<String> {
    let layout = BookLayout::new(workspace_root.join(book_folder));
    let mut out = HashSet::new();
    let Ok(entries) = fs::read_dir(layout.trash_dir()) else {
        return out;
    };
    for entry in entries.flatten() {
        let path = entry.path().join("trash.json");
        if let Ok(bytes) = fs::read(&path) {
            if let Ok(item) = serde_json::from_slice::<TrashEntry>(&bytes) {
                if let Some(did) = item.doc_id {
                    out.insert(did);
                }
                for ch in item.chapters {
                    out.insert(ch.doc_id);
                }
            }
        }
    }
    out
}

fn collect_trashed_doc_ids_cloud(
    target: &dyn SyncTarget,
    trash_prefix: &str,
    cloud_map: &HashMap<String, RemoteEntryMeta>,
) -> HashSet<String> {
    let mut out = HashSet::new();
    for rel in cloud_map.keys() {
        if rel.starts_with(trash_prefix) && rel.ends_with("/trash.json") {
            if let Ok(bytes) = target.read_bytes(rel) {
                if let Ok(item) = serde_json::from_slice::<TrashEntry>(&bytes) {
                    if let Some(did) = item.doc_id {
                        out.insert(did);
                    }
                    for ch in item.chapters {
                        out.insert(ch.doc_id);
                    }
                }
            }
        }
    }
    out
}

pub(crate) fn describe_doc_location(
    local_idx: &BookIndex,
    cloud_idx: &BookIndex,
    doc_id: Option<&str>,
    rel_path: &str,
) -> (String, String) {
    if let Some(did) = doc_id {
        if let Some(d) = local_idx.docs_by_id.get(did) {
            return (d.title.clone(), d.location_label.clone());
        }
        if let Some(d) = cloud_idx.docs_by_id.get(did) {
            return (d.title.clone(), d.location_label.clone());
        }
    }
    let parts: Vec<&str> = rel_path.split('/').collect();
    let file_name = parts.last().copied().unwrap_or(rel_path);
    let stem = file_name.strip_suffix(".txt").unwrap_or(file_name);
    let (_, title) = split_order_prefix(stem);
    let container = parts.get(1).copied().unwrap_or("");
    let loc = if container == DRAFTS_DIR_NAME {
        "灵感与草稿箱".to_string()
    } else {
        let (_, vol_title) = split_order_prefix(container);
        vol_title
    };
    (title, loc)
}

pub(crate) fn calibrate_meta_word_counts(
    workspace_root: &Path,
    book_folder: &str,
    meta: &mut BookMeta,
) {
    for d in &mut meta.drafts {
        let abs = workspace_root
            .join(book_folder)
            .join(DRAFTS_DIR_NAME)
            .join(&d.file_name);
        if let Ok(bytes) = fs::read(&abs) {
            let text = normalize_newlines(&decode_bytes(&bytes).0);
            let words = count_text_words(&text).effective;
            d.word_count = words;
            d.counted_baseline = words;
        }
    }
    for v in &mut meta.volumes {
        for c in &mut v.chapters {
            let abs = workspace_root
                .join(book_folder)
                .join(&v.folder_name)
                .join(&c.file_name);
            if let Ok(bytes) = fs::read(&abs) {
                let text = normalize_newlines(&decode_bytes(&bytes).0);
                let words = count_text_words(&text).effective;
                c.word_count = words;
                c.counted_baseline = words;
            }
        }
    }
}

pub(crate) fn format_sync_stamp_human(now_ms: i64) -> String {
    Local
        .timestamp_millis_opt(now_ms)
        .single()
        .map(|dt| dt.format("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_else(|| "未知时间".to_string())
}

pub(crate) fn format_sync_stamp_compact(now_ms: i64) -> String {
    Local
        .timestamp_millis_opt(now_ms)
        .single()
        .map(|dt| dt.format("%Y%m%d_%H%M").to_string())
        .unwrap_or_else(|| "backup".to_string())
}
