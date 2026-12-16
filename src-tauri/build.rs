//! Tauri 构建脚本：生成命令上下文、capabilities 与窗口图标资源。

fn main() {
    // 显式监听图标目录，避免仅替换 icons/ 资源时 Cargo 增量编译沿用旧的窗口图标。
    println!("cargo:rerun-if-changed=icons/icon.ico");
    println!("cargo:rerun-if-changed=icons/icon.png");
    println!("cargo:rerun-if-changed=icons/32x32.png");
    println!("cargo:rerun-if-changed=icons/128x128.png");
    println!("cargo:rerun-if-changed=icons/128x128@2x.png");
    println!("cargo:rerun-if-changed=icons/icon.icns");

    tauri_build::build()
}
