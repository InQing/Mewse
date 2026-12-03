//! 手账与修稿辅助（Journal）协调器与公开 API（V2 阶段二：批注、伏笔、灵感、作话与体检忽略词）。

pub mod check;
pub mod store;
pub mod types;

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use crate::error::Result;
use crate::fs::echo_guard::EchoGuard;

pub use check::{
    build_check_report, build_domain_terms, count_dialogue_chars, extract_frequent_phrases,
    locate_word_occurrences, ChapterTrendPoint, CheckChapterMetrics, CheckReport,
    CheckTextOverride, FrequentPhrase, LongParagraphItem, CHECK_SCOPE_BOOK, CHECK_SCOPE_CHAPTER,
    PHRASE_TOP_N,
};
pub use store::{
    load_journal_data, save_annotations, save_chapter_meta, save_check_prefs, save_foreshadows,
    save_notes, validate_journal_id,
};
pub use types::{
    AnnotationItem, ChapterJournalMeta, CheckPrefs, ForeshadowAnchor, ForeshadowItem, JournalData,
    JournalMutationOutcome, NoteItem, TextAnchor, JOURNAL_SCHEMA_VERSION,
};

/// 作品级手账串行协调器：按 `(workspaceRoot, bookId)` 加锁，保障多异步命令并发写盘的严格串行性。
#[derive(Debug, Default)]
pub struct JournalCoordinator {
    book_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl JournalCoordinator {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock_for(&self, workspace_root: &Path, book_id: &str) -> Arc<Mutex<()>> {
        let key = format!("{}::{}", workspace_root.display(), book_id);
        let mut map = self
            .book_locks
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        map.entry(key)
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    pub fn with_book_lock<T>(
        &self,
        workspace_root: &Path,
        book_id: &str,
        f: impl FnOnce() -> Result<T>,
    ) -> Result<T> {
        let mutex = self.lock_for(workspace_root, book_id);
        let _guard = mutex.lock().unwrap_or_else(|poison| poison.into_inner());
        f()
    }

    pub fn load(&self, workspace_root: &Path, book_id: &str) -> Result<JournalData> {
        self.with_book_lock(workspace_root, book_id, || {
            load_journal_data(workspace_root, book_id)
        })
    }

    pub fn save_annotations(
        &self,
        workspace_root: &Path,
        book_id: &str,
        annotations: Vec<AnnotationItem>,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<JournalMutationOutcome> {
        self.with_book_lock(workspace_root, book_id, || {
            save_annotations(workspace_root, book_id, annotations, echo)
        })
    }

    pub fn save_foreshadows(
        &self,
        workspace_root: &Path,
        book_id: &str,
        foreshadows: Vec<ForeshadowItem>,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<JournalMutationOutcome> {
        self.with_book_lock(workspace_root, book_id, || {
            save_foreshadows(workspace_root, book_id, foreshadows, echo)
        })
    }

    pub fn save_notes(
        &self,
        workspace_root: &Path,
        book_id: &str,
        notes: Vec<NoteItem>,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<JournalMutationOutcome> {
        self.with_book_lock(workspace_root, book_id, || {
            save_notes(workspace_root, book_id, notes, echo)
        })
    }

    #[allow(clippy::too_many_arguments)]
    pub fn save_chapter_meta(
        &self,
        workspace_root: &Path,
        book_id: &str,
        doc_id: &str,
        author_note: Option<String>,
        chapter_summary: Option<Option<String>>,
        now_ms: i64,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<JournalMutationOutcome> {
        self.with_book_lock(workspace_root, book_id, || {
            save_chapter_meta(
                workspace_root,
                book_id,
                doc_id,
                author_note,
                chapter_summary,
                now_ms,
                echo,
            )
        })
    }

    pub fn save_check_prefs(
        &self,
        workspace_root: &Path,
        book_id: &str,
        prefs: CheckPrefs,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<JournalMutationOutcome> {
        self.with_book_lock(workspace_root, book_id, || {
            save_check_prefs(workspace_root, book_id, prefs, echo)
        })
    }
}
