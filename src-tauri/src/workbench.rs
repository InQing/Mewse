//! 工作台 IPC 层（M2）：三段式目录树、卷章草稿增删改移动、导入与回收站。
//!
//! 与 `ipc.rs` 保持同一约定：入参 `camelCase`、错误直出 [`MewseError`]、
//! 所有磁盘 I/O 在 `spawn_blocking` 中执行，避免阻塞 UI 线程。

use std::path::PathBuf;

use mewse_core::book::import::{
    execute_import, preview_import, ExecuteImportInput, ImportPreview, ImportPreviewInput,
    ImportReport,
};
use mewse_core::book::library::current_time_ms;
use mewse_core::book::meta::BookMeta;
use mewse_core::book::trash::{
    empty_trash, list_trash, open_book_tree, preview_trash_item, purge_trash_items,
    restore_guidance, restore_trash_item, soft_delete_doc, soft_delete_volume, PurgeResult,
    RestoreGuidance, RestoreResult, RestoreTarget, TrashItem, TrashListing,
};
use mewse_core::book::tree::{BookTree, BookTreeStore, NodeParent};
use mewse_core::doc::DocumentReadPayload;
use mewse_core::error::MewseError;

use crate::ipc::IpcResult;
use crate::AppState;

fn join_err(err: tauri::Error) -> MewseError {
    MewseError::internal_io(format!("后台任务执行失败：{err}"))
}

/// 打开作品工作台：加载三段式目录树并顺带执行 180 天回收站巡检。
#[tauri::command]
pub async fn get_book_tree(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
) -> IpcResult<BookTree> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || {
        let (tree, purged) = open_book_tree(&root, &book_id, current_time_ms())?;
        // 过期清理属于后台静默行为，只写日志不打断用户。
        if purged > 0 {
            println!("[mewse] 已自动清理 {purged} 条超期回收站条目");
        }
        Ok(tree)
    })
    .await
    .map_err(join_err)?
}

/// 新建卷。
#[tauri::command]
pub async fn create_volume_cmd(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    title: String,
) -> IpcResult<BookTree> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = BookTreeStore::open(&root, &book_id)?;
        store.create_volume(&title, current_time_ms())?;
        store.load_tree(current_time_ms(), false)
    })
    .await
    .map_err(join_err)?
}

/// 新建文档：`parentType` 为 `drafts` 或 `volume`（此时必须给出 `volumeId`）。
#[tauri::command]
pub async fn create_doc_node(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    parent_type: String,
    volume_id: Option<String>,
    title: String,
) -> IpcResult<BookTree> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || {
        let parent = NodeParent::parse_lossy(&parent_type)?;
        let mut store = BookTreeStore::open(&root, &book_id)?;
        store.create_doc(parent, volume_id.as_deref(), &title, current_time_ms())?;
        store.load_tree(current_time_ms(), false)
    })
    .await
    .map_err(join_err)?
}

/// 节点类型：卷或文档。
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameInput {
    pub node_type: String,
    pub node_id: String,
    pub title: String,
}

/// 重命名卷或文档（物理目录/文件与 `book.json` 同步联动）。
#[tauri::command]
pub async fn rename_node(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    input: RenameInput,
) -> IpcResult<BookTree> {
    let root = PathBuf::from(workspace_path);
    let coordinator = state.save_coordinator();
    tauri::async_runtime::spawn_blocking(move || {
        let doc_lock_id = if input.node_type == "volume" {
            None
        } else {
            Some(input.node_id.as_str())
        };
        coordinator.with_doc_and_book_lock(&book_id, doc_lock_id, || {
            let mut store = BookTreeStore::open(&root, &book_id)?;
            match input.node_type.as_str() {
                "volume" => {
                    store.rename_volume(&input.node_id, &input.title, current_time_ms())?;
                }
                "doc" | "document" => {
                    store.rename_doc(&input.node_id, &input.title, current_time_ms())?;
                }
                other => {
                    return Err(MewseError::invalid_file_name(format!(
                        "未知的节点类型：{other}"
                    )))
                }
            }
            store.load_tree(current_time_ms(), false)
        })
    })
    .await
    .map_err(join_err)?
}

/// 移动入参：文档拖拽（跨卷/跨区）与卷排序共用。
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveInput {
    /// `doc` 或 `volume`。
    pub node_type: String,
    pub node_id: String,
    /// 文档目标容器：`drafts` / `volume`。
    #[serde(default)]
    pub target_parent_type: Option<String>,
    #[serde(default)]
    pub target_volume_id: Option<String>,
    /// 目标位置（从 0 开始）；`None` 表示末尾。
    #[serde(default)]
    pub target_index: Option<usize>,
}

/// 拖拽重排与跨区移动：内部执行两段式防撞重命名。
#[tauri::command]
pub async fn reorder_or_move_nodes(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    input: MoveInput,
) -> IpcResult<BookTree> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || {
        let mut store = BookTreeStore::open(&root, &book_id)?;
        match input.node_type.as_str() {
            "volume" => store.move_volume(
                &input.node_id,
                input.target_index.unwrap_or(usize::MAX),
                current_time_ms(),
            ),
            "doc" | "document" => {
                let parent = NodeParent::parse_lossy(
                    input.target_parent_type.as_deref().unwrap_or("drafts"),
                )?;
                store.move_doc(
                    &input.node_id,
                    parent,
                    input.target_volume_id.as_deref(),
                    input.target_index,
                    current_time_ms(),
                )
            }
            other => Err(MewseError::invalid_file_name(format!(
                "未知的节点类型：{other}"
            ))),
        }
    })
    .await
    .map_err(join_err)?
}

/// 读取单篇文档正文与编辑元数据（解码兼容 UTF-8 / GB18030，记录最近打开文档与光标位置）。
#[tauri::command]
pub async fn read_document_cmd(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    doc_id: String,
) -> IpcResult<DocumentReadPayload> {
    let root = PathBuf::from(workspace_path);
    let coordinator = state.save_coordinator();
    tauri::async_runtime::spawn_blocking(move || {
        coordinator.read_document(&root, &book_id, &doc_id, current_time_ms())
    })
    .await
    .map_err(join_err)?
}

/// 软删除文档（草稿/章节）到作品回收站。
#[tauri::command]
pub async fn soft_delete_node(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    doc_id: String,
) -> IpcResult<BookTree> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || {
        let (tree, _entry) = soft_delete_doc(&root, &book_id, &doc_id, current_time_ms())?;
        Ok(tree)
    })
    .await
    .map_err(join_err)?
}

/// 软删除整卷到作品回收站。
#[tauri::command]
pub async fn soft_delete_volume_cmd(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    volume_id: String,
) -> IpcResult<BookTree> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || {
        let (tree, _entry) = soft_delete_volume(&root, &book_id, &volume_id, current_time_ms())?;
        Ok(tree)
    })
    .await
    .map_err(join_err)?
}

/// 回收站列表（含剩余天数与原归属可用性）。
#[tauri::command]
pub async fn list_trash_cmd(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
) -> IpcResult<TrashListing> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || list_trash(&root, &book_id, current_time_ms()))
        .await
        .map_err(join_err)?
}

/// 回收站条目只读预览。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashPreview {
    pub item: TrashItem,
    pub content: String,
}

#[tauri::command]
pub async fn preview_trash_cmd(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    trash_id: String,
) -> IpcResult<TrashPreview> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || {
        let (item, content) = preview_trash_item(&root, &book_id, &trash_id, current_time_ms())?;
        Ok(TrashPreview { item, content })
    })
    .await
    .map_err(join_err)?
}

/// 恢复单章/草稿原卷不可用时的可选去处。
#[tauri::command]
pub async fn get_restore_guidance(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    trash_id: String,
) -> IpcResult<RestoreGuidance> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || {
        restore_guidance(&root, &book_id, &trash_id, current_time_ms())
    })
    .await
    .map_err(join_err)?
}

/// 恢复入参：`targetType` 为 `drafts` / `volume` / `original_volume`。
#[derive(Debug, Clone, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreInput {
    pub trash_id: String,
    #[serde(default)]
    pub target_type: Option<String>,
    #[serde(default)]
    pub target_volume_id: Option<String>,
}

#[tauri::command]
pub async fn restore_trash_item_cmd(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    input: RestoreInput,
) -> IpcResult<RestoreResult> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || {
        let target = match input.target_type.as_deref() {
            None | Some("") => None,
            Some(raw) => Some(RestoreTarget::from_raw(
                raw,
                input.target_volume_id.clone(),
            )?),
        };
        restore_trash_item(&root, &book_id, &input.trash_id, target, current_time_ms())
    })
    .await
    .map_err(join_err)?
}

/// 彻底删除指定回收站条目（不可逆，前端必须二次确认）。
#[tauri::command]
pub async fn purge_trash_items_cmd(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    trash_ids: Vec<String>,
) -> IpcResult<PurgeResult> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || purge_trash_items(&root, &book_id, &trash_ids))
        .await
        .map_err(join_err)?
}

/// 一键清空回收站（不可逆）。
#[tauri::command]
pub async fn empty_trash_cmd(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
) -> IpcResult<PurgeResult> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || empty_trash(&root, &book_id))
        .await
        .map_err(join_err)?
}

/// 导入预览：只读嗅探编码、首数字排序并统计跳过项。
#[tauri::command]
pub async fn preview_import_cmd(
    _state: tauri::State<'_, AppState>,
    input: ImportPreviewInput,
) -> IpcResult<ImportPreview> {
    tauri::async_runtime::spawn_blocking(move || preview_import(&input))
        .await
        .map_err(join_err)?
}

/// 执行导入：写入书库并固化 `countedBaseline`，绝不改动源文件。
#[tauri::command]
pub async fn execute_import_cmd(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    input: ExecuteImportInput,
) -> IpcResult<ImportReport> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || execute_import(&root, &input, current_time_ms()))
        .await
        .map_err(join_err)?
}

/// 读取作品元数据快照（工作台刷新字数汇总用）。
#[tauri::command]
pub async fn get_book_meta(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
) -> IpcResult<BookMeta> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || {
        let store = BookTreeStore::open(&root, &book_id)?;
        Ok(store.meta)
    })
    .await
    .map_err(join_err)?
}
