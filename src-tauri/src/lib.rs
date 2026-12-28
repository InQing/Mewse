//! Tauri 桌面壳：薄封装层，仅装配 [`AppState`]、窗口关闭拦截守卫、File Watcher 事件桥接与 IPC 命令。

mod assistant_ipc;
mod editor_ipc;
mod ipc;
mod journal_ipc;
mod llm_ipc;
mod panel_window_ipc;
mod semantic_ipc;
mod snapshot_ipc;
mod studio_ipc;
mod sync_ipc;
mod workbench;

use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use serde_json::Value as JsonValue;

use mewse_core::assistant::AssistantCoordinator;
use mewse_core::book::library::current_time_ms;
use mewse_core::config::app::{config_path, AppConfig, CONFIG_SCHEMA_VERSION};
use mewse_core::doc::SaveCoordinator;
use mewse_core::fs::echo_guard::normalize_watch_path;
use mewse_core::journal::JournalCoordinator;
use mewse_core::llm::LlmCoordinator;
use mewse_core::semantic::SemanticCoordinator;
use mewse_core::studio::StudioCoordinator;
use mewse_core::sync::{build_cached_overview, SyncCoordinator, SyncOverview};
use mewse_core::watcher::{ActiveBookWatcher, WatcherFsEventKind};
use serde::Serialize;
use tauri::{Emitter, Manager};

/// 应用标识（与 `tauri.conf.json` 的 `identifier` 保持一致）。
const APP_IDENTIFIER: &str = "com.mewse.app";

/// 慢路径云端增量推送防抖窗口（功能设计 §4.4.3：3.5 秒）。
const SLOW_SYNC_DEBOUNCE_MS: u64 = 3500;

/// 解析 AppData 配置目录。
///
/// 优先使用 `MEWSE_APP_DATA_DIR` 覆盖（便于开发与便携部署），
/// 否则按平台惯例推导（Windows `%APPDATA%\\com.mewse.app`）。
fn resolve_app_data_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("MEWSE_APP_DATA_DIR") {
        if !custom.trim().is_empty() {
            return PathBuf::from(custom);
        }
    }
    if cfg!(windows) {
        if let Ok(roaming) = std::env::var("APPDATA") {
            return PathBuf::from(roaming).join(APP_IDENTIFIER);
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(local).join(APP_IDENTIFIER);
        }
    } else if cfg!(target_os = "macos") {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join(APP_IDENTIFIER);
        }
    } else if let Ok(config_home) = std::env::var("XDG_CONFIG_HOME") {
        return PathBuf::from(config_home).join(APP_IDENTIFIER);
    } else if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home).join(".config").join(APP_IDENTIFIER);
    }
    PathBuf::from(".").join(APP_IDENTIFIER)
}

/// 主题标识到窗口背景色的映射。
///
/// 与前端 `styles/tokens.css` 中各主题的 `--bg` 保持一致，用于在 WebView
/// 尚未绘制任何内容时让原生窗口就呈现正确的底色，消除冷启动白屏。
pub(crate) fn theme_background_color(theme: &str) -> tauri::window::Color {
    let (r, g, b) = match theme {
        "white" => (0xf4, 0xf6, 0xf9),
        "green" => (0xec, 0xf2, 0xea),
        "dark" => (0x15, 0x1b, 0x23),
        "rain" => (0x1d, 0x1a, 0x16),
        "theater" => (0x1b, 0x18, 0x22),
        // paper 与任何未知取值都回落到默认主题底色。
        _ => (0xf6, 0xf1, 0xe7),
    };
    tauri::window::Color(r, g, b, 255)
}

/// 应用级共享状态：AppData 目录、内存最新配置快照、保存/同步/设定协调器、File Watcher 与窗口关闭守卫标志。
pub struct AppState {
    app_data_dir: PathBuf,
    config: Mutex<AppConfig>,
    save_coordinator: Arc<SaveCoordinator>,
    sync_coordinator: Arc<SyncCoordinator>,
    studio_coordinator: Arc<StudioCoordinator>,
    journal_coordinator: Arc<JournalCoordinator>,
    assistant_coordinator: Arc<AssistantCoordinator>,
    semantic_coordinator: Arc<SemanticCoordinator>,
    llm_coordinator: Arc<LlmCoordinator>,
    panel_window_ctxs: Mutex<HashMap<String, panel_window_ipc::PanelWindowContext>>,
    pending_panel_navs: Mutex<HashMap<String, JsonValue>>,
    panel_close_allowed: Mutex<HashMap<String, bool>>,
    panel_dock_stage: Mutex<Option<panel_window_ipc::PanelDockStage>>,
    panel_drag_session: Mutex<Option<panel_window_ipc::PanelDragSession>>,
    active_workspace: Mutex<Option<PathBuf>>,
    active_watcher: Mutex<Option<ActiveBookWatcher>>,
    open_doc_ids: Mutex<HashSet<String>>,
    pending_sync_gen: Arc<AtomicU64>,
    allow_close: Arc<AtomicBool>,
}

impl AppState {
    pub fn new(app_data_dir: PathBuf, config: AppConfig) -> Self {
        let semantic_pack_dir = app_data_dir.join("assets").join("reverse-dict");
        let llm_coordinator = Arc::new(LlmCoordinator::new(&app_data_dir));
        Self {
            app_data_dir,
            config: Mutex::new(config),
            save_coordinator: Arc::new(SaveCoordinator::new()),
            sync_coordinator: Arc::new(SyncCoordinator::new()),
            studio_coordinator: Arc::new(StudioCoordinator::new()),
            journal_coordinator: Arc::new(JournalCoordinator::new()),
            assistant_coordinator: Arc::new(AssistantCoordinator::new()),
            semantic_coordinator: Arc::new(SemanticCoordinator::new(semantic_pack_dir)),
            llm_coordinator,
            panel_window_ctxs: Mutex::new(HashMap::new()),
            pending_panel_navs: Mutex::new(HashMap::new()),
            panel_close_allowed: Mutex::new(HashMap::new()),
            panel_dock_stage: Mutex::new(None),
            panel_drag_session: Mutex::new(None),
            active_workspace: Mutex::new(None),
            active_watcher: Mutex::new(None),
            open_doc_ids: Mutex::new(HashSet::new()),
            pending_sync_gen: Arc::new(AtomicU64::new(0)),
            allow_close: Arc::new(AtomicBool::new(false)),
        }
    }

    pub fn app_data_dir(&self) -> PathBuf {
        self.app_data_dir.clone()
    }

    pub fn config_path(&self) -> PathBuf {
        config_path(&self.app_data_dir)
    }

    /// 读取配置快照；锁中毒时返回一份安全默认值而非 panic。
    pub fn config(&self) -> AppConfig {
        match self.config.lock() {
            Ok(guard) => guard.clone(),
            Err(_) => AppConfig::fresh(mewse_core::config::app::default_device_label()),
        }
    }

    pub fn set_config(&self, config: AppConfig) {
        if let Ok(mut guard) = self.config.lock() {
            *guard = config;
        }
    }

    pub fn save_coordinator(&self) -> Arc<SaveCoordinator> {
        self.save_coordinator.clone()
    }

    pub fn sync_coordinator(&self) -> Arc<SyncCoordinator> {
        self.sync_coordinator.clone()
    }

    pub fn studio_coordinator(&self) -> Arc<StudioCoordinator> {
        self.studio_coordinator.clone()
    }

    pub fn journal_coordinator(&self) -> Arc<JournalCoordinator> {
        self.journal_coordinator.clone()
    }

    pub fn assistant_coordinator(&self) -> Arc<AssistantCoordinator> {
        self.assistant_coordinator.clone()
    }

    pub fn semantic_coordinator(&self) -> Arc<SemanticCoordinator> {
        self.semantic_coordinator.clone()
    }

    pub fn llm_coordinator(&self) -> Arc<LlmCoordinator> {
        self.llm_coordinator.clone()
    }

    pub fn panel_window_context(
        &self,
        label: &str,
    ) -> Option<panel_window_ipc::PanelWindowContext> {
        self.panel_window_ctxs
            .lock()
            .ok()
            .and_then(|g| g.get(label).cloned())
    }

    pub fn set_panel_window_context(
        &self,
        label: &str,
        ctx: Option<panel_window_ipc::PanelWindowContext>,
    ) {
        if let Ok(mut guard) = self.panel_window_ctxs.lock() {
            match ctx {
                Some(v) => {
                    guard.insert(label.to_string(), v);
                }
                None => {
                    guard.remove(label);
                }
            }
        }
    }

    pub fn set_pending_panel_nav(&self, label: &str, nav: Option<JsonValue>) {
        if let Ok(mut guard) = self.pending_panel_navs.lock() {
            match nav {
                Some(v) => {
                    guard.insert(label.to_string(), v);
                }
                None => {
                    guard.remove(label);
                }
            }
        }
    }

    pub fn take_pending_panel_nav(&self, label: &str) -> Option<JsonValue> {
        self.pending_panel_navs
            .lock()
            .ok()
            .and_then(|mut g| g.remove(label))
    }

    pub fn is_panel_close_allowed(&self, label: &str) -> bool {
        self.panel_close_allowed
            .lock()
            .ok()
            .and_then(|g| g.get(label).copied())
            .unwrap_or(false)
    }

    pub fn set_panel_close_allowed(&self, label: &str, allowed: bool) {
        if let Ok(mut guard) = self.panel_close_allowed.lock() {
            guard.insert(label.to_string(), allowed);
        }
    }

    pub fn panel_dock_stage(&self) -> Option<panel_window_ipc::PanelDockStage> {
        self.panel_dock_stage.lock().ok().and_then(|g| g.clone())
    }

    pub fn set_panel_dock_stage(&self, stage: Option<panel_window_ipc::PanelDockStage>) {
        if let Ok(mut guard) = self.panel_dock_stage.lock() {
            *guard = stage;
        }
    }

    pub fn take_panel_drag_session(&self) -> Option<panel_window_ipc::PanelDragSession> {
        self.panel_drag_session
            .lock()
            .ok()
            .and_then(|mut g| g.take())
    }

    pub fn with_panel_drag_session<F, R>(&self, f: F) -> Option<R>
    where
        F: FnOnce(&mut Option<panel_window_ipc::PanelDragSession>) -> R,
    {
        self.panel_drag_session
            .lock()
            .ok()
            .map(|mut guard| f(&mut guard))
    }

    pub fn set_active_workspace(&self, path: Option<PathBuf>) {
        if let Ok(mut guard) = self.active_workspace.lock() {
            *guard = path;
        }
    }

    pub fn active_workspace(&self) -> Option<PathBuf> {
        self.active_workspace.lock().ok().and_then(|g| g.clone())
    }

    pub fn stop_watcher(&self) {
        if let Ok(mut guard) = self.active_watcher.lock() {
            *guard = None;
        }
    }

    pub fn set_watcher_open_docs(&self, docs: HashSet<String>) {
        if let Ok(mut open_guard) = self.open_doc_ids.lock() {
            *open_guard = docs.clone();
        }
        if let Ok(watcher_guard) = self.active_watcher.lock() {
            if let Some(watcher) = watcher_guard.as_ref() {
                watcher.set_open_docs(docs);
            }
        }
    }

    pub fn update_watcher_known_hash(&self, doc_id: &str, hash: &str) {
        if let Ok(watcher_guard) = self.active_watcher.lock() {
            if let Some(watcher) = watcher_guard.as_ref() {
                watcher.update_known_hash(doc_id, hash);
            }
        }
    }

    /// 为当前打开作品启动或复用 File Watcher，并桥接 `watcher:fs-event` 到前端。
    pub fn ensure_book_watcher(
        &self,
        app: &tauri::AppHandle,
        workspace_root: &Path,
        book_id: &str,
    ) {
        let Ok(store) = mewse_core::book::tree::BookTreeStore::open(workspace_root, book_id) else {
            return;
        };
        let target_norm = normalize_watch_path(&store.root);

        if let Ok(guard) = self.active_watcher.lock() {
            if let Some(existing) = guard.as_ref() {
                if existing.book_id == book_id
                    && normalize_watch_path(&existing.book_root) == target_norm
                {
                    return;
                }
            }
        }

        self.stop_watcher();

        let app_handle = app.clone();
        let save_coord = self.save_coordinator.clone();
        let sync_coord = self.sync_coordinator.clone();
        let ws_root_owned = workspace_root.to_path_buf();
        let book_id_owned = book_id.to_string();
        let gen_counter = self.pending_sync_gen.clone();
        let allow_close_flag = self.allow_close.clone();
        let device_id = self.config().device_id;

        if let Ok(watcher) =
            ActiveBookWatcher::start(workspace_root, book_id, save_coord.clone(), move |events| {
                for ev in &events {
                    let _ = app_handle.emit("watcher:fs-event", ev);
                }
                let should_push = events.iter().any(|ev| {
                    ev.tree_changed
                        || matches!(
                            ev.kind,
                            WatcherFsEventKind::Added
                                | WatcherFsEventKind::Renamed
                                | WatcherFsEventKind::Modified
                        )
                });
                if should_push {
                    sync_coord.record_book_activity(&ws_root_owned, &book_id_owned);
                    spawn_debounced_slow_sync(
                        app_handle.clone(),
                        save_coord.clone(),
                        sync_coord.clone(),
                        ws_root_owned.clone(),
                        device_id.clone(),
                        gen_counter.clone(),
                        allow_close_flag.clone(),
                    );
                }
            })
        {
            if let Ok(open_docs) = self.open_doc_ids.lock() {
                watcher.set_open_docs(open_docs.clone());
            }
            if let Ok(mut guard) = self.active_watcher.lock() {
                *guard = Some(watcher);
            }
        }
    }

    pub fn allow_window_close(&self) {
        self.allow_close.store(true, Ordering::SeqCst);
    }

    pub fn is_close_allowed(&self) -> bool {
        self.allow_close.load(Ordering::SeqCst)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct CloudUpdatesDetectedPayload<'a> {
    updates: &'a [mewse_core::sync::CloudUpdateItem],
    missing_items: &'a [mewse_core::sync::MissingItem],
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ConflictDetectedPayload<'a> {
    conflicts: &'a [mewse_core::sync::SyncConflictItem],
}

/// 向主窗口广播最新的同步状态与发现的更新/冲突通知；若本地设定数据变动同步广播刷新信号。
pub fn emit_sync_overview(app: &tauri::AppHandle, overview: &SyncOverview, emit_alerts: bool) {
    let _ = app.emit("sync:status-changed", overview);
    if overview.workspace_changed {
        let _ = app.emit("studio:sync-reloaded", ());
        let _ = app.emit("journal:sync-reloaded", ());
        let _ = app.emit("assistant:sync-reloaded", ());
    }
    if emit_alerts {
        if !overview.pending_updates.is_empty() || !overview.missing_items.is_empty() {
            let _ = app.emit(
                "sync:cloud-updates-detected",
                CloudUpdatesDetectedPayload {
                    updates: &overview.pending_updates,
                    missing_items: &overview.missing_items,
                },
            );
        }
        if !overview.conflicts.is_empty() {
            let _ = app.emit(
                "sync:conflict-detected",
                ConflictDetectedPayload {
                    conflicts: &overview.conflicts,
                },
            );
        }
    }
}

/// 调度慢路径防抖推送（3.5s 合并窗口，绝不阻塞本地保存）。
pub fn schedule_slow_sync(app: &tauri::AppHandle, state: &AppState, workspace_root: PathBuf) {
    if let Ok(cached) = build_cached_overview(&workspace_root, None) {
        if cached.cloud_path.is_none() {
            return;
        }
        let _ = app.emit("sync:status-changed", &cached);
    }
    spawn_debounced_slow_sync(
        app.clone(),
        state.save_coordinator(),
        state.sync_coordinator(),
        workspace_root,
        state.config().device_id,
        state.pending_sync_gen.clone(),
        state.allow_close.clone(),
    );
}

fn spawn_debounced_slow_sync(
    app: tauri::AppHandle,
    save_coord: Arc<SaveCoordinator>,
    sync_coord: Arc<SyncCoordinator>,
    workspace_root: PathBuf,
    device_id: String,
    gen_counter: Arc<AtomicU64>,
    allow_close: Arc<AtomicBool>,
) {
    let my_gen = gen_counter.fetch_add(1, Ordering::SeqCst) + 1;
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(SLOW_SYNC_DEBOUNCE_MS));
        if allow_close.load(Ordering::SeqCst) || gen_counter.load(Ordering::SeqCst) != my_gen {
            return;
        }
        if let Ok(overview) =
            sync_coord.push_pending(&save_coord, &workspace_root, &device_id, current_time_ms())
        {
            emit_sync_overview(&app, &overview, true);
        }
    });
}

/// 桌面入口：装配状态、注册命令并挂载窗口关闭强刷盘守卫。
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_dir = resolve_app_data_dir();
            // 配置目录不可写时降级到当前工作目录，绝不因配置问题阻断启动。
            if std::fs::create_dir_all(&app_data_dir).is_err() {
                eprintln!(
                    "[mewse] 无法创建配置目录 {}，将使用工作目录",
                    app_data_dir.display()
                );
            }
            let (config, _created) = AppConfig::load_or_init(
                &config_path(&app_data_dir),
                mewse_core::config::app::default_device_label(),
            )
            .unwrap_or_else(|_| (AppConfig::fresh("Mewse"), true));

            // 主窗口由 `tauri.conf.json` 的 `create: false` 交由这里手动创建。
            //
            // 这样做的唯一目的是能在创建时通过 builder 指定 `background_color`：
            // 该值会同时写入窗口层与 webview 层，使 WebView2 在尚未绘制任何内容时
            // 也呈现主题底色，而不是它默认的白底。窗口随后立即显示，不做延迟，
            // 以保持「点击即出窗口」的启动手感。
            if let Some(window_config) = app
                .config()
                .app
                .windows
                .iter()
                .find(|window| window.label == "main")
                .cloned()
            {
                let color = theme_background_color(&config.theme);
                tauri::WebviewWindowBuilder::from_config(app.handle(), &window_config)?
                    .background_color(color)
                    .build()?;
            }

            app.manage(AppState::new(app_data_dir, config));
            Ok(())
        })
        .on_window_event(|window, event| {
            let label = window.label();
            if panel_window_ipc::is_panel_window_label(label) {
                let state = window.state::<AppState>();
                match event {
                    tauri::WindowEvent::CloseRequested { api, .. } => {
                        if !state.is_panel_close_allowed(label) {
                            api.prevent_close();
                            panel_window_ipc::persist_panel_window_rect(
                                window.app_handle(),
                                state.inner(),
                                label,
                            );
                            let _ = window.emit("panel:close-requested", ());
                        }
                    }
                    tauri::WindowEvent::Moved(_) | tauri::WindowEvent::Resized(_) => {
                        panel_window_ipc::capture_panel_window_rect(
                            window.app_handle(),
                            state.inner(),
                            label,
                        );
                    }
                    _ => {}
                }
                return;
            }
            if label != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                if !state.is_close_allowed() {
                    api.prevent_close();
                    let _ = window.emit("app:close-requested", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            ipc::bootstrap_app,
            ipc::select_or_create_workspace,
            ipc::switch_workspace,
            ipc::list_books_cmd,
            ipc::create_book_cmd,
            ipc::update_book_meta,
            ipc::delete_or_remove_book,
            ipc::get_app_config,
            ipc::update_theme,
            ipc::remember_opened_book_cmd,
            ipc::get_workspace_state,
            ipc::get_book_detail,
            ipc::probe_workspace_path,
            ipc::set_main_window_decorations,
            ipc::minimize_main_window,
            ipc::close_main_window,
            workbench::get_book_tree,
            workbench::create_volume_cmd,
            workbench::create_doc_node,
            workbench::rename_node,
            workbench::reorder_or_move_nodes,
            workbench::read_document_cmd,
            workbench::soft_delete_node,
            workbench::soft_delete_volume_cmd,
            workbench::list_trash_cmd,
            workbench::preview_trash_cmd,
            workbench::get_restore_guidance,
            workbench::restore_trash_item_cmd,
            workbench::purge_trash_items_cmd,
            workbench::empty_trash_cmd,
            workbench::preview_import_cmd,
            workbench::execute_import_cmd,
            workbench::get_book_meta,
            editor_ipc::save_document_cmd,
            editor_ipc::flush_all_dirty_documents,
            editor_ipc::confirm_app_close,
            editor_ipc::save_doc_cursor_cmd,
            editor_ipc::get_word_stats_summary_cmd,
            editor_ipc::update_typography_cmd,
            editor_ipc::update_publish_preset_cmd,
            editor_ipc::search_book_cmd,
            editor_ipc::export_chapter_to_file_cmd,
            editor_ipc::list_system_fonts_cmd,
            snapshot_ipc::list_snapshots_cmd,
            snapshot_ipc::create_snapshot_cmd,
            snapshot_ipc::read_snapshot_cmd,
            snapshot_ipc::diff_snapshot_cmd,
            snapshot_ipc::restore_snapshot_cmd,
            snapshot_ipc::maybe_auto_snapshot_cmd,
            snapshot_ipc::get_heatmap_cmd,
            snapshot_ipc::save_book_view_state_cmd,
            sync_ipc::inspect_cloud_workspace_cmd,
            sync_ipc::import_workspace_from_cloud_cmd,
            sync_ipc::get_sync_overview_cmd,
            sync_ipc::set_sync_target_cmd,
            sync_ipc::unlink_sync_target_cmd,
            sync_ipc::update_sync_settings_cmd,
            sync_ipc::sync_now_cmd,
            sync_ipc::apply_cloud_updates_cmd,
            sync_ipc::resolve_sync_conflict_cmd,
            sync_ipc::resolve_missing_item_cmd,
            sync_ipc::stop_book_watcher_cmd,
            sync_ipc::set_watcher_open_docs_cmd,
            sync_ipc::ack_external_clean_reload_cmd,
            sync_ipc::resolve_external_conflict_cmd,
            sync_ipc::resolve_external_deleted_cmd,
            sync_ipc::diff_texts_cmd,
            studio_ipc::load_studio_data_cmd,
            studio_ipc::save_world_categories_cmd,
            studio_ipc::delete_world_category_cmd,
            studio_ipc::upsert_world_entry_cmd,
            studio_ipc::delete_world_entry_cmd,
            studio_ipc::upsert_character_cmd,
            studio_ipc::delete_character_cmd,
            studio_ipc::save_character_graph_cmd,
            studio_ipc::save_master_outline_cmd,
            studio_ipc::save_plot_beats_cmd,
            studio_ipc::save_plot_timelines_cmd,
            studio_ipc::update_studio_prefs_cmd,
            panel_window_ipc::get_panel_window_context_cmd,
            panel_window_ipc::open_panel_window_cmd,
            panel_window_ipc::close_panel_window_cmd,
            panel_window_ipc::confirm_panel_close_cmd,
            panel_window_ipc::set_panel_window_pinned_cmd,
            panel_window_ipc::request_panel_mode_cmd,
            panel_window_ipc::report_panel_dock_stage_cmd,
            panel_window_ipc::begin_panel_window_drag_cmd,
            panel_window_ipc::update_panel_window_drag_cmd,
            panel_window_ipc::end_panel_window_drag_cmd,
            panel_window_ipc::start_panel_resize_cmd,
            panel_window_ipc::toggle_panel_maximize_cmd,
            panel_window_ipc::sync_panel_workbench_context_cmd,
            panel_window_ipc::broadcast_panel_book_tree_cmd,
            panel_window_ipc::dispatch_panel_action_cmd,
            panel_window_ipc::is_panel_window_open_cmd,
            journal_ipc::load_journal_data_cmd,
            journal_ipc::save_journal_annotations_cmd,
            journal_ipc::save_journal_foreshadows_cmd,
            journal_ipc::save_journal_notes_cmd,
            journal_ipc::save_chapter_journal_meta_cmd,
            journal_ipc::save_journal_check_prefs_cmd,
            journal_ipc::update_journal_prefs_cmd,
            journal_ipc::build_journal_check_report_cmd,
            journal_ipc::locate_check_word_cmd,
            studio_ipc::scan_studio_occurrences_cmd,
            studio_ipc::apply_studio_rename_cmd,
            assistant_ipc::load_assistant_data_cmd,
            assistant_ipc::get_daily_quote_cmd,
            assistant_ipc::upsert_pocket_entry_cmd,
            assistant_ipc::delete_pocket_entry_cmd,
            assistant_ipc::save_tech_categories_cmd,
            assistant_ipc::delete_tech_category_cmd,
            assistant_ipc::upsert_tech_entry_cmd,
            assistant_ipc::delete_tech_entry_cmd,
            assistant_ipc::restore_preset_techniques_cmd,
            assistant_ipc::update_assistant_prefs_cmd,
            semantic_ipc::get_semantic_pack_status_cmd,
            semantic_ipc::import_semantic_pack_cmd,
            semantic_ipc::download_semantic_pack_cmd,
            semantic_ipc::cancel_semantic_pack_download_cmd,
            semantic_ipc::search_semantic_words_cmd,
            llm_ipc::get_llm_config_cmd,
            llm_ipc::upsert_llm_profile_cmd,
            llm_ipc::delete_llm_profile_cmd,
            llm_ipc::set_default_llm_profile_cmd,
            llm_ipc::update_llm_network_settings_cmd,
            llm_ipc::test_llm_connection_cmd,
            llm_ipc::list_llm_models_cmd,
            llm_ipc::llm_start_stream_cmd,
            llm_ipc::llm_cancel_stream_cmd,
            llm_ipc::update_mascot_prefs_cmd,
            llm_ipc::update_muse_prefs_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("启动 Mewse 主窗口失败");
}

/// 配置 Schema 版本一致性守卫：迁移逻辑接入前，版本不一致时明确报错而非静默错读。
pub fn assert_schema_version(config: &AppConfig) -> Result<(), String> {
    if config.schema_version == CONFIG_SCHEMA_VERSION {
        Ok(())
    } else {
        Err(format!(
            "配置 Schema 版本不匹配：期望 {CONFIG_SCHEMA_VERSION}，实际 {}",
            config.schema_version
        ))
    }
}

#[cfg(test)]
fn test_support_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/test-tmp/app-state")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_state_starts_with_fresh_config() {
        let dir = crate::test_support_dir();
        let config = AppConfig::fresh("测试机");
        let state = AppState::new(dir.clone(), config.clone());
        assert_eq!(state.config().device_id, config.device_id);
        assert_eq!(state.app_data_dir(), dir);
        assert!(!state.is_close_allowed());
        state.allow_window_close();
        assert!(state.is_close_allowed());
    }

    #[test]
    fn app_state_updates_config_snapshot() {
        let state = AppState::new(PathBuf::from("."), AppConfig::fresh("测试机"));
        let mut next = state.config();
        next.theme = "dark".to_string();
        state.set_config(next);
        assert_eq!(state.config().theme, "dark");
    }

    #[test]
    fn schema_guard_accepts_current_version() {
        assert!(assert_schema_version(&AppConfig::fresh("测试机")).is_ok());
        let mut stale = AppConfig::fresh("测试机");
        stale.schema_version = 999;
        assert!(assert_schema_version(&stale).is_err());
    }
}
