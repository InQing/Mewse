//! 云备份同步与 File Watcher IPC 命令层（M5）：
//! - 云端整库预检与导入到本地；
//! - 关联/更换/解除云备份目录、同步状态概览、手动同步与更新/冲突/缺失仲裁；
//! - File Watcher 打开文档登记、Clean 热刷新字数校准、外部冲突/外部删除处置。

use std::collections::HashSet;
use std::path::PathBuf;

use mewse_core::book::library::current_time_ms;
use mewse_core::error::MewseError;
use mewse_core::snapshot::{diff_texts, SnapshotDiff};
use mewse_core::sync::{
    import_workspace_from_cloud, inspect_cloud_workspace, ApplyCloudUpdatesResult,
    CloudWorkspaceImportResult, CloudWorkspaceInspect, MissingResolutionAction,
    SyncConflictResolution, SyncOverview, SyncResolutionResult,
};
use mewse_core::watcher::{
    ack_external_clean_reload, resolve_external_conflict, resolve_external_deleted,
    ExternalConflictResolution, ExternalDeletedAction, ExternalDeletedResult, ExternalReloadAck,
    ExternalResolutionResult,
};

use crate::ipc::IpcResult;
use crate::{emit_sync_overview, schedule_slow_sync, AppState};

fn join_err(err: tauri::Error) -> MewseError {
    MewseError::internal_io(format!("后台任务执行失败：{err}"))
}

/// 只读检查云端备份目录，预览作品与快照/回收站概况。
#[tauri::command]
pub async fn inspect_cloud_workspace_cmd(
    _state: tauri::State<'_, AppState>,
    cloud_path: String,
) -> IpcResult<CloudWorkspaceInspect> {
    let cloud = PathBuf::from(cloud_path);
    tauri::async_runtime::spawn_blocking(move || inspect_cloud_workspace(&cloud))
        .await
        .map_err(join_err)?
}

/// 从云端备份目录导入整座书库到本地并自动关联基线。
#[tauri::command]
pub async fn import_workspace_from_cloud_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    cloud_path: String,
    local_target_path: String,
) -> IpcResult<CloudWorkspaceImportResult> {
    state.stop_watcher();
    let app_data = state.app_data_dir();
    let cloud = PathBuf::from(cloud_path);
    let local = PathBuf::from(local_target_path);
    let result = tauri::async_runtime::spawn_blocking(move || {
        import_workspace_from_cloud(&app_data, &cloud, &local, current_time_ms())
    })
    .await
    .map_err(join_err)??;

    state.set_config(result.config.clone());
    state.set_active_workspace(Some(PathBuf::from(&result.workspace.workspace_path)));
    emit_sync_overview(&app, &result.sync_overview, false);
    Ok(result)
}

/// 获取同步状态概览（`checkCloud = true` 时按 `(size, mtime)` 预筛云目录）。
#[tauri::command]
pub async fn get_sync_overview_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    check_cloud: bool,
) -> IpcResult<SyncOverview> {
    let root = PathBuf::from(workspace_path);
    let device_id = state.config().device_id;
    let save_coord = state.save_coordinator();
    let sync_coord = state.sync_coordinator();
    let overview = tauri::async_runtime::spawn_blocking(move || {
        sync_coord.overview(
            &save_coord,
            &root,
            &device_id,
            check_cloud,
            current_time_ms(),
        )
    })
    .await
    .map_err(join_err)??;
    emit_sync_overview(&app, &overview, check_cloud);
    Ok(overview)
}

/// 关联或更换云备份目录，并立即完成首轮基线检查。
#[tauri::command]
pub async fn set_sync_target_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    cloud_path: String,
) -> IpcResult<SyncOverview> {
    let root = PathBuf::from(workspace_path);
    let cloud = PathBuf::from(cloud_path);
    let device_id = state.config().device_id;
    let save_coord = state.save_coordinator();
    let sync_coord = state.sync_coordinator();
    let overview = tauri::async_runtime::spawn_blocking(move || {
        sync_coord.set_sync_target(&save_coord, &root, &cloud, &device_id, current_time_ms())
    })
    .await
    .map_err(join_err)??;
    emit_sync_overview(&app, &overview, true);
    Ok(overview)
}

/// 解除云备份目录关联（绝不删除任何本地或云端文稿）。
#[tauri::command]
pub async fn unlink_sync_target_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
) -> IpcResult<SyncOverview> {
    let root = PathBuf::from(workspace_path);
    let sync_coord = state.sync_coordinator();
    let overview = tauri::async_runtime::spawn_blocking(move || {
        sync_coord.unlink_sync_target(&root, current_time_ms())
    })
    .await
    .map_err(join_err)??;
    emit_sync_overview(&app, &overview, false);
    Ok(overview)
}

/// 更新打开检查/自动拉取偏好。
#[tauri::command]
pub async fn update_sync_settings_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    check_on_open: Option<bool>,
    auto_pull_clean_updates: Option<bool>,
) -> IpcResult<SyncOverview> {
    let root = PathBuf::from(workspace_path);
    let sync_coord = state.sync_coordinator();
    let overview = tauri::async_runtime::spawn_blocking(move || {
        sync_coord.update_sync_settings(&root, check_on_open, auto_pull_clean_updates)
    })
    .await
    .map_err(join_err)??;
    emit_sync_overview(&app, &overview, false);
    Ok(overview)
}

/// 手动「立即同步」或全库深度检查。
#[tauri::command]
pub async fn sync_now_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    force_hash_check: Option<bool>,
) -> IpcResult<SyncOverview> {
    let root = PathBuf::from(workspace_path);
    let device_id = state.config().device_id;
    let save_coord = state.save_coordinator();
    let sync_coord = state.sync_coordinator();
    let force = force_hash_check.unwrap_or(true);
    let overview = tauri::async_runtime::spawn_blocking(move || {
        sync_coord.sync_now(&save_coord, &root, &device_id, force, current_time_ms())
    })
    .await
    .map_err(join_err)??;
    emit_sync_overview(&app, &overview, false);
    Ok(overview)
}

/// 确认从云端拉取更新列表（覆盖前自动为本地旧版留存 `pre_cloud_update` 快照）。
#[tauri::command]
pub async fn apply_cloud_updates_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    rel_paths: Vec<String>,
) -> IpcResult<ApplyCloudUpdatesResult> {
    let root = PathBuf::from(workspace_path);
    let device_id = state.config().device_id;
    let save_coord = state.save_coordinator();
    let sync_coord = state.sync_coordinator();
    let res = tauri::async_runtime::spawn_blocking(move || {
        sync_coord.apply_cloud_updates(
            &save_coord,
            &root,
            &rel_paths,
            &device_id,
            current_time_ms(),
        )
    })
    .await
    .map_err(join_err)??;
    for doc in &res.applied {
        state.update_watcher_known_hash(&doc.doc_id, &doc.content_hash);
    }
    emit_sync_overview(&app, &res.overview, false);
    Ok(res)
}

/// 仲裁云端双端分叉冲突。
#[tauri::command]
pub async fn resolve_sync_conflict_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    rel_path: String,
    resolution: String,
    local_content_override: Option<String>,
) -> IpcResult<SyncResolutionResult> {
    let res_kind = SyncConflictResolution::parse_lossy(&resolution)?;
    let root = PathBuf::from(workspace_path);
    let device_id = state.config().device_id;
    let save_coord = state.save_coordinator();
    let sync_coord = state.sync_coordinator();
    let res = tauri::async_runtime::spawn_blocking(move || {
        sync_coord.resolve_conflict(
            &save_coord,
            &root,
            &rel_path,
            res_kind,
            local_content_override.as_deref(),
            &device_id,
            current_time_ms(),
        )
    })
    .await
    .map_err(join_err)??;
    state.update_watcher_known_hash(&res.doc_id, &res.content_hash);
    emit_sync_overview(&app, &res.overview, false);
    Ok(res)
}

/// 解决单端缺失确认项。
#[tauri::command]
pub async fn resolve_missing_item_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    rel_path: String,
    action: String,
) -> IpcResult<SyncOverview> {
    let act = MissingResolutionAction::parse_lossy(&action)?;
    let root = PathBuf::from(workspace_path);
    let device_id = state.config().device_id;
    let save_coord = state.save_coordinator();
    let sync_coord = state.sync_coordinator();
    let overview = tauri::async_runtime::spawn_blocking(move || {
        sync_coord.resolve_missing(
            &save_coord,
            &root,
            &rel_path,
            act,
            &device_id,
            current_time_ms(),
        )
    })
    .await
    .map_err(join_err)??;
    emit_sync_overview(&app, &overview, false);
    Ok(overview)
}

/// 停止当前作品目录的 File Watcher（返回书架 / 切库时调用）。
#[tauri::command]
pub async fn stop_book_watcher_cmd(state: tauri::State<'_, AppState>) -> IpcResult<()> {
    state.stop_watcher();
    Ok(())
}

/// 同步当前前端打开着的所有文档 ID（用于外部删除告警与保护 `countedBaseline`）。
#[tauri::command]
pub async fn set_watcher_open_docs_cmd(
    state: tauri::State<'_, AppState>,
    doc_ids: Vec<String>,
) -> IpcResult<()> {
    let set: HashSet<String> = doc_ids.into_iter().collect();
    state.set_watcher_open_docs(set);
    Ok(())
}

/// Clean 态热更新后，把外部改写后的字数同步到 `book.json` 基准（不污染今日统计）。
#[tauri::command]
pub async fn ack_external_clean_reload_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    doc_id: String,
) -> IpcResult<ExternalReloadAck> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let save_coord = state.save_coordinator();
    let sync_coord = state.sync_coordinator();
    let bid = book_id.clone();
    let ack = tauri::async_runtime::spawn_blocking(move || {
        ack_external_clean_reload(&save_coord, &root, &book_id, &doc_id, current_time_ms())
    })
    .await
    .map_err(join_err)??;
    state.update_watcher_known_hash(&ack.doc_id, &ack.content_hash);
    sync_coord.record_book_activity(&root_sync, &bid);
    schedule_slow_sync(&app, state.inner(), root_sync);
    Ok(ack)
}

/// 解决当前打开文档 Dirty 时遭遇外部修改的冲突（三选一）。
#[tauri::command]
pub async fn resolve_external_conflict_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    doc_id: String,
    resolution: String,
    local_content: String,
) -> IpcResult<ExternalResolutionResult> {
    let res_kind = ExternalConflictResolution::parse_lossy(&resolution)?;
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let device_id = state.config().device_id;
    let save_coord = state.save_coordinator();
    let sync_coord = state.sync_coordinator();
    let bid = book_id.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let now_ms = current_time_ms();
        let date_key = mewse_core::stats::today_date_key();
        resolve_external_conflict(
            &save_coord,
            &root,
            &book_id,
            &doc_id,
            res_kind,
            &local_content,
            &device_id,
            now_ms,
            &date_key,
        )
    })
    .await
    .map_err(join_err)??;
    state.update_watcher_known_hash(&res.doc_id, &res.content_hash);
    sync_coord.record_book_activity(&root_sync, &bid);
    schedule_slow_sync(&app, state.inner(), root_sync);
    Ok(res)
}

/// 解决当前打开文档被外部删除时的补救选择（重存原路径 / 另存草稿箱 / 放弃）。
#[tauri::command]
pub async fn resolve_external_deleted_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    doc_id: String,
    action: String,
    local_content: String,
) -> IpcResult<ExternalDeletedResult> {
    let act = ExternalDeletedAction::parse_lossy(&action)?;
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let device_id = state.config().device_id;
    let save_coord = state.save_coordinator();
    let sync_coord = state.sync_coordinator();
    let bid = book_id.clone();
    let res = tauri::async_runtime::spawn_blocking(move || {
        let now_ms = current_time_ms();
        let date_key = mewse_core::stats::today_date_key();
        resolve_external_deleted(
            &save_coord,
            &root,
            &book_id,
            &doc_id,
            act,
            &local_content,
            &device_id,
            now_ms,
            &date_key,
        )
    })
    .await
    .map_err(join_err)??;
    if let (Some(did), Some(hash)) = (&res.new_doc_id, &res.content_hash) {
        state.update_watcher_known_hash(did, hash);
    }
    sync_coord.record_book_activity(&root_sync, &bid);
    schedule_slow_sync(&app, state.inner(), root_sync);
    Ok(res)
}

/// 纯内存计算两段文本的行/词级差异（供外部冲突弹窗并排高亮差异）。
#[tauri::command]
pub async fn diff_texts_cmd(
    _state: tauri::State<'_, AppState>,
    left: String,
    right: String,
) -> IpcResult<SnapshotDiff> {
    tauri::async_runtime::spawn_blocking(move || diff_texts(&left, &right))
        .await
        .map_err(join_err)
}
