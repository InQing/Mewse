//! 章节历史快照与每日码字热力图 IPC 层（M4）：
//! - 快照列举、手动创建、读取、行/词级 Diff、回退（强制保护快照）与按日自动滚动；
//! - 年度码字热力图聚合（书库汇总 / 单部作品）；
//! - 单部作品视图状态（双栏开关、分屏比例、折叠态）局部持久化。
//!
//! 约定与 `ipc.rs` / `editor_ipc.rs` 一致：入参 `camelCase`、错误直出 [`MewseError`]、
//! 所有磁盘 I/O 在 `spawn_blocking` 内执行，避免阻塞 UI 线程。
//!
//! **正文来源一律以磁盘为准**：`create_snapshot_cmd` 与 `maybe_auto_snapshot_cmd` 都先经
//! [`SaveCoordinator::read_document`] 读取磁盘正文，不信任前端缓存（前端约定在调用前先 flush）。

use std::path::PathBuf;

use mewse_core::book::library::current_time_ms;
use mewse_core::config::workspace::{workspace_state_path, BookViewStatePatch, WorkspaceState};
use mewse_core::doc::SaveCoordinator;
use mewse_core::error::MewseError;
use mewse_core::snapshot::{
    create_snapshot, date_key_of, diff_texts, list_snapshots, maybe_auto_snapshot, read_snapshot,
    restore_snapshot_with_coordinator, SnapshotDiff, SnapshotKind, SnapshotMeta, SnapshotPayload,
    SnapshotRestoreResult, DEFAULT_MANUAL_NOTE,
};
use mewse_core::stats::heatmap::{build_heatmap, validate_year, HeatmapResult};

use crate::ipc::IpcResult;
use crate::{schedule_slow_sync, AppState};

fn join_err(err: tauri::Error) -> MewseError {
    MewseError::internal_io(format!("后台任务执行失败：{err}"))
}

/// 列举某文档的全部历史快照（按时间倒序）。
#[tauri::command]
pub async fn list_snapshots_cmd(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    doc_id: String,
) -> IpcResult<Vec<SnapshotMeta>> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || list_snapshots(&root, &book_id, &doc_id))
        .await
        .map_err(join_err)?
}

/// 手动为当前正文创建快照（正文由后端从磁盘读取，备注缺省为“手动保存的版本”）。
#[tauri::command]
pub async fn create_snapshot_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    doc_id: String,
    note: Option<String>,
) -> IpcResult<SnapshotMeta> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let device_id = state.config().device_id;
    let coordinator = state.save_coordinator();
    let sync_coord = state.sync_coordinator();
    let snap = tauri::async_runtime::spawn_blocking(move || {
        let now_ms = current_time_ms();
        let payload = coordinator.read_document(&root, &book_id, &doc_id, now_ms)?;
        let note = note
            .as_deref()
            .map(str::trim)
            .filter(|text| !text.is_empty())
            .unwrap_or(DEFAULT_MANUAL_NOTE);
        create_snapshot(
            &root,
            &book_id,
            &doc_id,
            &payload.content,
            SnapshotKind::Manual,
            note,
            &device_id,
            now_ms,
        )
    })
    .await
    .map_err(join_err)??;
    sync_coord.record_book_activity(&root_sync, &bid);
    schedule_slow_sync(&app, state.inner(), root_sync);
    Ok(snap)
}

/// 读取快照元数据与正文。
#[tauri::command]
pub async fn read_snapshot_cmd(
    _state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    doc_id: String,
    snap_id: String,
) -> IpcResult<SnapshotPayload> {
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || read_snapshot(&root, &book_id, &doc_id, &snap_id))
        .await
        .map_err(join_err)?
}

/// 快照与当前正文的行/词级差异：左侧快照、右侧当前正文。
///
/// `current_content = Some` 时与前端内存正文对比（尚未落盘的实时内容），
/// 否则读取磁盘正文。
#[tauri::command]
pub async fn diff_snapshot_cmd(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    doc_id: String,
    snap_id: String,
    current_content: Option<String>,
) -> IpcResult<SnapshotDiff> {
    let root = PathBuf::from(workspace_path);
    let coordinator = state.save_coordinator();
    tauri::async_runtime::spawn_blocking(move || {
        let payload = read_snapshot(&root, &book_id, &doc_id, &snap_id)?;
        let current = match current_content {
            Some(content) => content,
            None => {
                let read =
                    coordinator.read_document(&root, &book_id, &doc_id, current_time_ms())?;
                read.content
            }
        };
        Ok(diff_texts(&payload.content, &current))
    })
    .await
    .map_err(join_err)?
}

/// 回退到指定历史快照（后端强制先留存 `pre_revert` 保护快照再落盘）。
#[tauri::command]
pub async fn restore_snapshot_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    doc_id: String,
    snap_id: String,
) -> IpcResult<SnapshotRestoreResult> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let did = doc_id.clone();
    let device_id = state.config().device_id;
    let coordinator = state.save_coordinator();
    let sync_coord = state.sync_coordinator();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let now_ms = current_time_ms();
        let date_key = date_key_of(now_ms);
        restore_snapshot_with_coordinator(
            &coordinator,
            &root,
            &book_id,
            &doc_id,
            &snap_id,
            &device_id,
            now_ms,
            &date_key,
        )
    })
    .await
    .map_err(join_err)??;
    state.update_watcher_known_hash(&did, &res.saved_hash);
    sync_coord.record_book_activity(&root_sync, &bid);
    schedule_slow_sync(&app, state.inner(), root_sync);
    Ok(res)
}

/// 按日滚动策略检查是否需要生成/更新自动快照（正文同样来自磁盘）。
#[tauri::command]
pub async fn maybe_auto_snapshot_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    doc_id: String,
) -> IpcResult<Option<SnapshotMeta>> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let device_id = state.config().device_id;
    let coordinator = state.save_coordinator();
    let sync_coord = state.sync_coordinator();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let now_ms = current_time_ms();
        let date_key = date_key_of(now_ms);
        let payload = coordinator.read_document(&root, &book_id, &doc_id, now_ms)?;
        maybe_auto_snapshot(
            &root,
            &book_id,
            &doc_id,
            &payload.content,
            &device_id,
            now_ms,
            &date_key,
        )
    })
    .await
    .map_err(join_err)??;
    if res.is_some() {
        sync_coord.record_book_activity(&root_sync, &bid);
        schedule_slow_sync(&app, state.inner(), root_sync);
    }
    Ok(res)
}

/// 查询年度码字热力图（`book_id = None` 表示书库汇总）。
#[tauri::command]
pub async fn get_heatmap_cmd(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: Option<String>,
    year: i32,
) -> IpcResult<HeatmapResult> {
    let _ = &state;
    let root = PathBuf::from(workspace_path);
    tauri::async_runtime::spawn_blocking(move || {
        let year = validate_year(year)?;
        let today_key = date_key_of(current_time_ms());
        build_heatmap(&root, book_id.as_deref(), year, &today_key)
    })
    .await
    .map_err(join_err)?
}

/// 局部持久化单部作品的视图状态（双栏开关/比例、参考文档、目录折叠态）。
#[tauri::command]
pub async fn save_book_view_state_cmd(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    patch: BookViewStatePatch,
) -> IpcResult<()> {
    let _ = &state;
    let root = PathBuf::from(workspace_path);
    let coordinator = state.save_coordinator();
    tauri::async_runtime::spawn_blocking(move || {
        write_book_view_state(&root, &coordinator, &book_id, patch)
    })
    .await
    .map_err(join_err)?
}

/// 视图状态写盘：复用 `SaveCoordinator` 的 `bookId` 串行锁，避免与保存/光标记忆互相覆盖。
fn write_book_view_state(
    workspace_root: &std::path::Path,
    coordinator: &SaveCoordinator,
    book_id: &str,
    patch: BookViewStatePatch,
) -> mewse_core::Result<()> {
    coordinator.with_doc_and_book_lock(book_id, None, || {
        let path = workspace_state_path(workspace_root);
        let mut state = WorkspaceState::load_or_default(&path)?;
        state.patch_book_view(book_id, patch);
        state.save(&path)
    })
}
