//! 从云端备份目录导入整座书库到本地（需求 FR-1.1、功能设计 §2.4 场景 C）。
//!
//! 核心保证：
//! - **整库唯一粒度**：1:1 复制全部符合白名单的作品（草稿、卷章 `.txt`、`_meta/book.json`、
//!   `_meta/daily_stats.json`、`_meta/snapshots/`、`_trash/` 及预留 `_worldbook/`）；
//! - **云目录全程只读**：导入过程绝不向源云目录写入或改动任何文件；
//! - **同名作品冲突保护**：若目标本地目录已存在同名作品，明确拦截报错而不静默覆盖；
//! - **自动建立基线与关联**：写入 `.mewse/workspace_state.json` 与初始 `.mewse/sync_baseline.json`。

use std::collections::HashMap;
use std::fs;
use std::path::Path;
use std::time::UNIX_EPOCH;

use crate::app::mount_and_remember;
use crate::book::meta::{
    is_reserved_entry, BookMeta, BOOK_FILE_NAME, DAILY_STATS_FILE_NAME, META_DIR_NAME,
    SNAPSHOTS_DIR_NAME, TRASH_DIR_NAME,
};
use crate::config::workspace::{workspace_state_path, SyncTargetConfig, WorkspaceState};
use crate::doc::content_sha256;
use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::atomic_write;
use crate::sync::ledger::{BaselineEntry, SyncBaseline, SyncLogLevel, SyncQueue};
use crate::sync::target::{
    resolve_safe_rel_path, scan_workspace_manifest, CloudFolderTarget, SyncEntryKind, SyncTarget,
};
use crate::sync::types::{
    CloudBookPreview, CloudWorkspaceImportResult, CloudWorkspaceInspect, SyncOverview,
    SyncStatusKind,
};

/// 只读检查云端备份目录结构，返回作品预览与统计信息。
pub fn inspect_cloud_workspace(cloud_path: &Path) -> Result<CloudWorkspaceInspect> {
    if !cloud_path.exists() || !cloud_path.is_dir() {
        return Ok(CloudWorkspaceInspect {
            cloud_path: cloud_path.display().to_string(),
            valid: false,
            books: Vec::new(),
            total_word_count: 0,
            message: "云端目录不存在或无法访问".to_string(),
        });
    }

    let manifest = scan_workspace_manifest(cloud_path)?;
    let mut book_folders: Vec<(String, BookMeta)> = Vec::new();
    let entries = fs::read_dir(cloud_path).map_err(|e| io_err("读取云端目录失败", &e))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if is_reserved_entry(name) {
            continue;
        }
        let book_file = path.join(META_DIR_NAME).join(BOOK_FILE_NAME);
        if !book_file.is_file() {
            continue;
        }
        if let Ok(meta) = BookMeta::load(&book_file) {
            book_folders.push((name.to_string(), meta));
        }
    }
    book_folders.sort_by_key(|a| std::cmp::Reverse(a.1.updated_at));

    let mut books = Vec::with_capacity(book_folders.len());
    for (folder, meta) in &book_folders {
        let prefix = format!("{folder}/");
        let snapshot_count = manifest
            .iter()
            .filter(|e| {
                e.rel_path.starts_with(&prefix)
                    && e.kind == SyncEntryKind::Snapshot
                    && e.rel_path.ends_with(".json")
            })
            .count();
        let trash_count = manifest
            .iter()
            .filter(|e| {
                e.rel_path.starts_with(&prefix)
                    && e.kind == SyncEntryKind::Trash
                    && e.rel_path.ends_with("/trash.json")
            })
            .count();
        let has_daily_stats = manifest
            .iter()
            .any(|e| e.rel_path == format!("{folder}/{META_DIR_NAME}/{DAILY_STATS_FILE_NAME}"));

        books.push(CloudBookPreview {
            book_id: meta.book_id.clone(),
            title: meta.title.clone(),
            author: meta.author.clone(),
            doc_count: meta.doc_count(),
            volume_count: meta.volumes.len(),
            word_count: meta.total_word_count(),
            snapshot_count,
            trash_count,
            has_daily_stats,
        });
    }

    let valid = !books.is_empty();
    let total_word_count = books.iter().map(|b| b.word_count).sum();
    let message = if valid {
        let names = books
            .iter()
            .take(3)
            .map(|b| b.title.as_str())
            .collect::<Vec<_>>()
            .join(" · ");
        if books.len() > 3 {
            format!(
                "发现 {} 部作品（{} 等），包含草稿箱、历史快照、回收站与码字热力图记录。导入不会改动云目录原文件。",
                books.len(),
                names
            )
        } else {
            format!(
                "发现 {} 部作品（{}），包含草稿箱、历史快照、回收站与码字热力图记录。导入不会改动云目录原文件。",
                books.len(),
                names
            )
        }
    } else {
        "未在该目录下发现规范 Mewse 作品（需包含 _meta/book.json）".to_string()
    };

    Ok(CloudWorkspaceInspect {
        cloud_path: cloud_path.display().to_string(),
        valid,
        books,
        total_word_count,
        message,
    })
}

/// 从云端备份目录全量导入整座书库到本地目标目录，并自动关联云目录与建立基线账本。
pub fn import_workspace_from_cloud(
    app_data_dir: &Path,
    cloud_path: &Path,
    local_target_path: &Path,
    now_ms: i64,
) -> Result<CloudWorkspaceImportResult> {
    if !cloud_path.exists() || !cloud_path.is_dir() {
        return Err(MewseError::SyncTargetUnavailable {
            path: cloud_path.display().to_string(),
            reason: "云备份目录不存在或无法访问".to_string(),
        });
    }

    let cloud_norm = crate::fs::echo_guard::normalize_watch_path(cloud_path);
    let local_norm = crate::fs::echo_guard::normalize_watch_path(local_target_path);
    if cloud_norm == local_norm {
        return Err(MewseError::invalid_file_name(
            "本地书库存放目录不能与源云备份目录相同",
        ));
    }

    let inspect = inspect_cloud_workspace(cloud_path)?;
    if !inspect.valid {
        return Err(MewseError::workspace_not_found(format!(
            "云端目录中未找到可导入的作品：{}",
            cloud_path.display()
        )));
    }

    // 读取云端所有合法条目前，先确保本地目标目录可建/可写，并检查同名作品冲突。
    if !local_target_path.exists() {
        fs::create_dir_all(local_target_path).map_err(|e| {
            MewseError::permission_denied(local_target_path, format!("无法创建本地书库目录：{e}"))
        })?;
    }
    if !local_target_path.is_dir() {
        return Err(MewseError::workspace_not_found(local_target_path));
    }

    let cloud_target = CloudFolderTarget::new(cloud_path);
    let manifest = cloud_target.list_manifest()?;

    // 校验本地目标目录中是否已存在同名作品文件夹（禁止静默覆盖）。
    let mut cloud_book_folders: Vec<String> = Vec::new();
    for entry in &manifest {
        if entry.kind == SyncEntryKind::Assistant {
            continue;
        }
        if let Some(folder) = entry.rel_path.split('/').next() {
            if !cloud_book_folders.iter().any(|f| f == folder) {
                cloud_book_folders.push(folder.to_string());
            }
        }
    }
    for folder in &cloud_book_folders {
        let local_book = local_target_path.join(folder);
        if local_book.exists() {
            return Err(MewseError::name_conflict(format!(
                "本地目标目录已存在同名作品文件夹「{folder}」，请选择空目录或先移除冲突"
            )));
        }
    }

    // 解析云端各作品的 bookId / docId 映射，以便写入完整 sync_baseline.json。
    let mut book_id_by_folder: HashMap<String, String> = HashMap::new();
    let mut doc_id_by_rel: HashMap<String, String> = HashMap::new();
    for folder in &cloud_book_folders {
        let rel_meta = format!("{folder}/{META_DIR_NAME}/{BOOK_FILE_NAME}");
        if let Ok(bytes) = cloud_target.read_bytes(&rel_meta) {
            if let Ok(meta) = serde_json::from_slice::<BookMeta>(&bytes) {
                book_id_by_folder.insert(folder.clone(), meta.book_id.clone());
                for d in &meta.drafts {
                    doc_id_by_rel.insert(
                        format!("{folder}/00_灵感与草稿箱/{}", d.file_name),
                        d.doc_id.clone(),
                    );
                }
                for v in &meta.volumes {
                    for c in &v.chapters {
                        doc_id_by_rel.insert(
                            format!("{folder}/{}/{}", v.folder_name, c.file_name),
                            c.doc_id.clone(),
                        );
                    }
                }
            }
        }
    }

    // 只读读取云端每份白名单文件并原子写入本地；先写非提交标记文件，确保快照 `.txt` 先于 `.json`。
    let mut ordered_manifest = manifest;
    ordered_manifest.sort_by_key(|item| {
        let is_commit_marker = (item.rel_path.contains(&format!("/{SNAPSHOTS_DIR_NAME}/"))
            && item.rel_path.ends_with(".json"))
            || (item.rel_path.contains(&format!("/{TRASH_DIR_NAME}/"))
                && item.rel_path.ends_with("/trash.json"));
        u8::from(is_commit_marker)
    });

    let mut baseline = SyncBaseline {
        last_synced_at: Some(now_ms),
        ..SyncBaseline::default()
    };
    let mut imported_files = 0usize;

    for item in &ordered_manifest {
        let bytes = cloud_target.read_bytes(&item.rel_path)?;
        let hash = content_sha256(&bytes);
        let dest = resolve_safe_rel_path(local_target_path, &item.rel_path)?;
        atomic_write(&dest, &bytes)?;

        let local_mtime_ms = fs::metadata(&dest)
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as i64)
            .unwrap_or(now_ms);
        let folder = item.rel_path.split('/').next().unwrap_or_default();

        baseline.entries.insert(
            item.rel_path.clone(),
            BaselineEntry {
                doc_id: doc_id_by_rel.get(&item.rel_path).cloned(),
                book_id: book_id_by_folder.get(folder).cloned(),
                content_hash: hash,
                size: bytes.len() as u64,
                local_mtime_ms,
                cloud_mtime_ms: item.mtime_ms,
            },
        );
        imported_files += 1;
    }

    // 挂载新本地书库、写入关联云目录配置与同步基线。
    let (config, snapshot, mut workspace_state) =
        mount_and_remember(app_data_dir, local_target_path)?;
    workspace_state.sync_target = Some(SyncTargetConfig::cloud_folder(
        cloud_path.display().to_string(),
    ));
    let ws_state_file = workspace_state_path(local_target_path);
    workspace_state.save(&ws_state_file)?;
    baseline.save(&SyncBaseline::path_for(local_target_path))?;

    let mut queue = SyncQueue::default();
    queue.push_log(
        now_ms,
        SyncLogLevel::Success,
        format!(
            "从云端导入 {} 部作品（{} 个文件）并建立同步基线",
            inspect.books.len(),
            imported_files
        ),
    );
    queue.save(&SyncQueue::path_for(local_target_path))?;

    let overview = SyncOverview {
        state: SyncStatusKind::Connected,
        cloud_path: Some(cloud_path.display().to_string()),
        check_on_open: workspace_state
            .sync_target
            .as_ref()
            .map(|s| s.check_on_open)
            .unwrap_or(true),
        auto_pull_clean_updates: workspace_state
            .sync_target
            .as_ref()
            .map(|s| s.auto_pull_clean_updates)
            .unwrap_or(false),
        last_synced_at: Some(now_ms),
        pending_push_count: 0,
        pending_pull_count: 0,
        conflict_count: 0,
        missing_count: 0,
        message: Some("已从云端导入整座书库并自动关联备份目录".to_string()),
        pending_updates: Vec::new(),
        missing_items: Vec::new(),
        conflicts: Vec::new(),
        logs: queue.logs,
        auto_applied_updates: Vec::new(),
        workspace_changed: true,
    };

    Ok(CloudWorkspaceImportResult {
        config,
        workspace: snapshot,
        workspace_state: WorkspaceState::load_or_default(&ws_state_file)?,
        imported_books: inspect.books.len(),
        imported_files,
        sync_overview: overview,
    })
}
