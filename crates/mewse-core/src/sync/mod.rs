//! 双向云备份同步引擎入口：管理书库关联云目录、同步锁协调、快慢双路径队列与公共 API。
//!
//! 子模块分工：
//! - [`target`]：`SyncTarget` 抽象层、目录白名单、`CloudFolderTarget` 与两段式批量移动；
//! - [`ledger`]：`.mewse/sync_baseline.json` 与 `.mewse/sync_queue.json`；
//! - [`merge`]：`daily_stats.json` 设备分桶合并与 `book.json` 结构无冲突合并；
//! - [`engine`]：三向比对状态机与百章级移动识别；
//! - [`resolve`]：更新确认拉取、冲突三选一仲裁与单端缺失确认处置；
//! - [`cloud_import`]：从云端备份目录只读预检与整库导入到本地。

pub mod cloud_import;
pub mod engine;
pub mod ledger;
pub mod merge;
pub mod resolve;
pub mod target;
pub mod types;

#[cfg(test)]
mod tests;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::book::meta::{BookLayout, BOOK_FILE_NAME, META_DIR_NAME};
use crate::book::tree::BookTreeStore;
use crate::config::workspace::{workspace_state_path, SyncTargetConfig, WorkspaceState};
use crate::doc::SaveCoordinator;
use crate::error::{MewseError, Result};
use crate::fs::echo_guard::normalize_watch_path;
use crate::sync::ledger::{SyncBaseline, SyncLogLevel, SyncQueue};
use crate::sync::target::CloudFolderTarget;

pub use cloud_import::{import_workspace_from_cloud, inspect_cloud_workspace};
pub use engine::{build_cached_overview, push_pending_fast, run_sync_with_target};
pub use ledger::{BaselineEntry, SyncLogEntry};
pub use resolve::{
    apply_cloud_updates_with_target, resolve_missing_item_with_target,
    resolve_sync_conflict_with_target,
};
pub use target::{classify_sync_path, RemoteEntryMeta, SyncEntryKind, SyncTarget};
pub use types::{
    AppliedCloudDoc, ApplyCloudUpdatesResult, CloudBookPreview, CloudUpdateItem,
    CloudWorkspaceImportResult, CloudWorkspaceInspect, MissingItem, MissingKind,
    MissingResolutionAction, SyncConflictItem, SyncConflictResolution, SyncOverview,
    SyncResolutionResult, SyncRunOptions, SyncStatusKind,
};

/// 书库级同步协调器：按书库路径串行加锁，确保后台慢路径、手动同步与冲突仲裁绝不并发打架。
#[derive(Debug, Default)]
pub struct SyncCoordinator {
    workspace_locks: Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>,
}

impl SyncCoordinator {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock_for(&self, workspace_root: &Path) -> Arc<Mutex<()>> {
        let key = normalize_watch_path(workspace_root);
        let mut map = self
            .workspace_locks
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        map.entry(key)
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    pub fn with_lock<T>(&self, workspace_root: &Path, f: impl FnOnce() -> Result<T>) -> Result<T> {
        let mutex = self.lock_for(workspace_root);
        let _guard = mutex.lock().unwrap_or_else(|poison| poison.into_inner());
        f()
    }

    /// 获取当前同步状态概览（可选触发一次云端预检）。
    pub fn overview(
        &self,
        save_coord: &SaveCoordinator,
        workspace_root: &Path,
        device_id: &str,
        check_cloud: bool,
        now_ms: i64,
    ) -> Result<SyncOverview> {
        self.with_lock(workspace_root, || {
            let ws_state = WorkspaceState::load_or_default(&workspace_state_path(workspace_root))?;
            let Some(cfg) = ws_state.sync_target else {
                let queue = SyncQueue::load_or_default(&SyncQueue::path_for(workspace_root))?;
                return Ok(SyncOverview::unlinked(queue.logs));
            };
            if !check_cloud {
                return build_cached_overview(workspace_root, None);
            }
            let target = CloudFolderTarget::new(&cfg.path);
            run_sync_with_target(
                workspace_root,
                &target,
                &save_coord.echo_guard(),
                device_id,
                SyncRunOptions {
                    force_hash_check: false,
                    apply_clean_cloud_updates: false,
                    push_only: false,
                },
                now_ms,
            )
        })
    }

    /// 关联或更换云备份目录，并立即执行一次全量基线对齐检查。
    pub fn set_sync_target(
        &self,
        save_coord: &SaveCoordinator,
        workspace_root: &Path,
        cloud_path: &Path,
        device_id: &str,
        now_ms: i64,
    ) -> Result<SyncOverview> {
        let ws_norm = normalize_watch_path(workspace_root);
        let cloud_norm = normalize_watch_path(cloud_path);
        if ws_norm == cloud_norm {
            return Err(MewseError::invalid_file_name(
                "云备份目录不能与本地主书库相同",
            ));
        }
        if !cloud_path.exists() {
            std::fs::create_dir_all(cloud_path).map_err(|e| MewseError::SyncTargetUnavailable {
                path: cloud_path.display().to_string(),
                reason: format!("无法创建云备份目录：{e}"),
            })?;
        }
        let target = CloudFolderTarget::new(cloud_path);
        if !target.probe_writable()? {
            return Err(MewseError::SyncTargetUnavailable {
                path: cloud_path.display().to_string(),
                reason: "该目录不可写，请检查云盘权限或路径".to_string(),
            });
        }

        self.with_lock(workspace_root, || {
            let state_path = workspace_state_path(workspace_root);
            let mut ws_state = WorkspaceState::load_or_default(&state_path)?;
            let prev = ws_state.sync_target.take();
            let mut next_cfg = SyncTargetConfig::cloud_folder(cloud_path.display().to_string());
            if let Some(old) = prev {
                next_cfg.check_on_open = old.check_on_open;
                next_cfg.auto_pull_clean_updates = old.auto_pull_clean_updates;
                // 若更换到了新云目录，清掉旧目录的基线以便重新对齐。
                if normalize_watch_path(Path::new(&old.path)) != cloud_norm {
                    let _ = SyncBaseline::default().save(&SyncBaseline::path_for(workspace_root));
                }
            }
            ws_state.sync_target = Some(next_cfg);
            ws_state.save(&state_path)?;

            let queue_path = SyncQueue::path_for(workspace_root);
            let mut queue = SyncQueue::load_or_default(&queue_path)?;
            queue.push_log(
                now_ms,
                SyncLogLevel::Info,
                format!("已关联云备份目录：{}", cloud_path.display()),
            );
            queue.save(&queue_path)?;

            run_sync_with_target(
                workspace_root,
                &target,
                &save_coord.echo_guard(),
                device_id,
                SyncRunOptions {
                    force_hash_check: false,
                    apply_clean_cloud_updates: false,
                    push_only: false,
                },
                now_ms,
            )
        })
    }

    /// 解除云备份关联（绝不删除本地书库或云目录中的任何文稿）。
    pub fn unlink_sync_target(&self, workspace_root: &Path, now_ms: i64) -> Result<SyncOverview> {
        self.with_lock(workspace_root, || {
            let state_path = workspace_state_path(workspace_root);
            let mut ws_state = WorkspaceState::load_or_default(&state_path)?;
            ws_state.sync_target = None;
            ws_state.save(&state_path)?;

            let _ = SyncBaseline::default().save(&SyncBaseline::path_for(workspace_root));
            let queue_path = SyncQueue::path_for(workspace_root);
            let mut queue = SyncQueue::load_or_default(&queue_path)?;
            queue.pending_paths.clear();
            queue.intentional_deletes.clear();
            queue.intentional_deleted_doc_ids.clear();
            queue.intentional_deleted_books.clear();
            queue.push_log(now_ms, SyncLogLevel::Info, "已解除云备份目录关联");
            queue.save(&queue_path)?;

            Ok(SyncOverview::unlinked(queue.logs))
        })
    }

    /// 更新同步检测偏好（打开书库检查 / 仅云端更新时自动拉取）。
    pub fn update_sync_settings(
        &self,
        workspace_root: &Path,
        check_on_open: Option<bool>,
        auto_pull_clean_updates: Option<bool>,
    ) -> Result<SyncOverview> {
        self.with_lock(workspace_root, || {
            let state_path = workspace_state_path(workspace_root);
            let mut ws_state = WorkspaceState::load_or_default(&state_path)?;
            if let Some(cfg) = ws_state.sync_target.as_mut() {
                if let Some(v) = check_on_open {
                    cfg.check_on_open = v;
                }
                if let Some(v) = auto_pull_clean_updates {
                    cfg.auto_pull_clean_updates = v;
                }
                ws_state.save(&state_path)?;
            }
            build_cached_overview(workspace_root, None)
        })
    }

    /// 本地快路径落盘后登记变更文件进入 `PendingSet`（仅当已关联云目录时生效）。
    pub fn record_local_changes<I, S>(&self, workspace_root: &Path, rel_paths: I)
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        let _ = self.with_lock(workspace_root, || {
            let ws_state = WorkspaceState::load_or_default(&workspace_state_path(workspace_root))?;
            if ws_state.sync_target.is_none() {
                return Ok(());
            }
            let queue_path = SyncQueue::path_for(workspace_root);
            let mut queue = SyncQueue::load_or_default(&queue_path)?;
            queue.enqueue_paths(rel_paths);
            queue.save(&queue_path)
        });
    }

    /// 登记一次本地单篇文档保存入 `PendingSet`。
    pub fn record_doc_saved(&self, workspace_root: &Path, book_id: &str, doc_id: &str) {
        if let Ok(store) = BookTreeStore::open(workspace_root, book_id) {
            let book_folder = store
                .root
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            if book_folder.is_empty() {
                return;
            }
            let mut rels = vec![
                format!("{book_folder}/{META_DIR_NAME}/{BOOK_FILE_NAME}"),
                format!("{book_folder}/{META_DIR_NAME}/daily_stats.json"),
            ];
            if let Some((parent, vol_id, node)) = store.find_doc(doc_id) {
                if let Ok(abs) = store.doc_path(&node, parent, vol_id.as_deref()) {
                    if let Ok(rel) = abs.strip_prefix(workspace_root) {
                        rels.push(rel.to_string_lossy().replace('\\', "/"));
                    }
                }
            }
            self.record_local_changes(workspace_root, rels);
        }
    }

    /// 登记一次整部作品目录改动（新建/导入/重排/回收站恢复等）进入 `PendingSet`。
    pub fn record_book_activity(&self, workspace_root: &Path, book_id: &str) {
        if let Ok(store) = BookTreeStore::open(workspace_root, book_id) {
            let book_folder = store
                .root
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            if book_folder.is_empty() {
                return;
            }
            let layout = BookLayout::new(&store.root);
            let mut rels = vec![format!("{book_folder}/{META_DIR_NAME}/{BOOK_FILE_NAME}")];
            if layout.daily_stats_file().is_file() {
                rels.push(format!("{book_folder}/{META_DIR_NAME}/daily_stats.json"));
            }
            // 添加最新活动文档与最近回收站/快照索引，保证快路径不遗漏。
            if let Ok(manifest) = target::scan_workspace_manifest(workspace_root) {
                let prefix = format!("{book_folder}/");
                for entry in manifest {
                    if entry.rel_path.starts_with(&prefix) {
                        rels.push(entry.rel_path);
                    }
                }
            }
            self.record_local_changes(workspace_root, rels);
        }
    }

    /// 登记本机软件内主动软删除/彻底删除（区分外部意外缺失）。
    pub fn record_intentional_delete(
        &self,
        workspace_root: &Path,
        rel_path: &str,
        doc_id: Option<&str>,
    ) {
        let _ = self.with_lock(workspace_root, || {
            let ws_state = WorkspaceState::load_or_default(&workspace_state_path(workspace_root))?;
            if ws_state.sync_target.is_none() {
                return Ok(());
            }
            let queue_path = SyncQueue::path_for(workspace_root);
            let mut queue = SyncQueue::load_or_default(&queue_path)?;
            queue.mark_intentional_delete(rel_path, doc_id);
            queue.save(&queue_path)
        });
    }

    /// 登记本机软件内主动删除或移出整部作品。
    pub fn record_intentional_book_delete(
        &self,
        workspace_root: &Path,
        book_id: &str,
        book_folder: &str,
    ) {
        let _ = self.with_lock(workspace_root, || {
            let ws_state = WorkspaceState::load_or_default(&workspace_state_path(workspace_root))?;
            if ws_state.sync_target.is_none() {
                return Ok(());
            }
            let queue_path = SyncQueue::path_for(workspace_root);
            let mut queue = SyncQueue::load_or_default(&queue_path)?;
            queue.mark_intentional_book_delete(book_id, book_folder);
            queue.save(&queue_path)
        });
    }

    /// 手动「立即同步」或全库深度检查。
    pub fn sync_now(
        &self,
        save_coord: &SaveCoordinator,
        workspace_root: &Path,
        device_id: &str,
        force_hash_check: bool,
        now_ms: i64,
    ) -> Result<SyncOverview> {
        self.with_lock(workspace_root, || {
            let ws_state = WorkspaceState::load_or_default(&workspace_state_path(workspace_root))?;
            let Some(cfg) = ws_state.sync_target else {
                let queue = SyncQueue::load_or_default(&SyncQueue::path_for(workspace_root))?;
                return Ok(SyncOverview::unlinked(queue.logs));
            };
            let target = CloudFolderTarget::new(&cfg.path);
            run_sync_with_target(
                workspace_root,
                &target,
                &save_coord.echo_guard(),
                device_id,
                SyncRunOptions {
                    force_hash_check,
                    apply_clean_cloud_updates: false,
                    push_only: false,
                },
                now_ms,
            )
        })
    }

    /// 慢路径防抖推送：仅增量推送 `PendingSet`。
    pub fn push_pending(
        &self,
        save_coord: &SaveCoordinator,
        workspace_root: &Path,
        device_id: &str,
        now_ms: i64,
    ) -> Result<SyncOverview> {
        self.with_lock(workspace_root, || {
            let ws_state = WorkspaceState::load_or_default(&workspace_state_path(workspace_root))?;
            let Some(cfg) = ws_state.sync_target else {
                let queue = SyncQueue::load_or_default(&SyncQueue::path_for(workspace_root))?;
                return Ok(SyncOverview::unlinked(queue.logs));
            };
            let target = CloudFolderTarget::new(&cfg.path);
            push_pending_fast(
                workspace_root,
                &target,
                &save_coord.echo_guard(),
                device_id,
                now_ms,
            )
        })
    }

    /// 确认拉取云端更新文件列表。
    pub fn apply_cloud_updates(
        &self,
        save_coord: &SaveCoordinator,
        workspace_root: &Path,
        rel_paths: &[String],
        device_id: &str,
        now_ms: i64,
    ) -> Result<ApplyCloudUpdatesResult> {
        self.with_lock(workspace_root, || {
            let ws_state = WorkspaceState::load_or_default(&workspace_state_path(workspace_root))?;
            let Some(cfg) = ws_state.sync_target else {
                return Err(MewseError::SyncTargetUnavailable {
                    path: String::new(),
                    reason: "尚未关联云备份目录".to_string(),
                });
            };
            let target = CloudFolderTarget::new(&cfg.path);
            apply_cloud_updates_with_target(
                workspace_root,
                &target,
                &save_coord.echo_guard(),
                rel_paths,
                device_id,
                now_ms,
            )
        })
    }

    /// 仲裁单条双端冲突。
    #[allow(clippy::too_many_arguments)]
    pub fn resolve_conflict(
        &self,
        save_coord: &SaveCoordinator,
        workspace_root: &Path,
        rel_path: &str,
        resolution: SyncConflictResolution,
        local_content_override: Option<&str>,
        device_id: &str,
        now_ms: i64,
    ) -> Result<SyncResolutionResult> {
        self.with_lock(workspace_root, || {
            let ws_state = WorkspaceState::load_or_default(&workspace_state_path(workspace_root))?;
            let Some(cfg) = ws_state.sync_target else {
                return Err(MewseError::SyncTargetUnavailable {
                    path: String::new(),
                    reason: "尚未关联云备份目录".to_string(),
                });
            };
            let target = CloudFolderTarget::new(&cfg.path);
            resolve_sync_conflict_with_target(
                save_coord,
                workspace_root,
                &target,
                rel_path,
                resolution,
                local_content_override,
                device_id,
                now_ms,
            )
        })
    }

    /// 确认单端缺失处理动作。
    pub fn resolve_missing(
        &self,
        save_coord: &SaveCoordinator,
        workspace_root: &Path,
        rel_path: &str,
        action: MissingResolutionAction,
        device_id: &str,
        now_ms: i64,
    ) -> Result<SyncOverview> {
        self.with_lock(workspace_root, || {
            let ws_state = WorkspaceState::load_or_default(&workspace_state_path(workspace_root))?;
            let Some(cfg) = ws_state.sync_target else {
                return Err(MewseError::SyncTargetUnavailable {
                    path: String::new(),
                    reason: "尚未关联云备份目录".to_string(),
                });
            };
            let target = CloudFolderTarget::new(&cfg.path);
            resolve_missing_item_with_target(
                workspace_root,
                &target,
                &save_coord.echo_guard(),
                rel_path,
                action,
                device_id,
                now_ms,
            )
        })
    }
}
