//! 配置层：Level 1 全局 `app_config.json` 与 Level 2 书库 `.mewse/workspace_state.json`。

pub mod app;
pub mod workspace;

pub use app::{
    config_path, default_device_label, new_device_id, AppConfig, PublishPreset, RecentWorkspace,
    Typography, WindowState, CONFIG_FILE_NAME, CONFIG_SCHEMA_VERSION, THEME_IDS,
};
pub use workspace::{
    ensure_mewse_dir, mewse_dir, workspace_state_path, BookViewState, DocCursor, SyncTargetConfig,
    WorkspaceState, MEWSE_DIR_NAME, WORKSPACE_STATE_FILE,
};
