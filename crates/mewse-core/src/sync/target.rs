//! 同步目标抽象层（`SyncTarget` Trait）与 V1 本地云盘目录适配器（`CloudFolderTarget`）。
//!
//! 设计原则（架构 §6.1 / §6.2）：
//! - 上层三向比对、移动识别与冲突仲裁只依赖 [`SyncTarget`] 原语，不感知具体存储介质；
//! - V1 仅实现 [`CloudFolderTarget`]（操作第三方云盘映射的本地同步目录）；
//! - 严格遵循目录白名单，永不同步 `.mewse/`、临时文件或办公软件锁文件。

use std::fs;
use std::path::{Component, Path, PathBuf};
use std::time::UNIX_EPOCH;

use serde::{Deserialize, Serialize};

use crate::book::meta::{
    is_reserved_entry, ASSISTANT_DIR_NAME, BOOK_FILE_NAME, CHAPTER_SUFFIX, DAILY_STATS_FILE_NAME,
    DRAFTS_DIR_NAME, JOURNAL_DIR_NAME, META_DIR_NAME, SNAPSHOTS_DIR_NAME, TRASH_DIR_NAME,
    WORLDBOOK_DIR_NAME,
};
use crate::book::tree::split_order_prefix;
use crate::config::workspace::MEWSE_DIR_NAME;
use crate::error::{io_err, is_lock_contention, MewseError, Result};
use crate::fs::atomic::{atomic_write, is_temp_artifact, rename_path_robust};

/// 同步条目分类（由白名单路径解析得出）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyncEntryKind {
    /// 草稿箱或卷内正文 `.txt`
    ContentTxt,
    /// `_meta/book.json`
    BookMeta,
    /// `_meta/daily_stats.json`
    DailyStats,
    /// `_meta/snapshots/<docId>/<snapId>.{json,txt}`
    Snapshot,
    /// `_trash/<trashId>/...`
    Trash,
    /// `_worldbook/**`（V2 阶段一设定台数据）
    Worldbook,
    /// `_journal/**`（V2 阶段二手账与修稿辅助数据）
    Journal,
    /// `_assistant/**`（V2 阶段三书库级写作辅助：锦囊与描法词典）
    Assistant,
}

/// 远端/本地目录清单中的单条轻量元数据（不含字节内容，用于 `(size, mtime)` 廉价预筛）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoteEntryMeta {
    pub rel_path: String,
    pub size: u64,
    pub mtime_ms: i64,
    pub kind: SyncEntryKind,
}

/// 同步后端抽象 Trait（架构 §6.1）：V1 为 [`CloudFolderTarget`]，V4 可平滑扩展 WebDAV / S3。
pub trait SyncTarget: Send + Sync {
    /// 探测云同步目录是否存在且可写。
    fn probe_writable(&self) -> Result<bool>;
    /// 按白名单列出同步范围内的全部文件元数据（不做全量读字节）。
    fn list_manifest(&self) -> Result<Vec<RemoteEntryMeta>>;
    /// 读取指定相对路径的原始字节。
    fn read_bytes(&self, rel_path: &str) -> Result<Vec<u8>>;
    /// 原子写入指定相对路径。
    fn write_atomic(&self, rel_path: &str, bytes: &[u8]) -> Result<()>;
    /// 单文件移动/重命名。
    fn move_entry(&self, from_rel_path: &str, to_rel_path: &str) -> Result<()>;
    /// 两段式防撞批量移动/重命名（用于百章级序号顺延与跨卷迁移）。
    fn batch_move_entries(&self, moves: &[(String, String)]) -> Result<()>;
    /// 删除单个文件（并顺带清理空叶子目录）。
    fn delete_entry(&self, rel_path: &str) -> Result<()>;
    /// 批量清理指定作品目录下已变为空的旧卷目录（跨卷或重命名卷后留下的空壳）。
    fn remove_empty_dir(&self, rel_dir: &str) -> Result<()>;
    /// 删除整个作品目录（仅用于已确认的删除作品同步）。
    fn delete_book_dir(&self, book_folder: &str) -> Result<()>;
}

/// 判定某相对路径（`/` 分隔，形如 `<书名>/01_第一卷/001_第一章.txt`）是否属于 V1 同步白名单。
pub fn classify_sync_path(rel_path: &str) -> Option<SyncEntryKind> {
    let parts: Vec<&str> = rel_path.split('/').filter(|s| !s.is_empty()).collect();
    if parts.len() < 2 {
        return None;
    }
    for segment in &parts {
        if *segment == "." || *segment == ".." || is_ignored_file_name(segment) {
            return None;
        }
    }
    if parts[0] == ASSISTANT_DIR_NAME {
        return if is_json_name(parts[parts.len() - 1]) {
            Some(SyncEntryKind::Assistant)
        } else {
            None
        };
    }
    let book_dir = parts[0];
    if book_dir == MEWSE_DIR_NAME || is_reserved_entry(book_dir) || is_ignored_file_name(book_dir) {
        return None;
    }

    let inner = &parts[1..];
    match inner[0] {
        META_DIR_NAME => {
            if inner.len() == 2 && inner[1] == BOOK_FILE_NAME {
                Some(SyncEntryKind::BookMeta)
            } else if inner.len() == 2 && inner[1] == DAILY_STATS_FILE_NAME {
                Some(SyncEntryKind::DailyStats)
            } else if inner.len() == 4 && inner[1] == SNAPSHOTS_DIR_NAME {
                let file = inner[3];
                if file.ends_with(".json") || file.ends_with(".txt") {
                    Some(SyncEntryKind::Snapshot)
                } else {
                    None
                }
            } else {
                None
            }
        }
        TRASH_DIR_NAME => {
            if inner.len() >= 3 {
                Some(SyncEntryKind::Trash)
            } else {
                None
            }
        }
        WORLDBOOK_DIR_NAME => {
            if inner.len() >= 2 {
                Some(SyncEntryKind::Worldbook)
            } else {
                None
            }
        }
        JOURNAL_DIR_NAME => {
            // 仅同步 `_journal/` 下的结构化元数据文件（JSON），排除未来可能出现的临时产物。
            if inner.len() >= 2 && is_json_name(inner[inner.len() - 1]) {
                Some(SyncEntryKind::Journal)
            } else {
                None
            }
        }
        DRAFTS_DIR_NAME => {
            if inner.len() == 2 && is_txt_name(inner[1]) {
                Some(SyncEntryKind::ContentTxt)
            } else {
                None
            }
        }
        vol_name => {
            // 卷目录必须为 `NN_...`（至少两位数字前缀），其下仅同步直接 `.txt` 子文件。
            let has_two_digit_prefix = split_order_prefix(vol_name).0.is_some()
                && vol_name.bytes().take_while(|b| b.is_ascii_digit()).count() >= 2;
            if has_two_digit_prefix && inner.len() == 2 && is_txt_name(inner[1]) {
                Some(SyncEntryKind::ContentTxt)
            } else {
                None
            }
        }
    }
}

fn is_txt_name(name: &str) -> bool {
    name.len() > CHAPTER_SUFFIX.len()
        && name[name.len() - CHAPTER_SUFFIX.len()..].eq_ignore_ascii_case(CHAPTER_SUFFIX)
}

fn is_json_name(name: &str) -> bool {
    name.len() > 5 && name[name.len() - 5..].eq_ignore_ascii_case(".json")
}

fn is_ignored_file_name(name: &str) -> bool {
    name.starts_with('.')
        || name.starts_with("~$")
        || name.eq_ignore_ascii_case("desktop.ini")
        || name.eq_ignore_ascii_case("Thumbs.db")
        || is_temp_artifact(Path::new(name))
}

/// 扫描任意书库根目录（本地主书库或云备份目录），返回符合白名单的条目清单。
pub fn scan_workspace_manifest(root: &Path) -> Result<Vec<RemoteEntryMeta>> {
    if !root.is_dir() {
        return Err(MewseError::SyncTargetUnavailable {
            path: root.display().to_string(),
            reason: "目录不存在或无法访问".to_string(),
        });
    }
    let mut out = Vec::new();
    let entries = fs::read_dir(root).map_err(|e| MewseError::SyncTargetUnavailable {
        path: root.display().to_string(),
        reason: format!("读取目录失败：{e}"),
    })?;

    let mut book_dirs = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if is_reserved_entry(name) || is_ignored_file_name(name) {
            continue;
        }
        // 只同步包含 `_meta/book.json` 的规范 Mewse 作品目录。
        if path.join(META_DIR_NAME).join(BOOK_FILE_NAME).is_file() {
            book_dirs.push((name.to_string(), path));
        }
    }
    book_dirs.sort_by(|a, b| a.0.cmp(&b.0));

    for (book_name, book_path) in book_dirs {
        collect_book_entries(&book_path, &book_name, &mut out);
    }
    let assistant_dir = root.join(ASSISTANT_DIR_NAME);
    if assistant_dir.is_dir() {
        collect_assistant_entries(&assistant_dir, ASSISTANT_DIR_NAME, &mut out);
    }
    out.sort_by(|a, b| a.rel_path.cmp(&b.rel_path));
    Ok(out)
}

fn collect_assistant_entries(dir: &Path, rel_prefix: &str, out: &mut Vec<RemoteEntryMeta>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if is_ignored_file_name(name) {
            continue;
        }
        let rel = format!("{rel_prefix}/{name}");
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            collect_assistant_entries(&path, &rel, out);
            continue;
        }
        if meta.is_file() {
            if let Some(kind) = classify_sync_path(&rel) {
                let mtime_ms = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                out.push(RemoteEntryMeta {
                    rel_path: rel,
                    size: meta.len(),
                    mtime_ms,
                    kind,
                });
            }
        }
    }
}

fn collect_book_entries(dir: &Path, rel_prefix: &str, out: &mut Vec<RemoteEntryMeta>) {
    let Ok(entries) = fs::read_dir(dir) else {
        return;
    };
    for entry in entries.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if is_ignored_file_name(name) {
            continue;
        }
        let rel = format!("{rel_prefix}/{name}");
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if meta.is_dir() {
            // 提前剪枝：避免遍历无关深层目录。
            let top_inner = rel.split('/').nth(1).unwrap_or("");
            if top_inner == MEWSE_DIR_NAME {
                continue;
            }
            collect_book_entries(&path, &rel, out);
            continue;
        }
        if meta.is_file() {
            if let Some(kind) = classify_sync_path(&rel) {
                let mtime_ms = meta
                    .modified()
                    .ok()
                    .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
                    .map(|d| d.as_millis() as i64)
                    .unwrap_or(0);
                out.push(RemoteEntryMeta {
                    rel_path: rel,
                    size: meta.len(),
                    mtime_ms,
                    kind,
                });
            }
        }
    }
}

/// 校验并解析相对路径，防止任何 `..` 路径穿越。
pub fn resolve_safe_rel_path(root: &Path, rel_path: &str) -> Result<PathBuf> {
    let normalized = rel_path.replace('\\', "/");
    let rel = Path::new(&normalized);
    if rel.is_absolute() {
        return Err(MewseError::invalid_file_name(format!(
            "同步路径必须是相对路径：{rel_path}"
        )));
    }
    let mut joined = root.to_path_buf();
    let mut depth = 0usize;
    for comp in rel.components() {
        match comp {
            Component::Normal(seg) => {
                joined.push(seg);
                depth += 1;
            }
            Component::CurDir => {}
            _ => {
                return Err(MewseError::invalid_file_name(format!(
                    "同步路径包含非法段：{rel_path}"
                )));
            }
        }
    }
    if depth == 0 {
        return Err(MewseError::invalid_file_name("同步路径不能为空"));
    }
    Ok(joined)
}

/// V1 默认同步适配器：基于本地云盘同步目录（OneDrive / iCloud Drive / 坚果云 / WPS 云盘）。
#[derive(Debug, Clone)]
pub struct CloudFolderTarget {
    root: PathBuf,
}

impl CloudFolderTarget {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    pub fn root(&self) -> &Path {
        &self.root
    }
}

impl SyncTarget for CloudFolderTarget {
    fn probe_writable(&self) -> Result<bool> {
        if !self.root.exists() || !self.root.is_dir() {
            return Ok(false);
        }
        let probe = self.root.join(format!(
            ".mewse-sync-probe-{}.mewse.tmp",
            uuid::Uuid::new_v4().simple()
        ));
        match fs::write(&probe, b"probe") {
            Ok(()) => {
                let _ = fs::remove_file(&probe);
                Ok(true)
            }
            Err(err)
                if err.kind() == std::io::ErrorKind::PermissionDenied
                    || is_lock_contention(&err) =>
            {
                Ok(false)
            }
            Err(_) => Ok(false),
        }
    }

    fn list_manifest(&self) -> Result<Vec<RemoteEntryMeta>> {
        scan_workspace_manifest(&self.root)
    }

    fn read_bytes(&self, rel_path: &str) -> Result<Vec<u8>> {
        let abs = resolve_safe_rel_path(&self.root, rel_path)?;
        fs::read(&abs).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                MewseError::workspace_not_found(abs.display().to_string())
            } else if is_lock_contention(&e) {
                MewseError::file_locked(&abs, format!("读取云目录文件被占用：{e}"))
            } else {
                io_err("读取云目录文件失败", &e)
            }
        })
    }

    fn write_atomic(&self, rel_path: &str, bytes: &[u8]) -> Result<()> {
        let abs = resolve_safe_rel_path(&self.root, rel_path)?;
        atomic_write(&abs, bytes)
    }

    fn move_entry(&self, from_rel_path: &str, to_rel_path: &str) -> Result<()> {
        if from_rel_path == to_rel_path {
            return Ok(());
        }
        let from = resolve_safe_rel_path(&self.root, from_rel_path)?;
        let to = resolve_safe_rel_path(&self.root, to_rel_path)?;
        if let Some(parent) = to.parent() {
            fs::create_dir_all(parent).map_err(|e| io_err("创建云目录目标文件夹失败", &e))?;
        }
        rename_path_robust(&from, &to)
    }

    fn batch_move_entries(&self, moves: &[(String, String)]) -> Result<()> {
        execute_two_phase_file_moves(&self.root, moves)
    }

    fn delete_entry(&self, rel_path: &str) -> Result<()> {
        let abs = resolve_safe_rel_path(&self.root, rel_path)?;
        if abs.is_file() {
            fs::remove_file(&abs).map_err(|e| {
                if is_lock_contention(&e) {
                    MewseError::file_locked(&abs, format!("删除云目录文件被占用：{e}"))
                } else {
                    io_err("删除云目录文件失败", &e)
                }
            })?;
        }
        // 若是 `_trash/<trashId>/` 或快照叶子目录已空，顺手清理空目录避免垃圾堆积。
        if let Some(parent) = abs.parent() {
            if parent != self.root && is_empty_dir(parent) {
                let _ = fs::remove_dir(parent);
            }
        }
        Ok(())
    }

    fn remove_empty_dir(&self, rel_dir: &str) -> Result<()> {
        let abs = resolve_safe_rel_path(&self.root, rel_dir)?;
        if abs.is_dir() && is_empty_dir(&abs) {
            let _ = fs::remove_dir(&abs);
        }
        Ok(())
    }

    fn delete_book_dir(&self, book_folder: &str) -> Result<()> {
        let abs = resolve_safe_rel_path(&self.root, book_folder)?;
        if abs.is_dir() {
            fs::remove_dir_all(&abs).map_err(|e| io_err("删除云目录作品失败", &e))?;
        }
        Ok(())
    }
}

/// 在任意根目录下执行两段式防撞文件批量移动（阶段 1 全部进中转名，阶段 2 精确落位，失败逆序回滚）。
pub fn execute_two_phase_file_moves(root: &Path, moves: &[(String, String)]) -> Result<()> {
    let active: Vec<(PathBuf, PathBuf)> = moves
        .iter()
        .filter(|(from, to)| from != to)
        .filter_map(|(from, to)| {
            let f = resolve_safe_rel_path(root, from).ok()?;
            let t = resolve_safe_rel_path(root, to).ok()?;
            if f.is_file() {
                Some((f, t))
            } else {
                None
            }
        })
        .collect();

    if active.is_empty() {
        return Ok(());
    }

    let tx = &uuid::Uuid::new_v4().simple().to_string()[..8];
    let mut staged: Vec<(PathBuf, PathBuf)> = Vec::with_capacity(active.len());
    let mut done: Vec<(PathBuf, PathBuf)> = Vec::with_capacity(active.len() * 2);

    // 阶段 1：逐个移入目标父目录下的临时中转名，避免循环置换（001<->002 或 001..100 顺延）互相覆盖。
    for (idx, (from, to)) in active.iter().enumerate() {
        let to_parent = to
            .parent()
            .ok_or_else(|| MewseError::invalid_file_name("移动目标缺少父目录"))?;
        fs::create_dir_all(to_parent).map_err(|e| io_err("创建目标目录失败", &e))?;
        let stage = to_parent.join(format!(".sync-swap-{tx}-{idx}.mewse-swap"));
        if let Err(err) = fs::rename(from, &stage) {
            rollback_moves(&done);
            return Err(if is_lock_contention(&err) {
                MewseError::file_locked(from, format!("移动文件被占用：{err}"))
            } else {
                io_err("批量移动中转失败", &err)
            });
        }
        done.push((from.clone(), stage.clone()));
        staged.push((stage, to.clone()));
    }

    // 阶段 2：逐个落位到最终目标路径。
    for (stage, target) in staged {
        if target.exists() {
            rollback_moves(&done);
            return Err(MewseError::name_conflict(target.display().to_string()));
        }
        if let Err(err) = fs::rename(&stage, &target) {
            rollback_moves(&done);
            return Err(if is_lock_contention(&err) {
                MewseError::file_locked(&target, format!("批量移动落位被占用：{err}"))
            } else {
                io_err("批量移动落位失败", &err)
            });
        }
        done.push((stage, target));
    }

    Ok(())
}

fn rollback_moves(done: &[(PathBuf, PathBuf)]) {
    for (from, to) in done.iter().rev() {
        if to.exists() {
            let _ = fs::rename(to, from);
        }
    }
}

fn is_empty_dir(dir: &Path) -> bool {
    fs::read_dir(dir)
        .map(|mut it| it.next().is_none())
        .unwrap_or(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whitelist_allows_expected_paths_and_blocks_private_or_temp() {
        assert_eq!(
            classify_sync_path("雾港来信/00_灵感与草稿箱/001_大纲.txt"),
            Some(SyncEntryKind::ContentTxt)
        );
        assert_eq!(
            classify_sync_path("雾港来信/01_第一卷/001_雨夜来客.txt"),
            Some(SyncEntryKind::ContentTxt)
        );
        assert_eq!(
            classify_sync_path("雾港来信/_meta/book.json"),
            Some(SyncEntryKind::BookMeta)
        );
        assert_eq!(
            classify_sync_path("雾港来信/_meta/daily_stats.json"),
            Some(SyncEntryKind::DailyStats)
        );
        assert_eq!(
            classify_sync_path("雾港来信/_meta/snapshots/doc-1/20261122-120000-abcd1234.txt"),
            Some(SyncEntryKind::Snapshot)
        );
        assert_eq!(
            classify_sync_path("雾港来信/_trash/trash-1/trash.json"),
            Some(SyncEntryKind::Trash)
        );
        assert_eq!(
            classify_sync_path("雾港来信/_worldbook/characters/shenzhou.json"),
            Some(SyncEntryKind::Worldbook)
        );
        assert_eq!(
            classify_sync_path("雾港来信/_journal/annotations.json"),
            Some(SyncEntryKind::Journal)
        );
        assert_eq!(
            classify_sync_path("雾港来信/_journal/chapters/doc-ch01.json"),
            Some(SyncEntryKind::Journal)
        );
        // 手账目录只同步 JSON 结构化元数据
        assert_eq!(classify_sync_path("雾港来信/_journal/notes.txt"), None);
        assert_eq!(classify_sync_path("雾港来信/_journal"), None);
        assert_eq!(
            classify_sync_path("_assistant/pocket/sentences.json"),
            Some(SyncEntryKind::Assistant)
        );
        assert_eq!(
            classify_sync_path("_assistant/techniques/items.json"),
            Some(SyncEntryKind::Assistant)
        );
        assert_eq!(classify_sync_path("_assistant/pocket/temp.txt"), None);
        assert_eq!(classify_sync_path("_assistant"), None);

        assert_eq!(classify_sync_path(".mewse/workspace_state.json"), None);
        assert_eq!(classify_sync_path("雾港来信/.001.mewse.tmp"), None);
        assert_eq!(classify_sync_path("雾港来信/01_第一卷/~$001.txt"), None);
        assert_eq!(classify_sync_path("雾港来信/01_第一卷/封面.png"), None);
        assert_eq!(
            classify_sync_path("雾港来信/01_第一卷/子文件夹/001.txt"),
            None
        );
    }

    #[test]
    fn two_phase_batch_move_swaps_and_shifts_without_collision() {
        let dir = crate::test_support::tempdir();
        let target = CloudFolderTarget::new(dir.path());
        target.write_atomic("书/01_卷/001_甲.txt", b"A").unwrap();
        target.write_atomic("书/01_卷/002_乙.txt", b"B").unwrap();
        target.write_atomic("书/01_卷/003_丙.txt", b"C").unwrap();

        // 001->002, 002->003, 003->001 循环移位。
        target
            .batch_move_entries(&[
                ("书/01_卷/001_甲.txt".into(), "书/01_卷/002_甲.txt".into()),
                ("书/01_卷/002_乙.txt".into(), "书/01_卷/003_乙.txt".into()),
                ("书/01_卷/003_丙.txt".into(), "书/01_卷/001_丙.txt".into()),
            ])
            .unwrap();

        assert_eq!(target.read_bytes("书/01_卷/001_丙.txt").unwrap(), b"C");
        assert_eq!(target.read_bytes("书/01_卷/002_甲.txt").unwrap(), b"A");
        assert_eq!(target.read_bytes("书/01_卷/003_乙.txt").unwrap(), b"B");
        assert!(target.read_bytes("书/01_卷/001_甲.txt").is_err());
    }
}
