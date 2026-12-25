//! V2 阶段一「设定台（Studio）」业务数据与偏好 IPC 命令层。
//!
//! 职责边界：
//! - 所有磁盘读写经 `StudioCoordinator` 下沉到 `mewse-core`；
//! - 每次写盘/直删后自动登记 `SyncCoordinator` 并调度 3.5s 慢路径推送；
//! - 跨窗口广播 `studio:data-updated` / `studio:prefs-updated`；
//! - 独立悬浮窗生命周期与跨窗拖拽由 `panel_window_ipc` 统一托管。

use std::path::PathBuf;

use mewse_core::book::library::current_time_ms;
use mewse_core::config::app::{AppConfig, StudioPrefs};
use mewse_core::error::MewseError;
use mewse_core::studio::{
    CharacterGraph, CharacterItem, DeleteCategoryStrategy, OccurrenceReport, PlotBeat,
    PlotTimelines, RenameApplyResult, RenameSelection, StudioData, StudioMutationOutcome,
    WorldCategory, WorldEntry, OCCURRENCE_DISPLAY_LIMIT,
};
use serde::Serialize;
use tauri::Emitter;

use crate::ipc::IpcResult;
use crate::{schedule_slow_sync, AppState};

fn join_err(err: tauri::Error) -> MewseError {
    MewseError::internal_io(format!("后台任务执行失败：{err}"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct StudioDataUpdatedPayload {
    book_id: String,
    source_window: String,
    data: StudioData,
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
