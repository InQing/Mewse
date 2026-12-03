//! 设定台（Studio）协调器与公开 API（V2 阶段一：世界书、人物卡与关系网、大纲与多时间轴）。

pub mod dock;
pub mod frontmatter;
pub mod occurrence;
pub mod store;
pub mod types;

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use crate::error::Result;
use crate::fs::echo_guard::EchoGuard;

pub use dock::{
    hit_test_dock_zone, DockHitTestInput, StudioDockPreviewPayload, StudioDockZone,
    DOCK_OUTER_TOLERANCE_PX, SIDEBAR_EXPANDED_EXTRA_WIDTH, STUDIO_DOCK_MIN_STAGE_WIDTH,
};
pub use occurrence::{
    apply_book_rename, build_match_terms, scan_occurrences, ChapterOccurrenceCount,
    ChapterRenameDetail, OccurrenceHit, OccurrenceReport, OccurrenceSnippet, RenameApplyResult,
    RenameSelection, RenameUpdatedDoc, OCCURRENCE_DISPLAY_LIMIT,
};
pub use store::{
    delete_character, delete_world_category, delete_world_entry, load_studio_data,
    save_character_graph, save_master_outline, save_plot_beats, save_plot_timelines,
    save_world_categories, upsert_character, upsert_world_entry, validate_studio_id,
};
pub use types::{
    default_timeline_tracks, default_world_categories, CharacterAttr, CharacterEdge,
    CharacterGraph, CharacterItem, DeleteCategoryStrategy, GraphNodeState, GraphViewState,
    PlotBeat, PlotTimelines, StudioCharacters, StudioData, StudioMutationOutcome, StudioPlot,
    StudioWorld, TimelineEvent, TimelineTrack, WorldCategory, WorldEntry, STUDIO_SCHEMA_VERSION,
};

/// 作品级设定台串行协调器：按 `bookId` 加锁，避免主窗口与独立悬浮窗并发读写冲突。
#[derive(Debug, Default)]
pub struct StudioCoordinator {
    book_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
}

impl StudioCoordinator {
    pub fn new() -> Self {
        Self::default()
    }

    fn lock_for(&self, book_id: &str) -> Arc<Mutex<()>> {
        let mut map = self
            .book_locks
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        map.entry(book_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    pub fn with_book_lock<T>(&self, book_id: &str, f: impl FnOnce() -> Result<T>) -> Result<T> {
        let mutex = self.lock_for(book_id);
        let _guard = mutex.lock().unwrap_or_else(|poison| poison.into_inner());
        f()
    }

    pub fn load(&self, workspace_root: &Path, book_id: &str) -> Result<StudioData> {
        self.with_book_lock(book_id, || load_studio_data(workspace_root, book_id))
    }

    pub fn save_world_categories(
        &self,
        workspace_root: &Path,
        book_id: &str,
        categories: Vec<WorldCategory>,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<StudioMutationOutcome> {
        self.with_book_lock(book_id, || {
            save_world_categories(workspace_root, book_id, categories, echo)
        })
    }

    pub fn delete_world_category(
        &self,
        workspace_root: &Path,
        book_id: &str,
        category_id: &str,
        strategy: DeleteCategoryStrategy,
        now_ms: i64,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<StudioMutationOutcome> {
        self.with_book_lock(book_id, || {
            delete_world_category(workspace_root, book_id, category_id, strategy, now_ms, echo)
        })
    }

    pub fn upsert_world_entry(
        &self,
        workspace_root: &Path,
        book_id: &str,
        entry: WorldEntry,
        now_ms: i64,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<StudioMutationOutcome> {
        self.with_book_lock(book_id, || {
            upsert_world_entry(workspace_root, book_id, entry, now_ms, echo)
        })
    }

    pub fn delete_world_entry(
        &self,
        workspace_root: &Path,
        book_id: &str,
        entry_id: &str,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<StudioMutationOutcome> {
        self.with_book_lock(book_id, || {
            delete_world_entry(workspace_root, book_id, entry_id, echo)
        })
    }

    pub fn upsert_character(
        &self,
        workspace_root: &Path,
        book_id: &str,
        item: CharacterItem,
        now_ms: i64,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<StudioMutationOutcome> {
        self.with_book_lock(book_id, || {
            upsert_character(workspace_root, book_id, item, now_ms, echo)
        })
    }

    pub fn delete_character(
        &self,
        workspace_root: &Path,
        book_id: &str,
        char_id: &str,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<StudioMutationOutcome> {
        self.with_book_lock(book_id, || {
            delete_character(workspace_root, book_id, char_id, echo)
        })
    }

    pub fn save_character_graph(
        &self,
        workspace_root: &Path,
        book_id: &str,
        graph: CharacterGraph,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<StudioMutationOutcome> {
        self.with_book_lock(book_id, || {
            save_character_graph(workspace_root, book_id, graph, echo)
        })
    }

    pub fn save_master_outline(
        &self,
        workspace_root: &Path,
        book_id: &str,
        markdown: String,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<StudioMutationOutcome> {
        self.with_book_lock(book_id, || {
            save_master_outline(workspace_root, book_id, markdown, echo)
        })
    }

    pub fn save_plot_beats(
        &self,
        workspace_root: &Path,
        book_id: &str,
        beats: Vec<PlotBeat>,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<StudioMutationOutcome> {
        self.with_book_lock(book_id, || {
            save_plot_beats(workspace_root, book_id, beats, echo)
        })
    }

    pub fn save_plot_timelines(
        &self,
        workspace_root: &Path,
        book_id: &str,
        timelines: PlotTimelines,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<StudioMutationOutcome> {
        self.with_book_lock(book_id, || {
            save_plot_timelines(workspace_root, book_id, timelines, echo)
        })
    }

    /// 全书出场反查：与设定台写入共用同一把作品锁，保证扫描期间设定数据不被并发改写。
    #[allow(clippy::too_many_arguments)]
    pub fn scan_occurrences(
        &self,
        workspace_root: &Path,
        book_id: &str,
        name: &str,
        aliases: &[String],
        overrides: &[(String, String)],
        display_limit: usize,
    ) -> Result<OccurrenceReport> {
        self.with_book_lock(book_id, || {
            scan_occurrences(
                workspace_root,
                book_id,
                name,
                aliases,
                overrides,
                display_limit,
            )
        })
    }

    /// 全书安全批量改名：先逐章留存 `pre_revert` 历史快照，再原子替换正文。
    #[allow(clippy::too_many_arguments)]
    pub fn apply_rename(
        &self,
        workspace_root: &Path,
        book_id: &str,
        name: &str,
        aliases: &[String],
        new_name: &str,
        selections: Option<&[RenameSelection]>,
        device_id: &str,
        now_ms: i64,
        echo: Option<&Arc<EchoGuard>>,
    ) -> Result<RenameApplyResult> {
        self.with_book_lock(book_id, || {
            apply_book_rename(
                workspace_root,
                book_id,
                name,
                aliases,
                new_name,
                selections,
                device_id,
                now_ms,
                echo.map(|e| e.as_ref()),
            )
        })
    }
}
