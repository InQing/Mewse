//! 手账 `_journal/` 本地磁盘读写与原子持久化实现（严格隔离正文 `.txt`，统一走 `atomic_write` 与 `EchoGuard`）。

use std::collections::{BTreeMap, HashSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::book::meta::{BookLayout, JOURNAL_DIR_NAME};
use crate::book::tree::BookTreeStore;
use crate::doc::content_sha256;
use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::atomic_write;
use crate::fs::echo_guard::EchoGuard;
use crate::fs::encoding::normalize_newlines;
use crate::journal::types::{
    AnnotationItem, ChapterJournalMeta, CheckPrefs, ForeshadowItem, JournalData,
    JournalMutationOutcome, NoteItem, JOURNAL_SCHEMA_VERSION,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct AnnotationsFile {
    #[serde(default = "default_version")]
    schema_version: u32,
    #[serde(default)]
    annotations: Vec<AnnotationItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ForeshadowsFile {
    #[serde(default = "default_version")]
    schema_version: u32,
    #[serde(default)]
    foreshadows: Vec<ForeshadowItem>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct NotesFile {
    #[serde(default = "default_version")]
    schema_version: u32,
    #[serde(default)]
    notes: Vec<NoteItem>,
}

fn default_version() -> u32 {
    JOURNAL_SCHEMA_VERSION
}

/// 校验手账实体与文档 ID：仅允许 ASCII 字母、数字、`-` 与 `_`，杜绝路径穿越。
pub fn validate_journal_id(id: &str) -> Result<()> {
    let trimmed = id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 80
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(MewseError::invalid_file_name(format!(
            "非法的手账标识：{id}"
        )));
    }
    Ok(())
}

struct BookPaths {
    book_folder: String,
    journal_root: PathBuf,
}

impl BookPaths {
    fn open(workspace_root: &Path, book_id: &str) -> Result<Self> {
        let store = BookTreeStore::open(workspace_root, book_id)?;
        let book_folder = store
            .root
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .ok_or_else(|| MewseError::workspace_not_found("无法解析作品目录名称"))?;
        let journal_root = BookLayout::new(&store.root).journal_dir();
        Ok(Self {
            book_folder,
            journal_root,
        })
    }

    fn annotations_file(&self) -> PathBuf {
        self.journal_root.join("annotations.json")
    }

    fn foreshadows_file(&self) -> PathBuf {
        self.journal_root.join("foreshadows.json")
    }

    fn notes_file(&self) -> PathBuf {
        self.journal_root.join("notes.json")
    }

    fn chapters_dir(&self) -> PathBuf {
        self.journal_root.join("chapters")
    }

    fn chapter_file(&self, doc_id: &str) -> PathBuf {
        self.chapters_dir().join(format!("{doc_id}.json"))
    }

    fn check_prefs_file(&self) -> PathBuf {
        self.journal_root.join("check_prefs.json")
    }

    fn rel_path(&self, suffix: &str) -> String {
        format!("{}/{JOURNAL_DIR_NAME}/{suffix}", self.book_folder)
    }
}

fn atomic_write_bytes(abs: &Path, bytes: &[u8], echo: Option<&EchoGuard>) -> Result<()> {
    if let Some(guard) = echo {
        guard.record_write(abs, content_sha256(bytes));
    }
    atomic_write(abs, bytes)
}

fn atomic_write_json<T: Serialize>(abs: &Path, value: &T, echo: Option<&EchoGuard>) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|e| MewseError::internal_io(format!("序列化手账数据失败：{e}")))?;
    atomic_write_bytes(abs, &bytes, echo)
}

fn remove_file_if_exists(abs: &Path, echo: Option<&EchoGuard>) -> Result<bool> {
    if !abs.exists() {
        return Ok(false);
    }
    if let Some(guard) = echo {
        guard.record_path_op(abs);
    }
    fs::remove_file(abs).map_err(|e| io_err("删除手账文件失败", &e))?;
    Ok(true)
}

fn read_json_or_default<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    if !path.is_file() {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice::<T>(&bytes).ok()
}

fn normalize_ann_type(raw: &str) -> String {
    match raw {
        "check" | "note" | "fix" => raw.to_string(),
        _ => "fix".to_string(),
    }
}

fn normalize_anchor_kind(raw: &str) -> String {
    match raw {
        "paragraph" => "paragraph".to_string(),
        _ => "range".to_string(),
    }
}

fn normalize_foreshadow_status(raw: &str) -> String {
    match raw {
        "resolved" | "setup" | "open" => raw.to_string(),
        _ => "open".to_string(),
    }
}

fn normalize_foreshadow_role(raw: &str) -> String {
    match raw {
        "hint" | "payoff" | "plant" => raw.to_string(),
        _ => "plant".to_string(),
    }
}

/// 读取作品级手账全部数据（旧作品无 `_journal/` 时返回默认空结构，绝不创建目录或污染磁盘）。
pub fn load_journal_data(workspace_root: &Path, book_id: &str) -> Result<JournalData> {
    let paths = BookPaths::open(workspace_root, book_id)?;
    load_journal_data_from_paths(&paths)
}

fn load_journal_data_from_paths(paths: &BookPaths) -> Result<JournalData> {
    if !paths.journal_root.is_dir() {
        return Ok(JournalData::default());
    }

    let annotations = read_json_or_default::<AnnotationsFile>(&paths.annotations_file())
        .map(|f| f.annotations)
        .unwrap_or_default();

    let foreshadows = read_json_or_default::<ForeshadowsFile>(&paths.foreshadows_file())
        .map(|f| f.foreshadows)
        .unwrap_or_default();

    let notes = read_json_or_default::<NotesFile>(&paths.notes_file())
        .map(|f| f.notes)
        .unwrap_or_default();

    let mut chapters = BTreeMap::new();
    let chapters_dir = paths.chapters_dir();
    if chapters_dir.is_dir() {
        for entry in
            fs::read_dir(&chapters_dir).map_err(|e| io_err("读取手账章节元数据失败", &e))?
        {
            let Ok(entry) = entry else { continue };
            let path = entry.path();
            if !path.is_file() || path.extension().and_then(|s| s.to_str()) != Some("json") {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if validate_journal_id(stem).is_err() {
                continue;
            }
            if let Some(mut meta) = read_json_or_default::<ChapterJournalMeta>(&path) {
                meta.doc_id = stem.to_string();
                chapters.insert(stem.to_string(), meta);
            }
        }
    }

    let check_prefs =
        read_json_or_default::<CheckPrefs>(&paths.check_prefs_file()).unwrap_or_default();

    Ok(JournalData {
        schema_version: JOURNAL_SCHEMA_VERSION,
        annotations,
        foreshadows,
        notes,
        chapters,
        check_prefs,
    })
}

/// 原子保存全书批注台账。
pub fn save_annotations(
    workspace_root: &Path,
    book_id: &str,
    mut annotations: Vec<AnnotationItem>,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<JournalMutationOutcome> {
    for ann in &mut annotations {
        validate_journal_id(&ann.id)?;
        validate_journal_id(&ann.doc_id)?;
        validate_journal_id(&ann.anchor.doc_id)?;
        ann.ann_type = normalize_ann_type(&ann.ann_type);
        ann.anchor.kind = normalize_anchor_kind(&ann.anchor.kind);
        if ann.ann_type == "note" {
            // 脂批不参与待修/待查解决状态
            ann.resolved = false;
        }
    }
    let paths = BookPaths::open(workspace_root, book_id)?;
    let file = AnnotationsFile {
        schema_version: JOURNAL_SCHEMA_VERSION,
        annotations,
    };
    atomic_write_json(&paths.annotations_file(), &file, echo.map(|e| e.as_ref()))?;
    let data = load_journal_data_from_paths(&paths)?;
    Ok(JournalMutationOutcome {
        changed_rel_paths: vec![paths.rel_path("annotations.json")],
        deleted_rel_paths: Vec::new(),
        data,
    })
}

/// 原子保存全书伏笔台账。
pub fn save_foreshadows(
    workspace_root: &Path,
    book_id: &str,
    mut foreshadows: Vec<ForeshadowItem>,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<JournalMutationOutcome> {
    for fs_item in &mut foreshadows {
        validate_journal_id(&fs_item.id)?;
        fs_item.status = normalize_foreshadow_status(&fs_item.status);
        for anchor in &mut fs_item.anchors {
            validate_journal_id(&anchor.id)?;
            validate_journal_id(&anchor.anchor.doc_id)?;
            anchor.role = normalize_foreshadow_role(&anchor.role);
            anchor.anchor.kind = normalize_anchor_kind(&anchor.anchor.kind);
        }
    }
    let paths = BookPaths::open(workspace_root, book_id)?;
    let file = ForeshadowsFile {
        schema_version: JOURNAL_SCHEMA_VERSION,
        foreshadows,
    };
    atomic_write_json(&paths.foreshadows_file(), &file, echo.map(|e| e.as_ref()))?;
    let data = load_journal_data_from_paths(&paths)?;
    Ok(JournalMutationOutcome {
        changed_rel_paths: vec![paths.rel_path("foreshadows.json")],
        deleted_rel_paths: Vec::new(),
        data,
    })
}

/// 原子保存作品级「灵感」列表（自动清洗空标签并去重）。
pub fn save_notes(
    workspace_root: &Path,
    book_id: &str,
    mut notes: Vec<NoteItem>,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<JournalMutationOutcome> {
    for note in &mut notes {
        validate_journal_id(&note.id)?;
        let mut seen = HashSet::new();
        let mut cleaned_tags = Vec::new();
        for tag in &note.tags {
            let clean = tag.trim().trim_start_matches('#').to_string();
            if !clean.is_empty() && seen.insert(clean.clone()) {
                cleaned_tags.push(clean);
            }
        }
        note.tags = cleaned_tags;
    }
    let paths = BookPaths::open(workspace_root, book_id)?;
    let file = NotesFile {
        schema_version: JOURNAL_SCHEMA_VERSION,
        notes,
    };
    atomic_write_json(&paths.notes_file(), &file, echo.map(|e| e.as_ref()))?;
    let data = load_journal_data_from_paths(&paths)?;
    Ok(JournalMutationOutcome {
        changed_rel_paths: vec![paths.rel_path("notes.json")],
        deleted_rel_paths: Vec::new(),
        data,
    })
}

/// 保存单章扩展元数据（「作者的话」与 V3 预留 `chapterSummary`）。
///
/// - `author_note` 为 `Some(text)` 时写入/更新作话（保留空串以维持刚插入未输入时的显式激活态），
///   为 `None` 时移除作话；
/// - `chapter_summary` 为 `None` 时保留磁盘上已有的 `chapterSummary` 值不被误清；
/// - 当作话与章节总结均为 `None` 时，直接删除 `_journal/chapters/<docId>.json` 恢复零占位；
/// - 绝不触碰任何章节 `.txt`、`_meta/book.json` 或 `_meta/daily_stats.json`。
pub fn save_chapter_meta(
    workspace_root: &Path,
    book_id: &str,
    doc_id: &str,
    author_note: Option<String>,
    chapter_summary: Option<Option<String>>,
    now_ms: i64,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<JournalMutationOutcome> {
    validate_journal_id(doc_id)?;
    let paths = BookPaths::open(workspace_root, book_id)?;
    let file_path = paths.chapter_file(doc_id);
    let existing = read_json_or_default::<ChapterJournalMeta>(&file_path);

    let normalized_author_note = author_note.map(|s| normalize_newlines(&s));
    let final_summary = match chapter_summary {
        Some(next) => next.map(|s| normalize_newlines(&s)),
        None => existing.and_then(|m| m.chapter_summary),
    };

    let rel = paths.rel_path(&format!("chapters/{doc_id}.json"));
    let mut changed_rel_paths = Vec::new();
    let mut deleted_rel_paths = Vec::new();
    let echo_ref = echo.map(|e| e.as_ref());

    if normalized_author_note.is_none() && final_summary.is_none() {
        if remove_file_if_exists(&file_path, echo_ref)? {
            deleted_rel_paths.push(rel);
        }
    } else {
        let meta = ChapterJournalMeta {
            schema_version: JOURNAL_SCHEMA_VERSION,
            doc_id: doc_id.to_string(),
            author_note: normalized_author_note,
            chapter_summary: final_summary,
            updated_at: now_ms,
        };
        atomic_write_json(&file_path, &meta, echo_ref)?;
        changed_rel_paths.push(rel);
    }

    let data = load_journal_data_from_paths(&paths)?;
    Ok(JournalMutationOutcome {
        changed_rel_paths,
        deleted_rel_paths,
        data,
    })
}

/// 原子保存作品级体检忽略词表。
pub fn save_check_prefs(
    workspace_root: &Path,
    book_id: &str,
    mut prefs: CheckPrefs,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<JournalMutationOutcome> {
    let mut seen = HashSet::new();
    let mut cleaned = Vec::new();
    for word in prefs.ignored_words {
        let trimmed = word.trim().to_string();
        if !trimmed.is_empty() && seen.insert(trimmed.clone()) {
            cleaned.push(trimmed);
        }
    }
    prefs.schema_version = JOURNAL_SCHEMA_VERSION;
    prefs.ignored_words = cleaned;

    let paths = BookPaths::open(workspace_root, book_id)?;
    atomic_write_json(&paths.check_prefs_file(), &prefs, echo.map(|e| e.as_ref()))?;
    let data = load_journal_data_from_paths(&paths)?;
    Ok(JournalMutationOutcome {
        changed_rel_paths: vec![paths.rel_path("check_prefs.json")],
        deleted_rel_paths: Vec::new(),
        data,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::library::{create_book, CreateBookInput};
    use crate::book::tree::{BookTreeStore, NodeParent};
    use crate::journal::types::{ForeshadowAnchor, TextAnchor};

    fn setup_book() -> (tempfile::TempDir, String, String, PathBuf) {
        let dir = crate::test_support::tempdir();
        let created = create_book(
            dir.path(),
            CreateBookInput {
                title: "雾港来信".into(),
                author: "林见夏".into(),
                summary: "".into(),
                status: "serializing".into(),
                cover_preset: "tide".into(),
            },
            1_796_000_000_000,
        )
        .unwrap();
        let mut store = BookTreeStore::open(dir.path(), &created.book_id).unwrap();
        let vol_id = store.meta.volumes[0].volume_id.clone();
        let ch = store
            .create_doc(
                NodeParent::Volume,
                Some(&vol_id),
                "第一章 初临",
                1_796_000_000_100,
            )
            .unwrap();
        let disk_path = store
            .root
            .join(&store.meta.volumes[0].folder_name)
            .join(&ch.file_name);
        fs::write(&disk_path, "窗外海雾渐起。\n「你来了。」".as_bytes()).unwrap();
        (dir, created.book_id, ch.doc_id, disk_path)
    }

    #[test]
    fn lazy_load_old_book_does_not_create_journal_dir() {
        let (dir, book_id, _, _) = setup_book();
        let store = BookTreeStore::open(dir.path(), &book_id).unwrap();
        let journal_dir = BookLayout::new(&store.root).journal_dir();
        assert!(!journal_dir.exists());

        let data = load_journal_data(dir.path(), &book_id).unwrap();
        assert!(data.annotations.is_empty());
        assert!(data.foreshadows.is_empty());
        assert!(data.notes.is_empty());
        assert!(data.chapters.is_empty());
        assert!(data.check_prefs.ignored_words.is_empty());
        assert!(!journal_dir.exists());
    }

    #[test]
    fn annotations_foreshadows_notes_and_check_prefs_roundtrip() {
        let (dir, book_id, doc_id, _) = setup_book();
        let now = 1_796_100_000_000;

        let ann_out = save_annotations(
            dir.path(),
            &book_id,
            vec![
                AnnotationItem {
                    id: "ann-1".into(),
                    doc_id: doc_id.clone(),
                    ann_type: "fix".into(),
                    content: "这里海雾描写可以更克制".into(),
                    anchor: TextAnchor {
                        doc_id: doc_id.clone(),
                        kind: "range".into(),
                        quote: "窗外海雾渐起".into(),
                        prefix: "".into(),
                        suffix: "。".into(),
                        start: 0,
                        end: 6,
                        orphaned: false,
                    },
                    resolved: false,
                    created_at: now,
                    updated_at: now,
                },
                AnnotationItem {
                    id: "ann-2".into(),
                    doc_id: doc_id.clone(),
                    ann_type: "note".into(),
                    content: "这句好甜！".into(),
                    anchor: TextAnchor {
                        doc_id: doc_id.clone(),
                        kind: "paragraph".into(),
                        quote: "「你来了。」".into(),
                        prefix: "".into(),
                        suffix: "".into(),
                        start: 8,
                        end: 13,
                        orphaned: true,
                    },
                    resolved: true, // 脂批应被强制归零
                    created_at: now,
                    updated_at: now,
                },
            ],
            None,
        )
        .unwrap();
        assert_eq!(ann_out.changed_rel_paths.len(), 1);
        assert_eq!(ann_out.data.annotations.len(), 2);
        assert!(!ann_out.data.annotations[1].resolved);

        let fs_out = save_foreshadows(
            dir.path(),
            &book_id,
            vec![ForeshadowItem {
                id: "fs-1".into(),
                title: "灯塔钥匙".into(),
                truth: "通往地下室".into(),
                status: "open".into(),
                arc_tag: "雾港秘闻".into(),
                notes: "".into(),
                anchors: vec![ForeshadowAnchor {
                    id: "fa-1".into(),
                    role: "plant".into(),
                    note: "初次提及".into(),
                    anchor: TextAnchor {
                        doc_id: doc_id.clone(),
                        kind: "range".into(),
                        quote: "窗外海雾".into(),
                        prefix: "".into(),
                        suffix: "".into(),
                        start: 0,
                        end: 4,
                        orphaned: false,
                    },
                    created_at: now,
                }],
                created_at: now,
                updated_at: now,
            }],
            None,
        )
        .unwrap();
        assert_eq!(fs_out.data.foreshadows.len(), 1);
        assert_eq!(fs_out.data.foreshadows[0].anchors[0].role, "plant");

        let note_out = save_notes(
            dir.path(),
            &book_id,
            vec![NoteItem {
                id: "note-1".into(),
                text: "钟楼半夜倒走三分钟".into(),
                tags: vec!["#悬疑".into(), "悬疑".into(), " ".into(), "大纲".into()],
                pinned: true,
                used: false,
                created_at: now,
                updated_at: now,
            }],
            None,
        )
        .unwrap();
        assert_eq!(note_out.data.notes[0].tags, vec!["悬疑", "大纲"]);

        let prefs_out = save_check_prefs(
            dir.path(),
            &book_id,
            CheckPrefs {
                schema_version: JOURNAL_SCHEMA_VERSION,
                ignored_words: vec!["于是".into(), "于是".into(), " ".into(), "雾港".into()],
            },
            None,
        )
        .unwrap();
        assert_eq!(
            prefs_out.data.check_prefs.ignored_words,
            vec!["于是", "雾港"]
        );

        let reloaded = load_journal_data(dir.path(), &book_id).unwrap();
        assert_eq!(reloaded.annotations.len(), 2);
        assert_eq!(reloaded.foreshadows.len(), 1);
        assert_eq!(reloaded.notes.len(), 1);
        assert_eq!(reloaded.check_prefs.ignored_words, vec!["于是", "雾港"]);
    }

    #[test]
    fn author_note_isolates_chapter_txt_and_preserves_summary_slot() {
        let (dir, book_id, doc_id, txt_path) = setup_book();
        let original_bytes = fs::read(&txt_path).unwrap();
        let now = 1_796_200_000_000;

        // 1. 写入作者的话（包含空作话激活态与实际内容），正文 .txt 字节零变化
        let inserted = save_chapter_meta(
            dir.path(),
            &book_id,
            &doc_id,
            Some("感谢追读~".into()),
            None,
            now,
            None,
        )
        .unwrap();
        assert_eq!(
            inserted
                .data
                .chapters
                .get(&doc_id)
                .unwrap()
                .author_note
                .as_deref(),
            Some("感谢追读~")
        );
        assert_eq!(fs::read(&txt_path).unwrap(), original_bytes);

        // 2. 写入 V3 预留章节总结后，移除作者的话不应破坏章节总结
        save_chapter_meta(
            dir.path(),
            &book_id,
            &doc_id,
            Some("更新作话".into()),
            Some(Some("主角初抵雾港。".into())),
            now + 10,
            None,
        )
        .unwrap();
        let cleared_note =
            save_chapter_meta(dir.path(), &book_id, &doc_id, None, None, now + 20, None).unwrap();
        let meta = cleared_note.data.chapters.get(&doc_id).unwrap();
        assert!(meta.author_note.is_none());
        assert_eq!(meta.chapter_summary.as_deref(), Some("主角初抵雾港。"));
        assert_eq!(fs::read(&txt_path).unwrap(), original_bytes);

        // 3. 两者均清空时直接删除文件，记录 deleted_rel_paths
        let removed_all = save_chapter_meta(
            dir.path(),
            &book_id,
            &doc_id,
            None,
            Some(None),
            now + 30,
            None,
        )
        .unwrap();
        assert!(!removed_all.data.chapters.contains_key(&doc_id));
        assert_eq!(removed_all.deleted_rel_paths.len(), 1);
        assert_eq!(fs::read(&txt_path).unwrap(), original_bytes);
    }

    #[test]
    fn rejects_path_traversal_ids() {
        let (dir, book_id, _, _) = setup_book();
        let err = save_chapter_meta(
            dir.path(),
            &book_id,
            "../evil",
            Some("test".into()),
            None,
            0,
            None,
        )
        .unwrap_err();
        assert!(matches!(err, MewseError::InvalidFileName { .. }));

        let err2 = save_notes(
            dir.path(),
            &book_id,
            vec![NoteItem {
                id: "a/b".into(),
                text: "bad".into(),
                tags: vec![],
                pinned: false,
                used: false,
                created_at: 0,
                updated_at: 0,
            }],
            None,
        )
        .unwrap_err();
        assert!(matches!(err2, MewseError::InvalidFileName { .. }));
    }
}
