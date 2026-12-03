//! V2 阶段三「写作辅助（Assistant）」强类型数据模型（与前端 `src/types/ipc.ts` 1:1 对齐）。

use serde::{Deserialize, Serialize};

/// 写作辅助持久化 Schema 版本。
pub const ASSISTANT_SCHEMA_VERSION: u32 = 1;

/// 锦囊固定四大一级分类标识。
pub const POCKET_CATEGORIES: [&str; 4] = ["word", "sentence", "paragraph", "idea"];

/// 锦囊单条素材记录（词语 / 句子 / 段落 / 跨作品灵感）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PocketEntry {
    pub id: String,
    pub category: String,
    pub content: String,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

/// 描法词典场景分类。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TechniqueCategory {
    pub id: String,
    pub name: String,
}

/// 描法词典单条描写手法词条（内置预置条目与用户自建条目权限完全对等，全量可改删）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TechniqueEntry {
    pub id: String,
    pub category_id: String,
    pub name: String,
    #[serde(default)]
    pub core_idea: String,
    #[serde(default)]
    pub examples: String,
    #[serde(default)]
    pub tips: String,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub is_preset: bool,
    #[serde(default)]
    pub created_at: i64,
    #[serde(default)]
    pub updated_at: i64,
}

/// 删除非空描法分类时的处理策略。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum DeleteTechCategoryStrategy {
    /// 将该分类下词条迁移至目标分类后再删除分类。
    #[serde(rename_all = "camelCase")]
    Migrate { target_category_id: String },
    /// 连同该分类下全部词条一并直删（不进 180 天回收站）。
    PurgeEntries,
}

/// 书库级「写作辅助」完整快照。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssistantData {
    pub schema_version: u32,
    pub pocket: Vec<PocketEntry>,
    pub tech_categories: Vec<TechniqueCategory>,
    pub tech_entries: Vec<TechniqueEntry>,
}

/// 书架首页「每日一句」查询结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DailyQuoteResult {
    pub date: String,
    pub entry: Option<PocketEntry>,
}

/// 写入或删除写作辅助数据后的内部回执（携带发生变动的相对路径供云同步登记）。
#[derive(Debug, Clone)]
pub struct AssistantMutationOutcome {
    pub data: AssistantData,
    pub changed_rel_paths: Vec<String>,
    pub deleted_rel_paths: Vec<String>,
}

/// 按需恢复预置缺失词条的执行回执。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestorePresetsResult {
    pub data: AssistantData,
    pub restored_categories: usize,
    pub restored_entries: usize,
    pub changed_rel_paths: Vec<String>,
}

/// 预留给后期「据意查词」（本地 Embedding 向量检词）的纯文本语料视图投影。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticCorpusDoc {
    pub id: String,
    pub source_kind: String,
    pub category: String,
    pub title: String,
    pub text: String,
    pub tags: Vec<String>,
}
