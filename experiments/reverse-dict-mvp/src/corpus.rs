//! 开源中文词库加载、可调参四级过滤漏斗与古风防误杀审计模块（v2）。

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufRead, BufReader};
use std::path::Path;

use anyhow::{Context, Result};
use regex::Regex;
use serde::{Deserialize, Serialize};

use crate::config::{FilterConfig, TextCleanConfig};

/// 词条来源类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EntrySource {
    Idiom,
    Ci,
}

impl EntrySource {
    pub fn label(&self) -> &'static str {
        match self {
            Self::Idiom => "成语",
            Self::Ci => "词语",
        }
    }
}

/// 过滤后进入索引的标准词条。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CorpusEntry {
    pub word: String,
    pub source: EntrySource,
    pub pos: String,
    pub freq: u64,
    pub char_len: usize,
    /// 成语拼音（词语为空字符串）。
    #[serde(default)]
    pub pinyin: String,
    /// 成语出处（`"无"` 或词语为空字符串）。
    #[serde(default)]
    pub derivation: String,
    /// 清洗后用于展示的释义文本。
    pub display_desc: String,
    /// 去除训诂与引证后的核心白话释义（用于「以词联想」扩展及检索）。
    #[serde(default)]
    pub core_desc: String,
    /// 供 Embedding 模型编码的语义文本。
    #[serde(skip_serializing, default)]
    pub encode_text: String,
}

/// 每一级过滤开关的审计统计数据。
#[derive(Debug, Clone, Default)]
pub struct FilterAuditReport {
    pub config_name: String,
    pub raw_idioms: usize,
    pub idiom_dropped_len: usize,
    pub idiom_dropped_redirect: usize,
    pub idiom_dropped_variant: usize,
    pub idiom_dropped_short_desc: usize,
    pub kept_idioms: usize,

    pub raw_ci: usize,
    pub ci_dropped_dup_idiom: usize,
    pub ci_dropped_len: usize,
    pub ci_dropped_non_cjk: usize,
    pub ci_dropped_redirect: usize,
    pub ci_dropped_short_desc: usize,
    pub ci_dropped_encyclopedia: usize,
    pub ci_dropped_missing_jieba: usize,
    pub ci_dropped_excluded_pos: usize,
    pub ci_dropped_low_freq: usize,
    pub ci_dropped_cap: usize,
    pub ci_rescued_literary: usize,
    pub kept_ci: usize,

    pub pos_distribution: Vec<(String, usize)>,
    pub char_len_distribution: Vec<(usize, usize)>,
    pub sample_kept_idioms: Vec<String>,
    pub sample_dropped_variants: Vec<String>,
    pub sample_kept_ci: Vec<String>,
    pub sample_rescued_literary: Vec<String>,
    pub sample_dropped_encyclopedia: Vec<String>,
    pub sample_dropped_jieba_or_freq: Vec<String>,
}

impl FilterAuditReport {
    pub fn total_kept(&self) -> usize {
        self.kept_idioms + self.kept_ci
    }

    pub fn print_summary(&self) {
        println!(
            "================ 过滤漏斗审计报告 [{}] ================",
            self.config_name
        );
        println!(
            "[L1 成语库] 原始: {:>6} | 长度: {:>4} | 跳转: {:>4} | 异体: {:>5} | 过短: {:>4} => 保留: {:>6}",
            self.raw_idioms,
            self.idiom_dropped_len,
            self.idiom_dropped_redirect,
            self.idiom_dropped_variant,
            self.idiom_dropped_short_desc,
            self.kept_idioms
        );
        println!(
            "[L2 词语库] 原始: {:>6} | 成语重名: {:>5} | 长度: {:>5} | 非纯汉字: {:>4} | 跳转: {:>5} | 短释义: {:>4} | 百科专名: {:>5}",
            self.raw_ci,
            self.ci_dropped_dup_idiom,
            self.ci_dropped_len,
            self.ci_dropped_non_cjk,
            self.ci_dropped_redirect,
            self.ci_dropped_short_desc,
            self.ci_dropped_encyclopedia
        );
        println!(
            "[L3 词频对齐] 未进jieba: {:>6} | 词性排除: {:>5} | 词频过低: {:>5} | 古风捞回: {:>5} | 截断: {:>5} => 保留词语: {:>6}",
            self.ci_dropped_missing_jieba,
            self.ci_dropped_excluded_pos,
            self.ci_dropped_low_freq,
            self.ci_rescued_literary,
            self.ci_dropped_cap,
            self.kept_ci
        );
        println!("=> 总计入库词条: {}", self.total_kept());

        let pos_line: Vec<String> = self
            .pos_distribution
            .iter()
            .take(10)
            .map(|(p, c)| format!("{}:{}", p, c))
            .collect();
        println!("Top 词性分布: {}", pos_line.join(" | "));

        let len_line: Vec<String> = self
            .char_len_distribution
            .iter()
            .map(|(l, c)| format!("{}字:{}", l, c))
            .collect();
        println!("字数分布: {}", len_line.join(" | "));

        if !self.sample_kept_idioms.is_empty() {
            println!("抽样-保留成语: {}", self.sample_kept_idioms.join(" / "));
        }
        if !self.sample_dropped_variants.is_empty() {
            println!("抽样-异体剔除: {}", self.sample_dropped_variants.join(" / "));
        }
        if !self.sample_kept_ci.is_empty() {
            println!("抽样-保留词语: {}", self.sample_kept_ci.join(" / "));
        }
        if !self.sample_rescued_literary.is_empty() {
            println!(
                "抽样-古风捞回: {}",
                self.sample_rescued_literary.join(" / ")
            );
        }
        if !self.sample_dropped_encyclopedia.is_empty() {
            println!(
                "抽样-百科淘汰: {}",
                self.sample_dropped_encyclopedia.join(" / ")
            );
        }
        if !self.sample_dropped_jieba_or_freq.is_empty() {
            println!(
                "抽样-词频词性淘汰: {}",
                self.sample_dropped_jieba_or_freq.join(" / ")
            );
        }
        println!("================================================================");
    }
}

#[derive(Debug, Deserialize)]
struct RawIdiom {
    #[serde(default)]
    word: String,
    #[serde(default)]
    pinyin: String,
    #[serde(default)]
    derivation: String,
    #[serde(default)]
    explanation: String,
}

#[derive(Debug, Deserialize)]
struct RawCi {
    #[serde(default)]
    ci: String,
    #[serde(default)]
    explanation: String,
}

#[derive(Debug, Clone)]
struct JiebaEntry {
    freq: u64,
    pos: String,
}

struct Cleaners {
    citation_re: Regex,
    bracket_re: Regex,
    explicit_sense_re: Regex,
    ws_re: Regex,
    redirect_re: Regex,
    variant_tail_re: Regex,
}

impl Cleaners {
    fn new() -> Self {
        Self {
            // 剥离书名号及其后紧跟的古文引语
            citation_re: Regex::new(r"《[^》]{1,40}》[：:]?\s*(?:“[^”]*”|「[^」]*」)?").unwrap(),
            bracket_re: Regex::new(r"【[^】]{1,20}】|〔[^〕]{1,20}〕").unwrap(),
            // 仅匹配显式多义项编号（如 1. / 2. / ① / ②），绝不误切分号
            explicit_sense_re: Regex::new(r"(?:^|\s)(?:[1-9]\d*[.．、]|[①②③④⑤⑥⑦⑧⑨⑩])\s*")
                .unwrap(),
            ws_re: Regex::new(r"\s+").unwrap(),
            redirect_re: Regex::new(
                r#"^(?:见|参见|同|亦作|也作|犹|即|通)[“"‘'《]?[^。；;]{1,16}[”"’'》]?[。.]?$"#,
            )
            .unwrap(),
            variant_tail_re: Regex::new(
                r#"(?:^|[。；;，,\s])(?:同|亦作|也作|犹言|参见|见)[“"「]?[^。；;，,]{2,12}[”"」]?[。.]?$"#,
            )
            .unwrap(),
        }
    }
}

fn is_cjk_char(c: char) -> bool {
    ('\u{4E00}'..='\u{9FFF}').contains(&c)
}

fn is_all_cjk(word: &str) -> bool {
    !word.is_empty() && word.chars().all(is_cjk_char)
}

fn normalize_ws(re: &Regex, text: &str) -> String {
    re.replace_all(text.trim(), " ").trim().to_string()
}

fn truncate_chars(s: &str, max_chars: usize) -> String {
    if max_chars == 0 {
        return String::new();
    }
    let mut out = String::new();
    for (idx, ch) in s.chars().enumerate() {
        if idx >= max_chars {
            break;
        }
        out.push(ch);
    }
    out
}

/// 判定一条释义是否只是空壳跳转（如 `见"某词"`、`同"某词"`）。
pub fn is_redirect_explanation(desc: &str) -> bool {
    let trimmed = desc.trim();
    if trimmed.is_empty() {
        return true;
    }
    if trimmed.chars().count() <= 16
        && (trimmed.starts_with("见“")
            || trimmed.starts_with("见\"")
            || trimmed.starts_with("同“")
            || trimmed.starts_with("同\"")
            || trimmed.starts_with("亦作“")
            || trimmed.starts_with("也作“")
            || trimmed.starts_with("参见"))
    {
        return true;
    }
    let stripped = trimmed
        .trim_start_matches(|c: char| c.is_ascii_digit() || c == '.' || c == '．' || c == '、')
        .trim();
    stripped.chars().count() <= 14
        && (stripped.starts_with("见“")
            || stripped.starts_with("见\"")
            || stripped.starts_with("同“")
            || stripped.starts_with("同\""))
}

/// 判定成语是否属于异体分身（如释义末尾附带 `同"进退维谷"` 或以 `犹言xxx` 开头且很短）。
fn is_variant_idiom(desc: &str, cleaners: &Cleaners) -> bool {
    let trimmed = desc.trim();
    if cleaners.variant_tail_re.is_match(trimmed) {
        return true;
    }
    if (trimmed.starts_with("犹言") || trimmed.starts_with("犹“"))
        && trimmed.chars().count() <= 24
    {
        return true;
    }
    false
}

/// 判定词条是否命中百科专名规则（聚焦前 45 字防止误伤正常释义中的顺带举例）。
pub fn matches_encyclopedia_pattern(desc: &str, patterns: &[String]) -> bool {
    let head = truncate_chars(desc, 45);
    patterns.iter().any(|p| !p.is_empty() && head.contains(p.as_str()))
}

/// 剥离成语开头常见的单字/双字训诂句（如 `尽极好；态仪态；妍美丽。容貌姿态美丽娇艳到极点。`）。
pub fn strip_gloss_sentences(word: &str, text: &str) -> String {
    let sentences: Vec<&str> = text
        .split('。')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .collect();
    if sentences.len() < 2 {
        return text.to_string();
    }

    let word_chars: Vec<char> = word.chars().collect();
    let is_substantive_prefix = |s: &str| {
        s.starts_with("形容")
            || s.starts_with("比喻")
            || s.starts_with("指")
            || s.starts_with("表示")
            || s.starts_with("常用来")
            || s.starts_with("原指")
            || s.starts_with("本指")
            || s.starts_with("谓")
            || s.starts_with("犹")
    };

    let mut idx = 0usize;
    while idx + 1 < sentences.len() {
        let s = sentences[idx];
        if is_substantive_prefix(s) {
            break;
        }

        let sub_parts: Vec<&str> = s
            .split(['；', ';'])
            .map(str::trim)
            .filter(|p| !p.is_empty())
            .collect();
        let avg_sub_len = if sub_parts.is_empty() {
            s.chars().count()
        } else {
            s.chars().count() / sub_parts.len()
        };

        let multi_gloss_clause = sub_parts.len() >= 2 && avg_sub_len <= 14;
        let starts_with_word_token = s
            .chars()
            .next()
            .map(|c| word_chars.contains(&c))
            .unwrap_or(false)
            && s.chars().count() <= 24;

        if multi_gloss_clause || starts_with_word_token {
            idx += 1;
        } else {
            break;
        }
    }

    sentences[idx..].join("。")
}

fn starts_with_sense_marker(s: &str) -> bool {
    let t = s.trim_start();
    t.starts_with("1.")
        || t.starts_with("1．")
        || t.starts_with("1、")
        || t.starts_with('①')
}

/// 清洗出纯净的核心白话释义（供展示与向量编码/「以词联想」共用）。
fn clean_core_explanation(
    word: &str,
    raw_desc: &str,
    is_idiom: bool,
    cfg: &TextCleanConfig,
    cleaners: &Cleaners,
) -> String {
    let mut text = normalize_ws(&cleaners.ws_re, raw_desc);
    if cfg.strip_citations {
        text = cleaners.bracket_re.replace_all(&text, " ").into_owned();
        text = cleaners.citation_re.replace_all(&text, " ").into_owned();
        text = normalize_ws(&cleaners.ws_re, &text);
    }

    if cfg.strip_gloss_prefix && is_idiom && !starts_with_sense_marker(&text) {
        text = strip_gloss_sentences(word, &text);
    }

    // 仅当存在显式编号多义项（1. 2. / ① ②）时才按 max_senses 截取，不再误切分号！
    if cfg.max_senses > 0 && cleaners.explicit_sense_re.is_match(&text) {
        let marked = cleaners.explicit_sense_re.replace_all(&text, "\n").into_owned();
        let senses: Vec<&str> = marked
            .split('\n')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .take(cfg.max_senses)
            .collect();
        if !senses.is_empty() {
            text = senses.join("；");
        }
    }

    truncate_chars(text.trim_matches(|c| c == '；' || c == ';' || c == ' '), cfg.max_encode_chars)
}

/// 生成供向量模型编码的语义文本，同时返回剥离后的 `core_desc`。
fn build_core_and_encode_text(
    word: &str,
    raw_desc: &str,
    is_idiom: bool,
    cfg: &TextCleanConfig,
    cleaners: &Cleaners,
) -> (String, String) {
    let core = clean_core_explanation(word, raw_desc, is_idiom, cfg, cleaners);
    let encode_text = if core.is_empty() {
        String::new()
    } else if cfg.include_word_in_encode {
        format!("{word}：{core}")
    } else {
        core.clone()
    };
    (core, encode_text)
}

/// 解析 jieba `dict.txt`（格式：`词语 词频 [词性]`）。
fn load_jieba_dict(path: &Path) -> Result<HashMap<String, JiebaEntry>> {
    let file =
        File::open(path).with_context(|| format!("打开 jieba 词典失败: {}", path.display()))?;
    let reader = BufReader::new(file);
    let mut map = HashMap::with_capacity(360_000);

    for line in reader.lines() {
        let line = line?;
        let mut parts = line.split_whitespace();
        let Some(word) = parts.next() else { continue };
        let freq = parts
            .next()
            .and_then(|s| s.parse::<u64>().ok())
            .unwrap_or(1);
        let pos = parts.next().unwrap_or("x").to_string();

        map.entry(word.to_string())
            .and_modify(|e: &mut JiebaEntry| {
                if freq > e.freq {
                    e.freq = freq;
                    e.pos = pos.clone();
                }
            })
            .or_insert(JiebaEntry { freq, pos });
    }
    Ok(map)
}

/// 从 jieba 高频词构建现代常用汉字集（过滤莐藸/封豨等生僻字）。
fn build_common_char_set(jieba_map: &HashMap<String, JiebaEntry>, top_n: usize) -> HashSet<char> {
    let mut char_freq: HashMap<char, u64> = HashMap::with_capacity(8000);
    for (word, entry) in jieba_map {
        for ch in word.chars() {
            if is_cjk_char(ch) {
                *char_freq.entry(ch).or_default() += entry.freq;
            }
        }
    }
    let mut sorted: Vec<(char, u64)> = char_freq.into_iter().collect();
    sorted.sort_by(|a, b| b.1.cmp(&a.1));
    sorted.into_iter().take(top_n).map(|(c, _)| c).collect()
}

/// 读取语料并按 `FilterConfig` 执行可开关的四级过滤漏斗与古风词捞回。
pub fn load_and_filter_corpus(
    corpus_dir: &Path,
    cfg: &FilterConfig,
) -> Result<(Vec<CorpusEntry>, FilterAuditReport)> {
    let cleaners = Cleaners::new();
    let mut report = FilterAuditReport {
        config_name: cfg.name.clone(),
        ..Default::default()
    };

    let jieba_path = corpus_dir.join("jieba_dict.txt");
    let jieba_map = if jieba_path.exists() {
        load_jieba_dict(&jieba_path)?
    } else if (cfg.jieba_align.enabled && cfg.jieba_align.require_in_jieba)
        || cfg.literary_rescue.enabled
    {
        anyhow::bail!(
            "启用了 jieba_align 或 literary_rescue，但未找到 {}",
            jieba_path.display()
        );
    } else {
        HashMap::new()
    };

    let common_chars = if cfg.literary_rescue.enabled && cfg.literary_rescue.require_common_chars {
        build_common_char_set(&jieba_map, cfg.literary_rescue.common_char_top_n)
    } else {
        HashSet::new()
    };

    let mut entries: Vec<CorpusEntry> = Vec::new();
    let mut seen_words: HashSet<String> = HashSet::new();

    // ---------------- L1：成语库 ----------------
    if cfg.idiom.enabled {
        let idiom_path = corpus_dir.join("idiom.json");
        let file = File::open(&idiom_path)
            .with_context(|| format!("打开成语文件失败: {}", idiom_path.display()))?;
        let raw_idioms: Vec<RawIdiom> = serde_json::from_reader(BufReader::new(file))
            .with_context(|| format!("解析成语 JSON 失败: {}", idiom_path.display()))?;
        report.raw_idioms = raw_idioms.len();

        for item in raw_idioms {
            let word = item.word.trim().to_string();
            let char_len = word.chars().count();
            if word.is_empty() || char_len < cfg.idiom.min_len || char_len > cfg.idiom.max_len {
                report.idiom_dropped_len += 1;
                continue;
            }
            if !seen_words.insert(word.clone()) {
                continue;
            }
            let desc = normalize_ws(&cleaners.ws_re, &item.explanation);
            if cfg.idiom.drop_redirect
                && (is_redirect_explanation(&desc) || cleaners.redirect_re.is_match(&desc))
            {
                report.idiom_dropped_redirect += 1;
                continue;
            }
            if cfg.idiom.drop_variant && is_variant_idiom(&desc, &cleaners) {
                report.idiom_dropped_variant += 1;
                if report.sample_dropped_variants.len() < 12
                    && report.idiom_dropped_variant % 150 == 1
                {
                    report.sample_dropped_variants.push(word);
                }
                continue;
            }
            if desc.chars().count() < cfg.idiom.min_desc_len {
                report.idiom_dropped_short_desc += 1;
                continue;
            }

            let freq = jieba_map
                .get(&word)
                .map(|j| j.freq)
                .unwrap_or(cfg.idiom.unseen_freq);
            let (core_desc, encode_text) =
                build_core_and_encode_text(&word, &desc, true, &cfg.text_clean, &cleaners);
            if encode_text.is_empty() {
                report.idiom_dropped_short_desc += 1;
                continue;
            }

            if report.sample_kept_idioms.len() < 12 && entries.len() % 500 == 0 {
                report.sample_kept_idioms.push(word.clone());
            }

            let pinyin = normalize_ws(&cleaners.ws_re, &item.pinyin);
            let raw_deriv = normalize_ws(&cleaners.ws_re, &item.derivation);
            let derivation = if raw_deriv.is_empty() || raw_deriv == "无" {
                String::new()
            } else {
                truncate_chars(&raw_deriv, 120)
            };

            entries.push(CorpusEntry {
                word,
                source: EntrySource::Idiom,
                pos: "i".to_string(),
                freq,
                char_len,
                pinyin,
                derivation,
                display_desc: truncate_chars(&desc, 160),
                core_desc,
                encode_text,
            });
            report.kept_idioms += 1;
        }
    }

    // ---------------- L2 & L3：词语库 + 古风捞回 ----------------
    if cfg.ci_rules.enabled {
        let ci_path = corpus_dir.join("ci.json");
        let file = File::open(&ci_path)
            .with_context(|| format!("打开词语文件失败: {}", ci_path.display()))?;
        let raw_ci: Vec<RawCi> = serde_json::from_reader(BufReader::new(file))
            .with_context(|| format!("解析词语 JSON 失败: {}", ci_path.display()))?;
        report.raw_ci = raw_ci.len();

        let excluded_pos = cfg.excluded_pos_set();
        let mut ci_candidates: Vec<CorpusEntry> = Vec::new();
        let mut rescued_candidates: Vec<CorpusEntry> = Vec::new();
        let mut seen_ci: HashSet<String> = HashSet::new();

        for item in raw_ci {
            let word = item.ci.trim().to_string();
            if word.is_empty() || seen_words.contains(&word) || !seen_ci.insert(word.clone()) {
                report.ci_dropped_dup_idiom += 1;
                continue;
            }

            let char_len = word.chars().count();
            if char_len < cfg.ci_rules.min_len || char_len > cfg.ci_rules.max_len {
                report.ci_dropped_len += 1;
                continue;
            }
            if cfg.ci_rules.cjk_only && !is_all_cjk(&word) {
                report.ci_dropped_non_cjk += 1;
                continue;
            }

            let desc = normalize_ws(&cleaners.ws_re, &item.explanation);
            if cfg.ci_rules.drop_redirect
                && (is_redirect_explanation(&desc) || cleaners.redirect_re.is_match(&desc))
            {
                report.ci_dropped_redirect += 1;
                continue;
            }
            if desc.chars().count() < cfg.ci_rules.min_desc_len {
                report.ci_dropped_short_desc += 1;
                continue;
            }
            if cfg.ci_rules.drop_encyclopedia
                && matches_encyclopedia_pattern(&desc, &cfg.ci_rules.encyclopedia_patterns)
            {
                report.ci_dropped_encyclopedia += 1;
                if report.sample_dropped_encyclopedia.len() < 10
                    && report.ci_dropped_encyclopedia % 200 == 1
                {
                    report.sample_dropped_encyclopedia.push(word);
                }
                continue;
            }

            let mut rescued = false;
            let (pos, freq) = if cfg.jieba_align.enabled {
                match jieba_map.get(&word) {
                    Some(j) => {
                        if excluded_pos.contains(j.pos.as_str()) {
                            report.ci_dropped_excluded_pos += 1;
                            if report.sample_dropped_jieba_or_freq.len() < 10
                                && report.ci_dropped_excluded_pos % 500 == 1
                            {
                                report
                                    .sample_dropped_jieba_or_freq
                                    .push(format!("{}({})", word, j.pos));
                            }
                            continue;
                        }
                        let threshold = if j.pos == "n" {
                            cfg.jieba_align.min_freq_noun
                        } else {
                            cfg.jieba_align.min_freq_default
                        };
                        if j.freq < threshold {
                            if can_literary_rescue(&word, &desc, &common_chars, cfg) {
                                rescued = true;
                                (j.pos.clone(), j.freq)
                            } else {
                                report.ci_dropped_low_freq += 1;
                                if report.sample_dropped_jieba_or_freq.len() < 10
                                    && report.ci_dropped_low_freq % 1200 == 1
                                {
                                    report
                                        .sample_dropped_jieba_or_freq
                                        .push(format!("{}({}:{})", word, j.pos, j.freq));
                                }
                                continue;
                            }
                        } else {
                            (j.pos.clone(), j.freq)
                        }
                    }
                    None => {
                        if cfg.jieba_align.require_in_jieba {
                            if can_literary_rescue(&word, &desc, &common_chars, cfg) {
                                rescued = true;
                                ("lit".to_string(), cfg.idiom.unseen_freq)
                            } else {
                                report.ci_dropped_missing_jieba += 1;
                                if report.sample_dropped_jieba_or_freq.len() < 10
                                    && report.ci_dropped_missing_jieba % 5000 == 1
                                {
                                    report.sample_dropped_jieba_or_freq.push(word);
                                }
                                continue;
                            }
                        } else {
                            ("u".to_string(), 1)
                        }
                    }
                }
            } else if let Some(j) = jieba_map.get(&word) {
                (j.pos.clone(), j.freq)
            } else {
                ("u".to_string(), 1)
            };

            let (core_desc, encode_text) =
                build_core_and_encode_text(&word, &desc, false, &cfg.text_clean, &cleaners);
            if encode_text.is_empty() {
                report.ci_dropped_short_desc += 1;
                continue;
            }

            let entry = CorpusEntry {
                word,
                source: EntrySource::Ci,
                pos,
                freq,
                char_len,
                pinyin: String::new(),
                derivation: String::new(),
                display_desc: truncate_chars(&desc, 160),
                core_desc,
                encode_text,
            };

            if rescued {
                rescued_candidates.push(entry);
            } else {
                ci_candidates.push(entry);
            }
        }

        if cfg.jieba_align.enabled {
            ci_candidates.sort_by(|a, b| b.freq.cmp(&a.freq).then_with(|| a.word.cmp(&b.word)));
        }
        if let Some(cap) = cfg.jieba_align.max_ci_count {
            if ci_candidates.len() > cap {
                report.ci_dropped_cap = ci_candidates.len() - cap;
                ci_candidates.truncate(cap);
            }
        }

        if !rescued_candidates.is_empty() {
            rescued_candidates
                .sort_by(|a, b| b.freq.cmp(&a.freq).then_with(|| a.word.cmp(&b.word)));
            if let Some(max_r) = cfg.literary_rescue.max_rescued {
                if rescued_candidates.len() > max_r {
                    rescued_candidates.truncate(max_r);
                }
            }
            report.ci_rescued_literary = rescued_candidates.len();
            let r_step = (rescued_candidates.len() / 12).max(1);
            for (i, r) in rescued_candidates.iter().enumerate() {
                if i % r_step == 0 && report.sample_rescued_literary.len() < 12 {
                    report
                        .sample_rescued_literary
                        .push(format!("{}({}:{})", r.word, r.pos, r.freq));
                }
            }
            ci_candidates.extend(rescued_candidates);
        }

        report.kept_ci = ci_candidates.len();
        let step = (ci_candidates.len() / 12).max(1);
        for (i, c) in ci_candidates.iter().enumerate() {
            if i % step == 0 && report.sample_kept_ci.len() < 12 {
                report
                    .sample_kept_ci
                    .push(format!("{}({}:{})", c.word, c.pos, c.freq));
            }
        }
        entries.extend(ci_candidates);
    }

    // 统计最终分布
    let mut pos_counts: HashMap<String, usize> = HashMap::new();
    let mut len_counts: HashMap<usize, usize> = HashMap::new();
    for e in &entries {
        *pos_counts.entry(e.pos.clone()).or_default() += 1;
        *len_counts.entry(e.char_len).or_default() += 1;
    }

    let mut pos_dist: Vec<(String, usize)> = pos_counts.into_iter().collect();
    pos_dist.sort_by(|a, b| b.1.cmp(&a.1));
    report.pos_distribution = pos_dist;

    let mut len_dist: Vec<(usize, usize)> = len_counts.into_iter().collect();
    len_dist.sort_by_key(|(l, _)| *l);
    report.char_len_distribution = len_dist;

    Ok((entries, report))
}

fn can_literary_rescue(
    word: &str,
    desc: &str,
    common_chars: &HashSet<char>,
    cfg: &FilterConfig,
) -> bool {
    if !cfg.literary_rescue.enabled {
        return false;
    }
    if cfg.literary_rescue.require_common_chars && !word.chars().all(|c| common_chars.contains(&c))
    {
        return false;
    }
    let head = truncate_chars(desc, 80);
    cfg.literary_rescue
        .rescue_markers
        .iter()
        .any(|m| !m.is_empty() && head.contains(m.as_str()))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_gloss_strip_and_semicolon_fix() {
        let cleaners = Cleaners::new();
        let raw = "尽极好；态仪态；妍美丽。容貌姿态美丽娇艳到极点。";
        let cfg = TextCleanConfig {
            strip_citations: true,
            strip_gloss_prefix: true,
            max_senses: 2,
            max_encode_chars: 140,
            include_word_in_encode: false,
        };
        let (core, encode) = build_core_and_encode_text("尽态极妍", raw, true, &cfg, &cleaners);
        assert_eq!(core, "容貌姿态美丽娇艳到极点");
        assert_eq!(encode, "容貌姿态美丽娇艳到极点");

        // 词语的第 1 义项绝不能被短分号误判为训诂而删掉
        let ci_raw = "1.鲜明;美丽;好看。 2.精彩，出色。 3.喻通达情理。";
        let (ci_core, _) = build_core_and_encode_text("漂亮", ci_raw, false, &cfg, &cleaners);
        assert!(ci_core.contains("鲜明;美丽;好看"), "第一义项被误删: {ci_core}");
    }

    #[test]
    fn test_variant_idiom_detection() {
        let cleaners = Cleaners::new();
        assert!(is_variant_idiom(
            "无论是进还是退，都是处在困境之中。形容进退两难。同进退维谷”。",
            &cleaners
        ));
        assert!(is_variant_idiom("极言状态之多。同千态万状”。", &cleaners));
        assert!(is_variant_idiom("犹言心狠手辣。", &cleaners));
        assert!(!is_variant_idiom(
            "不管是前进还是后退，都处在十分困难的境地。",
            &cleaners
        ));
    }

    #[test]
    fn test_literary_rescue_and_nr_fix() {
        let dir = std::env::temp_dir().join(format!("mewse_rdict_v2_test_{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        std::fs::write(
            dir.join("idiom.json"),
            r#"[
                {"word": "尽态极妍", "explanation": "尽极好；态仪态；妍美丽。容貌姿态美丽娇艳到极点。"},
                {"word": "千状万态", "explanation": "极言状态之多。同千态万状”。"}
            ]"#,
        )
        .unwrap();

        std::fs::write(
            dir.join("ci.json"),
            r#"[
                {"ci": "萧瑟", "explanation": "形容风吹树木的声音，也形容环境冷清凄凉。"},
                {"ci": "清辉", "explanation": "清朗的月光与光辉。"},
                {"ci": "莐藸", "explanation": "形容某种植物。"},
                {"ci": "古县名", "explanation": "古县名，在今某省。"}
            ]"#,
        )
        .unwrap();

        std::fs::write(
            dir.join("jieba_dict.txt"),
            "萧瑟 47 nr\n清 500 a\n辉 300 n\n",
        )
        .unwrap();

        let cfg = FilterConfig::default();
        let (entries, report) = load_and_filter_corpus(&dir, &cfg).unwrap();
        let words: HashSet<&str> = entries.iter().map(|e| e.word.as_str()).collect();

        assert_eq!(report.idiom_dropped_variant, 1);
        assert!(words.contains("尽态极妍"));
        assert!(!words.contains("千状万态"));
        assert!(words.contains("萧瑟"));
        assert!(words.contains("清辉"));
        assert!(!words.contains("莐藸"));
        assert!(!words.contains("古县名"));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
