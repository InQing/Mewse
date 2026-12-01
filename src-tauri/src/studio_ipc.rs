//! V2 阶段一「设定台（Studio）」IPC 命令层与系统级独立悬浮窗生命周期管理。
//!
//! 职责边界：
//! - 所有磁盘读写经 `StudioCoordinator` 下沉到 `mewse-core`；
//! - 每次写盘/直删后自动登记 `SyncCoordinator` 并调度 3.5s 慢路径推送；
//! - 跨窗口广播 `studio:data-updated` / `studio:prefs-updated` / `studio:navigate` / `studio:window-closed`。

use std::path::PathBuf;

use mewse_core::book::library::current_time_ms;
use mewse_core::config::app::{AppConfig, StudioPrefs};
use mewse_core::error::MewseError;
use mewse_core::studio::{
    CharacterGraph, CharacterItem, DeleteCategoryStrategy, PlotBeat, PlotTimelines, StudioData,
    StudioMutationOutcome, WorldCategory, WorldEntry,
};
use serde::{Deserialize, Serialize};
use tauri::{Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

use crate::ipc::IpcResult;
use crate::{schedule_slow_sync, AppState};

pub const STUDIO_WINDOW_LABEL: &str = "studio";

fn join_err(err: tauri::Error) -> MewseError {
    MewseError::internal_io(format!("后台任务执行失败：{err}"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioNavigatePayload {
    pub tab: String,
    pub char_sub: Option<String>,
    pub plot_sub: Option<String>,
    pub entry_id: Option<String>,
    pub char_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioWindowContext {
    pub workspace_path: String,
    pub book_id: String,
    pub book_title: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioWindowBootstrap {
    pub context: Option<StudioWindowContext>,
    pub config: AppConfig,
    pub data: Option<StudioData>,
    pub pending_navigate: Option<StudioNavigatePayload>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StudioDataUpdatedPayload {
    book_id: String,
    source_window: String,
    data: StudioData,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StudioModeRequestedPayload {
    mode: String,
    dock_side: Option<String>,
}

fn finish_mutation(
    app: &tauri::AppHandle,
    state: &AppState,
    workspace_root: PathBuf,
    book_id: &str,
    source_window: &str,
    outcome: StudioMutationOutcome,
) -> StudioData {
    let sync_coord = state.sync_coordinator();
    if !outcome.changed_rel_paths.is_empty() {
        sync_coord.record_local_changes(&workspace_root, outcome.changed_rel_paths);
    }
    for del_rel in &outcome.deleted_rel_paths {
        sync_coord.record_intentional_delete(&workspace_root, del_rel, None);
    }
    schedule_slow_sync(app, state, workspace_root);
    let _ = app.emit(
        "studio:data-updated",
        StudioDataUpdatedPayload {
            book_id: book_id.to_string(),
            source_window: source_window.to_string(),
            data: outcome.data.clone(),
        },
    );
    outcome.data
}

/// 加载作品级设定台全部数据（老作品无 `_worldbook/` 时自动返回默认空结构）。
#[tauri::command]
pub async fn load_studio_data_cmd(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
) -> IpcResult<StudioData> {
    let root = PathBuf::from(workspace_path);
    let studio_coord = state.studio_coordinator();
    tauri::async_runtime::spawn_blocking(move || studio_coord.load(&root, &book_id))
        .await
        .map_err(join_err)?
}

#[tauri::command]
pub async fn save_world_categories_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    categories: Vec<WorldCategory>,
) -> IpcResult<StudioData> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let studio_coord = state.studio_coordinator();
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        studio_coord.save_world_categories(&root, &book_id, categories, Some(&echo))
    })
    .await
    .map_err(join_err)??;
    Ok(finish_mutation(
        &app,
        state.inner(),
        root_sync,
        &bid,
        window.label(),
        outcome,
    ))
}

#[tauri::command]
pub async fn delete_world_category_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    category_id: String,
    strategy: DeleteCategoryStrategy,
) -> IpcResult<StudioData> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let studio_coord = state.studio_coordinator();
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        studio_coord.delete_world_category(
            &root,
            &book_id,
            &category_id,
            strategy,
            current_time_ms(),
            Some(&echo),
        )
    })
    .await
    .map_err(join_err)??;
    Ok(finish_mutation(
        &app,
        state.inner(),
        root_sync,
        &bid,
        window.label(),
        outcome,
    ))
}

#[tauri::command]
pub async fn upsert_world_entry_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    entry: WorldEntry,
) -> IpcResult<StudioData> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let studio_coord = state.studio_coordinator();
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        studio_coord.upsert_world_entry(&root, &book_id, entry, current_time_ms(), Some(&echo))
    })
    .await
    .map_err(join_err)??;
    Ok(finish_mutation(
        &app,
        state.inner(),
        root_sync,
        &bid,
        window.label(),
        outcome,
    ))
}

#[tauri::command]
pub async fn delete_world_entry_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    entry_id: String,
) -> IpcResult<StudioData> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let studio_coord = state.studio_coordinator();
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        studio_coord.delete_world_entry(&root, &book_id, &entry_id, Some(&echo))
    })
    .await
    .map_err(join_err)??;
    Ok(finish_mutation(
        &app,
        state.inner(),
        root_sync,
        &bid,
        window.label(),
        outcome,
    ))
}

#[tauri::command]
pub async fn upsert_character_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    item: CharacterItem,
) -> IpcResult<StudioData> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let studio_coord = state.studio_coordinator();
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        studio_coord.upsert_character(&root, &book_id, item, current_time_ms(), Some(&echo))
    })
    .await
    .map_err(join_err)??;
    Ok(finish_mutation(
        &app,
        state.inner(),
        root_sync,
        &bid,
        window.label(),
        outcome,
    ))
}

#[tauri::command]
pub async fn delete_character_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    char_id: String,
) -> IpcResult<StudioData> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let studio_coord = state.studio_coordinator();
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        studio_coord.delete_character(&root, &book_id, &char_id, Some(&echo))
    })
    .await
    .map_err(join_err)??;
    Ok(finish_mutation(
        &app,
        state.inner(),
        root_sync,
        &bid,
        window.label(),
        outcome,
    ))
}

#[tauri::command]
pub async fn save_character_graph_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    graph: CharacterGraph,
) -> IpcResult<StudioData> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let studio_coord = state.studio_coordinator();
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        studio_coord.save_character_graph(&root, &book_id, graph, Some(&echo))
    })
    .await
    .map_err(join_err)??;
    Ok(finish_mutation(
        &app,
        state.inner(),
        root_sync,
        &bid,
        window.label(),
        outcome,
    ))
}

#[tauri::command]
pub async fn save_master_outline_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    markdown: String,
) -> IpcResult<StudioData> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let studio_coord = state.studio_coordinator();
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        studio_coord.save_master_outline(&root, &book_id, markdown, Some(&echo))
    })
    .await
    .map_err(join_err)??;
    Ok(finish_mutation(
        &app,
        state.inner(),
        root_sync,
        &bid,
        window.label(),
        outcome,
    ))
}

#[tauri::command]
pub async fn save_plot_beats_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    beats: Vec<PlotBeat>,
) -> IpcResult<StudioData> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let studio_coord = state.studio_coordinator();
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        studio_coord.save_plot_beats(&root, &book_id, beats, Some(&echo))
    })
    .await
    .map_err(join_err)??;
    Ok(finish_mutation(
        &app,
        state.inner(),
        root_sync,
        &bid,
        window.label(),
        outcome,
    ))
}

#[tauri::command]
pub async fn save_plot_timelines_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    timelines: PlotTimelines,
) -> IpcResult<StudioData> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let studio_coord = state.studio_coordinator();
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        studio_coord.save_plot_timelines(&root, &book_id, timelines, Some(&echo))
    })
    .await
    .map_err(join_err)??;
    Ok(finish_mutation(
        &app,
        state.inner(),
        root_sync,
        &bid,
        window.label(),
        outcome,
    ))
}

/// 持久化设定台窗口与视图偏好，并同步至其他窗口。
#[tauri::command]
pub async fn update_studio_prefs_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    prefs: StudioPrefs,
) -> IpcResult<AppConfig> {
    let mut config = state.config();
    config.set_studio_prefs(prefs);
    config.save(&state.config_path())?;
    state.set_config(config.clone());
    let _ = app.emit("studio:prefs-updated", &config.studio_prefs);
    Ok(config)
}

/// 独立悬浮窗冷启动初始化：一次性获取作品上下文、主题配置、设定数据与待处理跳转。
#[tauri::command]
pub async fn get_studio_window_context_cmd(
    state: tauri::State<'_, AppState>,
) -> IpcResult<StudioWindowBootstrap> {
    let config = state.config();
    let context = state.studio_window_context();
    let pending_navigate = state.take_pending_studio_nav();
    let data = if let Some(ctx) = &context {
        let root = PathBuf::from(&ctx.workspace_path);
        let book_id = ctx.book_id.clone();
        let studio_coord = state.studio_coordinator();
        tauri::async_runtime::spawn_blocking(move || studio_coord.load(&root, &book_id))
            .await
            .map_err(join_err)??
            .into()
    } else {
        None
    };
    Ok(StudioWindowBootstrap {
        context,
        config,
        data,
        pending_navigate,
    })
}

/// 屏外安全回落：判断目标位置是否与任一现存显示器的可见区域足够相交。
fn is_rect_visible_on_any_monitor(app: &tauri::AppHandle, x: i32, y: i32, w: u32, h: u32) -> bool {
    let Ok(monitors) = app.available_monitors() else {
        return false;
    };
    if monitors.is_empty() {
        return false;
    }
    let x1 = x as f64;
    let y1 = y as f64;
    let x2 = x1 + w as f64;
    let y2 = y1 + h as f64;

    for m in monitors {
        let scale = m.scale_factor();
        let pos = m.position().to_logical::<f64>(scale);
        let size = m.size().to_logical::<f64>(scale);
        let mx1 = pos.x;
        let my1 = pos.y;
        let mx2 = mx1 + size.width;
        let my2 = my1 + size.height;

        let overlap_w = (x2.min(mx2) - x1.max(mx1)).max(0.0);
        let overlap_h = (y2.min(my2) - y1.max(my1)).max(0.0);
        if overlap_w >= 140.0 && overlap_h >= 80.0 && y1 >= my1 - 16.0 {
            return true;
        }
    }
    false
}

/// 仅将当前独立窗口的最新逻辑坐标与尺寸刷新到内存配置（不立即写盘，适合高频 Move/Resize 事件）。
pub fn capture_studio_window_rect(app: &tauri::AppHandle, state: &AppState) {
    let Some(win) = app.get_webview_window(STUDIO_WINDOW_LABEL) else {
        return;
    };
    let Ok(scale) = win.scale_factor() else {
        return;
    };
    let Ok(pos) = win.outer_position() else {
        return;
    };
    let Ok(size) = win.inner_size() else {
        return;
    };
    let l_pos = pos.to_logical::<i32>(scale);
    let l_size = size.to_logical::<u32>(scale);
    if l_size.width < 300 || l_size.height < 240 {
        return;
    }
    let mut cfg = state.config();
    let mut prefs = cfg.studio_prefs.clone();
    prefs.float_x = Some(l_pos.x);
    prefs.float_y = Some(l_pos.y);
    prefs.float_w = l_size.width;
    prefs.float_h = l_size.height;
    cfg.set_studio_prefs(prefs);
    state.set_config(cfg);
}

/// 采集独立窗口最新坐标并原子落盘到 `app_config.json`。
pub fn persist_studio_window_rect(app: &tauri::AppHandle, state: &AppState) {
    capture_studio_window_rect(app, state);
    let cfg = state.config();
    let _ = cfg.save(&state.config_path());
}

/// 强制直接关闭独立悬浮窗（主窗口退出或切作品时使用）。
pub fn force_close_studio_window(app: &tauri::AppHandle, state: &AppState) {
    if let Some(win) = app.get_webview_window(STUDIO_WINDOW_LABEL) {
        persist_studio_window_rect(app, state);
        state.set_studio_close_allowed(true);
        let _ = win.close();
    }
}

/// 打开或激活系统级独立悬浮窗，支持屏外安全回落、置顶恢复与定位跳转。
#[tauri::command]
pub async fn open_studio_window_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    book_title: String,
    navigate: Option<StudioNavigatePayload>,
) -> IpcResult<()> {
    let ctx = StudioWindowContext {
        workspace_path,
        book_id,
        book_title: book_title.clone(),
    };
    let prev_book = state.studio_window_context().map(|c| c.book_id);
    state.set_studio_window_context(Some(ctx.clone()));
    state.set_studio_close_allowed(false);

    if let Some(existing) = app.get_webview_window(STUDIO_WINDOW_LABEL) {
        let _ = existing.set_title(&format!("设定台 · {book_title}"));
        let _ = existing.unminimize();
        let _ = existing.show();
        let _ = existing.set_focus();
        if prev_book.as_deref() != Some(ctx.book_id.as_str()) {
            let _ = existing.emit("studio:context-changed", &ctx);
        }
        if let Some(nav) = navigate {
            let _ = existing.emit("studio:navigate", &nav);
        }
        return Ok(());
    }

    if let Some(nav) = navigate {
        state.set_pending_studio_nav(Some(nav));
    }

    let prefs = state.config().studio_prefs.normalized();
    let mut builder = WebviewWindowBuilder::new(
        &app,
        STUDIO_WINDOW_LABEL,
        WebviewUrl::App("index.html?window=studio".into()),
    )
    .title(format!("设定台 · {book_title}"))
    .inner_size(prefs.float_w as f64, prefs.float_h as f64)
    .min_inner_size(540.0, 420.0)
    .resizable(true)
    .decorations(true)
    .always_on_top(prefs.pinned);

    if let (Some(x), Some(y)) = (prefs.float_x, prefs.float_y) {
        if is_rect_visible_on_any_monitor(&app, x, y, prefs.float_w, prefs.float_h) {
            builder = builder.position(x as f64, y as f64);
        } else {
            builder = builder.center();
        }
    } else {
        builder = builder.center();
    }

    let created = builder
        .build()
        .map_err(|e| MewseError::internal_io(format!("创建设定台独立窗口失败：{e}")))?;
    let _ = created.set_focus();
    Ok(())
}

/// 关闭独立悬浮窗（触发独立窗先刷盘再关闭）。
#[tauri::command]
pub async fn close_studio_window_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> IpcResult<()> {
    if let Some(win) = app.get_webview_window(STUDIO_WINDOW_LABEL) {
        persist_studio_window_rect(&app, state.inner());
        let _ = win.emit("studio:close-requested", ());
    }
    Ok(())
}

/// 独立窗前端刷盘完成后调用：持久化坐标、放行关闭并通知主窗口收起状态。
#[tauri::command]
pub async fn confirm_studio_close_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
) -> IpcResult<()> {
    persist_studio_window_rect(&app, state.inner());
    state.set_studio_close_allowed(true);
    let _ = app.emit_to("main", "studio:window-closed", ());
    window
        .close()
        .map_err(|e| MewseError::internal_io(format!("关闭设定台窗口失败：{e}")))
}

/// 切换独立悬浮窗「窗口置顶」并持久化偏好。
#[tauri::command]
pub async fn set_studio_window_pinned_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    pinned: bool,
) -> IpcResult<AppConfig> {
    if let Some(win) = app.get_webview_window(STUDIO_WINDOW_LABEL) {
        win.set_always_on_top(pinned)
            .map_err(|e| MewseError::internal_io(format!("设置窗口置顶失败：{e}")))?;
    }
    let mut cfg = state.config();
    let mut prefs = cfg.studio_prefs.clone();
    prefs.pinned = pinned;
    cfg.set_studio_prefs(prefs);
    cfg.save(&state.config_path())?;
    state.set_config(cfg.clone());
    let _ = app.emit("studio:prefs-updated", &config_prefs(&cfg));
    Ok(cfg)
}

fn config_prefs(cfg: &AppConfig) -> &StudioPrefs {
    &cfg.studio_prefs
}

/// 从独立窗一键切换至主窗口内嵌形态（停靠分屏或独占主画布）：刷盘后关闭独立窗并聚焦主窗口。
#[tauri::command]
pub async fn request_studio_mode_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    mode: String,
    dock_side: Option<String>,
) -> IpcResult<()> {
    persist_studio_window_rect(&app, state.inner());
    if let Some(win) = app.get_webview_window(STUDIO_WINDOW_LABEL) {
        state.set_studio_close_allowed(true);
        let _ = win.close();
    }
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.unminimize();
        let _ = main_win.show();
        let _ = main_win.set_focus();
        let _ = main_win.emit(
            "studio:mode-requested",
            StudioModeRequestedPayload { mode, dock_side },
        );
    }
    Ok(())
}
