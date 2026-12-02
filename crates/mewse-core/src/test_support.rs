//! 测试专用：在工作区内创建临时目录。
//!
//! 不使用系统 `TEMP`（在受限沙箱下可能不可写），而是落到 `target/test-tmp/`，
//! 既跟随 `cargo clean` 清理，也不污染仓库。

use std::path::PathBuf;
use std::time::{Duration, SystemTime};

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

/// 把文件/目录的修改时间回拨 `age`，用于构造“历史残留”场景。
///
/// 清理逻辑带有保护窗口（`TEMP_CLEANUP_GUARD`），刚创建的文件会被视为在途写入；
/// 需要验证“残留会被清掉”时，必须先把时间戳回拨到窗口之外。
pub fn age_file(path: &std::path::Path, age: Duration) {
    let modified = SystemTime::now().checked_sub(age).expect("回拨时间越界");
    let file = std::fs::OpenOptions::new()
        .write(true)
        .open(path)
        .expect("打开待回拨文件失败");
    file.set_modified(modified).expect("设置修改时间失败");
}
