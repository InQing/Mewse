//! Level 3 作品元数据 `_meta/book.json` 与标准目录初始化。
//!
//! **设计要点**（架构 §4.2）：`title` 保存显示标题（可含 `：`、`？`），`folderName` / `fileName`
//! 保存净化后的物理磁盘名；`countedBaseline` 隔离导入/删除/恢复对每日热力图的污染。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::config::workspace::MEWSE_DIR_NAME;
use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::atomic_write;
use crate::fs::naming::{sanitize_title, unique_name};

/// 作品元数据 Schema 版本。
pub const BOOK_SCHEMA_VERSION: u32 = 1;
/// 隔离元数据目录名。
pub const META_DIR_NAME: &str = "_meta";
/// 回收站目录名。
pub const TRASH_DIR_NAME: &str = "_trash";
/// V2 世界书预留目录名。
pub const WORLDBOOK_DIR_NAME: &str = "_worldbook";
/// V2 阶段二「手账与修稿辅助」隔离目录名。
pub const JOURNAL_DIR_NAME: &str = "_journal";
/// V2 阶段三「写作辅助（锦囊与描法词典）」书库级共享目录名。
pub const ASSISTANT_DIR_NAME: &str = "_assistant";
/// 固定置顶的草稿箱目录名。
pub const DRAFTS_DIR_NAME: &str = "00_灵感与草稿箱";
/// 作品元数据文件名。
pub const BOOK_FILE_NAME: &str = "book.json";
/// 每日码字统计文件名。
pub const DAILY_STATS_FILE_NAME: &str = "daily_stats.json";
/// 历史快照目录名。
pub const SNAPSHOTS_DIR_NAME: &str = "snapshots";
/// 章/草稿文件扩展名（含点号）。
pub const CHAPTER_SUFFIX: &str = ".txt";
/// 回收站保留天数（功能设计 §3.4）。
pub const TRASH_RETENTION_DAYS: i64 = 180;

fn default_schema_version() -> u32 {
    BOOK_SCHEMA_VERSION
}

/// 连载状态。序列化为 `serializing` / `completed` / `paused`。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BookStatus {
    Serializing,
    Completed,
    Paused,
}

impl BookStatus {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Serializing => "serializing",
            Self::Completed => "completed",
            Self::Paused => "paused",
        }
    }

    /// 宽松解析：同时接受 `serializing` / `连载中` 等展示文案，未知值回落到连载中。
    pub fn parse_lossy(raw: &str) -> Self {
        match raw.trim() {
            "completed" | "已完结" | "完结" => Self::Completed,
            "paused" | "暂停" | "已暂停" => Self::Paused,
            _ => Self::Serializing,
        }
    }
}

/// 封面配置：V1 仅使用内置预设，`customImageRelPath` 为后续自定义图片预留。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Cover {
    pub kind: String,
    pub preset_id: String,
    pub custom_image_rel_path: Option<String>,
}

impl Cover {
    /// 六套内置封面预设（雾港 / 山间 / 夏日 / 旧巷 / 月窗 / 夜幕）。
    pub const PRESET_IDS: [&'static str; 6] = [
        "tide",
        "mountain",
        "summer",
        "terracotta",
        "moonlight",
        "twilight",
    ];

    pub fn preset(preset_id: &str) -> Self {
        let id = if Self::PRESET_IDS.contains(&preset_id) {
            preset_id
        } else {
            Self::PRESET_IDS[0]
        };
        Self {
            kind: "preset".to_string(),
            preset_id: id.to_string(),
            custom_image_rel_path: None,
        }
    }
}

impl Default for Cover {
    fn default() -> Self {
        Self::preset(Self::PRESET_IDS[0])
    }
}

/// 章节或草稿文档节点。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DocNode {
    pub doc_id: String,
    pub title: String,
    pub file_name: String,
    pub order: u32,
    pub word_count: u64,
    pub counted_baseline: u64,
    pub updated_at: i64,
}

impl DocNode {
    pub fn new(doc_id: String, title: String, order: u32, now_ms: i64, file_name: String) -> Self {
        Self {
            doc_id,
            title,
            file_name,
            order,
            word_count: 0,
            counted_baseline: 0,
            updated_at: now_ms,
        }
    }
}

/// 卷节点（物理目录 `01_卷名`）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct VolumeNode {
    pub volume_id: String,
    pub title: String,
    pub folder_name: String,
    pub order: u32,
    pub updated_at: i64,
    #[serde(default)]
    pub chapters: Vec<DocNode>,
}

/// 作品元数据。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct BookMeta {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub book_id: String,
    pub title: String,
    pub author: String,
    pub summary: String,
    pub status: BookStatus,
    pub cover: Cover,
    pub created_at: i64,
    pub updated_at: i64,
    #[serde(default)]
    pub drafts: Vec<DocNode>,
    #[serde(default)]
    pub volumes: Vec<VolumeNode>,
}

impl BookMeta {
    /// 新建作品：名称与封面/状态来自用户输入，其余字段初始化。
    pub fn new(
        book_id: String,
        title: &str,
        author: &str,
        summary: &str,
        status: BookStatus,
        cover: Cover,
        now_ms: i64,
    ) -> Result<Self> {
        let title = sanitize_title(title)?;
        Ok(Self {
            schema_version: BOOK_SCHEMA_VERSION,
            book_id,
            title,
            author: author.trim().to_string(),
            summary: summary.trim().to_string(),
            status,
            cover,
            created_at: now_ms,
            updated_at: now_ms,
            drafts: Vec::new(),
            volumes: Vec::new(),
        })
    }

    /// 作品根目录下所有 `.txt` 章节的累计字数。
    pub fn total_word_count(&self) -> u64 {
        let drafts = self.drafts.iter().map(|d| d.word_count).sum::<u64>();
        let chapters = self
            .volumes
            .iter()
            .flat_map(|v| v.chapters.iter())
            .map(|c| c.word_count)
            .sum::<u64>();
        drafts + chapters
    }

    /// 章/草稿总数（不含卷）。
    pub fn doc_count(&self) -> usize {
        self.drafts.len() + self.volumes.iter().map(|v| v.chapters.len()).sum::<usize>()
    }

    pub fn load(path: &Path) -> Result<Self> {
        let bytes = std::fs::read(path).map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => MewseError::workspace_not_found(path),
            _ => io_err("读取作品元数据失败", &e),
        })?;
        serde_json::from_slice::<Self>(&bytes).map_err(|e| MewseError::CorruptionRecovered {
            message: format!("作品元数据无法解析（{}）：{e}", path.display()),
        })
    }

    pub fn save(&self, path: &Path) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|e| MewseError::internal_io(format!("序列化作品元数据失败：{e}")))?;
        atomic_write(path, &bytes)
    }
}

/// 一部作品在磁盘上的完整布局路径。
#[derive(Debug, Clone)]
pub struct BookLayout {
    pub root: PathBuf,
}

impl BookLayout {
    pub fn new(root: impl Into<PathBuf>) -> Self {
        Self { root: root.into() }
    }

    pub fn meta_dir(&self) -> PathBuf {
        self.root.join(META_DIR_NAME)
    }

    pub fn book_file(&self) -> PathBuf {
        self.meta_dir().join(BOOK_FILE_NAME)
    }

    pub fn daily_stats_file(&self) -> PathBuf {
        self.meta_dir().join(DAILY_STATS_FILE_NAME)
    }

    pub fn snapshots_dir(&self) -> PathBuf {
        self.meta_dir().join(SNAPSHOTS_DIR_NAME)
    }

    pub fn trash_dir(&self) -> PathBuf {
        self.root.join(TRASH_DIR_NAME)
    }

    pub fn worldbook_dir(&self) -> PathBuf {
        self.root.join(WORLDBOOK_DIR_NAME)
    }

    pub fn journal_dir(&self) -> PathBuf {
        self.root.join(JOURNAL_DIR_NAME)
    }

    pub fn drafts_dir(&self) -> PathBuf {
        self.root.join(DRAFTS_DIR_NAME)
    }

    pub fn volume_dir(&self, folder_name: &str) -> PathBuf {
        self.root.join(folder_name)
    }

    /// 标准文件夹初始化：`_meta/snapshots/`、`_trash/`、`_worldbook/`、`00_灵感与草稿箱/`，
    /// 以及默认第一卷（原型新建作品即带「第一卷」骨架）。
    pub fn initialize(&self, first_volume_folder: &str) -> Result<()> {
        for dir in [
            self.meta_dir(),
            self.snapshots_dir(),
            self.trash_dir(),
            self.worldbook_dir(),
            self.drafts_dir(),
        ] {
            std::fs::create_dir_all(&dir).map_err(|e| io_err("初始化作品标准目录失败", &e))?;
        }
        let volume_dir = self.volume_dir(first_volume_folder);
        std::fs::create_dir_all(&volume_dir).map_err(|e| io_err("初始化第一卷目录失败", &e))?;
        Ok(())
    }
}

/// 在作品根目录创建空章节文件（已存在时自动追加 `(n)` 后缀），返回最终文件名。
pub fn create_chapter_file(dir: &Path, file_name: &str) -> Result<String> {
    std::fs::create_dir_all(dir).map_err(|e| io_err("创建章节所在目录失败", &e))?;
    let existing = crate::fs::naming::existing_names(dir);
    let stem = file_name
        .strip_suffix(".txt")
        .unwrap_or(file_name)
        .to_string();
    let final_name = unique_name(&stem, Some("txt"), &existing);
    let path = dir.join(&final_name);
    crate::fs::atomic::atomic_write(&path, b"")?;
    Ok(final_name)
}

/// 判断目录名是否为书库或作品保留目录（不视为作品）。
pub fn is_reserved_entry(name: &str) -> bool {
    name == MEWSE_DIR_NAME
        || name == META_DIR_NAME
        || name == TRASH_DIR_NAME
        || name == WORLDBOOK_DIR_NAME
        || name == JOURNAL_DIR_NAME
        || name == ASSISTANT_DIR_NAME
        || name.starts_with('.')
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_book(title: &str) -> BookMeta {
        BookMeta::new(
            "book-a1b2c3".to_string(),
            title,
            "林见夏",
            "一座不存在的港口。",
            BookStatus::Serializing,
            Cover::preset("tide"),
            1_794_000_000_000,
        )
        .unwrap()
    }

    #[test]
    fn book_meta_sanitizes_title_but_keeps_display_chars() {
        // 全角冒号与问号在 Windows 下合法，属于“可展示但会净化半角非法字符”的范畴。
        let book = sample_book("雾港来信：第一卷？");
        assert_eq!(book.title, "雾港来信：第一卷？");
        assert_eq!(book.schema_version, BOOK_SCHEMA_VERSION);
    }

    #[test]
    fn book_meta_replaces_half_width_illegal_chars() {
        let book = sample_book("雾港/来信");
        assert_eq!(book.title, "雾港 来信");
    }

    #[test]
    fn book_meta_roundtrip_json_camel_case() {
        let dir = crate::test_support::tempdir();
        let layout = BookLayout::new(dir.path().join("雾港来信"));
        layout.initialize("01_第一卷").unwrap();
        let mut book = sample_book("雾港来信");
        book.volumes.push(VolumeNode {
            volume_id: "vol-01".to_string(),
            title: "第一卷".to_string(),
            folder_name: "01_第一卷".to_string(),
            order: 1,
            updated_at: 1_795_180_000_000,
            chapters: vec![DocNode {
                doc_id: "doc-ch01".to_string(),
                title: "雨夜来客".to_string(),
                file_name: "001_雨夜来客.txt".to_string(),
                order: 1,
                word_count: 3102,
                counted_baseline: 3102,
                updated_at: 1_795_120_000_000,
            }],
        });
        book.save(&layout.book_file()).unwrap();

        let raw = std::fs::read_to_string(layout.book_file()).unwrap();
        assert!(raw.contains("\"bookId\""));
        assert!(raw.contains("\"wordCount\""));
        assert!(raw.contains("\"status\": \"serializing\""));

        let loaded = BookMeta::load(&layout.book_file()).unwrap();
        assert_eq!(loaded, book);
        assert_eq!(loaded.total_word_count(), 3102);
        assert_eq!(loaded.doc_count(), 1);
    }

    #[test]
    fn layout_initializes_standard_directories() {
        let dir = crate::test_support::tempdir();
        let layout = BookLayout::new(dir.path().join("雾港来信"));
        layout.initialize("01_第一卷").unwrap();
        for p in [
            layout.meta_dir(),
            layout.snapshots_dir(),
            layout.trash_dir(),
            layout.worldbook_dir(),
            layout.drafts_dir(),
            layout.volume_dir("01_第一卷"),
        ] {
            assert!(p.is_dir(), "缺少目录：{}", p.display());
        }
    }

    #[test]
    fn create_chapter_file_avoids_name_collision() {
        let dir = crate::test_support::tempdir();
        let first = create_chapter_file(dir.path(), "001_雨夜来客.txt").unwrap();
        let second = create_chapter_file(dir.path(), "001_雨夜来客.txt").unwrap();
        assert_eq!(first, "001_雨夜来客.txt");
        assert_eq!(second, "001_雨夜来客 (2).txt");
        assert!(dir.path().join(&second).exists());
    }

    #[test]
    fn reserved_entries_are_not_books() {
        assert!(is_reserved_entry(".mewse"));
        assert!(is_reserved_entry("_meta"));
        assert!(is_reserved_entry("_trash"));
        assert!(is_reserved_entry("_worldbook"));
        assert!(is_reserved_entry("_journal"));
        assert!(is_reserved_entry("_assistant"));
        assert!(is_reserved_entry(".hidden"));
        assert!(!is_reserved_entry("雾港来信"));
    }

    #[test]
    fn status_parses_display_text_and_defaults_to_serializing() {
        assert_eq!(BookStatus::parse_lossy("已完结"), BookStatus::Completed);
        assert_eq!(BookStatus::parse_lossy("paused"), BookStatus::Paused);
        assert_eq!(BookStatus::parse_lossy("unknown"), BookStatus::Serializing);
        assert_eq!(BookStatus::Completed.as_str(), "completed");
    }

    #[test]
    fn cover_falls_back_to_first_preset() {
        assert_eq!(Cover::preset("summer").preset_id, "summer");
        assert_eq!(Cover::preset("terracotta").preset_id, "terracotta");
        assert_eq!(Cover::preset("moonlight").preset_id, "moonlight");
        assert_eq!(Cover::preset("twilight").preset_id, "twilight");
        assert_eq!(Cover::preset("neon").preset_id, "tide");
        assert_eq!(Cover::default().preset_id, "tide");
    }
}
