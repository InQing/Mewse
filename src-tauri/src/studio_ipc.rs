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
    hit_test_dock_zone, CharacterGraph, CharacterItem, DeleteCategoryStrategy, DockHitTestInput,
    OccurrenceReport, PlotBeat, PlotTimelines, RenameApplyResult, RenameSelection, StudioData,
    StudioDockPreviewPayload, StudioDockZone, StudioMutationOutcome, WorldCategory, WorldEntry,
    OCCURRENCE_DISPLAY_LIMIT,
};
use serde::{Deserialize, Serialize};
use tauri::{
    Emitter, LogicalPosition, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder,
};
use tauri_runtime::ResizeDirection;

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
    collapse_sidebar: bool,
}

/// 主窗口工作台 `<main>` 写作舞台逻辑边界（由前端 `ResizeObserver` 同步）。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioDockStage {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub sidebar_collapsed: bool,
}

/// 系统级独立悬浮窗跨窗拖拽会话状态。
#[derive(Debug, Clone)]
pub struct StudioDragSession {
    pub origin_pos: (i32, i32),
    pub grab_ratio_x: f64,
    pub grab_offset_y_logical: f64,
    pub last_preview: StudioDockPreviewPayload,
}

/// 独立悬浮窗结束拖拽时的裁决结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioDragEndResult {
    pub action: String,
    pub mode: Option<String>,
    pub dock_side: Option<String>,
    pub collapse_sidebar: bool,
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

/// 全书设定出场反查（只读）：按卷章顺序扫描主名称与全部别名。
///
/// `dirty_overrides` 携带前端尚未落盘的内存正文，保证刚写的段落立即可查。
#[tauri::command]
pub async fn scan_studio_occurrences_cmd(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    name: String,
    aliases: Vec<String>,
    dirty_overrides: Option<Vec<StudioTextOverride>>,
) -> IpcResult<OccurrenceReport> {
    let root = PathBuf::from(workspace_path);
    let studio_coord = state.studio_coordinator();
    let overrides: Vec<(String, String)> = dirty_overrides
        .unwrap_or_default()
        .into_iter()
        .map(|o| (o.doc_id, o.content))
        .collect();
    tauri::async_runtime::spawn_blocking(move || {
        studio_coord.scan_occurrences(
            &root,
            &book_id,
            &name,
            &aliases,
            &overrides,
            OCCURRENCE_DISPLAY_LIMIT,
        )
    })
    .await
    .map_err(join_err)?
}

/// 全书安全批量改名：先逐章创建 V1 历史快照，再原子替换正文。
///
/// `selections` 为空时表示替换全部命中；携带时仅替换逐条勾选的项。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn apply_studio_rename_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    name: String,
    aliases: Vec<String>,
    new_name: String,
    selections: Option<Vec<RenameSelection>>,
) -> IpcResult<RenameApplyResult> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let studio_coord = state.studio_coordinator();
    let device_id = state.config().device_id;
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let result = tauri::async_runtime::spawn_blocking(move || {
        studio_coord.apply_rename(
            &root,
            &book_id,
            &name,
            &aliases,
            &new_name,
            selections.as_deref(),
            &device_id,
            current_time_ms(),
            Some(&echo),
        )
    })
    .await
    .map_err(join_err)??;

    // 改名后整部作品正文与快照均已变更，交由统一慢路径同步重扫比对落盘与推送。
    schedule_slow_sync(&app, state.inner(), root_sync);

    Ok(result)
}

/// 前端尚未落盘的内存正文覆盖项（供反查实时准确）。
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioTextOverride {
    pub doc_id: String,
    pub content: String,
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

/// 查找当前全局指针所在显示器并计算使设定台顶栏中点精准对齐指针的逻辑坐标（支持跨副屏钳位）。
fn resolve_cursor_anchor_logical_pos(
    app: &tauri::AppHandle,
    float_w: u32,
    float_h: u32,
) -> Option<(f64, f64)> {
    let cursor = app.cursor_position().ok()?;
    let monitors = app.available_monitors().ok()?;
    let target_monitor = monitors
        .iter()
        .find(|m| {
            let mp = m.position();
            let ms = m.size();
            let mx1 = mp.x as f64;
            let my1 = mp.y as f64;
            let mx2 = mx1 + ms.width as f64;
            let my2 = my1 + ms.height as f64;
            cursor.x >= mx1 && cursor.x < mx2 && cursor.y >= my1 && cursor.y < my2
        })
        .or_else(|| monitors.first())?;

    let scale = target_monitor.scale_factor();
    let m_pos = target_monitor.position().to_logical::<f64>(scale);
    let m_size = target_monitor.size().to_logical::<f64>(scale);
    let cursor_l = cursor.to_logical::<f64>(scale);

    let w = float_w as f64;
    let h = float_h as f64;
    let min_x = m_pos.x + 8.0;
    let max_x = (m_pos.x + m_size.width - w - 8.0).max(min_x);
    let min_y = m_pos.y + 8.0;
    let max_y = (m_pos.y + m_size.height - h - 8.0).max(min_y);

    let x = (cursor_l.x - w * 0.5).clamp(min_x, max_x);
    let y = (cursor_l.y - 22.0).clamp(min_y, max_y);
    Some((x, y))
}

/// 打开或激活系统级独立悬浮窗，支持无边框单顶栏、指针处锚定弹出、屏外安全回落、置顶恢复与定位跳转。
#[tauri::command]
pub async fn open_studio_window_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    book_title: String,
    navigate: Option<StudioNavigatePayload>,
    anchor_at_cursor: Option<bool>,
) -> IpcResult<()> {
    let ctx = StudioWindowContext {
        workspace_path,
        book_id,
        book_title: book_title.clone(),
    };
    let prev_book = state.studio_window_context().map(|c| c.book_id);
    state.set_studio_window_context(Some(ctx.clone()));
    state.set_studio_close_allowed(false);

    let prefs = state.config().studio_prefs.normalized();
    let anchor_cursor = anchor_at_cursor.unwrap_or(false);

    if let Some(existing) = app.get_webview_window(STUDIO_WINDOW_LABEL) {
        let _ = existing.set_title(&format!("设定台 · {book_title}"));
        let _ = existing.unminimize();
        if anchor_cursor {
            if existing.is_maximized().unwrap_or(false) {
                let _ = existing.unmaximize();
            }
            if let Some((ax, ay)) =
                resolve_cursor_anchor_logical_pos(&app, prefs.float_w, prefs.float_h)
            {
                let _ = existing.set_position(LogicalPosition::new(ax, ay));
            }
        }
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

    let mut builder = WebviewWindowBuilder::new(
        &app,
        STUDIO_WINDOW_LABEL,
        WebviewUrl::App("index.html?window=studio".into()),
    )
    .title(format!("设定台 · {book_title}"))
    .inner_size(prefs.float_w as f64, prefs.float_h as f64)
    .min_inner_size(540.0, 420.0)
    .resizable(true)
    .decorations(false)
    .shadow(true)
    .always_on_top(prefs.pinned);

    if anchor_cursor {
        if let Some((ax, ay)) =
            resolve_cursor_anchor_logical_pos(&app, prefs.float_w, prefs.float_h)
        {
            builder = builder.position(ax, ay);
        } else {
            builder = builder.center();
        }
    } else if let (Some(x), Some(y)) = (prefs.float_x, prefs.float_y) {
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

/// 从独立窗切换至主窗口内嵌形态（停靠分屏或独占主画布）：落盘新模式、关闭独立窗并聚焦主窗口。
#[tauri::command]
pub async fn request_studio_mode_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    mode: String,
    dock_side: Option<String>,
    collapse_sidebar: Option<bool>,
    skip_rect_persist: Option<bool>,
) -> IpcResult<()> {
    if !skip_rect_persist.unwrap_or(false) {
        persist_studio_window_rect(&app, state.inner());
    }
    let mut cfg = state.config();
    let mut prefs = cfg.studio_prefs.clone();
    prefs.mode = mode.clone();
    if let Some(side) = &dock_side {
        prefs.dock_side = side.clone();
    }
    if mode != "fullscreen" {
        prefs.last_non_full_mode = mode.clone();
    }
    cfg.set_studio_prefs(prefs);
    let _ = cfg.save(&state.config_path());
    state.set_config(cfg.clone());
    let _ = app.emit("studio:prefs-updated", config_prefs(&cfg));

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
            StudioModeRequestedPayload {
                mode,
                dock_side,
                collapse_sidebar: collapse_sidebar.unwrap_or(false),
            },
        );
    }
    Ok(())
}

/// 主窗口上报当前 `<main>` 写作舞台逻辑边界（专注模式或非工作台页面上报 `None`）。
#[tauri::command]
pub async fn report_studio_dock_stage_cmd(
    state: tauri::State<'_, AppState>,
    stage: Option<StudioDockStage>,
) -> IpcResult<()> {
    state.set_studio_dock_stage(stage);
    Ok(())
}

fn emit_dock_preview(app: &tauri::AppHandle, preview: &StudioDockPreviewPayload) {
    let _ = app.emit_to("main", "studio:dock-preview", preview);
}

fn eval_main_dock_preview(app: &tauri::AppHandle, state: &AppState) -> StudioDockPreviewPayload {
    let Some(stage) = state.studio_dock_stage() else {
        return StudioDockPreviewPayload::empty();
    };
    let Some(main_win) = app.get_webview_window("main") else {
        return StudioDockPreviewPayload::empty();
    };
    if !main_win.is_visible().unwrap_or(false) || main_win.is_minimized().unwrap_or(false) {
        return StudioDockPreviewPayload::empty();
    }
    let (Ok(cursor), Ok(main_pos), Ok(main_size), Ok(main_scale)) = (
        app.cursor_position(),
        main_win.inner_position(),
        main_win.inner_size(),
        main_win.scale_factor(),
    ) else {
        return StudioDockPreviewPayload::empty();
    };

    let stage_phys_x = main_pos.x as f64 + stage.x * main_scale;
    let stage_phys_y = main_pos.y as f64 + stage.y * main_scale;
    let stage_phys_w = stage.width * main_scale;
    let stage_phys_h = stage.height * main_scale;

    hit_test_dock_zone(DockHitTestInput {
        cursor_x: cursor.x,
        cursor_y: cursor.y,
        window_phys_x: main_pos.x as f64,
        window_phys_y: main_pos.y as f64,
        window_phys_w: main_size.width as f64,
        window_phys_h: main_size.height as f64,
        stage_phys_x,
        stage_phys_y,
        stage_phys_w,
        stage_phys_h,
        stage_logical_w: stage.width,
        main_scale,
        sidebar_collapsed: stage.sidebar_collapsed,
    })
}

/// 启动系统级独立悬浮窗跨窗拖拽会话；若原窗口最大化则先还原并居中贴合指针。
#[tauri::command]
pub async fn begin_studio_window_drag_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> IpcResult<()> {
    let Some(win) = app.get_webview_window(STUDIO_WINDOW_LABEL) else {
        return Ok(());
    };
    let Ok(cursor) = app.cursor_position() else {
        return Ok(());
    };
    let Ok(scale) = win.scale_factor() else {
        return Ok(());
    };
    let was_maximized = win.is_maximized().unwrap_or(false);
    let Ok(orig_pos) = win.outer_position() else {
        return Ok(());
    };
    if was_maximized {
        let _ = win.unmaximize();
    }
    let Ok(outer_size) = win.outer_size() else {
        return Ok(());
    };
    let Ok(curr_pos) = win.outer_position() else {
        return Ok(());
    };

    let (grab_ratio_x, grab_offset_y_logical) = if was_maximized {
        let ratio = 0.5;
        let offset_y_l = 22.0;
        let nx = (cursor.x - outer_size.width as f64 * ratio).round() as i32;
        let ny = (cursor.y - offset_y_l * scale).round() as i32;
        let _ = win.set_position(PhysicalPosition::new(nx, ny));
        (ratio, offset_y_l)
    } else {
        let w = (outer_size.width as f64).max(1.0);
        let ratio = ((cursor.x - curr_pos.x as f64) / w).clamp(0.05, 0.95);
        let offset_y_l = ((cursor.y - curr_pos.y as f64) / scale).clamp(4.0, 44.0);
        (ratio, offset_y_l)
    };

    let preview = eval_main_dock_preview(&app, state.inner());
    emit_dock_preview(&app, &preview);

    let session = StudioDragSession {
        origin_pos: (orig_pos.x, orig_pos.y),
        grab_ratio_x,
        grab_offset_y_logical,
        last_preview: preview,
    };
    state.with_studio_drag_session(|slot| {
        *slot = Some(session);
    });
    Ok(())
}

/// 拖拽帧更新：按全局物理光标移动独立窗、向主窗口增量同步热区预览，并返回最新预览给独立窗自身展示反馈。
#[tauri::command]
pub async fn update_studio_window_drag_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> IpcResult<StudioDockPreviewPayload> {
    let Some(win) = app.get_webview_window(STUDIO_WINDOW_LABEL) else {
        return Ok(StudioDockPreviewPayload::empty());
    };
    let Ok(cursor) = app.cursor_position() else {
        return Ok(StudioDockPreviewPayload::empty());
    };
    let Ok(outer_size) = win.outer_size() else {
        return Ok(StudioDockPreviewPayload::empty());
    };
    let Ok(scale) = win.scale_factor() else {
        return Ok(StudioDockPreviewPayload::empty());
    };

    let snapshot = state
        .with_studio_drag_session(|slot| slot.clone())
        .flatten();
    let Some(session) = snapshot else {
        return Ok(StudioDockPreviewPayload::empty());
    };

    let next_x = (cursor.x - outer_size.width as f64 * session.grab_ratio_x).round() as i32;
    let next_y = (cursor.y - session.grab_offset_y_logical * scale).round() as i32;
    let _ = win.set_position(PhysicalPosition::new(next_x, next_y));

    let preview = eval_main_dock_preview(&app, state.inner());
    let changed = state
        .with_studio_drag_session(|slot| {
            if let Some(s) = slot.as_mut() {
                if s.last_preview != preview {
                    s.last_preview = preview.clone();
                    return true;
                }
            }
            false
        })
        .unwrap_or(false);

    if changed {
        emit_dock_preview(&app, &preview);
    }
    Ok(preview)
}

/// 结束独立悬浮窗拖拽：清空主窗预览并裁决取消复位、吸附停靠或保留悬浮。
#[tauri::command]
pub async fn end_studio_window_drag_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    cancelled: bool,
) -> IpcResult<StudioDragEndResult> {
    let session = state.take_studio_drag_session();
    emit_dock_preview(&app, &StudioDockPreviewPayload::empty());

    if cancelled {
        if let (Some(s), Some(win)) = (session, app.get_webview_window(STUDIO_WINDOW_LABEL)) {
            let _ = win.set_position(PhysicalPosition::new(s.origin_pos.0, s.origin_pos.1));
        }
        return Ok(StudioDragEndResult {
            action: "cancelled".to_string(),
            mode: None,
            dock_side: None,
            collapse_sidebar: false,
        });
    }

    let preview = eval_main_dock_preview(&app, state.inner());
    if let Some(zone) = preview.zone {
        if !preview.blocked {
            let (mode, dock_side) = match zone {
                StudioDockZone::Left => ("docked".to_string(), Some("left".to_string())),
                StudioDockZone::Right => ("docked".to_string(), Some("right".to_string())),
                StudioDockZone::Top => ("fullscreen".to_string(), None),
            };
            return Ok(StudioDragEndResult {
                action: "dock".to_string(),
                mode: Some(mode),
                dock_side,
                collapse_sidebar: preview.auto_collapse_sidebar,
            });
        }
    }

    persist_studio_window_rect(&app, state.inner());
    Ok(StudioDragEndResult {
        action: "floating".to_string(),
        mode: None,
        dock_side: None,
        collapse_sidebar: false,
    })
}

/// 触发系统级八方向边缘拖拽缩放（用于无边框独立悬浮窗）。
#[tauri::command]
pub async fn start_studio_resize_cmd(window: tauri::Window, direction: String) -> IpcResult<()> {
    if window.label() != STUDIO_WINDOW_LABEL {
        return Ok(());
    }
    let dir = match direction.as_str() {
        "n" => ResizeDirection::North,
        "s" => ResizeDirection::South,
        "e" => ResizeDirection::East,
        "w" => ResizeDirection::West,
        "ne" => ResizeDirection::NorthEast,
        "nw" => ResizeDirection::NorthWest,
        "se" => ResizeDirection::SouthEast,
        "sw" => ResizeDirection::SouthWest,
        _ => {
            return Err(MewseError::internal_io(format!(
                "无效缩放方向：{direction}"
            )))
        }
    };
    window
        .start_resize_dragging(dir)
        .map_err(|e| MewseError::internal_io(format!("触发窗口缩放失败：{e}")))
}

/// 切换独立悬浮窗在当前显示器的最大化 / 还原状态。
#[tauri::command]
pub async fn toggle_studio_maximize_cmd(window: tauri::Window) -> IpcResult<bool> {
    if window.label() != STUDIO_WINDOW_LABEL {
        return Ok(false);
    }
    let currently_max = window.is_maximized().unwrap_or(false);
    if currently_max {
        window
            .unmaximize()
            .map_err(|e| MewseError::internal_io(format!("还原设定台窗口失败：{e}")))?;
        Ok(false)
    } else {
        window
            .maximize()
            .map_err(|e| MewseError::internal_io(format!("最大化设定台窗口失败：{e}")))?;
        Ok(true)
    }
}
