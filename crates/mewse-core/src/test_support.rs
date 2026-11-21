//! 测试专用：在工作区内创建临时目录。
//!
//! 不使用系统 `TEMP`（在受限沙箱下可能不可写），而是落到 `target/test-tmp/`，
//! 既跟随 `cargo clean` 清理，也不污染仓库。

use std::path::{Path, PathBuf};

use tempfile::TempDir;

/// 测试临时目录根：`<workspace>/target/test-tmp`。
fn root() -> PathBuf {
    let mut dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    dir.pop(); // crates/
    dir.pop(); // 仓库根
    dir.join("target").join("test-tmp")
}

/// 创建一个随作用域销毁的临时目录。
pub fn tempdir() -> TempDir {
    let root = root();
    std::fs::create_dir_all(&root).expect("创建测试临时目录根失败");
    TempDir::new_in(root).expect("创建测试临时目录失败")
}

/// 创建临时目录并返回其路径（不自动清理，供需要跨断言使用的场景）。
pub fn tempdir_path() -> (TempDir, &'static str) {
    (tempdir(), "")
}

#[allow(dead_code)]
fn _unused(_: &Path) {}
