//! 平台发布格式转换流水线与单章独立 `.txt` 副本导出。
//!
//! 严格兑现三层分离红线（需求 FR-6.2 / FR-6.3、功能设计 §6.3）：
//! - **平台发布格式**：按全局 `PublishPreset` 在内存中转换，支持一键复制与导出副本；
//! - **纯净原稿格式**：保留原始段落换行与 `---` 分割线，可选首行附带章节标题；
//! - **只读原稿**：导出只向用户选择的外部 `targetPath` 写入独立 `.txt` 副本，绝不修改书库原文件。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::config::app::PublishPreset;
use crate::error::{MewseError, Result};
use crate::fs::atomic::atomic_write;
use crate::fs::encoding::normalize_newlines;
use crate::stats::count_words;

/// 单章导出模式。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ExportMode {
    Pure,
    Publish,
}

impl ExportMode {
    pub fn parse_lossy(raw: &str) -> Result<Self> {
        match raw.trim() {
            "pure" => Ok(Self::Pure),
            "publish" => Ok(Self::Publish),
            other => Err(MewseError::invalid_file_name(format!(
                "未知的导出模式：{other}"
            ))),
        }
    }
}

/// 导出单章入参。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportChapterInput {
    pub title: String,
    pub content: String,
    pub mode: String,
    pub preset: PublishPreset,
    #[serde(default = "default_true")]
    pub include_title_in_pure: bool,
    pub target_path: String,
    #[serde(default)]
    pub author_note: Option<String>,
    #[serde(default)]
    pub include_author_note: bool,
}

fn default_true() -> bool {
    true
}

/// 导出回执。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportChapterResult {
    pub target_path: String,
    pub mode: ExportMode,
    pub word_count: u64,
    pub notice: String,
}

enum FormattedBlock {
    Text(String),
    BlankDivider,
    EmptyLine,
}

/// 按全局发布预设把纯净原稿转换为平台发布纯文本。
///
/// 规则对齐《功能设计 §6.3》及前端 `formatForPublish`：
/// 1. 普通段落剥离首尾空白；开启 `indentFullWidth` 时段首补两个全角空格 `　　`；
/// 2. 独占行 `---` 按 `dividerStyle`（`———` / `***` / `空行`）转换；
/// 3. 开启 `blankLineBetweenParagraphs` 时段间使用 `\n\n` 连接，否则 `\n`；
///    `空行` 分割线样式下智能输出过渡空行，避免产生多余连续空行；
/// 4. 开启 `prependTitle` 且标题非空时将标题置于首行并用相同连接符拼接。
pub fn format_for_publish(title: &str, content: &str, preset: &PublishPreset) -> String {
    let normalized_preset = preset.clone().normalized();
    let normalized_content = normalize_newlines(content);
    let separator = if normalized_preset.blank_line_between_paragraphs {
        "\n\n"
    } else {
        "\n"
    };

    let mut blocks: Vec<FormattedBlock> = Vec::new();
    for raw_line in normalized_content.split('\n') {
        if raw_line == "---" {
            match normalized_preset.divider_style.as_str() {
                "空行" => blocks.push(FormattedBlock::BlankDivider),
                symbol => blocks.push(FormattedBlock::Text(symbol.to_string())),
            }
            continue;
        }
        let cleaned = raw_line.trim_matches(|ch: char| ch.is_whitespace());
        if cleaned.is_empty() {
            blocks.push(FormattedBlock::EmptyLine);
        } else if normalized_preset.indent_full_width {
            blocks.push(FormattedBlock::Text(format!("　　{cleaned}")));
        } else {
            blocks.push(FormattedBlock::Text(cleaned.to_string()));
        }
    }

    // 去除首尾空白块与分割空行，防止文档开头/结尾留出空行。
    while matches!(
        blocks.first(),
        Some(FormattedBlock::EmptyLine | FormattedBlock::BlankDivider)
    ) {
        blocks.remove(0);
    }
    while matches!(
        blocks.last(),
        Some(FormattedBlock::EmptyLine | FormattedBlock::BlankDivider)
    ) {
        blocks.pop();
    }

    let mut out = String::new();
    let mut prev_was_gap = false;
    let mut has_emitted = false;

    let clean_title = title.trim();
    if normalized_preset.prepend_title && !clean_title.is_empty() {
        out.push_str(clean_title);
        has_emitted = true;
    }

    for block in blocks {
        match block {
            FormattedBlock::Text(text) => {
                if has_emitted {
                    if prev_was_gap {
                        out.push_str(if normalized_preset.blank_line_between_paragraphs {
                            "\n\n\n"
                        } else {
                            "\n\n"
                        });
                    } else {
                        out.push_str(separator);
                    }
                }
                out.push_str(&text);
                prev_was_gap = false;
                has_emitted = true;
            }
            FormattedBlock::BlankDivider | FormattedBlock::EmptyLine => {
                if has_emitted {
                    prev_was_gap = true;
                }
            }
        }
    }

    out
}

/// 纯净原稿导出格式化：保留原始段落换行与 `---` 分割线，可选是否首行附带标题。
pub fn format_for_pure(title: &str, content: &str, include_title: bool) -> String {
    let normalized = normalize_newlines(content);
    let clean_title = title.trim();
    if !include_title || clean_title.is_empty() {
        return normalized;
    }
    if normalized.is_empty() {
        return clean_title.to_string();
    }
    format!("{clean_title}\n\n{normalized}")
}

/// 在导出文本末尾附加「作者的话」（仅用于用户主动勾选的独立导出副本，绝不污染原稿与正文字数）。
pub fn append_author_note(body: &str, author_note: &str) -> String {
    let note = normalize_newlines(author_note).trim().to_string();
    if note.is_empty() {
        return body.to_string();
    }
    if body.is_empty() {
        return format!("作者的话：\n{note}");
    }
    format!("{body}\n\n---\n作者的话：\n{note}")
}

/// 导出单章为外部独立 `.txt` 文件（使用原子写入，绝不修改书库原稿）。
pub fn export_chapter_to_file(input: &ExportChapterInput) -> Result<ExportChapterResult> {
    let raw_target = input.target_path.trim();
    if raw_target.is_empty() {
        return Err(MewseError::invalid_file_name("请先选择导出保存路径"));
    }
    let mode = ExportMode::parse_lossy(&input.mode)?;
    let target = ensure_txt_extension(Path::new(raw_target));
    let body_formatted = match mode {
        ExportMode::Pure => {
            format_for_pure(&input.title, &input.content, input.include_title_in_pure)
        }
        ExportMode::Publish => format_for_publish(&input.title, &input.content, &input.preset),
    };
    let word_count = count_words(&body_formatted);
    let final_output = if input.include_author_note {
        match input.author_note.as_deref() {
            Some(note) => append_author_note(&body_formatted, note),
            None => body_formatted,
        }
    } else {
        body_formatted
    };
    atomic_write(&target, final_output.as_bytes())?;
    let notice = match mode {
        ExportMode::Pure => "已导出纯净原稿，书库中的原始文件未改动".to_string(),
        ExportMode::Publish => "已按发布格式导出 .txt，书库中的原始文件未改动".to_string(),
    };
    Ok(ExportChapterResult {
        target_path: target.display().to_string(),
        mode,
        word_count,
        notice,
    })
}

fn ensure_txt_extension(path: &Path) -> PathBuf {
    let is_txt = path
        .extension()
        .and_then(|ext| ext.to_str())
        .is_some_and(|ext| ext.eq_ignore_ascii_case("txt"));
    if is_txt {
        path.to_path_buf()
    } else {
        let mut owned = path.as_os_str().to_os_string();
        owned.push(".txt");
        PathBuf::from(owned)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn publish_format_applies_all_four_preset_rules() {
        let content = "　　第一段。\n---\n第二段。";
        let preset = PublishPreset {
            indent_full_width: true,
            blank_line_between_paragraphs: true,
            prepend_title: true,
            divider_style: "***".to_string(),
        };
        assert_eq!(
            format_for_publish("雨夜来客", content, &preset),
            "雨夜来客\n\n　　第一段。\n\n***\n\n　　第二段。"
        );

        let blank_divider = PublishPreset {
            indent_full_width: false,
            blank_line_between_paragraphs: false,
            prepend_title: false,
            divider_style: "空行".to_string(),
        };
        assert_eq!(
            format_for_publish("雨夜来客", content, &blank_divider),
            "第一段。\n\n第二段。"
        );
    }

    #[test]
    fn pure_format_preserves_original_lines_and_optional_title() {
        let content = "第一段\n---\n第二段";
        assert_eq!(
            format_for_pure("第一章", content, true),
            "第一章\n\n第一段\n---\n第二段"
        );
        assert_eq!(format_for_pure("第一章", content, false), content);
    }

    #[test]
    fn export_writes_standalone_utf8_without_bom() {
        let dir = crate::test_support::tempdir();
        let target = dir.path().join("导出测试");
        let res = export_chapter_to_file(&ExportChapterInput {
            title: "雾中的船鸣".to_string(),
            content: "第一段\n第二段".to_string(),
            mode: "publish".to_string(),
            preset: PublishPreset::default(),
            include_title_in_pure: true,
            target_path: target.display().to_string(),
            author_note: None,
            include_author_note: false,
        })
        .unwrap();
        assert!(res.target_path.ends_with(".txt"));
        let bytes = std::fs::read(&res.target_path).unwrap();
        assert!(!bytes.starts_with(&[0xEF, 0xBB, 0xBF]));
        assert_eq!(String::from_utf8(bytes).unwrap(), "　　第一段\n　　第二段");
    }

    #[test]
    fn export_optional_author_note_keeps_word_count_isolated() {
        let dir = crate::test_support::tempdir();
        let target_without = dir.path().join("无作话.txt");
        let res_without = export_chapter_to_file(&ExportChapterInput {
            title: "第一章".into(),
            content: "正文一二三。".into(),
            mode: "pure".into(),
            preset: PublishPreset::default(),
            include_title_in_pure: false,
            target_path: target_without.display().to_string(),
            author_note: Some("这里是二十字作话测试文本内容。".into()),
            include_author_note: false,
        })
        .unwrap();
        assert_eq!(
            std::fs::read_to_string(&target_without).unwrap(),
            "正文一二三。"
        );

        let target_with = dir.path().join("含作话.txt");
        let res_with = export_chapter_to_file(&ExportChapterInput {
            title: "第一章".into(),
            content: "正文一二三。".into(),
            mode: "pure".into(),
            preset: PublishPreset::default(),
            include_title_in_pure: false,
            target_path: target_with.display().to_string(),
            author_note: Some("这里是二十字作话测试文本内容。".into()),
            include_author_note: true,
        })
        .unwrap();
        assert_eq!(res_with.word_count, res_without.word_count);
        assert_eq!(
            std::fs::read_to_string(&target_with).unwrap(),
            "正文一二三。\n\n---\n作者的话：\n这里是二十字作话测试文本内容。"
        );
    }
}
