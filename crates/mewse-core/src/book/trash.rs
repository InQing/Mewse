//! 作品级回收站：软删除、只读预览、恢复去向引导、彻底删除与 180 天巡检。
//!
//! 物理布局（功能设计 §3.4）：软删除时把正文文件原样移入 `_trash/<trashId>/`，
//! 同时在该目录写 `trash.json` 记录原归属、标题、删除时间与到期时间。
//! 因为文件本身被完整保留，恢复时无需重新编码，也不会污染每日码字统计。
//!
//! **安全不变量**：
//! 1. 删除卷/章/草稿一律先落回收站，绝不物理直删；
//! 2. 恢复单章时若原卷已不在活动目录树，必须由调用方显式给出目标，否则返回可选目标清单；
//! 3. 彻底删除与清空只能由显式调用触发，并同步清理关联快照目录。

use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::book::meta::{
    BookLayout, DocNode, VolumeNode, META_DIR_NAME, SNAPSHOTS_DIR_NAME, TRASH_DIR_NAME,
    TRASH_RETENTION_DAYS,
};
use crate::book::tree::{new_id, BookTree, BookTreeStore, NodeParent};
use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::{atomic_write, rename_path_robust};
use crate::fs::echo_guard::EchoGuard;
use crate::fs::naming::{chapter_prefix, sanitize_title, unique_name, volume_prefix};

/// 回收站索引文件名（位于 `_trash/<trashId>/trash.json`）。
pub const TRASH_INDEX_FILE: &str = "trash.json";

const MS_PER_DAY: i64 = 24 * 60 * 60 * 1000;

/// 被删除条目的类型。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum TrashKind {
    /// 草稿箱中的草稿。
    Draft,
    /// 卷内章节。
    Chapter,
    /// 整卷（连同其下章节）。
    Volume,
}

impl TrashKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Draft => "draft",
            Self::Chapter => "chapter",
            Self::Volume => "volume",
        }
    }

    /// 展示用中文名。
    pub fn label(self) -> &'static str {
        match self {
            Self::Draft => "草稿",
            Self::Chapter => "章节",
            Self::Volume => "整卷",
        }
    }
}

/// 回收站条目索引（`_trash/<trashId>/trash.json`）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct TrashEntry {
    pub trash_id: String,
    pub kind: TrashKind,
    /// 草稿/章节被删除前的 `docId`（用于彻底删除时精准清理快照与跨端恢复关联；旧数据可能为空）。
    #[serde(default)]
    pub doc_id: Option<String>,
    pub title: String,
    /// 草稿/章节为 `None`；整卷为被删卷的 `volumeId`。
    pub original_parent_id: Option<String>,
    pub original_parent_title: String,
    pub deleted_at: i64,
    /// 到期时间 = 删除时间 + 180 天。
    pub expire_at: i64,
    pub word_count: u64,
    /// 草稿/章节的正文文件名；整卷为 `None`。
    pub file_name: Option<String>,
    /// 整卷内被一并删除的章节（保留元数据用于恢复）。
    pub chapters: Vec<DocNode>,
    /// 整卷的物理目录名。
    pub folder_name: Option<String>,
}

/// 回收站条目展示视图（附加剩余天数与原归属是否仍可用）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashItem {
    #[serde(flatten)]
    pub entry: TrashEntry,
    /// 剩余保留天数：`max(0, ceil((expireAt - now) / 1 天))`。
    pub remaining_days: i64,
    /// 原所属卷是否仍在活动目录树中。
    pub parent_available: bool,
    /// 原卷是否仍在回收站中（可“连同原卷一并恢复”）。
    pub parent_in_trash: bool,
    /// 删除时的原位置描述（草稿箱 / 卷名）。
    pub location: String,
}

/// 回收站列表与清理结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashListing {
    pub book_id: String,
    pub items: Vec<TrashItem>,
    /// 本次读取时因超期被自动清理的数量（前端可静默提示）。
    pub auto_purged: usize,
    pub server_time: i64,
}

/// 恢复目标：原卷已不可用时的显式去处。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum RestoreTarget {
    /// 恢复至活动目录树中的某个卷。
    Volume { volume_id: String },
    /// 移入草稿箱。
    Drafts,
    /// 连同仍在回收站中的原卷一并恢复。
    OriginalVolume,
}

impl RestoreTarget {
    pub fn from_raw(raw: &str, volume_id: Option<String>) -> Result<Self> {
        match raw.trim() {
            "volume" => {
                let volume_id = volume_id
                    .ok_or_else(|| MewseError::invalid_file_name("恢复到卷时必须指定目标卷"))?;
                Ok(Self::Volume { volume_id })
            }
            "drafts" | "草稿箱" => Ok(Self::Drafts),
            "original_volume" | "originalVolume" => Ok(Self::OriginalVolume),
            other => Err(MewseError::invalid_file_name(format!(
                "未知的恢复去处：{other}"
            ))),
        }
    }
}

/// 恢复单章/草稿时若原卷不可用，返回的可选去处。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreGuidance {
    pub trash_id: String,
    pub title: String,
    pub original_parent_title: String,
    /// 可恢复到的活动卷列表。
    pub available_volumes: Vec<VolumeOption>,
    /// 原卷是否仍在回收站（此时可“连同原卷一并恢复”）。
    pub parent_in_trash: bool,
    pub can_restore_to_drafts: bool,
}

/// 卷选项（恢复去向下拉使用）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VolumeOption {
    pub volume_id: String,
    pub title: String,
    pub order: u32,
}

/// 恢复结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RestoreResult {
    /// 恢复后是否需要前端刷新工作台。
    pub tree: BookTree,
    /// 恢复后的文档标识（整卷时为 `None`）。
    pub doc_id: Option<String>,
    pub volume_id: Option<String>,
    pub message: String,
}

/// 彻底删除结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PurgeResult {
    pub removed: usize,
    pub failed: Vec<String>,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

/// 剩余保留天数：`max(0, ceil((expireAt - now) / 1天))`。
pub fn remaining_days(expire_at: i64, now: i64) -> i64 {
    let diff = expire_at.saturating_sub(now);
    if diff <= 0 {
        return 0;
    }
    diff.div_euclid(MS_PER_DAY) + i64::from(diff.rem_euclid(MS_PER_DAY) > 0)
}

fn trash_root(layout: &BookLayout) -> PathBuf {
    layout.trash_dir()
}

fn entry_dir(layout: &BookLayout, trash_id: &str) -> PathBuf {
    trash_root(layout).join(trash_id)
}

/// 读取 `_trash/` 下全部条目索引；损坏条目跳过而非中断。
fn load_entries(layout: &BookLayout) -> Vec<TrashEntry> {
    let root = trash_root(layout);
    let Ok(dir) = fs::read_dir(&root) else {
        return Vec::new();
    };
    let mut entries: Vec<TrashEntry> = Vec::new();
    for item in dir.flatten() {
        let path = item.path();
        if !path.is_dir() {
            continue;
        }
        let index_file = path.join(TRASH_INDEX_FILE);
        let Ok(bytes) = fs::read(&index_file) else {
            continue;
        };
        if let Ok(entry) = serde_json::from_slice::<TrashEntry>(&bytes) {
            entries.push(entry);
        }
    }
    entries.sort_by_key(|entry| std::cmp::Reverse(entry.deleted_at));
    entries
}

fn save_entry(layout: &BookLayout, entry: &TrashEntry) -> Result<()> {
    let dir = entry_dir(layout, &entry.trash_id);
    fs::create_dir_all(&dir).map_err(|e| io_err("创建回收站条目目录失败", &e))?;
    let bytes = serde_json::to_vec_pretty(entry)
        .map_err(|e| MewseError::internal_io(format!("序列化回收站索引失败：{e}")))?;
    atomic_write(&dir.join(TRASH_INDEX_FILE), &bytes)
}

/// 读取单条索引。
fn load_entry(layout: &BookLayout, trash_id: &str) -> Result<TrashEntry> {
    let path = entry_dir(layout, trash_id).join(TRASH_INDEX_FILE);
    if !path.is_file() {
        return Err(MewseError::workspace_not_found(format!(
            "回收站条目 {trash_id} 不存在"
        )));
    }
    let bytes = fs::read(&path).map_err(|e| io_err("读取回收站索引失败", &e))?;
    serde_json::from_slice(&bytes).map_err(|e| MewseError::CorruptionRecovered {
        message: format!("回收站索引无法解析（{}）：{e}", path.display()),
    })
}

/// 物理销毁一条回收站记录及其关联快照。
fn purge_entry_files(layout: &BookLayout, entry: &TrashEntry) -> Result<()> {
    let dir = entry_dir(layout, &entry.trash_id);
    if dir.exists() {
        fs::remove_dir_all(&dir).map_err(|e| io_err("彻底删除回收站条目失败", &e))?;
    }
    // 关联快照：整卷删除其下全部章节快照，单章只删自身快照。
    let snapshots = layout.snapshots_dir();
    let doc_ids: Vec<&str> = if entry.kind == TrashKind::Volume {
        entry.chapters.iter().map(|c| c.doc_id.as_str()).collect()
    } else {
        entry.doc_id.as_deref().into_iter().collect()
    };
    for doc_id in doc_ids {
        let dir = snapshots.join(doc_id);
        if dir.is_dir() {
            let _ = fs::remove_dir_all(&dir);
        }
    }
    Ok(())
}

/* ------------------------------ 软删除 ------------------------------ */

/// 软删除一个文档（草稿或章节）：物理移入 `_trash/<trashId>/` 并写索引。
pub fn soft_delete_doc(
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
    now: i64,
) -> Result<(BookTree, TrashEntry)> {
    soft_delete_doc_inner(workspace_root, book_id, doc_id, now, None)
}

/// 带回声抑制的软删除文档。
pub fn soft_delete_doc_with_echo(
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
    now: i64,
    echo_guard: Arc<EchoGuard>,
) -> Result<(BookTree, TrashEntry)> {
    soft_delete_doc_inner(workspace_root, book_id, doc_id, now, Some(echo_guard))
}

fn soft_delete_doc_inner(
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
    now: i64,
    echo_guard: Option<Arc<EchoGuard>>,
) -> Result<(BookTree, TrashEntry)> {
    let mut store = match echo_guard {
        Some(guard) => BookTreeStore::open_with_echo(workspace_root, book_id, guard)?,
        None => BookTreeStore::open(workspace_root, book_id)?,
    };
    let (parent, volume_id, node) = store
        .find_doc(doc_id)
        .ok_or_else(|| MewseError::workspace_not_found(format!("文档 {doc_id} 不在当前作品中")))?;
    let layout = BookLayout::new(&store.root);
    let source = store.doc_path(&node, parent, volume_id.as_deref())?;
    let parent_title = match parent {
        NodeParent::Drafts => "灵感与草稿箱".to_string(),
        NodeParent::Volume => store
            .find_volume(volume_id.as_deref().unwrap_or_default())
            .map(|v| v.title)
            .unwrap_or_else(|| "未知卷".to_string()),
    };

    let trash_id = new_id("trash");
    let dir = entry_dir(&layout, &trash_id);
    fs::create_dir_all(&dir).map_err(|e| io_err("创建回收站条目目录失败", &e))?;

    // 先搬文件，再写索引；搬失败则清理空目录并保持原状。
    let archived_name = node.file_name.clone();
    store.echo_op(&source);
    if source.is_file() {
        if let Err(err) = rename_path_robust(&source, &dir.join(&archived_name)) {
            let _ = fs::remove_dir_all(&dir);
            return Err(err);
        }
    }

    let entry = TrashEntry {
        trash_id,
        kind: match parent {
            NodeParent::Drafts => TrashKind::Draft,
            NodeParent::Volume => TrashKind::Chapter,
        },
        doc_id: Some(node.doc_id.clone()),
        title: node.title.clone(),
        original_parent_id: volume_id.clone(),
        original_parent_title: parent_title,
        deleted_at: now,
        expire_at: now + TRASH_RETENTION_DAYS * MS_PER_DAY,
        word_count: node.word_count,
        file_name: Some(archived_name),
        chapters: Vec::new(),
        folder_name: None,
    };
    save_entry(&layout, &entry)?;

    // 元数据摘除：失败则把文件搬回原位并删除条目。
    let snapshot = store.meta.clone();
    match parent {
        NodeParent::Drafts => store.meta.drafts.retain(|d| d.doc_id != doc_id),
        NodeParent::Volume => {
            if let Some(volume) = store
                .meta
                .volumes
                .iter_mut()
                .find(|v| Some(v.volume_id.as_str()) == volume_id.as_deref())
            {
                volume.chapters.retain(|d| d.doc_id != doc_id);
                volume.updated_at = now;
            }
        }
    }
    if let Err(err) = store.save(now) {
        store.meta = snapshot;
        if source.is_file() || !dir.join(&node.file_name).exists() {
            // 文件已搬走则搬回；搬不动时保留回收站条目，避免内容丢失。
            let _ = rename_path_robust(&dir.join(&node.file_name), &source);
            let _ = fs::remove_dir_all(&dir);
        }
        return Err(err);
    }
    let tree = store.load_tree(now, false)?;
    Ok((tree, entry))
}

/// 软删除整卷（连同其下章节）：整卷目录移入 `_trash/<trashId>/`。
pub fn soft_delete_volume(
    workspace_root: &Path,
    book_id: &str,
    volume_id: &str,
    now: i64,
) -> Result<(BookTree, TrashEntry)> {
    soft_delete_volume_inner(workspace_root, book_id, volume_id, now, None)
}

/// 带回声抑制的软删除整卷。
pub fn soft_delete_volume_with_echo(
    workspace_root: &Path,
    book_id: &str,
    volume_id: &str,
    now: i64,
    echo_guard: Arc<EchoGuard>,
) -> Result<(BookTree, TrashEntry)> {
    soft_delete_volume_inner(workspace_root, book_id, volume_id, now, Some(echo_guard))
}

fn soft_delete_volume_inner(
    workspace_root: &Path,
    book_id: &str,
    volume_id: &str,
    now: i64,
    echo_guard: Option<Arc<EchoGuard>>,
) -> Result<(BookTree, TrashEntry)> {
    let mut store = match echo_guard {
        Some(guard) => BookTreeStore::open_with_echo(workspace_root, book_id, guard)?,
        None => BookTreeStore::open(workspace_root, book_id)?,
    };
    let volume = store
        .find_volume(volume_id)
        .ok_or_else(|| MewseError::workspace_not_found(format!("卷 {volume_id} 不在当前作品中")))?;
    if store.meta.volumes.len() <= 1 {
        return Err(MewseError::invalid_file_name(
            "至少需要保留一个卷，无法删除最后一个卷",
        ));
    }
    let layout = BookLayout::new(&store.root);
    let source = layout.volume_dir(&volume.folder_name);
    let mut echo_paths = vec![source.clone()];
    for ch in &volume.chapters {
        echo_paths.push(source.join(&ch.file_name));
    }
    store.echo_ops(echo_paths);

    let trash_id = new_id("trash");
    let dir = entry_dir(&layout, &trash_id);
    fs::create_dir_all(&dir).map_err(|e| io_err("创建回收站条目目录失败", &e))?;
    if source.is_dir() {
        if let Err(err) = rename_path_robust(&source, &dir.join(&volume.folder_name)) {
            let _ = fs::remove_dir_all(&dir);
            return Err(err);
        }
    }

    let word_count = volume.chapters.iter().map(|c| c.word_count).sum::<u64>();
    let entry = TrashEntry {
        trash_id,
        kind: TrashKind::Volume,
        doc_id: None,
        title: volume.title.clone(),
        original_parent_id: None,
        original_parent_title: "正文卷列表".to_string(),
        deleted_at: now,
        expire_at: now + TRASH_RETENTION_DAYS * MS_PER_DAY,
        word_count,
        file_name: None,
        chapters: volume.chapters.clone(),
        folder_name: Some(volume.folder_name.clone()),
    };
    save_entry(&layout, &entry)?;

    let snapshot = store.meta.clone();
    store.meta.volumes.retain(|v| v.volume_id != volume_id);
    if let Err(err) = store.save(now) {
        store.meta = snapshot;
        let _ = rename_path_robust(&dir.join(&volume.folder_name), &source);
        let _ = fs::remove_dir_all(&dir);
        return Err(err);
    }
    let tree = store.load_tree(now, false)?;
    Ok((tree, entry))
}

/* ------------------------------ 列表与预览 ------------------------------ */

/// 列出回收站条目，并顺带完成 180 天超期静默清理。
pub fn list_trash(workspace_root: &Path, book_id: &str, now: i64) -> Result<TrashListing> {
    let store = BookTreeStore::open(workspace_root, book_id)?;
    let layout = BookLayout::new(&store.root);
    let auto_purged = purge_expired(&layout, now);
    let entries = load_entries(&layout);
    let active_volumes: Vec<String> = store
        .meta
        .volumes
        .iter()
        .map(|v| v.volume_id.clone())
        .collect();
    // 回收站中的整卷（可用于“连同原卷一并恢复”）。
    let trashed_volumes: Vec<String> = entries
        .iter()
        .filter(|e| e.kind == TrashKind::Volume)
        .filter_map(|e| {
            e.original_parent_id
                .clone()
                .or_else(|| Some(e.trash_id.clone()))
        })
        .collect();

    let items = entries
        .iter()
        .map(|entry| {
            let parent_available = entry
                .original_parent_id
                .as_ref()
                .map(|id| active_volumes.contains(id))
                .unwrap_or(false);
            let parent_in_trash = entry
                .original_parent_id
                .as_ref()
                .map(|id| trashed_volumes.contains(id))
                .unwrap_or(false);
            let location = match entry.kind {
                TrashKind::Volume => "正文卷列表".to_string(),
                _ => entry.original_parent_title.clone(),
            };
            TrashItem {
                entry: entry.clone(),
                remaining_days: remaining_days(entry.expire_at, now),
                parent_available,
                parent_in_trash,
                location,
            }
        })
        .collect::<Vec<_>>();

    Ok(TrashListing {
        book_id: book_id.to_string(),
        items,
        auto_purged,
        server_time: now,
    })
}

/// 只读预览一条回收站条目内容（绝不写盘）。
pub fn preview_trash_item(
    workspace_root: &Path,
    book_id: &str,
    trash_id: &str,
    now: i64,
) -> Result<(TrashItem, String)> {
    let listing = list_trash(workspace_root, book_id, now)?;
    let item = listing
        .items
        .into_iter()
        .find(|item| item.entry.trash_id == trash_id)
        .ok_or_else(|| MewseError::workspace_not_found(format!("回收站条目 {trash_id} 不存在")))?;
    let (_, text) = read_trash_text(workspace_root, book_id, &item.entry)?;
    Ok((item, text))
}

/// 读取条目正文：草稿/章节读归档文件，整卷读取其下全部章节并以空行拼接。
fn read_trash_text(
    workspace_root: &Path,
    book_id: &str,
    entry: &TrashEntry,
) -> Result<(TrashEntry, String)> {
    let store = BookTreeStore::open(workspace_root, book_id)?;
    let layout = BookLayout::new(&store.root);
    let dir = entry_dir(&layout, &entry.trash_id);
    let text = match entry.kind {
        TrashKind::Volume => {
            let folder = entry.folder_name.as_deref().unwrap_or_default();
            let mut parts: Vec<String> = Vec::new();
            for chapter in &entry.chapters {
                let path = dir.join(folder).join(&chapter.file_name);
                if path.is_file() {
                    let body = crate::fs::encoding::read_plain_text(&path)?;
                    parts.push(format!("{}\n{}", chapter.title, body));
                }
            }
            parts.join("\n\n")
        }
        _ => {
            let name = entry.file_name.as_deref().unwrap_or_default();
            let path = dir.join(name);
            if path.is_file() {
                crate::fs::encoding::read_plain_text(&path)?
            } else {
                String::new()
            }
        }
    };
    Ok((entry.clone(), text))
}

/// 生成恢复去向引导（单章/草稿原卷不可用时使用）。
pub fn restore_guidance(
    workspace_root: &Path,
    book_id: &str,
    trash_id: &str,
    now: i64,
) -> Result<RestoreGuidance> {
    let listing = list_trash(workspace_root, book_id, now)?;
    let store = BookTreeStore::open(workspace_root, book_id)?;
    let item = listing
        .items
        .into_iter()
        .find(|item| item.entry.trash_id == trash_id)
        .ok_or_else(|| MewseError::workspace_not_found(format!("回收站条目 {trash_id} 不存在")))?;
    Ok(RestoreGuidance {
        trash_id: item.entry.trash_id.clone(),
        title: item.entry.title.clone(),
        original_parent_title: item.entry.original_parent_title.clone(),
        available_volumes: store
            .meta
            .volumes
            .iter()
            .map(|v| VolumeOption {
                volume_id: v.volume_id.clone(),
                title: v.title.clone(),
                order: v.order,
            })
            .collect(),
        parent_in_trash: item.parent_in_trash,
        can_restore_to_drafts: true,
    })
}

/* ------------------------------ 恢复 ------------------------------ */

/// 从回收站恢复一条记录。
///
/// - 草稿 → 草稿箱末尾；
/// - 章节 → 原卷末尾（原卷不可用时必须由 `target` 指定去处）；
/// - 整卷 → 卷列表末尾（重名自动加后缀）。
pub fn restore_trash_item(
    workspace_root: &Path,
    book_id: &str,
    trash_id: &str,
    target: Option<RestoreTarget>,
    now: i64,
) -> Result<RestoreResult> {
    restore_trash_item_inner(workspace_root, book_id, trash_id, target, now, None)
}

/// 带回声抑制的恢复回收站条目。
pub fn restore_trash_item_with_echo(
    workspace_root: &Path,
    book_id: &str,
    trash_id: &str,
    target: Option<RestoreTarget>,
    now: i64,
    echo_guard: Arc<EchoGuard>,
) -> Result<RestoreResult> {
    restore_trash_item_inner(
        workspace_root,
        book_id,
        trash_id,
        target,
        now,
        Some(echo_guard),
    )
}

fn restore_trash_item_inner(
    workspace_root: &Path,
    book_id: &str,
    trash_id: &str,
    target: Option<RestoreTarget>,
    now: i64,
    echo_guard: Option<Arc<EchoGuard>>,
) -> Result<RestoreResult> {
    let mut store = match echo_guard {
        Some(guard) => BookTreeStore::open_with_echo(workspace_root, book_id, guard)?,
        None => BookTreeStore::open(workspace_root, book_id)?,
    };
    let layout = BookLayout::new(&store.root);
    let entry = load_entry(&layout, trash_id)?;
    let dir = entry_dir(&layout, trash_id);

    match entry.kind {
        TrashKind::Volume => restore_volume(&mut store, &layout, &dir, &entry, now),
        TrashKind::Draft | TrashKind::Chapter => {
            restore_doc(&mut store, &layout, &dir, &entry, target, now)
        }
    }
}

fn restore_volume(
    store: &mut BookTreeStore,
    layout: &BookLayout,
    dir: &Path,
    entry: &TrashEntry,
    now: i64,
) -> Result<RestoreResult> {
    let title = sanitize_title(&entry.title)?;
    let order = store
        .meta
        .volumes
        .iter()
        .map(|v| v.order)
        .max()
        .unwrap_or(0)
        + 1;
    let base = format!("{}{}", volume_prefix(order), title);
    let folder_name = unique_name(&base, None, &crate::fs::naming::existing_names(&store.root));
    let archived = entry.folder_name.as_deref().unwrap_or_default();
    let from = dir.join(archived);
    let to = layout.volume_dir(&folder_name);
    let mut echo_paths = vec![to.clone()];
    for ch in &entry.chapters {
        echo_paths.push(to.join(&ch.file_name));
    }
    store.echo_ops(echo_paths);
    if from.is_dir() {
        rename_path_robust(&from, &to)?;
    } else {
        fs::create_dir_all(&to).map_err(|e| io_err("重建恢复卷目录失败", &e))?;
        // 归档目录缺失时补建其下空章节，保证卷结构完整。
        for chapter in &entry.chapters {
            let _ = atomic_write(&to.join(&chapter.file_name), b"");
        }
    }

    let snapshot = store.meta.clone();
    let volume = VolumeNode {
        volume_id: new_id("vol"),
        title,
        folder_name,
        order,
        updated_at: now,
        chapters: entry.chapters.clone(),
    };
    store.meta.volumes.push(volume.clone());
    if let Err(err) = store.save(now) {
        store.meta = snapshot;
        let _ = rename_path_robust(&to, &from);
        return Err(err);
    }
    let _ = fs::remove_dir_all(dir);
    // 恢复不写入当日码字增量：为每个章节固化“已计入基准”。
    let tree = store.load_tree(now, false)?;
    Ok(RestoreResult {
        tree,
        doc_id: None,
        volume_id: Some(volume.volume_id),
        message: format!("已恢复整卷《{}》", volume.title),
    })
}

fn restore_doc(
    store: &mut BookTreeStore,
    layout: &BookLayout,
    dir: &Path,
    entry: &TrashEntry,
    target: Option<RestoreTarget>,
    now: i64,
) -> Result<RestoreResult> {
    let file_name = entry
        .file_name
        .clone()
        .ok_or_else(|| MewseError::CorruptionRecovered {
            message: format!("回收站条目 {} 缺少正文文件名", entry.trash_id),
        })?;
    let archived = dir.join(&file_name);

    // 解析目标容器：显式 target 优先；否则回落到原卷，再否则回落到草稿箱。
    let (parent, volume_id, parent_title) = resolve_restore_target(store, entry, target)?;

    let dest_dir = match parent {
        NodeParent::Drafts => layout.drafts_dir(),
        NodeParent::Volume => {
            let volume = store
                .find_volume(volume_id.as_deref().unwrap_or_default())
                .ok_or_else(|| MewseError::workspace_not_found("目标卷不存在"))?;
            layout.volume_dir(&volume.folder_name)
        }
    };
    fs::create_dir_all(&dest_dir).map_err(|e| io_err("创建恢复目标目录失败", &e))?;

    let order = match parent {
        NodeParent::Drafts => store.meta.drafts.iter().map(|d| d.order).max().unwrap_or(0) + 1,
        NodeParent::Volume => store
            .find_volume(volume_id.as_deref().unwrap_or_default())
            .map(|v| v.chapters.iter().map(|c| c.order).max().unwrap_or(0) + 1)
            .unwrap_or(1),
    };
    let title = sanitize_title(&entry.title)?;
    let base = format!("{}{}", chapter_prefix(order), title);
    let next_name = unique_name(
        &base,
        Some("txt"),
        &crate::fs::naming::existing_names(&dest_dir),
    );
    let dest = dest_dir.join(&next_name);
    store.echo_op(&dest);
    if archived.is_file() {
        rename_path_robust(&archived, &dest)?;
    } else {
        atomic_write(&dest, b"")?;
    }

    // 恢复只还原归属与总字数，原有字数直接固化到 countedBaseline。
    let restored_doc_id = match entry.doc_id.as_deref() {
        Some(id) if !id.is_empty() && store.find_doc(id).is_none() => id.to_string(),
        _ => new_id("doc"),
    };
    let node = DocNode {
        doc_id: restored_doc_id,
        title,
        file_name: next_name,
        order,
        word_count: entry.word_count,
        counted_baseline: entry.word_count,
        updated_at: now,
    };

    let snapshot = store.meta.clone();
    match parent {
        NodeParent::Drafts => store.meta.drafts.push(node.clone()),
        NodeParent::Volume => {
            let volume = store
                .meta
                .volumes
                .iter_mut()
                .find(|v| Some(v.volume_id.as_str()) == volume_id.as_deref())
                .ok_or_else(|| MewseError::workspace_not_found("目标卷不存在"))?;
            volume.chapters.push(node.clone());
            volume.updated_at = now;
        }
    }
    if let Err(err) = store.save(now) {
        store.meta = snapshot;
        let _ = rename_path_robust(&dest, &archived);
        return Err(err);
    }
    let _ = fs::remove_dir_all(dir);
    let tree = store.load_tree(now, false)?;
    Ok(RestoreResult {
        tree,
        doc_id: Some(node.doc_id),
        volume_id,
        message: format!("已恢复到{parent_title}"),
    })
}

fn resolve_restore_target(
    store: &BookTreeStore,
    entry: &TrashEntry,
    target: Option<RestoreTarget>,
) -> Result<(NodeParent, Option<String>, String)> {
    match target {
        Some(RestoreTarget::Drafts) => Ok((NodeParent::Drafts, None, "灵感与草稿箱".to_string())),
        Some(RestoreTarget::Volume { volume_id }) => {
            let volume = store.find_volume(&volume_id).ok_or_else(|| {
                MewseError::workspace_not_found(format!("目标卷 {volume_id} 不存在"))
            })?;
            Ok((
                NodeParent::Volume,
                Some(volume.volume_id.clone()),
                format!("《{}》", volume.title),
            ))
        }
        Some(RestoreTarget::OriginalVolume) => {
            // “连同原卷一并恢复”必须先恢复整卷；恢复单章时该分支不可用。
            Err(MewseError::invalid_file_name(
                "原卷仍在回收站，请先恢复原卷再恢复该章节",
            ))
        }
        None => {
            // 草稿永远回草稿箱；章节优先回原卷，原卷缺失则回草稿箱并在消息中说明。
            if entry.kind == TrashKind::Draft {
                return Ok((NodeParent::Drafts, None, "灵感与草稿箱".to_string()));
            }
            let Some(parent_id) = entry.original_parent_id.as_deref() else {
                return Ok((NodeParent::Drafts, None, "灵感与草稿箱".to_string()));
            };
            match store.find_volume(parent_id) {
                Some(volume) => Ok((
                    NodeParent::Volume,
                    Some(volume.volume_id.clone()),
                    format!("《{}》", volume.title),
                )),
                None => Ok((NodeParent::Drafts, None, "灵感与草稿箱".to_string())),
            }
        }
    }
}

/* ------------------------------ 彻底删除 ------------------------------ */

/// 彻底删除指定回收站条目（不可逆），并清理关联快照。
pub fn purge_trash_items(
    workspace_root: &Path,
    book_id: &str,
    trash_ids: &[String],
) -> Result<PurgeResult> {
    let store = BookTreeStore::open(workspace_root, book_id)?;
    let layout = BookLayout::new(&store.root);
    let mut removed = 0usize;
    let mut failed = Vec::new();
    for trash_id in trash_ids {
        match load_entry(&layout, trash_id) {
            Ok(entry) => match purge_entry_files(&layout, &entry) {
                Ok(()) => removed += 1,
                Err(err) => failed.push(format!("{trash_id}：{err}")),
            },
            Err(err) => failed.push(format!("{trash_id}：{err}")),
        }
    }
    Ok(PurgeResult { removed, failed })
}

/// 一键清空回收站（不可逆）。
pub fn empty_trash(workspace_root: &Path, book_id: &str) -> Result<PurgeResult> {
    remove_all_trash(workspace_root, book_id)
}

fn remove_all_trash(workspace_root: &Path, book_id: &str) -> Result<PurgeResult> {
    let store = BookTreeStore::open(workspace_root, book_id)?;
    let layout = BookLayout::new(&store.root);
    let entries = load_entries(&layout);
    let mut removed = 0usize;
    let mut failed = Vec::new();
    for entry in entries {
        match purge_entry_files(&layout, &entry) {
            Ok(()) => removed += 1,
            Err(err) => failed.push(format!("{}：{err}", entry.trash_id)),
        }
    }
    Ok(PurgeResult { removed, failed })
}

/// 180 天巡检：清理所有已到期条目，返回清理数量。读取回收站时自动调用。
fn purge_expired(layout: &BookLayout, now: i64) -> usize {
    let mut purged = 0usize;
    for entry in load_entries(layout) {
        if now < entry.expire_at {
            continue;
        }
        if purge_entry_files(layout, &entry).is_ok() {
            purged += 1;
        }
    }
    purged
}

/// 工作台打开作品时的统一入口：加载目录树并顺带执行回收站过期巡检。
pub fn open_book_tree(workspace_root: &Path, book_id: &str, now: i64) -> Result<(BookTree, usize)> {
    let mut store = BookTreeStore::open(workspace_root, book_id)?;
    let layout = BookLayout::new(&store.root);
    let auto_purged = purge_expired(&layout, now);
    let tree = store.load_tree(now, true)?;
    Ok((tree, auto_purged))
}

/// 供 IPC 层复用的当前时间戳。
pub fn current_millis() -> i64 {
    now_ms()
}

/// 保留目录常量重导出，便于前端过滤展示。
pub const RESERVED_DIR_NAMES: [&str; 2] = [TRASH_DIR_NAME, META_DIR_NAME];

/// 快照目录常量重导出。
pub const SNAPSHOT_DIR_NAME: &str = SNAPSHOTS_DIR_NAME;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::library::{create_book, mount_workspace, CreateBookInput};
    use crate::book::tree::BookTreeStore;

    const T0: i64 = 1_795_000_000_000;
    const DAY: i64 = 86_400_000;

    fn workspace() -> tempfile::TempDir {
        let dir = crate::test_support::tempdir();
        mount_workspace(dir.path()).unwrap();
        dir
    }

    fn new_book(root: &Path, title: &str) -> String {
        create_book(
            root,
            CreateBookInput {
                title: title.to_string(),
                author: String::new(),
                summary: String::new(),
                status: "serializing".to_string(),
                cover_preset: "tide".to_string(),
            },
            T0,
        )
        .unwrap()
        .book_id
    }

    fn doc_id(root: &Path, book_id: &str, index: usize) -> String {
        let store = BookTreeStore::open(root, book_id).unwrap();
        store.meta.volumes[0].chapters[index].doc_id.clone()
    }

    fn volume_id(root: &Path, book_id: &str, index: usize) -> String {
        let store = BookTreeStore::open(root, book_id).unwrap();
        store.meta.volumes[index].volume_id.clone()
    }

    #[test]
    fn remaining_days_uses_ceiling_and_never_goes_negative() {
        assert_eq!(remaining_days(T0 + DAY, T0), 1);
        assert_eq!(remaining_days(T0 + DAY + 1, T0), 2);
        assert_eq!(remaining_days(T0, T0), 0);
        assert_eq!(remaining_days(T0 - DAY * 3, T0), 0);
    }

    #[test]
    fn soft_delete_doc_moves_file_into_trash_and_records_metadata() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc = doc_id(dir.path(), &book_id, 0);
        let source = dir.path().join("雾港来信/01_第一卷/001_第一章.txt");
        crate::fs::encoding::write_plain_text(&source, "雨还没停。").unwrap();

        let (tree, entry) = soft_delete_doc(dir.path(), &book_id, &doc, T0).unwrap();
        assert!(tree.volumes[0].chapters.is_empty());
        assert_eq!(entry.kind, TrashKind::Chapter);
        assert_eq!(entry.title, "第一章");
        assert_eq!(entry.expire_at, T0 + 180 * DAY);
        assert!(!source.exists(), "软删除不得留在活动目录");
        let archived = dir
            .path()
            .join(format!("雾港来信/_trash/{}", entry.trash_id))
            .join("001_第一章.txt");
        assert!(archived.is_file(), "正文应原样保留在回收站");
        assert_eq!(
            crate::fs::encoding::read_plain_text(&archived).unwrap(),
            "雨还没停。\n"
        );
    }

    #[test]
    fn soft_delete_last_volume_is_rejected() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let volume = volume_id(dir.path(), &book_id, 0);
        let err = soft_delete_volume(dir.path(), &book_id, &volume, T0).unwrap_err();
        assert!(matches!(err, MewseError::InvalidFileName { .. }));
        assert!(dir.path().join("雾港来信/01_第一卷").is_dir());
    }

    #[test]
    fn soft_delete_volume_archives_entire_directory() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let mut store = BookTreeStore::open(dir.path(), &book_id).unwrap();
        let second = store.create_volume("远海", T0).unwrap();
        store
            .create_doc(NodeParent::Volume, Some(&second.volume_id), "离港之前", T0)
            .unwrap();

        let (tree, entry) =
            soft_delete_volume(dir.path(), &book_id, &second.volume_id, T0).unwrap();
        assert_eq!(tree.volumes.len(), 1);
        assert_eq!(entry.kind, TrashKind::Volume);
        assert_eq!(entry.chapters.len(), 1);
        assert!(!dir.path().join("雾港来信/02_远海").exists());
        let archived = dir
            .path()
            .join(format!("雾港来信/_trash/{}", entry.trash_id))
            .join("02_远海");
        assert!(archived.join("001_离港之前.txt").is_file());
    }

    #[test]
    fn restore_chapter_to_original_volume_keeps_word_baseline() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc = doc_id(dir.path(), &book_id, 0);
        // 手动写入字数，验证恢复后进入 countedBaseline 而非当日增量。
        {
            let mut store = BookTreeStore::open(dir.path(), &book_id).unwrap();
            for slot in store.meta.volumes[0].chapters.iter_mut() {
                if slot.doc_id == doc {
                    slot.word_count = 1234;
                }
            }
            store.save(T0).unwrap();
        }
        let (_, entry) = soft_delete_doc(dir.path(), &book_id, &doc, T0).unwrap();
        let result =
            restore_trash_item(dir.path(), &book_id, &entry.trash_id, None, T0 + DAY).unwrap();
        let restored = &result.tree.volumes[0].chapters[0];
        assert_eq!(restored.word_count, 1234);
        assert_eq!(restored.counted_baseline, 1234);
        assert_eq!(restored.title, "第一章");
        assert!(dir
            .path()
            .join("雾港来信/01_第一卷/001_第一章.txt")
            .is_file());
    }

    #[test]
    fn restore_chapter_falls_back_to_drafts_when_original_volume_is_gone() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let mut store = BookTreeStore::open(dir.path(), &book_id).unwrap();
        let second = store.create_volume("远海", T0).unwrap();
        let chapter = store
            .create_doc(NodeParent::Volume, Some(&second.volume_id), "离港之前", T0)
            .unwrap();

        // 先把单章单独删进回收站，再把整卷（此时已空）删掉：原卷因此不在活动目录树。
        let (_, chapter_entry) =
            soft_delete_doc(dir.path(), &book_id, &chapter.doc_id, T0).unwrap();
        soft_delete_volume(dir.path(), &book_id, &second.volume_id, T0).unwrap();

        let guidance =
            restore_guidance(dir.path(), &book_id, &chapter_entry.trash_id, T0 + DAY).unwrap();
        assert_eq!(guidance.available_volumes.len(), 1);
        assert!(guidance.can_restore_to_drafts);

        let result = restore_trash_item(
            dir.path(),
            &book_id,
            &chapter_entry.trash_id,
            Some(RestoreTarget::Drafts),
            T0 + DAY,
        )
        .unwrap();
        assert_eq!(result.tree.drafts.len(), 1);
        assert_eq!(result.tree.drafts[0].title, "离港之前");
        assert!(dir
            .path()
            .join(format!(
                "雾港来信/00_灵感与草稿箱/{}",
                result.tree.drafts[0].file_name
            ))
            .is_file());
    }

    #[test]
    fn restore_whole_volume_appends_suffix_when_title_conflicts() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let mut store = BookTreeStore::open(dir.path(), &book_id).unwrap();
        let second = store.create_volume("远海", T0).unwrap();
        let (_, entry) = soft_delete_volume(dir.path(), &book_id, &second.volume_id, T0).unwrap();
        // 删掉后重新建一个同名卷，恢复时必须自动加后缀而非覆盖。
        let mut store = BookTreeStore::open(dir.path(), &book_id).unwrap();
        store.create_volume("远海", T0).unwrap();

        let result =
            restore_trash_item(dir.path(), &book_id, &entry.trash_id, None, T0 + DAY).unwrap();
        let restored = result.tree.volumes.last().unwrap();
        assert_eq!(restored.title, "远海");
        assert_ne!(restored.folder_name, "02_远海");
        assert!(dir
            .path()
            .join(format!("雾港来信/{}", restored.folder_name))
            .is_dir());
    }

    #[test]
    fn purge_removes_entry_directory_and_snapshots() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc = doc_id(dir.path(), &book_id, 0);
        let snapshot_dir = dir.path().join(format!("雾港来信/_meta/snapshots/{doc}"));
        fs::create_dir_all(&snapshot_dir).unwrap();
        fs::write(snapshot_dir.join("001.json"), b"{}").unwrap();

        let (_, entry) = soft_delete_doc(dir.path(), &book_id, &doc, T0).unwrap();
        let trash_dir = dir
            .path()
            .join(format!("雾港来信/_trash/{}", entry.trash_id));
        assert!(trash_dir.is_dir());

        let result =
            purge_trash_items(dir.path(), &book_id, std::slice::from_ref(&entry.trash_id)).unwrap();
        assert_eq!(result.removed, 1);
        assert!(result.failed.is_empty());
        assert!(!trash_dir.exists());
        assert!(
            !snapshot_dir.exists(),
            "彻底删除单章必须同步清理其 _meta/snapshots/<docId> 快照目录"
        );
        assert!(list_trash(dir.path(), &book_id, T0)
            .unwrap()
            .items
            .is_empty());
    }

    #[test]
    fn empty_trash_removes_everything() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc = doc_id(dir.path(), &book_id, 0);
        soft_delete_doc(dir.path(), &book_id, &doc, T0).unwrap();
        let result = empty_trash(dir.path(), &book_id).unwrap();
        assert_eq!(result.removed, 1);
        assert!(list_trash(dir.path(), &book_id, T0)
            .unwrap()
            .items
            .is_empty());
    }

    /// 验收标准第 4 条：180 天到期边界必须在读取时静默清理，且到期前绝不误删。
    #[test]
    fn expired_items_are_purged_exactly_after_180_days() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc = doc_id(dir.path(), &book_id, 0);
        let (_, entry) = soft_delete_doc(dir.path(), &book_id, &doc, T0).unwrap();
        let trash_dir = dir
            .path()
            .join(format!("雾港来信/_trash/{}", entry.trash_id));

        // 到期前 1 毫秒：仍在回收站。
        let listing = list_trash(dir.path(), &book_id, entry.expire_at - 1).unwrap();
        assert_eq!(listing.items.len(), 1);
        assert_eq!(listing.auto_purged, 0);
        assert!(trash_dir.is_dir());

        // 恰好到期：自动清理。
        let listing = list_trash(dir.path(), &book_id, entry.expire_at).unwrap();
        assert!(listing.items.is_empty());
        assert_eq!(listing.auto_purged, 1);
        assert!(!trash_dir.exists());
    }

    #[test]
    fn preview_reads_archived_content_without_touching_disk() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc = doc_id(dir.path(), &book_id, 0);
        let source = dir.path().join("雾港来信/01_第一卷/001_第一章.txt");
        crate::fs::encoding::write_plain_text(&source, "第一段\n第二段").unwrap();
        let (_, entry) = soft_delete_doc(dir.path(), &book_id, &doc, T0).unwrap();

        let (item, text) = preview_trash_item(dir.path(), &book_id, &entry.trash_id, T0).unwrap();
        assert_eq!(item.entry.title, "第一章");
        assert_eq!(text, "第一段\n第二段\n");
        // 预览是只读的：条目仍完整保留。
        assert!(list_trash(dir.path(), &book_id, T0).unwrap().items.len() == 1);
    }
}
