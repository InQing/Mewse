//! 外部 `.txt` 只读导入：规范作品目录识别、散落文本/目录批量导入、编码嗅探与净化。
//!
//! **四项铁律**（功能设计 §2.4）：全程只读复制外部源、绝不修改原始文件、仅适配 `.txt` 纯文本、
//! 导入内容不计入每日码字热力图增量（有效字数直接固化进 `counted_baseline`）。
//!
//! 源文件只以 `fs::read` 读取字节，任何写盘都发生在书库内，因此原始文件的内容、编码与
//! 修改时间均保持不变。

use std::fs;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::book::meta::{
    BookLayout, BookMeta, BookStatus, Cover, DocNode, VolumeNode, BOOK_FILE_NAME,
    BOOK_SCHEMA_VERSION, CHAPTER_SUFFIX, DRAFTS_DIR_NAME,
};
use crate::book::tree::{new_id, BookTree, BookTreeStore, NodeParent};
use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::atomic_write;
use crate::fs::encoding::{decode_bytes, purify_paragraphs};
use crate::fs::naming::{
    chapter_prefix, existing_names, leading_number, sanitize_title, unique_name, volume_prefix,
};

/// 导入模式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ImportMode {
    /// 以选定文件夹作为整部作品导入（子文件夹映射为卷）。
    FolderAsBook,
    /// 在目标作品/卷下批量导入散落 `.txt` 章节。
    Chapters,
}

impl ImportMode {
    pub fn parse_lossy(raw: &str) -> Result<Self> {
        match raw.trim() {
            "folder_as_book" | "folderAsBook" | "book" => Ok(Self::FolderAsBook),
            "chapters" | "chapter" => Ok(Self::Chapters),
            other => Err(MewseError::invalid_file_name(format!(
                "未知的导入模式：{other}"
            ))),
        }
    }
}

/// 导入预览入参。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreviewInput {
    pub mode: String,
    /// 外部目录（整书导入）或目标作品 ID（章节导入时配合 `filePaths`）。
    pub source_path: String,
    #[serde(default)]
    pub file_paths: Vec<String>,
    /// 是否按文件名首个阿拉伯数字排序（默认开启）。
    #[serde(default = "default_true")]
    pub auto_sort: bool,
    /// 章节导入时的目标卷 ID；`None` 表示导入草稿箱。
    #[serde(default)]
    pub target_volume_id: Option<String>,
    #[serde(default)]
    pub book_id: Option<String>,
}

fn default_true() -> bool {
    true
}

/// 预览中单个待导入文件。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreviewItem {
    /// 源文件路径（仅供前端展示，导入时只用索引）。
    pub source_path: String,
    pub file_name: String,
    /// 识别出的标题（去扩展名、去序号前缀）。
    pub title: String,
    /// 文件名首个阿拉伯数字（无则为 `None`）。
    pub leading_number: Option<u64>,
    /// 嗅探到的编码：`utf-8` / `utf-8-bom` / `gb18030` …
    pub encoding: String,
    /// 有效字数（净化后的中文字符 + 非空白字符统计口径见 `count_words`）。
    pub word_count: u64,
    /// 净化后的段落数。
    pub paragraph_count: usize,
    /// 子目录名（整书导入时映射为卷名；根目录下的文件为 `None`）。
    pub folder: Option<String>,
}

/// 预览结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportPreview {
    pub mode: ImportMode,
    pub items: Vec<ImportPreviewItem>,
    /// 因非 `.txt` 被跳过的文件数。
    pub skipped_non_txt: usize,
    /// 因编码无法识别或读取失败被跳过的文件数。
    pub skipped_failed: usize,
    /// 识别出的子目录（映射为卷）名称，按名称排序。
    pub folders: Vec<String>,
    /// 是否启用了首数字排序。
    pub auto_sort: bool,
    /// 目标作品标题（整书导入时用源目录名）。
    pub suggested_book_title: String,
    /// 原始文件不会被修改的固定声明。
    pub read_only_notice: String,
}

/// 执行导入入参。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExecuteImportInput {
    pub mode: String,
    pub source_path: String,
    #[serde(default)]
    pub file_paths: Vec<String>,
    #[serde(default = "default_true")]
    pub auto_sort: bool,
    /// 章节导入的目标作品 ID。
    #[serde(default)]
    pub book_id: Option<String>,
    /// 章节导入的目标卷 ID；`None` 表示导入草稿箱。
    #[serde(default)]
    pub target_volume_id: Option<String>,
    /// 章节导入时每章写入的标题前缀（如“第 n 章”），`None` 表示使用文件名标题。
    #[serde(default)]
    pub title_prefix: Option<String>,
}

/// 导入报告。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ImportReport {
    pub imported: usize,
    pub skipped_non_txt: usize,
    pub skipped_failed: usize,
    /// 新建作品时的书籍 ID（章节导入为 `None`）。
    pub book_id: Option<String>,
    /// 新建的作品标题。
    pub book_title: Option<String>,
    /// 导入后的作品目录树（章节导入时用于刷新工作台）。
    pub tree: Option<BookTree>,
    pub read_only_notice: String,
}

/// 字数口径（后端权威）：中文等 CJK 字符逐字计数，英文按单词计数，数字按连续串计数，
/// 空白与标点不计入。与前端 `countWords` 保持同一口径。
pub fn count_words(text: &str) -> u64 {
    let mut words: u64 = 0;
    let mut in_ascii_word = false;
    for ch in text.chars() {
        if is_cjk(ch) {
            words += 1;
            in_ascii_word = false;
        } else if ch.is_ascii_alphanumeric() {
            // 连续字母数字视为一个单词（`Chapter17` 计 1）。
            if !in_ascii_word {
                words += 1;
                in_ascii_word = true;
            }
        } else if ch.is_ascii_digit() {
            if !in_ascii_word {
                words += 1;
                in_ascii_word = true;
            }
        } else {
            in_ascii_word = false;
        }
    }
    words
}

fn is_cjk(ch: char) -> bool {
    matches!(ch as u32,
        0x3400..=0x4DBF
        | 0x4E00..=0x9FFF
        | 0xF900..=0xFAFF
        | 0x3040..=0x30FF
        | 0xAC00..=0xD7AF
        | 0x20000..=0x2FA1F)
}

/// 从文件名提取展示标题：去扩展名、去序号前缀、去扩展名前缀。
fn title_from_file_name(file_name: &str) -> String {
    let stem = file_name
        .strip_suffix(".txt")
        .or_else(|| file_name.strip_suffix(".TXT"))
        .unwrap_or(file_name);
    // 去掉 `001_` / `第17章-` 这类纯序号前缀，保留可读标题。
    let mut rest = stem;
    let chars: Vec<(usize, char)> = rest.char_indices().collect();
    let mut digit_end = 0usize;
    for (index, ch) in &chars {
        if ch.is_ascii_digit() {
            digit_end = index + ch.len_utf8();
        } else {
            break;
        }
    }
    if digit_end > 0 {
        rest = &rest[digit_end..];
        rest = rest
            .strip_prefix('_')
            .or_else(|| rest.strip_prefix('-'))
            .unwrap_or(rest);
    }
    let trimmed = rest.trim();
    if trimmed.is_empty() {
        stem.to_string()
    } else {
        trimmed.to_string()
    }
}

/// 采集待导入的 `.txt` 候选：目录递归一层（子目录映射为卷）或多选文件。
fn collect_sources(
    mode: ImportMode,
    source_path: &Path,
    file_paths: &[String],
) -> (Vec<(PathBuf, Option<String>)>, usize) {
    let mut candidates: Vec<(PathBuf, Option<String>)> = Vec::new();
    let mut skipped = 0usize;
    match mode {
        ImportMode::FolderAsBook => {
            let Ok(entries) = fs::read_dir(source_path) else {
                return (candidates, skipped);
            };
            let mut dirs: Vec<PathBuf> = Vec::new();
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    dirs.push(path);
                    continue;
                }
                if is_txt(&path) {
                    candidates.push((path, None));
                } else {
                    skipped += 1;
                }
            }
            dirs.sort();
            for dir in dirs {
                let Some(folder_name) = dir.file_name().map(|n| n.to_string_lossy().to_string())
                else {
                    continue;
                };
                let Ok(entries) = fs::read_dir(&dir) else {
                    continue;
                };
                for entry in entries.flatten() {
                    let path = entry.path();
                    if path.is_file() && is_txt(&path) {
                        candidates.push((path, Some(folder_name.clone())));
                    } else if path.is_file() {
                        skipped += 1;
                    }
                }
            }
        }
        ImportMode::Chapters => {
            for raw in file_paths {
                let path = PathBuf::from(raw);
                if path.is_file() && is_txt(&path) {
                    candidates.push((path, None));
                } else {
                    skipped += 1;
                }
            }
        }
    }
    (candidates, skipped)
}

fn is_txt(path: &Path) -> bool {
    path.extension()
        .and_then(|ext| ext.to_str())
        .map(|ext| ext.eq_ignore_ascii_case("txt"))
        .unwrap_or(false)
}

/// 读取并净化单个源文件；返回标题、编码、净化后的段落与字数。
fn inspect_source(path: &Path) -> Result<(String, String, Vec<String>, u64)> {
    let bytes = fs::read(path).map_err(|e| io_err("读取导入源文件失败", &e))?;
    let (text, encoding) = decode_bytes(&bytes);
    let paragraphs = purify_paragraphs(&text);
    let joined = paragraphs.join("\n");
    let word_count = count_words(&joined);
    Ok((
        title_from_file_name(&path.to_string_lossy()),
        encoding.to_string(),
        paragraphs,
        word_count,
    ))
}

/// 预览导入：只读嗅探编码、提取首数字排序、统计跳过的非 `.txt` 文件。
pub fn preview_import(input: &ImportPreviewInput) -> Result<ImportPreview> {
    let mode = ImportMode::parse_lossy(&input.mode)?;
    let source = PathBuf::from(&input.source_path);
    if mode == ImportMode::FolderAsBook && !source.is_dir() {
        return Err(MewseError::workspace_not_found(source));
    }
    let (candidates, skipped_non_txt) = collect_sources(mode, &source, &input.file_paths);

    let mut items: Vec<ImportPreviewItem> = Vec::new();
    let mut skipped_failed = 0usize;
    for (path, folder) in candidates {
        let Ok((_fallback_title, encoding, paragraphs, word_count)) = inspect_source(&path) else {
            skipped_failed += 1;
            continue;
        };
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let leading = leading_number(&file_name);
        let title = title_from_file_name(&file_name);
        items.push(ImportPreviewItem {
            source_path: path.display().to_string(),
            file_name,
            title,
            leading_number: leading,
            encoding,
            word_count,
            paragraph_count: paragraphs.len(),
            folder,
        });
    }

    sort_items(&mut items, input.auto_sort);
    let mut folders: Vec<String> = items
        .iter()
        .filter_map(|item| item.folder.clone())
        .collect();
    folders.sort();
    folders.dedup();

    let suggested_book_title = source
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "导入的作品".to_string());

    Ok(ImportPreview {
        mode,
        items,
        skipped_non_txt,
        skipped_failed,
        folders,
        auto_sort: input.auto_sort,
        suggested_book_title,
        read_only_notice: "原始文件全程只读，内容、编码与修改时间均不会被改动".to_string(),
    })
}

/// 排序：开启首数字排序时按首个阿拉伯数字升序（无数字排末尾，再按文件名），
/// 否则保持源目录/选择顺序。
fn sort_items(items: &mut [ImportPreviewItem], auto_sort: bool) {
    if !auto_sort {
        return;
    }
    items.sort_by(|a, b| match (a.leading_number, b.leading_number) {
        (Some(x), Some(y)) => x.cmp(&y).then_with(|| a.file_name.cmp(&b.file_name)),
        (Some(_), None) => std::cmp::Ordering::Less,
        (None, Some(_)) => std::cmp::Ordering::Greater,
        (None, None) => a.file_name.cmp(&b.file_name),
    });
}

/// 执行导入：章节导入写入既有作品；整书导入创建新作品。
pub fn execute_import(
    workspace_root: &Path,
    input: &ExecuteImportInput,
    now: i64,
) -> Result<ImportReport> {
    let mode = ImportMode::parse_lossy(&input.mode)?;
    match mode {
        ImportMode::FolderAsBook => import_folder_as_book(workspace_root, input, now),
        ImportMode::Chapters => import_chapters(workspace_root, input, now),
    }
}

fn import_chapters(
    workspace_root: &Path,
    input: &ExecuteImportInput,
    now: i64,
) -> Result<ImportReport> {
    let book_id = input
        .book_id
        .as_deref()
        .ok_or_else(|| MewseError::invalid_file_name("章节导入必须指定目标作品"))?;
    let mut store = BookTreeStore::open(workspace_root, book_id)?;
    let mode = ImportMode::Chapters;
    let source = PathBuf::from(&input.source_path);
    let (candidates, skipped_non_txt) = collect_sources(mode, &source, &input.file_paths);

    let parent = if input.target_volume_id.is_some() {
        NodeParent::Volume
    } else {
        NodeParent::Drafts
    };
    if let Some(volume_id) = input.target_volume_id.as_deref() {
        if store.find_volume(volume_id).is_none() {
            return Err(MewseError::workspace_not_found(format!(
                "目标卷 {volume_id} 不存在"
            )));
        }
    }

    let mut prepared: Vec<(String, Vec<String>, u64)> = Vec::new();
    let mut skipped_failed = 0usize;
    for (path, _folder) in &candidates {
        let file_name = path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        let Ok((_t, _encoding, paragraphs, word_count)) = inspect_source(path) else {
            skipped_failed += 1;
            continue;
        };
        prepared.push((title_from_file_name(&file_name), paragraphs, word_count));
    }
    if input.auto_sort {
        // 排序基于采集顺序与文件名首数字；此处按首数字稳定排序。
        prepared.sort_by(|a, b| {
            let x = leading_number(&format!("{}.txt", a.0));
            let y = leading_number(&format!("{}.txt", b.0));
            x.cmp(&y)
        });
    }

    let mut imported = 0usize;
    for (title, paragraphs, word_count) in prepared {
        let title = input
            .title_prefix
            .as_deref()
            .map(|prefix| format!("{prefix}{title}"))
            .unwrap_or(title);
        import_one_doc(
            &mut store,
            parent,
            input.target_volume_id.as_deref(),
            &title,
            &paragraphs,
            word_count,
            now,
        )?;
        imported += 1;
    }
    let tree = store.load_tree(now, false)?;
    Ok(ImportReport {
        imported,
        skipped_non_txt,
        skipped_failed,
        book_id: Some(book_id.to_string()),
        book_title: Some(tree.title.clone()),
        tree: Some(tree),
        read_only_notice: "原始文件全程只读，内容、编码与修改时间均不会被改动".to_string(),
    })
}

fn import_one_doc(
    store: &mut BookTreeStore,
    parent: NodeParent,
    volume_id: Option<&str>,
    title: &str,
    paragraphs: &[String],
    word_count: u64,
    now: i64,
) -> Result<()> {
    let node = store.create_doc(parent, volume_id, title, now)?;
    let path = store.doc_path(&node, parent, volume_id)?;
    let body = paragraphs.join("\n");
    crate::fs::encoding::write_plain_text(&path, &body)?;
    // 有效字数直接固化进 countedBaseline：不计入当日码字增量。
    if let Some(slot) = find_doc_mut(store, &node.doc_id) {
        slot.word_count = word_count;
        slot.counted_baseline = word_count;
        slot.updated_at = now;
    }
    store.save(now)?;
    Ok(())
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

/// 整书导入：以源目录名作为作品名，子目录映射为卷，根目录 `.txt` 进入第一卷。
fn import_folder_as_book(
    workspace_root: &Path,
    input: &ExecuteImportInput,
    now: i64,
) -> Result<ImportReport> {
    let source = PathBuf::from(&input.source_path);
    if !source.is_dir() {
        return Err(MewseError::workspace_not_found(source));
    }
    let mode = ImportMode::FolderAsBook;
    let (candidates, skipped_non_txt) = collect_sources(mode, &source, &input.file_paths);

    let raw_title = source
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "导入的作品".to_string());
    let title = sanitize_title(&raw_title)?;
    let existing = existing_names(workspace_root);
    if existing
        .iter()
        .any(|name| name.eq_ignore_ascii_case(&title))
    {
        return Err(MewseError::name_conflict(format!(
            "书库中已存在同名作品：{title}"
        )));
    }
    let folder_name = unique_name(&title, None, &existing);
    let book_root = workspace_root.join(&folder_name);
    let layout = BookLayout::new(&book_root);
    layout.initialize(&format!("{}{}", volume_prefix(1), "第一卷"))?;

    let mut meta = BookMeta::new(
        new_id("book"),
        &title,
        "",
        "",
        BookStatus::Serializing,
        Cover::default(),
        now,
    )?;
    meta.schema_version = BOOK_SCHEMA_VERSION;

    // 根目录文件进入第一卷，子目录各自映射为卷。
    let mut groups: Vec<(Option<String>, Vec<PathBuf>)> = Vec::new();
    {
        let mut root_files: Vec<PathBuf> = Vec::new();
        let mut folder_files: std::collections::BTreeMap<String, Vec<PathBuf>> =
            std::collections::BTreeMap::new();
        for (path, folder) in &candidates {
            match folder {
                None => root_files.push(path.clone()),
                Some(name) => folder_files
                    .entry(name.clone())
                    .or_default()
                    .push(path.clone()),
            }
        }
        if !root_files.is_empty() {
            groups.push((None, root_files));
        }
        for (name, files) in folder_files {
            groups.push((Some(name), files));
        }
    }

    let mut imported = 0usize;
    let mut skipped_failed = 0usize;
    for (group_index, (folder, files)) in groups.into_iter().enumerate() {
        let volume_title = folder.unwrap_or_else(|| "第一卷".to_string());
        let volume_order = group_index as u32 + 1;
        let folder_dir_name = unique_name(
            &format!("{}{}", volume_prefix(volume_order), volume_title),
            None,
            &existing_names(&book_root),
        );
        let volume_dir = layout.volume_dir(&folder_dir_name);
        fs::create_dir_all(&volume_dir).map_err(|e| io_err("创建导入卷目录失败", &e))?;
        let mut chapters: Vec<DocNode> = Vec::new();

        let mut ordered: Vec<PathBuf> = files;
        if input.auto_sort {
            ordered.sort_by(|a, b| {
                let name_a = a
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default();
                let name_b = b
                    .file_name()
                    .map(|n| n.to_string_lossy().to_string())
                    .unwrap_or_default();
                match (leading_number(&name_a), leading_number(&name_b)) {
                    (Some(x), Some(y)) => x.cmp(&y).then_with(|| name_a.cmp(&name_b)),
                    (Some(_), None) => std::cmp::Ordering::Less,
                    (None, Some(_)) => std::cmp::Ordering::Greater,
                    (None, None) => name_a.cmp(&name_b),
                }
            });
        }

        let mut order = 0u32;
        for path in ordered {
            let Ok((_t, _encoding, paragraphs, word_count)) = inspect_source(&path) else {
                skipped_failed += 1;
                continue;
            };
            order += 1;
            let file_name = path
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            let chapter_title = title_from_file_name(&file_name);
            let base = format!("{}{}", chapter_prefix(order), chapter_title);
            let next_name = unique_name(&base, Some("txt"), &existing_names(&volume_dir));
            let body = paragraphs.join("\n");
            crate::fs::encoding::write_plain_text(&volume_dir.join(&next_name), &body)?;
            chapters.push(DocNode {
                doc_id: new_id("doc"),
                title: chapter_title,
                file_name: next_name,
                order,
                word_count,
                counted_baseline: word_count,
                updated_at: now,
            });
            imported += 1;
        }

        // 空卷（仅含非 txt）也保留结构，与源目录保持一致。
        meta.volumes.push(VolumeNode {
            volume_id: new_id("vol"),
            title: volume_title,
            folder_name: folder_dir_name,
            order: volume_order,
            updated_at: now,
            chapters,
        });
    }

    meta.save(&layout.book_file())?;
    // 草稿箱目录名与磁盘保持一致（initialize 已创建）。
    debug_assert!(layout.drafts_dir().is_dir());
    let _ = DRAFTS_DIR_NAME;

    Ok(ImportReport {
        imported,
        skipped_non_txt,
        skipped_failed,
        book_id: Some(meta.book_id.clone()),
        book_title: Some(meta.title.clone()),
        tree: None,
        read_only_notice: "原始文件全程只读，内容、编码与修改时间均不会被改动".to_string(),
    })
}

/// 读取作品全部活动文档的原始字节总量（供导入完成提示展示）。
pub fn count_importable_files(source: &Path) -> usize {
    let Ok(entries) = fs::read_dir(source) else {
        return 0;
    };
    entries
        .flatten()
        .filter(|entry| entry.path().is_file() && is_txt(&entry.path()))
        .count()
}

/// 常量重导出：正文纯文本扩展名。
pub const PLAIN_TEXT_SUFFIX: &str = CHAPTER_SUFFIX;

/// 常量重导出：作品元数据文件名。
pub const META_FILE_NAME: &str = BOOK_FILE_NAME;

/// 供测试使用的原子写入，保证导入写盘与内核协议一致。
pub fn write_import_file(path: &Path, body: &str) -> Result<()> {
    write_body(path, body)
}

fn write_body(path: &Path, body: &str) -> Result<()> {
    let bytes = body.as_bytes();
    atomic_write(path, bytes)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::library::{list_books, mount_workspace};
    use std::time::SystemTime;

    const T0: i64 = 1_795_000_000_000;

    fn workspace() -> tempfile::TempDir {
        let dir = crate::test_support::tempdir();
        mount_workspace(dir.path()).unwrap();
        dir
    }

    /// 造一个外部源目录：混合 UTF-8 BOM / 严格 UTF-8 / GB18030 与一份非 txt。
    fn sample_source() -> tempfile::TempDir {
        let dir = crate::test_support::tempdir();
        std::fs::write(
            dir.path().join("第17章-遇见一只小黑猫.txt"),
            "\u{feff}　　雨停了。\n　　「走吧。」她说。\n".as_bytes(),
        )
        .unwrap();
        let (gb, _, _) = encoding_rs::GB18030.encode("　　旧灯塔在雾里闪了一下。\n");
        std::fs::write(dir.path().join("第2章-旧灯塔.txt"), &gb[..]).unwrap();
        std::fs::write(dir.path().join("序章.txt"), "　　风从港口吹来。\n").unwrap();
        std::fs::write(dir.path().join("封面.png"), b"not a text").unwrap();
        std::fs::create_dir_all(dir.path().join("番外")).unwrap();
        std::fs::write(
            dir.path().join("番外/第3章-灯塔守夜人.txt"),
            "　　他守了二十年。\n",
        )
        .unwrap();
        dir
    }

    fn snapshot_files(dir: &Path) -> Vec<(String, Vec<u8>, Option<SystemTime>)> {
        let mut out = Vec::new();
        let mut stack = vec![dir.to_path_buf()];
        while let Some(current) = stack.pop() {
            let Ok(entries) = std::fs::read_dir(&current) else {
                continue;
            };
            for entry in entries.flatten() {
                let path = entry.path();
                if path.is_dir() {
                    stack.push(path);
                    continue;
                }
                let meta = std::fs::metadata(&path).unwrap();
                out.push((
                    path.file_name().unwrap().to_string_lossy().to_string(),
                    std::fs::read(&path).unwrap(),
                    meta.modified().ok(),
                ));
            }
        }
        out.sort_by(|a, b| a.0.cmp(&b.0));
        out
    }

    #[test]
    fn count_words_matches_cjk_and_latin_rules() {
        assert_eq!(count_words("雨停了。"), 3);
        assert_eq!(count_words("Hello world"), 2);
        assert_eq!(count_words("Chapter17"), 1);
        assert_eq!(count_words("2026 年"), 2);
        assert_eq!(count_words("---"), 0);
        // 标点不计入，只数“走”“吧”两个汉字。
        assert_eq!(count_words("「走吧。」"), 2);
    }

    #[test]
    fn preview_sniffs_encoding_sorts_by_leading_number_and_counts_skips() {
        let src = sample_source();
        let preview = preview_import(&ImportPreviewInput {
            mode: "folder_as_book".to_string(),
            source_path: src.path().display().to_string(),
            file_paths: Vec::new(),
            auto_sort: true,
            target_volume_id: None,
            book_id: None,
        })
        .unwrap();

        assert_eq!(preview.skipped_non_txt, 1, "封面.png 应被跳过");
        assert_eq!(preview.folders, vec!["番外".to_string()]);
        // 根目录三个文件按首数字 2 < 17 排序，无数字的“序章”排末尾。
        let names: Vec<&str> = preview
            .items
            .iter()
            .filter(|item| item.folder.is_none())
            .map(|item| item.file_name.as_str())
            .collect();
        assert_eq!(
            names,
            vec!["第2章-旧灯塔.txt", "第17章-遇见一只小黑猫.txt", "序章.txt"]
        );
        let gb = preview
            .items
            .iter()
            .find(|i| i.file_name == "第2章-旧灯塔.txt")
            .unwrap();
        assert!(
            gb.encoding.starts_with("gb"),
            "GB18030 应被识别，实际：{}",
            gb.encoding
        );
        let bom = preview
            .items
            .iter()
            .find(|i| i.file_name == "第17章-遇见一只小黑猫.txt")
            .unwrap();
        assert_eq!(bom.encoding, "utf-8-bom");
        assert_eq!(bom.leading_number, Some(17));
        // 数字不在文件名开头，属于“第17章”这类可读标题，原样保留。
        assert_eq!(bom.title, "第17章-遇见一只小黑猫");
        assert_eq!(bom.paragraph_count, 2);
    }

    #[test]
    fn preview_keeps_original_order_when_auto_sort_disabled() {
        let src = sample_source();
        let preview = preview_import(&ImportPreviewInput {
            mode: "folder_as_book".to_string(),
            source_path: src.path().display().to_string(),
            file_paths: Vec::new(),
            auto_sort: false,
            target_volume_id: None,
            book_id: None,
        })
        .unwrap();
        assert_eq!(preview.items.len(), 4);
        assert!(!preview.auto_sort);
    }

    /// 验收标准第 3 条：只读导入后源文件内容、编码与修改时间零变动。
    #[test]
    fn folder_import_never_touches_source_files() {
        let ws = workspace();
        let src = sample_source();
        let before = snapshot_files(src.path());

        let report = execute_import(
            ws.path(),
            &ExecuteImportInput {
                mode: "folder_as_book".to_string(),
                source_path: src.path().display().to_string(),
                file_paths: Vec::new(),
                auto_sort: true,
                book_id: None,
                target_volume_id: None,
                title_prefix: None,
            },
            T0,
        )
        .unwrap();

        let after = snapshot_files(src.path());
        assert_eq!(before, after, "导入后源目录必须逐字节、逐时间戳保持一致");
        assert_eq!(report.imported, 4);
        assert_eq!(report.skipped_non_txt, 1);

        // 子目录映射为第二卷，根目录文件进第一卷。
        let book_root = ws.path().join(report.book_title.as_deref().unwrap());
        assert!(book_root.join("_meta/book.json").is_file());
        let meta = BookMeta::load(&book_root.join("_meta/book.json")).unwrap();
        assert_eq!(meta.volumes.len(), 2);
        assert_eq!(meta.volumes[0].chapters.len(), 3);
        assert_eq!(meta.volumes[1].title, "番外");
        assert_eq!(meta.volumes[1].chapters.len(), 1);

        // 净化后的落盘内容：无 BOM、无全角段首空格、UTF-8。
        let chapter = &meta.volumes[0].chapters[0];
        let bytes = std::fs::read(
            book_root
                .join(&meta.volumes[0].folder_name)
                .join(&chapter.file_name),
        )
        .unwrap();
        assert!(!bytes.starts_with(&[0xEF, 0xBB, 0xBF]));
        let text = String::from_utf8(bytes).unwrap();
        assert_eq!(text, "旧灯塔在雾里闪了一下。\n");

        // countedBaseline 已固化，字数计入全书但不产生当日增量。
        assert!(meta.volumes[0]
            .chapters
            .iter()
            .all(|c| c.counted_baseline == c.word_count));
        assert!(meta.total_word_count() > 0);
        let books = list_books(ws.path()).unwrap();
        assert_eq!(books.len(), 1);
    }

    #[test]
    fn folder_import_rejects_duplicate_book_title() {
        let ws = workspace();
        let src = sample_source();
        // 先正常导入一次，再导入同名目录：必须拦截，不能产生第二个同名作品。
        let first = execute_import(
            ws.path(),
            &ExecuteImportInput {
                mode: "folder_as_book".to_string(),
                source_path: src.path().display().to_string(),
                file_paths: Vec::new(),
                auto_sort: true,
                book_id: None,
                target_volume_id: None,
                title_prefix: None,
            },
            T0,
        )
        .unwrap();
        let err = execute_import(
            ws.path(),
            &ExecuteImportInput {
                mode: "folder_as_book".to_string(),
                source_path: src.path().display().to_string(),
                file_paths: Vec::new(),
                auto_sort: true,
                book_id: None,
                target_volume_id: None,
                title_prefix: None,
            },
            T0,
        )
        .unwrap_err();
        assert!(matches!(err, MewseError::NameConflict { .. }));
        assert_eq!(list_books(ws.path()).unwrap().len(), 1);
        assert!(first.book_id.is_some());
    }

    #[test]
    fn chapter_import_into_volume_writes_files_and_baseline() {
        let ws = workspace();
        let book_id = crate::book::library::create_book(
            ws.path(),
            crate::book::library::CreateBookInput {
                title: "雾港来信".to_string(),
                author: String::new(),
                summary: String::new(),
                status: "serializing".to_string(),
                cover_preset: "tide".to_string(),
            },
            T0,
        )
        .unwrap()
        .book_id;
        let volume_id = BookTreeStore::open(ws.path(), &book_id)
            .unwrap()
            .meta
            .volumes[0]
            .volume_id
            .clone();

        let src = sample_source();
        let files: Vec<String> = ["第2章-旧灯塔.txt", "第17章-遇见一只小黑猫.txt"]
            .iter()
            .map(|name| src.path().join(name).display().to_string())
            .collect();
        let report = execute_import(
            ws.path(),
            &ExecuteImportInput {
                mode: "chapters".to_string(),
                source_path: src.path().display().to_string(),
                file_paths: files,
                auto_sort: true,
                book_id: Some(book_id.clone()),
                target_volume_id: Some(volume_id),
                title_prefix: None,
            },
            T0,
        )
        .unwrap();
        assert_eq!(report.imported, 2);
        let tree = report.tree.unwrap();
        assert_eq!(tree.volumes[0].chapters.len(), 3);
        assert!(tree.volumes[0]
            .chapters
            .iter()
            .all(|c| c.counted_baseline == c.word_count));
        // 导入章节追加不覆盖既有首章。
        assert!(tree.volumes[0].chapters.iter().any(|c| c.title == "第一章"));
    }

    #[test]
    fn chapter_import_into_drafts_goes_to_drafts_folder() {
        let ws = workspace();
        let book_id = crate::book::library::create_book(
            ws.path(),
            crate::book::library::CreateBookInput {
                title: "雾港来信".to_string(),
                author: String::new(),
                summary: String::new(),
                status: "serializing".to_string(),
                cover_preset: "tide".to_string(),
            },
            T0,
        )
        .unwrap()
        .book_id;
        let src = sample_source();
        let report = execute_import(
            ws.path(),
            &ExecuteImportInput {
                mode: "chapters".to_string(),
                source_path: src.path().display().to_string(),
                file_paths: vec![src.path().join("序章.txt").display().to_string()],
                auto_sort: true,
                book_id: Some(book_id),
                target_volume_id: None,
                title_prefix: None,
            },
            T0,
        )
        .unwrap();
        let tree = report.tree.unwrap();
        assert_eq!(tree.drafts.len(), 1);
        assert_eq!(tree.drafts[0].title, "序章");
    }

    #[test]
    fn title_from_file_name_strips_ordered_prefix() {
        assert_eq!(
            title_from_file_name("第17章-遇见一只小黑猫.txt"),
            "第17章-遇见一只小黑猫"
        );
        assert_eq!(title_from_file_name("003_旧灯塔.txt"), "旧灯塔");
        assert_eq!(title_from_file_name("序章.txt"), "序章");
    }
}
