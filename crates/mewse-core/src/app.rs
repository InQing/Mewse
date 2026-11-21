//! 应用引导：冷启动时装配 Level 1 配置、恢复上次书库并返回书架快照。
//!
//! 对应 Tauri Command `bootstrap_app`，是“关掉再打开能回到昨天”的核心闭环。

use std::path::{Path, PathBuf};

use serde::Serialize;

use crate::book::library::{current_time_ms, list_books, mount_workspace, BookSummary};
use crate::book::meta::BookMeta;
use crate::config::app::{config_path, default_device_label, AppConfig};
use crate::config::workspace::{mewse_dir, workspace_state_path, BookViewState, WorkspaceState};
use crate::error::Result;

/// 引导返回的书库快照。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorkspaceSnapshot {
    pub workspace_path: String,
    pub books: Vec<BookSummary>,
    pub total_word_count: u64,
    pub cleaned_temp_files: usize,
    /// 空或非法的最近书库路径会被剔除，前端据此展示“已失效”标记。
    pub stale_recent_paths: Vec<String>,
}

/// 引导结果：`config` 必定存在，`workspace` 仅在存在有效书库时非空。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BootstrapResult {
    pub config: AppConfig,
    pub workspace: Option<WorkspaceSnapshot>,
    pub workspace_state: Option<WorkspaceState>,
    /// 首次启动（无任何配置）时为 `true`，前端据此进入引导页。
    pub is_first_launch: bool,
}

/// 冷启动引导。
///
/// 1. 读取/初始化 `app_config.json`（缺失即视为首次启动）；
/// 2. 依次校验 `lastWorkspacePath` 与最近书库，首个有效目录自动挂载；
/// 3. 挂载过程自动清理残留 `.tmp` 并读写 `workspace_state.json`。
pub fn bootstrap(app_data_dir: &Path) -> Result<BootstrapResult> {
    std::fs::create_dir_all(app_data_dir).ok();
    let config_file = config_path(app_data_dir);
    let (mut config, is_first_launch) =
        AppConfig::load_or_init(&config_file, default_device_label())?;

    // 候选书库：上次使用的优先，其后按最近打开时间排序。
    let mut candidates: Vec<String> = Vec::new();
    if let Some(last) = config.last_workspace_path.clone() {
        candidates.push(last);
    }
    for item in &config.recent_workspaces {
        if !candidates.iter().any(|p| p == &item.path) {
            candidates.push(item.path.clone());
        }
    }

    let mut stale_recent_paths = Vec::new();
    let mut workspace: Option<WorkspaceSnapshot> = None;
    let mut workspace_state: Option<WorkspaceState> = None;

    for candidate in candidates {
        let path = PathBuf::from(&candidate);
        if !path.is_dir() {
            stale_recent_paths.push(candidate.clone());
            continue;
        }
        let (mount, state) = mount_workspace(&path)?;
        config.remember_workspace(&path, current_time_ms());
        workspace = Some(WorkspaceSnapshot {
            workspace_path: mount.workspace_path,
            books: list_books(&path)?,
            total_word_count: mount.total_word_count,
            cleaned_temp_files: mount.cleaned_temp_files,
            stale_recent_paths: Vec::new(),
        });
        workspace_state = Some(state);
        break;
    }

    // 修复失效记录：从最近列表中剔除不存在的路径（不静默丢配置，只剔除无效项）。
    if !stale_recent_paths.is_empty() {
        config
            .recent_workspaces
            .retain(|item| !stale_recent_paths.contains(&item.path));
        if config
            .last_workspace_path
            .as_ref()
            .is_some_and(|p| stale_recent_paths.contains(p))
        {
            config.last_workspace_path = config.recent_workspaces.first().map(|w| w.path.clone());
        }
    }
    if let Some(snapshot) = workspace.as_mut() {
        // 已成功挂载：失效路径已在配置中剔除，仅作为内部清理日志保留，不回传前端。
        snapshot.stale_recent_paths.clear();
    }

    config.save(&config_file)?;

    let first_launch = is_first_launch && workspace.is_none();
    Ok(BootstrapResult {
        config,
        workspace,
        workspace_state,
        is_first_launch: first_launch,
    })
}

/// 挂载指定书库并记住它（对应 `select_or_create_workspace` / `switch_workspace`）。
pub fn mount_and_remember(
    app_data_dir: &Path,
    root: &Path,
) -> Result<(AppConfig, WorkspaceSnapshot, WorkspaceState)> {
    let mut config = AppConfig::load_or_init(&config_path(app_data_dir), default_device_label())?.0;
    let (mount, state) = mount_workspace(root)?;
    config.remember_workspace(root, current_time_ms());
    config.save(&config_path(app_data_dir))?;

    let snapshot = WorkspaceSnapshot {
        workspace_path: mount.workspace_path,
        books: list_books(root)?,
        total_word_count: mount.total_word_count,
        cleaned_temp_files: mount.cleaned_temp_files,
        stale_recent_paths: Vec::new(),
    };
    Ok((config, snapshot, state))
}

/// 读取某部作品的最新元数据（供工作台/书架联动刷新使用）。
pub fn read_book_meta(root: &Path, book_id: &str) -> Result<BookMeta> {
    let books = list_books(root)?;
    let target = books.iter().find(|b| b.book_id == book_id).ok_or_else(|| {
        crate::error::MewseError::workspace_not_found(format!("作品 {book_id} 不在书库中"))
    })?;
    BookMeta::load(
        &PathBuf::from(&target.folder_path)
            .join("_meta")
            .join("book.json"),
    )
}

/// 更新书库状态中的“上次打开作品”，用于下次冷启动恢复。
pub fn remember_opened_book(root: &Path, book_id: Option<&str>) -> Result<WorkspaceState> {
    let path = workspace_state_path(root);
    let mut state = WorkspaceState::load_or_default(&path)?;
    state.last_opened_book_id = book_id.map(|s| s.to_string());
    if let Some(id) = book_id {
        state
            .book_view_states
            .entry(id.to_string())
            .or_insert_with(BookViewState::default);
    }
    state.save(&path)?;
    Ok(state)
}

/// 读取书库状态（不存在时返回默认值）。
pub fn load_workspace_state(root: &Path) -> Result<WorkspaceState> {
    WorkspaceState::load_or_default(&workspace_state_path(root))
}

/// 校验 `.mewse/` 私有目录存在（挂载后由内核保证，这里提供显式检查）。
pub fn ensure_private_dir(root: &Path) -> Result<PathBuf> {
    let dir = mewse_dir(root);
    if !dir.is_dir() {
        std::fs::create_dir_all(&dir)
            .map_err(|e| crate::error::MewseError::internal_io(format!("创建 .mewse 失败：{e}")))?;
    }
    Ok(dir)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::library::{create_book, CreateBookInput};

    fn setup() -> (tempfile::TempDir, tempfile::TempDir) {
        (
            crate::test_support::tempdir(),
            crate::test_support::tempdir(),
        )
    }

    #[test]
    fn first_launch_reports_no_workspace() {
        let (app_data, _) = setup();
        let result = bootstrap(app_data.path()).unwrap();
        assert!(result.is_first_launch);
        assert!(result.workspace.is_none());
        assert!(app_data.path().join("app_config.json").is_file());
        assert!(result.config.device_id.starts_with("dev-"));
    }

    #[test]
    fn bootstrap_restores_last_workspace_with_books() {
        let (app_data, ws) = setup();
        mount_and_remember(app_data.path(), ws.path()).unwrap();
        create_book(
            ws.path(),
            CreateBookInput {
                title: "雾港来信".to_string(),
                author: String::new(),
                summary: String::new(),
                status: "serializing".to_string(),
                cover_preset: "tide".to_string(),
            },
            1,
        )
        .unwrap();

        let result = bootstrap(app_data.path()).unwrap();
        assert!(!result.is_first_launch);
        let snapshot = result.workspace.expect("应恢复上次书库");
        assert_eq!(snapshot.books.len(), 1);
        assert_eq!(snapshot.books[0].title, "雾港来信");
        assert!(result.workspace_state.is_some());
    }

    #[test]
    fn bootstrap_drops_stale_paths_and_falls_back_to_next_valid() {
        let (app_data, ws) = setup();
        mount_and_remember(app_data.path(), ws.path()).unwrap();

        // 人为把 lastWorkspacePath 指向不存在的目录，最近列表保留有效项。
        let config_file = config_path(app_data.path());
        let mut config = AppConfig::load(&config_file).unwrap().unwrap();
        config.last_workspace_path = Some("Z:/不存在的书库".to_string());
        config.save(&config_file).unwrap();

        let result = bootstrap(app_data.path()).unwrap();
        let snapshot = result.workspace.expect("应回落到最近有效书库");
        assert_eq!(snapshot.workspace_path, ws.path().display().to_string());
        assert!(snapshot.stale_recent_paths.is_empty());
        assert!(result
            .config
            .recent_workspaces
            .iter()
            .all(|w| w.path != "Z:/不存在的书库"));
    }

    #[test]
    fn remember_opened_book_persists_to_workspace_state() {
        let (app_data, ws) = setup();
        mount_and_remember(app_data.path(), ws.path()).unwrap();
        let state = remember_opened_book(ws.path(), Some("book-a1b2c3")).unwrap();
        assert_eq!(state.last_opened_book_id.as_deref(), Some("book-a1b2c3"));

        let reloaded = load_workspace_state(ws.path()).unwrap();
        assert_eq!(reloaded.last_opened_book_id.as_deref(), Some("book-a1b2c3"));
        assert!(reloaded.book_view_states.contains_key("book-a1b2c3"));
    }
}
