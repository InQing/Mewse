//! 物理磁盘命名规范：非法字符净化、序号前缀生成、名称冲突后缀。
//!
//! 约定（架构 §4.1）：卷目录 `01_卷名`（两位及以上序号），章节 `001_章名.txt`（三位序号），
//! `book.json` 中 `title` 保存显示标题，`folderName` / `fileName` 保存净化后的物理名。

use std::path::Path;

use regex::Regex;

use crate::error::{MewseError, Result};

/// 文件系统非法字符（Windows 最严格集合）：`\ / : * ? " < > |`。
const ILLEGAL_CHARS: [char; 9] = ['\\', '/', ':', '*', '?', '"', '<', '>', '|'];

/// Windows 保留设备名（不区分大小写）。
const RESERVED_NAMES: [&str; 22] = [
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

const MAX_NAME_BYTES: usize = 120;

/// 消毒用户输入的显示标题：去除非法字符与首尾空白，压缩连续空白，控制长度；空结果视为非法。
pub fn sanitize_title(raw: &str) -> Result<String> {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if ILLEGAL_CHARS.contains(&c) || c.is_control() {
                ' '
            } else {
                c
            }
        })
        .collect();
    let collapsed = collapse_whitespace(&cleaned);
    let trimmed = collapsed.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        return Err(MewseError::invalid_file_name(
            "名称不能为空或全部为非法字符",
        ));
    }
    let mut result = trimmed.to_string();
    while result.len() > MAX_NAME_BYTES {
        result.pop();
    }
    let upper = result.to_ascii_uppercase();
    if RESERVED_NAMES.contains(&upper.as_str()) {
        result.push('_');
    }
    Ok(result)
}

fn collapse_whitespace(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    let mut last_space = false;
    for ch in input.chars() {
        let is_space = ch.is_whitespace();
        if is_space {
            if !last_space {
                out.push(' ');
            }
        } else {
            out.push(ch);
        }
        last_space = is_space;
    }
    out
}

/// 卷序号前缀：两位起，超过 99 自动扩位。
pub fn volume_prefix(order: u32) -> String {
    format!("{:02}_", order.max(1))
}

/// 章节/草稿序号前缀：三位起，超过 999 自动扩位。
pub fn chapter_prefix(order: u32) -> String {
    format!("{:03}_", order.max(1))
}

/// 分配不与 `existing` 冲突的物理名：`base`、`base (2)`、`base (3)`…
///
/// `existing` 为同目录已有名称（不含扩展名的比较由调用方保证：统一传递完整文件名）。
pub fn unique_name(base: &str, extension: Option<&str>, existing: &[String]) -> String {
    let with_ext = |stem: &str| match extension {
        Some(ext) if !ext.is_empty() => format!("{stem}.{ext}"),
        _ => stem.to_string(),
    };
    let first = with_ext(base);
    if !existing.iter().any(|e| e.eq_ignore_ascii_case(&first)) {
        return first;
    }
    let mut n = 2;
    loop {
        let candidate = with_ext(&format!("{base} ({n})"));
        if !existing.iter().any(|e| e.eq_ignore_ascii_case(&candidate)) {
            return candidate;
        }
        n += 1;
    }
}

fn leading_number_re() -> &'static Regex {
    use std::sync::OnceLock;
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| Regex::new(r"^[^\d]*(\d+)").expect("首数字提取正则合法"))
}

/// 从文件名提取**首个连续 ASCII 阿拉伯数字**（架构 §4.3）：`第17章-遇见一只小黑猫.txt` → `17`。
pub fn leading_number(file_name: &str) -> Option<u64> {
    let stem = file_name
        .strip_suffix(".txt")
        .or_else(|| file_name.strip_suffix(".TXT"))
        .unwrap_or(file_name);
    leading_number_re()
        .captures(stem)
        .and_then(|caps| caps.get(1))
        .and_then(|m| m.as_str().parse::<u64>().ok())
}

/// 读取目录下已有的条目名（失败时返回空集，让调用方走普通创建路径）。
pub fn existing_names(dir: &Path) -> Vec<String> {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return Vec::new();
    };
    entries
        .flatten()
        .filter_map(|e| e.file_name().to_str().map(|s| s.to_string()))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitizes_illegal_characters() {
        let title = sanitize_title("雾港来信：第一卷/归港").unwrap();
        // 全角冒号 `：` 在 Windows 下合法，应保留；半角 `/` 被替换为空格。
        assert_eq!(title, "雾港来信：第一卷 归港");
    }

    #[test]
    fn replaces_half_width_windows_illegal_chars() {
        let title = sanitize_title("a\\b:c*d?e\"f<g>h|i").unwrap();
        assert_eq!(title, "a b c d e f g h i");
    }

    #[test]
    fn rejects_blank_titles() {
        assert!(sanitize_title("   ").is_err());
        assert!(sanitize_title("///").is_err());
    }

    #[test]
    fn collapses_whitespace_and_trims_dots() {
        let title = sanitize_title("  旧   灯塔..  ").unwrap();
        assert_eq!(title, "旧 灯塔");
    }

    #[test]
    fn appends_underscore_for_reserved_names() {
        let title = sanitize_title("con").unwrap();
        assert_eq!(title, "con_");
    }

    #[test]
    fn numbering_prefixes_grow_beyond_width() {
        assert_eq!(volume_prefix(1), "01_");
        assert_eq!(volume_prefix(12), "12_");
        assert_eq!(volume_prefix(123), "123_");
        assert_eq!(chapter_prefix(1), "001_");
        assert_eq!(chapter_prefix(1000), "1000_");
    }

    #[test]
    fn unique_name_adds_suffix() {
        let existing = vec!["001_雨夜来客.txt".to_string()];
        let name = unique_name("001_雨夜来客", Some("txt"), &existing);
        assert_eq!(name, "001_雨夜来客 (2).txt");
    }

    #[test]
    fn unique_name_keeps_first_free() {
        let existing = vec![
            "001_雨夜来客.txt".to_string(),
            "001_雨夜来客 (2).txt".to_string(),
        ];
        let name = unique_name("001_雨夜来客", Some("txt"), &existing);
        assert_eq!(name, "001_雨夜来客 (3).txt");
    }

    #[test]
    fn extracts_first_number_from_file_name() {
        assert_eq!(leading_number("第17章-遇见一只小黑猫.txt"), Some(17));
        assert_eq!(leading_number("003_旧灯塔.txt"), Some(3));
        assert_eq!(leading_number("序章.txt"), None);
        assert_eq!(leading_number("第 12 话.txt"), Some(12));
    }
}
