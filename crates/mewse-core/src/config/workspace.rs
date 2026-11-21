//! Level 2：书库 `.mewse/` 设备私有区（永不参与云端同步）。
//!
//! - `workspace_state.json`：云目录关联、上次打开作品/文档、阅读光标记忆；
//! - `sync_baseline.json` / `sync_queue.json`：V1 M5 使用，M1 仅预留路径常量。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::atomic_write;

/// 书库私有目录名。
pub const MEWSE_DIR_NAME: &str = ".mewse";
/// 书库状态文件名。
pub const WORKSPACE_STATE_FILE: &str = "workspace_state.json";
/// 同步基线账本文件名（M5 使用）。
pub const SYNC_BASELINE_FILE: &str = "sync_baseline.json";
/// 同步待推送队列文件名（M5 使用）。
pub const SYNC_QUEUE_FILE: &str = "sync_queue.json";
/// 书库状态 Schema 版本。
pub const WORKSPACE_SCHEMA_VERSION: u32 = 1;

fn default_schema_version() -> u32 {
    WORKSPACE_SCHEMA_VERSION
}

/// 云备份目录关联配置。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct SyncTargetConfig {
    pub kind: String,
    pub path: String,
    pub check_on_open: bool,
    pub auto_pull_clean_updates: bool,
}

impl SyncTargetConfig {
    pub fn cloud_folder(path: impl Into<String>) -> Self {
        Self {
            kind: "cloud_folder".to_string(),
            path: path.into(),
            check_on_open: true,
            auto_pull_clean_updates: false,
        }
    }
}

/// 阅读光标与滚动记忆。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DocCursor {
    pub scroll_top: f64,
    pub cursor_offset: u32,
}

/// 单部作品的视图状态。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct BookViewState {
    pub last_opened_doc_id: Option<String>,
    #[serde(default)]
    pub is_split: bool,
    pub reference_doc_id: Option<String>,
    #[serde(default)]
    pub sidebar_collapsed: bool,
    #[serde(default)]
    pub collapsed_volume_ids: Vec<String>,
    #[serde(default)]
    pub doc_cursors: std::collections::BTreeMap<String, DocCursor>,
}

/// Level 2 书库状态。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceState {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub sync_target: Option<SyncTargetConfig>,
    pub last_opened_book_id: Option<String>,
    #[serde(default)]
    pub book_view_states: std::collections::BTreeMap<String, BookViewState>,
}

impl Default for WorkspaceState {
    fn default() -> Self {
        Self {
            schema_version: WORKSPACE_SCHEMA_VERSION,
            sync_target: None,
            last_opened_book_id: None,
            book_view_states: std::collections::BTreeMap::new(),
        }
    }
}

impl WorkspaceState {
    pub fn load(path: &Path) -> Result<Option<Self>> {
        if !path.exists() {
            return Ok(None);
        }
        let bytes = std::fs::read(path).map_err(|e| io_err("读取书库状态失败", &e))?;
        if bytes.iter().all(|b| b.is_ascii_whitespace()) {
            return Ok(None);
        }
        match serde_json::from_slice::<Self>(&bytes) {
            Ok(state) => Ok(Some(state)),
            Err(err) => Err(MewseError::CorruptionRecovered {
                message: format!("书库状态文件无法解析：{err}"),
            }),
        }
    }

    /// 读取或返回默认值；损坏时保留原文件（扩展名改为 `.corrupt`）并重建。
    pub fn load_or_default(path: &Path) -> Result<Self> {
        match Self::load(path) {
            Ok(Some(state)) => Ok(state),
            Ok(None) => Ok(Self::default()),
            Err(MewseError::CorruptionRecovered { .. }) => {
                let backup = path.with_extension("corrupt.json");
                let _ = std::fs::rename(path, backup);
                Ok(Self::default())
            }
            Err(err) => Err(err),
        }
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|e| MewseError::internal_io(format!("序列化书库状态失败：{e}")))?;
        atomic_write(path, &bytes)
    }
}

/// 书库私有目录路径。
pub fn mewse_dir(root: &Path) -> PathBuf {
    root.join(MEWSE_DIR_NAME)
}

/// `workspace_state.json` 路径。
pub fn workspace_state_path(root: &Path) -> PathBuf {
    mewse_dir(root).join(WORKSPACE_STATE_FILE)
}

/// `.mewse/` 目录缺失时创建（含父级书库根目录）。
pub fn ensure_mewse_dir(root: &Path) -> Result<PathBuf> {
    let dir = mewse_dir(root);
    std::fs::create_dir_all(&dir).map_err(|e| io_err("创建 .mewse 私有目录失败", &e))?;
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_state_is_empty_and_versioned() {
        let state = WorkspaceState::default();
        assert_eq!(state.schema_version, WORKSPACE_SCHEMA_VERSION);
        assert!(state.sync_target.is_none());
        assert!(state.book_view_states.is_empty());
    }

    #[test]
    fn roundtrip_with_cloud_target_and_cursors() {
        let dir = crate::test_support::tempdir();
        ensure_mewse_dir(dir.path()).unwrap();
        let path = workspace_state_path(dir.path());

        let mut state = WorkspaceState {
            sync_target: Some(SyncTargetConfig::cloud_folder(
                "C:/Users/Author/OneDrive/MewseBackup",
            )),
            last_opened_book_id: Some("book-a1b2c3".to_string()),
            ..WorkspaceState::default()
        };
        let view = state
            .book_view_states
            .entry("book-a1b2c3".to_string())
            .or_default();
        view.last_opened_doc_id = Some("doc-ch05".to_string());
        view.collapsed_volume_ids.push("vol-02".to_string());
        view.doc_cursors.insert(
            "doc-ch05".to_string(),
            DocCursor {
                scroll_top: 420.0,
                cursor_offset: 128,
            },
        );
        state.save(&path).unwrap();

        let loaded = WorkspaceState::load(&path).unwrap().unwrap();
        assert_eq!(loaded, state);
    }

    #[test]
    fn missing_file_returns_none_then_default() {
        let dir = crate::test_support::tempdir();
        let path = workspace_state_path(dir.path());
        assert!(WorkspaceState::load(&path).unwrap().is_none());
        let state = WorkspaceState::load_or_default(&path).unwrap();
        assert_eq!(state, WorkspaceState::default());
    }

    #[test]
    fn corrupt_state_is_quarantined_and_rebuilt() {
        let dir = crate::test_support::tempdir();
        ensure_mewse_dir(dir.path()).unwrap();
        let path = workspace_state_path(dir.path());
        std::fs::write(&path, b"<<<not json").unwrap();

        let state = WorkspaceState::load_or_default(&path).unwrap();
        assert_eq!(state, WorkspaceState::default());
        assert!(dir
            .path()
            .join(".mewse/workspace_state.corrupt.json")
            .exists());
    }

    #[test]
    fn mewse_dir_is_hidden_directory() {
        let dir = crate::test_support::tempdir();
        let created = ensure_mewse_dir(dir.path()).unwrap();
        assert_eq!(created, dir.path().join(".mewse"));
        assert!(created.is_dir());
    }
}
