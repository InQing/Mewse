//! 织意寻词（本地离线据意查词与精确释义）领域内核。
//!
//! - 资源包存放于 Level 1 应用数据目录，绝不侵入作品或书库同步范围；
//! - 首次检索时懒加载模型与索引，冷启动零性能开销；
//! - 全链路遵守 `#![forbid(unsafe_code)]`，禁用 `unwrap()`。

pub mod download;
pub mod encoder;
pub mod index;
pub mod service;
pub mod types;

pub use download::{SemanticDownloadSource, SEMANTIC_PACK_SOURCES};
pub use service::SemanticCoordinator;
pub use types::{
    SemanticDownloadProgress, SemanticImportResult, SemanticPackStatus, SemanticSearchResult,
    SemanticWordEntry, SEMANTIC_INDEX_FILE, SEMANTIC_PACK_EXPECTED_BYTES, SEMANTIC_PACK_FILES,
    SEMANTIC_PACK_ZIP_SHA256,
};
