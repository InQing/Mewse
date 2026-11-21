//! 编码嗅探与纯净文本读写：统一 `UTF-8`（无 BOM）落盘，兼容读取 `UTF-8 BOM` / `GB18030` / `GBK`。

use std::fs;

use chardetng::EncodingDetector;
use encoding_rs::GB18030;

use crate::error::{io_err, Result};

const UTF8_BOM: [u8; 3] = [0xEF, 0xBB, 0xBF];

/// 识别并解码文本字节流。
///
/// 顺序：UTF-8 BOM 剥离 → 严格 UTF-8 → `GB18030`（向下兼容 GBK/GB2312）→ chardetng 推测 → lossy 兜底。
pub fn decode_bytes(bytes: &[u8]) -> (String, &'static str) {
    if bytes.starts_with(&UTF8_BOM) {
        let body = &bytes[UTF8_BOM.len()..];
        return (String::from_utf8_lossy(body).into_owned(), "utf-8-bom");
    }
    if let Ok(text) = std::str::from_utf8(bytes) {
        return (text.to_string(), "utf-8");
    }
    // chardetng 先推断，若判定为中文家族则用 GB18030 解码（向下兼容 GBK/GB2312）。
    let mut detector = EncodingDetector::new();
    detector.feed(bytes, true);
    let guessed = detector.guess(None, true);
    if guessed == GB18030 || guessed.name().starts_with("GB") {
        let (text, _, _) = GB18030.decode(bytes);
        return (text.into_owned(), "gb18030");
    }
    let (text, _, malformed) = guessed.decode(bytes);
    if !malformed {
        return (text.into_owned(), guessed.name());
    }
    let (fallback, _, _) = GB18030.decode(bytes);
    (fallback.into_owned(), "gb18030-lossy")
}

/// 读取文本文件并嗅探编码；保留原始字节以便调用方计算哈希。
pub fn read_text_with_encoding(path: &std::path::Path) -> Result<(String, &'static str)> {
    let bytes = fs::read(path).map_err(|e| io_err("读取文本文件失败", &e))?;
    Ok(decode_bytes(&bytes))
}

/// 读取纯文本，并归一化换行符（`\r\n` / `\r` → `\n`）。
pub fn read_plain_text(path: &std::path::Path) -> Result<String> {
    let (text, _) = read_text_with_encoding(path)?;
    Ok(normalize_newlines(&text))
}

/// 换行符归一化。
pub fn normalize_newlines(text: &str) -> String {
    if !text.contains('\r') {
        return text.to_string();
    }
    text.replace("\r\n", "\n").replace('\r', "\n")
}

/// 剥离段首连续全角空格与前导半角空白/Tab，并去掉首尾空行，保留段内合法标点与独占行 `---`。
pub fn purify_paragraphs(text: &str) -> Vec<String> {
    let normalized = normalize_newlines(text);
    let mut lines: Vec<String> = normalized
        .split('\n')
        .map(|line| {
            line.trim_start_matches(|c: char| c == '\u{3000}' || c == '\t' || c == ' ')
                .trim_end()
                .to_string()
        })
        .collect();
    while lines.first().is_some_and(|line| line.is_empty()) {
        lines.remove(0);
    }
    while lines.last().is_some_and(|line| line.is_empty()) {
        lines.pop();
    }
    lines
}

/// 按规范写出纯文本：`UTF-8` 无 BOM，`\n` 换行，末尾保证单个换行。
pub fn write_plain_text(path: &std::path::Path, content: &str) -> Result<()> {
    let mut bytes = normalize_newlines(content).into_bytes();
    if !bytes.ends_with(b"\n") && !bytes.is_empty() {
        bytes.push(b'\n');
    }
    super::atomic::atomic_write(path, &bytes)
}

/// 暴露常用编码常量，供测试与其他模块比对。
pub fn is_utf8(encoding: &str) -> bool {
    encoding.starts_with("utf-8")
}


#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn decodes_plain_utf8() {
        let (text, enc) = decode_bytes("一只小黑猫".as_bytes());
        assert_eq!(text, "一只小黑猫");
        assert!(is_utf8(enc));
    }

    #[test]
    fn strips_utf8_bom() {
        let mut bytes = UTF8_BOM.to_vec();
        bytes.extend_from_slice("带 BOM 的稿子".as_bytes());
        let (text, enc) = decode_bytes(&bytes);
        assert_eq!(text, "带 BOM 的稿子");
        assert_eq!(enc, "utf-8-bom");
    }

    #[test]
    fn decodes_gb18030_chinese() {
        let (gb_bytes, _, _) = GB18030.encode("雨夜的灯塔，照亮了归途。");
        let (text, enc) = decode_bytes(&gb_bytes);
        assert_eq!(text, "雨夜的灯塔，照亮了归途。");
        assert!(enc.starts_with("gb"), "实际编码：{enc}");
    }

    #[test]
    fn normalize_crlf_and_cr() {
        assert_eq!(normalize_newlines("a\r\nb\rc"), "a\nb\nc");
    }

    #[test]
    fn purify_strips_full_width_leading_spaces() {
        let raw = "\n\n　　第一段\n\t第二段　\n　---\n\n";
        let lines = purify_paragraphs(raw);
        assert_eq!(lines, vec!["第一段", "第二段", "---"]);
    }

    #[test]
    fn purify_keeps_inner_punctuation() {
        let lines = purify_paragraphs("「他说：走吧。」然后转身。");
        assert_eq!(lines[0], "「他说：走吧。」然后转身。");
    }

    #[test]
    fn write_plain_text_is_utf8_without_bom() {
        let dir = crate::test_support::tempdir();
        let path = dir.path().join("c.txt");
        write_plain_text(&path, "第一段\r\n第二段").unwrap();
        let bytes = fs::read(&path).unwrap();
        assert!(!bytes.starts_with(&UTF8_BOM));
        assert_eq!(String::from_utf8(bytes).unwrap(), "第一段\n第二段\n");
    }
}
