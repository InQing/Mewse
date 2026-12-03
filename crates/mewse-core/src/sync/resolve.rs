//! 云端更新拉取确认、双端分叉冲突三选一仲裁与单端缺失确认处置。
//!
//! 安全不变量（功能设计 §4.4.6 / §4.4.7）：
//! 1. 拉取仅云端更新覆盖本地前，强制生成 `pre_cloud_update` 历史快照；
//! 2. 双端冲突无论选「保留本地」或「采用云端」，未采纳一方强制进入 `_meta/snapshots/<docId>/`；
//!    选「另存冲突副本」则把本地内容另存至草稿箱，主章采用云端最新内容；
//! 3. 单端缺失必须经用户显式选择后才恢复、重传、软删进本地回收站或删除云端副本。

use std::fs;
use std::path::Path;
use std::sync::Arc;

use crate::book::meta::{BookMeta, BOOK_FILE_NAME, DRAFTS_DIR_NAME, META_DIR_NAME};
use crate::book::trash::soft_delete_doc_with_echo;
use crate::book::tree::{BookTree, BookTreeStore, NodeParent};
use crate::doc::{content_sha256, SaveCoordinator, SaveDocumentInput};
use crate::error::{MewseError, Result};
use crate::fs::atomic::atomic_write;
use crate::fs::echo_guard::EchoGuard;
use crate::fs::encoding::{decode_bytes, normalize_newlines};
use crate::snapshot::{create_snapshot, list_snapshots, SnapshotKind, SnapshotMeta};
use crate::stats::{count_text_words, today_date_key};
use crate::sync::engine::{
    calibrate_meta_word_counts, format_sync_stamp_compact, format_sync_stamp_human,
    load_cloud_books, load_local_books, local_mtime_for, read_local_bytes, run_sync_with_target,
    target_mtime_for,
};
use crate::sync::ledger::{BaselineEntry, SyncBaseline, SyncLogLevel, SyncQueue};
use crate::sync::target::{resolve_safe_rel_path, scan_workspace_manifest, SyncTarget};
use crate::sync::types::{
    AppliedCloudDoc, ApplyCloudUpdatesResult, MissingResolutionAction, SyncConflictResolution,
    SyncOverview, SyncResolutionResult, SyncRunOptions,
};

/// 确认从云端拉取指定相对路径的更新文件（覆盖前为本地旧版强制留存 `pre_cloud_update` 保护快照）。
pub fn apply_cloud_updates_with_target(
    workspace_root: &Path,
    target: &dyn SyncTarget,
    echo_guard: &Arc<EchoGuard>,
    rel_paths: &[String],
    device_id: &str,
    now_ms: i64,
) -> Result<ApplyCloudUpdatesResult> {
    let baseline_path = SyncBaseline::path_for(workspace_root);
    let queue_path = SyncQueue::path_for(workspace_root);
    let mut baseline = SyncBaseline::load_or_default(&baseline_path)?;
    let mut queue = SyncQueue::load_or_default(&queue_path)?;

    let local_manifest = scan_workspace_manifest(workspace_root)?;
    let cloud_manifest = target.list_manifest()?;
    let local_books = load_local_books(workspace_root, &local_manifest);
    let cloud_books = load_cloud_books(target, &cloud_manifest);

    let mut applied = Vec::new();
    let mut touched_books = Vec::new();

    for rel_path in rel_paths {
        let cloud_bytes = target.read_bytes(rel_path)?;
        let cloud_text = normalize_newlines(&decode_bytes(&cloud_bytes).0);
        let norm_len = cloud_text.len() as u64;
        let new_hash = content_sha256(cloud_text.as_bytes());
        let stats = count_text_words(&cloud_text);

        let book_folder = rel_path.split('/').next().unwrap_or_default().to_string();
        let (book_id, doc_id) = resolve_book_and_doc(
            &local_books,
            &cloud_books,
            &baseline,
            &book_folder,
            rel_path,
        );

        if let (Some(bid), Some(did)) = (&book_id, &doc_id) {
            if let Ok(old_bytes) = read_local_bytes(workspace_root, rel_path) {
                let old_text = normalize_newlines(&decode_bytes(&old_bytes).0);
                if let Ok(snap) = create_snapshot(
                    workspace_root,
                    bid,
                    did,
                    &old_text,
                    SnapshotKind::PreCloudUpdate,
                    "云端更新前本地留存",
                    device_id,
                    now_ms,
                ) {
                    push_snapshot_pair_to_cloud(
                        workspace_root,
                        target,
                        &book_folder,
                        did,
                        &snap.snap_id,
                    );
                }
            }
            if !touched_books.contains(bid) {
                touched_books.push(bid.clone());
            }
        }

        let abs = resolve_safe_rel_path(workspace_root, rel_path)?;
        echo_guard.record_write(&abs, &new_hash);
        atomic_write(&abs, cloud_text.as_bytes())?;

        if let (Some(bid), Some(did)) = (&book_id, &doc_id) {
            if let Ok(mut store) =
                BookTreeStore::open_with_echo(workspace_root, bid, echo_guard.clone())
            {
                calibrate_doc_in_store(&mut store, did, stats.effective, now_ms);
                let _ = store.save(now_ms);
            }
            applied.push(AppliedCloudDoc {
                book_id: bid.clone(),
                doc_id: did.clone(),
                rel_path: rel_path.clone(),
                content: cloud_text,
                content_hash: new_hash.clone(),
                word_count: stats.effective,
                cjk_count: stats.cjk,
            });
        }

        baseline.entries.insert(
            rel_path.clone(),
            BaselineEntry {
                doc_id,
                book_id,
                content_hash: new_hash,
                size: norm_len,
                local_mtime_ms: local_mtime_for(&abs).unwrap_or(now_ms),
                cloud_mtime_ms: target_mtime_for(target, rel_path).unwrap_or(now_ms),
            },
        );
        queue.pending_paths.remove(rel_path);
    }

    if !applied.is_empty() {
        queue.push_log(
            now_ms,
            SyncLogLevel::Success,
            format!("从云端更新 {} 个文件（已留存本地保护快照）", applied.len()),
        );
    }
    baseline.save(&baseline_path)?;
    queue.save(&queue_path)?;

    let mut overview = run_sync_with_target(
        workspace_root,
        target,
        echo_guard,
        device_id,
        SyncRunOptions::default(),
        now_ms,
    )?;
    overview.workspace_changed = overview.workspace_changed || !rel_paths.is_empty();
    Ok(ApplyCloudUpdatesResult { overview, applied })
}

/// 解决双端分叉冲突（保留本地版本 / 采用云端版本 / 另存冲突副本）。
#[allow(clippy::too_many_arguments)]
pub fn resolve_sync_conflict_with_target(
    coordinator: &SaveCoordinator,
    workspace_root: &Path,
    target: &dyn SyncTarget,
    rel_path: &str,
    resolution: SyncConflictResolution,
    local_content_override: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<SyncResolutionResult> {
    let echo_guard = coordinator.echo_guard();
    let baseline_path = SyncBaseline::path_for(workspace_root);
    let queue_path = SyncQueue::path_for(workspace_root);
    let mut baseline = SyncBaseline::load_or_default(&baseline_path)?;
    let mut queue = SyncQueue::load_or_default(&queue_path)?;

    let local_manifest = scan_workspace_manifest(workspace_root)?;
    let cloud_manifest = target.list_manifest()?;
    let local_books = load_local_books(workspace_root, &local_manifest);
    let cloud_books = load_cloud_books(target, &cloud_manifest);

    if crate::sync::target::classify_sync_path(rel_path)
        == Some(crate::sync::target::SyncEntryKind::Assistant)
    {
        return resolve_assistant_conflict(
            workspace_root,
            target,
            &echo_guard,
            &mut baseline,
            &mut queue,
            &baseline_path,
            &queue_path,
            rel_path,
            resolution,
            local_content_override,
            device_id,
            now_ms,
        );
    }

    let book_folder = rel_path.split('/').next().unwrap_or_default().to_string();
    let (book_id_opt, doc_id_opt) = resolve_book_and_doc(
        &local_books,
        &cloud_books,
        &baseline,
        &book_folder,
        rel_path,
    );
    let book_id = book_id_opt.ok_or_else(|| {
        MewseError::workspace_not_found(format!("无法定位冲突所属作品：{rel_path}"))
    })?;

    if crate::sync::target::classify_sync_path(rel_path)
        == Some(crate::sync::target::SyncEntryKind::Worldbook)
    {
        return resolve_metadata_conflict(
            workspace_root,
            target,
            &echo_guard,
            &mut baseline,
            &mut queue,
            &baseline_path,
            &queue_path,
            &book_id,
            &book_folder,
            rel_path,
            resolution,
            local_content_override,
            device_id,
            now_ms,
            "worldbook_conflicts",
            "worldbook",
        );
    }

    if crate::sync::target::classify_sync_path(rel_path)
        == Some(crate::sync::target::SyncEntryKind::Journal)
    {
        return resolve_metadata_conflict(
            workspace_root,
            target,
            &echo_guard,
            &mut baseline,
            &mut queue,
            &baseline_path,
            &queue_path,
            &book_id,
            &book_folder,
            rel_path,
            resolution,
            local_content_override,
            device_id,
            now_ms,
            "journal_conflicts",
            "journal",
        );
    }

    let doc_id = doc_id_opt.ok_or_else(|| {
        MewseError::workspace_not_found(format!("无法定位冲突所属文档：{rel_path}"))
    })?;

    let local_text = match local_content_override {
        Some(raw) => normalize_newlines(raw),
        None => {
            let bytes = read_local_bytes(workspace_root, rel_path)?;
            normalize_newlines(&decode_bytes(&bytes).0)
        }
    };
    let cloud_bytes = target.read_bytes(rel_path)?;
    let cloud_text = normalize_newlines(&decode_bytes(&cloud_bytes).0);

    let stamp = format_sync_stamp_human(now_ms);
    let compact = format_sync_stamp_compact(now_ms);
    let abs = resolve_safe_rel_path(workspace_root, rel_path)?;

    let (final_content, final_hash, snapshot, copy_doc_id, tree): (
        String,
        String,
        Option<SnapshotMeta>,
        Option<String>,
        Option<BookTree>,
    ) = match resolution {
        SyncConflictResolution::KeepLocal => {
            let snap = create_snapshot(
                workspace_root,
                &book_id,
                &doc_id,
                &cloud_text,
                SnapshotKind::ConflictCloud,
                &format!("云端冲突备份 · {stamp}"),
                device_id,
                now_ms,
            )?;
            push_snapshot_pair_to_cloud(
                workspace_root,
                target,
                &book_folder,
                &doc_id,
                &snap.snap_id,
            );

            let date_key = today_date_key();
            let saved = coordinator.save_document_with_date(
                workspace_root,
                device_id,
                &SaveDocumentInput {
                    book_id: book_id.clone(),
                    doc_id: doc_id.clone(),
                    content: local_text.clone(),
                    expected_hash: None,
                },
                now_ms,
                &date_key,
            )?;
            target.write_atomic(rel_path, local_text.as_bytes())?;
            push_book_meta_to_cloud(workspace_root, target, &book_folder)?;

            queue.push_log(
                now_ms,
                SyncLogLevel::Success,
                "冲突仲裁：保留本地版本，云端版本已存为历史快照",
            );
            (local_text, saved.saved_hash, Some(snap), None, None)
        }
        SyncConflictResolution::UseCloud => {
            let snap = create_snapshot(
                workspace_root,
                &book_id,
                &doc_id,
                &local_text,
                SnapshotKind::ConflictLocal,
                &format!("本地冲突备份 · {stamp}"),
                device_id,
                now_ms,
            )?;
            push_snapshot_pair_to_cloud(
                workspace_root,
                target,
                &book_folder,
                &doc_id,
                &snap.snap_id,
            );

            let norm_bytes = cloud_text.as_bytes();
            let hash = content_sha256(norm_bytes);
            echo_guard.record_write(&abs, &hash);
            atomic_write(&abs, norm_bytes)?;
            let stats = count_text_words(&cloud_text);
            let mut store =
                BookTreeStore::open_with_echo(workspace_root, &book_id, echo_guard.clone())?;
            calibrate_doc_in_store(&mut store, &doc_id, stats.effective, now_ms);
            store.save(now_ms)?;
            let tree = store.load_tree(now_ms, false)?;
            push_book_meta_to_cloud(workspace_root, target, &book_folder)?;

            queue.push_log(
                now_ms,
                SyncLogLevel::Success,
                "冲突仲裁：采用云端版本，本地版本已存为历史快照",
            );
            (cloud_text, hash, Some(snap), None, Some(tree))
        }
        SyncConflictResolution::SaveCopy => {
            // 把本地版本另存至草稿箱新文件，主章节采用云端最新版本。
            let mut store =
                BookTreeStore::open_with_echo(workspace_root, &book_id, echo_guard.clone())?;
            let base_title = store
                .find_doc(&doc_id)
                .map(|(_, _, n)| n.title)
                .unwrap_or_else(|| "冲突文档".to_string());
            let copy_title = format!("{base_title}_冲突副本_{compact}");
            let draft = store.create_doc(NodeParent::Drafts, None, &copy_title, now_ms)?;
            let copy_abs = store.doc_path(&draft, NodeParent::Drafts, None)?;
            let copy_bytes = local_text.as_bytes();
            let copy_hash = content_sha256(copy_bytes);
            echo_guard.record_write(&copy_abs, &copy_hash);
            atomic_write(&copy_abs, copy_bytes)?;
            let copy_stats = count_text_words(&local_text);
            calibrate_doc_in_store(&mut store, &draft.doc_id, copy_stats.effective, now_ms);

            // 主章写入云端内容。
            let cloud_bytes_norm = cloud_text.as_bytes();
            let cloud_hash = content_sha256(cloud_bytes_norm);
            echo_guard.record_write(&abs, &cloud_hash);
            atomic_write(&abs, cloud_bytes_norm)?;
            let cloud_stats = count_text_words(&cloud_text);
            calibrate_doc_in_store(&mut store, &doc_id, cloud_stats.effective, now_ms);
            store.save(now_ms)?;
            let tree = store.load_tree(now_ms, false)?;

            // 把新草稿和更新后的 book.json 推送到云端。
            let copy_rel = format!("{book_folder}/{DRAFTS_DIR_NAME}/{}", draft.file_name);
            target.write_atomic(&copy_rel, copy_bytes)?;
            push_book_meta_to_cloud(workspace_root, target, &book_folder)?;
            baseline.entries.insert(
                copy_rel,
                BaselineEntry {
                    doc_id: Some(draft.doc_id.clone()),
                    book_id: Some(book_id.clone()),
                    content_hash: copy_hash,
                    size: copy_bytes.len() as u64,
                    local_mtime_ms: local_mtime_for(&copy_abs).unwrap_or(now_ms),
                    cloud_mtime_ms: now_ms,
                },
            );

            queue.push_log(
                now_ms,
                SyncLogLevel::Success,
                format!("冲突仲裁：已另存《{copy_title}》至草稿箱，主章采用云端版本"),
            );
            (cloud_text, cloud_hash, None, Some(draft.doc_id), Some(tree))
        }
    };

    let stats = count_text_words(&final_content);
    baseline.entries.insert(
        rel_path.to_string(),
        BaselineEntry {
            doc_id: Some(doc_id.clone()),
            book_id: Some(book_id.clone()),
            content_hash: final_hash.clone(),
            size: final_content.len() as u64,
            local_mtime_ms: local_mtime_for(&abs).unwrap_or(now_ms),
            cloud_mtime_ms: target_mtime_for(target, rel_path).unwrap_or(now_ms),
        },
    );
    queue.pending_paths.remove(rel_path);
    baseline.save(&baseline_path)?;
    queue.save(&queue_path)?;

    let mut overview = run_sync_with_target(
        workspace_root,
        target,
        &echo_guard,
        device_id,
        SyncRunOptions::default(),
        now_ms,
    )?;
    overview.workspace_changed = true;

    Ok(SyncResolutionResult {
        overview,
        book_id,
        doc_id,
        content: final_content,
        content_hash: final_hash,
        word_count: stats.effective,
        cjk_count: stats.cjk,
        snapshot,
        copy_doc_id,
        tree,
    })
}

/// 解决作品级元数据目录（`_worldbook/**` 或 `_journal/**`）冲突：
/// 将未采纳一方备份到 `_meta/<backup_dir>/` 防止丢数据。
#[allow(clippy::too_many_arguments)]
fn resolve_metadata_conflict(
    workspace_root: &Path,
    target: &dyn SyncTarget,
    echo_guard: &Arc<EchoGuard>,
    baseline: &mut SyncBaseline,
    queue: &mut SyncQueue,
    baseline_path: &Path,
    queue_path: &Path,
    book_id: &str,
    book_folder: &str,
    rel_path: &str,
    resolution: SyncConflictResolution,
    local_content_override: Option<&str>,
    device_id: &str,
    now_ms: i64,
    backup_dir_name: &str,
    doc_id_prefix: &str,
) -> Result<SyncResolutionResult> {
    let local_text = match local_content_override {
        Some(raw) => normalize_newlines(raw),
        None => {
            let bytes = read_local_bytes(workspace_root, rel_path)?;
            normalize_newlines(&decode_bytes(&bytes).0)
        }
    };
    let cloud_bytes = target.read_bytes(rel_path)?;
    let cloud_text = normalize_newlines(&decode_bytes(&cloud_bytes).0);

    let abs = resolve_safe_rel_path(workspace_root, rel_path)?;
    let compact = format_sync_stamp_compact(now_ms);
    let leaf_name = Path::new(rel_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("studio.dat");
    let conflict_backup_dir = workspace_root
        .join(book_folder)
        .join(META_DIR_NAME)
        .join(backup_dir_name);

    let final_text = match resolution {
        SyncConflictResolution::KeepLocal => {
            let backup_path = conflict_backup_dir.join(format!("{compact}_cloud_{leaf_name}"));
            atomic_write(&backup_path, cloud_text.as_bytes())?;
            let bytes = local_text.as_bytes();
            echo_guard.record_write(&abs, content_sha256(bytes));
            atomic_write(&abs, bytes)?;
            target.write_atomic(rel_path, bytes)?;
            queue.push_log(
                now_ms,
                SyncLogLevel::Success,
                "元数据冲突仲裁：保留本地版本，云端版本已留存备份",
            );
            local_text
        }
        SyncConflictResolution::UseCloud | SyncConflictResolution::SaveCopy => {
            let suffix = if matches!(resolution, SyncConflictResolution::SaveCopy) {
                "local_copy"
            } else {
                "local"
            };
            let backup_path = conflict_backup_dir.join(format!("{compact}_{suffix}_{leaf_name}"));
            atomic_write(&backup_path, local_text.as_bytes())?;
            let bytes = cloud_text.as_bytes();
            echo_guard.record_write(&abs, content_sha256(bytes));
            atomic_write(&abs, bytes)?;
            queue.push_log(
                now_ms,
                SyncLogLevel::Success,
                "元数据冲突仲裁：采用云端版本，本地版本已留存备份",
            );
            cloud_text
        }
    };

    let final_hash = content_sha256(final_text.as_bytes());
    baseline.entries.insert(
        rel_path.to_string(),
        BaselineEntry {
            doc_id: None,
            book_id: Some(book_id.to_string()),
            content_hash: final_hash.clone(),
            size: final_text.len() as u64,
            local_mtime_ms: local_mtime_for(&abs).unwrap_or(now_ms),
            cloud_mtime_ms: target_mtime_for(target, rel_path).unwrap_or(now_ms),
        },
    );
    queue.pending_paths.remove(rel_path);
    baseline.save(baseline_path)?;
    queue.save(queue_path)?;

    let mut overview = run_sync_with_target(
        workspace_root,
        target,
        echo_guard,
        device_id,
        SyncRunOptions::default(),
        now_ms,
    )?;
    overview.workspace_changed = true;

    Ok(SyncResolutionResult {
        overview,
        book_id: book_id.to_string(),
        doc_id: format!("{doc_id_prefix}:{rel_path}"),
        content: final_text,
        content_hash: final_hash,
        word_count: 0,
        cjk_count: 0,
        snapshot: None,
        copy_doc_id: None,
        tree: None,
    })
}

/// 解决书库级 `_assistant/**` 冲突：将未采纳一方备份至 `.mewse/assistant_conflicts/` 防止丢数据。
#[allow(clippy::too_many_arguments)]
fn resolve_assistant_conflict(
    workspace_root: &Path,
    target: &dyn SyncTarget,
    echo_guard: &Arc<EchoGuard>,
    baseline: &mut SyncBaseline,
    queue: &mut SyncQueue,
    baseline_path: &Path,
    queue_path: &Path,
    rel_path: &str,
    resolution: SyncConflictResolution,
    local_content_override: Option<&str>,
    device_id: &str,
    now_ms: i64,
) -> Result<SyncResolutionResult> {
    let local_text = match local_content_override {
        Some(raw) => normalize_newlines(raw),
        None => {
            let bytes = read_local_bytes(workspace_root, rel_path)?;
            normalize_newlines(&decode_bytes(&bytes).0)
        }
    };
    let cloud_bytes = target.read_bytes(rel_path)?;
    let cloud_text = normalize_newlines(&decode_bytes(&cloud_bytes).0);

    let abs = resolve_safe_rel_path(workspace_root, rel_path)?;
    let compact = format_sync_stamp_compact(now_ms);
    let leaf_name = Path::new(rel_path)
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("assistant.json");
    let conflict_backup_dir =
        crate::config::workspace::mewse_dir(workspace_root).join("assistant_conflicts");

    let final_text = match resolution {
        SyncConflictResolution::KeepLocal => {
            let backup_path = conflict_backup_dir.join(format!("{compact}_cloud_{leaf_name}"));
            atomic_write(&backup_path, cloud_text.as_bytes())?;
            let bytes = local_text.as_bytes();
            echo_guard.record_write(&abs, content_sha256(bytes));
            atomic_write(&abs, bytes)?;
            target.write_atomic(rel_path, bytes)?;
            queue.push_log(
                now_ms,
                SyncLogLevel::Success,
                "写作辅助冲突仲裁：保留本地版本，云端版本已留存备份",
            );
            local_text
        }
        SyncConflictResolution::UseCloud | SyncConflictResolution::SaveCopy => {
            let suffix = if matches!(resolution, SyncConflictResolution::SaveCopy) {
                "local_copy"
            } else {
                "local"
            };
            let backup_path = conflict_backup_dir.join(format!("{compact}_{suffix}_{leaf_name}"));
            atomic_write(&backup_path, local_text.as_bytes())?;
            let bytes = cloud_text.as_bytes();
            echo_guard.record_write(&abs, content_sha256(bytes));
            atomic_write(&abs, bytes)?;
            queue.push_log(
                now_ms,
                SyncLogLevel::Success,
                "写作辅助冲突仲裁：采用云端版本，本地版本已留存备份",
            );
            cloud_text
        }
    };

    let final_hash = content_sha256(final_text.as_bytes());
    baseline.entries.insert(
        rel_path.to_string(),
        BaselineEntry {
            doc_id: None,
            book_id: None,
            content_hash: final_hash.clone(),
            size: final_text.len() as u64,
            local_mtime_ms: local_mtime_for(&abs).unwrap_or(now_ms),
            cloud_mtime_ms: target_mtime_for(target, rel_path).unwrap_or(now_ms),
        },
    );
    queue.pending_paths.remove(rel_path);
    baseline.save(baseline_path)?;
    queue.save(queue_path)?;

    let mut overview = run_sync_with_target(
        workspace_root,
        target,
        echo_guard,
        device_id,
        SyncRunOptions::default(),
        now_ms,
    )?;
    overview.workspace_changed = true;

    Ok(SyncResolutionResult {
        overview,
        book_id: "__workspace__".to_string(),
        doc_id: format!("assistant:{rel_path}"),
        content: final_text,
        content_hash: final_hash,
        word_count: 0,
        cjk_count: 0,
        snapshot: None,
        copy_doc_id: None,
        tree: None,
    })
}

/// 解决单端缺失条目（重传到云 / 移入本地回收站 / 从云恢复 / 确认删除云端副本）。
pub fn resolve_missing_item_with_target(
    workspace_root: &Path,
    target: &dyn SyncTarget,
    echo_guard: &Arc<EchoGuard>,
    rel_path: &str,
    action: MissingResolutionAction,
    device_id: &str,
    now_ms: i64,
) -> Result<SyncOverview> {
    let baseline_path = SyncBaseline::path_for(workspace_root);
    let queue_path = SyncQueue::path_for(workspace_root);
    let mut baseline = SyncBaseline::load_or_default(&baseline_path)?;
    let mut queue = SyncQueue::load_or_default(&queue_path)?;

    let local_manifest = scan_workspace_manifest(workspace_root)?;
    let cloud_manifest = target.list_manifest()?;
    let local_books = load_local_books(workspace_root, &local_manifest);
    let cloud_books = load_cloud_books(target, &cloud_manifest);
    let book_folder = rel_path.split('/').next().unwrap_or_default().to_string();
    let (book_id_opt, doc_id_opt) = resolve_book_and_doc(
        &local_books,
        &cloud_books,
        &baseline,
        &book_folder,
        rel_path,
    );

    match action {
        MissingResolutionAction::RebackupToCloud => {
            let bytes = read_local_bytes(workspace_root, rel_path)?;
            let hash = content_sha256(&bytes);
            target.write_atomic(rel_path, &bytes)?;
            let abs = resolve_safe_rel_path(workspace_root, rel_path)?;
            baseline.entries.insert(
                rel_path.to_string(),
                BaselineEntry {
                    doc_id: doc_id_opt,
                    book_id: book_id_opt,
                    content_hash: hash,
                    size: bytes.len() as u64,
                    local_mtime_ms: local_mtime_for(&abs).unwrap_or(now_ms),
                    cloud_mtime_ms: target_mtime_for(target, rel_path).unwrap_or(now_ms),
                },
            );
            queue.push_log(
                now_ms,
                SyncLogLevel::Success,
                format!("已重新备份至云端：{rel_path}"),
            );
        }
        MissingResolutionAction::MoveToLocalTrash => {
            if let (Some(bid), Some(did)) = (&book_id_opt, &doc_id_opt) {
                let _ = soft_delete_doc_with_echo(
                    workspace_root,
                    bid,
                    did,
                    now_ms,
                    echo_guard.clone(),
                )?;
            } else {
                let abs = resolve_safe_rel_path(workspace_root, rel_path)?;
                echo_guard.record_path_op(&abs);
                if abs.is_file() {
                    let _ = fs::remove_file(&abs);
                }
            }
            baseline.entries.remove(rel_path);
            queue.push_log(
                now_ms,
                SyncLogLevel::Info,
                format!("已按云端状态将本地文稿移入回收站：{rel_path}"),
            );
        }
        MissingResolutionAction::RestoreFromCloud => {
            let bytes = target.read_bytes(rel_path)?;
            let text = normalize_newlines(&decode_bytes(&bytes).0);
            let norm_bytes = text.as_bytes();
            let hash = content_sha256(norm_bytes);
            let abs = resolve_safe_rel_path(workspace_root, rel_path)?;
            echo_guard.record_write(&abs, &hash);
            atomic_write(&abs, norm_bytes)?;

            if let Some(bid) = &book_id_opt {
                if let Ok(mut store) =
                    BookTreeStore::open_with_echo(workspace_root, bid, echo_guard.clone())
                {
                    let _ = store.load_tree(now_ms, true);
                    calibrate_meta_word_counts(workspace_root, &book_folder, &mut store.meta);
                    let _ = store.save(now_ms);
                }
            }
            baseline.entries.insert(
                rel_path.to_string(),
                BaselineEntry {
                    doc_id: doc_id_opt,
                    book_id: book_id_opt,
                    content_hash: hash,
                    size: norm_bytes.len() as u64,
                    local_mtime_ms: local_mtime_for(&abs).unwrap_or(now_ms),
                    cloud_mtime_ms: target_mtime_for(target, rel_path).unwrap_or(now_ms),
                },
            );
            queue.push_log(
                now_ms,
                SyncLogLevel::Success,
                format!("已从云端恢复：{rel_path}"),
            );
        }
        MissingResolutionAction::DeleteCloudCopy => {
            target.delete_entry(rel_path)?;
            baseline.entries.remove(rel_path);
            if let Some(did) = &doc_id_opt {
                // 同步剔除云端 book.json 里的已删节点，避免再次触发缺失。
                let meta_rel = format!("{book_folder}/{META_DIR_NAME}/{BOOK_FILE_NAME}");
                if let Ok(bytes) = target.read_bytes(&meta_rel) {
                    if let Ok(mut meta) = serde_json::from_slice::<BookMeta>(&bytes) {
                        meta.drafts.retain(|d| d.doc_id != *did);
                        for v in &mut meta.volumes {
                            v.chapters.retain(|c| c.doc_id != *did);
                        }
                        if let Ok(out) = serde_json::to_vec_pretty(&meta) {
                            let _ = target.write_atomic(&meta_rel, &out);
                        }
                    }
                }
            }
            queue.push_log(
                now_ms,
                SyncLogLevel::Info,
                format!("已确认删除云端副本：{rel_path}"),
            );
        }
    }

    baseline.save(&baseline_path)?;
    queue.save(&queue_path)?;

    let mut overview = run_sync_with_target(
        workspace_root,
        target,
        echo_guard,
        device_id,
        SyncRunOptions::default(),
        now_ms,
    )?;
    overview.workspace_changed = true;
    Ok(overview)
}

/* ============================== 内部工具 ============================== */

fn resolve_book_and_doc(
    local_books: &std::collections::HashMap<String, crate::sync::engine::BookIndex>,
    cloud_books: &std::collections::HashMap<String, crate::sync::engine::BookIndex>,
    baseline: &SyncBaseline,
    book_folder: &str,
    rel_path: &str,
) -> (Option<String>, Option<String>) {
    let local_idx = local_books.values().find(|b| b.folder == book_folder);
    let cloud_idx = cloud_books.values().find(|b| b.folder == book_folder);
    let base_entry = baseline.entries.get(rel_path);

    let book_id = local_idx
        .map(|b| b.meta.book_id.clone())
        .or_else(|| cloud_idx.map(|b| b.meta.book_id.clone()))
        .or_else(|| base_entry.and_then(|b| b.book_id.clone()));

    let doc_id = local_idx
        .and_then(|b| b.docs_by_rel.get(rel_path).map(|d| d.doc_id.clone()))
        .or_else(|| cloud_idx.and_then(|b| b.docs_by_rel.get(rel_path).map(|d| d.doc_id.clone())))
        .or_else(|| base_entry.and_then(|b| b.doc_id.clone()));

    (book_id, doc_id)
}

fn calibrate_doc_in_store(store: &mut BookTreeStore, doc_id: &str, word_count: u64, now_ms: i64) {
    for d in &mut store.meta.drafts {
        if d.doc_id == doc_id {
            d.word_count = word_count;
            d.counted_baseline = word_count;
            d.updated_at = now_ms;
            return;
        }
    }
    for v in &mut store.meta.volumes {
        for c in &mut v.chapters {
            if c.doc_id == doc_id {
                c.word_count = word_count;
                c.counted_baseline = word_count;
                c.updated_at = now_ms;
                return;
            }
        }
    }
}

fn push_snapshot_pair_to_cloud(
    workspace_root: &Path,
    target: &dyn SyncTarget,
    book_folder: &str,
    doc_id: &str,
    snap_id: &str,
) {
    let txt_rel = format!("{book_folder}/{META_DIR_NAME}/snapshots/{doc_id}/{snap_id}.txt");
    let json_rel = format!("{book_folder}/{META_DIR_NAME}/snapshots/{doc_id}/{snap_id}.json");
    if let Ok(bytes) = read_local_bytes(workspace_root, &txt_rel) {
        let _ = target.write_atomic(&txt_rel, &bytes);
    }
    if let Ok(bytes) = read_local_bytes(workspace_root, &json_rel) {
        let _ = target.write_atomic(&json_rel, &bytes);
    }
    let _ = list_snapshots;
}

fn push_book_meta_to_cloud(
    workspace_root: &Path,
    target: &dyn SyncTarget,
    book_folder: &str,
) -> Result<()> {
    let rel = format!("{book_folder}/{META_DIR_NAME}/{BOOK_FILE_NAME}");
    let bytes = read_local_bytes(workspace_root, &rel)?;
    target.write_atomic(&rel, &bytes)
}
