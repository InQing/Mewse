//! `MWRDIDX3` 语义词典索引解析、双轨检索（精确释义 + 语义联想）与 MMR 多样性重排。

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::Read;
use std::path::Path;
use std::time::Instant;

use rayon::prelude::*;
use serde::Deserialize;

use crate::error::{io_err, MewseError, Result};
use crate::semantic::encoder::{BgeEncoder, EMBEDDING_DIM};
use crate::semantic::types::{SemanticSearchResult, SemanticWordEntry};

/// 索引文件魔数（v3：携带拼音与出处）。
pub const INDEX_MAGIC: &[u8; 8] = b"MWRDIDX3";
const HEADER_FIXED_BYTES: usize = 24;

/// 固定优选检索参数（经 v2 消融实验验证）。
const MIN_VEC_SCORE: f32 = 0.50;
const HYBRID_LEXICAL_WEIGHT: f32 = 0.06;
const FREQ_BOOST_WEIGHT: f32 = 0.04;
const MMR_LAMBDA: f32 = 0.85;
const CHAR_OVERLAP_PENALTY: f32 = 0.10;
const MAX_SHARED_CHARS: usize = 2;

/// 词条来源类别。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IndexSource {
    Idiom,
    Ci,
}

impl IndexSource {
    fn kind_str(self) -> &'static str {
        match self {
            Self::Idiom => "idiom",
            Self::Ci => "word",
        }
    }
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct IndexEntryMeta {
    pub word: String,
    pub source: IndexSource,
    #[serde(default)]
    pub freq: u64,
    #[serde(default)]
    pub pinyin: String,
    #[serde(default)]
    pub derivation: String,
    pub display_desc: String,
    #[serde(default)]
    pub core_desc: String,
}

impl IndexEntryMeta {
    fn to_word_entry(&self) -> SemanticWordEntry {
        SemanticWordEntry {
            word: self.word.clone(),
            kind: self.source.kind_str().to_string(),
            pinyin: self.pinyin.clone(),
            explanation: self.display_desc.clone(),
            derivation: self.derivation.clone(),
        }
    }
}

#[derive(Debug, Clone)]
struct Candidate {
    idx: usize,
    final_score: f32,
}

/// 轻量校验索引头部，返回索引声明的词条总数；不触发全量词典与模型加载。
pub fn inspect_index_header(path: &Path) -> Result<usize> {
    let mut file = File::open(path).map_err(|e| io_err("打开织意寻词索引失败", &e))?;
    let meta = file
        .metadata()
        .map_err(|e| io_err("读取索引文件信息失败", &e))?;
    let file_len = meta.len() as usize;
    if file_len < HEADER_FIXED_BYTES {
        return Err(MewseError::internal_io("索引文件过小，可能已损坏"));
    }

    let mut hdr = [0u8; HEADER_FIXED_BYTES];
    file.read_exact(&mut hdr)
        .map_err(|e| io_err("读取索引文件头失败", &e))?;

    if &hdr[0..8] != INDEX_MAGIC {
        return Err(MewseError::internal_io(
            "索引文件版本不匹配（需要 MWRDIDX3 格式）",
        ));
    }

    let dim = read_u32_le(&hdr, 8)? as usize;
    let count = read_u32_le(&hdr, 12)? as usize;
    let config_len = read_u32_le(&hdr, 16)? as usize;
    let meta_len = read_u32_le(&hdr, 20)? as usize;

    if dim != EMBEDDING_DIM {
        return Err(MewseError::internal_io(format!(
            "索引向量维度不匹配：期望 {EMBEDDING_DIM}，实际 {dim}"
        )));
    }

    let vec_bytes = count
        .checked_mul(4 + dim)
        .ok_or_else(|| MewseError::internal_io("索引条目数量溢出"))?;
    let expected_len = HEADER_FIXED_BYTES
        .checked_add(config_len)
        .and_then(|v| v.checked_add(meta_len))
        .and_then(|v| v.checked_add(vec_bytes))
        .ok_or_else(|| MewseError::internal_io("索引头长度计算溢出"))?;

    if file_len < expected_len {
        return Err(MewseError::internal_io(format!(
            "索引文件不完整：实际 {file_len} 字节，预期至少 {expected_len} 字节"
        )));
    }

    Ok(count)
}

/// 纯安全加载的只读 `MWRDIDX3` 语义检索索引。
pub struct SemanticIndex {
    entries: Vec<IndexEntryMeta>,
    word_to_idx: HashMap<String, usize>,
    scales: Vec<f32>,
    vectors: Vec<i8>,
    idiom_count: usize,
    word_count: usize,
}

impl SemanticIndex {
    /// 从磁盘一次性加载并解析 `MWRDIDX3` 索引文件。
    pub fn load(path: &Path) -> Result<Self> {
        let bytes = std::fs::read(path).map_err(|e| io_err("读取织意寻词索引失败", &e))?;
        Self::from_bytes(&bytes)
    }

    /// 从完整字节切片解析 `MWRDIDX3` 索引（亦供单元测试使用）。
    pub(crate) fn from_bytes(bytes: &[u8]) -> Result<Self> {
        if bytes.len() < HEADER_FIXED_BYTES {
            return Err(MewseError::internal_io("索引文件过小，可能已损坏"));
        }
        if &bytes[0..8] != INDEX_MAGIC {
            return Err(MewseError::internal_io(
                "索引文件版本不匹配（需要 MWRDIDX3 格式）",
            ));
        }

        let dim = read_u32_le(bytes, 8)? as usize;
        let count = read_u32_le(bytes, 12)? as usize;
        let config_len = read_u32_le(bytes, 16)? as usize;
        let meta_len = read_u32_le(bytes, 20)? as usize;

        if dim != EMBEDDING_DIM {
            return Err(MewseError::internal_io(format!(
                "索引向量维度不匹配：期望 {EMBEDDING_DIM}，实际 {dim}"
            )));
        }

        let cfg_start = HEADER_FIXED_BYTES;
        let cfg_end = cfg_start
            .checked_add(config_len)
            .ok_or_else(|| MewseError::internal_io("索引配置偏移溢出"))?;
        let meta_end = cfg_end
            .checked_add(meta_len)
            .ok_or_else(|| MewseError::internal_io("索引元数据偏移溢出"))?;
        let scales_bytes = count
            .checked_mul(4)
            .ok_or_else(|| MewseError::internal_io("索引尺度区长度溢出"))?;
        let vec_bytes = count
            .checked_mul(EMBEDDING_DIM)
            .ok_or_else(|| MewseError::internal_io("索引向量区长度溢出"))?;
        let vectors_offset = meta_end
            .checked_add(scales_bytes)
            .ok_or_else(|| MewseError::internal_io("索引向量偏移溢出"))?;
        let expected_len = vectors_offset
            .checked_add(vec_bytes)
            .ok_or_else(|| MewseError::internal_io("索引总长度溢出"))?;

        if bytes.len() < expected_len {
            return Err(MewseError::internal_io(format!(
                "索引文件不完整：实际 {} 字节，预期至少 {} 字节",
                bytes.len(),
                expected_len
            )));
        }

        let entries: Vec<IndexEntryMeta> = serde_json::from_slice(&bytes[cfg_end..meta_end])
            .map_err(|e| MewseError::internal_io(format!("解析词条元数据失败：{e}")))?;
        if entries.len() != count {
            return Err(MewseError::internal_io(format!(
                "索引词条数与头信息不一致：头声明 {count}，实际 {}",
                entries.len()
            )));
        }

        let mut scales = Vec::with_capacity(count);
        for i in 0..count {
            let off = meta_end + i * 4;
            let raw: [u8; 4] = bytes[off..off + 4]
                .try_into()
                .map_err(|_| MewseError::internal_io("读取向量缩放因子越界"))?;
            scales.push(f32::from_le_bytes(raw));
        }

        let mut vectors = Vec::with_capacity(vec_bytes);
        for &b in &bytes[vectors_offset..expected_len] {
            vectors.push(b as i8);
        }

        let mut word_to_idx = HashMap::with_capacity(entries.len());
        let mut idiom_count = 0usize;
        let mut word_count = 0usize;
        for (idx, e) in entries.iter().enumerate() {
            word_to_idx.entry(e.word.clone()).or_insert(idx);
            match e.source {
                IndexSource::Idiom => idiom_count += 1,
                IndexSource::Ci => word_count += 1,
            }
        }

        Ok(Self {
            entries,
            word_to_idx,
            scales,
            vectors,
            idiom_count,
            word_count,
        })
    }

    pub fn entry_count(&self) -> usize {
        self.entries.len()
    }

    pub fn idiom_count(&self) -> usize {
        self.idiom_count
    }

    pub fn word_count(&self) -> usize {
        self.word_count
    }

    pub(crate) fn lookup_word(&self, word: &str) -> Option<&IndexEntryMeta> {
        self.word_to_idx.get(word).map(|&idx| &self.entries[idx])
    }

    #[inline]
    fn get_vec(&self, idx: usize) -> &[i8] {
        let start = idx * EMBEDDING_DIM;
        &self.vectors[start..start + EMBEDDING_DIM]
    }

    #[inline]
    fn dot_f32_sq8(&self, query_vec: &[f32; EMBEDDING_DIM], idx: usize) -> f32 {
        let vec = self.get_vec(idx);
        let mut acc = 0.0f32;
        for i in 0..EMBEDDING_DIM {
            acc += query_vec[i] * (vec[i] as f32);
        }
        acc * self.scales[idx]
    }

    #[inline]
    fn sq8_cosine(&self, idx_a: usize, idx_b: usize) -> f32 {
        let va = self.get_vec(idx_a);
        let vb = self.get_vec(idx_b);
        let mut dot = 0i32;
        for i in 0..EMBEDDING_DIM {
            dot += (va[i] as i32) * (vb[i] as i32);
        }
        (dot as f32) * self.scales[idx_a] * self.scales[idx_b]
    }

    /// 双轨路由检索：
    /// - 输入精确命中词库时：顶部返回释义卡片，并以核心释义单次编码展开联想（排除自身）；
    /// - 未精确命中时：直接以查询文本按语义检索，分别返回成语与词语两个分组结果。
    pub fn search_grouped(
        &self,
        query: &str,
        encoder: &BgeEncoder,
        per_group: usize,
    ) -> Result<SemanticSearchResult> {
        let started = Instant::now();
        let trimmed = query.trim();
        if trimmed.is_empty() {
            return Ok(SemanticSearchResult {
                query: String::new(),
                exact_match: None,
                idioms: Vec::new(),
                words: Vec::new(),
                elapsed_ms: 0,
            });
        }

        let (effective_query, exact_match, exclude_word, lex_weight) =
            if let Some(entry) = self.lookup_word(trimmed) {
                let semantic_desc = if entry.core_desc.is_empty() {
                    entry.display_desc.as_str()
                } else {
                    entry.core_desc.as_str()
                };
                (
                    semantic_desc.to_string(),
                    Some(entry.to_word_entry()),
                    Some(entry.word.as_str()),
                    0.0_f32,
                )
            } else {
                (trimmed.to_string(), None, None, HYBRID_LEXICAL_WEIGHT)
            };

        let qv = encoder.encode_query(&effective_query, true)?;
        let mut result = self.search_grouped_with_vec(
            trimmed,
            &effective_query,
            &qv,
            exact_match,
            exclude_word,
            lex_weight,
            per_group,
        );
        result.elapsed_ms = started.elapsed().as_millis() as u64;
        Ok(result)
    }

    #[allow(clippy::too_many_arguments)]
    pub(crate) fn search_grouped_with_vec(
        &self,
        original_query: &str,
        effective_query: &str,
        query_vec: &[f32; EMBEDDING_DIM],
        exact_match: Option<SemanticWordEntry>,
        exclude_word: Option<&str>,
        lex_weight: f32,
        per_group: usize,
    ) -> SemanticSearchResult {
        let clamped = per_group.clamp(1, 20);
        let idioms = self.search_single_source(
            effective_query,
            query_vec,
            IndexSource::Idiom,
            lex_weight,
            exclude_word,
            clamped,
        );
        let words = self.search_single_source(
            effective_query,
            query_vec,
            IndexSource::Ci,
            lex_weight,
            exclude_word,
            clamped,
        );
        SemanticSearchResult {
            query: original_query.to_string(),
            exact_match,
            idioms,
            words,
            elapsed_ms: 0,
        }
    }

    fn search_single_source(
        &self,
        query_text: &str,
        query_vec: &[f32; EMBEDDING_DIM],
        source: IndexSource,
        lex_weight: f32,
        exclude_word: Option<&str>,
        limit: usize,
    ) -> Vec<SemanticWordEntry> {
        let mut scored: Vec<(usize, f32)> = self
            .entries
            .par_iter()
            .enumerate()
            .filter(|(_, e)| {
                if e.source != source {
                    return false;
                }
                if let Some(excl) = exclude_word {
                    if e.word == excl {
                        return false;
                    }
                }
                true
            })
            .filter_map(|(idx, _)| {
                let sim = self.dot_f32_sq8(query_vec, idx);
                if sim < MIN_VEC_SCORE {
                    None
                } else {
                    Some((idx, sim))
                }
            })
            .collect();

        if scored.is_empty() {
            return Vec::new();
        }

        let rerank_pool = (limit * 8).clamp(60, 100).min(scored.len());
        if scored.len() > rerank_pool {
            scored.select_nth_unstable_by(rerank_pool, |a, b| b.1.total_cmp(&a.1));
            scored.truncate(rerank_pool);
        }

        let query_bigrams = if lex_weight > 0.0 {
            extract_content_bigrams(query_text)
        } else {
            HashSet::new()
        };

        let mut candidates: Vec<Candidate> = scored
            .into_iter()
            .map(|(idx, vec_score)| {
                let entry = &self.entries[idx];
                let lex_score = if lex_weight > 0.0 && !query_bigrams.is_empty() {
                    let target_desc = if entry.core_desc.is_empty() {
                        &entry.display_desc
                    } else {
                        &entry.core_desc
                    };
                    lexical_overlap_score(&query_bigrams, &entry.word, target_desc)
                } else {
                    0.0
                };
                let freq_score = ((entry.freq as f32).ln_1p() / 12.0).min(1.0);
                let final_score =
                    vec_score + lex_weight * lex_score + FREQ_BOOST_WEIGHT * freq_score;
                Candidate { idx, final_score }
            })
            .collect();

        candidates.sort_by(|a, b| b.final_score.total_cmp(&a.final_score));

        let mmr_pool_len = (limit * 4).clamp(40, 60).min(candidates.len());
        candidates.truncate(mmr_pool_len);
        let chosen = self.select_diverse_mmr(candidates, limit);

        chosen
            .into_iter()
            .map(|c| self.entries[c.idx].to_word_entry())
            .collect()
    }

    fn select_diverse_mmr(&self, mut pool: Vec<Candidate>, limit: usize) -> Vec<Candidate> {
        let mut chosen: Vec<Candidate> = Vec::with_capacity(limit.min(pool.len()));
        if pool.is_empty() {
            return chosen;
        }
        chosen.push(pool.remove(0));

        while chosen.len() < limit && !pool.is_empty() {
            let mut best_pos = 0usize;
            let mut best_mmr = f32::NEG_INFINITY;

            for (pos, cand) in pool.iter().enumerate() {
                let cand_word = &self.entries[cand.idx].word;
                let mut max_shared = 0usize;
                let mut max_sim = f32::NEG_INFINITY;

                for sel in &chosen {
                    let sel_word = &self.entries[sel.idx].word;
                    let shared = count_shared_cjk_chars(cand_word, sel_word);
                    if shared > max_shared {
                        max_shared = shared;
                    }
                    let sim = self.sq8_cosine(cand.idx, sel.idx);
                    if sim > max_sim {
                        max_sim = sim;
                    }
                }

                let char_penalty = if max_shared >= MAX_SHARED_CHARS {
                    CHAR_OVERLAP_PENALTY
                } else {
                    0.0
                };
                let redundancy = if max_sim.is_finite() { max_sim } else { 0.0 };
                let mmr =
                    MMR_LAMBDA * cand.final_score - (1.0 - MMR_LAMBDA) * redundancy - char_penalty;

                if mmr > best_mmr {
                    best_mmr = mmr;
                    best_pos = pos;
                }
            }

            chosen.push(pool.remove(best_pos));
        }

        chosen
    }
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Result<u32> {
    let slice: [u8; 4] = bytes
        .get(offset..offset + 4)
        .and_then(|s| s.try_into().ok())
        .ok_or_else(|| MewseError::internal_io("读取索引整数头越界"))?;
    Ok(u32::from_le_bytes(slice))
}

fn count_shared_cjk_chars(a: &str, b: &str) -> usize {
    let seen: HashSet<char> = a.chars().collect();
    let mut b_unique: HashSet<char> = HashSet::new();
    for ch in b.chars() {
        if seen.contains(&ch) {
            b_unique.insert(ch);
        }
    }
    b_unique.len()
}

fn is_stop_char(c: char) -> bool {
    matches!(
        c,
        '的' | '了'
            | '着'
            | '过'
            | '得'
            | '地'
            | '很'
            | '非'
            | '常'
            | '特'
            | '别'
            | '十'
            | '分'
            | '极'
            | '其'
            | '形'
            | '容'
            | '比'
            | '喻'
            | '指'
            | '表'
            | '示'
            | '一'
            | '种'
            | '样'
            | '子'
            | '时'
            | '候'
            | '人'
            | '来'
            | '去'
    )
}

fn extract_content_bigrams(text: &str) -> HashSet<(char, char)> {
    let chars: Vec<char> = text
        .chars()
        .filter(|c| ('\u{4E00}'..='\u{9FFF}').contains(c) && !is_stop_char(*c))
        .collect();
    let mut set = HashSet::new();
    for w in chars.windows(2) {
        set.insert((w[0], w[1]));
    }
    set
}

fn lexical_overlap_score(query_bigrams: &HashSet<(char, char)>, word: &str, desc: &str) -> f32 {
    if query_bigrams.is_empty() {
        return 0.0;
    }
    let combined = format!("{word} {desc}");
    let target_chars: Vec<char> = combined
        .chars()
        .filter(|c| ('\u{4E00}'..='\u{9FFF}').contains(c))
        .collect();
    let mut target_bigrams = HashSet::new();
    for w in target_chars.windows(2) {
        target_bigrams.insert((w[0], w[1]));
    }
    let hits = query_bigrams
        .iter()
        .filter(|bg| target_bigrams.contains(bg))
        .count();
    (hits as f32) / (query_bigrams.len() as f32)
}
