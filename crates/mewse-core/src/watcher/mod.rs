//! File Watcher 外部变更感知、回声过滤与外部冲突仲裁（需求 FR-3.5、功能设计 §4.5、架构 §5.3）。
//!
//! 设计要点：
//! - 使用 `notify` + `notify-debouncer-full`（350ms 聚合窗口）仅监听当前已打开作品目录；
//! - 过滤 `_meta/`、`_trash/`、`_worldbook/`、`.mewse/`、隐藏文件与临时产物（`*.mewse.tmp` 等）；
//! - 借助 [`EchoGuard`] 与内容 `SHA-256` 过滤软件自身写盘/重命名/软删除引发的回声事件；
//! - 把真实外部变动分类为：`added`（自动纳管）、`renamed`（更新映射）、`deleted`（未打开摘除，
//!   已打开告警保护）、`modified`（Clean 热刷新 / Dirty 冻结保存并弹出冲突三选一）。

use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use chrono::{Local, TimeZone};
use notify::{EventKind, RecommendedWatcher, RecursiveMode};
use notify_debouncer_full::{new_debouncer, DebounceEventResult, Debouncer, RecommendedCache};
use serde::{Deserialize, Serialize};

use crate::book::meta::{
    BookLayout, DocNode, JOURNAL_DIR_NAME, META_DIR_NAME, TRASH_DIR_NAME, WORLDBOOK_DIR_NAME,
};
use crate::book::tree::{new_id, split_order_prefix, BookTree, BookTreeStore, NodeParent};
use crate::config::workspace::MEWSE_DIR_NAME;
use crate::doc::{content_sha256, SaveCoordinator, SaveDocumentInput};
use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::{atomic_write, is_temp_artifact};
use crate::fs::echo_guard::{normalize_watch_path, EchoGuard};
use crate::fs::encoding::{decode_bytes, normalize_newlines};
use crate::fs::naming::sanitize_title;
use crate::snapshot::{create_snapshot, SnapshotKind, SnapshotMeta};
use crate::stats::count_text_words;

/// Debounce 聚合窗口（架构 §5.3：350ms）。
pub const WATCHER_DEBOUNCE_MS: u64 = 350;

/// 外部变更事件类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WatcherFsEventKind {
    Added,
    Renamed,
    Deleted,
    Modified,
}

/// 推送给前端的外部变更事件载荷（对齐架构 §9.2 `watcher:fs-event`）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WatcherFsEvent {
    pub book_id: String,
    pub kind: WatcherFsEventKind,
    pub doc_id: Option<String>,
    pub title: Option<String>,
    pub rel_path: String,
    pub old_rel_path: Option<String>,
    pub new_content: Option<String>,
    pub new_hash: Option<String>,
    pub word_count: Option<u64>,
    pub cjk_count: Option<u64>,
    pub is_open: bool,
    pub tree_changed: bool,
}

/// 可测试的局部事件提示（从 `notify-debouncer-full` 事件抽取或由测试构造）。
#[derive(Debug, Clone)]
pub struct WatcherPathHint {
    pub paths: Vec<PathBuf>,
    pub is_rename_pair: bool,
}

/// 外部修改与本地 Dirty 冲突的三选一决议。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ExternalConflictResolution {
    KeepLocal,
    UseExternal,
    SaveCopy,
}

impl ExternalConflictResolution {
    pub fn parse_lossy(raw: &str) -> Result<Self> {
        match raw.trim() {
            "keep_local" | "keepLocal" | "local" => Ok(Self::KeepLocal),
            "use_external" | "useExternal" | "external" | "cloud" => Ok(Self::UseExternal),
            "save_copy" | "saveCopy" | "draft" => Ok(Self::SaveCopy),
            other => Err(MewseError::invalid_file_name(format!(
                "未知的外部冲突决议：{other}"
            ))),
        }
    }
}

/// 外部冲突仲裁结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalResolutionResult {
    pub doc_id: String,
    pub resolution: ExternalConflictResolution,
    pub content: String,
    pub content_hash: String,
    pub word_count: u64,
    pub cjk_count: u64,
    pub today_doc_delta: i64,
    pub book_total_words: u64,
    pub snapshot: Option<SnapshotMeta>,
    pub copy_doc_id: Option<String>,
    pub tree: Option<BookTree>,
}

/// 已打开文档在磁盘被外部删除时的补救选择。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ExternalDeletedAction {
    ResaveOriginal,
    SaveToDrafts,
    Discard,
}

impl ExternalDeletedAction {
    pub fn parse_lossy(raw: &str) -> Result<Self> {
        match raw.trim() {
            "resave_original" | "resaveOriginal" => Ok(Self::ResaveOriginal),
            "save_to_drafts" | "saveToDrafts" => Ok(Self::SaveToDrafts),
            "discard" => Ok(Self::Discard),
            other => Err(MewseError::invalid_file_name(format!(
                "未知的外部删除处置：{other}"
            ))),
        }
    }
}

/// 外部删除处置结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalDeletedResult {
    pub doc_id: String,
    pub action: ExternalDeletedAction,
    pub new_doc_id: Option<String>,
    pub content_hash: Option<String>,
    pub tree: BookTree,
}

/// Clean 态热更新后，把磁盘最新字数同步到 `book.json` 基准的返回载荷。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExternalReloadAck {
    pub doc_id: String,
    pub content: String,
    pub content_hash: String,
    pub word_count: u64,
    pub cjk_count: u64,
    pub book_total_words: u64,
}

/// 当前打开作品的文件监听状态机（负责分类与过滤）。
#[derive(Debug)]
pub struct BookWatcherEngine {
    pub workspace_root: PathBuf,
    pub book_id: String,
    pub book_root: PathBuf,
    echo_guard: Arc<EchoGuard>,
    /// `docId -> 已知最新归一化正文 SHA-256`
    known_hashes: HashMap<String, String>,
    /// 当前前端打开着的 `docId` 集合（用于外部删除告警与保护 `countedBaseline`）
    open_doc_ids: HashSet<String>,
}

impl BookWatcherEngine {
    /// 初始化监听器引擎并抓取作品当前所有 `.txt` 文档的内容指纹作为初始基线。
    pub fn new(workspace_root: &Path, book_id: &str, echo_guard: Arc<EchoGuard>) -> Result<Self> {
        let store = BookTreeStore::open(workspace_root, book_id)?;
        let mut known_hashes = HashMap::new();
        for draft in &store.meta.drafts {
            if let Ok(path) = store.doc_path(draft, NodeParent::Drafts, None) {
                if let Ok((_, norm_hash, _)) = read_normalized_doc(&path) {
                    known_hashes.insert(draft.doc_id.clone(), norm_hash);
                }
            }
        }
        for vol in &store.meta.volumes {
            for ch in &vol.chapters {
                if let Ok(path) = store.doc_path(ch, NodeParent::Volume, Some(&vol.volume_id)) {
                    if let Ok((_, norm_hash, _)) = read_normalized_doc(&path) {
                        known_hashes.insert(ch.doc_id.clone(), norm_hash);
                    }
                }
            }
        }
        Ok(Self {
            workspace_root: workspace_root.to_path_buf(),
            book_id: book_id.to_string(),
            book_root: store.root,
            echo_guard,
            known_hashes,
            open_doc_ids: HashSet::new(),
        })
    }

    pub fn set_open_docs(&mut self, open_docs: HashSet<String>) {
        self.open_doc_ids = open_docs;
    }

    pub fn update_known_hash(&mut self, doc_id: &str, hash: impl Into<String>) {
        self.known_hashes.insert(doc_id.to_string(), hash.into());
    }

    /// 供监听回调或单元测试驱动：处理一批防抖后的路径提示，返回真实外部变更列表。
    pub fn reconcile_hints(
        &mut self,
        hints: &[WatcherPathHint],
        now_ms: i64,
    ) -> Result<Vec<WatcherFsEvent>> {
        // 1. 先按规则过滤与 EchoGuard 过滤，看本批是否全为忽略项 / 软件自激回声。
        let mut relevant_hints: Vec<WatcherPathHint> = Vec::new();
        let mut rename_pairs: Vec<(PathBuf, PathBuf)> = Vec::new();
        for hint in hints {
            if hint.is_rename_pair && hint.paths.len() >= 2 {
                let from = &hint.paths[0];
                let to = &hint.paths[1];
                if should_ignore_path(&self.book_root, from)
                    && should_ignore_path(&self.book_root, to)
                {
                    continue;
                }
                let to_raw_hash = read_raw_hash(to);
                if self.echo_guard.should_ignore(from, None)
                    && self.echo_guard.should_ignore(to, to_raw_hash.as_deref())
                {
                    continue;
                }
                rename_pairs.push((from.clone(), to.clone()));
                relevant_hints.push(hint.clone());
                continue;
            }
            let mut kept = Vec::new();
            for path in &hint.paths {
                if should_ignore_path(&self.book_root, path) {
                    continue;
                }
                let raw_hash = read_raw_hash(path);
                if self.echo_guard.should_ignore(path, raw_hash.as_deref()) {
                    continue;
                }
                kept.push(path.clone());
            }
            if !kept.is_empty() {
                relevant_hints.push(WatcherPathHint {
                    paths: kept,
                    is_rename_pair: false,
                });
            }
        }

        if relevant_hints.is_empty() {
            return Ok(Vec::new());
        }

        let mut store = BookTreeStore::open_with_echo(
            &self.workspace_root,
            &self.book_id,
            self.echo_guard.clone(),
        )?;
        let mut events = Vec::new();
        let mut book_dirty = false;

        // 2. 盘点当前 book.json 已登记文档与磁盘上实际位置。
        struct TrackedSlot {
            doc_id: String,
            parent: NodeParent,
            volume_id: Option<String>,
            rel_path: String,
            abs_path: PathBuf,
            title: String,
            exists: bool,
        }

        let mut tracked: Vec<TrackedSlot> = Vec::new();
        let mut tracked_abs_keys: HashSet<PathBuf> = HashSet::new();

        for draft in &store.meta.drafts {
            let abs = store.doc_path(draft, NodeParent::Drafts, None)?;
            let rel = rel_to_book(&self.book_root, &abs);
            tracked_abs_keys.insert(normalize_watch_path(&abs));
            tracked.push(TrackedSlot {
                doc_id: draft.doc_id.clone(),
                parent: NodeParent::Drafts,
                volume_id: None,
                rel_path: rel,
                abs_path: abs.clone(),
                title: draft.title.clone(),
                exists: abs.is_file(),
            });
        }
        for vol in &store.meta.volumes {
            for ch in &vol.chapters {
                let abs = store.doc_path(ch, NodeParent::Volume, Some(&vol.volume_id))?;
                let rel = rel_to_book(&self.book_root, &abs);
                tracked_abs_keys.insert(normalize_watch_path(&abs));
                tracked.push(TrackedSlot {
                    doc_id: ch.doc_id.clone(),
                    parent: NodeParent::Volume,
                    volume_id: Some(vol.volume_id.clone()),
                    rel_path: rel,
                    abs_path: abs.clone(),
                    title: ch.title.clone(),
                    exists: abs.is_file(),
                });
            }
        }

        // 3. 扫描容器目录内尚未被 book.json 纳管的 .txt 文件。
        struct UntrackedFile {
            parent: NodeParent,
            volume_id: Option<String>,
            abs_path: PathBuf,
            rel_path: String,
            file_name: String,
            content: String,
            norm_hash: String,
            raw_hash: String,
        }

        let mut untracked: Vec<UntrackedFile> = Vec::new();
        let mut containers: Vec<(NodeParent, Option<String>, PathBuf)> =
            vec![(NodeParent::Drafts, None, store.layout.drafts_dir())];
        for vol in &store.meta.volumes {
            containers.push((
                NodeParent::Volume,
                Some(vol.volume_id.clone()),
                store.layout.volume_dir(&vol.folder_name),
            ));
        }

        for (parent, volume_id, dir) in containers {
            let Ok(entries) = fs::read_dir(&dir) else {
                continue;
            };
            let mut dir_files: Vec<PathBuf> = entries
                .flatten()
                .map(|e| e.path())
                .filter(|p| {
                    p.is_file()
                        && !is_temp_artifact(p)
                        && !is_hidden_or_lock_name(p)
                        && is_txt_file(p)
                })
                .collect();
            dir_files.sort();
            for abs_path in dir_files {
                let key = normalize_watch_path(&abs_path);
                if tracked_abs_keys.contains(&key) {
                    continue;
                }
                let Ok((content, norm_hash, raw_hash)) = read_normalized_doc(&abs_path) else {
                    continue;
                };
                if self.echo_guard.should_ignore(&abs_path, Some(&raw_hash)) {
                    continue;
                }
                let file_name = abs_path
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default();
                let rel_path = rel_to_book(&self.book_root, &abs_path);
                untracked.push(UntrackedFile {
                    parent,
                    volume_id: volume_id.clone(),
                    abs_path,
                    rel_path,
                    file_name,
                    content,
                    norm_hash,
                    raw_hash,
                });
            }
        }

        // 4. 先处理“外部重命名 / 移动”（缺失的 tracked 与 untracked 配对）。
        let missing_indices: Vec<usize> = tracked
            .iter()
            .enumerate()
            .filter(|(_, slot)| !slot.exists)
            .map(|(idx, _)| idx)
            .collect();
        let mut consumed_missing: HashSet<usize> = HashSet::new();
        let mut consumed_untracked: HashSet<usize> = HashSet::new();

        // 4a. 优先匹配 notify 明确给出的 RenamePair。
        for (from, to) in &rename_pairs {
            let from_key = normalize_watch_path(from);
            let to_key = normalize_watch_path(to);
            let Some(m_idx) = missing_indices.iter().copied().find(|&idx| {
                !consumed_missing.contains(&idx)
                    && normalize_watch_path(&tracked[idx].abs_path) == from_key
            }) else {
                continue;
            };
            let Some(u_idx) = untracked.iter().enumerate().position(|(idx, u)| {
                !consumed_untracked.contains(&idx) && normalize_watch_path(&u.abs_path) == to_key
            }) else {
                continue;
            };
            consumed_missing.insert(m_idx);
            consumed_untracked.insert(u_idx);
        }

        // 4b. 再按已知内容 SHA-256 唯一配对（应对拆成 Remove+Create 的重命名）。
        for &m_idx in &missing_indices {
            if consumed_missing.contains(&m_idx) {
                continue;
            }
            let doc_id = &tracked[m_idx].doc_id;
            let Some(expected_hash) = self.known_hashes.get(doc_id) else {
                continue;
            };
            let matches: Vec<usize> = untracked
                .iter()
                .enumerate()
                .filter(|(u_idx, u)| {
                    !consumed_untracked.contains(u_idx) && &u.norm_hash == expected_hash
                })
                .map(|(u_idx, _)| u_idx)
                .collect();
            if matches.len() == 1 {
                consumed_missing.insert(m_idx);
                consumed_untracked.insert(matches[0]);
            }
        }

        // 4c. 若同一容器内恰有 1 缺失 + 1 新增且在本次事件里都出现，也视为同容器重命名。
        if missing_indices.len() == 1 && untracked.len() == 1 {
            let m_idx = missing_indices[0];
            if !consumed_missing.contains(&m_idx)
                && !consumed_untracked.contains(&0)
                && tracked[m_idx].parent == untracked[0].parent
                && tracked[m_idx].volume_id == untracked[0].volume_id
            {
                consumed_missing.insert(m_idx);
                consumed_untracked.insert(0);
            }
        }

        // 实际应用被配对出来的重命名/移动。
        let mut paired_moves: Vec<(usize, usize)> = Vec::new();
        for (from, to) in &rename_pairs {
            let from_key = normalize_watch_path(from);
            let to_key = normalize_watch_path(to);
            if let (Some(m_idx), Some(u_idx)) = (
                missing_indices
                    .iter()
                    .copied()
                    .find(|&i| normalize_watch_path(&tracked[i].abs_path) == from_key),
                untracked
                    .iter()
                    .position(|u| normalize_watch_path(&u.abs_path) == to_key),
            ) {
                paired_moves.push((m_idx, u_idx));
            }
        }
        // 把通过哈希或单容器兜底配对的补进来。
        let already_m: HashSet<usize> = paired_moves.iter().map(|(m, _)| *m).collect();
        let already_u: HashSet<usize> = paired_moves.iter().map(|(_, u)| *u).collect();
        let rem_m: Vec<usize> = consumed_missing
            .iter()
            .copied()
            .filter(|m| !already_m.contains(m))
            .collect();
        let rem_u: Vec<usize> = consumed_untracked
            .iter()
            .copied()
            .filter(|u| !already_u.contains(u))
            .collect();
        for m_idx in rem_m {
            let doc_id = &tracked[m_idx].doc_id;
            if let Some(expected_hash) = self.known_hashes.get(doc_id) {
                if let Some(&u_idx) = rem_u
                    .iter()
                    .find(|&&u| !already_u.contains(&u) && &untracked[u].norm_hash == expected_hash)
                {
                    paired_moves.push((m_idx, u_idx));
                    continue;
                }
            }
            if rem_u.len() == 1 {
                paired_moves.push((m_idx, rem_u[0]));
            }
        }

        for (m_idx, u_idx) in paired_moves {
            let slot = &tracked[m_idx];
            let target = &untracked[u_idx];
            let doc_id = slot.doc_id.clone();
            if self.echo_guard.should_ignore(&slot.abs_path, None)
                && self
                    .echo_guard
                    .should_ignore(&target.abs_path, Some(&target.raw_hash))
            {
                continue;
            }
            let new_title = derive_title_from_filename(&target.file_name);
            let old_rel = slot.rel_path.clone();
            let stats = count_text_words(&target.content);
            if apply_external_rename(
                &mut store,
                &doc_id,
                slot.parent,
                slot.volume_id.as_deref(),
                target.parent,
                target.volume_id.as_deref(),
                &target.file_name,
                &new_title,
                stats.effective,
                now_ms,
            ) {
                book_dirty = true;
                self.known_hashes
                    .insert(doc_id.clone(), target.norm_hash.clone());
                events.push(WatcherFsEvent {
                    book_id: self.book_id.clone(),
                    kind: WatcherFsEventKind::Renamed,
                    doc_id: Some(doc_id),
                    title: Some(new_title),
                    rel_path: target.rel_path.clone(),
                    old_rel_path: Some(old_rel),
                    new_content: None,
                    new_hash: Some(target.norm_hash.clone()),
                    word_count: Some(stats.effective),
                    cjk_count: Some(stats.cjk),
                    is_open: false,
                    tree_changed: true,
                });
            }
        }

        // 5. 未配对的 untracked → 外部新增 `.txt`，自动纳管进 book.json。
        for (idx, file) in untracked.iter().enumerate() {
            if consumed_untracked.contains(&idx) {
                continue;
            }
            let doc_id = new_id("doc");
            let title = derive_title_from_filename(&file.file_name);
            let stats = count_text_words(&file.content);
            let parsed_order = split_order_prefix(
                file.file_name
                    .strip_suffix(".txt")
                    .or_else(|| file.file_name.strip_suffix(".TXT"))
                    .unwrap_or(&file.file_name),
            )
            .0;

            let order = match file.parent {
                NodeParent::Drafts => {
                    let next = store.meta.drafts.iter().map(|d| d.order).max().unwrap_or(0) + 1;
                    let ord = parsed_order.unwrap_or(next);
                    store.meta.drafts.push(DocNode {
                        doc_id: doc_id.clone(),
                        title: title.clone(),
                        file_name: file.file_name.clone(),
                        order: ord,
                        word_count: stats.effective,
                        counted_baseline: stats.effective,
                        updated_at: now_ms,
                    });
                    store.meta.drafts.sort_by_key(|d| d.order);
                    ord
                }
                NodeParent::Volume => {
                    let Some(vol) = store
                        .meta
                        .volumes
                        .iter_mut()
                        .find(|v| Some(v.volume_id.as_str()) == file.volume_id.as_deref())
                    else {
                        continue;
                    };
                    let next = vol.chapters.iter().map(|c| c.order).max().unwrap_or(0) + 1;
                    let ord = parsed_order.unwrap_or(next);
                    vol.chapters.push(DocNode {
                        doc_id: doc_id.clone(),
                        title: title.clone(),
                        file_name: file.file_name.clone(),
                        order: ord,
                        word_count: stats.effective,
                        counted_baseline: stats.effective,
                        updated_at: now_ms,
                    });
                    vol.chapters.sort_by_key(|c| c.order);
                    ord
                }
            };
            let _ = order;
            book_dirty = true;
            self.known_hashes
                .insert(doc_id.clone(), file.norm_hash.clone());
            events.push(WatcherFsEvent {
                book_id: self.book_id.clone(),
                kind: WatcherFsEventKind::Added,
                doc_id: Some(doc_id),
                title: Some(title),
                rel_path: file.rel_path.clone(),
                old_rel_path: None,
                new_content: None,
                new_hash: Some(file.norm_hash.clone()),
                word_count: Some(stats.effective),
                cjk_count: Some(stats.cjk),
                is_open: false,
                tree_changed: true,
            });
        }

        // 6. 未配对的 missing → 外部删除。
        for &m_idx in &missing_indices {
            if consumed_missing.contains(&m_idx) {
                continue;
            }
            let slot = &tracked[m_idx];
            if self.echo_guard.should_ignore(&slot.abs_path, None) {
                continue;
            }
            let is_open = self.open_doc_ids.contains(&slot.doc_id);
            if !is_open {
                detach_doc_from_meta(
                    &mut store,
                    &slot.doc_id,
                    slot.parent,
                    slot.volume_id.as_deref(),
                );
                self.known_hashes.remove(&slot.doc_id);
                book_dirty = true;
            }
            events.push(WatcherFsEvent {
                book_id: self.book_id.clone(),
                kind: WatcherFsEventKind::Deleted,
                doc_id: Some(slot.doc_id.clone()),
                title: Some(slot.title.clone()),
                rel_path: slot.rel_path.clone(),
                old_rel_path: None,
                new_content: None,
                new_hash: None,
                word_count: None,
                cjk_count: None,
                is_open,
                tree_changed: !is_open,
            });
        }

        // 7. 检查依然存在的已登记文档，是否发生了外部正文改动。
        for slot in &tracked {
            if !slot.exists {
                continue;
            }
            let Ok((content, norm_hash, raw_hash)) = read_normalized_doc(&slot.abs_path) else {
                continue;
            };
            if self
                .echo_guard
                .should_ignore(&slot.abs_path, Some(&raw_hash))
            {
                self.known_hashes.insert(slot.doc_id.clone(), norm_hash);
                continue;
            }
            let changed = self
                .known_hashes
                .get(&slot.doc_id)
                .map(|prev| prev != &norm_hash)
                .unwrap_or(false);
            if !changed {
                continue;
            }
            self.known_hashes
                .insert(slot.doc_id.clone(), norm_hash.clone());
            let stats = count_text_words(&content);
            let is_open = self.open_doc_ids.contains(&slot.doc_id);
            if !is_open {
                if let Some(node) = find_doc_mut(&mut store, &slot.doc_id) {
                    node.word_count = stats.effective;
                    node.counted_baseline = stats.effective;
                    node.updated_at = now_ms;
                    book_dirty = true;
                }
            }
            events.push(WatcherFsEvent {
                book_id: self.book_id.clone(),
                kind: WatcherFsEventKind::Modified,
                doc_id: Some(slot.doc_id.clone()),
                title: Some(slot.title.clone()),
                rel_path: slot.rel_path.clone(),
                old_rel_path: None,
                new_content: Some(content),
                new_hash: Some(norm_hash),
                word_count: Some(stats.effective),
                cjk_count: Some(stats.cjk),
                is_open,
                tree_changed: !is_open,
            });
        }

        if book_dirty {
            store.save(now_ms)?;
        }

        Ok(events)
    }
}

/// 运行中的作品目录监听器句柄：Drop 时自动停止后台线程并注销 `notify` 监听。
pub struct ActiveBookWatcher {
    pub book_id: String,
    pub book_root: PathBuf,
    engine: Arc<Mutex<BookWatcherEngine>>,
    _debouncer: Debouncer<RecommendedWatcher, RecommendedCache>,
}

impl ActiveBookWatcher {
    /// 启动对指定作品目录的 350ms 防抖监听。
    pub fn start<F>(
        workspace_root: &Path,
        book_id: &str,
        coordinator: Arc<SaveCoordinator>,
        on_events: F,
    ) -> Result<Self>
    where
        F: Fn(Vec<WatcherFsEvent>) + Send + Sync + 'static,
    {
        let echo_guard = coordinator.echo_guard();
        let engine = Arc::new(Mutex::new(BookWatcherEngine::new(
            workspace_root,
            book_id,
            echo_guard,
        )?));
        let book_root = {
            let guard = engine.lock().unwrap_or_else(|p| p.into_inner());
            guard.book_root.clone()
        };

        let engine_ref = engine.clone();
        let coord_ref = coordinator.clone();
        let book_id_owned = book_id.to_string();
        let callback = Arc::new(on_events);

        let mut debouncer = new_debouncer(
            Duration::from_millis(WATCHER_DEBOUNCE_MS),
            None,
            move |result: DebounceEventResult| {
                let Ok(debounced) = result else {
                    return;
                };
                let hints: Vec<WatcherPathHint> = debounced
                    .into_iter()
                    .map(|ev| WatcherPathHint {
                        is_rename_pair: matches!(
                            ev.kind,
                            EventKind::Modify(notify::event::ModifyKind::Name(
                                notify::event::RenameMode::Both
                            ))
                        ) && ev.paths.len() >= 2,
                        paths: ev.paths.clone(),
                    })
                    .collect();
                if hints.is_empty() {
                    return;
                }
                let now_ms = crate::book::library::current_time_ms();
                let res = coord_ref.with_doc_and_book_lock(&book_id_owned, None, || {
                    let mut guard = engine_ref
                        .lock()
                        .unwrap_or_else(|poison| poison.into_inner());
                    guard.reconcile_hints(&hints, now_ms)
                });
                if let Ok(events) = res {
                    if !events.is_empty() {
                        callback(events);
                    }
                }
            },
        )
        .map_err(|e| MewseError::internal_io(format!("初始化文件监听器失败：{e}")))?;

        debouncer
            .watch(&book_root, RecursiveMode::Recursive)
            .map_err(|e| MewseError::internal_io(format!("启动作品目录监听失败：{e}")))?;

        Ok(Self {
            book_id: book_id.to_string(),
            book_root,
            engine,
            _debouncer: debouncer,
        })
    }

    pub fn set_open_docs(&self, open_docs: HashSet<String>) {
        if let Ok(mut guard) = self.engine.lock() {
            guard.set_open_docs(open_docs);
        }
    }

    pub fn update_known_hash(&self, doc_id: &str, hash: impl Into<String>) {
        if let Ok(mut guard) = self.engine.lock() {
            guard.update_known_hash(doc_id, hash);
        }
    }
}

/// Clean 态热更新后，把磁盘最新有效字数回写为 `book.json` 基准（不产生当日码字虚增）。
pub fn ack_external_clean_reload(
    coordinator: &SaveCoordinator,
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
    now_ms: i64,
) -> Result<ExternalReloadAck> {
    coordinator.with_doc_and_book_lock(book_id, Some(doc_id), || {
        let mut store =
            BookTreeStore::open_with_echo(workspace_root, book_id, coordinator.echo_guard())?;
        let (parent, volume_id, node) = store
            .find_doc(doc_id)
            .ok_or_else(|| MewseError::workspace_not_found(format!("文档 {doc_id} 不在作品中")))?;
        let path = store.doc_path(&node, parent, volume_id.as_deref())?;
        let (content, norm_hash, _) = read_normalized_doc(&path)?;
        let stats = count_text_words(&content);
        if let Some(slot) = find_doc_mut(&mut store, doc_id) {
            slot.word_count = stats.effective;
            slot.counted_baseline = stats.effective;
            slot.updated_at = now_ms;
        }
        store.save(now_ms)?;
        Ok(ExternalReloadAck {
            doc_id: doc_id.to_string(),
            content,
            content_hash: norm_hash,
            word_count: stats.effective,
            cjk_count: stats.cjk,
            book_total_words: store.meta.total_word_count(),
        })
    })
}

/// 解决「当前打开文档 Dirty 时发生外部修改」的冲突仲裁（三选一，另一方必定存历史快照或草稿）。
#[allow(clippy::too_many_arguments)]
pub fn resolve_external_conflict(
    coordinator: &SaveCoordinator,
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
    resolution: ExternalConflictResolution,
    local_content: &str,
    device_id: &str,
    now_ms: i64,
    date_key: &str,
) -> Result<ExternalResolutionResult> {
    let local_norm = normalize_newlines(local_content);
    let stamp = format_time_human(now_ms);
    let file_stamp = format_time_compact(now_ms);

    match resolution {
        ExternalConflictResolution::KeepLocal => {
            // 先把外部版本读出留存为冲突快照，再用本地版本覆盖磁盘。
            let external_content = {
                let store = BookTreeStore::open(workspace_root, book_id)?;
                let (parent, vol_id, node) = store.find_doc(doc_id).ok_or_else(|| {
                    MewseError::workspace_not_found(format!("文档 {doc_id} 不在作品中"))
                })?;
                let path = store.doc_path(&node, parent, vol_id.as_deref())?;
                if path.is_file() {
                    read_normalized_doc(&path)?.0
                } else {
                    String::new()
                }
            };
            let snap = create_snapshot(
                workspace_root,
                book_id,
                doc_id,
                &external_content,
                SnapshotKind::ConflictCloud,
                &format!("外部文件冲突备份 · {stamp}"),
                device_id,
                now_ms,
            )?;
            let saved = coordinator.save_document_with_date(
                workspace_root,
                device_id,
                &SaveDocumentInput {
                    book_id: book_id.to_string(),
                    doc_id: doc_id.to_string(),
                    content: local_norm.clone(),
                    expected_hash: None,
                },
                now_ms,
                date_key,
            )?;
            Ok(ExternalResolutionResult {
                doc_id: doc_id.to_string(),
                resolution,
                content: local_norm,
                content_hash: saved.saved_hash,
                word_count: saved.word_count,
                cjk_count: saved.cjk_count,
                today_doc_delta: saved.today_doc_delta,
                book_total_words: saved.book_total_words,
                snapshot: Some(snap),
                copy_doc_id: None,
                tree: None,
            })
        }
        ExternalConflictResolution::UseExternal => {
            // 先把本地未保存内容留存为冲突快照，再采纳外部版本。
            let snap = create_snapshot(
                workspace_root,
                book_id,
                doc_id,
                &local_norm,
                SnapshotKind::ConflictLocal,
                &format!("本地冲突备份 · {stamp}"),
                device_id,
                now_ms,
            )?;
            let reload =
                ack_external_clean_reload(coordinator, workspace_root, book_id, doc_id, now_ms)?;
            let daily = crate::stats::DailyStats::load_or_default(
                &BookLayout::new(&BookTreeStore::open(workspace_root, book_id)?.root)
                    .daily_stats_file(),
            )?;
            Ok(ExternalResolutionResult {
                doc_id: doc_id.to_string(),
                resolution,
                content: reload.content,
                content_hash: reload.content_hash,
                word_count: reload.word_count,
                cjk_count: reload.cjk_count,
                today_doc_delta: daily.doc_today_net_delta_display(date_key, doc_id),
                book_total_words: reload.book_total_words,
                snapshot: Some(snap),
                copy_doc_id: None,
                tree: None,
            })
        }
        ExternalConflictResolution::SaveCopy => {
            // 本地冲突版本另存为草稿箱新文档，主章采纳外部最新版本。
            let (copy_doc_id, tree) = coordinator.with_doc_and_book_lock(book_id, None, || {
                let mut store = BookTreeStore::open_with_echo(
                    workspace_root,
                    book_id,
                    coordinator.echo_guard(),
                )?;
                let base_title = store
                    .find_doc(doc_id)
                    .map(|(_, _, n)| n.title)
                    .unwrap_or_else(|| "冲突文档".to_string());
                let copy_title = format!("{base_title}_冲突副本_{file_stamp}");
                let draft = store.create_doc(NodeParent::Drafts, None, &copy_title, now_ms)?;
                let copy_path = store.doc_path(&draft, NodeParent::Drafts, None)?;
                let copy_bytes = local_norm.as_bytes();
                coordinator
                    .echo_guard()
                    .record_write(&copy_path, content_sha256(copy_bytes));
                atomic_write(&copy_path, copy_bytes)?;
                let copy_stats = count_text_words(&local_norm);
                if let Some(slot) = find_doc_mut(&mut store, &draft.doc_id) {
                    slot.word_count = copy_stats.effective;
                    slot.counted_baseline = copy_stats.effective;
                    slot.updated_at = now_ms;
                }
                store.save(now_ms)?;
                let tree = store.load_tree(now_ms, false)?;
                Ok((draft.doc_id, tree))
            })?;
            let reload =
                ack_external_clean_reload(coordinator, workspace_root, book_id, doc_id, now_ms)?;
            let daily = crate::stats::DailyStats::load_or_default(
                &BookLayout::new(&BookTreeStore::open(workspace_root, book_id)?.root)
                    .daily_stats_file(),
            )?;
            Ok(ExternalResolutionResult {
                doc_id: doc_id.to_string(),
                resolution,
                content: reload.content,
                content_hash: reload.content_hash,
                word_count: reload.word_count,
                cjk_count: reload.cjk_count,
                today_doc_delta: daily.doc_today_net_delta_display(date_key, doc_id),
                book_total_words: reload.book_total_words,
                snapshot: None,
                copy_doc_id: Some(copy_doc_id),
                tree: Some(tree),
            })
        }
    }
}

/// 解决「当前打开文档被外部删除」告警态（重存原路径 / 另存草稿箱 / 确认放弃）。
#[allow(clippy::too_many_arguments)]
pub fn resolve_external_deleted(
    coordinator: &SaveCoordinator,
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
    action: ExternalDeletedAction,
    local_content: &str,
    device_id: &str,
    now_ms: i64,
    date_key: &str,
) -> Result<ExternalDeletedResult> {
    let normalized = normalize_newlines(local_content);
    match action {
        ExternalDeletedAction::ResaveOriginal => {
            let saved = coordinator.save_document_with_date(
                workspace_root,
                device_id,
                &SaveDocumentInput {
                    book_id: book_id.to_string(),
                    doc_id: doc_id.to_string(),
                    content: normalized,
                    expected_hash: None,
                },
                now_ms,
                date_key,
            )?;
            let mut store = BookTreeStore::open(workspace_root, book_id)?;
            let tree = store.load_tree(now_ms, false)?;
            Ok(ExternalDeletedResult {
                doc_id: doc_id.to_string(),
                action,
                new_doc_id: Some(doc_id.to_string()),
                content_hash: Some(saved.saved_hash),
                tree,
            })
        }
        ExternalDeletedAction::SaveToDrafts => {
            coordinator.with_doc_and_book_lock(book_id, Some(doc_id), || {
                let mut store = BookTreeStore::open_with_echo(
                    workspace_root,
                    book_id,
                    coordinator.echo_guard(),
                )?;
                let old_title = store
                    .find_doc(doc_id)
                    .map(|(parent, vol_id, n)| {
                        let title = n.title.clone();
                        detach_doc_from_meta(&mut store, doc_id, parent, vol_id.as_deref());
                        title
                    })
                    .unwrap_or_else(|| "外部移除恢复".to_string());
                let draft = store.create_doc(NodeParent::Drafts, None, &old_title, now_ms)?;
                let path = store.doc_path(&draft, NodeParent::Drafts, None)?;
                let bytes = normalized.as_bytes();
                let hash = content_sha256(bytes);
                coordinator.echo_guard().record_write(&path, &hash);
                atomic_write(&path, bytes)?;
                let stats = count_text_words(&normalized);
                if let Some(slot) = find_doc_mut(&mut store, &draft.doc_id) {
                    slot.word_count = stats.effective;
                    slot.counted_baseline = stats.effective;
                    slot.updated_at = now_ms;
                }
                store.save(now_ms)?;
                let tree = store.load_tree(now_ms, false)?;
                Ok(ExternalDeletedResult {
                    doc_id: doc_id.to_string(),
                    action,
                    new_doc_id: Some(draft.doc_id),
                    content_hash: Some(hash),
                    tree,
                })
            })
        }
        ExternalDeletedAction::Discard => {
            coordinator.with_doc_and_book_lock(book_id, Some(doc_id), || {
                let mut store = BookTreeStore::open_with_echo(
                    workspace_root,
                    book_id,
                    coordinator.echo_guard(),
                )?;
                if let Some((parent, vol_id, _)) = store.find_doc(doc_id) {
                    detach_doc_from_meta(&mut store, doc_id, parent, vol_id.as_deref());
                    store.save(now_ms)?;
                }
                let tree = store.load_tree(now_ms, false)?;
                Ok(ExternalDeletedResult {
                    doc_id: doc_id.to_string(),
                    action,
                    new_doc_id: None,
                    content_hash: None,
                    tree,
                })
            })
        }
    }
}

/* ============================== 辅助函数 ============================== */

fn should_ignore_path(book_root: &Path, path: &Path) -> bool {
    let rel = path.strip_prefix(book_root).unwrap_or(path);
    for comp in rel.components() {
        let name = comp.as_os_str().to_string_lossy();
        if name == META_DIR_NAME
            || name == TRASH_DIR_NAME
            || name == WORLDBOOK_DIR_NAME
            || name == JOURNAL_DIR_NAME
            || name == MEWSE_DIR_NAME
            || name.starts_with('.')
        {
            return true;
        }
    }
    if is_temp_artifact(path) || is_hidden_or_lock_name(path) {
        return true;
    }
    if path.is_file() && !is_txt_file(path) {
        return true;
    }
    false
}

fn is_hidden_or_lock_name(path: &Path) -> bool {
    let Some(name) = path.file_name().map(|n| n.to_string_lossy()) else {
        return false;
    };
    name.starts_with('.')
        || name.starts_with("~$")
        || name.eq_ignore_ascii_case("desktop.ini")
        || name.eq_ignore_ascii_case("Thumbs.db")
        || name.eq_ignore_ascii_case(".DS_Store")
}

fn is_txt_file(path: &Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("txt"))
}

fn rel_to_book(book_root: &Path, path: &Path) -> String {
    path.strip_prefix(book_root)
        .unwrap_or(path)
        .to_string_lossy()
        .replace('\\', "/")
}

fn read_raw_hash(path: &Path) -> Option<String> {
    if !path.is_file() {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    Some(content_sha256(&bytes))
}

fn read_normalized_doc(path: &Path) -> Result<(String, String, String)> {
    let bytes = fs::read(path).map_err(|e| io_err("读取外部文档失败", &e))?;
    let raw_hash = content_sha256(&bytes);
    let (decoded, _) = decode_bytes(&bytes);
    let normalized = normalize_newlines(&decoded);
    let norm_hash = content_sha256(normalized.as_bytes());
    Ok((normalized, norm_hash, raw_hash))
}

fn derive_title_from_filename(file_name: &str) -> String {
    let stem = file_name
        .strip_suffix(".txt")
        .or_else(|| file_name.strip_suffix(".TXT"))
        .unwrap_or(file_name);
    let (_, raw_title) = split_order_prefix(stem);
    let candidate = if raw_title.trim().is_empty() {
        stem
    } else {
        &raw_title
    };
    sanitize_title(candidate).unwrap_or_else(|_| "未命名".to_string())
}

#[allow(clippy::too_many_arguments)]
fn apply_external_rename(
    store: &mut BookTreeStore,
    doc_id: &str,
    old_parent: NodeParent,
    old_vol_id: Option<&str>,
    new_parent: NodeParent,
    new_vol_id: Option<&str>,
    new_file_name: &str,
    new_title: &str,
    word_count: u64,
    now_ms: i64,
) -> bool {
    let Some(mut node) = store.find_doc(doc_id).map(|(_, _, n)| n) else {
        return false;
    };
    node.file_name = new_file_name.to_string();
    node.title = new_title.to_string();
    node.word_count = word_count;
    node.counted_baseline = word_count;
    node.updated_at = now_ms;
    let stem = new_file_name.strip_suffix(".txt").unwrap_or(new_file_name);
    if let (Some(ord), _) = split_order_prefix(stem) {
        node.order = ord;
    }

    if old_parent == new_parent && old_vol_id == new_vol_id {
        if let Some(slot) = find_doc_mut(store, doc_id) {
            *slot = node;
            return true;
        }
        return false;
    }

    detach_doc_from_meta(store, doc_id, old_parent, old_vol_id);
    match new_parent {
        NodeParent::Drafts => {
            store.meta.drafts.push(node);
            store.meta.drafts.sort_by_key(|d| d.order);
            true
        }
        NodeParent::Volume => {
            if let Some(vol) = store
                .meta
                .volumes
                .iter_mut()
                .find(|v| Some(v.volume_id.as_str()) == new_vol_id)
            {
                vol.chapters.push(node);
                vol.chapters.sort_by_key(|c| c.order);
                true
            } else {
                false
            }
        }
    }
}

fn detach_doc_from_meta(
    store: &mut BookTreeStore,
    doc_id: &str,
    parent: NodeParent,
    vol_id: Option<&str>,
) {
    match parent {
        NodeParent::Drafts => store.meta.drafts.retain(|d| d.doc_id != doc_id),
        NodeParent::Volume => {
            if let Some(vol) = store
                .meta
                .volumes
                .iter_mut()
                .find(|v| Some(v.volume_id.as_str()) == vol_id)
            {
                vol.chapters.retain(|c| c.doc_id != doc_id);
            }
        }
    }
}

fn find_doc_mut<'a>(store: &'a mut BookTreeStore, doc_id: &str) -> Option<&'a mut DocNode> {
    if let Some(idx) = store.meta.drafts.iter().position(|d| d.doc_id == doc_id) {
        return store.meta.drafts.get_mut(idx);
    }
    for vol in &mut store.meta.volumes {
        if let Some(idx) = vol.chapters.iter().position(|c| c.doc_id == doc_id) {
            return vol.chapters.get_mut(idx);
        }
    }
    None
}

fn format_time_human(now_ms: i64) -> String {
    Local
        .timestamp_millis_opt(now_ms)
        .single()
        .map(|dt| dt.format("%Y-%m-%d %H:%M").to_string())
        .unwrap_or_else(|| "未知时间".to_string())
}

fn format_time_compact(now_ms: i64) -> String {
    Local
        .timestamp_millis_opt(now_ms)
        .single()
        .map(|dt| dt.format("%Y%m%d_%H%M").to_string())
        .unwrap_or_else(|| "backup".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::library::{create_book, mount_workspace, CreateBookInput};
    use crate::snapshot::list_snapshots;

    const T0: i64 = 1_795_000_000_000;

    fn setup_book() -> (tempfile::TempDir, String, String, PathBuf) {
        let dir = crate::test_support::tempdir();
        mount_workspace(dir.path()).unwrap();
        let book = create_book(
            dir.path(),
            CreateBookInput {
                title: "雾港来信".to_string(),
                author: String::new(),
                summary: String::new(),
                status: "serializing".to_string(),
                cover_preset: "tide".to_string(),
            },
            T0,
        )
        .unwrap();
        let store = BookTreeStore::open(dir.path(), &book.book_id).unwrap();
        let doc_id = store.meta.volumes[0].chapters[0].doc_id.clone();
        let book_root = store.root.clone();
        (dir, book.book_id, doc_id, book_root)
    }

    #[test]
    fn self_write_via_coordinator_is_ignored_as_echo() {
        let (ws, book_id, doc_id, book_root) = setup_book();
        let coord = SaveCoordinator::new();
        let mut watcher = BookWatcherEngine::new(ws.path(), &book_id, coord.echo_guard()).unwrap();

        coord
            .save_document_with_date(
                ws.path(),
                "dev-1",
                &SaveDocumentInput {
                    book_id: book_id.clone(),
                    doc_id: doc_id.clone(),
                    content: "软件自己写的正文".to_string(),
                    expected_hash: None,
                },
                T0 + 100,
                "2026-11-22",
            )
            .unwrap();

        let chapter_path = book_root.join("01_第一卷/001_第一章.txt");
        let events = watcher
            .reconcile_hints(
                &[WatcherPathHint {
                    paths: vec![chapter_path.clone()],
                    is_rename_pair: false,
                }],
                T0 + 200,
            )
            .unwrap();
        assert!(events.is_empty(), "自身保存落盘绝不能触发外部变更事件");

        // 外部记事本紧接着改写不同内容，即使还在回声窗口内也必须立刻感知。
        fs::write(&chapter_path, "记事本外部改写".as_bytes()).unwrap();
        let events = watcher
            .reconcile_hints(
                &[WatcherPathHint {
                    paths: vec![chapter_path],
                    is_rename_pair: false,
                }],
                T0 + 300,
            )
            .unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, WatcherFsEventKind::Modified);
        assert_eq!(events[0].new_content.as_deref(), Some("记事本外部改写"));
    }

    #[test]
    fn external_add_gb18030_file_and_rename_are_adopted() {
        let (ws, book_id, doc_id, book_root) = setup_book();
        let coord = SaveCoordinator::new();
        let mut watcher = BookWatcherEngine::new(ws.path(), &book_id, coord.echo_guard()).unwrap();

        // 外部向第一卷放入 GB18030 编码的新章节。
        let ext_path = book_root.join("01_第一卷/002_外部新增.txt");
        let (gb, _, _) = encoding_rs::GB18030.encode("外部写入的内容。");
        fs::write(&ext_path, &gb[..]).unwrap();

        let events = watcher
            .reconcile_hints(
                &[WatcherPathHint {
                    paths: vec![ext_path.clone()],
                    is_rename_pair: false,
                }],
                T0 + 100,
            )
            .unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, WatcherFsEventKind::Added);
        assert_eq!(events[0].title.as_deref(), Some("外部新增"));

        let store = BookTreeStore::open(ws.path(), &book_id).unwrap();
        assert_eq!(store.meta.volumes[0].chapters.len(), 2);
        assert_eq!(store.meta.volumes[0].chapters[1].word_count, 8);

        // 外部把第一章重命名。
        let old_ch1 = book_root.join("01_第一卷/001_第一章.txt");
        let new_ch1 = book_root.join("01_第一卷/001_雨夜初逢.txt");
        fs::rename(&old_ch1, &new_ch1).unwrap();
        let events = watcher
            .reconcile_hints(
                &[WatcherPathHint {
                    paths: vec![old_ch1, new_ch1],
                    is_rename_pair: true,
                }],
                T0 + 200,
            )
            .unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, WatcherFsEventKind::Renamed);
        assert_eq!(events[0].doc_id.as_deref(), Some(doc_id.as_str()));
        assert_eq!(events[0].title.as_deref(), Some("雨夜初逢"));
    }

    #[test]
    fn external_delete_protects_open_doc_and_resolves_cleanly() {
        let (ws, book_id, doc_id, book_root) = setup_book();
        let coord = SaveCoordinator::new();
        let mut watcher = BookWatcherEngine::new(ws.path(), &book_id, coord.echo_guard()).unwrap();
        watcher.set_open_docs([doc_id.clone()].into_iter().collect());

        let ch1 = book_root.join("01_第一卷/001_第一章.txt");
        fs::remove_file(&ch1).unwrap();
        let events = watcher
            .reconcile_hints(
                &[WatcherPathHint {
                    paths: vec![ch1.clone()],
                    is_rename_pair: false,
                }],
                T0 + 100,
            )
            .unwrap();
        assert_eq!(events.len(), 1);
        assert_eq!(events[0].kind, WatcherFsEventKind::Deleted);
        assert!(events[0].is_open, "已打开的文档被外部删文件必须告警保护");

        // 选择另存至草稿箱，内存正文不得丢失。
        let res = resolve_external_deleted(
            &coord,
            ws.path(),
            &book_id,
            &doc_id,
            ExternalDeletedAction::SaveToDrafts,
            "抢救回来的未保存正文",
            "dev-1",
            T0 + 200,
            "2026-11-22",
        )
        .unwrap();
        assert_eq!(res.tree.drafts.len(), 1);
        assert!(res.tree.volumes[0].chapters.is_empty());
        let saved_draft = res.new_doc_id.unwrap();
        let store = BookTreeStore::open(ws.path(), &book_id).unwrap();
        let (_, text) = store.read_doc(&saved_draft).unwrap();
        assert_eq!(text, "抢救回来的未保存正文");
    }

    #[test]
    fn resolve_external_conflict_always_preserves_other_side_as_snapshot_or_draft() {
        let (ws, book_id, doc_id, book_root) = setup_book();
        let coord = SaveCoordinator::new();
        let ch1 = book_root.join("01_第一卷/001_第一章.txt");
        fs::write(&ch1, "外部改写的正文".as_bytes()).unwrap();

        // 1. 采纳外部版本 → 本地未保存稿进快照。
        let res = resolve_external_conflict(
            &coord,
            ws.path(),
            &book_id,
            &doc_id,
            ExternalConflictResolution::UseExternal,
            "本地未保存的草稿",
            "dev-1",
            T0 + 100,
            "2026-11-22",
        )
        .unwrap();
        assert_eq!(res.content, "外部改写的正文");
        let snaps = list_snapshots(ws.path(), &book_id, &doc_id).unwrap();
        assert_eq!(snaps.len(), 1);
        assert_eq!(snaps[0].kind, SnapshotKind::ConflictLocal);

        // 2. 另存冲突副本 → 本地稿进草稿箱，主章采纳外部。
        fs::write(&ch1, "外部第二次改写".as_bytes()).unwrap();
        let res2 = resolve_external_conflict(
            &coord,
            ws.path(),
            &book_id,
            &doc_id,
            ExternalConflictResolution::SaveCopy,
            "本地第二次修改",
            "dev-1",
            T0 + 200,
            "2026-11-22",
        )
        .unwrap();
        assert_eq!(res2.content, "外部第二次改写");
        assert!(res2.copy_doc_id.is_some());
        assert_eq!(res2.tree.unwrap().drafts.len(), 1);
    }
}
