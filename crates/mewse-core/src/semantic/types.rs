//! 织意寻词对外数据契约（与前端 `src/types/ipc.ts` 1:1 对齐）。

use serde::{Deserialize, Serialize};

/// 索引二进制文件名（格式：`MWRDIDX3`）。
pub const SEMANTIC_INDEX_FILE: &str = "mewse-rdict.bin";

/// 离线资源包 v1 标准压缩包期望 SHA-256（来自 Release `reverse-dict-v1`）。
pub const SEMANTIC_PACK_ZIP_SHA256: &str =
    "9075a6fe560f41744ebc4019894353f876d85216b8a858b4ae8e704fdbffc6e4";

/// 离线资源包 v1 标准压缩包字节数（用于兜底进度计算）。
pub const SEMANTIC_PACK_EXPECTED_BYTES: u64 = 82_125_204;

/// 离线资源包必须包含的 4 个标准文件。
pub const SEMANTIC_PACK_FILES: [&str; 4] = [
    SEMANTIC_INDEX_FILE,
    "model.safetensors",
    "config.json",
    "tokenizer.json",
];

/// 本地离线资源包当前可用性与加载状态。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticPackStatus {
    pub ready: bool,
    pub loaded: bool,
    pub pack_dir: String,
    pub entry_count: Option<usize>,
    pub idiom_count: Option<usize>,
    pub word_count: Option<usize>,
    pub missing_files: Vec<String>,
    pub error: Option<String>,
}

/// 单条词汇释义或联想结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticWordEntry {
    pub word: String,
    /// 词汇类别：`"idiom"`（成语）或 `"word"`（词语）。
    pub kind: String,
    /// 拼音（成语具备，词语为空串）。
    pub pinyin: String,
    /// 展示释义。
    pub explanation: String,
    /// 典籍出处（成语具备且非“无”时提供，其余为空串）。
    pub derivation: String,
}

/// 单次「织意寻词」检索结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticSearchResult {
    pub query: String,
    /// 输入恰好命中词库时返回置顶释义卡，否则为 `None`。
    pub exact_match: Option<SemanticWordEntry>,
    /// 联想结果中的成语分组。
    pub idioms: Vec<SemanticWordEntry>,
    /// 联想结果中的词语分组。
    pub words: Vec<SemanticWordEntry>,
    pub elapsed_ms: u64,
}

/// 从本地目录导入离线资源包的结果回执。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticImportResult {
    pub status: SemanticPackStatus,
    pub imported_files: Vec<String>,
}

/// 远端下载、校验与解压安装期间上报的实时进度载荷。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SemanticDownloadProgress {
    /// 阶段：`"downloading"` | `"verifying"` | `"extracting"` | `"done"` | `"cancelled"`。
    pub stage: String,
    pub source_label: String,
    pub downloaded_bytes: u64,
    pub total_bytes: Option<u64>,
    pub percent: u8,
    pub message: String,
}
