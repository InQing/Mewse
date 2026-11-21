//! Mewse 桌面端入口。

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    mewse_app::run();
}
