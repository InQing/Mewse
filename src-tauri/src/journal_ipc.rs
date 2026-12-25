//! V2 阶段二「手账（Journal）」IPC 命令层。
//!
//! 职责边界：
//! - 所有磁盘读写经 `JournalCoordinator` 下沉到 `mewse-core`；
//! - 每次写盘均附带 `EchoGuard` 记录，避免 File Watcher 误判；
//! - 偏好配置 `JournalPrefs` 持久化到 Level 1 `app_config.json`。

use std::path::PathBuf;

use mewse_core::book::library::current_time_ms;
use mewse_core::config::app::{AppConfig, JournalPrefs};
use mewse_core::error::MewseError;
use mewse_core::journal::{
    build_check_report, locate_word_occurrences, AnnotationItem, CheckPrefs, CheckReport,
    CheckTextOverride, ForeshadowItem, JournalData, NoteItem,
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
struct JournalDataUpdatedPayload {
    book_id: String,
    source_window: String,
    data: JournalData,
}

fn emit_journal_updated(
    app: &tauri::AppHandle,
    book_id: &str,
    source_window: &str,
    data: &JournalData,
) {
    let _ = app.emit(
        "journal:data-updated",
        JournalDataUpdatedPayload {
            book_id: book_id.to_string(),
            source_window: source_window.to_string(),
            data: data.clone(),
        },
    );
}

/// 读取作品级手账全部数据（旧作品无 `_journal/` 时返回默认空结构）。
#[tauri::command]
pub async fn load_journal_data_cmd(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
) -> IpcResult<JournalData> {
    let root = PathBuf::from(workspace_path);
    let journal_coord = state.journal_coordinator();
    tauri::async_runtime::spawn_blocking(move || journal_coord.load(&root, &book_id))
        .await
        .map_err(join_err)?
}

/// 保存全书批注台账。
#[tauri::command]
pub async fn save_journal_annotations_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    annotations: Vec<AnnotationItem>,
) -> IpcResult<JournalData> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let journal_coord = state.journal_coordinator();
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        journal_coord.save_annotations(&root, &book_id, annotations, Some(&echo))
    })
    .await
    .map_err(join_err)??;
    state
        .sync_coordinator()
        .record_book_activity(&root_sync, &bid);
    schedule_slow_sync(&app, state.inner(), root_sync);
    emit_journal_updated(&app, &bid, window.label(), &outcome.data);
    Ok(outcome.data)
}

/// 保存全书伏笔台账。
#[tauri::command]
pub async fn save_journal_foreshadows_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    foreshadows: Vec<ForeshadowItem>,
) -> IpcResult<JournalData> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let journal_coord = state.journal_coordinator();
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        journal_coord.save_foreshadows(&root, &book_id, foreshadows, Some(&echo))
    })
    .await
    .map_err(join_err)??;
    state
        .sync_coordinator()
        .record_book_activity(&root_sync, &bid);
    schedule_slow_sync(&app, state.inner(), root_sync);
    emit_journal_updated(&app, &bid, window.label(), &outcome.data);
    Ok(outcome.data)
}

/// 保存作品级「灵感」列表。
#[tauri::command]
pub async fn save_journal_notes_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    notes: Vec<NoteItem>,
) -> IpcResult<JournalData> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let journal_coord = state.journal_coordinator();
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        journal_coord.save_notes(&root, &book_id, notes, Some(&echo))
    })
    .await
    .map_err(join_err)??;
    state
        .sync_coordinator()
        .record_book_activity(&root_sync, &bid);
    schedule_slow_sync(&app, state.inner(), root_sync);
    emit_journal_updated(&app, &bid, window.label(), &outcome.data);
    Ok(outcome.data)
}

/// 保存单章扩展元数据（承载「作者的话」，并完整保留 V3 `chapterSummary` 预留槽位）。
///
/// 移除作者的话时核心层会直删 `_journal/chapters/<docId>.json`。该删除必须登记到
/// 同步队列的 `intentional_deletes`，否则下一次同步会把它误判为「云端独有」而重新拉回，
/// 表现为返回书库后重开作品时作者的话复活。登记后立即调度一次增量推送同步云端直删。
#[tauri::command]
pub async fn save_chapter_journal_meta_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    doc_id: String,
    author_note: Option<String>,
) -> IpcResult<JournalData> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let journal_coord = state.journal_coordinator();
    let sync_coord = state.sync_coordinator();
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        journal_coord.save_chapter_meta(
            &root,
            &book_id,
            &doc_id,
            author_note,
            None,
            current_time_ms(),
            Some(&echo),
        )
    })
    .await
    .map_err(join_err)??;

    if !outcome.deleted_rel_paths.is_empty() {
        let removed = outcome.deleted_rel_paths.clone();
        let _ = sync_coord.with_lock(&root_sync, || {
            let q_path = mewse_core::sync::ledger::SyncQueue::path_for(&root_sync);
            let mut queue = mewse_core::sync::ledger::SyncQueue::load_or_default(&q_path)?;
            for rel in &removed {
                queue.mark_intentional_delete(rel.clone(), None);
            }
            queue.save(&q_path)
        });
        sync_coord.record_book_activity(&root_sync, &bid);
        schedule_slow_sync(&app, state.inner(), root_sync);
    }

    emit_journal_updated(&app, &bid, window.label(), &outcome.data);
    Ok(outcome.data)
}

/// 保存作品级体检忽略词表。
#[tauri::command]
pub async fn save_journal_check_prefs_cmd(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    check_prefs: CheckPrefs,
) -> IpcResult<JournalData> {
    let root = PathBuf::from(workspace_path);
    let root_sync = root.clone();
    let bid = book_id.clone();
    let journal_coord = state.journal_coordinator();
    let echo = std::sync::Arc::new(state.save_coordinator().echo_guard());
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        journal_coord.save_check_prefs(&root, &book_id, check_prefs, Some(&echo))
    })
    .await
    .map_err(join_err)??;
    state
        .sync_coordinator()
        .record_book_activity(&root_sync, &bid);
    schedule_slow_sync(&app, state.inner(), root_sync);
    emit_journal_updated(&app, &bid, window.label(), &outcome.data);
    Ok(outcome.data)
}

/// 纯本地写作体检报告（节奏指标 + 章节波动 + 个人高频用词）。
///
/// `dirty_overrides` 携带前端尚未落盘的内存正文，保证边写边看即时准确；
/// 设定台专名（世界书词条与人物姓名/别名）与作品级忽略词表在核心层统一剔除。
#[tauri::command]
pub async fn build_journal_check_report_cmd(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    scope: String,
    active_doc_id: Option<String>,
    dirty_overrides: Option<Vec<CheckTextOverride>>,
) -> IpcResult<CheckReport> {
    let root = PathBuf::from(workspace_path);
    let journal_coord = state.journal_coordinator();
    let studio_coord = state.studio_coordinator();
    let overrides = dirty_overrides.unwrap_or_default();
    let bid = book_id.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let data = journal_coord.load(&root, &bid)?;
        // 设定台读取失败（旧作品无 `_worldbook/`）时按无专名处理，绝不阻断体检。
        let studio = studio_coord.load(&root, &bid).ok();
        build_check_report(
            &root,
            &bid,
            &scope,
            active_doc_id.as_deref(),
            &overrides,
            studio.as_ref(),
            &data.check_prefs.ignored_words,
        )
    })
    .await
    .map_err(join_err)?
}

/// 在当前章正文中定位高频词的全部出现位置（返回 `(段落序号, UTF-16 偏移, UTF-16 长度)`）。
#[tauri::command]
pub async fn locate_check_word_cmd(
    state: tauri::State<'_, AppState>,
    workspace_path: String,
    book_id: String,
    doc_id: String,
    word: String,
    content_override: Option<String>,
) -> IpcResult<Vec<(usize, usize, usize)>> {
    let root = PathBuf::from(workspace_path);
    let _ = state.journal_coordinator();
    tauri::async_runtime::spawn_blocking(move || -> IpcResult<Vec<(usize, usize, usize)>> {
        // 优先使用前端正在编辑的正文；否则读取磁盘上的最新内容。
        let content = match content_override {
            Some(text) => text,
            None => {
                let store = mewse_core::book::tree::BookTreeStore::open(&root, &book_id)?;
                let (parent, volume_id, node) = store.find_doc(&doc_id).ok_or_else(|| {
                    MewseError::workspace_not_found(format!("章节 {doc_id} 不在当前作品中"))
                })?;
                let path = store.doc_path(&node, parent, volume_id.as_deref())?;
                if path.is_file() {
                    let bytes = std::fs::read(&path).unwrap_or_default();
                    mewse_core::fs::encoding::normalize_newlines(
                        &mewse_core::fs::encoding::decode_bytes(&bytes).0,
                    )
                } else {
                    String::new()
                }
            }
        };
        Ok(locate_word_occurrences(&content, &word))
    })
    .await
    .map_err(join_err)?
}

/// 持久化手账窗口与正文标记视觉开关偏好，并跨窗同步。
#[tauri::command]
pub async fn update_journal_prefs_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    prefs: JournalPrefs,
) -> IpcResult<AppConfig> {
    let mut config = state.config();
    config.set_journal_prefs(prefs);
    config.save(&state.config_path())?;
    state.set_config(config.clone());
    let _ = app.emit("journal:prefs-updated", &config.journal_prefs);
    Ok(config)
}
