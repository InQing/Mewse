//! 章节历史快照的行级 + 词级差异计算（自实现 LCS，不引入第三方 diff 依赖）。
//!
//! 输出口径供前端左右并排高亮使用：
//! - **行级对齐**：先 [`normalize_newlines`] 再按 `\n` 切行，用最长公共子序列（LCS）对齐，
//!   相邻的「删除 + 新增」合并为一条 `replace` 行做行内词级差异；
//! - **词级切分**：汉字等非 ASCII 字符逐字成词，连续 ASCII 字母/数字合成一个词（英文单词不拆），
//!   空白与标点各自独立成词，保证替换时不会把英文单词切成碎片；
//! - **性能上限**：LCS 矩阵规模受常量约束。超过 `MAX_DIFF_LINES` 行或
//!   `left_lines * right_lines > MAX_LCS_CELLS` 时**不 panic、不爆内存**，退化为
//!   「按行号对齐的整行比较」，差异粒度变粗但结果仍可读；行内词级对比同理受 `MAX_TOKEN_CELLS` 保护。

use serde::Serialize;

use crate::fs::encoding::normalize_newlines;

/// 单侧参与对齐的最大行数。超过即退化为按行号整行比较。
pub const MAX_DIFF_LINES: usize = 8_000;
/// 行级 LCS 矩阵单元格上限（`left_lines * right_lines`），约 16 MB 的 `u32` 表。
pub const MAX_LCS_CELLS: usize = 4_000_000;
/// 行内词级 LCS 矩阵单元格上限，保护超长单行（如整章挤在一行）。
pub const MAX_TOKEN_CELLS: usize = 400_000;

/// 行内差异片段：`changed = true` 表示该段在前端需要高亮。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffSegment {
    pub text: String,
    pub changed: bool,
}

impl DiffSegment {
    fn new(text: impl Into<String>, changed: bool) -> Self {
        Self {
            text: text.into(),
            changed,
        }
    }
}

/// 行级差异类型。序列化为 `equal` / `insert` / `delete` / `replace`。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DiffRowKind {
    Equal,
    Insert,
    Delete,
    Replace,
}

/// 单行差异。`left_line` / `right_line` 为 1 基行号，该侧不存在时为 `0`。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffRow {
    pub kind: DiffRowKind,
    pub left_line: u32,
    pub right_line: u32,
    pub left: String,
    pub right: String,
    /// 仅在 `replace` / `delete` 行填充，其余为空。
    pub left_segments: Vec<DiffSegment>,
    /// 仅在 `replace` / `insert` 行填充，其余为空。
    pub right_segments: Vec<DiffSegment>,
}

/// 差异汇总：行数口径为「变更行数」，字符口径为行内变更片段的有效字符数（不计空白）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiffSummary {
    pub added_lines: u32,
    pub removed_lines: u32,
    pub added_chars: u32,
    pub removed_chars: u32,
}

/// 一次完整对比结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnapshotDiff {
    pub rows: Vec<DiffRow>,
    pub summary: DiffSummary,
    pub changed: bool,
}

/// 计算左右两段正文的行级 + 词级差异（左侧通常为历史快照，右侧为当前正文）。
pub fn diff_texts(left: &str, right: &str) -> SnapshotDiff {
    let left_lines = split_lines(left);
    let right_lines = split_lines(right);
    let ops = align_lines(&left_lines, &right_lines);

    let mut rows: Vec<DiffRow> = Vec::with_capacity(ops.len());
    let mut summary = DiffSummary::default();
    let mut changed = false;

    let mut index = 0usize;
    while index < ops.len() {
        match ops[index] {
            LineOp::Equal { left, right } => {
                rows.push(DiffRow {
                    kind: DiffRowKind::Equal,
                    left_line: left as u32 + 1,
                    right_line: right as u32 + 1,
                    left: left_lines[left].to_string(),
                    right: right_lines[right].to_string(),
                    left_segments: Vec::new(),
                    right_segments: Vec::new(),
                });
                index += 1;
            }
            LineOp::Delete { left } => {
                // 相邻的删除 + 新增合并为一行替换，做行内词级差异。
                if let Some(LineOp::Insert { right }) = ops.get(index + 1).copied() {
                    let (left_segments, right_segments) =
                        inline_segments(&left_lines[left], &right_lines[right]);
                    summary.added_chars += count_effective(&right_segments);
                    summary.removed_chars += count_effective(&left_segments);
                    summary.added_lines += 1;
                    summary.removed_lines += 1;
                    changed = true;
                    rows.push(DiffRow {
                        kind: DiffRowKind::Replace,
                        left_line: left as u32 + 1,
                        right_line: right as u32 + 1,
                        left: left_lines[left].to_string(),
                        right: right_lines[right].to_string(),
                        left_segments,
                        right_segments,
                    });
                    index += 2;
                } else {
                    let text = left_lines[left].to_string();
                    summary.removed_lines += 1;
                    summary.removed_chars += count_text_effective(&text);
                    changed = true;
                    rows.push(DiffRow {
                        kind: DiffRowKind::Delete,
                        left_line: left as u32 + 1,
                        right_line: 0,
                        left: text.clone(),
                        right: String::new(),
                        left_segments: vec![DiffSegment::new(text, true)],
                        right_segments: Vec::new(),
                    });
                    index += 1;
                }
            }
            LineOp::Insert { right } => {
                let text = right_lines[right].to_string();
                summary.added_lines += 1;
                summary.added_chars += count_text_effective(&text);
                changed = true;
                rows.push(DiffRow {
                    kind: DiffRowKind::Insert,
                    left_line: 0,
                    right_line: right as u32 + 1,
                    left: String::new(),
                    right: text.clone(),
                    left_segments: Vec::new(),
                    right_segments: vec![DiffSegment::new(text, true)],
                });
                index += 1;
            }
        }
    }

    SnapshotDiff {
        rows,
        summary,
        changed,
    }
}

/// 按 `\n` 切行；空文本视为零行（避免把 `""` 当成一个空行而误报插入/删除）。
fn split_lines(text: &str) -> Vec<String> {
    let normalized = normalize_newlines(text);
    if normalized.is_empty() {
        return Vec::new();
    }
    normalized.split('\n').map(str::to_string).collect()
}

/// 行级对齐操作（中间态，最终合并为 [`DiffRow`]）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LineOp {
    Equal { left: usize, right: usize },
    Delete { left: usize },
    Insert { right: usize },
}

/// 行级 LCS 对齐；规模超限时退化为按行号整行比较。
fn align_lines(left: &[String], right: &[String]) -> Vec<LineOp> {
    let too_large = left.len() > MAX_DIFF_LINES
        || right.len() > MAX_DIFF_LINES
        || left.len().saturating_mul(right.len()) > MAX_LCS_CELLS;
    if too_large {
        return align_lines_by_index(left, right);
    }
    lcs_ops(left, right)
}

/// 退化路径：按行号一一比较，多出来的行记为插入或删除。复杂度 `O(n)`，绝不 panic。
fn align_lines_by_index(left: &[String], right: &[String]) -> Vec<LineOp> {
    let shared = left.len().min(right.len());
    let mut ops = Vec::with_capacity(left.len().max(right.len()));
    for index in 0..shared {
        if left[index] == right[index] {
            ops.push(LineOp::Equal {
                left: index,
                right: index,
            });
        } else {
            ops.push(LineOp::Delete { left: index });
            ops.push(LineOp::Insert { right: index });
        }
    }
    for index in shared..left.len() {
        ops.push(LineOp::Delete { left: index });
    }
    for index in shared..right.len() {
        ops.push(LineOp::Insert { right: index });
    }
    ops
}

/// 标准 LCS 动态规划 + 回溯（`u32` 计数表，行数受 [`MAX_LCS_CELLS`] 约束）。
fn lcs_ops(left: &[String], right: &[String]) -> Vec<LineOp> {
    let n = left.len();
    let m = right.len();
    if n == 0 {
        return (0..m).map(|right| LineOp::Insert { right }).collect();
    }
    if m == 0 {
        return (0..n).map(|left| LineOp::Delete { left }).collect();
    }
    let width = m + 1;
    let mut table = vec![0u32; (n + 1) * width];
    for i in (0..n).rev() {
        for j in (0..m).rev() {
            let value = if left[i] == right[j] {
                table[(i + 1) * width + j + 1] + 1
            } else {
                table[(i + 1) * width + j].max(table[i * width + j + 1])
            };
            table[i * width + j] = value;
        }
    }

    let mut ops = Vec::with_capacity(n + m);
    let mut i = 0usize;
    let mut j = 0usize;
    while i < n && j < m {
        if left[i] == right[j] {
            ops.push(LineOp::Equal { left: i, right: j });
            i += 1;
            j += 1;
        } else if table[(i + 1) * width + j] >= table[i * width + j + 1] {
            ops.push(LineOp::Delete { left: i });
            i += 1;
        } else {
            ops.push(LineOp::Insert { right: j });
            j += 1;
        }
    }
    while i < n {
        ops.push(LineOp::Delete { left: i });
        i += 1;
    }
    while j < m {
        ops.push(LineOp::Insert { right: j });
        j += 1;
    }
    ops
}

/// 行内词级差异：返回左右两侧的片段列表（未变更片段 `changed = false`）。
fn inline_segments(left: &str, right: &str) -> (Vec<DiffSegment>, Vec<DiffSegment>) {
    let left_tokens = tokenize(left);
    let right_tokens = tokenize(right);
    let too_large = left_tokens.len().saturating_mul(right_tokens.len()) > MAX_TOKEN_CELLS;
    if too_large {
        // 超长单行：退化为整行替换，保证不爆内存且仍有高亮。
        return (
            vec![DiffSegment::new(left, true)],
            vec![DiffSegment::new(right, true)],
        );
    }
    token_diff(&left_tokens, &right_tokens)
}

/// 词级切分：汉字等非 ASCII 字符逐字成词，连续 ASCII 字母/数字合为一个词，空白与标点各自独立。
fn tokenize(text: &str) -> Vec<String> {
    let mut tokens: Vec<String> = Vec::new();
    let mut word = String::new();
    for ch in text.chars() {
        if ch.is_ascii_alphanumeric() {
            word.push(ch);
            continue;
        }
        if !word.is_empty() {
            tokens.push(std::mem::take(&mut word));
        }
        // 汉字逐字、空白与标点各自独立成词，保持原文可读性。
        tokens.push(ch.to_string());
    }
    if !word.is_empty() {
        tokens.push(word);
    }
    tokens
}

/// 词级 LCS + 相邻同类变更合并为片段。
fn token_diff(left: &[String], right: &[String]) -> (Vec<DiffSegment>, Vec<DiffSegment>) {
    let ops = lcs_ops(left, right);
    let mut left_segments: Vec<DiffSegment> = Vec::new();
    let mut right_segments: Vec<DiffSegment> = Vec::new();
    let mut pending_left = String::new();
    let mut pending_right = String::new();
    // 当前累积片段的性质；从「等值」切换到「变更」或反向时冲刷。
    let mut pending_changed = false;
    let mut has_pending = false;

    let flush = |changed: bool,
                 has_pending: &mut bool,
                 pending_left: &mut String,
                 pending_right: &mut String,
                 left_segments: &mut Vec<DiffSegment>,
                 right_segments: &mut Vec<DiffSegment>| {
        if !*has_pending {
            return;
        }
        if !pending_left.is_empty() {
            push_segment(left_segments, std::mem::take(pending_left), changed);
        }
        if !pending_right.is_empty() {
            push_segment(right_segments, std::mem::take(pending_right), changed);
        }
        *has_pending = false;
    };

    for op in ops {
        let changed = !matches!(op, LineOp::Equal { .. });
        if has_pending && changed != pending_changed {
            flush(
                pending_changed,
                &mut has_pending,
                &mut pending_left,
                &mut pending_right,
                &mut left_segments,
                &mut right_segments,
            );
        }
        if !has_pending {
            has_pending = true;
            pending_changed = changed;
        }
        match op {
            LineOp::Equal { left: i, right: j } => {
                pending_left.push_str(&left[i]);
                pending_right.push_str(&right[j]);
            }
            LineOp::Delete { left: i } => pending_left.push_str(&left[i]),
            LineOp::Insert { right: j } => pending_right.push_str(&right[j]),
        }
    }
    flush(
        pending_changed,
        &mut has_pending,
        &mut pending_left,
        &mut pending_right,
        &mut left_segments,
        &mut right_segments,
    );
    (left_segments, right_segments)
}

/// 追加片段；与上一段 `changed` 相同则直接拼接，避免碎片化。
fn push_segment(segments: &mut Vec<DiffSegment>, text: String, changed: bool) {
    if let Some(last) = segments.last_mut() {
        if last.changed == changed {
            last.text.push_str(&text);
            return;
        }
    }
    segments.push(DiffSegment::new(text, changed));
}

/// 统计片段中 `changed = true` 的有效字符数（剔除空白）。
fn count_effective(segments: &[DiffSegment]) -> u32 {
    segments
        .iter()
        .filter(|segment| segment.changed)
        .map(|segment| count_text_effective(&segment.text))
        .sum()
}

/// 统计文本的有效字符数（剔除空白，与字数口径一致的方向）。
fn count_text_effective(text: &str) -> u32 {
    text.chars().filter(|ch| !ch.is_whitespace()).count() as u32
}

#[cfg(test)]
mod tests {
    use super::*;

    fn kinds(diff: &SnapshotDiff) -> Vec<DiffRowKind> {
        diff.rows.iter().map(|row| row.kind).collect()
    }

    #[test]
    fn identical_texts_produce_no_change() {
        let diff = diff_texts("雨还没停。\n灯塔熄灭了。", "雨还没停。\n灯塔熄灭了。");
        assert!(!diff.changed);
        assert_eq!(diff.summary, DiffSummary::default());
        assert!(diff.rows.iter().all(|row| row.kind == DiffRowKind::Equal));
        assert!(!kinds(&diff).contains(&DiffRowKind::Replace));
        assert_eq!(diff.rows[0].left_line, 1);
        assert_eq!(diff.rows[1].right_line, 2);
        assert!(diff.rows.iter().all(|row| row.left_segments.is_empty()));
    }

    #[test]
    fn pure_insertion_marks_only_new_lines() {
        let diff = diff_texts("第一段", "第一段\n第二段\n第三段");
        assert!(diff.changed);
        assert_eq!(diff.summary.added_lines, 2);
        assert_eq!(diff.summary.removed_lines, 0);
        assert_eq!(
            kinds(&diff),
            vec![DiffRowKind::Equal, DiffRowKind::Insert, DiffRowKind::Insert]
        );
        let inserted = &diff.rows[1];
        assert_eq!(inserted.right_line, 2);
        assert_eq!(inserted.left_line, 0);
        assert!(inserted.left.is_empty());
        assert_eq!(
            inserted.right_segments,
            vec![DiffSegment::new("第二段", true)]
        );
        assert!(inserted.left_segments.is_empty());
        assert_eq!(diff.summary.added_chars, 6);
    }

    #[test]
    fn pure_deletion_marks_only_removed_lines() {
        let diff = diff_texts("第一段\n第二段\n第三段", "第一段");
        assert!(diff.changed);
        assert_eq!(diff.summary.added_lines, 0);
        assert_eq!(diff.summary.removed_lines, 2);
        assert_eq!(
            kinds(&diff),
            vec![DiffRowKind::Equal, DiffRowKind::Delete, DiffRowKind::Delete]
        );
        let deleted = &diff.rows[1];
        assert_eq!(deleted.left_line, 2);
        assert_eq!(deleted.right_line, 0);
        assert!(deleted.right.is_empty());
        assert_eq!(
            deleted.left_segments,
            vec![DiffSegment::new("第二段", true)]
        );
        assert!(deleted.right_segments.is_empty());
        assert_eq!(diff.summary.removed_chars, 6);
    }

    #[test]
    fn adjacent_delete_and_insert_merge_into_word_level_replace() {
        let diff = diff_texts("他走进了雾里。", "她走进了雨里。");
        assert!(diff.changed);
        assert_eq!(kinds(&diff), vec![DiffRowKind::Replace]);
        assert_eq!(diff.summary.added_lines, 1);
        assert_eq!(diff.summary.removed_lines, 1);

        let row = &diff.rows[0];
        assert_eq!(row.left_line, 1);
        assert_eq!(row.right_line, 1);
        // 中文逐字：只有「他/她」与「雾/雨」被标为变更，其余保持未变更。
        assert_eq!(
            row.left_segments,
            vec![
                DiffSegment::new("他", true),
                DiffSegment::new("走进了", false),
                DiffSegment::new("雾", true),
                DiffSegment::new("里。", false),
            ]
        );
        assert_eq!(
            row.right_segments,
            vec![
                DiffSegment::new("她", true),
                DiffSegment::new("走进了", false),
                DiffSegment::new("雨", true),
                DiffSegment::new("里。", false),
            ]
        );
        // 变更字符数只算高亮部分：「他」「雾」各 1 字。
        assert_eq!(diff.summary.removed_chars, 2);
        assert_eq!(diff.summary.added_chars, 2);
    }

    #[test]
    fn english_words_are_not_split_into_letters() {
        let diff = diff_texts("The quick brown fox jumps", "The quick red fox jumps");
        let row = &diff.rows[0];
        assert_eq!(row.kind, DiffRowKind::Replace);
        let changed_left: Vec<&str> = row
            .left_segments
            .iter()
            .filter(|segment| segment.changed)
            .map(|segment| segment.text.as_str())
            .collect();
        let changed_right: Vec<&str> = row
            .right_segments
            .iter()
            .filter(|segment| segment.changed)
            .map(|segment| segment.text.as_str())
            .collect();
        assert_eq!(changed_left, vec!["brown"]);
        assert_eq!(changed_right, vec!["red"]);
        // 未变更的英文单词必须整词保留（未被逐字母拆开）。
        let unchanged_left: String = row
            .left_segments
            .iter()
            .filter(|segment| !segment.changed)
            .map(|segment| segment.text.clone())
            .collect();
        assert!(unchanged_left.contains("The quick "));
        assert!(unchanged_left.contains(" fox jumps"));
        assert_eq!(diff.summary.removed_chars, 5);
        assert_eq!(diff.summary.added_chars, 3);
    }

    #[test]
    fn empty_left_against_non_empty_right_is_all_insert() {
        let diff = diff_texts("", "第一段\n第二段");
        assert!(diff.changed);
        assert_eq!(kinds(&diff), vec![DiffRowKind::Insert, DiffRowKind::Insert]);
        assert_eq!(diff.summary.added_lines, 2);
        assert_eq!(diff.summary.removed_lines, 0);
        assert_eq!(diff.rows[1].right_line, 2);
    }

    #[test]
    fn both_sides_empty_is_unchanged() {
        let diff = diff_texts("", "");
        assert!(!diff.changed);
        assert!(diff.rows.is_empty());
        assert_eq!(diff.summary, DiffSummary::default());
    }

    #[test]
    fn crlf_is_normalized_before_diff() {
        let diff = diff_texts("第一段\r\n第二段", "第一段\n第二段");
        assert!(!diff.changed);
        assert_eq!(diff.rows.len(), 2);
    }

    #[test]
    fn oversized_input_degrades_without_panic() {
        // 行数超过上限 → 走按行号对齐的退化路径，不 panic、不爆内存。
        let left: String = (0..MAX_DIFF_LINES + 50)
            .map(|i| format!("旧行 {i}"))
            .collect::<Vec<_>>()
            .join("\n");
        let right: String = (0..MAX_DIFF_LINES + 50)
            .map(|i| format!("新行 {i}"))
            .collect::<Vec<_>>()
            .join("\n");
        let diff = diff_texts(&left, &right);
        assert!(diff.changed);
        assert_eq!(diff.summary.added_lines as usize, MAX_DIFF_LINES + 50);
        assert_eq!(diff.summary.removed_lines as usize, MAX_DIFF_LINES + 50);
        assert!(diff.rows.iter().all(|row| row.kind == DiffRowKind::Replace));
    }

    #[test]
    fn oversized_single_line_degrades_to_whole_line_replace() {
        // 单行 token 数超过词级上限 → 退化为整行替换，仍标记为 changed。
        let left: String = "雾".repeat(MAX_TOKEN_CELLS + 10);
        let right: String = "雨".repeat(MAX_TOKEN_CELLS + 10);
        let diff = diff_texts(&left, &right);
        assert!(diff.changed);
        assert_eq!(kinds(&diff), vec![DiffRowKind::Replace]);
        assert_eq!(diff.rows[0].left_segments.len(), 1);
        assert!(diff.rows[0].left_segments[0].changed);
        assert_eq!(diff.rows[0].left_segments[0].text.len(), left.len());
    }

    #[test]
    fn tokenizer_keeps_ascii_runs_and_splits_cjk_per_char() {
        // 连续 ASCII 字母数字整词保留，汉字逐字切开，标点与空白独立成词。
        let tokens = tokenize("雾港2026号，Hello world!");
        assert_eq!(
            tokens,
            vec!["雾", "港", "2026", "号", "，", "Hello", " ", "world", "!",]
        );
        let tokens = tokenize("Hello2026 号");
        assert_eq!(tokens, vec!["Hello2026", " ", "号"]);
        // 多字节字符不能被当成 ASCII 单词碎片。
        let tokens = tokenize("雨夜，灯塔。");
        assert_eq!(tokens, vec!["雨", "夜", "，", "灯", "塔", "。"]);
    }

    #[test]
    fn asymmetric_inline_replace_uses_right_index_without_panic() {
        let diff = diff_texts("本地设备A改写的另一版结局", "云端设备B改写的新结局");
        assert!(diff.changed);
        assert_eq!(kinds(&diff), vec![DiffRowKind::Replace]);
        let right_rebuilt: String = diff.rows[0]
            .right_segments
            .iter()
            .map(|s| s.text.as_str())
            .collect();
        assert_eq!(right_rebuilt, "云端设备B改写的新结局");
    }
}
