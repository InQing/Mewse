//! 「织意寻词」桌面端 IPC 命令层。
//!
//! 职责边界：
//! - 所有本地资源包探测、远端受控下载、校验导入与语义推理全部经 [`SemanticCoordinator`] 下沉至 `mewse-core`；
//! - 下载、解压、推理与文件复制全部放在 `spawn_blocking` 中执行，绝不阻塞主窗口事件循环；
//! - 资产存放于 Level 1 应用数据目录，绝不触碰书库或作品同步范围；前端保持零网络权限。

use std::path::PathBuf;

use mewse_core::error::MewseError;
use mewse_core::semantic::{SemanticImportResult, SemanticPackStatus, SemanticSearchResult};
use tauri::Emitter;

use crate::ipc::IpcResult;
use crate::AppState;

fn join_err(err: tauri::Error) -> MewseError {
    MewseError::internal_io(format!("后台任务执行失败：{err}"))
}

/// 探测「织意寻词」本地离线资源包是否已就绪（零模型加载）。
#[tauri::command]
pub async fn get_semantic_pack_status_cmd(
    state: tauri::State<'_, AppState>,
) -> IpcResult<SemanticPackStatus> {
    let coord = state.semantic_coordinator();
    tauri::async_runtime::spawn_blocking(move || Ok(coord.status()))
        .await
        .map_err(join_err)?
}

/// 从用户选择的本地文件夹校验并导入「织意寻词」离线资源包。
#[tauri::command]
pub async fn import_semantic_pack_cmd(
    state: tauri::State<'_, AppState>,
    source_dir: String,
) -> IpcResult<SemanticImportResult> {
    let coord = state.semantic_coordinator();
    let dir = PathBuf::from(source_dir);
    tauri::async_runtime::spawn_blocking(move || coord.import_pack(&dir))
        .await
        .map_err(join_err)?
}

/// 从内置有序远端源流式下载、校验 SHA-256 并自动解压安装「织意寻词」离线资源包。
#[tauri::command]
pub async fn download_semantic_pack_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
) -> IpcResult<SemanticImportResult> {
    let coord = state.semantic_coordinator();
    tauri::async_runtime::spawn_blocking(move || {
        coord.download_pack(|progress| {
            let _ = app.emit("semantic:download-progress", &progress);
        })
    })
    .await
    .map_err(join_err)?
}

/// 取消当前正在进行的远端离线资源包下载。
#[tauri::command]
pub async fn cancel_semantic_pack_download_cmd(state: tauri::State<'_, AppState>) -> IpcResult<()> {
    state.semantic_coordinator().cancel_download();
    Ok(())
}

/// 执行「织意寻词」本地检索（精确命中顺便释义 + 语义分组联想；首次检索按需懒加载模型）。
#[tauri::command]
pub async fn search_semantic_words_cmd(
    state: tauri::State<'_, AppState>,
    query: String,
    per_group: Option<usize>,
) -> IpcResult<SemanticSearchResult> {
    let coord = state.semantic_coordinator();
    let limit = per_group.unwrap_or(10);
    tauri::async_runtime::spawn_blocking(move || coord.search(&query, limit))
        .await
        .map_err(join_err)?
}
