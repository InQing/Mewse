//! 写作编辑器与单章交付 IPC 层（M3）：
//! - 按 `docId` 串行原子保存与窗口关闭强刷盘；
//! - 字数明细统计、排版/发布预设持久化、系统字体枚举；
//! - 全书检索与纯净/发布双模式单章副本导出。

use std::path::PathBuf;

use mewse_core::book::library::current_time_ms;
use mewse_core::config::app::{AppConfig, PublishPreset, Typography};
use mewse_core::config::workspace::DocCursor;
use mewse_core::doc::{FlushResult, SaveDocumentInput, SaveDocumentResult, WordStatsSummary};
use mewse_core::error::MewseError;
use mewse_core::export::{export_chapter_to_file, ExportChapterInput, ExportChapterResult};
use mewse_core::fonts::{list_system_fonts, FontInfo};
use mewse_core::search::{search_book, SearchDirtyOverride, SearchMatch};

use crate::ipc::IpcResult;
use crate::{schedule_slow_sync, AppState};

fn join_err(err: tauri::Error) -> MewseError {
    MewseError::internal_io(format!("后台任务执行失败：{err}"))
}

/// 原子保存单篇文档正文（后端通过 `SaveCoordinator` 按 `docId` 串行写盘）。
#[tauri::command]
pub async fn save_document_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    input: SaveDocumentInput,
) -> IpcResult<SaveDocumentResult> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let book_id = input.book_id.clone();
    let doc_id = input.doc_id.clone();
    let device_id = state.config().device_id;
    let coordinator = state.save_coordinator();
    let sync_coord = state.sync_coordinator();
    let result = tauri::async_runtime::spawn_blocking(move || {
        coordinator.save_document(&root, &device_id, &input, current_time_ms())
    })
    .await
    .map_err(join_err)??;
    state.update_watcher_known_hash(&doc_id, &result.saved_hash);
    sync_coord.record_doc_saved(&root_sync, &book_id, &doc_id);
    schedule_slow_sync(&app, state.inner(), root_sync);
    Ok(result)
}

/// 窗口关闭拦截期间的强刷盘批处理命令。
#[tauri::command]
pub async fn flush_all_dirty_documents(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    items: Vec<SaveDocumentInput>,
) -> IpcResult<FlushResult> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let book_ids: Vec<(String, String)> = items
        .iter()
        .map(|i| (i.book_id.clone(), i.doc_id.clone()))
        .collect();
    let device_id = state.config().device_id;
    let coordinator = state.save_coordinator();
    let sync_coord = state.sync_coordinator();
    let result = tauri::async_runtime::spawn_blocking(move || {
        coordinator.flush_all_dirty_documents(&root, &device_id, &items, current_time_ms())
    })
    .await
    .map_err(join_err)?;
    for ok in &result.succeeded {
        state.update_watcher_known_hash(&ok.doc_id, &ok.saved_hash);
        if let Some((bid, did)) = book_ids.iter().find(|(_, did)| did == &ok.doc_id) {
            sync_coord.record_doc_saved(&root_sync, bid, did);
        }
    }
    Ok(result)
}

/// 确认前端已完成全部未保存文档刷盘（或用户显式确认放弃），在 1500ms 超时窗口内尝试快速备份推送后放行退出。
#[tauri::command]
pub async fn confirm_app_close(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
) -> IpcResult<()> {
    state.llm_coordinator().cancel_all();
    crate::panel_window_ipc::force_close_all_panel_windows(&app, state.inner());
    state.stop_watcher();
    state.allow_window_close();

    if let Some(ws_root) = state.active_workspace() {
        let save_coord = state.save_coordinator();
        let sync_coord = state.sync_coordinator();
        let device_id = state.config().device_id;
        let (tx, rx) = std::sync::mpsc::channel();
        std::thread::spawn(move || {
            let _ = sync_coord.push_pending(&save_coord, &ws_root, &device_id, current_time_ms());
            let _ = tx.send(());
        });
        // 架构 §5.4：云同步超时阈值设为 1500ms，超时保留队列绝不卡死软件退出。
        let _ = rx.recv_timeout(std::time::Duration::from_millis(1500));
    }

    window
        .close()
        .map_err(|e| MewseError::internal_io(format!("关闭主窗口失败：{e}")))
}

/// 记忆当前文档的滚动条与光标位置。
#[tauri::command]
pub async fn save_doc_cursor_cmd(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    doc_id: String,
    cursor: DocCursor,
) -> IpcResult<()> {
    let root = PathBuf::from(workspace_path);
    let coordinator = state.save_coordinator();
    tauri::async_runtime::spawn_blocking(move || {
        coordinator.save_doc_cursor(&root, &book_id, &doc_id, cursor)
    })
    .await
    .map_err(join_err)?
}

/// 获取指定文档及全书字数明细（可传入前端实时正文覆盖）。
#[tauri::command]
pub async fn get_word_stats_summary_cmd(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    doc_id: String,
    live_content: Option<String>,
) -> IpcResult<WordStatsSummary> {
    let root = PathBuf::from(workspace_path);
    let coordinator = state.save_coordinator();
    tauri::async_runtime::spawn_blocking(move || {
        coordinator.word_stats_summary(&root, &book_id, &doc_id, live_content.as_deref())
    })
    .await
    .map_err(join_err)?
}

/// 更新并持久化全局正文排版设置。
#[tauri::command]
pub async fn update_typography_cmd(
    state: tauri::State<'_, AppState>,
    typography: Typography,
) -> IpcResult<AppConfig> {
    let mut config = state.config();
    config.set_typography(typography);
    config.save(&state.config_path())?;
    state.set_config(config.clone());
    Ok(config)
}

/// 更新并持久化全局发布格式预设。
#[tauri::command]
pub async fn update_publish_preset_cmd(
    state: tauri::State<'_, AppState>,
    preset: PublishPreset,
) -> IpcResult<AppConfig> {
    let mut config = state.config();
    config.set_publish_preset(preset);
    config.save(&state.config_path())?;
    state.set_config(config.clone());
    Ok(config)
}

/// 全书关键词检索（合并内存未落盘正文并剔除回收站）。
#[tauri::command]
pub async fn search_book_cmd(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    query: String,
    dirty_overrides: Vec<SearchDirtyOverride>,
) -> IpcResult<Vec<SearchMatch>> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || {
        search_book(&root, &book_id, &query, &dirty_overrides)
    })
    .await
    .map_err(join_err)?
}

/// 导出单章至用户指定路径（纯净 / 发布双模式独立 `.txt` 副本）。
#[tauri::command]
pub async fn export_chapter_to_file_cmd(
    _state: tauri::State<'_, AppState>,
    input: ExportChapterInput,
) -> IpcResult<ExportChapterResult> {
    tauri::async_runtime::spawn_blocking(move || export_chapter_to_file(&input))
        .await
        .map_err(join_err)?
}

/// 枚举内置预设与系统已安装中英文字体。
#[tauri::command]
pub async fn list_system_fonts_cmd(_state: tauri::State<'_, AppState>) -> IpcResult<Vec<FontInfo>> {
    tauri::async_runtime::spawn_blocking(list_system_fonts)
        .await
        .map_err(join_err)
}
