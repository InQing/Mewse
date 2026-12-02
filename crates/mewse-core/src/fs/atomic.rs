//! 原子写入五步协议与 Windows 云盘文件锁退避、作品目录安全重命名。
//!
//! 核心不变量：**任何失败路径都不得损坏或写空原文件**。

use std::fs::{self, File, OpenOptions};
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::thread::sleep;
use std::time::Duration;

use uuid::Uuid;

use crate::error::{io_err, is_lock_contention, MewseError, Result};

/// 临时文件后缀（架构 §5.1）。启动自愈时据此清扫残留。
pub const TMP_SUFFIX: &str = ".mewse.tmp";

/// Windows 文件锁指数退避序列：50ms → 100ms → 200ms → 400ms，共 4 次重试。
const RETRY_BACKOFF_MS: [u64; 4] = [50, 100, 200, 400];

/// 除 `.mewse.tmp` 之外，全部可能由遍历器看到的临时/中转文件名特征。
const TMP_MARKERS: [&str; 3] = [TMP_SUFFIX, ".tmp", ".mewse_swap_"];

/// 生成与目标同目录的隐藏临时文件名，保证 `rename` 处于同一文件系统分区。
pub fn tmp_path_for(target: &Path) -> PathBuf {
    let parent = target.parent().unwrap_or_else(|| Path::new("."));
    let file_name = target
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "mewse".to_string());
    parent.join(format!(
        ".{file_name}.{}{}",
        Uuid::new_v4().simple(),
        TMP_SUFFIX
    ))
}

/// 判断文件名是否属于内核自身的临时产物（`.mewse.tmp` / `.tmp` / 两段式中转名）。
pub fn is_temp_artifact(path: &Path) -> bool {
    let Some(name) = path.file_name().map(|n| n.to_string_lossy().to_string()) else {
        return false;
    };
    TMP_MARKERS.iter().any(|marker| name.contains(marker))
}

/// 原子写入：`.tmp` → 写入 → `sync_all` → 退避重试 `rename`；最终失败时清理临时文件，
/// 并以 [`MewseError::FileLocked`] 报告，绝不改动原文件。
pub fn atomic_write(path: &Path, bytes: &[u8]) -> Result<()> {
    let parent = path
        .parent()
        .ok_or_else(|| MewseError::invalid_file_name("写入目标缺少父目录"))?;
    if !parent.as_os_str().is_empty() && !parent.exists() {
        fs::create_dir_all(parent).map_err(|e| io_err("创建目标父目录失败", &e))?;
    }

    let tmp = tmp_path_for(path);
    let write_result = (|| -> io::Result<()> {
        let mut file: File = OpenOptions::new()
            .write(true)
            .create(true)
            .truncate(true)
            .open(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
        drop(file);
        Ok(())
    })();

    if let Err(err) = write_result {
        let _ = fs::remove_file(&tmp);
        return Err(if is_lock_contention(&err) {
            MewseError::file_locked(path, format!("临时文件写入受阻：{err}"))
        } else {
            io_err("写入临时文件失败", &err)
        });
    }

    match replace_with_retry(&tmp, path) {
        Ok(()) => Ok(()),
        Err(err) => {
            let _ = fs::remove_file(&tmp);
            Err(if is_lock_contention(&err) {
                MewseError::file_locked(path, format!("目标文件被占用，重试后仍无法替换：{err}"))
            } else {
                io_err("原子替换目标文件失败", &err)
            })
        }
    }
}

fn replace_with_retry(tmp: &Path, target: &Path) -> io::Result<()> {
    let mut last_err = match fs::rename(tmp, target) {
        Ok(()) => return Ok(()),
        Err(err) => err,
    };
    for backoff in RETRY_BACKOFF_MS {
        if !is_lock_contention(&last_err) {
            break;
        }
        sleep(Duration::from_millis(backoff));
        match fs::rename(tmp, target) {
            Ok(()) => return Ok(()),
            Err(err) => last_err = err,
        }
    }
    Err(last_err)
}

/// 目录级安全重命名：两层回退，尽最大努力不留半成品。
///
/// 1. 直接 `rename`；
/// 2. 跨卷/被占用时退化为“先复制到同级临时目录 → 再尝试一次 `rename` → 失败则删除临时副本并报错”。
///
/// 目标已存在时返回 [`MewseError::NameConflict`]，由上层做 UI 提示或重名后缀处理。
pub fn rename_path_robust(from: &Path, to: &Path) -> Result<()> {
    if from == to {
        return Ok(());
    }
    if to.exists() {
        return Err(MewseError::name_conflict(to.display().to_string()));
    }
    match fs::rename(from, to) {
        Ok(()) => return Ok(()),
        Err(err) if err.kind() == io::ErrorKind::NotFound => {
            return Err(MewseError::workspace_not_found(from))
        }
        Err(err) if !is_lock_contention(&err) && err.raw_os_error() != Some(17) => {
            // 17 = EXDEV（跨设备）；其余非锁错误直接上报
            return Err(io_err("重命名失败", &err));
        }
        Err(_) => {}
    }

    // 回退路径：复制到同级临时目录，再替换。
    let parent = to
        .parent()
        .ok_or_else(|| MewseError::invalid_file_name("目标缺少父目录"))?;
    let staging = parent.join(format!(
        ".{}{}.mewse_swap_stage",
        Uuid::new_v4().simple(),
        ""
    ));
    copy_dir_recursive(from, &staging)?;
    match replace_with_retry(&staging, to) {
        Ok(()) => {
            let _ = fs::remove_dir_all(from);
            Ok(())
        }
        Err(err) => {
            let _ = fs::remove_dir_all(&staging);
            Err(if is_lock_contention(&err) {
                MewseError::file_locked(to, format!("目录重命名重试后仍被占用：{err}"))
            } else {
                io_err("目录替换失败", &err)
            })
        }
    }
}

fn copy_dir_recursive(from: &Path, to: &Path) -> Result<()> {
    fs::create_dir_all(to).map_err(|e| io_err("创建临时目录失败", &e))?;
    let entries = fs::read_dir(from).map_err(|e| io_err("读取待复制目录失败", &e))?;
    for entry in entries {
        let entry = entry.map_err(|e| io_err("遍历待复制目录失败", &e))?;
        let from_child = entry.path();
        let to_child = to.join(entry.file_name());
        let meta = entry
            .metadata()
            .map_err(|e| io_err("读取源文件元数据失败", &e))?;
        if meta.is_dir() {
            copy_dir_recursive(&from_child, &to_child)?;
        } else {
            fs::copy(&from_child, &to_child).map_err(|e| io_err("复制文件失败", &e))?;
        }
    }
    Ok(())
}

/// 临时文件保护窗口：最近 60 秒内改动过的临时产物视为「可能仍在使用」，不予清理。
///
/// `atomic_write` 的写入到 `rename` 之间通常只有毫秒级间隔，但当书库位于云盘同步目录、
/// 磁盘繁忙或存在多个 Mewse 实例时，该间隔可能被拉长。若此时另一个挂载流程执行全量清扫，
/// 就会删掉对方尚未 `rename` 的临时文件，导致其 `rename` 报 os error 2（文件不存在）。
/// 保留保护窗口可让清理只处理真正残留的历史产物，而不干扰在途写入。
pub const TEMP_CLEANUP_GUARD: Duration = Duration::from_secs(60);

/// 启动自愈：递归清除目录内残留的临时产物，返回清理数量。
///
/// 仅清理「最后修改时间早于 [`TEMP_CLEANUP_GUARD`]」的临时文件；无法读取元数据的条目
/// 保守跳过，避免误删在途写入。目录不存在时视为无需清理。
pub fn cleanup_temp_artifacts(root: &Path) -> Result<usize> {
    cleanup_temp_artifacts_with_guard(root, TEMP_CLEANUP_GUARD)
}

/// 带自定义保护窗口的清理入口（测试与特殊场景使用）。
///
/// `guard` 为零时退化为「无条件清理全部临时产物」，仅供测试构造确定时序。
pub fn cleanup_temp_artifacts_with_guard(root: &Path, guard: Duration) -> Result<usize> {
    if !root.exists() {
        return Ok(0);
    }
    let now = std::time::SystemTime::now();
    let mut removed = 0usize;
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let entries = match fs::read_dir(&dir) {
            Ok(entries) => entries,
            Err(_) => continue,
        };
        for entry in entries.flatten() {
            let path = entry.path();
            let is_dir = entry.file_type().map(|t| t.is_dir()).unwrap_or(false);
            if is_dir {
                stack.push(path);
            } else if is_temp_artifact(&path)
                && is_stale_temp(&entry, now, guard)
                && fs::remove_file(&path).is_ok()
            {
                removed += 1;
            }
        }
    }
    Ok(removed)
}

/// 判断临时文件是否已越过保护窗口（足够“陈旧”才可安全删除）。
///
/// 元数据缺失或时间戳异常（时钟回拨、未来时间）一律视为受保护。
fn is_stale_temp(entry: &fs::DirEntry, now: std::time::SystemTime, guard: Duration) -> bool {
    if guard.is_zero() {
        return true;
    }
    let Ok(modified) = entry.metadata().and_then(|m| m.modified()) else {
        return false;
    };
    match now.duration_since(modified) {
        Ok(age) => age >= guard,
        // 修改时间晚于当前时间：时钟不可靠，保守保留。
        Err(_) => false,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn atomic_write_creates_parent_dirs() {
        let dir = crate::test_support::tempdir();
        let target = dir.path().join("a/b/c.json");
        atomic_write(&target, b"{\"x\":1}").unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"{\"x\":1}");
    }

    #[test]
    fn atomic_write_replaces_existing_content() {
        let dir = crate::test_support::tempdir();
        let target = dir.path().join("note.txt");
        atomic_write(&target, "第一版".as_bytes()).unwrap();
        atomic_write(&target, "第二版".as_bytes()).unwrap();
        assert_eq!(fs::read_to_string(&target).unwrap(), "第二版");
    }

    #[test]
    fn atomic_write_failure_keeps_original_intact() {
        let dir = crate::test_support::tempdir();
        let target = dir.path().join("note.txt");
        atomic_write(&target, "原始内容".as_bytes()).unwrap();

        // 用同名目录占位触发 rename 失败：模拟“无法替换”，验证原文件不被破坏。
        let blocker = dir.path().join("blocked.txt");
        fs::create_dir_all(blocker.join("child")).unwrap();
        let err = atomic_write(&blocker, b"x");
        assert!(err.is_err());

        assert_eq!(fs::read_to_string(&target).unwrap(), "原始内容");
        let leftovers: Vec<_> = fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter(|e| is_temp_artifact(&e.path()))
            .collect();
        assert!(leftovers.is_empty(), "失败后必须清理临时文件");
    }

    #[test]
    fn tmp_paths_stay_in_same_directory() {
        let dir = crate::test_support::tempdir();
        let target = dir.path().join("book.json");
        let tmp = tmp_path_for(&target);
        assert_eq!(tmp.parent().unwrap(), target.parent().unwrap());
        assert!(is_temp_artifact(&tmp));
        assert!(!is_temp_artifact(&target));
    }

    #[test]
    fn cleanup_removes_only_temp_artifacts() {
        let dir = crate::test_support::tempdir();
        let nested = dir.path().join("vol/01");
        fs::create_dir_all(&nested).unwrap();
        fs::write(nested.join(".001_第一章.txt.deadbeef.mewse.tmp"), b"x").unwrap();
        fs::write(nested.join("001_第一章.txt"), "正文".as_bytes()).unwrap();
        // 零保护窗口：模拟这些临时文件已是历史残留。
        let removed = cleanup_temp_artifacts_with_guard(dir.path(), Duration::ZERO).unwrap();
        assert_eq!(removed, 1);
        assert!(nested.join("001_第一章.txt").exists());
    }

    #[test]
    fn cleanup_keeps_fresh_temp_files_within_guard_window() {
        // 回归护栏：刚写好的临时文件可能属于另一个线程/实例的在途写入，绝不能被清扫。
        // 这正是「原子替换目标文件失败 os error 2」的触发路径。
        let dir = crate::test_support::tempdir();
        let nested = dir.path().join("vol/01");
        fs::create_dir_all(&nested).unwrap();
        let fresh = nested.join(".001_第一章.txt.fresh0001.mewse.tmp");
        fs::write(&fresh, b"in-flight").unwrap();

        let removed = cleanup_temp_artifacts(dir.path()).unwrap();
        assert_eq!(removed, 0, "保护窗口内的临时文件不得被删除");
        assert!(fresh.exists(), "在途写入的临时文件必须保留");
    }

    #[test]
    fn cleanup_removes_temp_files_older_than_guard_window() {
        let dir = crate::test_support::tempdir();
        let nested = dir.path().join("vol/01");
        fs::create_dir_all(&nested).unwrap();
        let stale = nested.join(".001_第一章.txt.stale001.mewse.tmp");
        fs::write(&stale, b"leftover").unwrap();

        // 零窗口等价于「该文件已足够陈旧」，用于验证超龄文件仍会被清理。
        let removed = cleanup_temp_artifacts_with_guard(dir.path(), Duration::ZERO).unwrap();
        assert_eq!(removed, 1);
        assert!(!stale.exists());
    }

    #[test]
    fn cleanup_guard_window_matches_expected_boundaries() {
        // 保护窗口必须明确大于「写入→rename」的正常耗时，又不能过长导致残留长期堆积。
        assert_eq!(TEMP_CLEANUP_GUARD, Duration::from_secs(60));
        assert!(!TEMP_CLEANUP_GUARD.is_zero());
    }

    #[test]
    fn rename_directory_roundtrip() {
        let dir = crate::test_support::tempdir();
        let from = dir.path().join("01_旧卷");
        fs::create_dir_all(from.join("sub")).unwrap();
        fs::write(from.join("sub/a.txt"), b"a").unwrap();
        let to = dir.path().join("01_新卷");
        rename_path_robust(&from, &to).unwrap();
        assert!(!from.exists());
        assert!(to.join("sub/a.txt").exists());
    }

    #[test]
    fn rename_to_existing_target_is_conflict() {
        let dir = crate::test_support::tempdir();
        let from = dir.path().join("01_甲");
        let to = dir.path().join("01_乙");
        fs::create_dir_all(&from).unwrap();
        fs::create_dir_all(&to).unwrap();
        let err = rename_path_robust(&from, &to).unwrap_err();
        assert!(matches!(err, MewseError::NameConflict { .. }));
    }
}
