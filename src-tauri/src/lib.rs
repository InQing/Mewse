//! Tauri 桌面壳：薄封装层，仅装配 [`AppState`] 与转发 IPC 命令。

mod ipc;
mod workbench;

use std::path::PathBuf;
use std::sync::Mutex;

use mewse_core::config::app::{config_path, AppConfig, CONFIG_SCHEMA_VERSION};
use tauri::Manager;

/// 应用标识（与 `tauri.conf.json` 的 `identifier` 保持一致）。
const APP_IDENTIFIER: &str = "com.mewse.app";

/// 解析 AppData 配置目录。
///
/// 优先使用 `MEWSE_APP_DATA_DIR` 覆盖（便于开发与便携部署），
/// 否则按平台惯例推导（Windows `%APPDATA%\com.mewse.app`）。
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

/// 应用级共享状态：AppData 目录与内存中的最新配置快照。
///
/// 配置真源始终是磁盘上的 `app_config.json`；这里只做读取缓存，写盘成功后回填，
/// 避免前端连续操作时反复读盘。
pub struct AppState {
    app_data_dir: PathBuf,
    config: Mutex<AppConfig>,
}

impl AppState {
    pub fn new(app_data_dir: PathBuf, config: AppConfig) -> Self {
        Self {
            app_data_dir,
            config: Mutex::new(config),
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
}

/// 桌面入口：装配状态、注册命令并启动窗口。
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
