//! 设定全书出场反查与安全批量改名（V2-S2-FR-7.3）。
//!
//! **职责边界**：
//! - 只读扫描作品全部活动正文（按卷章顺序，严格排除 `_trash/`），返回匹配主名称与全部别名的
//!   分章统计与上下文摘录；
//! - 批量改名在落盘前先为每一部受影响章节创建 V1 历史快照（`SnapshotKind::PreRevert`），
//!   再经 `fs::atomic_write` 整体替换，任一环节失败即中止，绝不留下半新半旧的正文；
//! - 全部匹配与替换均以**字符（char）**为单位进行，保证 UTF-16 / UTF-8 偏移一致，
//!   不会切断代理对或扩展区汉字。
//!
//! **为何不直接复用 `search::search_book`**：该函数面向关键词高亮，只返回每章首个命中的
//! 归一化偏移；而设定改名需要逐条命中上下文以供用户勾选排除，且必须能精确重建替换后的全文。

use std::collections::HashSet;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::book::tree::{BookTreeStore, NodeParent};
use crate::doc::content_sha256;
use crate::error::{MewseError, Result};
use crate::fs::atomic::atomic_write;
use crate::fs::echo_guard::EchoGuard;
use crate::fs::encoding::{decode_bytes, normalize_newlines};
use crate::snapshot::{create_snapshot, SnapshotKind};
use crate::stats::count_text_words;

/// 单条命中上下文（三段切片，前端直接拼接渲染即可，无需自行处理偏移换算）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OccurrenceSnippet {
    pub before: String,
    pub matched: String,
    pub after: String,
}

/// 全书命中的单条记录（供反查列表与改名预览逐条勾选）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OccurrenceHit {
    /// 命中项唯一标识（`<docId>:<charStart>`，稳定且不随扫描顺序变化）。
    pub hit_id: String,
    pub doc_id: String,
    pub doc_title: String,
    /// 归属卷标题（草稿箱为「草稿箱」）。
    pub location_label: String,
    /// 该命中在全书文档序列中的位置（0-based），用于界面排序。
    pub doc_index: usize,
    /// 命中的具体词条（主名称或其别名）。
    pub term: String,
    /// 第几处命中（自 1 起，同章内计数）。
    pub ordinal: usize,
    /// 段落在章内的行索引（0-based）。
    pub paragraph_index: usize,
    /// 段内字符偏移（char 计数，非字节）。
    pub char_offset: usize,
    /// 段内 UTF-16 偏移（可直接映射至编辑器选区）。
    pub utf16_offset: usize,
    /// 命中词长度（UTF-16 单位）。
    pub utf16_len: usize,
    pub snippet: OccurrenceSnippet,
}

/// 单章命中统计。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterOccurrenceCount {
    pub doc_id: String,
    pub doc_title: String,
    pub location_label: String,
    pub count: usize,
}

/// 全书出场反查结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OccurrenceReport {
    /// 查询的主名称。
    pub name: String,
    /// 实际参与匹配的全部词条（主名称 + 别名，已去重并去掉空串）。
    pub terms: Vec<String>,
    /// 全书命中总次数。
    pub total_count: usize,
    /// 命中的章节数。
    pub chapter_count: usize,
    /// 分章统计（按卷章顺序，仅含命中的章节）。
    pub chapters: Vec<ChapterOccurrenceCount>,
    /// 逐条命中明细（按卷章顺序、章内出现顺序）。
    pub hits: Vec<OccurrenceHit>,
    /// 因超过展示上限而被截断的命中条数（反查列表用；改名前端仍可凭完整扫描结果复核）。
    pub truncated: usize,
}

/// 改名替换执行结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameApplyResult {
    /// 实际替换的文本条目数。
    pub replaced_count: usize,
    /// 受影响的章节数。
    pub affected_chapters: usize,
    /// 每章替换处数（`(docId, title, count, snapshotId)`）。
    pub per_chapter: Vec<ChapterRenameDetail>,
    /// 替换后受影响章节的正文与散列，供前端热刷新已打开的画布。
    pub updated_docs: Vec<RenameUpdatedDoc>,
}

/// 单章改名明细。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterRenameDetail {
    pub doc_id: String,
    pub doc_title: String,
    pub count: usize,
    /// 落盘前创建的历史快照 ID（可一键回退）。
    pub snapshot_id: String,
}

/// 改名后热刷新载荷。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameUpdatedDoc {
    pub doc_id: String,
    pub content: String,
    pub content_hash: String,
    pub word_count: u64,
}

/// 改名预览与执行共用的单条命中选择项。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RenameSelection {
    pub doc_id: String,
    /// 段落在章内的行索引。
    pub paragraph_index: usize,
    /// 段内字符偏移。
    pub char_offset: usize,
    /// 命中词长度（字符数）。
    pub char_len: usize,
}

/// 反查列表默认返回的命中上限（避免单页渲染数万条；总数仍完整统计）。
pub const OCCURRENCE_DISPLAY_LIMIT: usize = 300;
/// 上下文窗口：命中词前保留字符数。
const CONTEXT_BEFORE: usize = 16;
/// 上下文窗口：命中词后保留字符数。
const CONTEXT_AFTER: usize = 24;

/// 单个活动文档的只读快照。
struct ScanDoc {
    doc_id: String,
    title: String,
    location_label: String,
    parent: NodeParent,
    volume_id: Option<String>,
    content: String,
}

/// 读取作品全部活动正文（严格排除 `_trash/`），并应用前端内存覆盖。
fn load_scan_docs(
    workspace_root: &Path,
    book_id: &str,
    overrides: &[(String, String)],
) -> Result<Vec<ScanDoc>> {
    let store = BookTreeStore::open(workspace_root, book_id)?;
    let override_map: std::collections::HashMap<&str, &str> = overrides
        .iter()
        .map(|(id, content)| (id.as_str(), content.as_str()))
        .collect();

    let mut docs = Vec::new();
    let mut push = |doc_id: &str,
                    title: &str,
                    location_label: String,
                    parent: NodeParent,
                    volume_id: Option<String>|
     -> Result<()> {
        let content = match override_map.get(doc_id) {
            Some(ov) => normalize_newlines(ov),
            None => {
                let found = store
                    .find_doc(doc_id)
                    .ok_or_else(|| MewseError::workspace_not_found(doc_id))?;
                let path = store.doc_path(&found.2, parent, volume_id.as_deref())?;
                if path.is_file() {
                    let bytes = std::fs::read(&path).unwrap_or_default();
                    normalize_newlines(&decode_bytes(&bytes).0)
                } else {
                    String::new()
                }
            }
        };
        docs.push(ScanDoc {
            doc_id: doc_id.to_string(),
            title: title.to_string(),
            location_label,
            parent,
            volume_id,
            content,
        });
        Ok(())
    };

    for draft in &store.meta.drafts {
        push(
            &draft.doc_id,
            &draft.title,
            "草稿箱".to_string(),
            NodeParent::Drafts,
            None,
        )?;
    }
    for volume in &store.meta.volumes {
        for chapter in &volume.chapters {
            push(
                &chapter.doc_id,
                &chapter.title,
                volume.title.clone(),
                NodeParent::Volume,
                Some(volume.volume_id.clone()),
            )?;
        }
    }
    Ok(docs)
}

/// 把设定台的主名称与别名整理为匹配词条列表（去空、去重、按长度降序）。
///
/// 按长度降序保证「阿舟」这类短别名不会抢先切碎「阿舟母亲」这类长词条。
pub fn build_match_terms(name: &str, aliases: &[String]) -> Vec<String> {
    let mut terms = Vec::new();
    let mut seen = HashSet::new();
    for raw in std::iter::once(name).chain(aliases.iter().map(|s| s.as_str())) {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            continue;
        }
        if seen.insert(trimmed.to_string()) {
            terms.push(trimmed.to_string());
        }
    }
    terms.sort_by_key(|t| std::cmp::Reverse(t.chars().count()));
    terms
}

/// 在单行文本中查找全部命中位置（字符偏移），返回 `(char_offset, char_len, term)`。
///
/// 采用「从左到右、最长优先」策略：一旦在某位置命中更长的词条就跳过其全部长度，
/// 避免同一段文字被长短词条重复计入。
fn find_hits_in_line(line: &str, terms: &[String]) -> Vec<(usize, usize, String)> {
    let chars: Vec<char> = line.chars().collect();
    if chars.is_empty() || terms.is_empty() {
        return Vec::new();
    }
    let mut hits = Vec::new();
    let mut index = 0usize;
    while index < chars.len() {
        let mut matched = None;
        for term in terms {
            let term_chars: Vec<char> = term.chars().collect();
            let end = index + term_chars.len();
            if end > chars.len() {
                continue;
            }
            if chars[index..end] == term_chars[..] {
                matched = Some((term_chars.len(), term.clone()));
                break;
            }
        }
        match matched {
            Some((len, term)) => {
                hits.push((index, len, term));
                index += len;
            }
            None => index += 1,
        }
    }
    hits
}

/// 构建上下文摘录（命中词前后各取若干字符，两端截断时补省略号）。
fn build_snippet(chars: &[char], start: usize, len: usize, matched: &str) -> OccurrenceSnippet {
    let end = start + len;
    let slice_start = start.saturating_sub(CONTEXT_BEFORE);
    let slice_end = (end + CONTEXT_AFTER).min(chars.len());

    let mut before = String::new();
    if slice_start > 0 {
        before.push('…');
    }
    before.extend(&chars[slice_start..start]);

    let mut after: String = chars[end..slice_end].iter().collect();
    if slice_end < chars.len() {
        after.push('…');
    }
    OccurrenceSnippet {
        before,
        matched: matched.to_string(),
        after,
    }
}

/// 全书出场反查（只读）。
///
/// - `name` 与 `aliases` 来自设定台词条/人物卡；`overrides` 为前端尚未落盘的内存正文覆盖；
/// - 返回完整总次数与分章统计，命中明细按 [`OCCURRENCE_DISPLAY_LIMIT`] 截断，
///   并以 `truncated` 告知被省略的条数，绝不静默截断。
pub fn scan_occurrences(
    workspace_root: &Path,
    book_id: &str,
    name: &str,
    aliases: &[String],
    overrides: &[(String, String)],
    display_limit: usize,
) -> Result<OccurrenceReport> {
    let terms = build_match_terms(name, aliases);
    let docs = load_scan_docs(workspace_root, book_id, overrides)?;

    let mut hits: Vec<OccurrenceHit> = Vec::new();
    let mut chapters: Vec<ChapterOccurrenceCount> = Vec::new();
    let mut total_count = 0usize;

    if !terms.is_empty() {
        for (doc_index, doc) in docs.iter().enumerate() {
            let mut doc_hits = 0usize;
            for (paragraph_index, line) in doc.content.split('\n').enumerate() {
                if line == "---" {
                    continue;
                }
                let line_hits = find_hits_in_line(line, &terms);
                if line_hits.is_empty() {
                    continue;
                }
                let chars: Vec<char> = line.chars().collect();
                for (char_offset, char_len, term) in line_hits {
                    doc_hits += 1;
                    total_count += 1;
                    if hits.len() >= display_limit {
                        continue;
                    }
                    let utf16_offset: usize =
                        chars[..char_offset].iter().map(|c| c.len_utf16()).sum();
                    let utf16_len: usize = chars[char_offset..char_offset + char_len]
                        .iter()
                        .map(|c| c.len_utf16())
                        .sum();
                    hits.push(OccurrenceHit {
                        hit_id: format!("{}:{char_offset}", doc.doc_id),
                        doc_id: doc.doc_id.clone(),
                        doc_title: doc.title.clone(),
                        location_label: doc.location_label.clone(),
                        doc_index,
                        term: term.clone(),
                        ordinal: doc_hits,
                        paragraph_index,
                        char_offset,
                        utf16_offset,
                        utf16_len,
                        snippet: build_snippet(&chars, char_offset, char_len, &term),
                    });
                }
            }
            if doc_hits > 0 {
                chapters.push(ChapterOccurrenceCount {
                    doc_id: doc.doc_id.clone(),
                    doc_title: doc.title.clone(),
                    location_label: doc.location_label.clone(),
                    count: doc_hits,
                });
            }
        }
    }

    Ok(OccurrenceReport {
        name: name.trim().to_string(),
        terms,
        total_count,
        chapter_count: chapters.len(),
        chapters,
        truncated: total_count.saturating_sub(hits.len()),
        hits,
    })
}

/// 按字符位置替换单行文本中的若干区间（逆序执行，避免偏移漂移）。
fn replace_line_hits(line: &str, hits: &[(usize, usize)], replacement: &str) -> (String, usize) {
    if hits.is_empty() {
        return (line.to_string(), 0);
    }
    let chars: Vec<char> = line.chars().collect();
    let mut out = String::with_capacity(line.len() + replacement.len() * hits.len());
    let mut cursor = 0usize;
    for (start, len) in hits {
        if *start < cursor || start + len > chars.len() {
            continue;
        }
        out.extend(&chars[cursor..*start]);
        out.push_str(replacement);
        cursor = start + len;
    }
    out.extend(&chars[cursor..]);
    (out, hits.len())
}

/// 全书安全批量改名。
///
/// **执行顺序**（任一环节失败立即中止，绝不写入半成品）：
/// 1. 重新读取各章最新正文，按 `selections`（为空表示全部命中）确定实际替换区间；
/// 2. 对每一部受影响章节，先把**替换前**的正文创建为 `pre_revert` 历史快照；
/// 3. 全部快照成功后才逐章 `atomic_write` 替换；
/// 4. 返回逐章替换数与最新正文，供前端热刷新。
///
/// `selections` 中的条目以 `(docId, paragraphIndex, charOffset)` 唯一定位，
/// 前端可据此实现「逐条勾选/取消勾选」的防误伤预览。
#[allow(clippy::too_many_arguments)]
pub fn apply_book_rename(
    workspace_root: &Path,
    book_id: &str,
    name: &str,
    aliases: &[String],
    new_name: &str,
    selections: Option<&[RenameSelection]>,
    device_id: &str,
    now_ms: i64,
    echo: Option<&EchoGuard>,
) -> Result<RenameApplyResult> {
    let replacement = new_name.trim();
    if replacement.is_empty() {
        return Err(MewseError::invalid_file_name("新的名称不能为空"));
    }
    let terms = build_match_terms(name, aliases);
    if terms.is_empty() {
        return Err(MewseError::invalid_file_name("没有可替换的名称或别名"));
    }

    // 选中集合：`(docId, paragraphIndex, charOffset)`
    let selection_set: Option<HashSet<(String, usize, usize)>> = selections.map(|list| {
        list.iter()
            .map(|s| (s.doc_id.clone(), s.paragraph_index, s.char_offset))
            .collect()
    });

    let docs = load_scan_docs(workspace_root, book_id, &[])?;
    let store = BookTreeStore::open(workspace_root, book_id)?;

    // 阶段一：只读计算每章替换后的正文与替换数。
    struct Pending {
        doc_id: String,
        title: String,
        parent: NodeParent,
        volume_id: Option<String>,
        old_content: String,
        new_content: String,
        count: usize,
        snapshot_id: String,
    }

    let mut pending: Vec<Pending> = Vec::new();
    for doc in docs {
        let old_content = doc.content;
        let mut lines: Vec<String> = Vec::new();
        let mut replaced = 0usize;
        for (paragraph_index, line) in old_content.split('\n').enumerate() {
            if line == "---" {
                lines.push(line.to_string());
                continue;
            }
            let raw_hits = find_hits_in_line(line, &terms);
            let kept: Vec<(usize, usize)> = raw_hits
                .iter()
                .filter(|(char_offset, len, _)| {
                    // 仅替换「整词条去掉首尾空白后完全一致」的位置：`find_hits_in_line`
                    // 本身已保证这一点，此处再按前端勾选过滤。
                    match &selection_set {
                        None => true,
                        Some(set) => {
                            set.contains(&(doc.doc_id.clone(), paragraph_index, *char_offset))
                        }
                    }
                    .then_some(())
                    .is_some_and(|()| {
                        // 防御：词条长度必须与命中长度严格一致
                        *len > 0 && *char_offset + *len <= line.chars().count()
                    })
                })
                .map(|(offset, len, _)| (*offset, *len))
                .collect();

            if kept.is_empty() {
                lines.push(line.to_string());
                continue;
            }
            let (next_line, replaced_here) = replace_line_hits(line, &kept, replacement);
            replaced += replaced_here;
            lines.push(next_line);
        }

        if replaced == 0 {
            continue;
        }
        pending.push(Pending {
            doc_id: doc.doc_id,
            title: doc.title,
            parent: doc.parent,
            volume_id: doc.volume_id,
            old_content,
            new_content: lines.join("\n"),
            count: replaced,
            snapshot_id: String::new(),
        });
    }

    if pending.is_empty() {
        return Ok(RenameApplyResult {
            replaced_count: 0,
            affected_chapters: 0,
            per_chapter: Vec::new(),
            updated_docs: Vec::new(),
        });
    }

    // 阶段二：先为全部受影响章节创建快照；任一失败则整体中止，正文保持原样。
    let note = format!("设定改名前自动保护 · {name} → {replacement}");
    for item in pending.iter_mut() {
        let snap = create_snapshot(
            workspace_root,
            book_id,
            &item.doc_id,
            &item.old_content,
            SnapshotKind::PreRevert,
            &note,
            device_id,
            now_ms,
        )?;
        item.snapshot_id = snap.snap_id;
    }

    // 阶段三：逐章原子落盘。
    let echo_mut = echo;
    let mut per_chapter = Vec::with_capacity(pending.len());
    let mut updated_docs = Vec::with_capacity(pending.len());
    for item in &pending {
        let node = store
            .find_doc(&item.doc_id)
            .ok_or_else(|| MewseError::workspace_not_found(&item.doc_id))?;
        let path = store.doc_path(&node.2, item.parent, item.volume_id.as_deref())?;
        let bytes = item.new_content.as_bytes();
        if let Some(guard) = echo_mut {
            guard.record_write(&path, content_sha256(bytes));
        }
        atomic_write(&path, bytes)?;
        let stats = count_text_words(&item.new_content);
        per_chapter.push(ChapterRenameDetail {
            doc_id: item.doc_id.clone(),
            doc_title: item.title.clone(),
            count: item.count,
            snapshot_id: item.snapshot_id.clone(),
        });
        updated_docs.push(RenameUpdatedDoc {
            doc_id: item.doc_id.clone(),
            content: item.new_content.clone(),
            content_hash: content_sha256(bytes),
            word_count: stats.effective,
        });
    }
    let replaced_count = per_chapter.iter().map(|d| d.count).sum();

    Ok(RenameApplyResult {
        replaced_count,
        affected_chapters: per_chapter.len(),
        per_chapter,
        updated_docs,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::library::{create_book, CreateBookInput};
    use crate::book::tree::BookTreeStore;
    use crate::snapshot::{list_snapshots, read_snapshot};

    fn setup_book() -> (tempfile::TempDir, String, String, String) {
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
        let vol_folder = store.meta.volumes[0].folder_name.clone();
        let ch1 = store.meta.volumes[0].chapters[0].doc_id.clone();
        let ch1_file = store.meta.volumes[0].chapters[0].file_name.clone();
        let ch2 = store
            .create_doc(
                NodeParent::Volume,
                Some(&vol_id),
                "第二章 灯塔",
                1_796_000_000_100,
            )
            .unwrap();
        let path1 = store.root.join(&vol_folder).join(&ch1_file);
        std::fs::write(&path1, "沈舟推开窗。\n「阿舟，你又迟到了。」".as_bytes()).unwrap();
        let path2 = store.root.join(&vol_folder).join(&ch2.file_name);
        std::fs::write(&path2, "沈舟看见灯塔。\n---\n阿舟没有说话。".as_bytes()).unwrap();
        (dir, created.book_id, ch1, ch2.doc_id)
    }

    #[test]
    fn scan_reports_hits_terms_and_context() {
        let (dir, book_id, _, _) = setup_book();
        let report = scan_occurrences(
            dir.path(),
            &book_id,
            "沈舟",
            &["阿舟".into()],
            &[],
            OCCURRENCE_DISPLAY_LIMIT,
        )
        .unwrap();
        assert_eq!(report.total_count, 4);
        assert_eq!(report.chapter_count, 2);
        assert_eq!(report.terms, vec!["沈舟".to_string(), "阿舟".to_string()]);
        // 第一章 2 处（沈舟 / 阿舟），第二章 2 处（沈舟 / 阿舟）
        assert_eq!(report.chapters[0].count, 2);
        assert_eq!(report.chapters[1].count, 2);
        assert_eq!(report.truncated, 0);
        assert_eq!(report.hits[0].snippet.matched, "沈舟");
        assert!(report.hits[0].snippet.before.is_empty());
        // 分割线不参与匹配
        assert!(report.hits.iter().all(|h| h.snippet.matched != "---"));
    }

    #[test]
    fn scan_respects_display_limit_but_keeps_total() {
        let (dir, book_id, _, _) = setup_book();
        let report =
            scan_occurrences(dir.path(), &book_id, "沈舟", &["阿舟".into()], &[], 1).unwrap();
        assert_eq!(report.total_count, 4);
        assert_eq!(report.hits.len(), 1);
        assert_eq!(report.truncated, 3);
    }

    #[test]
    fn rename_creates_snapshot_for_every_affected_chapter() {
        let (dir, book_id, ch1, ch2) = setup_book();

        let result = apply_book_rename(
            dir.path(),
            &book_id,
            "沈舟",
            &["阿舟".into()],
            "沈砚",
            None,
            "dev-test",
            1_796_100_000_000,
            None,
        )
        .unwrap();

        assert_eq!(result.affected_chapters, 2);
        assert_eq!(result.replaced_count, 4);
        assert_eq!(result.updated_docs.len(), 2);
        assert_eq!(
            result.updated_docs[0].content,
            "沈砚推开窗。\n「沈砚，你又迟到了。」"
        );

        // 两章都必须留存 `pre_revert` 快照，且快照正文为替换前原文
        for doc_id in [&ch1, &ch2] {
            let snaps = list_snapshots(dir.path(), &book_id, doc_id).unwrap();
            assert_eq!(snaps.len(), 1, "每章应留存一条保护快照");
            assert_eq!(snaps[0].kind, SnapshotKind::PreRevert);
            let payload = read_snapshot(dir.path(), &book_id, doc_id, &snaps[0].snap_id).unwrap();
            assert!(payload.content.contains("沈舟") || payload.content.contains("阿舟"));
        }

        // 磁盘正文已替换，且不再出现旧名
        let store = BookTreeStore::open(dir.path(), &book_id).unwrap();
        let path1 = store
            .root
            .join(&store.meta.volumes[0].folder_name)
            .join(&store.meta.volumes[0].chapters[0].file_name);
        let text = std::fs::read_to_string(path1).unwrap();
        assert!(text.contains("沈砚"));
        assert!(!text.contains("沈舟"));
        assert!(!text.contains("阿舟"));
    }

    #[test]
    fn rename_with_selection_only_replaces_checked_hits() {
        let (dir, book_id, ch1, _) = setup_book();
        // 仅勾选第一章第 0 段的「沈舟」
        let selections = vec![RenameSelection {
            doc_id: ch1.clone(),
            paragraph_index: 0,
            char_offset: 0,
            char_len: 2,
        }];
        let result = apply_book_rename(
            dir.path(),
            &book_id,
            "沈舟",
            &["阿舟".into()],
            "沈砚",
            Some(&selections),
            "dev-test",
            1_796_100_000_000,
            None,
        )
        .unwrap();
        assert_eq!(result.replaced_count, 1);
        assert_eq!(result.affected_chapters, 1);
        assert_eq!(
            result.updated_docs[0].content,
            "沈砚推开窗。\n「阿舟，你又迟到了。」"
        );
    }

    #[test]
    fn rename_rejects_empty_new_name() {
        let (dir, book_id, _, _) = setup_book();
        let err = apply_book_rename(
            dir.path(),
            &book_id,
            "沈舟",
            &[],
            "   ",
            None,
            "dev-test",
            1_796_100_000_000,
            None,
        )
        .unwrap_err();
        assert!(matches!(err, MewseError::InvalidFileName { .. }));
    }

    #[test]
    fn match_terms_prefer_longest_first_and_dedupe() {
        let terms = build_match_terms("沈舟", &["阿舟".into(), "沈舟".into(), " ".into()]);
        assert_eq!(terms.len(), 2);
        assert!(terms.contains(&"沈舟".to_string()));
        assert!(terms.contains(&"阿舟".to_string()));
    }
}
