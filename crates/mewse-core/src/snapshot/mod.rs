//! 章节历史快照：手动 / 按日自动 / 保护快照的落盘、列举、读取、Diff 与回退。
//!
//! **目录布局**（架构设计 §4.2-5）：`<书库>/<作品>/_meta/snapshots/<docId>/<snapId>.json`
//! 与同名 `<snapId>.txt`。JSON 存元数据并充当「提交标记」，`.txt` 存纯净 `UTF-8` 正文（无 BOM），
//! 每条快照独立成对文件，跨设备同步时直接按 `snapId` 做幂等并集，永远不会产生单文件合并冲突。
//!
//! **写入顺序**：先写 `.txt` 再写 `.json`。若中途失败只会留下一个没有元数据的孤立 `.txt`，
//! 列举时因缺少 `.json` 而被跳过，绝不会出现「有元数据却没有正文」的坏快照。
//!
//! **snapId 规则**：`<yyyyMMdd-HHmmss>-<8 位短 uuid>`（如 `20261122-213045-9f3ac2b1`），
//! 字典序即时间序，便于按名称倒序列举。

pub mod diff;

use std::path::{Path, PathBuf};

use chrono::{Local, TimeZone};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

use crate::book::meta::BookLayout;
use crate::book::tree::BookTreeStore;
use crate::doc::{content_sha256, SaveCoordinator, SaveDocumentInput};
use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::atomic_write;
use crate::fs::encoding::{decode_bytes, normalize_newlines};
use crate::stats::{count_text_words, today_date_key};

pub use diff::{
    diff_texts, DiffRow, DiffRowKind, DiffSegment, DiffSummary, SnapshotDiff, MAX_DIFF_LINES,
    MAX_LCS_CELLS, MAX_TOKEN_CELLS,
};

/// 自动快照触发阈值（有效字数变动量）。
pub const AUTO_ROLL_THRESHOLD: u64 = 300;
/// 手动快照缺省备注。
pub const DEFAULT_MANUAL_NOTE: &str = "手动保存的版本";
/// 自动快照缺省备注。
pub const DEFAULT_AUTO_NOTE: &str = "自动快照";
/// 回退前保护快照备注。
pub const PRE_REVERT_NOTE: &str = "回退前自动保护";
/// 快照正文扩展名（含点号）。
const SNAPSHOT_TEXT_SUFFIX: &str = ".txt";
/// 快照元数据扩展名（含点号）。
const SNAPSHOT_META_SUFFIX: &str = ".json";

/// 快照来源类型。序列化为 `manual` / `auto` / `conflict_local` / `conflict_cloud` /
/// `pre_revert` / `pre_cloud_update`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SnapshotKind {
    /// 用户手动创建。
    Manual,
    /// 按日滚动策略自动创建。
    Auto,
    /// 冲突仲裁中留存下来的本地版本。
    ConflictLocal,
    /// 冲突仲裁中留存下来的云端版本。
    ConflictCloud,
    /// 回退（恢复历史版本）前的强制保护。
    PreRevert,
    /// 从云端更新覆盖本地前的保护。
    PreCloudUpdate,
}

impl SnapshotKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Manual => "manual",
            Self::Auto => "auto",
            Self::ConflictLocal => "conflict_local",
            Self::ConflictCloud => "conflict_cloud",
            Self::PreRevert => "pre_revert",
            Self::PreCloudUpdate => "pre_cloud_update",
        }
    }

    /// 宽松解析前端文案/字符串；未知值按手动快照处理（不阻断用户操作）。
    pub fn parse_lossy(raw: &str) -> Self {
        match raw.trim() {
            "auto" => Self::Auto,
            "conflict_local" => Self::ConflictLocal,
            "conflict_cloud" => Self::ConflictCloud,
            "pre_revert" => Self::PreRevert,
            "pre_cloud_update" => Self::PreCloudUpdate,
            _ => Self::Manual,
        }
    }
}

/// 快照元数据（`<snapId>.json` 的内容）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotMeta {
    pub snap_id: String,
    pub doc_id: String,
    pub kind: SnapshotKind,
    pub note: String,
    pub word_count: u64,
    pub cjk_count: u64,
    pub created_at: i64,
    /// 自动快照所属自然日（`YYYY-MM-DD`）；其他类型为 `null`。
    pub auto_roll_date: Option<String>,
    pub device_id: String,
    pub content_hash: String,
}

/// 快照元数据 + 正文。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotPayload {
    pub meta: SnapshotMeta,
    pub content: String,
}

/// 回退结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotRestoreResult {
    /// 恢复后写入文档的正文（已归一化换行）。
    pub content: String,
    /// 回退前为当前正文强制留存的 `pre_revert` 保护快照。
    pub protection: SnapshotMeta,
    pub saved_hash: String,
    pub word_count: u64,
    pub cjk_count: u64,
    pub today_doc_delta: i64,
    pub book_total_words: u64,
}

/// 计算某文档的快照目录：`<书库>/<作品>/_meta/snapshots/<docId>`。
fn snapshot_dir(layout: &BookLayout, doc_id: &str) -> PathBuf {
    layout.snapshots_dir().join(doc_id)
}

/// 校验快照 ID 只含 `[A-Za-z0-9-]`，杜绝路径穿越（如 `..`、`/`、`\`）。
fn validate_snap_id(snap_id: &str) -> Result<()> {
    if snap_id.is_empty() {
        return Err(MewseError::invalid_file_name("快照 ID 不能为空"));
    }
    if !snap_id
        .chars()
        .all(|ch| ch.is_ascii_alphanumeric() || ch == '-')
    {
        return Err(MewseError::invalid_file_name(format!(
            "快照 ID 含非法字符：{snap_id}"
        )));
    }
    Ok(())
}

/// 记录一个合法路径组件（路径必须以单个普通段结束）。
fn validate_path_segment(value: &str, label: &str) -> Result<()> {
    if value.is_empty()
        || value == "."
        || value == ".."
        || value.contains('/')
        || value.contains('\\')
    {
        return Err(MewseError::invalid_file_name(format!(
            "{label}不合法：{value}"
        )));
    }
    Ok(())
}

/// 由时间戳与随机段生成 `snapId`：`<yyyyMMdd-HHmmss>-<8 位短 uuid>`。
///
/// `nonce` 供测试注入；传空串时随机生成。
pub fn make_snap_id(now_ms: i64, nonce: &str) -> String {
    let stamp = Local
        .timestamp_millis_opt(now_ms)
        .single()
        .map(|dt| dt.format("%Y%m%d-%H%M%S").to_string())
        // 时间戳越界时退化为 1970 起点，保证永远能生成可排序 ID。
        .unwrap_or_else(|| "19700101-000000".to_string());
    let suffix = if nonce.is_empty() {
        Uuid::new_v4().simple().to_string()
    } else {
        nonce.to_string()
    };
    let short: String = suffix
        .chars()
        .filter(|ch| ch.is_ascii_alphanumeric())
        .take(8)
        .collect();
    let short = if short.len() == 8 {
        short
    } else {
        let raw = Uuid::new_v4().simple().to_string();
        raw[..8].to_string()
    };
    format!("{stamp}-{short}")
}

/// 列举某文档的全部快照元数据，按时间倒序（`snapId` 倒序等价于时间倒序）。
///
/// 目录不存在返回空；单个损坏的 `.json` 只跳过自身，绝不让整个抽屉失败。
pub fn list_snapshots(
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
) -> Result<Vec<SnapshotMeta>> {
    validate_path_segment(doc_id, "文档 ID")?;
    let store = BookTreeStore::open(workspace_root, book_id)?;
    let layout = BookLayout::new(&store.root);
    let dir = snapshot_dir(&layout, doc_id);
    if !dir.is_dir() {
        return Ok(Vec::new());
    }
    let entries = std::fs::read_dir(&dir).map_err(|e| io_err("读取快照目录失败", &e))?;
    let mut metas = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        if path.extension().and_then(|e| e.to_str()) != Some("json") {
            continue;
        }
        // 损坏的快照只跳过自身：抽屉必须能在部分文件损坏时照常打开。
        let Ok(bytes) = std::fs::read(&path) else {
            continue;
        };
        let Ok(meta) = serde_json::from_slice::<SnapshotMeta>(&bytes) else {
            continue;
        };
        if meta.doc_id != doc_id {
            continue;
        }
        metas.push(meta);
    }
    metas.sort_by(|a, b| {
        b.snap_id
            .cmp(&a.snap_id)
            .then(b.created_at.cmp(&a.created_at))
    });
    Ok(metas)
}

/// 为当前正文创建一条快照并返回其元数据。
///
/// 副作用：在 `_meta/snapshots/<docId>/` 下写 `<snapId>.txt` 与 `<snapId>.json`，
/// 均经 [`atomic_write`]；`kind = Auto` 时 `auto_roll_date` 记为 `now_ms` 所在自然日。
#[allow(clippy::too_many_arguments)]
pub fn create_snapshot(
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
    content: &str,
    kind: SnapshotKind,
    note: &str,
    device_id: &str,
    now_ms: i64,
) -> Result<SnapshotMeta> {
    let snap_id = make_snap_id(now_ms, "");
    create_snapshot_with_id(
        workspace_root,
        book_id,
        doc_id,
        content,
        kind,
        note,
        device_id,
        now_ms,
        &snap_id,
        None,
    )
}

/// 与 [`create_snapshot`] 相同，但允许注入 `snap_id` 与 `auto_roll_date`（主要供测试与自动滚动复用）。
#[allow(clippy::too_many_arguments)]
pub fn create_snapshot_with_id(
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
    content: &str,
    kind: SnapshotKind,
    note: &str,
    device_id: &str,
    now_ms: i64,
    snap_id: &str,
    auto_roll_date: Option<&str>,
) -> Result<SnapshotMeta> {
    validate_path_segment(doc_id, "文档 ID")?;
    validate_snap_id(snap_id)?;
    let store = BookTreeStore::open(workspace_root, book_id)?;
    let layout = BookLayout::new(&store.root);
    let dir = snapshot_dir(&layout, doc_id);
    let normalized = normalize_newlines(content);
    let stats = count_text_words(&normalized);
    let meta = SnapshotMeta {
        snap_id: snap_id.to_string(),
        doc_id: doc_id.to_string(),
        kind,
        note: note.trim().to_string(),
        word_count: stats.effective,
        cjk_count: stats.cjk,
        created_at: now_ms,
        auto_roll_date: auto_roll_date.map(str::to_string),
        device_id: device_id.to_string(),
        content_hash: content_sha256(normalized.as_bytes()),
    };
    write_snapshot_files(&dir, &meta, &normalized)?;
    Ok(meta)
}

/// 写一对快照文件：先 `.txt`（正文），后 `.json`（提交标记）。
fn write_snapshot_files(dir: &Path, meta: &SnapshotMeta, content: &str) -> Result<()> {
    std::fs::create_dir_all(dir).map_err(|e| io_err("创建快照目录失败", &e))?;
    let text_path = dir.join(format!("{}{SNAPSHOT_TEXT_SUFFIX}", meta.snap_id));
    let meta_path = dir.join(format!("{}{SNAPSHOT_META_SUFFIX}", meta.snap_id));
    atomic_write(&text_path, content.as_bytes())?;
    let bytes = serde_json::to_vec_pretty(meta)
        .map_err(|e| MewseError::internal_io(format!("序列化快照元数据失败：{e}")))?;
    atomic_write(&meta_path, &bytes)
}

/// 读取快照元数据与正文。
///
/// `snap_id` 只允许 `[A-Za-z0-9-]`；缺失或损坏时返回 [`MewseError::workspace_not_found`] /
/// [`MewseError::CorruptionRecovered`]，不会静默返回空正文。
pub fn read_snapshot(
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
    snap_id: &str,
) -> Result<SnapshotPayload> {
    validate_path_segment(doc_id, "文档 ID")?;
    validate_snap_id(snap_id)?;
    let store = BookTreeStore::open(workspace_root, book_id)?;
    let layout = BookLayout::new(&store.root);
    let dir = snapshot_dir(&layout, doc_id);
    let meta_path = dir.join(format!("{snap_id}{SNAPSHOT_META_SUFFIX}"));
    if !meta_path.is_file() {
        return Err(MewseError::workspace_not_found(format!(
            "快照 {snap_id} 不存在"
        )));
    }
    let text_path = dir.join(format!("{snap_id}{SNAPSHOT_TEXT_SUFFIX}"));
    if !text_path.is_file() {
        // `.json` 存在但 `.txt` 缺失：正文不可信，明确报损坏而不是静默回退为空正文，
        // 否则「回退此版本」会把用户的整章正文清空。
        return Err(MewseError::CorruptionRecovered {
            message: format!("快照 {snap_id} 的正文文件缺失：{}", text_path.display()),
        });
    }
    let bytes = std::fs::read(&meta_path).map_err(|e| io_err("读取快照元数据失败", &e))?;
    let meta = serde_json::from_slice::<SnapshotMeta>(&bytes).map_err(|e| {
        MewseError::CorruptionRecovered {
            message: format!("快照元数据无法解析（{}）：{e}", meta_path.display()),
        }
    })?;
    let content = read_snapshot_text(&dir, snap_id)?;
    Ok(SnapshotPayload { meta, content })
}

/// 读取快照 `.txt` 正文（嗅探编码 + 归一化换行）。调用方需先确认文件存在。
fn read_snapshot_text(dir: &Path, snap_id: &str) -> Result<String> {
    let text_path = dir.join(format!("{snap_id}{SNAPSHOT_TEXT_SUFFIX}"));
    let bytes = std::fs::read(&text_path).map_err(|e| io_err("读取快照正文失败", &e))?;
    Ok(normalize_newlines(&decode_bytes(&bytes).0))
}

/// 读取当前磁盘上的文档正文（归一化换行；文件缺失视为空正文）。
fn read_doc_content(workspace_root: &Path, book_id: &str, doc_id: &str) -> Result<String> {
    let store = BookTreeStore::open(workspace_root, book_id)?;
    let (parent, volume_id, node) = store
        .find_doc(doc_id)
        .ok_or_else(|| MewseError::workspace_not_found(format!("文档 {doc_id} 不在当前作品中")))?;
    let path = store.doc_path(&node, parent, volume_id.as_deref())?;
    if !path.is_file() {
        return Ok(String::new());
    }
    let bytes = std::fs::read(&path)
        .map_err(|e| MewseError::internal_io(format!("读取章节正文失败：{e}")))?;
    Ok(normalize_newlines(&decode_bytes(&bytes).0))
}

/// 自动快照阈值：有效字数变动达到该值即触发（300 字）。
pub fn auto_roll_threshold() -> u64 {
    AUTO_ROLL_THRESHOLD
}

/// 按日滚动策略检查是否需要生成/更新自动快照，返回被创建或更新的快照（未触发返回 `None`）。
///
/// 规则：
/// 1. 取该文档最新一条 `kind = Auto` 的快照；
/// 2. 若该自动快照的 `auto_roll_date` 已是今日，且与当前字数差 `< 300` → 不触发；
/// 3. 若今日尚无自动快照：与「最近一次任意快照」字数差 `>= 300`，或没有任何快照且当前字数
///    `>= 300` → 新建一条今日自动快照；
/// 4. 若今日已有自动快照但相对它继续变动 `>= 300` → **原地覆盖**当日滚动快照
///    （同一 `snapId` 重写 `.txt` 与 `.json`，`auto_roll_date` 保持今日），保证「同一天最多一条 auto」。
///
/// 副作用：可能写盘（新建或覆盖）；写盘失败直接返回错误，不影响文档本身。
#[allow(clippy::too_many_arguments)]
pub fn maybe_auto_snapshot(
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
    current_content: &str,
    device_id: &str,
    now_ms: i64,
    date_key: &str,
) -> Result<Option<SnapshotMeta>> {
    let normalized = normalize_newlines(current_content);
    let current_words = count_text_words(&normalized).effective;
    let metas = list_snapshots(workspace_root, book_id, doc_id)?;
    let latest_auto = metas.iter().find(|meta| meta.kind == SnapshotKind::Auto);
    let latest_any = metas.first();

    if let Some(auto) = latest_auto {
        if auto.auto_roll_date.as_deref() == Some(date_key) {
            let drift = current_words.abs_diff(auto.word_count);
            if drift < AUTO_ROLL_THRESHOLD {
                // 今日已有滚动快照且变动未达阈值：无需动作（同日最多一条）。
                return Ok(None);
            }
            // 达阈值：原地覆盖当日滚动快照，`snapId` 与 `auto_roll_date` 保持不变。
            let store = BookTreeStore::open(workspace_root, book_id)?;
            let layout = BookLayout::new(&store.root);
            let dir = snapshot_dir(&layout, doc_id);
            let stats = count_text_words(&normalized);
            let updated = SnapshotMeta {
                snap_id: auto.snap_id.clone(),
                doc_id: doc_id.to_string(),
                kind: SnapshotKind::Auto,
                note: DEFAULT_AUTO_NOTE.to_string(),
                word_count: stats.effective,
                cjk_count: stats.cjk,
                created_at: now_ms,
                auto_roll_date: Some(date_key.to_string()),
                device_id: device_id.to_string(),
                content_hash: content_sha256(normalized.as_bytes()),
            };
            write_snapshot_files(&dir, &updated, &normalized)?;
            return Ok(Some(updated));
        }
        // 今日尚无自动快照：与最近一次任意快照比较字数差。
        let reference_words = latest_any.map_or(0, |meta| meta.word_count);
        if current_words.abs_diff(reference_words) >= AUTO_ROLL_THRESHOLD {
            return create_auto_snapshot(
                workspace_root,
                book_id,
                doc_id,
                &normalized,
                device_id,
                now_ms,
                date_key,
            )
            .map(Some);
        }
        return Ok(None);
    }

    // 从未有过自动快照：与最近一次任意快照比较；完全没有快照时以 0 为基准。
    let reference_words = latest_any.map_or(0, |meta| meta.word_count);
    if current_words >= AUTO_ROLL_THRESHOLD
        && current_words.abs_diff(reference_words) >= AUTO_ROLL_THRESHOLD
    {
        return create_auto_snapshot(
            workspace_root,
            book_id,
            doc_id,
            &normalized,
            device_id,
            now_ms,
            date_key,
        )
        .map(Some);
    }
    Ok(None)
}

/// 新建一条今日自动快照。
fn create_auto_snapshot(
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
    normalized: &str,
    device_id: &str,
    now_ms: i64,
    date_key: &str,
) -> Result<SnapshotMeta> {
    let snap_id = make_snap_id(now_ms, "");
    create_snapshot_with_id(
        workspace_root,
        book_id,
        doc_id,
        normalized,
        SnapshotKind::Auto,
        DEFAULT_AUTO_NOTE,
        device_id,
        now_ms,
        &snap_id,
        Some(date_key),
    )
}

/// 回退到指定历史快照。
///
/// 流程（功能设计 §4.6-3）：
/// 1. 读取所选快照正文；
/// 2. 读取当前磁盘正文（归一化换行）；
/// 3. **无条件**为当前正文创建 `pre_revert` 保护快照（正文为空或与所选快照完全相同时同样创建）；
/// 4. 用 [`SaveCoordinator::save_document_with_date`] 写回正文，保证 `book.json` 字数与
///    `daily_stats` 口径一致（回退修正的字数会如实计入当日净增，与保存语义相同）。
///
/// 副作用：新增一条保护快照、覆写文档 `.txt`、更新 `book.json` 与 `daily_stats.json`。
#[allow(clippy::too_many_arguments)]
pub fn restore_snapshot(
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
    snap_id: &str,
    device_id: &str,
    now_ms: i64,
    date_key: &str,
) -> Result<SnapshotRestoreResult> {
    let coordinator = SaveCoordinator::new();
    restore_snapshot_with_coordinator(
        &coordinator,
        workspace_root,
        book_id,
        doc_id,
        snap_id,
        device_id,
        now_ms,
        date_key,
    )
}

/// 复用共享 [`SaveCoordinator`] 执行快照回退，使内部写入锁（`EchoGuard`）与写盘锁生效。
#[allow(clippy::too_many_arguments)]
pub fn restore_snapshot_with_coordinator(
    coordinator: &SaveCoordinator,
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
    snap_id: &str,
    device_id: &str,
    now_ms: i64,
    date_key: &str,
) -> Result<SnapshotRestoreResult> {
    let payload = read_snapshot(workspace_root, book_id, doc_id, snap_id)?;
    let current = read_doc_content(workspace_root, book_id, doc_id)?;

    // 保护快照必须先于覆写落盘：即便后续保存失败，用户当前正文也已留存。
    let protection_snap_id = make_snap_id(now_ms, "");
    let protection = create_snapshot_with_id(
        workspace_root,
        book_id,
        doc_id,
        &current,
        SnapshotKind::PreRevert,
        PRE_REVERT_NOTE,
        device_id,
        now_ms,
        &protection_snap_id,
        None,
    )?;

    let saved = coordinator.save_document_with_date(
        workspace_root,
        device_id,
        &SaveDocumentInput {
            book_id: book_id.to_string(),
            doc_id: doc_id.to_string(),
            content: payload.content.clone(),
            expected_hash: None,
        },
        now_ms,
        date_key,
    )?;

    Ok(SnapshotRestoreResult {
        content: payload.content,
        protection,
        saved_hash: saved.saved_hash,
        word_count: saved.word_count,
        cjk_count: saved.cjk_count,
        today_doc_delta: saved.today_doc_delta,
        book_total_words: saved.book_total_words,
    })
}

/// 删除某文档的全部快照（回收站彻底删除时调用），返回删除的文件条目数。
///
/// 目录不存在返回 0；删除失败会向上返回错误，由调用方决定是否中断。
pub fn delete_snapshots_for_doc(
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
) -> Result<usize> {
    validate_path_segment(doc_id, "文档 ID")?;
    let store = BookTreeStore::open(workspace_root, book_id)?;
    let layout = BookLayout::new(&store.root);
    let dir = snapshot_dir(&layout, doc_id);
    if !dir.is_dir() {
        return Ok(0);
    }
    let mut removed = 0usize;
    let entries = std::fs::read_dir(&dir).map_err(|e| io_err("读取快照目录失败", &e))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        std::fs::remove_file(&path).map_err(|e| io_err("删除快照文件失败", &e))?;
        removed += 1;
    }
    // 目录清空后一并移除，避免 `_meta/snapshots/` 下堆积空目录。
    let _ = std::fs::remove_dir(&dir);
    Ok(removed)
}

/// 生成 `YYYY-MM-DD` 自然日键（与统计口径一致，便于上层注入测试）。
pub fn date_key_of(now_ms: i64) -> String {
    Local
        .timestamp_millis_opt(now_ms)
        .single()
        .map(|dt| dt.format("%Y-%m-%d").to_string())
        .unwrap_or_else(today_date_key)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::library::{create_book, mount_workspace, CreateBookInput};

    /// 2026-11-22 前后，与文档示例时间同量级。
    const T0: i64 = 1_795_000_000_000;
    const HOUR: i64 = 3_600_000;
    const DAY: i64 = 86_400_000;
    const DEV: &str = "dev-test01";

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

    fn first_doc_id(root: &Path, book_id: &str) -> String {
        let store = BookTreeStore::open(root, book_id).unwrap();
        store.meta.volumes[0].chapters[0].doc_id.clone()
    }

    fn chapter_path(root: &Path, title: &str) -> PathBuf {
        root.join(title).join("01_第一卷").join("001_第一章.txt")
    }

    fn save_doc(root: &Path, book_id: &str, doc_id: &str, content: &str, now_ms: i64) {
        SaveCoordinator::new()
            .save_document_with_date(
                root,
                DEV,
                &SaveDocumentInput {
                    book_id: book_id.to_string(),
                    doc_id: doc_id.to_string(),
                    content: content.to_string(),
                    expected_hash: None,
                },
                now_ms,
                "2026-11-22",
            )
            .unwrap();
    }

    #[test]
    fn snap_id_sorts_by_time_and_is_filesystem_safe() {
        let first = make_snap_id(T0, "9f3ac2b1");
        let second = make_snap_id(T0 + DAY, "9f3ac2b1");
        assert_eq!(first.len(), 24, "实际：{first}");
        assert!(first < second, "snapId 字典序必须等于时间序");
        assert!(first
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-'));
        // 非法随机段自动回落到 8 位随机 uuid，仍然合法。
        let fallback = make_snap_id(T0, "!!");
        assert_eq!(fallback.len(), 24);
        assert!(fallback
            .chars()
            .all(|ch| ch.is_ascii_alphanumeric() || ch == '-'));
    }

    #[test]
    fn create_list_and_read_roundtrip() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc_id = first_doc_id(dir.path(), &book_id);
        let content = "雨还没停。\n灯塔熄灭了。";

        let meta = create_snapshot(
            dir.path(),
            &book_id,
            &doc_id,
            content,
            SnapshotKind::Manual,
            " 手动保存的版本 ",
            DEV,
            T0,
        )
        .unwrap();
        assert_eq!(meta.kind, SnapshotKind::Manual);
        assert_eq!(meta.note, "手动保存的版本");
        assert_eq!(meta.word_count, 11);
        assert_eq!(meta.cjk_count, 9);
        assert!(meta.auto_roll_date.is_none());
        assert_eq!(meta.device_id, DEV);
        assert_eq!(meta.content_hash, content_sha256(content.as_bytes()));

        // 元数据与正文成对落在 `_meta/snapshots/<docId>/` 下。
        let snap_dir = dir.path().join("雾港来信/_meta/snapshots").join(&doc_id);
        assert!(snap_dir.join(format!("{}.json", meta.snap_id)).is_file());
        let raw_text = std::fs::read(snap_dir.join(format!("{}.txt", meta.snap_id))).unwrap();
        assert_eq!(raw_text, content.as_bytes(), "正文必须是纯净 UTF-8 无 BOM");

        let json =
            std::fs::read_to_string(snap_dir.join(format!("{}.json", meta.snap_id))).unwrap();
        assert!(json.contains("\"snapId\""));
        assert!(json.contains("\"wordCount\""));
        assert!(json.contains("\"autoRollDate\""));
        assert!(json.contains("\"kind\": \"manual\""));

        let listed = list_snapshots(dir.path(), &book_id, &doc_id).unwrap();
        assert_eq!(listed, vec![meta.clone()]);

        let payload = read_snapshot(dir.path(), &book_id, &doc_id, &meta.snap_id).unwrap();
        assert_eq!(payload.meta, meta);
        assert_eq!(payload.content, content);
    }

    #[test]
    fn list_returns_empty_for_missing_dir_and_skips_corrupt_json() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc_id = first_doc_id(dir.path(), &book_id);
        assert!(list_snapshots(dir.path(), &book_id, &doc_id)
            .unwrap()
            .is_empty());

        let good = create_snapshot(
            dir.path(),
            &book_id,
            &doc_id,
            "第一段",
            SnapshotKind::Manual,
            "手动保存的版本",
            DEV,
            T0,
        )
        .unwrap();
        // 一个损坏的元数据文件不得让整个抽屉失败。
        let snap_dir = dir.path().join("雾港来信/_meta/snapshots").join(&doc_id);
        std::fs::write(
            snap_dir.join("20260101-000000-deadbeef.json"),
            b"<<<not json",
        )
        .unwrap();
        // 元数据缺失的孤立 `.txt` 同样被跳过。
        std::fs::write(snap_dir.join("20260101-000000-cafebabe.txt"), b"orphan").unwrap();

        let listed = list_snapshots(dir.path(), &book_id, &doc_id).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(listed[0].snap_id, good.snap_id);
        assert_eq!(
            list_snapshots(dir.path(), &book_id, "doc-missing")
                .unwrap()
                .len(),
            0
        );
    }

    #[test]
    fn snapshot_ids_reject_path_traversal() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc_id = first_doc_id(dir.path(), &book_id);
        for evil in ["../x", "..", "a/b", "a\\b", "", "snap id"] {
            let err = read_snapshot(dir.path(), &book_id, &doc_id, evil).unwrap_err();
            assert!(
                matches!(err, MewseError::InvalidFileName { .. }),
                "{evil} 应被拒绝，实际：{err:?}"
            );
        }
        let err = list_snapshots(dir.path(), &book_id, "../escape").unwrap_err();
        assert!(matches!(err, MewseError::InvalidFileName { .. }));
    }

    #[test]
    fn auto_snapshot_creates_at_most_one_per_day_and_rolls_over() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc_id = first_doc_id(dir.path(), &book_id);
        let day1 = "2026-11-22";
        let day2 = "2026-11-23";

        // 不足阈值：不生成。
        let short = "字".repeat(299);
        assert!(
            maybe_auto_snapshot(dir.path(), &book_id, &doc_id, &short, DEV, T0, day1)
                .unwrap()
                .is_none()
        );

        // 达到阈值且历史无快照：新建当日自动快照。
        let first = "字".repeat(300);
        let created = maybe_auto_snapshot(dir.path(), &book_id, &doc_id, &first, DEV, T0, day1)
            .unwrap()
            .expect("应生成自动快照");
        assert_eq!(created.kind, SnapshotKind::Auto);
        assert_eq!(created.note, DEFAULT_AUTO_NOTE);
        assert_eq!(created.auto_roll_date.as_deref(), Some(day1));
        assert_eq!(created.word_count, 300);

        // 当日变动不足阈值：不新增、不覆盖。
        let slight = "字".repeat(450);
        assert!(
            maybe_auto_snapshot(dir.path(), &book_id, &doc_id, &slight, DEV, T0 + HOUR, day1)
                .unwrap()
                .is_none()
        );
        assert_eq!(
            list_snapshots(dir.path(), &book_id, &doc_id).unwrap().len(),
            1
        );

        // 当日继续累计达到阈值：原地覆盖当日滚动快照（同 snapId），当天仍只有一条 auto。
        let rolled_content = "雨".repeat(620);
        let rolled = maybe_auto_snapshot(
            dir.path(),
            &book_id,
            &doc_id,
            &rolled_content,
            DEV,
            T0 + 2 * HOUR,
            day1,
        )
        .unwrap()
        .expect("应覆盖当日自动快照");
        assert_eq!(rolled.snap_id, created.snap_id, "同日必须复用同一 snapId");
        assert_eq!(rolled.word_count, 620);
        assert_eq!(rolled.auto_roll_date.as_deref(), Some(day1));
        let listed = list_snapshots(dir.path(), &book_id, &doc_id).unwrap();
        assert_eq!(listed.len(), 1);
        assert_eq!(
            listed
                .iter()
                .filter(|m| m.kind == SnapshotKind::Auto)
                .count(),
            1
        );
        let payload = read_snapshot(dir.path(), &book_id, &doc_id, &rolled.snap_id).unwrap();
        assert_eq!(payload.content, rolled_content);
        assert_eq!(payload.meta.word_count, 620);

        // 次日：相对最近一次快照变动达阈值 → 新建当天自动快照。
        let next_day_content = "雾".repeat(1000);
        let tomorrow = maybe_auto_snapshot(
            dir.path(),
            &book_id,
            &doc_id,
            &next_day_content,
            DEV,
            T0 + DAY,
            day2,
        )
        .unwrap()
        .expect("次日应生成新的自动快照");
        assert_ne!(tomorrow.snap_id, created.snap_id);
        assert_eq!(tomorrow.auto_roll_date.as_deref(), Some(day2));
        assert_eq!(
            list_snapshots(dir.path(), &book_id, &doc_id).unwrap().len(),
            2
        );
    }

    #[test]
    fn auto_snapshot_respects_manual_snapshot_word_drift() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc_id = first_doc_id(dir.path(), &book_id);
        let day = "2026-11-22";

        // 先有一条手动快照（500 字），当前 700 字：差值不足以触发。
        let manual = create_snapshot(
            dir.path(),
            &book_id,
            &doc_id,
            &"字".repeat(500),
            SnapshotKind::Manual,
            "手动保存的版本",
            DEV,
            T0,
        )
        .unwrap();
        let current = "字".repeat(700);
        assert!(
            maybe_auto_snapshot(dir.path(), &book_id, &doc_id, &current, DEV, T0 + 1, day)
                .unwrap()
                .is_none()
        );

        // 涨到 800 字：相对手动快照差 300，触发今日自动快照。
        let grown = "字".repeat(800);
        let auto = maybe_auto_snapshot(dir.path(), &book_id, &doc_id, &grown, DEV, T0 + 2, day)
            .unwrap()
            .expect("应与最近一次手动快照比较后触发");
        assert_eq!(auto.word_count, 800);
        assert_ne!(auto.snap_id, manual.snap_id);
    }

    #[test]
    fn restore_writes_back_content_and_forces_protection_snapshot() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc_id = first_doc_id(dir.path(), &book_id);
        let date_key = "2026-11-22";

        save_doc(dir.path(), &book_id, &doc_id, "第一版正文。", T0);
        let snap = create_snapshot(
            dir.path(),
            &book_id,
            &doc_id,
            "第一版正文。",
            SnapshotKind::Manual,
            "手动保存的版本",
            DEV,
            T0 + HOUR,
        )
        .unwrap();

        save_doc(
            dir.path(),
            &book_id,
            &doc_id,
            "第二版正文更长一些。",
            T0 + 2 * HOUR,
        );

        let restored = restore_snapshot(
            dir.path(),
            &book_id,
            &doc_id,
            &snap.snap_id,
            DEV,
            T0 + 3 * HOUR,
            date_key,
        )
        .unwrap();
        assert_eq!(restored.content, "第一版正文。");
        assert_eq!(restored.protection.kind, SnapshotKind::PreRevert);
        assert_eq!(restored.protection.note, PRE_REVERT_NOTE);
        assert_eq!(restored.protection.word_count, 10);
        assert_eq!(
            restored.saved_hash,
            content_sha256("第一版正文。".as_bytes())
        );
        assert_eq!(restored.word_count, 6);

        // 磁盘正文与 book.json 字数都已回退。
        let on_disk = std::fs::read_to_string(chapter_path(dir.path(), "雾港来信")).unwrap();
        assert_eq!(on_disk, "第一版正文。");
        let store = BookTreeStore::open(dir.path(), &book_id).unwrap();
        assert_eq!(store.meta.total_word_count(), 6);

        let listed = list_snapshots(dir.path(), &book_id, &doc_id).unwrap();
        assert_eq!(listed.len(), 2);
        assert_eq!(listed[0].kind, SnapshotKind::PreRevert);
        assert_eq!(
            read_snapshot(dir.path(), &book_id, &doc_id, &listed[0].snap_id)
                .unwrap()
                .content,
            "第二版正文更长一些。"
        );
    }

    #[test]
    fn restore_creates_protection_even_when_content_is_identical() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc_id = first_doc_id(dir.path(), &book_id);
        save_doc(dir.path(), &book_id, &doc_id, "同一段正文。", T0);
        let snap = create_snapshot(
            dir.path(),
            &book_id,
            &doc_id,
            "同一段正文。",
            SnapshotKind::Manual,
            "手动保存的版本",
            DEV,
            T0 + HOUR,
        )
        .unwrap();

        // 正文与所选快照完全一致：仍然强制留存保护快照（内容相同的空操作回退）。
        let restored = restore_snapshot(
            dir.path(),
            &book_id,
            &doc_id,
            &snap.snap_id,
            DEV,
            T0 + 2 * HOUR,
            "2026-11-22",
        )
        .unwrap();
        assert_eq!(restored.content, "同一段正文。");
        assert_eq!(restored.protection.kind, SnapshotKind::PreRevert);
        assert_eq!(restored.protection.word_count, restored.word_count);
        assert_eq!(restored.protection.content_hash, restored.saved_hash);
        assert_eq!(
            list_snapshots(dir.path(), &book_id, &doc_id).unwrap().len(),
            2
        );
    }

    #[test]
    fn restore_of_empty_current_document_still_protects() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc_id = first_doc_id(dir.path(), &book_id);
        let snap = create_snapshot(
            dir.path(),
            &book_id,
            &doc_id,
            "被找回的旧稿。",
            SnapshotKind::Manual,
            "手动保存的版本",
            DEV,
            T0,
        )
        .unwrap();

        // 磁盘正文为空（新建章节尚未落盘）：保护快照也必须创建。
        let restored = restore_snapshot(
            dir.path(),
            &book_id,
            &doc_id,
            &snap.snap_id,
            DEV,
            T0 + HOUR,
            "2026-11-22",
        )
        .unwrap();
        assert_eq!(restored.protection.word_count, 0);
        assert_eq!(restored.content, "被找回的旧稿。");
    }

    #[test]
    fn snapshot_with_missing_text_file_is_reported_as_corruption() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc_id = first_doc_id(dir.path(), &book_id);
        let meta = create_snapshot(
            dir.path(),
            &book_id,
            &doc_id,
            "第一段",
            SnapshotKind::Manual,
            "手动保存的版本",
            DEV,
            T0,
        )
        .unwrap();
        let snap_dir = dir.path().join("雾港来信/_meta/snapshots").join(&doc_id);
        std::fs::remove_file(snap_dir.join(format!("{}.txt", meta.snap_id))).unwrap();

        // 正文缺失不得静默返回空字符串：否则「回退此版本」会把整章清空。
        let err = read_snapshot(dir.path(), &book_id, &doc_id, &meta.snap_id).unwrap_err();
        assert!(
            matches!(err, MewseError::CorruptionRecovered { .. }),
            "实际：{err:?}"
        );
        // 列举仍不受影响（元数据本身完好）。
        assert_eq!(
            list_snapshots(dir.path(), &book_id, &doc_id).unwrap().len(),
            1
        );
    }

    #[test]
    fn delete_snapshots_for_doc_removes_every_pair() {
        let dir = workspace();
        let book_id = new_book(dir.path(), "雾港来信");
        let doc_id = first_doc_id(dir.path(), &book_id);
        create_snapshot(
            dir.path(),
            &book_id,
            &doc_id,
            "第一段",
            SnapshotKind::Manual,
            "手动保存的版本",
            DEV,
            T0,
        )
        .unwrap();
        create_snapshot(
            dir.path(),
            &book_id,
            &doc_id,
            "第二段",
            SnapshotKind::ConflictLocal,
            "本地冲突备份 · 2026-11-22 21:30",
            DEV,
            T0 + HOUR,
        )
        .unwrap();
        let snap_dir = dir.path().join("雾港来信/_meta/snapshots").join(&doc_id);
        assert_eq!(std::fs::read_dir(&snap_dir).unwrap().count(), 4);

        assert_eq!(
            delete_snapshots_for_doc(dir.path(), &book_id, &doc_id).unwrap(),
            4
        );
        assert!(!snap_dir.exists());
        assert!(list_snapshots(dir.path(), &book_id, &doc_id)
            .unwrap()
            .is_empty());
        // 已无快照时再次删除是幂等的。
        assert_eq!(
            delete_snapshots_for_doc(dir.path(), &book_id, &doc_id).unwrap(),
            0
        );
    }

    #[test]
    fn kind_serializes_snake_case_and_parses_lossy() {
        assert_eq!(
            serde_json::to_string(&SnapshotKind::ConflictCloud).unwrap(),
            "\"conflict_cloud\""
        );
        assert_eq!(
            serde_json::to_string(&SnapshotKind::PreCloudUpdate).unwrap(),
            "\"pre_cloud_update\""
        );
        assert_eq!(SnapshotKind::parse_lossy("auto"), SnapshotKind::Auto);
        assert_eq!(
            SnapshotKind::parse_lossy("unknown-kind"),
            SnapshotKind::Manual
        );
        assert_eq!(SnapshotKind::PreRevert.as_str(), "pre_revert");
    }

    #[test]
    fn date_key_of_matches_local_calendar_day() {
        let key = date_key_of(T0);
        assert_eq!(key.len(), 10);
        assert!(key.starts_with("2026-"), "实际：{key}");
        assert_eq!(key, date_key_of(T0 + 1));
        assert_eq!(today_date_key().len(), 10);
    }
}
