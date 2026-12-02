//! V2 阶段二「手账与修稿辅助（Journal）」强类型数据模型（与前端 `src/types/ipc.ts` 1:1 对齐）。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// 手账元数据持久化 Schema 版本。
pub const JOURNAL_SCHEMA_VERSION: u32 = 1;

fn default_schema_version() -> u32 {
    JOURNAL_SCHEMA_VERSION
}

fn default_anchor_kind() -> String {
    "range".to_string()
}

fn default_ann_type() -> String {
    "fix".to_string()
}

fn default_foreshadow_status() -> String {
    "open".to_string()
}

fn default_foreshadow_role() -> String {
    "plant".to_string()
}

/// 通用正文软锚定结构（用于批注与伏笔，绝不污染底层 `.txt`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TextAnchor {
    pub doc_id: String,
    #[serde(default = "default_anchor_kind")]
    pub kind: String,
    #[serde(default)]
    pub quote: String,
    #[serde(default)]
    pub prefix: String,
    #[serde(default)]
    pub suffix: String,
    #[serde(default)]
    pub start: usize,
    #[serde(default)]
    pub end: usize,
    #[serde(default)]
    pub orphaned: bool,
}

/// 轻量化批注条目（`fix` = 待修 / `check` = 待查 / `note` = 脂批）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AnnotationItem {
    pub id: String,
    pub doc_id: String,
    #[serde(rename = "type", default = "default_ann_type")]
    pub ann_type: String,
    #[serde(default)]
    pub content: String,
    pub anchor: TextAnchor,
    #[serde(default)]
    pub resolved: bool,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

/// 伏笔的正文挂接锚点（`plant` = 埋设 / `hint` = 铺垫 / `payoff` = 回收）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForeshadowAnchor {
    pub id: String,
    #[serde(default = "default_foreshadow_role")]
    pub role: String,
    #[serde(default)]
    pub note: String,
    pub anchor: TextAnchor,
    #[serde(default)]
    pub created_at: i64,
}

/// 伏笔台账条目（`open` = 未回收 / `resolved` = 已回收 / `setup` = 纯铺垫）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ForeshadowItem {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub truth: String,
    #[serde(default = "default_foreshadow_status")]
    pub status: String,
    #[serde(default)]
    pub arc_tag: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub anchors: Vec<ForeshadowAnchor>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

/// 作品级「灵感」条目。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NoteItem {
    pub id: String,
    pub text: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub used: bool,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

/// 单章扩展元数据（承载「作者的话」，并预留 V3「AI 章节总结」槽位）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterJournalMeta {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub doc_id: String,
    #[serde(default)]
    pub author_note: Option<String>,
    #[serde(default)]
    pub chapter_summary: Option<String>,
    #[serde(default)]
    pub updated_at: i64,
}

/// 作品级体检忽略词表（避免个人合法常用词在体检高频词中重复刷屏）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckPrefs {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub ignored_words: Vec<String>,
}

impl Default for CheckPrefs {
    fn default() -> Self {
        Self {
            schema_version: JOURNAL_SCHEMA_VERSION,
            ignored_words: Vec::new(),
        }
    }
}

/// 单部作品手账全量数据快照。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalData {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub annotations: Vec<AnnotationItem>,
    #[serde(default)]
    pub foreshadows: Vec<ForeshadowItem>,
    #[serde(default)]
    pub notes: Vec<NoteItem>,
    #[serde(default)]
    pub chapters: BTreeMap<String, ChapterJournalMeta>,
    #[serde(default)]
    pub check_prefs: CheckPrefs,
}

impl Default for JournalData {
    fn default() -> Self {
        Self {
            schema_version: JOURNAL_SCHEMA_VERSION,
            annotations: Vec::new(),
            foreshadows: Vec::new(),
            notes: Vec::new(),
            chapters: BTreeMap::new(),
            check_prefs: CheckPrefs::default(),
        }
    }
}

/// 单次手账写盘或删除操作的结果：携带云同步所需的相对路径与最新完整快照。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JournalMutationOutcome {
    pub changed_rel_paths: Vec<String>,
    pub deleted_rel_paths: Vec<String>,
    pub data: JournalData,
}
