//! Tauri 桌面壳：薄封装层，仅装配 `AppState` 并转发 IPC。

pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .run(tauri::generate_context!())
        .expect("启动 Mewse 主窗口失败");
}
