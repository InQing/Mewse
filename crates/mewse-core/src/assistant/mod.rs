//! 写作辅助（Assistant）协调器与公开 API（V2 阶段三：锦囊、每日一句、描法词典与据意查词扩展预留）。

pub mod presets;
pub mod store;
pub mod types;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use crate::error::Result;
use crate::fs::echo_guard::{normalize_watch_path, EchoGuard};

pub use presets::{
    default_pocket_sentences, default_tech_categories, default_tech_entries, DEFAULT_SEED_QUOTE_ID,
    PRESET_SEED_TIMESTAMP_MS,
};
pub use store::{
    build_semantic_corpus, delete_pocket_entry, delete_tech_category, delete_tech_entry,
    get_or_roll_daily_quote, load_assistant_data, restore_preset_techniques, save_tech_categories,
    upsert_pocket_entry, upsert_tech_entry, validate_assistant_id, validate_pocket_category,
};
pub use types::{
    AssistantData, AssistantMutationOutcome, DailyQuoteResult, DeleteTechCategoryStrategy,
    PocketEntry, RestorePresetsResult, SemanticCorpusDoc, TechniqueCategory, TechniqueEntry,
    ASSISTANT_SCHEMA_VERSION, POCKET_CATEGORIES,
};

/// 书库级写作辅助串行协调器：按归一化书库路径加锁，保证并发写盘与每日一句更新串行安全。
#[derive(Debug, Default)]
pub struct AssistantCoordinator {
    workspace_locks: Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>,
}

impl AssistantCoordinator {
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

    pub fn load(&self, workspace_root: &Path) -> Result<AssistantData> {
        self.with_lock(workspace_root, || load_assistant_data(workspace_root))
    }

    pub fn get_or_roll_daily_quote(
        &self,
        workspace_root: &Path,
        date_key: &str,
    ) -> Result<DailyQuoteResult> {
        self.with_lock(workspace_root, || {
            get_or_roll_daily_quote(workspace_root, date_key)
        })
    }

    pub fn upsert_pocket_entry(
        &self,
        workspace_root: &Path,
        entry: PocketEntry,
        now_ms: i64,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<AssistantMutationOutcome> {
        self.with_lock(workspace_root, || {
            upsert_pocket_entry(workspace_root, entry, now_ms, echo)
        })
    }

    pub fn delete_pocket_entry(
        &self,
        workspace_root: &Path,
        entry_id: &str,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<AssistantMutationOutcome> {
        self.with_lock(workspace_root, || {
            delete_pocket_entry(workspace_root, entry_id, echo)
        })
    }

    pub fn save_tech_categories(
        &self,
        workspace_root: &Path,
        categories: Vec<TechniqueCategory>,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<AssistantMutationOutcome> {
        self.with_lock(workspace_root, || {
            save_tech_categories(workspace_root, categories, echo)
        })
    }

    pub fn delete_tech_category(
        &self,
        workspace_root: &Path,
        category_id: &str,
        strategy: DeleteTechCategoryStrategy,
        now_ms: i64,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<AssistantMutationOutcome> {
        self.with_lock(workspace_root, || {
            delete_tech_category(workspace_root, category_id, strategy, now_ms, echo)
        })
    }

    pub fn upsert_tech_entry(
        &self,
        workspace_root: &Path,
        entry: TechniqueEntry,
        now_ms: i64,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<AssistantMutationOutcome> {
        self.with_lock(workspace_root, || {
            upsert_tech_entry(workspace_root, entry, now_ms, echo)
        })
    }

    pub fn delete_tech_entry(
        &self,
        workspace_root: &Path,
        entry_id: &str,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<AssistantMutationOutcome> {
        self.with_lock(workspace_root, || {
            delete_tech_entry(workspace_root, entry_id, echo)
        })
    }

    pub fn restore_preset_techniques(
        &self,
        workspace_root: &Path,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<RestorePresetsResult> {
        self.with_lock(workspace_root, || {
            restore_preset_techniques(workspace_root, echo)
        })
    }
}
