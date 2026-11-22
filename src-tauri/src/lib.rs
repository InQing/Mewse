//! Tauri 桌面壳：薄封装层，仅装配 [`AppState`]、窗口关闭拦截守卫与转发 IPC 命令。

mod editor_ipc;
mod ipc;
mod snapshot_ipc;
mod workbench;

use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};

use mewse_core::config::app::{config_path, AppConfig, CONFIG_SCHEMA_VERSION};
use mewse_core::doc::SaveCoordinator;
use tauri::{Emitter, Manager};

/// 应用标识（与 `tauri.conf.json` 的 `identifier` 保持一致）。
const APP_IDENTIFIER: &str = "com.mewse.app";

/// 解析 AppData 配置目录。
///
/// 优先使用 `MEWSE_APP_DATA_DIR` 覆盖（便于开发与便携部署），
/// 否则按平台惯例推导（Windows `%APPDATA%\\com.mewse.app`）。
fn resolve_app_data_dir() -> PathBuf {
    if let Ok(custom) = std::env::var("MEWSE_APP_DATA_DIR") {
        if !custom.trim().is_empty() {
            return PathBuf::from(custom);
        }
    }
    if cfg!(windows) {
        if let Ok(roaming) = std::env::var("APPDATA") {
            return PathBuf::from(roaming).join(APP_IDENTIFIER);
        }
        if let Ok(local) = std::env::var("LOCALAPPDATA") {
            return PathBuf::from(local).join(APP_IDENTIFIER);
        }
    } else if cfg!(target_os = "macos") {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join(APP_IDENTIFIER);
        }
    } else if let Ok(config_home) = std::env::var("XDG_CONFIG_HOME") {
        return PathBuf::from(config_home).join(APP_IDENTIFIER);
    } else if let Ok(home) = std::env::var("HOME") {
        return PathBuf::from(home).join(".config").join(APP_IDENTIFIER);
    }
    PathBuf::from(".").join(APP_IDENTIFIER)
}

/// 应用级共享状态：AppData 目录、内存最新配置快照、文档串行保存协调器及窗口关闭守卫标志。
pub struct AppState {
    app_data_dir: PathBuf,
    config: Mutex<AppConfig>,
    save_coordinator: Arc<SaveCoordinator>,
    allow_close: AtomicBool,
}

impl AppState {
    pub fn new(app_data_dir: PathBuf, config: AppConfig) -> Self {
        Self {
            app_data_dir,
            config: Mutex::new(config),
            save_coordinator: Arc::new(SaveCoordinator::new()),
            allow_close: AtomicBool::new(false),
        }
    }

    pub fn app_data_dir(&self) -> PathBuf {
        self.app_data_dir.clone()
    }

    pub fn config_path(&self) -> PathBuf {
        config_path(&self.app_data_dir)
    }

    /// 读取配置快照；锁中毒时返回一份安全默认值而非 panic。
    pub fn config(&self) -> AppConfig {
        match self.config.lock() {
            Ok(guard) => guard.clone(),
            Err(_) => AppConfig::fresh(mewse_core::config::app::default_device_label()),
        }
    }

    pub fn set_config(&self, config: AppConfig) {
        if let Ok(mut guard) = self.config.lock() {
            *guard = config;
        }
    }

    pub fn save_coordinator(&self) -> Arc<SaveCoordinator> {
        self.save_coordinator.clone()
    }

    pub fn allow_window_close(&self) {
        self.allow_close.store(true, Ordering::SeqCst);
    }

    pub fn is_close_allowed(&self) -> bool {
        self.allow_close.load(Ordering::SeqCst)
    }
}

/// 桌面入口：装配状态、注册命令并挂载窗口关闭强刷盘守卫。
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .setup(|app| {
            let app_data_dir = resolve_app_data_dir();
            // 配置目录不可写时降级到当前工作目录，绝不因配置问题阻断启动。
            if std::fs::create_dir_all(&app_data_dir).is_err() {
                eprintln!(
                    "[mewse] 无法创建配置目录 {}，将使用工作目录",
                    app_data_dir.display()
                );
            }
            let (config, _created) = AppConfig::load_or_init(
                &config_path(&app_data_dir),
                mewse_core::config::app::default_device_label(),
            )
            .unwrap_or_else(|_| (AppConfig::fresh("Mewse"), true));
            app.manage(AppState::new(app_data_dir, config));
            Ok(())
        })
        .on_window_event(|window, event| {
            if window.label() != "main" {
                return;
            }
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                let state = window.state::<AppState>();
                if !state.is_close_allowed() {
                    api.prevent_close();
                    let _ = window.emit("app:close-requested", ());
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            ipc::bootstrap_app,
            ipc::select_or_create_workspace,
            ipc::switch_workspace,
            ipc::list_books_cmd,
            ipc::create_book_cmd,
            ipc::update_book_meta,
            ipc::delete_or_remove_book,
            ipc::get_app_config,
            ipc::update_theme,
            ipc::remember_opened_book_cmd,
            ipc::get_workspace_state,
            ipc::get_book_detail,
            ipc::probe_workspace_path,
            workbench::get_book_tree,
            workbench::create_volume_cmd,
            workbench::create_doc_node,
            workbench::rename_node,
            workbench::reorder_or_move_nodes,
            workbench::read_document_cmd,
            workbench::soft_delete_node,
            workbench::soft_delete_volume_cmd,
            workbench::list_trash_cmd,
            workbench::preview_trash_cmd,
            workbench::get_restore_guidance,
            workbench::restore_trash_item_cmd,
            workbench::purge_trash_items_cmd,
            workbench::empty_trash_cmd,
            workbench::preview_import_cmd,
            workbench::execute_import_cmd,
            workbench::get_book_meta,
            editor_ipc::save_document_cmd,
            editor_ipc::flush_all_dirty_documents,
            editor_ipc::confirm_app_close,
            editor_ipc::save_doc_cursor_cmd,
            editor_ipc::get_word_stats_summary_cmd,
            editor_ipc::update_typography_cmd,
            editor_ipc::update_publish_preset_cmd,
            editor_ipc::search_book_cmd,
            editor_ipc::export_chapter_to_file_cmd,
            editor_ipc::list_system_fonts_cmd,
            snapshot_ipc::list_snapshots_cmd,
            snapshot_ipc::create_snapshot_cmd,
            snapshot_ipc::read_snapshot_cmd,
            snapshot_ipc::diff_snapshot_cmd,
            snapshot_ipc::restore_snapshot_cmd,
            snapshot_ipc::maybe_auto_snapshot_cmd,
            snapshot_ipc::get_heatmap_cmd,
            snapshot_ipc::save_book_view_state_cmd,
        ])
        .run(tauri::generate_context!())
        .expect("启动 Mewse 主窗口失败");
}

/// 配置 Schema 版本一致性守卫：迁移逻辑接入前，版本不一致时明确报错而非静默错读。
pub fn assert_schema_version(config: &AppConfig) -> Result<(), String> {
    if config.schema_version == CONFIG_SCHEMA_VERSION {
        Ok(())
    } else {
        Err(format!(
            "配置 Schema 版本不匹配：期望 {CONFIG_SCHEMA_VERSION}，实际 {}",
            config.schema_version
        ))
    }
}

#[cfg(test)]
fn test_support_dir() -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("target/test-tmp/app-state")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn app_state_starts_with_fresh_config() {
        let dir = crate::test_support_dir();
        let config = AppConfig::fresh("测试机");
        let state = AppState::new(dir.clone(), config.clone());
        assert_eq!(state.config().device_id, config.device_id);
        assert_eq!(state.app_data_dir(), dir);
        assert!(!state.is_close_allowed());
        state.allow_window_close();
        assert!(state.is_close_allowed());
    }

    #[test]
    fn app_state_updates_config_snapshot() {
        let state = AppState::new(PathBuf::from("."), AppConfig::fresh("测试机"));
        let mut next = state.config();
        next.theme = "dark".to_string();
        state.set_config(next);
        assert_eq!(state.config().theme, "dark");
    }

    #[test]
    fn schema_guard_accepts_current_version() {
        assert!(assert_schema_version(&AppConfig::fresh("测试机")).is_ok());
        let mut stale = AppConfig::fresh("测试机");
        stale.schema_version = 999;
        assert!(assert_schema_version(&stale).is_err());
    }
}
