//! 内部写入锁（Echo Suppression）：过滤软件自身写盘 / 重命名 / 软删除引发的 File Watcher 自激回声。
//!
//! 工作机制（架构 §5.1 / §5.3）：
//! - 任何内部写盘在 `atomic_write` 落盘前向 [`EchoGuard`] 登记目标路径与内容 `SHA-256` 指纹；
//! - 重命名、拖拽重排、软删除与恢复则登记涉及的路径操作记录（`content_hash = None`）；
//! - File Watcher 收到系统事件后先查询 [`EchoGuard::should_ignore`]：
//!   仅当仍处于窗口期内且（为路径级操作或磁盘实际字节哈希与登记一致）才判定为自激回声；
//!   若外部程序在窗口内紧接着写入了不同内容，哈希不匹配会放行，绝不漏报真实外部修改。

use std::collections::HashMap;
use std::path::{Component, Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// 默认回声抑制窗口（1500ms，架构 §5.1）。
pub const DEFAULT_ECHO_WINDOW: Duration = Duration::from_millis(1500);

#[derive(Debug, Clone)]
struct EchoEntry {
    /// `Some(hash)` 表示内容写入；`None` 表示结构性路径操作（重命名/创建/移动/删除）。
    content_hash: Option<String>,
    expires_at: Instant,
}

/// 线程安全的内部写入回声过滤器。
#[derive(Debug)]
pub struct EchoGuard {
    window: Duration,
    entries: Mutex<HashMap<PathBuf, EchoEntry>>,
}

impl Default for EchoGuard {
    fn default() -> Self {
        Self::new()
    }
}

impl EchoGuard {
    /// 创建使用默认窗口（1500ms）的回声过滤器。
    pub fn new() -> Self {
        Self::with_window(DEFAULT_ECHO_WINDOW)
    }

    /// 创建指定窗口时长的回声过滤器（便于单测确定性验证过期边界）。
    pub fn with_window(window: Duration) -> Self {
        Self {
            window,
            entries: Mutex::new(HashMap::new()),
        }
    }

    /// 登记一次文件内容写入（附带磁盘字节的 `SHA-256` 指纹）。
    pub fn record_write(&self, path: &Path, content_hash: impl Into<String>) {
        self.insert_entry(path, Some(content_hash.into()), self.window);
    }

    /// 登记一次结构性路径操作（新建、重命名、两段式移动、软删除、恢复等）。
    pub fn record_path_op(&self, path: &Path) {
        self.insert_entry(path, None, self.window);
    }

    /// 批量登记多个路径操作（如两段式拖拽重排）。
    pub fn record_path_ops<I, P>(&self, paths: I)
    where
        I: IntoIterator<Item = P>,
        P: AsRef<Path>,
    {
        let expires_at = Instant::now() + self.window;
        let mut guard = self
            .entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        Self::prune_locked(&mut guard, Instant::now());
        for path in paths {
            let key = normalize_watch_path(path.as_ref());
            guard.insert(
                key,
                EchoEntry {
                    content_hash: None,
                    expires_at,
                },
            );
        }
    }

    /// 查询某路径的磁盘事件是否属于软件自身的回声。
    ///
    /// - `disk_raw_hash` 为当前磁盘原始字节的 `SHA-256`（文件已删除或目录时传 `None`）。
    /// - 若登记了 `Some(expected_hash)` 且传入 `Some(actual_hash)`：仅当两哈希相等时判定为回声；
    /// - 若登记为路径级操作（`None`）：在窗口期内一律判定为回声。
    pub fn should_ignore(&self, path: &Path, disk_raw_hash: Option<&str>) -> bool {
        let now = Instant::now();
        let key = normalize_watch_path(path);
        let mut guard = self
            .entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        Self::prune_locked(&mut guard, now);

        let Some(entry) = guard.get(&key) else {
            return false;
        };
        if entry.expires_at <= now {
            guard.remove(&key);
            return false;
        }
        match (&entry.content_hash, disk_raw_hash) {
            (Some(expected), Some(actual)) => expected == actual,
            (Some(_), None) => false,
            (None, _) => true,
        }
    }

    /// 返回当前仍在窗口期内的记录数（调试与测试辅助）。
    pub fn active_len(&self) -> usize {
        let now = Instant::now();
        let mut guard = self
            .entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        Self::prune_locked(&mut guard, now);
        guard.len()
    }

    fn insert_entry(&self, path: &Path, content_hash: Option<String>, ttl: Duration) {
        let now = Instant::now();
        let key = normalize_watch_path(path);
        let mut guard = self
            .entries
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        Self::prune_locked(&mut guard, now);
        guard.insert(
            key,
            EchoEntry {
                content_hash,
                expires_at: now + ttl,
            },
        );
    }

    fn prune_locked(map: &mut HashMap<PathBuf, EchoEntry>, now: Instant) {
        map.retain(|_, entry| entry.expires_at > now);
    }
}

/// 统一规范化被监听路径，兼容 Windows `\\?\` UNC 前缀、`.`/`..` 与大小写差异。
pub fn normalize_watch_path(path: &Path) -> PathBuf {
    let raw = path.to_string_lossy();
    let stripped = if cfg!(windows) {
        raw.strip_prefix(r"\\?\").unwrap_or(&raw)
    } else {
        raw.as_ref()
    };
    let mut cleaned = PathBuf::new();
    for comp in Path::new(stripped).components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                cleaned.pop();
            }
            other => cleaned.push(other.as_os_str()),
        }
    }
    if cfg!(windows) {
        PathBuf::from(cleaned.to_string_lossy().to_lowercase())
    } else {
        cleaned
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn write_echo_matches_same_hash_and_rejects_different_hash() {
        let guard = EchoGuard::with_window(Duration::from_secs(5));
        let path = Path::new("D:/Library/Book/01_第一卷/001_第一章.txt");
        guard.record_write(path, "sha256:aaa");

        // Windows 下大小写与反斜杠不敏感，仍命中同一路径。
        let notify_path = Path::new(r"\\?\d:\library\book\01_第一卷\001_第一章.txt");
        assert!(guard.should_ignore(notify_path, Some("sha256:aaa")));
        assert!(
            !guard.should_ignore(notify_path, Some("sha256:bbb")),
            "外部随后写入了不同内容，绝不能当成回声吞掉"
        );
        assert!(
            !guard.should_ignore(notify_path, None),
            "文件被外部删除时不能误判为写入回声"
        );
    }

    #[test]
    fn path_op_suppresses_within_window_then_expires() {
        let guard = EchoGuard::with_window(Duration::from_millis(30));
        let path = Path::new("D:/Library/Book/01_第一卷/001_第一章.txt");
        guard.record_path_op(path);
        assert!(guard.should_ignore(path, None));
        std::thread::sleep(Duration::from_millis(50));
        assert!(!guard.should_ignore(path, None));
        assert_eq!(guard.active_len(), 0);
    }
}
