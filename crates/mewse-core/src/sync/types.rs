//! 双向云备份同步引擎的强类型数据契约（与前端 `src/types/ipc.ts` 1:1 对齐）。

use serde::{Deserialize, Serialize};

use crate::app::{BootstrapResult, WorkspaceSnapshot};
use crate::book::tree::BookTree;
use crate::config::app::AppConfig;
use crate::config::workspace::WorkspaceState;
use crate::snapshot::{SnapshotDiff, SnapshotMeta};
use crate::sync::ledger::SyncLogEntry;

/// 状态栏与书架云朵状态枚举（功能设计 §4.4.8、架构 §9.2）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncStatusKind {
    Unlinked,
    Connected,
    Syncing,
    PendingPush,
    PendingPull,
    PendingOffline,
    Conflict,
    Error,
}

/// 仅云端有更新（本地未改）的待拉取条目。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudUpdateItem {
    pub rel_path: String,
    pub book_id: String,
    pub book_title: String,
    pub doc_id: Option<String>,
    pub title: String,
    pub location_label: String,
    pub cloud_mtime_ms: i64,
    pub word_count: Option<u64>,
    pub content_hash: String,
}

/// 单端缺失类型（默认绝不静默删除任何一方）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MissingKind {
    /// 云端缺少、本地存在（可能是网盘同步延迟或云端被删）。
    CloudMissing,
    /// 本地缺少、云端存在（可能是本地误删或新环境）。
    LocalMissing,
}

/// 待用户显式裁决的单端缺失条目。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MissingItem {
    pub kind: MissingKind,
    pub rel_path: String,
    pub book_id: String,
    pub book_title: String,
    pub doc_id: Option<String>,
    pub title: String,
    pub location_label: String,
}

/// 双端分叉冲突条目（含左右行/词级 Diff）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncConflictItem {
    pub conflict_id: String,
    pub rel_path: String,
    pub book_id: String,
    pub book_title: String,
    pub doc_id: String,
    pub title: String,
    pub location_label: String,
    pub local_content: String,
    pub cloud_content: String,
    pub local_updated_at: i64,
    pub cloud_updated_at: i64,
    pub diff: SnapshotDiff,
}

/// 从云端实际拉取并写回本地的文档结果（供前端对已打开且 Clean 的画布热刷新）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AppliedCloudDoc {
    pub book_id: String,
    pub doc_id: String,
    pub rel_path: String,
    pub content: String,
    pub content_hash: String,
    pub word_count: u64,
    pub cjk_count: u64,
}

/// 云同步全局概览（驱动书架、状态栏云朵、云同步浮层与弹窗）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncOverview {
    pub state: SyncStatusKind,
    pub cloud_path: Option<String>,
    pub check_on_open: bool,
    pub auto_pull_clean_updates: bool,
    pub last_synced_at: Option<i64>,
    pub pending_push_count: usize,
    pub pending_pull_count: usize,
    pub conflict_count: usize,
    pub missing_count: usize,
    pub message: Option<String>,
    pub pending_updates: Vec<CloudUpdateItem>,
    pub missing_items: Vec<MissingItem>,
    pub conflicts: Vec<SyncConflictItem>,
    pub logs: Vec<SyncLogEntry>,
    pub auto_applied_updates: Vec<AppliedCloudDoc>,
    /// 本次同步是否变动了本地作品列表或目录树（前端据此刷新书架/目录）。
    pub workspace_changed: bool,
}

impl SyncOverview {
    pub fn unlinked(logs: Vec<SyncLogEntry>) -> Self {
        Self {
            state: SyncStatusKind::Unlinked,
            cloud_path: None,
            check_on_open: true,
            auto_pull_clean_updates: false,
            last_synced_at: None,
            pending_push_count: 0,
            pending_pull_count: 0,
            conflict_count: 0,
            missing_count: 0,
            message: Some("尚未关联云备份目录".to_string()),
            pending_updates: Vec::new(),
            missing_items: Vec::new(),
            conflicts: Vec::new(),
            logs,
            auto_applied_updates: Vec::new(),
            workspace_changed: false,
        }
    }
}

/// 同步执行选项。
#[derive(Debug, Clone, Copy, Default)]
pub struct SyncRunOptions {
    /// `true` 表示忽略 `(size, mtime)` 预筛，强行读取校验 SHA-256（用于手动「立即同步」）。
    pub force_hash_check: bool,
    /// `true` 表示允许直接拉取仅云端更新并自动留存 `pre_cloud_update` 快照。
    pub apply_clean_cloud_updates: bool,
    /// `true` 表示仅增量推送本地 `PendingSet` 涉及的变更（不主动拉取云端未改动部分）。
    pub push_only: bool,
}

/// 冲突仲裁三选一动作。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncConflictResolution {
    KeepLocal,
    UseCloud,
    SaveCopy,
}

impl SyncConflictResolution {
    pub fn parse_lossy(raw: &str) -> crate::error::Result<Self> {
        match raw.trim() {
            "keep_local" | "keepLocal" | "local" => Ok(Self::KeepLocal),
            "use_cloud" | "useCloud" | "cloud" => Ok(Self::UseCloud),
            "save_copy" | "saveCopy" | "draft" => Ok(Self::SaveCopy),
            other => Err(crate::error::MewseError::invalid_file_name(format!(
                "未知的冲突仲裁选项：{other}"
            ))),
        }
    }
}

/// 冲突仲裁返回结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncResolutionResult {
    pub overview: SyncOverview,
    pub book_id: String,
    pub doc_id: String,
    pub content: String,
    pub content_hash: String,
    pub word_count: u64,
    pub cjk_count: u64,
    pub snapshot: Option<SnapshotMeta>,
    pub copy_doc_id: Option<String>,
    pub tree: Option<BookTree>,
}

/// 单端缺失确认动作。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MissingResolutionAction {
    /// 云端缺失时：把本地版本重新备份到云端。
    RebackupToCloud,
    /// 云端缺失时：按云端删除移入本地回收站。
    MoveToLocalTrash,
    /// 本地缺失时：从云端恢复到本地。
    RestoreFromCloud,
    /// 本地缺失时：确认删除云端副本。
    DeleteCloudCopy,
}

impl MissingResolutionAction {
    pub fn parse_lossy(raw: &str) -> crate::error::Result<Self> {
        match raw.trim() {
            "rebackup_to_cloud" | "rebackupToCloud" => Ok(Self::RebackupToCloud),
            "move_to_local_trash" | "moveToLocalTrash" => Ok(Self::MoveToLocalTrash),
            "restore_from_cloud" | "restoreFromCloud" => Ok(Self::RestoreFromCloud),
            "delete_cloud_copy" | "deleteCloudCopy" => Ok(Self::DeleteCloudCopy),
            other => Err(crate::error::MewseError::invalid_file_name(format!(
                "未知的缺失处理动作：{other}"
            ))),
        }
    }
}

/// 拉取确认后的返回载荷。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApplyCloudUpdatesResult {
    pub overview: SyncOverview,
    pub applied: Vec<AppliedCloudDoc>,
}

/// 云端目录预检中的单部作品摘要。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudBookPreview {
    pub book_id: String,
    pub title: String,
    pub author: String,
    pub doc_count: usize,
    pub volume_count: usize,
    pub word_count: u64,
    pub snapshot_count: usize,
    pub trash_count: usize,
    pub has_daily_stats: bool,
}

/// 云端整库检查结果（用于首次引导 / 切换书库弹窗预览，全程只读）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudWorkspaceInspect {
    pub cloud_path: String,
    pub valid: bool,
    pub books: Vec<CloudBookPreview>,
    pub total_word_count: u64,
    pub message: String,
}

/// 从云端备份目录导入整座书库的结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloudWorkspaceImportResult {
    pub config: AppConfig,
    pub workspace: WorkspaceSnapshot,
    pub workspace_state: WorkspaceState,
    pub imported_books: usize,
    pub imported_files: usize,
    pub sync_overview: SyncOverview,
}

impl From<&CloudWorkspaceImportResult> for BootstrapResult {
    fn from(value: &CloudWorkspaceImportResult) -> Self {
        Self {
            config: value.config.clone(),
            workspace: Some(value.workspace.clone()),
            workspace_state: Some(value.workspace_state.clone()),
            is_first_launch: false,
        }
    }
}
