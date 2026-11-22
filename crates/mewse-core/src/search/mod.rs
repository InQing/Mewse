//! 全书关键词检索：遍历作品全部活动章节与草稿箱（严格排除 `_trash/`），
//! 优先采用前端传入的未落盘内存正文。

use std::collections::HashMap;
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::book::tree::{BookTreeStore, NodeParent};
use crate::error::Result;
use crate::fs::encoding::{decode_bytes, normalize_newlines};

/// 前端尚未落盘或当前编辑中的内存覆盖文本。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchDirtyOverride {
    pub doc_id: String,
    #[serde(default)]
    pub title: Option<String>,
    pub content: String,
}

/// 命中上下文三段切片，方便前端高亮渲染且无 UTF-8/UTF-16 偏移错位风险。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SnippetParts {
    pub before: String,
    pub matched: String,
    pub after: String,
}

/// 单文档命中结果。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchMatch {
    pub doc_id: String,
    pub title: String,
    pub parent_type: NodeParent,
    pub volume_id: Option<String>,
    pub location_label: String,
    pub updated_at: i64,
    pub match_count: usize,
    pub title_matched: bool,
    pub snippet: SnippetParts,
    /// 首次命中的段落索引（0-based；仅标题命中时为 0）。
    pub first_paragraph_index: usize,
    /// 首次命中的段内 UTF-16 偏移（可直接映射至编辑器选区）。
    pub first_utf16_offset: usize,
    /// 关键词的 UTF-16 长度。
    pub match_utf16_len: usize,
}

/// 全书关键词检索（严格跳过 `_trash/` 与 `_meta/`）。
pub fn search_book(
    workspace_root: &Path,
    book_id: &str,
    query: &str,
    dirty_overrides: &[SearchDirtyOverride],
) -> Result<Vec<SearchMatch>> {
    let needle_raw = query.trim();
    if needle_raw.is_empty() {
        return Ok(Vec::new());
    }
    let needle_lower: Vec<char> = needle_raw.chars().flat_map(|c| c.to_lowercase()).collect();
    if needle_lower.is_empty() {
        return Ok(Vec::new());
    }

    let store = BookTreeStore::open(workspace_root, book_id)?;
    let override_map: HashMap<&str, &SearchDirtyOverride> = dirty_overrides
        .iter()
        .map(|item| (item.doc_id.as_str(), item))
        .collect();

    let mut docs: Vec<(
        NodeParent,
        Option<String>,
        String,
        &crate::book::meta::DocNode,
    )> = Vec::new();
    for draft in &store.meta.drafts {
        docs.push((NodeParent::Drafts, None, "灵感与草稿箱".to_string(), draft));
    }
    for volume in &store.meta.volumes {
        for chapter in &volume.chapters {
            docs.push((
                NodeParent::Volume,
                Some(volume.volume_id.clone()),
                volume.title.clone(),
                chapter,
            ));
        }
    }

    let mut matches = Vec::new();
    for (parent_type, volume_id, location_label, node) in docs {
        let ov = override_map.get(node.doc_id.as_str()).copied();
        let title = ov
            .and_then(|o| o.title.as_deref())
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(&node.title)
            .to_string();

        let content = match ov {
            Some(o) => normalize_newlines(&o.content),
            None => {
                let path = store.doc_path(node, parent_type, volume_id.as_deref())?;
                if path.is_file() {
                    let bytes = std::fs::read(&path).unwrap_or_default();
                    normalize_newlines(&decode_bytes(&bytes).0)
                } else {
                    String::new()
                }
            }
        };

        if let Some(hit) = match_document(
            &node.doc_id,
            &title,
            parent_type,
            volume_id,
            location_label,
            node.updated_at,
            &content,
            &needle_lower,
        ) {
            matches.push(hit);
        }
    }

    // 标题命中或命中次数更多者排前，同权重保留目录自然序。
    matches.sort_by(|a, b| {
        b.title_matched
            .cmp(&a.title_matched)
            .then_with(|| b.match_count.cmp(&a.match_count))
    });
    Ok(matches)
}

#[allow(clippy::too_many_arguments)]
fn match_document(
    doc_id: &str,
    title: &str,
    parent_type: NodeParent,
    volume_id: Option<String>,
    location_label: String,
    updated_at: i64,
    content: &str,
    needle_lower: &[char],
) -> Option<SearchMatch> {
    let title_hits = find_char_matches(title, needle_lower);
    let title_matched = !title_hits.is_empty();

    let mut body_count = 0usize;
    let mut first_hit: Option<(usize, usize, usize, SnippetParts)> = None;

    for (para_idx, line) in content.split('\n').enumerate() {
        if line == "---" {
            continue;
        }
        let hits = find_char_matches(line, needle_lower);
        if hits.is_empty() {
            continue;
        }
        body_count += hits.len();
        if first_hit.is_none() {
            let (start_char, end_char) = hits[0];
            let chars: Vec<char> = line.chars().collect();
            let utf16_offset: usize = chars[..start_char].iter().map(|c| c.len_utf16()).sum();
            let utf16_len: usize = chars[start_char..end_char]
                .iter()
                .map(|c| c.len_utf16())
                .sum();
            let snippet = build_snippet(&chars, start_char, end_char);
            first_hit = Some((para_idx, utf16_offset, utf16_len, snippet));
        }
    }

    if !title_matched && body_count == 0 {
        return None;
    }

    let (first_paragraph_index, first_utf16_offset, match_utf16_len, snippet) = match first_hit {
        Some(v) => v,
        None => {
            // 仅标题命中时，取首段非空文本作为上下文预览。
            let preview_line = content
                .split('\n')
                .find(|line| !line.trim().is_empty() && *line != "---")
                .unwrap_or("");
            let preview_chars: Vec<char> = preview_line.chars().take(48).collect();
            let before: String = preview_chars.into_iter().collect();
            (
                0,
                0,
                0,
                SnippetParts {
                    before,
                    matched: String::new(),
                    after: String::new(),
                },
            )
        }
    };

    Some(SearchMatch {
        doc_id: doc_id.to_string(),
        title: title.to_string(),
        parent_type,
        volume_id,
        location_label,
        updated_at,
        match_count: body_count + usize::from(title_matched),
        title_matched,
        snippet,
        first_paragraph_index,
        first_utf16_offset,
        match_utf16_len,
    })
}

/// 在单行文本中查找与小写字符序列匹配的 `(start_char_idx, end_char_idx)` 列表。
///
/// 通过记录每个原字符展开成小写字符的对应映射，避免 Unicode 大小写展开导致索引漂移。
fn find_char_matches(line: &str, needle_lower: &[char]) -> Vec<(usize, usize)> {
    let orig_chars: Vec<char> = line.chars().collect();
    if orig_chars.is_empty() || needle_lower.is_empty() {
        return Vec::new();
    }
    let mut lower_chars: Vec<char> = Vec::with_capacity(orig_chars.len());
    let mut orig_idx_of_lower: Vec<usize> = Vec::with_capacity(orig_chars.len());
    for (idx, ch) in orig_chars.iter().enumerate() {
        for lc in ch.to_lowercase() {
            lower_chars.push(lc);
            orig_idx_of_lower.push(idx);
        }
    }

    let n_len = needle_lower.len();
    if lower_chars.len() < n_len {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut i = 0;
    while i + n_len <= lower_chars.len() {
        if &lower_chars[i..i + n_len] == needle_lower {
            let start_orig = orig_idx_of_lower[i];
            let end_orig = orig_idx_of_lower[i + n_len - 1] + 1;
            out.push((start_orig, end_orig));
            i += n_len;
        } else {
            i += 1;
        }
    }
    out
}

fn build_snippet(chars: &[char], start: usize, end: usize) -> SnippetParts {
    const CTX_BEFORE: usize = 18;
    const CTX_AFTER: usize = 28;
    let slice_start = start.saturating_sub(CTX_BEFORE);
    let slice_end = (end + CTX_AFTER).min(chars.len());

    let mut before = String::new();
    if slice_start > 0 {
        before.push('…');
    }
    before.extend(&chars[slice_start..start]);

    let matched: String = chars[start..end].iter().collect();
    let mut after: String = chars[end..slice_end].iter().collect();
    if slice_end < chars.len() {
        after.push('…');
    }
    SnippetParts {
        before,
        matched,
        after,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::library::{create_book, mount_workspace, CreateBookInput};
    use crate::book::trash::soft_delete_doc;
    use crate::doc::{SaveCoordinator, SaveDocumentInput};

    const T0: i64 = 1_795_000_000_000;

    #[test]
    fn search_merges_dirty_overrides_and_excludes_trash() {
        let dir = crate::test_support::tempdir();
        mount_workspace(dir.path()).unwrap();
        let book = create_book(
            dir.path(),
            CreateBookInput {
                title: "雾港来信".to_string(),
                author: String::new(),
                summary: String::new(),
                status: "serializing".to_string(),
                cover_preset: "tide".to_string(),
            },
            T0,
        )
        .unwrap();

        let mut store = BookTreeStore::open(dir.path(), &book.book_id).unwrap();
        let ch1 = store.meta.volumes[0].chapters[0].doc_id.clone();
        let vol_id = store.meta.volumes[0].volume_id.clone();
        let ch2 = store
            .create_doc(NodeParent::Volume, Some(&vol_id), "旧灯塔", T0 + 1)
            .unwrap()
            .doc_id;
        let draft = store
            .create_doc(NodeParent::Drafts, None, "大纲", T0 + 2)
            .unwrap()
            .doc_id;

        let coord = SaveCoordinator::new();
        coord
            .save_document_with_date(
                dir.path(),
                "dev-1",
                &SaveDocumentInput {
                    book_id: book.book_id.clone(),
                    doc_id: ch2.clone(),
                    content: "这里曾有灯塔的线索。".to_string(),
                    expected_hash: None,
                },
                T0 + 3,
                "2026-11-22",
            )
            .unwrap();
        // 把 ch2 移入回收站后不得出现在全书检索中。
        soft_delete_doc(dir.path(), &book.book_id, &ch2, T0 + 4).unwrap();

        // ch1 磁盘为空，但内存 dirtyOverride 含 "灯塔"；草稿标题含 "大纲"。
        let hits = search_book(
            dir.path(),
            &book.book_id,
            "灯塔",
            &[SearchDirtyOverride {
                doc_id: ch1.clone(),
                title: None,
                content: "第一段\n---\n沈舟望见远方的灯塔微光。".to_string(),
            }],
        )
        .unwrap();

        assert_eq!(hits.len(), 1);
        assert_eq!(hits[0].doc_id, ch1);
        assert_eq!(hits[0].first_paragraph_index, 2);
        assert_eq!(hits[0].first_utf16_offset, 7);
        assert_eq!(hits[0].snippet.matched, "灯塔");

        // 标题检索能命中草稿箱。
        let draft_hits = search_book(dir.path(), &book.book_id, "大纲", &[]).unwrap();
        assert_eq!(draft_hits.len(), 1);
        assert_eq!(draft_hits[0].doc_id, draft);
        assert!(draft_hits[0].title_matched);
    }
}
