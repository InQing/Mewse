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

/// 双栏分屏左栏默认占比（架构 §4.2 `splitRatio`）。
pub const DEFAULT_SPLIT_RATIO: f64 = 0.46;
/// 双栏分屏左栏占比下限：再窄则正文不可读。
pub const SPLIT_RATIO_MIN: f64 = 0.2;
/// 双栏分屏左栏占比上限。
pub const SPLIT_RATIO_MAX: f64 = 0.8;

/// `split_ratio` 的 serde 缺省值：旧版 `workspace_state.json` 无此字段时回落到 0.46。
pub fn default_split_ratio() -> f64 {
    DEFAULT_SPLIT_RATIO
}

/// 把任意输入钳制到可读区间；`NaN` / 无穷等非法值回落到默认比例。
pub fn clamp_split_ratio(ratio: f64) -> f64 {
    if !ratio.is_finite() {
        return DEFAULT_SPLIT_RATIO;
    }
    ratio.clamp(SPLIT_RATIO_MIN, SPLIT_RATIO_MAX)
}

/// 反序列化时即钳制，避免手改 / 旧版文件把不可读比例带进内存；显式 `null` 回落到默认值。
fn deserialize_split_ratio<'de, D>(deserializer: D) -> std::result::Result<f64, D::Error>
where
    D: serde::Deserializer<'de>,
{
    let raw = Option::<f64>::deserialize(deserializer)?;
    Ok(raw.map(clamp_split_ratio).unwrap_or(DEFAULT_SPLIT_RATIO))
}

/// 单部作品的视图状态。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BookViewState {
    pub last_opened_doc_id: Option<String>,
    #[serde(default)]
    pub is_split: bool,
    /// 双栏分屏左栏占比（0.2–0.8，默认 0.46）。
    #[serde(
        default = "default_split_ratio",
        deserialize_with = "deserialize_split_ratio"
    )]
    pub split_ratio: f64,
    pub reference_doc_id: Option<String>,
    #[serde(default)]
    pub sidebar_collapsed: bool,
    #[serde(default)]
    pub collapsed_volume_ids: Vec<String>,
    #[serde(default)]
    pub doc_cursors: std::collections::BTreeMap<String, DocCursor>,
}

impl Default for BookViewState {
    fn default() -> Self {
        Self {
            last_opened_doc_id: None,
            is_split: false,
            split_ratio: default_split_ratio(),
            reference_doc_id: None,
            sidebar_collapsed: false,
            collapsed_volume_ids: Vec::new(),
            doc_cursors: std::collections::BTreeMap::new(),
        }
    }
}

/// 单部作品视图状态的局部更新补丁（字段为 `None` 表示不修改）。
///
/// `reference_doc_id` 使用双层 `Option` 区分“未提供”与“显式置空”：
/// 缺省 → `None`；JSON `null` → `Some(None)`；具体 ID → `Some(Some(id))`。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookViewStatePatch {
    pub is_split: Option<bool>,
    #[serde(default, deserialize_with = "deserialize_present_option")]
    pub reference_doc_id: Option<Option<String>>,
    pub split_ratio: Option<f64>,
    pub sidebar_collapsed: Option<bool>,
    pub collapsed_volume_ids: Option<Vec<String>>,
}

/// 把“字段存在但值为 `null`”解析为 `Some(None)`，与“字段缺省”的 `None` 区分开。
fn deserialize_present_option<'de, D, T>(
    deserializer: D,
) -> std::result::Result<Option<Option<T>>, D::Error>
where
    D: serde::Deserializer<'de>,
    T: Deserialize<'de>,
{
    Option::<T>::deserialize(deserializer).map(Some)
}

/// 书架「每日一句」本地展示缓存（仅存在本机 `.mewse/workspace_state.json`，绝不参与云同步）。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DailyQuoteCache {
    pub date: String,
    pub entry_id: String,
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
    #[serde(default)]
    pub daily_quote: Option<DailyQuoteCache>,
}

impl Default for WorkspaceState {
    fn default() -> Self {
        Self {
            schema_version: WORKSPACE_SCHEMA_VERSION,
            sync_target: None,
            last_opened_book_id: None,
            book_view_states: std::collections::BTreeMap::new(),
            daily_quote: None,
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

    /// 局部更新某部作品的视图状态，返回该作品更新后的完整视图。
    ///
    /// - 仅修改补丁中出现的字段，未提供的字段保持原值；
    /// - `split_ratio` 一律钳制到 `0.2..=0.8`（非法值回落 0.46）；
    /// - 不落盘，调用方需自行 `save`。
    pub fn patch_book_view(&mut self, book_id: &str, patch: BookViewStatePatch) -> &BookViewState {
        let view = self
            .book_view_states
            .entry(book_id.to_string())
            .or_default();
        if let Some(is_split) = patch.is_split {
            view.is_split = is_split;
        }
        if let Some(reference_doc_id) = patch.reference_doc_id {
            view.reference_doc_id = reference_doc_id;
        }
        if let Some(split_ratio) = patch.split_ratio {
            view.split_ratio = clamp_split_ratio(split_ratio);
        }
        if let Some(sidebar_collapsed) = patch.sidebar_collapsed {
            view.sidebar_collapsed = sidebar_collapsed;
        }
        if let Some(collapsed_volume_ids) = patch.collapsed_volume_ids {
            view.collapsed_volume_ids = collapsed_volume_ids;
        }
        view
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

    #[test]
    fn legacy_book_view_state_without_split_ratio_defaults_to_0_46() {
        // 旧版文件没有 `splitRatio` 字段，必须能正常反序列化并回落到 0.46。
        let legacy = r#"{
            "schemaVersion": 1,
            "syncTarget": null,
            "lastOpenedBookId": "book-a1b2c3",
            "bookViewStates": {
                "book-a1b2c3": {
                    "lastOpenedDocId": "doc-ch01",
                    "isSplit": true,
                    "referenceDocId": "doc-ch02",
                    "sidebarCollapsed": false,
                    "collapsedVolumeIds": ["vol-02"],
                    "docCursors": {}
                }
            }
        }"#;
        let state: WorkspaceState = serde_json::from_str(legacy).unwrap();
        let view = state.book_view_states.get("book-a1b2c3").unwrap();
        assert_eq!(view.split_ratio, DEFAULT_SPLIT_RATIO);
        assert!((view.split_ratio - 0.46).abs() < f64::EPSILON);
        assert!(view.is_split);
        assert_eq!(view.reference_doc_id.as_deref(), Some("doc-ch02"));
        assert_eq!(view.collapsed_volume_ids, vec!["vol-02".to_string()]);
        // 重新序列化后字段存在且为 camelCase。
        let dumped = serde_json::to_string(&state).unwrap();
        assert!(dumped.contains("\"splitRatio\":0.46"), "实际：{dumped}");
    }

    #[test]
    fn split_ratio_is_clamped_on_deserialize_and_patch() {
        let clamped_low: BookViewState =
            serde_json::from_str(r#"{"lastOpenedDocId":null,"splitRatio":0.05}"#).unwrap();
        assert_eq!(clamped_low.split_ratio, SPLIT_RATIO_MIN);
        let clamped_high: BookViewState =
            serde_json::from_str(r#"{"lastOpenedDocId":null,"splitRatio":9.9}"#).unwrap();
        assert_eq!(clamped_high.split_ratio, SPLIT_RATIO_MAX);
        // 显式 null 也回落到默认值，而不是 0（0 会让左栏直接消失）。
        let explicit_null: BookViewState =
            serde_json::from_str(r#"{"lastOpenedDocId":null,"splitRatio":null}"#).unwrap();
        assert_eq!(explicit_null.split_ratio, DEFAULT_SPLIT_RATIO);

        let mut state = WorkspaceState::default();
        let view = state.patch_book_view(
            "book-a1b2c3",
            BookViewStatePatch {
                split_ratio: Some(0.73),
                ..BookViewStatePatch::default()
            },
        );
        assert!((view.split_ratio - 0.73).abs() < f64::EPSILON);
        let view = state.patch_book_view(
            "book-a1b2c3",
            BookViewStatePatch {
                split_ratio: Some(f64::NAN),
                ..BookViewStatePatch::default()
            },
        );
        assert_eq!(view.split_ratio, DEFAULT_SPLIT_RATIO);
    }

    #[test]
    fn patch_book_view_only_touches_provided_fields() {
        let mut state = WorkspaceState::default();
        state.book_view_states.insert(
            "book-a1b2c3".to_string(),
            BookViewState {
                last_opened_doc_id: Some("doc-ch05".to_string()),
                is_split: true,
                split_ratio: 0.62,
                reference_doc_id: Some("doc-ch06".to_string()),
                sidebar_collapsed: true,
                collapsed_volume_ids: vec!["vol-01".to_string()],
                doc_cursors: std::collections::BTreeMap::new(),
            },
        );

        // 只改分屏开关：其余字段原样保留。
        let view = state.patch_book_view(
            "book-a1b2c3",
            BookViewStatePatch {
                is_split: Some(false),
                ..BookViewStatePatch::default()
            },
        );
        assert!(!view.is_split);
        assert_eq!(view.split_ratio, 0.62);
        assert_eq!(view.last_opened_doc_id.as_deref(), Some("doc-ch05"));
        assert_eq!(view.reference_doc_id.as_deref(), Some("doc-ch06"));
        assert_eq!(view.collapsed_volume_ids, vec!["vol-01".to_string()]);

        // 显式置空参考文档：`referenceDocId: null` → Some(None)。
        let patch: BookViewStatePatch =
            serde_json::from_str(r#"{"referenceDocId": null}"#).unwrap();
        assert_eq!(patch.reference_doc_id, Some(None));
        let view = state.patch_book_view("book-a1b2c3", patch);
        assert!(view.reference_doc_id.is_none());

        // 未提供参考文档：不应误清空。
        state
            .book_view_states
            .get_mut("book-a1b2c3")
            .unwrap()
            .reference_doc_id = Some("doc-ch09".to_string());
        let patch: BookViewStatePatch =
            serde_json::from_str(r#"{"sidebarCollapsed": false}"#).unwrap();
        assert_eq!(patch.reference_doc_id, None);
        let view = state.patch_book_view("book-a1b2c3", patch);
        assert_eq!(view.reference_doc_id.as_deref(), Some("doc-ch09"));

        // 新建作品的视图：从默认值起步。
        let view = state.patch_book_view(
            "book-new0001",
            BookViewStatePatch {
                collapsed_volume_ids: Some(vec!["vol-07".to_string()]),
                ..BookViewStatePatch::default()
            },
        );
        assert_eq!(view.split_ratio, DEFAULT_SPLIT_RATIO);
        assert_eq!(view.collapsed_volume_ids, vec!["vol-07".to_string()]);
    }

    #[test]
    fn daily_quote_cache_roundtrips_and_legacy_defaults_none() {
        let legacy: WorkspaceState = serde_json::from_str(
            r#"{"schemaVersion":1,"syncTarget":null,"lastOpenedBookId":null}"#,
        )
        .unwrap();
        assert!(legacy.daily_quote.is_none());

        let mut state = WorkspaceState {
            daily_quote: Some(DailyQuoteCache {
                date: "2026-12-03".to_string(),
                entry_id: "seed-quote-001".to_string(),
            }),
            ..WorkspaceState::default()
        };
        let raw = serde_json::to_string(&state).unwrap();
        assert!(raw.contains("\"dailyQuote\""));
        let decoded: WorkspaceState = serde_json::from_str(&raw).unwrap();
        assert_eq!(decoded, state);
        state.daily_quote = None;
        assert!(state.daily_quote.is_none());
    }
}
