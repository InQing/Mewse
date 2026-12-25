//! V2 阶段三「写作辅助（Assistant）」IPC 命令层。
//!
//! 职责边界：
//! - 所有书库级 `_assistant/` 磁盘读写经 `AssistantCoordinator` 下沉到 `mewse-core`；
//! - 每次写盘后自动向 `SyncCoordinator` 登记变更路径并触发 3.5s 慢路径云端增量推送；
//! - 偏好配置 `AssistantPrefs` 持久化到 Level 1 `app_config.json`。

use std::path::PathBuf;

use mewse_core::assistant::{
    AssistantData, DailyQuoteResult, DeleteTechCategoryStrategy, PocketEntry, RestorePresetsResult,
    TechniqueCategory, TechniqueEntry,
};
use mewse_core::book::library::current_time_ms;
use mewse_core::config::app::{AppConfig, AssistantPrefs};
use mewse_core::error::MewseError;
use mewse_core::stats::today_date_key;

use serde::Serialize;
use tauri::Emitter;

use crate::ipc::IpcResult;
use crate::{schedule_slow_sync, AppState};

fn join_err(err: tauri::Error) -> MewseError {
    MewseError::internal_io(format!("后台任务执行失败：{err}"))
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct AssistantDataUpdatedPayload {
    workspace_path: String,
    source_window: String,
    data: AssistantData,
}

fn finish_mutation(
    app: &tauri::AppHandle,
    state: &AppState,
    workspace_path: &str,
    source_window: &str,
    data: &AssistantData,
    changed_rel_paths: Vec<String>,
    deleted_rel_paths: Vec<String>,
) {
    let workspace_root = PathBuf::from(workspace_path);
    let sync_coord = state.sync_coordinator();
    if !changed_rel_paths.is_empty() {
        sync_coord.record_local_changes(&workspace_root, changed_rel_paths);
    }
    for del_rel in &deleted_rel_paths {
        sync_coord.record_intentional_delete(&workspace_root, del_rel, None);
    }
    schedule_slow_sync(app, state, workspace_root);
    let _ = app.emit(
        "assistant:data-updated",
        AssistantDataUpdatedPayload {
            workspace_path: workspace_path.to_string(),
            source_window: source_window.to_string(),
            data: data.clone(),
        },
    );
}

/// 读取书库级「写作辅助」完整数据（惰性读取确定性种子，不污染旧书库）。
#[tauri::command]
pub async fn load_assistant_data_cmd(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
) -> IpcResult<AssistantData> {
    let root = PathBuf::from(workspace_path);
    let coord = state.assistant_coordinator();
    tauri::async_runtime::spawn_blocking(move || coord.load(&root))
        .await
        .map_err(join_err)?
}

/// 获取或按本地自然日随机抽取书架首页「每日一句」。
#[tauri::command]
pub async fn get_daily_quote_cmd(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    date_key: Option<String>,
) -> IpcResult<DailyQuoteResult> {
    let root = PathBuf::from(workspace_path);
    let coord = state.assistant_coordinator();
    let date = date_key
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(today_date_key);
    tauri::async_runtime::spawn_blocking(move || coord.get_or_roll_daily_quote(&root, &date))
        .await
        .map_err(join_err)?
}

/// 新增或更新锦囊素材条目。
#[tauri::command]
pub async fn upsert_pocket_entry_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    entry: PocketEntry,
) -> IpcResult<AssistantData> {
    let root = PathBuf::from(&workspace_path);
    let coord = state.assistant_coordinator();
    let echo = state.save_coordinator().echo_guard();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        coord.upsert_pocket_entry(&root, entry, current_time_ms(), Some(&echo))
    })
    .await
    .map_err(join_err)??;

    finish_mutation(
        &app,
        state.inner(),
        &workspace_path,
        window.label(),
        &outcome.data,
        outcome.changed_rel_paths,
        outcome.deleted_rel_paths,
    );
    Ok(outcome.data)
}

/// 删除锦囊素材条目（直删，不进回收站）。
#[tauri::command]
pub async fn delete_pocket_entry_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    entry_id: String,
) -> IpcResult<AssistantData> {
    let root = PathBuf::from(&workspace_path);
    let coord = state.assistant_coordinator();
    let echo = state.save_coordinator().echo_guard();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        coord.delete_pocket_entry(&root, &entry_id, Some(&echo))
    })
    .await
    .map_err(join_err)??;

    finish_mutation(
        &app,
        state.inner(),
        &workspace_path,
        window.label(),
        &outcome.data,
        outcome.changed_rel_paths,
        outcome.deleted_rel_paths,
    );
    Ok(outcome.data)
}

/// 保存描法词典场景分类列表。
#[tauri::command]
pub async fn save_tech_categories_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    categories: Vec<TechniqueCategory>,
) -> IpcResult<AssistantData> {
    let root = PathBuf::from(&workspace_path);
    let coord = state.assistant_coordinator();
    let echo = state.save_coordinator().echo_guard();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        coord.save_tech_categories(&root, categories, Some(&echo))
    })
    .await
    .map_err(join_err)??;

    finish_mutation(
        &app,
        state.inner(),
        &workspace_path,
        window.label(),
        &outcome.data,
        outcome.changed_rel_paths,
        outcome.deleted_rel_paths,
    );
    Ok(outcome.data)
}

/// 删除描法词典场景分类（非空分类支持迁移或连带直删）。
#[tauri::command]
pub async fn delete_tech_category_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    category_id: String,
    strategy: DeleteTechCategoryStrategy,
) -> IpcResult<AssistantData> {
    let root = PathBuf::from(&workspace_path);
    let coord = state.assistant_coordinator();
    let echo = state.save_coordinator().echo_guard();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        coord.delete_tech_category(
            &root,
            &category_id,
            strategy,
            current_time_ms(),
            Some(&echo),
        )
    })
    .await
    .map_err(join_err)??;

    finish_mutation(
        &app,
        state.inner(),
        &workspace_path,
        window.label(),
        &outcome.data,
        outcome.changed_rel_paths,
        outcome.deleted_rel_paths,
    );
    Ok(outcome.data)
}

/// 新增或更新描法词典词条。
#[tauri::command]
pub async fn upsert_tech_entry_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    entry: TechniqueEntry,
) -> IpcResult<AssistantData> {
    let root = PathBuf::from(&workspace_path);
    let coord = state.assistant_coordinator();
    let echo = state.save_coordinator().echo_guard();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        coord.upsert_tech_entry(&root, entry, current_time_ms(), Some(&echo))
    })
    .await
    .map_err(join_err)??;

    finish_mutation(
        &app,
        state.inner(),
        &workspace_path,
        window.label(),
        &outcome.data,
        outcome.changed_rel_paths,
        outcome.deleted_rel_paths,
    );
    Ok(outcome.data)
}

/// 删除描法词典词条。
#[tauri::command]
pub async fn delete_tech_entry_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    entry_id: String,
) -> IpcResult<AssistantData> {
    let root = PathBuf::from(&workspace_path);
    let coord = state.assistant_coordinator();
    let echo = state.save_coordinator().echo_guard();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        coord.delete_tech_entry(&root, &entry_id, Some(&echo))
    })
    .await
    .map_err(join_err)??;

    finish_mutation(
        &app,
        state.inner(),
        &workspace_path,
        window.label(),
        &outcome.data,
        outcome.changed_rel_paths,
        outcome.deleted_rel_paths,
    );
    Ok(outcome.data)
}

/// 按需恢复预置缺失的描法分类与基础词条（绝不覆盖已修改条目）。
#[tauri::command]
pub async fn restore_preset_techniques_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
) -> IpcResult<RestorePresetsResult> {
    let root = PathBuf::from(&workspace_path);
    let coord = state.assistant_coordinator();
    let echo = state.save_coordinator().echo_guard();
    let result = tauri::async_runtime::spawn_blocking(move || {
        coord.restore_preset_techniques(&root, Some(&echo))
    })
    .await
    .map_err(join_err)??;

    if !result.changed_rel_paths.is_empty() {
        finish_mutation(
            &app,
            state.inner(),
            &workspace_path,
            window.label(),
            &result.data,
            result.changed_rel_paths.clone(),
            Vec::new(),
        );
    }
    Ok(result)
}

/// 持久化锦囊窗口与页签偏好到 Level 1 全局配置并跨窗广播。
#[tauri::command]
pub async fn update_assistant_prefs_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    prefs: AssistantPrefs,
) -> IpcResult<AppConfig> {
    let mut config = state.config();
    config.set_assistant_prefs(prefs);
    config.save(&state.config_path())?;
    state.set_config(config.clone());
    let _ = app.emit("assistant:prefs-updated", &config.assistant_prefs);
    Ok(config)
}
