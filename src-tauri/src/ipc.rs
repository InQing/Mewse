//! IPC 命令层：薄封装，全部业务逻辑下沉到 `mewse-core`。
//!
//! 入参一律 `camelCase` JSON；错误统一由 [`mewse_core::MewseError`] 序列化为
//! `{ code: "SCREAMING_SNAKE_CASE", detail: {...} }`，与前端 `MewseErrorPayload` 1:1 对应。

use std::path::PathBuf;

use mewse_core::app::{
    bootstrap, load_workspace_state, mount_and_remember, read_book_meta, remember_opened_book,
    BootstrapResult, WorkspaceSnapshot,
};
use mewse_core::book::library::{
    create_book, current_time_ms, list_books, remove_book, update_book, BookSummary, BookUpdate,
    CreateBookInput, RemoveBookResult,
};
use mewse_core::book::meta::BookMeta;
use mewse_core::config::app::AppConfig;
use mewse_core::config::workspace::WorkspaceState;
use mewse_core::error::MewseError;
use serde::Serialize;
use tauri::Emitter;

use crate::{schedule_slow_sync, AppState};

pub type IpcResult<T> = Result<T, MewseError>;

/// 路径探测结果（不创建任何文件）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PathProbeResult {
    pub exists: bool,
    pub is_dir: bool,
    pub writable: bool,
}

fn join_err(err: tauri::Error) -> MewseError {
    MewseError::internal_io(format!("后台任务执行失败：{err}"))
}

/// 应用与书库引导：读取 Level 1 配置并自动恢复上次书库。
#[tauri::command]
pub async fn bootstrap_app(state: tauri::State<'_, AppState>) -> IpcResult<BootstrapResult> {
    let app_data = state.app_data_dir();
    let result = tauri::async_runtime::spawn_blocking(move || bootstrap(&app_data))
        .await
        .map_err(join_err)??;
    state.set_config(result.config.clone());
    if let Some(ws) = &result.workspace {
        state.set_active_workspace(Some(PathBuf::from(&ws.workspace_path)));
    } else {
        state.set_active_workspace(None);
    }
    Ok(result)
}

/// 选择或创建书库：校验可读写、初始化 `.mewse/` 并挂载。
#[tauri::command]
pub async fn select_or_create_workspace(
    state: tauri::State<'_, AppState>,
    path: String,
) -> IpcResult<WorkspaceSnapshot> {
    state.stop_watcher();
    let app_data = state.app_data_dir();
    let root = PathBuf::from(path);
    let (config, snapshot, _ws) =
        tauri::async_runtime::spawn_blocking(move || mount_and_remember(&app_data, &root))
            .await
            .map_err(join_err)??;
    state.set_config(config);
    state.set_active_workspace(Some(PathBuf::from(&snapshot.workspace_path)));
    Ok(snapshot)
}

/// 切换书库：切换前尝试在 1500ms 窗口内快速推送当前书库待备份队列（不阻塞切换）。
#[tauri::command]
pub async fn switch_workspace(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    path: String,
) -> IpcResult<WorkspaceSnapshot> {
    crate::panel_window_ipc::force_close_all_panel_windows(&app, state.inner());
    state.stop_watcher();
    if let Some(prev_ws) = state.active_workspace() {
        if prev_ws.as_path() != std::path::Path::new(&path) {
            let save_coord = state.save_coordinator();
            let sync_coord = state.sync_coordinator();
            let device_id = state.config().device_id;
            let (tx, rx) = std::sync::mpsc::channel();
            std::thread::spawn(move || {
                let _ =
                    sync_coord.push_pending(&save_coord, &prev_ws, &device_id, current_time_ms());
                let _ = tx.send(());
            });
            let _ = rx.recv_timeout(std::time::Duration::from_millis(1500));
        }
    }
    select_or_create_workspace(state, path).await
}

/// 刷新书架：只读各作品 `_meta/book.json` 汇总，不遍历章节正文。
#[tauri::command]
pub async fn list_books_cmd(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
) -> IpcResult<Vec<BookSummary>> {
    let _ = &state;
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || list_books(&root))
        .await
        .map_err(join_err)?
}

/// 新建作品：重名拦截、标准目录初始化、默认第一卷与首章骨架。
#[tauri::command]
pub async fn create_book_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    input: CreateBookInput,
) -> IpcResult<BookSummary> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let sync_coord = state.sync_coordinator();
    let summary =
        tauri::async_runtime::spawn_blocking(move || create_book(&root, input, current_time_ms()))
            .await
            .map_err(join_err)??;
    sync_coord.record_book_activity(&root_sync, &summary.book_id);
    schedule_slow_sync(&app, state.inner(), root_sync);
    Ok(summary)
}

/// 编辑作品信息：标题变更联动作品文件夹重命名，失败自动回滚。
#[tauri::command]
pub async fn update_book_meta(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    patch: BookUpdate,
) -> IpcResult<BookSummary> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let sync_coord = state.sync_coordinator();
    let summary = tauri::async_runtime::spawn_blocking(move || {
        update_book(&root, &book_id, patch, current_time_ms())
    })
    .await
    .map_err(join_err)??;
    sync_coord.record_book_activity(&root_sync, &summary.book_id);
    schedule_slow_sync(&app, state.inner(), root_sync);
    Ok(summary)
}

/// 从书架移除或物理删除作品。
///
/// `delete_local_files = false`：仅移除跟踪，作品目录归档到 `.mewse/removed/`；
/// `true`：物理删除整个作品目录（不可恢复，前端必须二次确认）。
#[tauri::command]
pub async fn delete_or_remove_book(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    delete_local_files: bool,
) -> IpcResult<RemoveBookResult> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let sync_coord = state.sync_coordinator();
    let book_folder = mewse_core::book::find_book(&root, &book_id)
        .ok()
        .and_then(|(p, _)| p.file_name().map(|n| n.to_string_lossy().to_string()));
    let bid = book_id.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        remove_book(&root, &book_id, delete_local_files)
    })
    .await
    .map_err(join_err)??;
    if let Some(folder) = book_folder {
        sync_coord.record_intentional_book_delete(&root_sync, &bid, &folder);
        schedule_slow_sync(&app, state.inner(), root_sync);
    }
    Ok(result)
}

/// 读取当前应用配置（主题、排版、最近书库）。
#[tauri::command]
pub async fn get_app_config(state: tauri::State<'_, AppState>) -> IpcResult<AppConfig> {
    Ok(state.config())
}

/// 切换护眼主题并立即持久化到 `app_config.json`。
#[tauri::command]
pub async fn update_theme(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    theme: String,
) -> IpcResult<AppConfig> {
    let mut config = state.config();
    config.set_theme(&theme)?;
    config.save(&state.config_path())?;
    state.set_config(config.clone());
    let _ = app.emit("app:theme-changed", &config.theme);
    Ok(config)
}

/// 记录当前打开的作品，供下次冷启动恢复。
#[tauri::command]
pub async fn remember_opened_book_cmd(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: Option<String>,
) -> IpcResult<WorkspaceState> {
    let _ = &state;
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || remember_opened_book(&root, book_id.as_deref()))
        .await
        .map_err(join_err)?
}

/// 读取书库状态（`workspace_state.json`）。
#[tauri::command]
pub async fn get_workspace_state(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
) -> IpcResult<WorkspaceState> {
    let _ = &state;
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || load_workspace_state(&root))
        .await
        .map_err(join_err)?
}

/// 读取单部作品完整元数据。
#[tauri::command]
pub async fn get_book_detail(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
) -> IpcResult<BookMeta> {
    let _ = &state;
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || read_book_meta(&root, &book_id))
        .await
        .map_err(join_err)?
}

/// 探测路径存在性与可写性（不创建任何文件）。
#[tauri::command]
pub async fn probe_workspace_path(path: String) -> IpcResult<PathProbeResult> {
    let target = PathBuf::from(&path);
    let exists = target.exists();
    let is_dir = target.is_dir();
    let writable = if is_dir {
        let probe = target.join(format!(".mewse-probe-{}", short_token()));
        match std::fs::write(&probe, b"p") {
            Ok(()) => {
                let _ = std::fs::remove_file(&probe);
                true
            }
            Err(_) => false,
        }
    } else {
        false
    };
    Ok(PathProbeResult {
        exists,
        is_dir,
        writable,
    })
}

/// 切换主窗口的原生标题栏（专注模式隐藏 / 退出恢复）。
///
/// 专注模式要求界面只保留正文画布，因此隐藏 Windows 原生标题栏（含最小化、
/// 最大化、关闭三键）。隐藏期间窗口的拖动与关闭由前端悬浮胶囊与 `Esc` 承担，
/// 退出专注模式时必须以 `decorated = true` 调用本命令恢复，否则窗口将失去
/// 系统级关闭入口。本身不写盘，失败仅返回错误而不改变界面状态。
#[tauri::command]
pub async fn set_main_window_decorations(
    window: tauri::WebviewWindow,
    decorated: bool,
) -> IpcResult<bool> {
    if window.label() != "main" {
        return Ok(false);
    }
    window
        .set_decorations(decorated)
        .map_err(|err| MewseError::internal_io(format!("切换窗口标题栏失败：{err}")))?;
    Ok(true)
}

/// 最小化主窗口（专注模式隐藏原生标题栏后的补偿入口）。
#[tauri::command]
pub async fn minimize_main_window(window: tauri::WebviewWindow) -> IpcResult<bool> {
    if window.label() != "main" {
        return Ok(false);
    }
    window
        .minimize()
        .map_err(|err| MewseError::internal_io(format!("最小化窗口失败：{err}")))?;
    Ok(true)
}

/// 请求关闭主窗口。
///
/// 这里只触发 `close`，真正的关闭仍由 `on_window_event` 中的 `CloseRequested`
/// 守卫拦截并转发前端强刷盘，与点击原生 `×` 完全同一条路径。
#[tauri::command]
pub async fn close_main_window(window: tauri::WebviewWindow) -> IpcResult<bool> {
    if window.label() != "main" {
        return Ok(false);
    }
    window
        .close()
        .map_err(|err| MewseError::internal_io(format!("关闭窗口失败：{err}")))?;
    Ok(true)
}

fn short_token() -> String {
    use std::time::{SystemTime, UNIX_EPOCH};
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    format!("{nanos:x}")
}
