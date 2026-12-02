//! 书架业务：书库挂载、作品扫描汇总、新建/编辑/移除/物理删除。
//!
//! 所有函数均以 `Result` 返回并把异常收敛为 [`MewseError`]，由 `src-tauri` 直接序列化为 IPC 错误。

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::book::meta::{
    is_reserved_entry, BookLayout, BookMeta, BookStatus, Cover, DocNode, DRAFTS_DIR_NAME,
    JOURNAL_DIR_NAME, META_DIR_NAME, TRASH_DIR_NAME, WORLDBOOK_DIR_NAME,
};
use crate::config::workspace::{ensure_mewse_dir, WorkspaceState};
use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::cleanup_temp_artifacts;
use crate::fs::naming::{chapter_prefix, sanitize_title, unique_name, volume_prefix};

/// 新建作品入参。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CreateBookInput {
    pub title: String,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub summary: String,
    #[serde(default = "default_status")]
    pub status: String,
    #[serde(default = "default_cover")]
    pub cover_preset: String,
}

fn default_status() -> String {
    "serializing".to_string()
}

fn default_cover() -> String {
    Cover::PRESET_IDS[0].to_string()
}

/// 编辑作品信息入参（字段为 `None` 表示不修改）。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BookUpdate {
    pub title: Option<String>,
    pub author: Option<String>,
    pub summary: Option<String>,
    pub status: Option<String>,
    pub cover_preset: Option<String>,
}

/// 书架卡片摘要（由 `_meta/book.json` 汇总，不遍历章节正文）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BookSummary {
    pub book_id: String,
    pub title: String,
    pub author: String,
    pub summary: String,
    pub status: BookStatus,
    pub cover_preset: String,
    pub word_count: u64,
    pub doc_count: usize,
    pub volume_count: usize,
    pub created_at: i64,
    pub updated_at: i64,
    pub folder_path: String,
}

impl BookSummary {
    fn from_meta(meta: &BookMeta, folder: &Path) -> Self {
        Self {
            book_id: meta.book_id.clone(),
            title: meta.title.clone(),
            author: meta.author.clone(),
            summary: meta.summary.clone(),
            status: meta.status,
            cover_preset: meta.cover.preset_id.clone(),
            word_count: meta.total_word_count(),
            doc_count: meta.doc_count(),
            volume_count: meta.volumes.len(),
            created_at: meta.created_at,
            updated_at: meta.updated_at,
            folder_path: folder.display().to_string(),
        }
    }
}

/// 书库挂载结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MountResult {
    pub workspace_path: String,
    pub book_count: usize,
    pub total_word_count: u64,
    pub cleaned_temp_files: usize,
}

/// 移除作品结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RemoveBookResult {
    pub book_id: String,
    /// 是否同时删除了本地文件夹。
    pub deleted_files: bool,
    /// 仅移除跟踪时记录到的隐藏文件夹名（位于 `.mewse/removed/`）。
    pub archived_folder: Option<String>,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as i64)
        .unwrap_or(0)
}

fn new_id(prefix: &str) -> String {
    let raw = uuid::Uuid::new_v4().simple().to_string();
    format!("{prefix}-{}", &raw[..8])
}

/// 校验并挂载书库：创建/校准 `.mewse/`、清理残留临时文件、加载或初始化书库状态。
pub fn mount_workspace(root: &Path) -> Result<(MountResult, WorkspaceState)> {
    if !root.exists() {
        fs::create_dir_all(root).map_err(|e| match e.kind() {
            std::io::ErrorKind::PermissionDenied => {
                MewseError::permission_denied(root, "无法创建书库目录")
            }
            _ => io_err("创建书库目录失败", &e),
        })?;
    }
    if !root.is_dir() {
        return Err(MewseError::workspace_not_found(root));
    }
    // 可写性探测：书库必须可读写，避免后续静默失败。
    let probe = root.join(format!(
        ".mewse-write-probe-{}",
        uuid::Uuid::new_v4().simple()
    ));
    fs::write(&probe, b"probe").map_err(|e| {
        if e.kind() == std::io::ErrorKind::PermissionDenied {
            MewseError::permission_denied(root, "目录不可写")
        } else {
            io_err("书库可写性探测失败", &e)
        }
    })?;
    let _ = fs::remove_file(&probe);

    ensure_mewse_dir(root)?;
    let cleaned_temp_files = cleanup_temp_artifacts(root)?;

    let state_path = crate::config::workspace::workspace_state_path(root);
    let state = WorkspaceState::load_or_default(&state_path)?;
    state.save(&state_path)?;

    let books = list_books(root)?;
    let mount = MountResult {
        workspace_path: root.display().to_string(),
        book_count: books.len(),
        total_word_count: books.iter().map(|b| b.word_count).sum(),
        cleaned_temp_files,
    };
    Ok((mount, state))
}

/// 扫描书库根目录，读取每部作品的 `_meta/book.json` 并汇总为书架摘要（按最近更新倒序）。
///
/// 非法/损坏的条目会被跳过而非中断整个书架。
pub fn list_books(root: &Path) -> Result<Vec<BookSummary>> {
    if !root.is_dir() {
        return Err(MewseError::workspace_not_found(root));
    }
    let entries = fs::read_dir(root).map_err(|e| io_err("读取书库目录失败", &e))?;
    let mut books = Vec::new();
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if is_reserved_entry(name) {
            continue;
        }
        let book_file = path
            .join(META_DIR_NAME)
            .join(crate::book::meta::BOOK_FILE_NAME);
        if !book_file.is_file() {
            continue;
        }
        if let Ok(meta) = BookMeta::load(&book_file) {
            books.push(BookSummary::from_meta(&meta, &path));
        }
    }
    books.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.title.cmp(&b.title)));
    Ok(books)
}

/// 在书库中新建作品：重名拦截 → 创建标准目录 → 写入 `book.json`。
pub fn create_book(root: &Path, input: CreateBookInput, now: i64) -> Result<BookSummary> {
    if !root.is_dir() {
        return Err(MewseError::workspace_not_found(root));
    }
    let title = sanitize_title(&input.title)?;
    let existing = crate::fs::naming::existing_names(root);
    if existing
        .iter()
        .any(|name| name.eq_ignore_ascii_case(&title))
    {
        return Err(MewseError::name_conflict(format!(
            "书库中已存在同名作品：{title}"
        )));
    }

    let folder_name = unique_name(&title, None, &existing);
    let book_root = root.join(&folder_name);
    let layout = BookLayout::new(&book_root);

    // 第一卷目录：`01_第一卷`（两位序号前缀 + 卷标题）。
    let first_volume_folder = format!("{}{}", volume_prefix(1), "第一卷");

    layout.initialize(&first_volume_folder)?;

    let mut meta = BookMeta::new(
        new_id("book"),
        &title,
        &input.author,
        &input.summary,
        BookStatus::parse_lossy(&input.status),
        Cover::preset(&input.cover_preset),
        now,
    )?;

    // 默认第一卷与首章骨架：与原型「新建作品即带第一章」一致，用户可直接进入写作。
    let volume_id = new_id("vol");
    let doc_id = new_id("doc");
    let file_name = format!("{}第一章.txt", chapter_prefix(1));
    let final_name = crate::book::meta::create_chapter_file(
        &layout.volume_dir(&first_volume_folder),
        &file_name,
    )?;
    let doc = DocNode::new(doc_id, "第一章".to_string(), 1, now, final_name);
    meta.volumes.push(crate::book::meta::VolumeNode {
        volume_id,
        title: "第一卷".to_string(),
        folder_name: first_volume_folder,
        order: 1,
        updated_at: now,
        chapters: vec![doc],
    });
    meta.save(&layout.book_file())?;

    Ok(BookSummary::from_meta(&meta, &book_root))
}

/// 编辑作品信息；标题变更时联动作品文件夹重命名，失败则回滚元数据。
pub fn update_book(root: &Path, book_id: &str, patch: BookUpdate, now: i64) -> Result<BookSummary> {
    let (book_root, mut meta) = find_book(root, book_id)?;
    let layout = BookLayout::new(&book_root);

    let mut new_root = book_root.clone();
    let mut renamed = false;
    if let Some(raw_title) = patch.title.as_deref() {
        let title = sanitize_title(raw_title)?;
        if title != meta.title {
            let parent = book_root
                .parent()
                .ok_or_else(|| MewseError::invalid_file_name("作品目录缺少父路径"))?;
            let existing = crate::fs::naming::existing_names(parent);
            if existing
                .iter()
                .any(|name| name.eq_ignore_ascii_case(&title))
                && !title.eq_ignore_ascii_case(&meta.title)
            {
                return Err(MewseError::name_conflict(format!(
                    "书库中已存在同名作品：{title}"
                )));
            }
            new_root = parent.join(&title);
            crate::fs::atomic::rename_path_robust(&book_root, &new_root)?;
            renamed = true;
            meta.title = title;
        }
    }

    if let Some(author) = patch.author.as_deref() {
        meta.author = author.trim().to_string();
    }
    if let Some(summary) = patch.summary.as_deref() {
        meta.summary = summary.trim().to_string();
    }
    if let Some(status) = patch.status.as_deref() {
        meta.status = BookStatus::parse_lossy(status);
    }
    if let Some(preset) = patch.cover_preset.as_deref() {
        meta.cover = Cover::preset(preset);
    }
    meta.updated_at = now;

    let new_layout = BookLayout::new(&new_root);
    if let Err(err) = meta.save(&new_layout.book_file()) {
        // 元数据写入失败 → 回滚目录重命名，保证磁盘结构与 book.json 一致。
        if renamed {
            let _ = crate::fs::atomic::rename_path_robust(&new_root, &book_root);
        }
        return Err(err);
    }
    let _ = layout; // 保留原布局引用，便于后续扩展（如快照目录跟随迁移）。
    Ok(BookSummary::from_meta(&meta, &new_root))
}

/// 从书架移除作品。
///
/// - `delete_local_files == false`：**仅从书架移除跟踪**，把作品文件夹移入 `.mewse/removed/`，
///   正文与历史数据完整保留，可从磁盘恢复；
/// - `delete_local_files == true`：物理删除整个作品目录（不可恢复，前端需二次确认）。
pub fn remove_book(
    root: &Path,
    book_id: &str,
    delete_local_files: bool,
) -> Result<RemoveBookResult> {
    let (book_root, meta) = find_book(root, book_id)?;

    if delete_local_files {
        fs::remove_dir_all(&book_root).map_err(|e| match e.kind() {
            std::io::ErrorKind::PermissionDenied => {
                MewseError::file_locked(&book_root, "作品目录被占用，无法删除")
            }
            _ => io_err("物理删除作品目录失败", &e),
        })?;
        return Ok(RemoveBookResult {
            book_id: meta.book_id,
            deleted_files: true,
            archived_folder: None,
        });
    }

    let removed_dir = root
        .join(crate::config::workspace::MEWSE_DIR_NAME)
        .join("removed");
    fs::create_dir_all(&removed_dir).map_err(|e| io_err("创建已移除作品归档目录失败", &e))?;
    let stamp = {
        let raw = uuid::Uuid::new_v4().simple().to_string();
        raw[..8].to_string()
    };
    let folder_name = book_root
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| meta.title.clone());
    let archive_name = format!("{folder_name}__{stamp}");
    let archive_path = removed_dir.join(&archive_name);
    crate::fs::atomic::rename_path_robust(&book_root, &archive_path)?;

    // 归档目录不在书库根目录下，扫描时天然不会被当作作品。
    Ok(RemoveBookResult {
        book_id: meta.book_id,
        deleted_files: false,
        archived_folder: Some(archive_name),
    })
}

/// 遍历书库，按 `bookId` 找到作品目录与元数据。
fn find_book(root: &Path, book_id: &str) -> Result<(PathBuf, BookMeta)> {
    if !root.is_dir() {
        return Err(MewseError::workspace_not_found(root));
    }
    let entries = fs::read_dir(root).map_err(|e| io_err("读取书库目录失败", &e))?;
    for entry in entries.flatten() {
        let path = entry.path();
        if !path.is_dir() {
            continue;
        }
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if is_reserved_entry(name) {
            continue;
        }
        let book_file = path
            .join(META_DIR_NAME)
            .join(crate::book::meta::BOOK_FILE_NAME);
        if !book_file.is_file() {
            continue;
        }
        if let Ok(meta) = BookMeta::load(&book_file) {
            if meta.book_id == book_id {
                return Ok((path, meta));
            }
        }
    }
    Err(MewseError::workspace_not_found(format!(
        "作品 {book_id} 不在书库中"
    )))
}

/// 兼容旧调用：删除作品（等价于 `remove_book` 且 `delete_local_files = true`）。
pub fn delete_book(root: &Path, book_id: &str) -> Result<RemoveBookResult> {
    remove_book(root, book_id, true)
}

/// 当前时间戳（毫秒），供 IPC 层统一使用。
pub fn current_time_ms() -> i64 {
    now_ms()
}

/// 保留目录常量重导出，便于 IPC 层做展示过滤。
pub const RESERVED_DIRS: [&str; 5] = [
    DRAFTS_DIR_NAME,
    META_DIR_NAME,
    TRASH_DIR_NAME,
    WORLDBOOK_DIR_NAME,
    JOURNAL_DIR_NAME,
];

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_workspace() -> tempfile::TempDir {
        let dir = crate::test_support::tempdir();
        mount_workspace(dir.path()).unwrap();
        dir
    }

    fn new_book(root: &Path, title: &str) -> BookSummary {
        create_book(
            root,
            CreateBookInput {
                title: title.to_string(),
                author: "林见夏".to_string(),
                summary: "测试作品".to_string(),
                status: "serializing".to_string(),
                cover_preset: "tide".to_string(),
            },
            1_794_000_000_000,
        )
        .unwrap()
    }

    #[test]
    fn mount_initializes_mewse_dir_and_cleans_temps() {
        let dir = crate::test_support::tempdir();
        let leftover = dir.path().join(".残留.mewse.tmp");
        fs::write(&leftover, b"x").unwrap();
        // 模拟“上次崩溃遗留”：把修改时间回拨到保护窗口之外，
        // 否则会被 `TEMP_CLEANUP_GUARD` 判定为在途写入而保留。
        crate::test_support::age_file(&leftover, std::time::Duration::from_secs(3600));

        let (mount, _state) = mount_workspace(dir.path()).unwrap();
        assert_eq!(mount.cleaned_temp_files, 1);
        assert!(dir.path().join(".mewse").is_dir());
        assert!(dir.path().join(".mewse/workspace_state.json").is_file());
        assert!(!leftover.exists());
    }

    #[test]
    fn create_book_initializes_structure_and_first_chapter() {
        let dir = temp_workspace();
        let summary = new_book(dir.path(), "雾港来信");
        assert_eq!(summary.title, "雾港来信");
        assert_eq!(summary.word_count, 0);
        assert_eq!(summary.volume_count, 1);

        let book_root = dir.path().join("雾港来信");
        assert!(book_root.join("_meta/book.json").is_file());
        assert!(book_root.join("_trash").is_dir());
        assert!(book_root.join("_worldbook").is_dir());
        assert!(book_root.join("00_灵感与草稿箱").is_dir());
        assert!(book_root.join("01_第一卷").is_dir());
        assert!(book_root.join("01_第一卷/001_第一章.txt").is_file());
    }

    #[test]
    fn create_book_rejects_duplicate_titles() {
        let dir = temp_workspace();
        new_book(dir.path(), "雾港来信");
        let err = create_book(
            dir.path(),
            CreateBookInput {
                title: "雾港来信".to_string(),
                author: String::new(),
                summary: String::new(),
                status: "serializing".to_string(),
                cover_preset: "tide".to_string(),
            },
            1,
        )
        .unwrap_err();
        assert!(matches!(err, MewseError::NameConflict { .. }));
    }

    #[test]
    fn list_books_skips_reserved_and_broken_entries() {
        let dir = temp_workspace();
        new_book(dir.path(), "雾港来信");
        new_book(dir.path(), "山间邮局");
        fs::create_dir_all(dir.path().join("随手放的文件夹")).unwrap();
        fs::create_dir_all(dir.path().join("_直连目录")).unwrap();

        let books = list_books(dir.path()).unwrap();
        let titles: Vec<_> = books.iter().map(|b| b.title.as_str()).collect();
        assert_eq!(titles.len(), 2);
        assert!(titles.contains(&"雾港来信"));
        assert!(titles.contains(&"山间邮局"));
    }

    #[test]
    fn update_book_renames_folder_and_keeps_meta_consistent() {
        let dir = temp_workspace();
        let book = new_book(dir.path(), "雾港来信");
        let updated = update_book(
            dir.path(),
            &book.book_id,
            BookUpdate {
                title: Some("雾港来信（修订）".to_string()),
                status: Some("completed".to_string()),
                ..Default::default()
            },
            1_795_000_000_000,
        )
        .unwrap();
        assert_eq!(updated.title, "雾港来信（修订）");
        assert_eq!(updated.status, BookStatus::Completed);
        assert!(!dir.path().join("雾港来信").exists());
        assert!(dir
            .path()
            .join("雾港来信（修订）/_meta/book.json")
            .is_file());

        let books = list_books(dir.path()).unwrap();
        assert_eq!(books[0].title, "雾港来信（修订）");
    }

    #[test]
    fn update_book_title_conflict_is_rejected_without_touching_disk() {
        let dir = temp_workspace();
        let book = new_book(dir.path(), "雾港来信");
        new_book(dir.path(), "山间邮局");
        let err = update_book(
            dir.path(),
            &book.book_id,
            BookUpdate {
                title: Some("山间邮局".to_string()),
                ..Default::default()
            },
            1,
        )
        .unwrap_err();
        assert!(matches!(err, MewseError::NameConflict { .. }));
        assert!(dir.path().join("雾港来信/_meta/book.json").is_file());
    }

    #[test]
    fn remove_book_keeps_files_by_archiving() {
        let dir = temp_workspace();
        let book = new_book(dir.path(), "雾港来信");
        let result = remove_book(dir.path(), &book.book_id, false).unwrap();
        assert!(!result.deleted_files);
        assert!(!dir.path().join("雾港来信").exists());
        let archived = dir
            .path()
            .join(".mewse/removed")
            .join(result.archived_folder.unwrap());
        assert!(archived.join("_meta/book.json").is_file());
        assert!(list_books(dir.path()).unwrap().is_empty());
    }

    #[test]
    fn remove_book_can_delete_files_permanently() {
        let dir = temp_workspace();
        let book = new_book(dir.path(), "雾港来信");
        let result = remove_book(dir.path(), &book.book_id, true).unwrap();
        assert!(result.deleted_files);
        assert!(!dir.path().join("雾港来信").exists());
    }

    #[test]
    fn find_book_reports_missing_book() {
        let dir = temp_workspace();
        let err = update_book(dir.path(), "book-not-exist", BookUpdate::default(), 1).unwrap_err();
        assert!(matches!(err, MewseError::WorkspaceNotFound { .. }));
    }

    #[test]
    fn mount_rejects_file_path() {
        let dir = crate::test_support::tempdir();
        let file = dir.path().join("不是目录.txt");
        fs::write(&file, b"x").unwrap();
        let err = mount_workspace(&file).unwrap_err();
        assert!(matches!(err, MewseError::WorkspaceNotFound { .. }));
    }
}
