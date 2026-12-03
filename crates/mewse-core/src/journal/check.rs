//! 纯本地写作体检统计引擎（V2-S2-FR-7.1 / 7.2）。
//!
//! **设计原则**：
//! - 全程只读正文与设定台数据，绝不改动任何章节 `.txt`；
//! - 所有计算均在内核完成，避免百万字全书统计阻塞前端主渲染线程；
//! - 对话占比复用 V1 闭合引号识别口径（中文双引号 `“……”` 与直角引号 `「……」`，
//!   段末未闭合的前引号一律舍弃，绝不向后渗透）；
//! - 高频词采用「邻接子串枚举 + 虚词/专名过滤 + 长词包裹去残片」的低噪点策略，
//!   并自动排除本书设定台已建档的世界书词条与人物姓名/别名。
//!
//! **数据来源**：
//! 1. `BookTreeStore` 提供按卷章顺序排列的活动文档（严格排除 `_trash/`）；
//! 2. 前端传入的 `CheckDirtyOverride` 覆盖尚未落盘的内存正文，保证边写边看即时准确；
//! 3. `StudioData` 提供世界书词条与人物卡姓名/别名，用于专名排除。

use std::collections::{BTreeMap, HashMap, HashSet};
use std::path::Path;

use serde::{Deserialize, Serialize};

use crate::book::tree::{BookTreeStore, NodeParent};
use crate::error::Result;
use crate::fs::encoding::{decode_bytes, normalize_newlines};
use crate::studio::types::StudioData;

/// 体检统计可扫描的正文范围（`chapter` = 当前单章；`book` = 全书活动正文）。
pub const CHECK_SCOPE_CHAPTER: &str = "chapter";
/// 全书范围。
pub const CHECK_SCOPE_BOOK: &str = "book";

/// 超长段落判定阈值（去空白后的字符数）。
pub const LONG_PARAGRAPH_THRESHOLD: usize = 100;
/// 高频词最小出现次数。
pub const PHRASE_MIN_COUNT: usize = 3;
/// 高频词最短长度（字符）。
pub const PHRASE_MIN_LEN: usize = 2;
/// 高频词最长长度（字符）。
pub const PHRASE_MAX_LEN: usize = 4;
/// 近期章节字数波动的默认取样章数。
pub const RECENT_CHAPTER_LIMIT: usize = 12;
/// 高频词返回条数上限。
pub const PHRASE_TOP_N: usize = 12;

/// 前端尚未落盘或正在编辑中的内存正文覆盖项。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckTextOverride {
    pub doc_id: String,
    /// 完整纯文本正文（`\n` 分隔；调用方无需保证与磁盘一致）。
    pub content: String,
}

/// 超长段落定位条目。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LongParagraphItem {
    /// 文档内段落序号（0-based，含空行与场景分割线，与编辑器段落索引一致）。
    pub paragraph_index: usize,
    /// 去空白后的字符数。
    pub length: usize,
    /// 段落开头摘录，供列表直接展示。
    pub preview: String,
}

/// 单章纯本地节奏指标。
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckChapterMetrics {
    pub doc_id: String,
    pub title: String,
    /// 归属卷标题（草稿箱文档为「草稿箱」）。
    pub location_label: String,
    /// 有效字数（与全局字数统计口径一致，不含空白与 `---` 分割线）。
    pub word_count: u64,
    /// 实际参与节奏统计的段落数（已剔除空行与分割线）。
    pub paragraph_count: usize,
    /// 对话字符占有效字数比例（0–100 的四舍五入整数）。
    pub dialogue_percent: u32,
    /// 平均段长（去空白字符数，四舍五入）。
    pub average_paragraph_length: usize,
    /// 最长段落字符数。
    pub max_paragraph_length: usize,
    /// 超长段落定位清单（严格按段落出现顺序）。
    pub long_paragraphs: Vec<LongParagraphItem>,
}

/// 近期章节字数波动序列中的单点。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChapterTrendPoint {
    pub doc_id: String,
    pub title: String,
    /// 卷内章节序号标签（草稿箱为 `草稿`）。
    pub short_label: String,
    pub word_count: u64,
    /// 是否为当前编辑章。
    pub active: bool,
}

/// 高频词条目。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrequentPhrase {
    pub word: String,
    pub count: usize,
}

/// 完整体检报告。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckReport {
    /// 统计范围：`chapter` / `book`。
    pub scope: String,
    /// 参与统计的文档数。
    pub doc_count: usize,
    /// 汇总节奏指标（`chapter` 范围即该章本身）。
    pub metrics: CheckChapterMetrics,
    /// 参与统计的全部文档明细（按卷章顺序）。
    pub chapters: Vec<CheckChapterMetrics>,
    /// 近期章节字数波动序列（按卷章顺序取尾部 `RECENT_CHAPTER_LIMIT` 章）。
    pub trend: Vec<ChapterTrendPoint>,
    /// 个人高频用词（已剔除虚词、专名与本书设定台词条及「忽略此词」词表）。
    pub phrases: Vec<FrequentPhrase>,
    /// 当前生效的忽略词表（前端用于展示与恢复）。
    pub ignored_words: Vec<String>,
    /// 因命中设定台专名而从结果中剔除的词条数量（供界面轻量说明转瞬提示）。
    pub excluded_domain_terms: usize,
}

/// 中文虚词、助词、代词与高频连接词停用表。
///
/// 说明：该表只做「整词精确匹配」，不做任何模糊包含判断，
/// 避免把「她的孩子」「一个念头」这类有效组合一刀切掉。
const STOP_WORDS: &[&str] = &[
    // 单字虚词（作为整词时直接剔除）
    "的", "地", "得", "了", "着", "过", "是", "在", "有", "和", "与", "也", "就", "都", "又", "而",
    "却", "把", "被", "让", "给", "对", "向", "从", "往", "于", "并", "才", "还", "很", "太", "更",
    "最", "不", "没", "会", "要", "能", "可", "这", "那", "我", "你", "他", "她", "它", "们", "吗",
    "呢", "吧", "啊", "呀", "哦", "嗯", "么", "之", "以", "其", "此", "该",
    // 双字及以上虚词与高频搭配
    "一个", "一些", "一种", "一样", "一点", "一下", "一直", "一起", "只是", "如果", "因为", "所以",
    "可以", "已经", "没有", "什么", "怎么", "为什", "他们", "她们", "我们", "你们", "自己", "这个",
    "那个", "这些", "那些", "这样", "那样", "于是", "但是", "然后", "而且", "或者", "还是", "就是",
    "不是", "没有", "不过", "只是", "似乎", "仿佛", "好像", "时候", "现在", "当时", "此时", "此时",
    "起来", "出来", "下来", "上来", "过来", "进来", "回去", "知道", "觉得", "看着", "说着", "想着",
    "听到", "看见", "发现", "开始", "继续", "依然", "仍然", "突然", "终于", "慢慢", "渐渐", "轻轻",
    "微微", "缓缓", "静静", "立刻", "马上", "声音", "地方", "东西", "事情", "样子", "问题", "感觉",
    "心里", "眼前", "身边", "身后", "里面", "外面", "上面", "下面", "前面", "后面", "旁边", "中间",
    "时候", "怎么", "这么", "那么", "多少", "几个", "每个", "任何", "所有", "整个", "全部", "几乎",
    "甚至", "尤其", "以及", "并且", "然而", "反而", "况且", "另外", "此外", "因而", "因此", "于是",
    "从而",
];

/// 作为词首或词尾出现时几乎必然是残片的边缘助词。
const EDGE_AUX: &[char] = &[
    '的', '地', '得', '了', '着', '过', '在', '和', '与', '是', '有', '被', '把', '将', '从', '向',
    '往', '让', '给', '对', '于', '并', '而', '也', '却', '就', '都', '才', '又', '些', '个', '这',
    '那', '之', '其', '以', '为', '会', '要', '能', '可', '很', '更', '最', '还', '不', '没', '他',
    '她', '它', '我', '你', '们',
];

/// 判定字符是否为汉字（含扩展区，覆盖生僻字人名）。
fn is_han(ch: char) -> bool {
    crate::stats::is_cjk_han(ch)
}

/// 单段节奏统计中间结果。
#[derive(Default)]
struct ParagraphScan {
    max_length: usize,
    long_paragraphs: Vec<LongParagraphItem>,
}

/// 扫描单章正文，计算节奏指标。
///
/// 口径与前端「字数统计」严格一致：剔除全部空白字符；独占一行的 `---` 视为场景分割线，
/// 既不计入有效字数，也不计入段落数。
fn scan_chapter(
    doc_id: &str,
    title: &str,
    location_label: &str,
    content: &str,
) -> CheckChapterMetrics {
    let normalized = normalize_newlines(content);
    let mut metrics = CheckChapterMetrics {
        doc_id: doc_id.to_string(),
        title: title.to_string(),
        location_label: location_label.to_string(),
        ..CheckChapterMetrics::default()
    };
    let mut total_chars = 0usize;
    let mut dialogue_chars = 0usize;
    let mut scan = ParagraphScan::default();

    for (index, line) in normalized.split('\n').enumerate() {
        if line == "---" {
            continue;
        }
        let compact_len = line.chars().filter(|c| !c.is_whitespace()).count();
        if compact_len == 0 {
            continue;
        }
        metrics.paragraph_count += 1;
        total_chars += compact_len;
        if compact_len > scan.max_length {
            scan.max_length = compact_len;
        }
        if compact_len >= LONG_PARAGRAPH_THRESHOLD {
            scan.long_paragraphs.push(LongParagraphItem {
                paragraph_index: index,
                length: compact_len,
                preview: line.trim().chars().take(28).collect(),
            });
        }
        dialogue_chars += count_dialogue_chars(line);
    }

    metrics.word_count = total_chars as u64;
    metrics.dialogue_percent = if total_chars == 0 {
        0
    } else {
        ((dialogue_chars as f64 / total_chars as f64) * 100.0).round() as u32
    };
    metrics.average_paragraph_length = if metrics.paragraph_count == 0 {
        0
    } else {
        ((total_chars as f64) / (metrics.paragraph_count as f64)).round() as usize
    };
    metrics.max_paragraph_length = scan.max_length;
    metrics.long_paragraphs = scan.long_paragraphs;
    metrics
}

/// 统计单段文本中闭合对话引号包裹的字符数（不含空白）。
///
/// 识别规则与 V1 对话高亮完全一致：单段内扫描，段末未闭合的前引号直接舍弃。
pub fn count_dialogue_chars(line: &str) -> usize {
    if !line.contains('“') && !line.contains('「') {
        return 0;
    }
    let chars: Vec<char> = line.chars().collect();
    let mut total = 0usize;
    let mut active_start: Option<usize> = None;
    let mut expected_close: Option<char> = None;

    for (index, ch) in chars.iter().copied().enumerate() {
        match expected_close {
            None => {
                if ch == '“' {
                    active_start = Some(index);
                    expected_close = Some('”');
                } else if ch == '「' {
                    active_start = Some(index);
                    expected_close = Some('」');
                }
            }
            Some(close) => {
                if ch == close {
                    if let Some(start) = active_start {
                        total += chars[start..=index]
                            .iter()
                            .filter(|c| !c.is_whitespace())
                            .count();
                    }
                    active_start = None;
                    expected_close = None;
                }
            }
        }
    }
    // 段末未闭合的引号不产生任何统计，绝不向后渗透。
    total
}

/// 从设定台数据构建「专名排除集合」（世界书词条名称/别名 + 人物姓名/别名）。
pub fn build_domain_terms(studio: Option<&StudioData>) -> HashSet<String> {
    let mut set = HashSet::new();
    let Some(studio) = studio else {
        return set;
    };
    for entry in &studio.world.entries {
        for term in std::iter::once(&entry.name).chain(entry.aliases.iter()) {
            let trimmed = term.trim();
            if trimmed.chars().count() >= 2 {
                set.insert(trimmed.to_string());
            }
        }
    }
    for character in &studio.characters.items {
        for term in std::iter::once(&character.name).chain(character.aliases.iter()) {
            let trimmed = term.trim();
            if trimmed.chars().count() >= 2 {
                set.insert(trimmed.to_string());
            }
        }
    }
    set
}

/// 高频词提取的原始计数表构建：枚举全部连续汉字片段中的 2–4 字邻接子串。
fn collect_ngrams(text: &str) -> HashMap<String, usize> {
    let mut counts: HashMap<String, usize> = HashMap::new();
    let chars: Vec<char> = text.chars().collect();

    let mut run_start: Option<usize> = None;
    let flush = |start: usize, end: usize, counts: &mut HashMap<String, usize>| {
        let len = end - start;
        if len < PHRASE_MIN_LEN {
            return;
        }
        for gram_len in PHRASE_MIN_LEN..=PHRASE_MAX_LEN.min(len) {
            for offset in 0..=(len - gram_len) {
                let gram: String = chars[start + offset..start + offset + gram_len]
                    .iter()
                    .collect();
                *counts.entry(gram).or_insert(0) += 1;
            }
        }
    };

    for (index, ch) in chars.iter().copied().enumerate() {
        if is_han(ch) {
            if run_start.is_none() {
                run_start = Some(index);
            }
        } else if let Some(start) = run_start.take() {
            flush(start, index, &mut counts);
        }
    }
    if let Some(start) = run_start {
        flush(start, chars.len(), &mut counts);
    }
    counts
}

/// 判断某个候选词是否为无意义残片。
fn is_fragment(
    word: &str,
    count: usize,
    domain_terms: &[String],
    ignored: &HashSet<String>,
) -> bool {
    if count < PHRASE_MIN_COUNT {
        return true;
    }
    let chars: Vec<char> = word.chars().collect();
    if chars.len() < PHRASE_MIN_LEN || chars.len() > PHRASE_MAX_LEN {
        return true;
    }
    // 单一汉字重复（如「哈哈」「常常」以外的叠字）保留；但纯虚词整词一律剔除。
    if STOP_WORDS.contains(&word) || ignored.contains(word) {
        return true;
    }
    if let (Some(first), Some(last)) = (chars.first(), chars.last()) {
        if EDGE_AUX.contains(first) || EDGE_AUX.contains(last) {
            return true;
        }
    }
    // 设定台专名与包含专名的词组一律排除（避免主角与地名霸榜）。
    for term in domain_terms {
        if word.contains(term.as_str()) && term.chars().count() >= 2 {
            return true;
        }
    }
    false
}

/// 提取个人高频用词。
///
/// 策略：
/// 1. 枚举 2–4 字邻接子串并计数；
/// 2. 剔除停用词、忽略词、边缘助词残片与设定台专名；
/// 3. **长词包裹去残片**：若较短词被更高频的长词包裹且频次接近，视为无意义碎片剔除；
/// 4. 按频次降序、等频按长度降序排序，取前 [`PHRASE_TOP_N`] 条。
pub fn extract_frequent_phrases(
    texts: &[&str],
    domain_terms: &HashSet<String>,
    ignored: &HashSet<String>,
    top_n: usize,
) -> Vec<FrequentPhrase> {
    let joined = texts.join("\n");
    let counts = collect_ngrams(&joined);
    let domain_list: Vec<String> = domain_terms.iter().cloned().collect();

    let mut candidates: Vec<(String, usize)> = counts
        .into_iter()
        .filter(|(word, count)| !is_fragment(word, *count, &domain_list, ignored))
        .collect();

    // 长词包裹去残片：需要先确定哪些长词本身仍然存活。
    let snapshot: Vec<(String, usize, usize)> = candidates
        .iter()
        .map(|(w, c)| (w.clone(), *c, w.chars().count()))
        .collect();
    candidates.retain(|(word, count)| {
        let len = word.chars().count();
        !snapshot.iter().any(|(longer, long_count, long_len)| {
            *long_len > len && longer.contains(word.as_str()) && *long_count * 4 >= *count * 3
        })
    });

    candidates.sort_by(|a, b| {
        b.1.cmp(&a.1)
            .then_with(|| b.0.chars().count().cmp(&a.0.chars().count()))
            .then_with(|| a.0.cmp(&b.0))
    });
    candidates
        .into_iter()
        .take(top_n)
        .map(|(word, count)| FrequentPhrase { word, count })
        .collect()
}

/// 收集全书活动文档（卷章顺序）+ 草稿箱，供体检与设定反查复用。
pub(crate) struct BookDocSource {
    pub doc_id: String,
    pub title: String,
    pub location_label: String,
    pub short_label: String,
    pub content: String,
}

/// 读取作品全部活动正文（严格排除 `_trash/`），并应用前端内存覆盖。
pub(crate) fn collect_book_docs(
    workspace_root: &Path,
    book_id: &str,
    overrides: &[CheckTextOverride],
) -> Result<Vec<BookDocSource>> {
    let store = BookTreeStore::open(workspace_root, book_id)?;
    let override_map: HashMap<&str, &str> = overrides
        .iter()
        .map(|o| (o.doc_id.as_str(), o.content.as_str()))
        .collect();

    let mut docs = Vec::new();
    let mut push_doc = |doc_id: &str,
                        title: &str,
                        parent: NodeParent,
                        volume_id: Option<&str>,
                        short_label: String,
                        location_label: String|
     -> Result<()> {
        let content = match override_map.get(doc_id) {
            Some(ov) => normalize_newlines(ov),
            None => {
                let loc = store
                    .find_doc(doc_id)
                    .ok_or_else(|| crate::error::MewseError::workspace_not_found(doc_id))?;
                let path = store.doc_path(&loc.2, parent, volume_id)?;
                if path.is_file() {
                    let bytes = std::fs::read(&path).unwrap_or_default();
                    normalize_newlines(&decode_bytes(&bytes).0)
                } else {
                    String::new()
                }
            }
        };
        docs.push(BookDocSource {
            doc_id: doc_id.to_string(),
            title: title.to_string(),
            location_label,
            short_label,
            content,
        });
        Ok(())
    };

    for draft in &store.meta.drafts {
        push_doc(
            &draft.doc_id,
            &draft.title,
            NodeParent::Drafts,
            None,
            "草稿".to_string(),
            "草稿箱".to_string(),
        )?;
    }
    for volume in &store.meta.volumes {
        let total = volume.chapters.len();
        for (index, chapter) in volume.chapters.iter().enumerate() {
            push_doc(
                &chapter.doc_id,
                &chapter.title,
                NodeParent::Volume,
                Some(&volume.volume_id),
                format!("{:03}/{:03}", index + 1, total),
                volume.title.clone(),
            )?;
        }
    }
    Ok(docs)
}

/// 生成写作体检报告。
///
/// - `scope = "chapter"` 时 `metrics` 为 `active_doc_id` 指定章，`chapters` 仅含该章；
/// - `scope = "book"` 时 `metrics` 为全书汇总（对话占比按字符加权、段长按全书段落平均），
///   `chapters` 为全部活动文档明细；
/// - `trend` 恒为全书按卷章顺序的尾部若干章，便于观察更新体量起伏；
/// - `active_doc_id` 未提供或已不在作品内时自动回落到第一章。
pub fn build_check_report(
    workspace_root: &Path,
    book_id: &str,
    scope: &str,
    active_doc_id: Option<&str>,
    overrides: &[CheckTextOverride],
    studio: Option<&StudioData>,
    ignored_words: &[String],
) -> Result<CheckReport> {
    let docs = collect_book_docs(workspace_root, book_id, overrides)?;
    let scope = if scope == CHECK_SCOPE_BOOK {
        CHECK_SCOPE_BOOK
    } else {
        CHECK_SCOPE_CHAPTER
    };

    let active_id = active_doc_id
        .filter(|id| docs.iter().any(|d| d.doc_id == *id))
        .map(str::to_string)
        .or_else(|| docs.first().map(|d| d.doc_id.clone()));

    let all_metrics: Vec<CheckChapterMetrics> = docs
        .iter()
        .map(|doc| scan_chapter(&doc.doc_id, &doc.title, &doc.location_label, &doc.content))
        .collect();

    let trend: Vec<ChapterTrendPoint> = {
        let mut points: Vec<ChapterTrendPoint> = docs
            .iter()
            .zip(all_metrics.iter())
            .map(|(doc, metric)| ChapterTrendPoint {
                doc_id: doc.doc_id.clone(),
                title: doc.title.clone(),
                short_label: doc.short_label.clone(),
                word_count: metric.word_count,
                active: active_id.as_deref() == Some(doc.doc_id.as_str()),
            })
            .collect();
        if points.len() > RECENT_CHAPTER_LIMIT {
            points = points.split_off(points.len() - RECENT_CHAPTER_LIMIT);
        }
        points
    };

    let (metrics, chapters, scoped_texts): (
        CheckChapterMetrics,
        Vec<CheckChapterMetrics>,
        Vec<&str>,
    ) = if scope == CHECK_SCOPE_CHAPTER {
        let index = active_id
            .as_deref()
            .and_then(|id| docs.iter().position(|d| d.doc_id == id))
            .unwrap_or(0);
        match (all_metrics.get(index), docs.get(index)) {
            (Some(metric), Some(doc)) => (
                metric.clone(),
                vec![metric.clone()],
                vec![doc.content.as_str()],
            ),
            _ => (CheckChapterMetrics::default(), Vec::new(), Vec::new()),
        }
    } else {
        let aggregate = aggregate_metrics(&all_metrics);
        (
            aggregate,
            all_metrics.clone(),
            docs.iter().map(|d| d.content.as_str()).collect(),
        )
    };

    let domain_terms = build_domain_terms(studio);
    let ignored_set: HashSet<String> = ignored_words
        .iter()
        .map(|w| w.trim().to_string())
        .filter(|w| !w.is_empty())
        .collect();
    let phrases =
        extract_frequent_phrases(&scoped_texts, &domain_terms, &ignored_set, PHRASE_TOP_N);

    Ok(CheckReport {
        scope: scope.to_string(),
        doc_count: chapters.len(),
        metrics,
        chapters,
        trend,
        phrases,
        ignored_words: ignored_words.to_vec(),
        excluded_domain_terms: domain_terms.len(),
    })
}

/// 把多章指标聚合为全书口径：对话占比与平均段长按字符加权。
fn aggregate_metrics(items: &[CheckChapterMetrics]) -> CheckChapterMetrics {
    let total_words: u64 = items.iter().map(|m| m.word_count).sum();
    let total_paragraphs: usize = items.iter().map(|m| m.paragraph_count).sum();
    // 逐章取整会累积误差，故用各章「对话字符数 = 字数 × 百分比」反推加权分子。
    let dialogue_weighted: f64 = items
        .iter()
        .map(|m| (m.word_count as f64) * (m.dialogue_percent as f64) / 100.0)
        .sum();
    let max_paragraph_length = items
        .iter()
        .map(|m| m.max_paragraph_length)
        .max()
        .unwrap_or(0);
    let long_paragraphs = items
        .iter()
        .flat_map(|m| m.long_paragraphs.iter().cloned())
        .collect();

    CheckChapterMetrics {
        doc_id: String::new(),
        title: "全书".to_string(),
        location_label: "全书".to_string(),
        word_count: total_words,
        paragraph_count: total_paragraphs,
        dialogue_percent: if total_words == 0 {
            0
        } else {
            (dialogue_weighted / total_words as f64 * 100.0).round() as u32
        },
        average_paragraph_length: if total_paragraphs == 0 {
            0
        } else {
            (total_words as f64 / total_paragraphs as f64).round() as usize
        },
        max_paragraph_length,
        long_paragraphs,
    }
}

/// 在当前章正文中定位高频词的全部出现位置（返回段落序号与段内 UTF-16 偏移）。
///
/// 用于「点击高频词 → 正文统一高亮逐处复核」。严格跳过场景分割线段落。
pub fn locate_word_occurrences(content: &str, word: &str) -> Vec<(usize, usize, usize)> {
    let trimmed = word.trim();
    if trimmed.is_empty() {
        return Vec::new();
    }
    let needle: Vec<char> = trimmed.chars().collect();
    let mut hits = Vec::new();
    for (para_index, line) in normalize_newlines(content).split('\n').enumerate() {
        if line == "---" {
            continue;
        }
        let chars: Vec<char> = line.chars().collect();
        if chars.len() < needle.len() {
            continue;
        }
        let mut offset = 0usize;
        while offset + needle.len() <= chars.len() {
            if chars[offset..offset + needle.len()] == needle[..] {
                let utf16_offset: usize = chars[..offset].iter().map(|c| c.len_utf16()).sum();
                let utf16_len: usize = needle.iter().map(|c| c.len_utf16()).sum();
                hits.push((para_index, utf16_offset, utf16_len));
                offset += needle.len();
            } else {
                offset += 1;
            }
        }
    }
    hits
}

/// 命令用轻量结果：全书各文档字数统计（供 `BTreeMap` 便捷查询）。
pub type ChapterWordCounts = BTreeMap<String, u64>;

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::library::{create_book, CreateBookInput};
    use crate::studio::types::{
        CharacterItem, StudioCharacters, StudioData, StudioPlot, StudioWorld, WorldCategory,
        WorldEntry,
    };

    fn setup_book() -> (tempfile::TempDir, String) {
        let dir = crate::test_support::tempdir();
        create_book(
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
        .map(|r| (dir, r.book_id))
        .unwrap()
    }

    #[test]
    fn dialogue_chars_only_count_closed_quotes_within_paragraph() {
        // 「走吧。」共 5 个字符（含引号与句号，不含空白）
        assert_eq!(count_dialogue_chars("「走吧。」他说。"), 5);
        // “你 好” 含内部空格，按去空白口径计 4 个字符：两个引号 + 「你好」
        assert_eq!(count_dialogue_chars("“你 好”"), 4);
        // 未闭合前引号整段舍弃，绝不向后渗透
        assert_eq!(count_dialogue_chars("「没闭合呢"), 0);
        assert_eq!(count_dialogue_chars("无对话"), 0);
    }

    #[test]
    fn rhythm_metrics_skip_blank_lines_and_dividers() {
        let long_para = "长".repeat(LONG_PARAGRAPH_THRESHOLD + 20);
        let content = format!("第一段只有几个字。\n\n---\n\n「这是对话。」母亲说。\n{long_para}");
        let metrics = scan_chapter("doc-1", "第一章", "第一卷", &content);
        // 空行与 `---` 分割线均不计入段落数
        assert_eq!(metrics.paragraph_count, 3);
        assert_eq!(metrics.long_paragraphs.len(), 1);
        // 段落序号沿用原始行索引（含空行与分割线），便于前端直接定位
        assert_eq!(metrics.long_paragraphs[0].paragraph_index, 5);
        assert!(metrics.dialogue_percent > 0 && metrics.dialogue_percent < 100);
        assert!(metrics.max_paragraph_length >= LONG_PARAGRAPH_THRESHOLD);
        assert!(metrics.average_paragraph_length > 0);
        assert_eq!(
            metrics.word_count,
            content
                .split('\n')
                .filter(|l| !l.is_empty() && *l != "---")
                .map(|l| l.chars().filter(|c| !c.is_whitespace()).count() as u64)
                .sum::<u64>()
        );
    }

    #[test]
    fn frequent_phrases_merge_fragments_and_filter_stop_words() {
        let text = "沈舟微微一笑，沈舟微微一笑。她微微一笑的时候，微微一笑真好看。";
        let phrases = extract_frequent_phrases(&[text], &HashSet::new(), &HashSet::new(), 8);
        let words: Vec<&str> = phrases.iter().map(|p| p.word.as_str()).collect();
        assert!(words.contains(&"微微一笑"), "应保留完整词组：{words:?}");
        // 残片不得出现在结果里
        assert!(!words.contains(&"微一"));
        assert!(!words.contains(&"一笑"));
        assert!(!words.contains(&"她的"));
    }

    #[test]
    fn frequent_phrases_exclude_domain_terms_and_ignored_words() {
        let text = "沈舟望着雾港。沈舟望着雾港。沈舟望着雾港。雨棚滴水，雨棚滴水，雨棚滴水。";
        let mut domain = HashSet::new();
        domain.insert("沈舟".to_string());
        domain.insert("雾港".to_string());
        let mut ignored = HashSet::new();
        ignored.insert("雨棚滴水".to_string());
        let phrases = extract_frequent_phrases(&[text], &domain, &ignored, 8);
        let words: Vec<&str> = phrases.iter().map(|p| p.word.as_str()).collect();
        assert!(!words
            .iter()
            .any(|w| w.contains("沈舟") || w.contains("雾港")));
        assert!(!words.contains(&"雨棚滴水"));
    }

    #[test]
    fn locate_word_occurrences_returns_paragraph_and_utf16_offsets() {
        let content = "沈舟微微一笑。\n---\n她微微一笑，微微一笑。";
        let hits = locate_word_occurrences(content, "微微一笑");
        assert_eq!(hits.len(), 3);
        // 分割线段落必须跳过，第二段从索引 1 开始
        assert_eq!(hits[0].0, 0);
        assert_eq!(hits[1].0, 2);
        assert!(hits.iter().all(|(_, _, len)| *len == 4));
    }

    #[test]
    fn build_report_reads_disk_and_respects_overrides() {
        let (dir, book_id) = setup_book();
        let mut store = BookTreeStore::open(dir.path(), &book_id).unwrap();
        let vol_id = store.meta.volumes[0].volume_id.clone();
        let first = store.meta.volumes[0].chapters[0].doc_id.clone();
        let ch2 = store
            .create_doc(
                NodeParent::Volume,
                Some(&vol_id),
                "第二章 灯塔",
                1_796_000_000_500,
            )
            .unwrap();
        // 磁盘正文留空，全部通过内存覆盖项提供
        let overrides = vec![
            CheckTextOverride {
                doc_id: first.clone(),
                content: "「你回来了。」母亲说。".to_string(),
            },
            CheckTextOverride {
                doc_id: ch2.doc_id.clone(),
                content: "低缓，悠长的船鸣。低缓，悠长的船鸣。低缓，悠长的船鸣。".to_string(),
            },
        ];

        let report = build_check_report(
            dir.path(),
            &book_id,
            CHECK_SCOPE_BOOK,
            Some(&ch2.doc_id),
            &overrides,
            None,
            &[],
        )
        .unwrap();

        assert_eq!(report.scope, CHECK_SCOPE_BOOK);
        assert_eq!(report.doc_count, 2);
        assert!(report.metrics.word_count > 0);
        assert_eq!(report.trend.len(), 2);
        assert!(report.trend.last().unwrap().active);

        let chapter_report = build_check_report(
            dir.path(),
            &book_id,
            CHECK_SCOPE_CHAPTER,
            Some(&first),
            &overrides,
            None,
            &[],
        )
        .unwrap();
        assert_eq!(chapter_report.doc_count, 1);
        assert_eq!(chapter_report.metrics.doc_id, first);
        assert!(chapter_report.metrics.dialogue_percent > 0);

        // 第一章文本不含重复词，第二章专名/重复词组才会成为候选
        assert!(report
            .phrases
            .iter()
            .any(|p| p.word.contains("低缓") || p.word.contains("悠长")));
    }

    #[test]
    fn domain_terms_collect_world_entries_and_character_aliases() {
        let studio = StudioData {
            schema_version: 1,
            world: StudioWorld {
                categories: vec![WorldCategory {
                    id: "cat-place".into(),
                    name: "地点".into(),
                }],
                entries: vec![WorldEntry {
                    id: "w-1".into(),
                    category_id: "cat-place".into(),
                    name: "雾港".into(),
                    aliases: vec!["老码头".into()],
                    tags: vec![],
                    body: String::new(),
                    updated_at: 0,
                }],
            },
            characters: StudioCharacters {
                items: vec![CharacterItem {
                    id: "c-1".into(),
                    name: "沈舟".into(),
                    aliases: vec!["阿舟".into()],
                    roles: vec![],
                    summary: String::new(),
                    attrs: vec![],
                    notes: String::new(),
                    updated_at: 0,
                }],
                graph: Default::default(),
            },
            plot: StudioPlot {
                master_outline: String::new(),
                beats: vec![],
                timelines: Default::default(),
            },
        };
        let terms = build_domain_terms(Some(&studio));
        assert!(terms.contains("雾港"));
        assert!(terms.contains("老码头"));
        assert!(terms.contains("沈舟"));
        assert!(terms.contains("阿舟"));
        assert!(!terms.contains("地点"));
    }
}
