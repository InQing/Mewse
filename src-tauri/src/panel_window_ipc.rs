//! V2 统一面板多窗与跨窗拖拽 IPC 命令层（设定台 / 手账 / 锦囊共享）。
//!
//! 职责边界：
//! - 统一管理 `studio` / `journal` / `assistant` 三个系统级无边框独立悬浮窗的创建、激活、几何记忆、置顶、缩放与关闭；
//! - 复用 `mewse_core::studio::hit_test_dock_zone` 物理像素热区内核，实现三面板一致的跨窗拖拽停靠预览与吸附落位；
//! - 提供主窗口 ↔ 独立窗上下文同步（切书/切章/目录树更新）与跨窗联动动作派发（跳章定位、体检高亮、游离重锚定、改名热刷新）。

use std::path::PathBuf;

use mewse_core::assistant::AssistantData;
use mewse_core::book::library::current_time_ms;
use mewse_core::book::tree::{BookTree, BookTreeStore};
use mewse_core::config::app::AppConfig;
use mewse_core::error::MewseError;
use mewse_core::journal::JournalData;
use mewse_core::studio::{
    hit_test_dock_zone, DockHitTestInput, StudioData, StudioDockPreviewPayload, StudioDockZone,
};
use serde::{Deserialize, Serialize};
use serde_json::Value as JsonValue;
use tauri::{
    Emitter, LogicalPosition, Manager, PhysicalPosition, WebviewUrl, WebviewWindowBuilder,
};
use tauri_runtime::ResizeDirection;

use crate::ipc::IpcResult;
use crate::{theme_background_color, AppState};

pub const PANEL_WINDOW_LABELS: [&str; 4] = ["studio", "journal", "assistant", "muse"];

pub fn is_panel_window_label(label: &str) -> bool {
    PANEL_WINDOW_LABELS.contains(&label)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PanelKind {
    Studio,
    Journal,
    Assistant,
    Muse,
}

impl PanelKind {
    pub fn parse(raw: &str) -> IpcResult<Self> {
        match raw {
            "studio" => Ok(Self::Studio),
            "journal" => Ok(Self::Journal),
            "assistant" => Ok(Self::Assistant),
            "muse" => Ok(Self::Muse),
            _ => Err(MewseError::internal_io(format!("未知面板标识：{raw}"))),
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Studio => "studio",
            Self::Journal => "journal",
            Self::Assistant => "assistant",
            Self::Muse => "muse",
        }
    }

    pub fn min_size(self) -> (f64, f64) {
        match self {
            Self::Studio => (540.0, 420.0),
            Self::Journal => (360.0, 420.0),
            Self::Assistant => (420.0, 420.0),
            Self::Muse => (340.0, 420.0),
        }
    }

    pub fn window_title(self, book_title: Option<&str>) -> String {
        match self {
            Self::Studio => match book_title {
                Some(t) if !t.trim().is_empty() => format!("设定 · {t}"),
                _ => "设定".to_string(),
            },
            Self::Journal => match book_title {
                Some(t) if !t.trim().is_empty() => format!("手账 · {t}"),
                _ => "手账".to_string(),
            },
            Self::Assistant => "锦囊".to_string(),
            Self::Muse => "问问缪斯".to_string(),
        }
    }
}

fn join_err(err: tauri::Error) -> MewseError {
    MewseError::internal_io(format!("后台任务执行失败：{err}"))
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelWindowContext {
    pub workspace_path: String,
    pub book_id: Option<String>,
    pub book_title: Option<String>,
    pub active_doc_id: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelWindowBootstrap {
    pub panel_id: String,
    pub context: Option<PanelWindowContext>,
    pub config: AppConfig,
    pub studio_data: Option<StudioData>,
    pub journal_data: Option<JournalData>,
    pub assistant_data: Option<AssistantData>,
    pub book_tree: Option<BookTree>,
    pub pending_navigate: Option<JsonValue>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PanelModeRequestedPayload {
    panel_id: String,
    mode: String,
    dock_side: Option<String>,
    collapse_sidebar: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct PanelWindowClosedPayload {
    panel_id: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelDockPreviewEvent {
    pub panel_id: String,
    pub zone: Option<StudioDockZone>,
    pub blocked: bool,
    pub reason: Option<String>,
    pub auto_collapse_sidebar: bool,
}

impl PanelDockPreviewEvent {
    fn from_payload(panel_id: &str, payload: &StudioDockPreviewPayload) -> Self {
        Self {
            panel_id: panel_id.to_string(),
            zone: payload.zone,
            blocked: payload.blocked,
            reason: payload.reason.clone(),
            auto_collapse_sidebar: payload.auto_collapse_sidebar,
        }
    }

    fn empty(panel_id: &str) -> Self {
        Self {
            panel_id: panel_id.to_string(),
            zone: None,
            blocked: false,
            reason: None,
            auto_collapse_sidebar: false,
        }
    }
}

/// 主窗口工作台 `<main>` 写作舞台逻辑边界（由前端 `ResizeObserver` 同步）。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelDockStage {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub sidebar_collapsed: bool,
}

/// 系统级独立悬浮窗跨窗拖拽会话状态。
#[derive(Debug, Clone)]
pub struct PanelDragSession {
    pub panel_id: String,
    pub origin_pos: (i32, i32),
    pub grab_ratio_x: f64,
    pub grab_offset_y_logical: f64,
    pub last_preview: StudioDockPreviewPayload,
}

/// 独立悬浮窗结束拖拽时的裁决结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PanelDragEndResult {
    pub action: String,
    pub mode: Option<String>,
    pub dock_side: Option<String>,
    pub collapse_sidebar: bool,
}

struct PanelRectPrefs {
    float_x: Option<i32>,
    float_y: Option<i32>,
    float_w: u32,
    float_h: u32,
    pinned: bool,
}

fn read_panel_rect_prefs(cfg: &AppConfig, kind: PanelKind) -> PanelRectPrefs {
    match kind {
        PanelKind::Studio => {
            let p = cfg.studio_prefs.clone().normalized();
            PanelRectPrefs {
                float_x: p.float_x,
                float_y: p.float_y,
                float_w: p.float_w,
                float_h: p.float_h,
                pinned: p.pinned,
            }
        }
        PanelKind::Journal => {
            let p = cfg.journal_prefs.clone().normalized();
            PanelRectPrefs {
                float_x: p.float_x,
                float_y: p.float_y,
                float_w: p.float_w,
                float_h: p.float_h,
                pinned: p.pinned,
            }
        }
        PanelKind::Assistant => {
            let p = cfg.assistant_prefs.clone().normalized();
            PanelRectPrefs {
                float_x: p.float_x,
                float_y: p.float_y,
                float_w: p.float_w,
                float_h: p.float_h,
                pinned: p.pinned,
            }
        }
        PanelKind::Muse => {
            let p = cfg.muse_prefs.clone().normalized();
            PanelRectPrefs {
                float_x: p.float_x,
                float_y: p.float_y,
                float_w: p.float_w,
                float_h: p.float_h,
                pinned: p.pinned,
            }
        }
    }
}

fn emit_panel_prefs_updated(app: &tauri::AppHandle, cfg: &AppConfig, kind: PanelKind) {
    match kind {
        PanelKind::Studio => {
            let _ = app.emit("studio:prefs-updated", &cfg.studio_prefs);
        }
        PanelKind::Journal => {
            let _ = app.emit("journal:prefs-updated", &cfg.journal_prefs);
        }
        PanelKind::Assistant => {
            let _ = app.emit("assistant:prefs-updated", &cfg.assistant_prefs);
        }
        PanelKind::Muse => {
            let _ = app.emit("muse:prefs-updated", &cfg.muse_prefs);
        }
    }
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

/// 仅将指定独立面板窗口的最新逻辑坐标与尺寸刷新到内存配置（适合高频 Move/Resize 事件）。
pub fn capture_panel_window_rect(app: &tauri::AppHandle, state: &AppState, label: &str) {
    let Ok(kind) = PanelKind::parse(label) else {
        return;
    };
    let Some(win) = app.get_webview_window(label) else {
        return;
    };
    if win.is_minimized().unwrap_or(false) || win.is_maximized().unwrap_or(false) {
        return;
    }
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
    if l_size.width < 280 || l_size.height < 240 {
        return;
    }
    let mut cfg = state.config();
    match kind {
        PanelKind::Studio => {
            let mut prefs = cfg.studio_prefs.clone();
            prefs.float_x = Some(l_pos.x);
            prefs.float_y = Some(l_pos.y);
            prefs.float_w = l_size.width;
            prefs.float_h = l_size.height;
            cfg.set_studio_prefs(prefs);
        }
        PanelKind::Journal => {
            let mut prefs = cfg.journal_prefs.clone();
            prefs.float_x = Some(l_pos.x);
            prefs.float_y = Some(l_pos.y);
            prefs.float_w = l_size.width;
            prefs.float_h = l_size.height;
            cfg.set_journal_prefs(prefs);
        }
        PanelKind::Assistant => {
            let mut prefs = cfg.assistant_prefs.clone();
            prefs.float_x = Some(l_pos.x);
            prefs.float_y = Some(l_pos.y);
            prefs.float_w = l_size.width;
            prefs.float_h = l_size.height;
            cfg.set_assistant_prefs(prefs);
        }
        PanelKind::Muse => {
            let mut prefs = cfg.muse_prefs.clone();
            prefs.float_x = Some(l_pos.x);
            prefs.float_y = Some(l_pos.y);
            prefs.float_w = l_size.width;
            prefs.float_h = l_size.height;
            cfg.set_muse_prefs(prefs);
        }
    }
    state.set_config(cfg);
}

/// 采集指定独立窗口最新坐标并原子落盘到 `app_config.json`。
pub fn persist_panel_window_rect(app: &tauri::AppHandle, state: &AppState, label: &str) {
    capture_panel_window_rect(app, state, label);
    let cfg = state.config();
    let _ = cfg.save(&state.config_path());
}

/// 强制直接关闭指定面板独立窗。
pub fn force_close_panel_window(app: &tauri::AppHandle, state: &AppState, label: &str) {
    if let Some(win) = app.get_webview_window(label) {
        persist_panel_window_rect(app, state, label);
        state.set_panel_close_allowed(label, true);
        let _ = win.close();
    }
}

/// 强制关闭全部打开着的面板独立窗（主窗口退出或切换书库时调用）。
pub fn force_close_all_panel_windows(app: &tauri::AppHandle, state: &AppState) {
    for label in PANEL_WINDOW_LABELS {
        force_close_panel_window(app, state, label);
    }
}

/// 查找当前全局指针所在显示器并计算使顶栏中点精准对齐指针的逻辑坐标（支持跨副屏钳位）。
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

/// 独立悬浮窗冷启动初始化：一次性获取上下文、配置、面板业务数据、目录树与待处理跳转。
#[tauri::command]
pub async fn get_panel_window_context_cmd(
    state: tauri::State<'_, AppState>,
    panel_id: String,
) -> IpcResult<PanelWindowBootstrap> {
    let kind = PanelKind::parse(&panel_id)?;
    let config = state.config();
    let context = state.panel_window_context(kind.label());
    let pending_navigate = state.take_pending_panel_nav(kind.label());

    let mut studio_data = None;
    let mut journal_data = None;
    let mut assistant_data = None;
    let mut book_tree = None;

    if let Some(ctx) = &context {
        let root = PathBuf::from(&ctx.workspace_path);
        match kind {
            PanelKind::Studio => {
                if let Some(bid) = ctx.book_id.clone() {
                    let coord = state.studio_coordinator();
                    studio_data =
                        tauri::async_runtime::spawn_blocking(move || coord.load(&root, &bid))
                            .await
                            .map_err(join_err)??
                            .into();
                }
            }
            PanelKind::Journal => {
                if let Some(bid) = ctx.book_id.clone() {
                    let coord = state.journal_coordinator();
                    let root_tree = root.clone();
                    let bid_tree = bid.clone();
                    let (j_data, tree) = tauri::async_runtime::spawn_blocking(move || {
                        let data = coord.load(&root, &bid)?;
                        let tree = BookTreeStore::open(&root_tree, &bid_tree)
                            .and_then(|mut store| store.load_tree(current_time_ms(), false))
                            .ok();
                        Ok::<_, MewseError>((data, tree))
                    })
                    .await
                    .map_err(join_err)??;
                    journal_data = Some(j_data);
                    book_tree = tree;
                }
            }
            PanelKind::Assistant => {
                let coord = state.assistant_coordinator();
                assistant_data = tauri::async_runtime::spawn_blocking(move || coord.load(&root))
                    .await
                    .map_err(join_err)??
                    .into();
            }
            PanelKind::Muse => {
                // 「问问缪斯」阶段一为纯内存会话，不加载书库/作品磁盘数据。
            }
        }
    }

    Ok(PanelWindowBootstrap {
        panel_id: kind.label().to_string(),
        context,
        config,
        studio_data,
        journal_data,
        assistant_data,
        book_tree,
        pending_navigate,
    })
}

/// 打开或激活系统级独立悬浮窗（设定台 / 手账 / 锦囊通用）。
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn open_panel_window_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    panel_id: String,
    workspace_path: String,
    book_id: Option<String>,
    book_title: Option<String>,
    active_doc_id: Option<String>,
    navigate: Option<JsonValue>,
    anchor_at_cursor: Option<bool>,
) -> IpcResult<()> {
    let kind = PanelKind::parse(&panel_id)?;
    let label = kind.label();
    let ctx = PanelWindowContext {
        workspace_path,
        book_id,
        book_title: book_title.clone(),
        active_doc_id,
    };
    let prev = state.panel_window_context(label);
    state.set_panel_window_context(label, Some(ctx.clone()));
    state.set_panel_close_allowed(label, false);

    let cfg = state.config();
    let rect = read_panel_rect_prefs(&cfg, kind);
    let anchor_cursor = anchor_at_cursor.unwrap_or(false);
    let title = kind.window_title(book_title.as_deref());

    if let Some(existing) = app.get_webview_window(label) {
        let _ = existing.set_title(&title);
        let _ = existing.unminimize();
        if anchor_cursor {
            if existing.is_maximized().unwrap_or(false) {
                let _ = existing.unmaximize();
            }
            if let Some((ax, ay)) =
                resolve_cursor_anchor_logical_pos(&app, rect.float_w, rect.float_h)
            {
                let _ = existing.set_position(LogicalPosition::new(ax, ay));
            }
        }
        let _ = existing.show();
        let _ = existing.set_focus();
        let changed = prev.as_ref().map(|p| {
            p.workspace_path != ctx.workspace_path
                || p.book_id != ctx.book_id
                || p.active_doc_id != ctx.active_doc_id
        }) != Some(false);
        if changed {
            let _ = existing.emit("panel:context-changed", &ctx);
        }
        if let Some(nav) = navigate {
            let _ = existing.emit("panel:navigate", &nav);
        }
        return Ok(());
    }

    if let Some(nav) = navigate {
        state.set_pending_panel_nav(label, Some(nav));
    }

    let (min_w, min_h) = kind.min_size();
    let mut builder = WebviewWindowBuilder::new(
        &app,
        label,
        WebviewUrl::App(format!("index.html?window={label}").into()),
    )
    .title(title)
    .inner_size(rect.float_w as f64, rect.float_h as f64)
    .min_inner_size(min_w, min_h)
    .resizable(true)
    .decorations(false)
    .shadow(true)
    .always_on_top(rect.pinned)
    .background_color(theme_background_color(&cfg.theme));

    if anchor_cursor {
        if let Some((ax, ay)) = resolve_cursor_anchor_logical_pos(&app, rect.float_w, rect.float_h)
        {
            builder = builder.position(ax, ay);
        } else {
            builder = builder.center();
        }
    } else if let (Some(x), Some(y)) = (rect.float_x, rect.float_y) {
        if is_rect_visible_on_any_monitor(&app, x, y, rect.float_w, rect.float_h) {
            builder = builder.position(x as f64, y as f64);
        } else {
            builder = builder.center();
        }
    } else {
        builder = builder.center();
    }

    let created = builder
        .build()
        .map_err(|e| MewseError::internal_io(format!("创建独立窗口（{label}）失败：{e}")))?;
    let _ = created.set_focus();
    Ok(())
}

/// 关闭指定独立悬浮窗（触发独立窗先刷盘再关闭）。
#[tauri::command]
pub async fn close_panel_window_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    panel_id: String,
) -> IpcResult<()> {
    let kind = PanelKind::parse(&panel_id)?;
    let label = kind.label();
    if let Some(win) = app.get_webview_window(label) {
        persist_panel_window_rect(&app, state.inner(), label);
        let _ = win.emit("panel:close-requested", ());
    }
    Ok(())
}

/// 独立窗前端刷盘完成后调用：持久化坐标、放行关闭并通知主窗口收起状态。
#[tauri::command]
pub async fn confirm_panel_close_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    panel_id: String,
) -> IpcResult<()> {
    let kind = PanelKind::parse(&panel_id)?;
    let label = kind.label();
    persist_panel_window_rect(&app, state.inner(), label);
    state.set_panel_close_allowed(label, true);
    let _ = app.emit_to(
        "main",
        "panel:window-closed",
        PanelWindowClosedPayload {
            panel_id: label.to_string(),
        },
    );
    window
        .close()
        .map_err(|e| MewseError::internal_io(format!("关闭独立窗口（{label}）失败：{e}")))
}

/// 切换指定独立悬浮窗的「窗口置顶」并持久化偏好。
#[tauri::command]
pub async fn set_panel_window_pinned_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    panel_id: String,
    pinned: bool,
) -> IpcResult<AppConfig> {
    let kind = PanelKind::parse(&panel_id)?;
    let label = kind.label();
    if let Some(win) = app.get_webview_window(label) {
        win.set_always_on_top(pinned)
            .map_err(|e| MewseError::internal_io(format!("设置窗口置顶失败：{e}")))?;
    }
    let mut cfg = state.config();
    match kind {
        PanelKind::Studio => {
            let mut prefs = cfg.studio_prefs.clone();
            prefs.pinned = pinned;
            cfg.set_studio_prefs(prefs);
        }
        PanelKind::Journal => {
            let mut prefs = cfg.journal_prefs.clone();
            prefs.pinned = pinned;
            cfg.set_journal_prefs(prefs);
        }
        PanelKind::Assistant => {
            let mut prefs = cfg.assistant_prefs.clone();
            prefs.pinned = pinned;
            cfg.set_assistant_prefs(prefs);
        }
        PanelKind::Muse => {
            let mut prefs = cfg.muse_prefs.clone();
            prefs.pinned = pinned;
            cfg.set_muse_prefs(prefs);
        }
    }
    cfg.save(&state.config_path())?;
    state.set_config(cfg.clone());
    emit_panel_prefs_updated(&app, &cfg, kind);
    Ok(cfg)
}

/// 从独立窗切换至主窗口内嵌形态（停靠分屏或独占主画布）：落盘新模式、关闭独立窗并聚焦主窗口。
#[tauri::command]
pub async fn request_panel_mode_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    panel_id: String,
    mode: String,
    dock_side: Option<String>,
    collapse_sidebar: Option<bool>,
    skip_rect_persist: Option<bool>,
) -> IpcResult<()> {
    let kind = PanelKind::parse(&panel_id)?;
    let label = kind.label();
    if !skip_rect_persist.unwrap_or(false) {
        persist_panel_window_rect(&app, state.inner(), label);
    }
    let mut cfg = state.config();
    match kind {
        PanelKind::Studio => {
            let mut prefs = cfg.studio_prefs.clone();
            prefs.mode = mode.clone();
            if let Some(side) = &dock_side {
                prefs.dock_side = side.clone();
            }
            if mode != "fullscreen" {
                prefs.last_non_full_mode = mode.clone();
            }
            cfg.set_studio_prefs(prefs);
        }
        PanelKind::Journal => {
            let mut prefs = cfg.journal_prefs.clone();
            prefs.open = true;
            prefs.mode = mode.clone();
            if let Some(side) = &dock_side {
                prefs.dock_side = side.clone();
            }
            if mode != "fullscreen" {
                prefs.last_non_full_mode = mode.clone();
            }
            cfg.set_journal_prefs(prefs);
        }
        PanelKind::Assistant => {
            let mut prefs = cfg.assistant_prefs.clone();
            prefs.open = true;
            prefs.mode = mode.clone();
            if let Some(side) = &dock_side {
                prefs.dock_side = side.clone();
            }
            if mode != "fullscreen" {
                prefs.last_non_full_mode = mode.clone();
            }
            cfg.set_assistant_prefs(prefs);
        }
        PanelKind::Muse => {
            let mut prefs = cfg.muse_prefs.clone();
            prefs.open = true;
            prefs.mode = mode.clone();
            if let Some(side) = &dock_side {
                prefs.dock_side = side.clone();
            }
            if mode != "fullscreen" {
                prefs.last_non_full_mode = mode.clone();
            }
            cfg.set_muse_prefs(prefs);
        }
    }
    let _ = cfg.save(&state.config_path());
    state.set_config(cfg.clone());
    emit_panel_prefs_updated(&app, &cfg, kind);

    if let Some(win) = app.get_webview_window(label) {
        state.set_panel_close_allowed(label, true);
        let _ = win.close();
    }
    if let Some(main_win) = app.get_webview_window("main") {
        let _ = main_win.unminimize();
        let _ = main_win.show();
        let _ = main_win.set_focus();
        let _ = main_win.emit(
            "panel:mode-requested",
            PanelModeRequestedPayload {
                panel_id: label.to_string(),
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
pub async fn report_panel_dock_stage_cmd(
    state: tauri::State<'_, AppState>,
    stage: Option<PanelDockStage>,
) -> IpcResult<()> {
    state.set_panel_dock_stage(stage);
    Ok(())
}

fn emit_dock_preview(app: &tauri::AppHandle, panel_id: &str, preview: &StudioDockPreviewPayload) {
    let _ = app.emit_to(
        "main",
        "panel:dock-preview",
        PanelDockPreviewEvent::from_payload(panel_id, preview),
    );
}

fn eval_main_dock_preview(app: &tauri::AppHandle, state: &AppState) -> StudioDockPreviewPayload {
    let Some(stage) = state.panel_dock_stage() else {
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
pub async fn begin_panel_window_drag_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    panel_id: String,
) -> IpcResult<()> {
    let kind = PanelKind::parse(&panel_id)?;
    let label = kind.label();
    let Some(win) = app.get_webview_window(label) else {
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
    emit_dock_preview(&app, label, &preview);

    let session = PanelDragSession {
        panel_id: label.to_string(),
        origin_pos: (orig_pos.x, orig_pos.y),
        grab_ratio_x,
        grab_offset_y_logical,
        last_preview: preview,
    };
    state.with_panel_drag_session(|slot| {
        *slot = Some(session);
    });
    Ok(())
}

/// 拖拽帧更新：按全局物理光标移动独立窗、向主窗口增量同步热区预览，并返回最新预览给独立窗自身展示反馈。
#[tauri::command]
pub async fn update_panel_window_drag_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    panel_id: String,
) -> IpcResult<StudioDockPreviewPayload> {
    let kind = PanelKind::parse(&panel_id)?;
    let label = kind.label();
    let Some(win) = app.get_webview_window(label) else {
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

    let snapshot = state.with_panel_drag_session(|slot| slot.clone()).flatten();
    let Some(session) = snapshot else {
        return Ok(StudioDockPreviewPayload::empty());
    };
    if session.panel_id != label {
        return Ok(StudioDockPreviewPayload::empty());
    }

    let next_x = (cursor.x - outer_size.width as f64 * session.grab_ratio_x).round() as i32;
    let next_y = (cursor.y - session.grab_offset_y_logical * scale).round() as i32;
    let _ = win.set_position(PhysicalPosition::new(next_x, next_y));

    let preview = eval_main_dock_preview(&app, state.inner());
    let changed = state
        .with_panel_drag_session(|slot| {
            if let Some(s) = slot.as_mut() {
                if s.panel_id == label && s.last_preview != preview {
                    s.last_preview = preview.clone();
                    return true;
                }
            }
            false
        })
        .unwrap_or(false);

    if changed {
        emit_dock_preview(&app, label, &preview);
    }
    Ok(preview)
}

/// 结束独立悬浮窗拖拽：清空主窗预览并裁决取消复位、吸附停靠或保留悬浮。
#[tauri::command]
pub async fn end_panel_window_drag_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    panel_id: String,
    cancelled: bool,
) -> IpcResult<PanelDragEndResult> {
    let kind = PanelKind::parse(&panel_id)?;
    let label = kind.label();
    let session = state.take_panel_drag_session();
    let _ = app.emit_to(
        "main",
        "panel:dock-preview",
        PanelDockPreviewEvent::empty(label),
    );

    if cancelled {
        if let (Some(s), Some(win)) = (session, app.get_webview_window(label)) {
            if s.panel_id == label {
                let _ = win.set_position(PhysicalPosition::new(s.origin_pos.0, s.origin_pos.1));
            }
        }
        return Ok(PanelDragEndResult {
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
            return Ok(PanelDragEndResult {
                action: "dock".to_string(),
                mode: Some(mode),
                dock_side,
                collapse_sidebar: preview.auto_collapse_sidebar,
            });
        }
    }

    persist_panel_window_rect(&app, state.inner(), label);
    Ok(PanelDragEndResult {
        action: "floating".to_string(),
        mode: None,
        dock_side: None,
        collapse_sidebar: false,
    })
}

/// 触发系统级八方向边缘拖拽缩放（用于任一无边框独立悬浮窗）。
#[tauri::command]
pub async fn start_panel_resize_cmd(window: tauri::Window, direction: String) -> IpcResult<()> {
    if !is_panel_window_label(window.label()) {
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

/// 切换当前独立悬浮窗在所在显示器的最大化 / 还原状态。
#[tauri::command]
pub async fn toggle_panel_maximize_cmd(window: tauri::Window) -> IpcResult<bool> {
    if !is_panel_window_label(window.label()) {
        return Ok(false);
    }
    let currently_max = window.is_maximized().unwrap_or(false);
    if currently_max {
        window
            .unmaximize()
            .map_err(|e| MewseError::internal_io(format!("还原独立窗口失败：{e}")))?;
        Ok(false)
    } else {
        window
            .maximize()
            .map_err(|e| MewseError::internal_io(format!("最大化独立窗口失败：{e}")))?;
        Ok(true)
    }
}

/// 主窗口同步当前工作台上下文（书库、作品、当前章）到全部已打开的独立悬浮窗。
#[tauri::command]
pub async fn sync_panel_workbench_context_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: Option<String>,
    book_title: Option<String>,
    active_doc_id: Option<String>,
) -> IpcResult<()> {
    let ctx = PanelWindowContext {
        workspace_path,
        book_id,
        book_title,
        active_doc_id,
    };
    for label in PANEL_WINDOW_LABELS {
        state.set_panel_window_context(label, Some(ctx.clone()));
        if let Some(win) = app.get_webview_window(label) {
            if let Ok(kind) = PanelKind::parse(label) {
                let _ = win.set_title(&kind.window_title(ctx.book_title.as_deref()));
            }
            let _ = win.emit("panel:context-changed", &ctx);
        }
    }
    Ok(())
}

/// 主窗口目录树变动时同步给独立悬浮窗（主要用于手账批注章节名与伏笔足迹链实时排序）。
#[tauri::command]
pub async fn broadcast_panel_book_tree_cmd(
    app: tauri::AppHandle,
    tree: Option<JsonValue>,
) -> IpcResult<()> {
    for label in ["journal", "studio"] {
        if let Some(win) = app.get_webview_window(label) {
            let _ = win.emit("panel:tree-updated", &tree);
        }
    }
    Ok(())
}

/// 独立悬浮窗向主窗口派发工作台联动动作（跳章定位、体检高亮、游离重锚定、改名热刷新等）。
#[tauri::command]
pub async fn dispatch_panel_action_cmd(
    app: tauri::AppHandle,
    action: JsonValue,
    focus_main: Option<bool>,
) -> IpcResult<()> {
    if let Some(main_win) = app.get_webview_window("main") {
        if focus_main.unwrap_or(false) {
            let _ = main_win.unminimize();
            let _ = main_win.show();
            let _ = main_win.set_focus();
        }
        let _ = main_win.emit("panel:workbench-action", action);
    }
    Ok(())
}

/// 查询指定面板独立窗当前是否正在打开（供书架 ↔ 工作台无缝衔接锦囊独立窗）。
#[tauri::command]
pub async fn is_panel_window_open_cmd(app: tauri::AppHandle, panel_id: String) -> IpcResult<bool> {
    let kind = PanelKind::parse(&panel_id)?;
    Ok(app.get_webview_window(kind.label()).is_some())
}
