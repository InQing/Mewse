//! 核心文档读写、按 `docId` 串行保存协调器、退出强刷盘与光标记忆。
//!
//! 严格遵守三层分离原则（需求 FR-3.2 / FR-3.3 / 架构 §5.1）：
//! - 正文以纯净 `UTF-8`（无 BOM）字节流直接落盘，不写入标题首行、私有头或视觉缩进空格；
//! - 所有写盘经过 [`atomic_write`]，失败绝不破坏原文件；
//! - `SaveCoordinator` 保证同一 `docId` 写盘串行、同一 `bookId` 元数据写盘串行。

use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Mutex};

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

use crate::book::meta::DocNode;
use crate::book::tree::{BookTreeStore, NodeParent};
use crate::config::workspace::{workspace_state_path, BookViewState, DocCursor, WorkspaceState};
use crate::error::{MewseError, Result};
use crate::fs::atomic::atomic_write;
use crate::fs::echo_guard::EchoGuard;
use crate::fs::encoding::{decode_bytes, normalize_newlines};
use crate::stats::{count_text_words, today_date_key, DailyStats};

/// 计算文本内容的 `SHA-256` 哈希指纹（前缀 `sha256:`）。
pub fn content_sha256(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    let mut hex = String::with_capacity(7 + digest.len() * 2);
    hex.push_str("sha256:");
    for byte in digest {
        use std::fmt::Write;
        let _ = write!(&mut hex, "{byte:02x}");
    }
    hex
}

/// 读取文档进入编辑器时的完整载荷。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentReadPayload {
    pub doc_id: String,
    pub title: String,
    pub content: String,
    pub word_count: u64,
    pub cjk_count: u64,
    pub content_hash: String,
    pub today_net_delta: i64,
    pub book_total_words: u64,
    pub cursor: Option<DocCursor>,
    pub encoding: String,
}

/// 保存单篇文档入参。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDocumentInput {
    pub book_id: String,
    pub doc_id: String,
    pub content: String,
    #[serde(default)]
    pub expected_hash: Option<String>,
}

/// 保存单篇文档回执。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SaveDocumentResult {
    pub doc_id: String,
    pub saved_hash: String,
    pub saved_at: i64,
    pub word_count: u64,
    pub cjk_count: u64,
    pub today_doc_delta: i64,
    pub book_total_words: u64,
}

/// 单篇退出强刷盘失败条目。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlushFailure {
    pub book_id: String,
    pub doc_id: String,
    pub error: MewseError,
}

/// 窗口关闭强刷盘汇总结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FlushResult {
    pub succeeded: Vec<SaveDocumentResult>,
    pub failed: Vec<FlushFailure>,
    pub all_saved: bool,
}

/// 字数汇总快照（供状态栏明细卡片查询）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WordStatsSummary {
    pub doc_id: String,
    pub effective_words: u64,
    pub cjk_words: u64,
    pub today_doc_delta: i64,
    pub book_total_words: u64,
}

/// 按 `docId` 与 `bookId` 维护串行写盘互斥锁，防止并发保存写乱或覆盖元数据。
#[derive(Debug)]
pub struct SaveCoordinator {
    doc_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    book_locks: Mutex<HashMap<String, Arc<Mutex<()>>>>,
    echo_guard: Arc<EchoGuard>,
}

impl Default for SaveCoordinator {
    fn default() -> Self {
        Self {
            doc_locks: Mutex::new(HashMap::new()),
            book_locks: Mutex::new(HashMap::new()),
            echo_guard: Arc::new(EchoGuard::new()),
        }
    }
}

impl SaveCoordinator {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn with_echo_guard(echo_guard: Arc<EchoGuard>) -> Self {
        Self {
            doc_locks: Mutex::new(HashMap::new()),
            book_locks: Mutex::new(HashMap::new()),
            echo_guard,
        }
    }

    /// 共享的内部写入回声过滤器（供 File Watcher 与目录/回收站/同步模块复用）。
    pub fn echo_guard(&self) -> Arc<EchoGuard> {
        self.echo_guard.clone()
    }

    fn doc_lock(&self, doc_id: &str) -> Arc<Mutex<()>> {
        let mut map = self
            .doc_locks
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        map.entry(doc_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    fn book_lock(&self, book_id: &str) -> Arc<Mutex<()>> {
        let mut map = self
            .book_locks
            .lock()
            .unwrap_or_else(|poison| poison.into_inner());
        map.entry(book_id.to_string())
            .or_insert_with(|| Arc::new(Mutex::new(())))
            .clone()
    }

    /// 按 `docId` 与 `bookId` 加锁执行目录树节点操作（如重命名），防止与自动保存竞态。
    pub fn with_doc_and_book_lock<T>(
        &self,
        book_id: &str,
        doc_id: Option<&str>,
        f: impl FnOnce() -> Result<T>,
    ) -> Result<T> {
        let doc_guard = doc_id.map(|id| self.doc_lock(id));
        let _doc_lock = doc_guard
            .as_ref()
            .map(|g| g.lock().unwrap_or_else(|p| p.into_inner()));
        let book_guard = self.book_lock(book_id);
        let _book_lock = book_guard.lock().unwrap_or_else(|p| p.into_inner());
        f()
    }

    /// 读取文档正文供编辑器挂载，同时更新书库最近打开文档与恢复上次光标位置。
    pub fn read_document(
        &self,
        workspace_root: &Path,
        book_id: &str,
        doc_id: &str,
        now_ms: i64,
    ) -> Result<DocumentReadPayload> {
        self.read_document_with_date(workspace_root, book_id, doc_id, now_ms, &today_date_key())
    }

    /// 带注入日期键的读取方法，便于单测验证跨自然日统计。
    pub fn read_document_with_date(
        &self,
        workspace_root: &Path,
        book_id: &str,
        doc_id: &str,
        now_ms: i64,
        date_key: &str,
    ) -> Result<DocumentReadPayload> {
        let book_guard = self.book_lock(book_id);
        let _book_lock = book_guard.lock().unwrap_or_else(|p| p.into_inner());

        let mut store = BookTreeStore::open(workspace_root, book_id)?;
        let (parent, volume_id, node) = store.find_doc(doc_id).ok_or_else(|| {
            MewseError::workspace_not_found(format!("文档 {doc_id} 不在当前作品中"))
        })?;
        let path = store.doc_path(&node, parent, volume_id.as_deref())?;
        if !path.is_file() {
            self.echo_guard.record_write(&path, content_sha256(b""));
            atomic_write(&path, b"")?;
        }
        let raw_bytes = std::fs::read(&path)
            .map_err(|e| MewseError::internal_io(format!("读取章节正文失败：{e}")))?;
        let (decoded, encoding) = decode_bytes(&raw_bytes);
        let content = normalize_newlines(&decoded);
        let stats = count_text_words(&content);
        let content_hash = content_sha256(content.as_bytes());

        // 若磁盘与 book.json 登记字数不一致（外部工具改过或口径对齐校准），仅校准基准，不虚增当日净增。
        if node.word_count != stats.effective {
            if let Some(slot) = find_doc_mut(&mut store, doc_id) {
                slot.word_count = stats.effective;
                slot.counted_baseline = stats.effective;
            }
            store.save(now_ms)?;
        }

        let daily_stats = DailyStats::load_or_default(&store.layout.daily_stats_file())?;
        let today_net_delta = daily_stats.doc_today_net_delta_display(date_key, doc_id);
        let book_total_words = store.meta.total_word_count();

        let ws_path = workspace_state_path(workspace_root);
        let mut ws_state = WorkspaceState::load_or_default(&ws_path)?;
        ws_state.last_opened_book_id = Some(book_id.to_string());
        let view = ws_state
            .book_view_states
            .entry(book_id.to_string())
            .or_insert_with(BookViewState::default);
        view.last_opened_doc_id = Some(doc_id.to_string());
        let cursor = view.doc_cursors.get(doc_id).cloned();
        // 记忆更新失败不应阻断打开阅读，仅尽力落盘。
        let _ = ws_state.save(&ws_path);

        Ok(DocumentReadPayload {
            doc_id: node.doc_id,
            title: node.title,
            content,
            word_count: stats.effective,
            cjk_count: stats.cjk,
            content_hash,
            today_net_delta,
            book_total_words,
            cursor,
            encoding: encoding.to_string(),
        })
    }

    /// 原子保存单篇文档正文并按 `deviceId` 分桶结算今日净增字数。
    pub fn save_document(
        &self,
        workspace_root: &Path,
        device_id: &str,
        input: &SaveDocumentInput,
        now_ms: i64,
    ) -> Result<SaveDocumentResult> {
        self.save_document_with_date(workspace_root, device_id, input, now_ms, &today_date_key())
    }

    /// 带注入日期键的保存方法，便于单测验证跨自然日统计与增量结算。
    pub fn save_document_with_date(
        &self,
        workspace_root: &Path,
        device_id: &str,
        input: &SaveDocumentInput,
        now_ms: i64,
        date_key: &str,
    ) -> Result<SaveDocumentResult> {
        let doc_guard = self.doc_lock(&input.doc_id);
        let _doc_lock = doc_guard.lock().unwrap_or_else(|p| p.into_inner());

        let normalized = normalize_newlines(&input.content);
        let bytes = normalized.as_bytes();
        let saved_hash = content_sha256(bytes);

        // 先读取定位物理路径并原子写入 `.txt`（失败时直接返回错，绝不改 book.json）。
        let target_path = {
            let store = BookTreeStore::open(workspace_root, &input.book_id)?;
            let (parent, volume_id, node) = store.find_doc(&input.doc_id).ok_or_else(|| {
                MewseError::workspace_not_found(format!("文档 {} 不在当前作品中", input.doc_id))
            })?;
            store.doc_path(&node, parent, volume_id.as_deref())?
        };
        self.echo_guard.record_write(&target_path, &saved_hash);
        atomic_write(&target_path, bytes)?;

        // 正文写盘成功后，按 bookId 串行锁定并结算 book.json 与 daily_stats.json。
        let book_guard = self.book_lock(&input.book_id);
        let _book_lock = book_guard.lock().unwrap_or_else(|p| p.into_inner());

        let mut store = BookTreeStore::open(workspace_root, &input.book_id)?;
        let stats = count_text_words(&normalized);
        let delta: i64 = {
            let slot = find_doc_mut(&mut store, &input.doc_id).ok_or_else(|| {
                MewseError::workspace_not_found(format!("文档 {} 不在当前作品中", input.doc_id))
            })?;
            let diff = stats.effective as i64 - slot.counted_baseline as i64;
            slot.word_count = stats.effective;
            slot.counted_baseline = stats.effective;
            slot.updated_at = now_ms;
            diff
        };
        if let Some((NodeParent::Volume, Some(vol_id), _)) = store.find_doc(&input.doc_id) {
            if let Some(vol) = store
                .meta
                .volumes
                .iter_mut()
                .find(|v| v.volume_id == vol_id)
            {
                vol.updated_at = now_ms;
            }
        }
        store.save(now_ms)?;

        let daily_path = store.layout.daily_stats_file();
        let mut daily = DailyStats::load_or_default(&daily_path)?;
        if delta != 0 {
            daily.record_doc_delta(date_key, device_id, &input.doc_id, delta, now_ms);
            daily.save(&daily_path)?;
        }
        let today_doc_delta = daily.doc_today_net_delta_display(date_key, &input.doc_id);
        let book_total_words = store.meta.total_word_count();

        Ok(SaveDocumentResult {
            doc_id: input.doc_id.clone(),
            saved_hash,
            saved_at: now_ms,
            word_count: stats.effective,
            cjk_count: stats.cjk,
            today_doc_delta,
            book_total_words,
        })
    }

    /// 窗口关闭强刷盘：依次保存所有未落盘文档，返回逐篇结果。
    pub fn flush_all_dirty_documents(
        &self,
        workspace_root: &Path,
        device_id: &str,
        items: &[SaveDocumentInput],
        now_ms: i64,
    ) -> FlushResult {
        let date_key = today_date_key();
        let mut succeeded = Vec::new();
        let mut failed = Vec::new();
        for item in items {
            match self.save_document_with_date(workspace_root, device_id, item, now_ms, &date_key) {
                Ok(res) => succeeded.push(res),
                Err(error) => failed.push(FlushFailure {
                    book_id: item.book_id.clone(),
                    doc_id: item.doc_id.clone(),
                    error,
                }),
            }
        }
        FlushResult {
            all_saved: failed.is_empty(),
            succeeded,
            failed,
        }
    }

    /// 记录指定文档的滚动位置与光标偏移到书库私有 `workspace_state.json`。
    pub fn save_doc_cursor(
        &self,
        workspace_root: &Path,
        book_id: &str,
        doc_id: &str,
        cursor: DocCursor,
    ) -> Result<()> {
        let book_guard = self.book_lock(book_id);
        let _book_lock = book_guard.lock().unwrap_or_else(|p| p.into_inner());
        let ws_path = workspace_state_path(workspace_root);
        let mut ws_state = WorkspaceState::load_or_default(&ws_path)?;
        let view = ws_state
            .book_view_states
            .entry(book_id.to_string())
            .or_insert_with(BookViewState::default);
        view.doc_cursors.insert(doc_id.to_string(), cursor);
        ws_state.save(&ws_path)
    }

    /// 查询单章字数与作品累计汇总（供状态栏明细面板按需刷新）。
    pub fn word_stats_summary(
        &self,
        workspace_root: &Path,
        book_id: &str,
        doc_id: &str,
        live_content: Option<&str>,
    ) -> Result<WordStatsSummary> {
        let store = BookTreeStore::open(workspace_root, book_id)?;
        let (parent, volume_id, node) = store.find_doc(doc_id).ok_or_else(|| {
            MewseError::workspace_not_found(format!("文档 {doc_id} 不在当前作品中"))
        })?;
        let text = match live_content {
            Some(content) => normalize_newlines(content),
            None => {
                let path = store.doc_path(&node, parent, volume_id.as_deref())?;
                if path.is_file() {
                    let bytes = std::fs::read(&path)
                        .map_err(|e| MewseError::internal_io(format!("读取章节失败：{e}")))?;
                    normalize_newlines(&decode_bytes(&bytes).0)
                } else {
                    String::new()
                }
            }
        };
        let stats = count_text_words(&text);
        let date_key = today_date_key();
        let daily = DailyStats::load_or_default(&store.layout.daily_stats_file())?;
        // 含当前尚未保存的实时增减量：effective - counted_baseline + 已落盘净增。
        let persisted_doc_delta = daily.doc_today_net_delta_display(&date_key, doc_id);
        let live_delta = stats.effective as i64 - node.counted_baseline as i64;
        let today_doc_delta = (persisted_doc_delta + live_delta).max(0);
        let book_total_words = store
            .meta
            .total_word_count()
            .saturating_sub(node.word_count)
            .saturating_add(stats.effective);

        Ok(WordStatsSummary {
            doc_id: doc_id.to_string(),
            effective_words: stats.effective,
            cjk_words: stats.cjk,
            today_doc_delta,
            book_total_words,
        })
    }
}

fn find_doc_mut<'a>(store: &'a mut BookTreeStore, doc_id: &str) -> Option<&'a mut DocNode> {
    if let Some(index) = store.meta.drafts.iter().position(|d| d.doc_id == doc_id) {
        return store.meta.drafts.get_mut(index);
    }
    for volume in store.meta.volumes.iter_mut() {
        if let Some(index) = volume.chapters.iter().position(|c| c.doc_id == doc_id) {
            return volume.chapters.get_mut(index);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::library::{create_book, mount_workspace, CreateBookInput};
    use std::thread;

    const T0: i64 = 1_795_000_000_000;

    fn setup_book() -> (tempfile::TempDir, String, String) {
        let dir = crate::test_support::tempdir();
        mount_workspace(dir.path()).unwrap();
        let book = create_book(
            dir.path(),
            CreateBookInput {
                title: "雾港来信".to_string(),
                author: "林见夏".to_string(),
                summary: String::new(),
                status: "serializing".to_string(),
                cover_preset: "tide".to_string(),
            },
            T0,
        )
        .unwrap();
        let store = BookTreeStore::open(dir.path(), &book.book_id).unwrap();
        let doc_id = store.meta.volumes[0].chapters[0].doc_id.clone();
        (dir, book.book_id, doc_id)
    }

    #[test]
    fn save_writes_pure_utf8_without_bom_or_title_and_updates_daily_stats() {
        let (ws, book_id, doc_id) = setup_book();
        let coord = SaveCoordinator::new();
        let content = "沈舟是在第三声船鸣响起时醒来的。\n---\n「听见了吗？」";

        let saved = coord
            .save_document_with_date(
                ws.path(),
                "dev-test01",
                &SaveDocumentInput {
                    book_id: book_id.clone(),
                    doc_id: doc_id.clone(),
                    content: content.to_string(),
                    expected_hash: None,
                },
                T0 + 1000,
                "2026-11-22",
            )
            .unwrap();

        assert_eq!(saved.word_count, 23);
        assert_eq!(saved.cjk_count, 19);
        assert_eq!(saved.today_doc_delta, 23);
        assert_eq!(saved.book_total_words, 23);

        // 检查磁盘文件绝对纯净：无 BOM，不含章节标题，精确保留换行与 `---`。
        let store = BookTreeStore::open(ws.path(), &book_id).unwrap();
        let (parent, vol_id, node) = store.find_doc(&doc_id).unwrap();
        let path = store.doc_path(&node, parent, vol_id.as_deref()).unwrap();
        let raw = std::fs::read(&path).unwrap();
        assert!(!raw.starts_with(&[0xEF, 0xBB, 0xBF]));
        assert_eq!(String::from_utf8(raw).unwrap(), content);

        // 重读往返 100% 幂等。
        let read_back = coord
            .read_document_with_date(ws.path(), &book_id, &doc_id, T0 + 2000, "2026-11-22")
            .unwrap();
        assert_eq!(read_back.content, content);
        assert_eq!(read_back.content_hash, saved.saved_hash);
        assert_eq!(read_back.today_net_delta, 23);
    }

    #[test]
    fn deleting_text_clamps_today_delta_to_zero_without_inflating_later() {
        let (ws, book_id, doc_id) = setup_book();
        let coord = SaveCoordinator::new();

        // 昨天写 10 字（建立基准 10）。
        coord
            .save_document_with_date(
                ws.path(),
                "dev-test01",
                &SaveDocumentInput {
                    book_id: book_id.clone(),
                    doc_id: doc_id.clone(),
                    content: "一二三四五六七八九十".to_string(),
                    expected_hash: None,
                },
                T0,
                "2026-11-21",
            )
            .unwrap();

        // 今天删成 2 字（净变动 -8），展示归 0。
        let r1 = coord
            .save_document_with_date(
                ws.path(),
                "dev-test01",
                &SaveDocumentInput {
                    book_id: book_id.clone(),
                    doc_id: doc_id.clone(),
                    content: "一二".to_string(),
                    expected_hash: None,
                },
                T0 + 1000,
                "2026-11-22",
            )
            .unwrap();
        assert_eq!(r1.today_doc_delta, 0);

        // 今天又写回 12 字（相对昨日基准 10 实际净增 +2，而不是从 2 到 12 虚高成 +10！）。
        let r2 = coord
            .save_document_with_date(
                ws.path(),
                "dev-test01",
                &SaveDocumentInput {
                    book_id: book_id.clone(),
                    doc_id: doc_id.clone(),
                    content: "一二三四五六七八九十甲乙".to_string(),
                    expected_hash: None,
                },
                T0 + 2000,
                "2026-11-22",
            )
            .unwrap();
        assert_eq!(r2.today_doc_delta, 2);
    }

    #[test]
    fn concurrent_saves_on_same_doc_remain_consistent() {
        let (ws, book_id, doc_id) = setup_book();
        let coord = Arc::new(SaveCoordinator::new());
        let mut handles = Vec::new();
        for idx in 0..8 {
            let c = coord.clone();
            let root = ws.path().to_path_buf();
            let b = book_id.clone();
            let d = doc_id.clone();
            handles.push(thread::spawn(move || {
                c.save_document_with_date(
                    &root,
                    "dev-test01",
                    &SaveDocumentInput {
                        book_id: b,
                        doc_id: d,
                        content: format!("第{idx}次并发写入测试"),
                        expected_hash: None,
                    },
                    T0 + idx as i64,
                    "2026-11-22",
                )
            }));
        }
        for handle in handles {
            assert!(handle.join().unwrap().is_ok());
        }
        let read = coord
            .read_document_with_date(ws.path(), &book_id, &doc_id, T0 + 100, "2026-11-22")
            .unwrap();
        assert!(read.content.starts_with('第'));
        assert_eq!(read.word_count, 9);
    }

    #[test]
    fn flush_all_reports_partial_failures_without_panicking() {
        let (ws, book_id, doc_id) = setup_book();
        let coord = SaveCoordinator::new();
        let res = coord.flush_all_dirty_documents(
            ws.path(),
            "dev-test01",
            &[
                SaveDocumentInput {
                    book_id: book_id.clone(),
                    doc_id: doc_id.clone(),
                    content: "落盘成功章节".to_string(),
                    expected_hash: None,
                },
                SaveDocumentInput {
                    book_id,
                    doc_id: "doc-missing".to_string(),
                    content: "不存在".to_string(),
                    expected_hash: None,
                },
            ],
            T0,
        );
        assert!(!res.all_saved);
        assert_eq!(res.succeeded.len(), 1);
        assert_eq!(res.failed.len(), 1);
    }
}
