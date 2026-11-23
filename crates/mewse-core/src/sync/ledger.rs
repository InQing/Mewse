//! Level 2 同步账本：`.mewse/sync_baseline.json` 与 `.mewse/sync_queue.json`。
//!
//! - `sync_baseline.json` 记录每份文件上次双端一致时的 `docId`、`SHA-256`、`size` 与双端 `mtime`，
//!   支撑三向比对与百章级重排移动识别；
//! - `sync_queue.json` 持久化 `PendingSet`（待推送相对路径集合）、软件内合法删除标记以及最近 50 条同步日志；
//!   文件损坏时可安全重建，绝不阻塞本地写作。

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::config::workspace::{mewse_dir, SYNC_BASELINE_FILE, SYNC_QUEUE_FILE};
use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::atomic_write;

pub const SYNC_LEDGER_SCHEMA_VERSION: u32 = 1;
pub const MAX_SYNC_LOGS: usize = 50;

fn default_schema_version() -> u32 {
    SYNC_LEDGER_SCHEMA_VERSION
}

/// 基线账本中的单条文件记录。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BaselineEntry {
    #[serde(default)]
    pub doc_id: Option<String>,
    #[serde(default)]
    pub book_id: Option<String>,
    pub content_hash: String,
    pub size: u64,
    pub local_mtime_ms: i64,
    pub cloud_mtime_ms: i64,
}

/// `.mewse/sync_baseline.json`（仅本机有效，永不参与同步）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncBaseline {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub last_synced_at: Option<i64>,
    #[serde(default)]
    pub entries: BTreeMap<String, BaselineEntry>,
}

impl Default for SyncBaseline {
    fn default() -> Self {
        Self {
            schema_version: SYNC_LEDGER_SCHEMA_VERSION,
            last_synced_at: None,
            entries: BTreeMap::new(),
        }
    }
}

impl SyncBaseline {
    pub fn path_for(workspace_root: &Path) -> PathBuf {
        mewse_dir(workspace_root).join(SYNC_BASELINE_FILE)
    }

    /// 读取基线账本；缺失或损坏时自动备份损坏件并重建空基线。
    pub fn load_or_default(path: &Path) -> Result<Self> {
        if !path.exists() {
            return Ok(Self::default());
        }
        let bytes = std::fs::read(path).map_err(|e| io_err("读取同步基线失败", &e))?;
        if bytes.iter().all(|b| b.is_ascii_whitespace()) {
            return Ok(Self::default());
        }
        match serde_json::from_slice::<Self>(&bytes) {
            Ok(baseline) => Ok(baseline),
            Err(_) => {
                let backup = path.with_extension("corrupt.json");
                let _ = std::fs::rename(path, backup);
                Ok(Self::default())
            }
        }
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|e| MewseError::internal_io(format!("序列化同步基线失败：{e}")))?;
        atomic_write(path, &bytes)
    }

    pub fn find_by_doc_id(&self, doc_id: &str) -> Option<(String, BaselineEntry)> {
        self.entries
            .iter()
            .find(|(_, entry)| entry.doc_id.as_deref() == Some(doc_id))
            .map(|(path, entry)| (path.clone(), entry.clone()))
    }

    pub fn remove_book_prefix(&mut self, book_folder: &str) {
        let prefix = format!("{book_folder}/");
        self.entries.retain(|rel, _| !rel.starts_with(&prefix));
    }
}

/// 同步日志级别。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncLogLevel {
    Info,
    Success,
    Warning,
    Error,
}

/// 近期同步日志条目（最多保留 50 条）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncLogEntry {
    pub timestamp_ms: i64,
    pub level: SyncLogLevel,
    pub message: String,
}

/// `.mewse/sync_queue.json`：本地待推送队列（`PendingSet`）、合法删除标记与近期日志。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SyncQueue {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub pending_paths: BTreeSet<String>,
    /// 本机软件内主动软删除/彻底删除/移出书架产生的路径移除记录（区别于外部意外缺失）。
    #[serde(default)]
    pub intentional_deletes: BTreeSet<String>,
    #[serde(default)]
    pub intentional_deleted_doc_ids: BTreeSet<String>,
    #[serde(default)]
    pub intentional_deleted_books: BTreeSet<String>,
    #[serde(default)]
    pub logs: Vec<SyncLogEntry>,
}

impl Default for SyncQueue {
    fn default() -> Self {
        Self {
            schema_version: SYNC_LEDGER_SCHEMA_VERSION,
            pending_paths: BTreeSet::new(),
            intentional_deletes: BTreeSet::new(),
            intentional_deleted_doc_ids: BTreeSet::new(),
            intentional_deleted_books: BTreeSet::new(),
            logs: Vec::new(),
        }
    }
}

impl SyncQueue {
    pub fn path_for(workspace_root: &Path) -> PathBuf {
        mewse_dir(workspace_root).join(SYNC_QUEUE_FILE)
    }

    pub fn load_or_default(path: &Path) -> Result<Self> {
        if !path.exists() {
            return Ok(Self::default());
        }
        let bytes = std::fs::read(path).map_err(|e| io_err("读取同步队列失败", &e))?;
        if bytes.iter().all(|b| b.is_ascii_whitespace()) {
            return Ok(Self::default());
        }
        match serde_json::from_slice::<Self>(&bytes) {
            Ok(queue) => Ok(queue),
            Err(_) => {
                let backup = path.with_extension("corrupt.json");
                let _ = std::fs::rename(path, backup);
                Ok(Self::default())
            }
        }
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|e| MewseError::internal_io(format!("序列化同步队列失败：{e}")))?;
        atomic_write(path, &bytes)
    }

    pub fn enqueue_path(&mut self, rel_path: impl Into<String>) {
        let rel = rel_path.into().replace('\\', "/");
        if !rel.is_empty() {
            self.intentional_deletes.remove(&rel);
            self.pending_paths.insert(rel);
        }
    }

    pub fn enqueue_paths<I, S>(&mut self, paths: I)
    where
        I: IntoIterator<Item = S>,
        S: Into<String>,
    {
        for p in paths {
            self.enqueue_path(p);
        }
    }

    pub fn mark_intentional_delete(&mut self, rel_path: impl Into<String>, doc_id: Option<&str>) {
        let rel = rel_path.into().replace('\\', "/");
        if !rel.is_empty() {
            self.pending_paths.remove(&rel);
            self.intentional_deletes.insert(rel);
        }
        if let Some(id) = doc_id {
            self.intentional_deleted_doc_ids.insert(id.to_string());
        }
    }

    pub fn mark_intentional_book_delete(&mut self, book_id: &str, book_folder: &str) {
        self.intentional_deleted_books.insert(book_id.to_string());
        let prefix = format!("{book_folder}/");
        self.pending_paths.retain(|p| !p.starts_with(&prefix));
        self.intentional_deletes.retain(|p| !p.starts_with(&prefix));
    }

    pub fn push_log(&mut self, timestamp_ms: i64, level: SyncLogLevel, message: impl Into<String>) {
        let msg = message.into();
        if let Some(first) = self.logs.first() {
            if first.message == msg && (timestamp_ms - first.timestamp_ms).abs() < 2000 {
                return;
            }
        }
        self.logs.insert(
            0,
            SyncLogEntry {
                timestamp_ms,
                level,
                message: msg,
            },
        );
        self.logs.truncate(MAX_SYNC_LOGS);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn corrupt_ledger_recovers_cleanly() {
        let dir = crate::test_support::tempdir();
        crate::config::workspace::ensure_mewse_dir(dir.path()).unwrap();
        let b_path = SyncBaseline::path_for(dir.path());
        std::fs::write(&b_path, b"{bad json").unwrap();
        let loaded = SyncBaseline::load_or_default(&b_path).unwrap();
        assert!(loaded.entries.is_empty());
        assert!(b_path.with_extension("corrupt.json").is_file());
    }

    #[test]
    fn queue_tracks_pending_and_caps_logs_at_fifty() {
        let mut q = SyncQueue::default();
        q.enqueue_path("雾港来信/01_第一卷/001_第一章.txt");
        assert_eq!(q.pending_paths.len(), 1);
        q.mark_intentional_delete("雾港来信/01_第一卷/001_第一章.txt", Some("doc-1"));
        assert!(q.pending_paths.is_empty());
        assert!(q.intentional_deleted_doc_ids.contains("doc-1"));

        for i in 0..60 {
            q.push_log(1000 + i * 3000, SyncLogLevel::Info, format!("log-{i}"));
        }
        assert_eq!(q.logs.len(), MAX_SYNC_LOGS);
        assert_eq!(q.logs[0].message, "log-59");
    }
}
