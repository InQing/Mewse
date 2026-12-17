//! 紧凑二进制索引（mmap 零拷贝只读映射）、双轨路由与 MMR 多样性重排检索引擎（v2）。

use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::io::{BufWriter, Write};
use std::path::Path;

use anyhow::{Context, Result};
use memmap2::Mmap;
use rayon::prelude::*;

use crate::cache::{dot_f32_sq8, QuantizedVec};
use crate::config::{FilterConfig, RankingConfig};
use crate::corpus::{CorpusEntry, EntrySource};
use crate::model::{BgeEncoder, EMBEDDING_DIM};

const INDEX_MAGIC: &[u8; 8] = b"MWRDIDX3";
const HEADER_FIXED_BYTES: usize = 24;

/// 运行期检索过滤条件。
#[derive(Debug, Clone, Default)]
pub struct SearchFilter {
    pub char_len: Option<usize>,
    pub source: Option<EntrySource>,
    pub pos: Option<String>,
}

/// 当触发「以词联想」时记录基准词及翻译后的核心释义。
#[derive(Debug, Clone)]
pub struct ExpandedSource {
    pub word: String,
    pub core_desc: String,
    #[allow(dead_code)]
    pub display_desc: String,
}

/// 完整检索响应（含是否走了「以词联想」扩展路由）。
#[derive(Debug, Clone)]
pub struct SearchResponse {
    pub expanded_from: Option<ExpandedSource>,
    pub hits: Vec<SearchHit>,
}

/// 单条检索结果及各子项得分明细。
#[derive(Debug, Clone)]
pub struct SearchHit {
    pub word: String,
    pub source: EntrySource,
    pub pos: String,
    pub freq: u64,
    pub char_len: usize,
    pub display_desc: String,
    pub final_score: f32,
    pub vec_score: f32,
    pub lex_score: f32,
    pub freq_score: f32,
}

#[derive(Debug, Clone)]
struct Candidate {
    idx: usize,
    final_score: f32,
    vec_score: f32,
    lex_score: f32,
    freq_score: f32,
}

/// 只读 mmap 反向词典索引。
pub struct ReverseDictIndex {
    pub config: FilterConfig,
    pub entries: Vec<CorpusEntry>,
    word_to_idx: HashMap<String, usize>,
    mmap: Mmap,
    scales_offset: usize,
    vectors_offset: usize,
}

impl ReverseDictIndex {
    /// 将过滤词条与对应 SQ8 向量落盘为单一紧凑二进制索引。
    pub fn write_to_file(
        path: &Path,
        config: &FilterConfig,
        entries: &[CorpusEntry],
        vectors: &[QuantizedVec],
    ) -> Result<()> {
        anyhow::ensure!(
            entries.len() == vectors.len(),
            "词条数量与向量数量不一致: {} != {}",
            entries.len(),
            vectors.len()
        );
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }

        let config_json = serde_json::to_vec(config)?;
        let meta_json = serde_json::to_vec(entries)?;

        let tmp_path = path.with_extension("bin.tmp");
        {
            let file = File::create(&tmp_path)
                .with_context(|| format!("创建索引文件失败: {}", tmp_path.display()))?;
            let mut w = BufWriter::new(file);

            w.write_all(INDEX_MAGIC)?;
            w.write_all(&(EMBEDDING_DIM as u32).to_le_bytes())?;
            w.write_all(&(entries.len() as u32).to_le_bytes())?;
            w.write_all(&(config_json.len() as u32).to_le_bytes())?;
            w.write_all(&(meta_json.len() as u32).to_le_bytes())?;

            w.write_all(&config_json)?;
            w.write_all(&meta_json)?;

            for v in vectors {
                w.write_all(&v.scale.to_le_bytes())?;
            }
            for v in vectors {
                let bytes: &[u8] = unsafe {
                    std::slice::from_raw_parts(v.data.as_ptr() as *const u8, EMBEDDING_DIM)
                };
                w.write_all(bytes)?;
            }
            w.flush()?;
        }

        if path.exists() {
            std::fs::remove_file(path)?;
        }
        std::fs::rename(&tmp_path, path)?;
        Ok(())
    }

    /// mmap 零拷贝加载索引。
    pub fn open(path: &Path) -> Result<Self> {
        let file =
            File::open(path).with_context(|| format!("打开索引文件失败: {}", path.display()))?;
        // Safety: 索引文件为只读静态二进制资产
        let mmap = unsafe { Mmap::map(&file)? };

        anyhow::ensure!(mmap.len() >= HEADER_FIXED_BYTES, "索引文件过小已损坏");
        anyhow::ensure!(
            &mmap[0..8] == INDEX_MAGIC,
            "索引文件版本不匹配（期望 v3 MWRDIDX3，请重新 build 索引）"
        );

        let dim = u32::from_le_bytes(mmap[8..12].try_into().unwrap()) as usize;
        let count = u32::from_le_bytes(mmap[12..16].try_into().unwrap()) as usize;
        let config_len = u32::from_le_bytes(mmap[16..20].try_into().unwrap()) as usize;
        let meta_len = u32::from_le_bytes(mmap[20..24].try_into().unwrap()) as usize;

        anyhow::ensure!(dim == EMBEDDING_DIM, "索引维度不匹配: {dim}");

        let cfg_start = HEADER_FIXED_BYTES;
        let cfg_end = cfg_start + config_len;
        let meta_end = cfg_end + meta_len;
        let scales_offset = meta_end;
        let vectors_offset = scales_offset + count * 4;
        let expected_len = vectors_offset + count * EMBEDDING_DIM;
        anyhow::ensure!(
            mmap.len() >= expected_len,
            "索引文件截断: 实际 {} < 预期 {}",
            mmap.len(),
            expected_len
        );

        let config: FilterConfig = serde_json::from_slice(&mmap[cfg_start..cfg_end])?;
        let entries: Vec<CorpusEntry> = serde_json::from_slice(&mmap[cfg_end..meta_end])?;
        anyhow::ensure!(entries.len() == count, "词条元数据条数与头信息不一致");

        let mut word_to_idx = HashMap::with_capacity(entries.len());
        for (idx, e) in entries.iter().enumerate() {
            word_to_idx.entry(e.word.clone()).or_insert(idx);
        }

        Ok(Self {
            config,
            entries,
            word_to_idx,
            mmap,
            scales_offset,
            vectors_offset,
        })
    }

    pub fn lookup_word(&self, word: &str) -> Option<&CorpusEntry> {
        self.word_to_idx.get(word).map(|&idx| &self.entries[idx])
    }

    #[inline]
    fn get_scale(&self, idx: usize) -> f32 {
        let off = self.scales_offset + idx * 4;
        f32::from_le_bytes(self.mmap[off..off + 4].try_into().unwrap())
    }

    #[inline]
    fn get_vec(&self, idx: usize) -> &[i8; EMBEDDING_DIM] {
        let off = self.vectors_offset + idx * EMBEDDING_DIM;
        let slice = &self.mmap[off..off + EMBEDDING_DIM];
        unsafe { &*(slice.as_ptr() as *const [i8; EMBEDDING_DIM]) }
    }

    /// 估算库内两个 SQ8 向量的余弦相似度（用于 MMR 多样性去重）。
    #[inline]
    fn sq8_cosine(&self, idx_a: usize, idx_b: usize) -> f32 {
        let sa = self.get_scale(idx_a);
        let sb = self.get_scale(idx_b);
        let va = self.get_vec(idx_a);
        let vb = self.get_vec(idx_b);
        let mut dot = 0i32;
        for i in 0..EMBEDDING_DIM {
            dot += (va[i] as i32) * (vb[i] as i32);
        }
        (dot as f32) * sa * sb
    }

    /// 双轨自动路由检索：
    /// - 输入精确命中词条 -> 自动先“译义”（core_desc）再用释义语义扩展联想，排除自身；
    /// - 否则 -> 直接按自然描述句进行据意查词。
    pub fn search_with_routing(
        &self,
        query_text: &str,
        encoder: &BgeEncoder,
        filter: &SearchFilter,
        ranking: &RankingConfig,
        top_k: usize,
    ) -> Result<SearchResponse> {
        let trimmed = query_text.trim();
        let expanded_entry = if ranking.word_lookup_expand {
            self.lookup_word(trimmed)
        } else {
            None
        };

        let (effective_query, expanded_from, exclude_word, effective_ranking) =
            if let Some(entry) = expanded_entry {
                let semantic_desc = if entry.core_desc.is_empty() {
                    entry.display_desc.as_str()
                } else {
                    entry.core_desc.as_str()
                };
                let mut r = ranking.clone();
                // 以词联想时禁用释义字面重叠，防止高频虚词或举例字把无关词拉上来
                r.hybrid_lexical_weight = 0.0;
                (
                    semantic_desc.to_string(),
                    Some(ExpandedSource {
                        word: entry.word.clone(),
                        core_desc: semantic_desc.to_string(),
                        display_desc: entry.display_desc.clone(),
                    }),
                    if ranking.exclude_self {
                        Some(entry.word.as_str())
                    } else {
                        None
                    },
                    r,
                )
            } else {
                (trimmed.to_string(), None, None, ranking.clone())
            };

        let qv = encoder.encode_query(&effective_query, effective_ranking.use_query_prefix)?;
        let hits = self.search_with_vec(
            &effective_query,
            &qv,
            filter,
            &effective_ranking,
            exclude_word,
            top_k,
        );

        Ok(SearchResponse {
            expanded_from,
            hits,
        })
    }

    /// 使用已编码向量执行前置过滤 + 粗排 + 混合打分 + MMR 多样性去重重排。
    pub fn search_with_vec(
        &self,
        query_text: &str,
        query_vec: &[f32; EMBEDDING_DIM],
        filter: &SearchFilter,
        ranking: &RankingConfig,
        exclude_word: Option<&str>,
        top_k: usize,
    ) -> Vec<SearchHit> {
        let mut scored: Vec<(usize, f32)> = self
            .entries
            .par_iter()
            .enumerate()
            .filter(|(_, e)| {
                if let Some(excl) = exclude_word {
                    if e.word == excl {
                        return false;
                    }
                }
                if let Some(len) = filter.char_len {
                    if e.char_len != len {
                        return false;
                    }
                }
                if let Some(src) = filter.source {
                    if e.source != src {
                        return false;
                    }
                }
                if let Some(ref pos) = filter.pos {
                    if !e.pos.eq_ignore_ascii_case(pos) {
                        return false;
                    }
                }
                true
            })
            .filter_map(|(idx, _)| {
                let scale = self.get_scale(idx);
                let vec = self.get_vec(idx);
                let sim = dot_f32_sq8(query_vec, scale, vec);
                if sim < ranking.min_vec_score {
                    None
                } else {
                    Some((idx, sim))
                }
            })
            .collect();

        if scored.is_empty() || top_k == 0 {
            return Vec::new();
        }

        let rerank_pool = (top_k * 8).clamp(60, 100).min(scored.len());
        if scored.len() > rerank_pool {
            scored.select_nth_unstable_by(rerank_pool, |a, b| b.1.total_cmp(&a.1));
            scored.truncate(rerank_pool);
        }

        let query_bigrams = extract_content_bigrams(query_text);
        let mut candidates: Vec<Candidate> = scored
            .into_iter()
            .map(|(idx, vec_score)| {
                let entry = &self.entries[idx];
                let lex_score =
                    if ranking.hybrid_lexical_weight > 0.0 && !query_bigrams.is_empty() {
                        let target_desc = if entry.core_desc.is_empty() {
                            &entry.display_desc
                        } else {
                            &entry.core_desc
                        };
                        lexical_overlap_score(&query_bigrams, &entry.word, target_desc)
                    } else {
                        0.0
                    };
                let freq_score = if ranking.freq_boost_weight > 0.0 {
                    ((entry.freq as f32).ln_1p() / 12.0).min(1.0)
                } else {
                    0.0
                };
                let final_score = vec_score
                    + ranking.hybrid_lexical_weight * lex_score
                    + ranking.freq_boost_weight * freq_score;

                Candidate {
                    idx,
                    final_score,
                    vec_score,
                    lex_score,
                    freq_score,
                }
            })
            .collect();

        candidates.sort_by(|a, b| b.final_score.total_cmp(&a.final_score));

        let selected: Vec<Candidate> = if !ranking.diversity_enabled {
            candidates.into_iter().take(top_k).collect()
        } else {
            let mmr_pool_len = (top_k * 4).clamp(40, 60).min(candidates.len());
            candidates.truncate(mmr_pool_len);
            self.select_diverse_mmr(candidates, ranking, top_k)
        };

        selected
            .into_iter()
            .map(|c| {
                let entry = &self.entries[c.idx];
                SearchHit {
                    word: entry.word.clone(),
                    source: entry.source,
                    pos: entry.pos.clone(),
                    freq: entry.freq,
                    char_len: entry.char_len,
                    display_desc: entry.display_desc.clone(),
                    final_score: c.final_score,
                    vec_score: c.vec_score,
                    lex_score: c.lex_score,
                    freq_score: c.freq_score,
                }
            })
            .collect()
    }

    /// 贪心 MMR + 共享字去重挑选多样化候选（避免“花容月貌/玉貌花容/月貌花容”扎堆霸屏）。
    fn select_diverse_mmr(
        &self,
        mut pool: Vec<Candidate>,
        ranking: &RankingConfig,
        top_k: usize,
    ) -> Vec<Candidate> {
        let mut chosen: Vec<Candidate> = Vec::with_capacity(top_k.min(pool.len()));
        if pool.is_empty() {
            return chosen;
        }
        chosen.push(pool.remove(0));

        while chosen.len() < top_k && !pool.is_empty() {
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
                    if ranking.mmr_lambda < 0.999 {
                        let sim = self.sq8_cosine(cand.idx, sel.idx);
                        if sim > max_sim {
                            max_sim = sim;
                        }
                    }
                }

                let char_penalty = if max_shared >= ranking.max_shared_chars {
                    ranking.char_overlap_penalty
                } else {
                    0.0
                };
                let redundancy = if max_sim.is_finite() { max_sim } else { 0.0 };
                let mmr = ranking.mmr_lambda * cand.final_score
                    - (1.0 - ranking.mmr_lambda) * redundancy
                    - char_penalty;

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

fn count_shared_cjk_chars(a: &str, b: &str) -> usize {
    let mut seen: HashSet<char> = HashSet::new();
    for ch in a.chars() {
        seen.insert(ch);
    }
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
        '的' | '了' | '着' | '过' | '得' | '地' | '很' | '非' | '常' | '特' | '别'
            | '十' | '分' | '极' | '其' | '形' | '容' | '比' | '喻' | '指' | '表'
            | '示' | '一' | '种' | '样' | '子' | '时' | '候' | '人' | '来' | '去'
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

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cache::quantize_sq8;

    #[test]
    fn test_v2_diversity_threshold_and_lookup() {
        let path = std::env::temp_dir().join(format!("mewse_idx_v2_{}.bin", std::process::id()));
        let _ = std::fs::remove_file(&path);

        let entries = vec![
            CorpusEntry {
                word: "花容月貌".into(),
                source: EntrySource::Idiom,
                pos: "i".into(),
                freq: 50,
                char_len: 4,
                pinyin: "huā róng yuè mào".into(),
                derivation: String::new(),
                display_desc: "形容女子美丽".into(),
                core_desc: "形容女子美丽".into(),
                encode_text: String::new(),
            },
            CorpusEntry {
                word: "玉貌花容".into(),
                source: EntrySource::Idiom,
                pos: "i".into(),
                freq: 20,
                char_len: 4,
                pinyin: "yù mào huā róng".into(),
                derivation: String::new(),
                display_desc: "形容长得漂亮如花似玉".into(),
                core_desc: "形容长得漂亮如花似玉".into(),
                encode_text: String::new(),
            },
            CorpusEntry {
                word: "尽态极妍".into(),
                source: EntrySource::Idiom,
                pos: "i".into(),
                freq: 20,
                char_len: 4,
                pinyin: "jìn tài jí yán".into(),
                derivation: "唐·杜牧《阿房宫赋》".into(),
                display_desc: "容貌姿态美丽娇艳到极点".into(),
                core_desc: "容貌姿态美丽娇艳到极点".into(),
                encode_text: String::new(),
            },
            CorpusEntry {
                word: "碎尸万段".into(),
                source: EntrySource::Idiom,
                pos: "i".into(),
                freq: 59,
                char_len: 4,
                pinyin: "suì shī wàn duàn".into(),
                derivation: String::new(),
                display_desc: "严厉惩罚".into(),
                core_desc: "严厉惩罚".into(),
                encode_text: String::new(),
            },
        ];

        // 构造向量：花容月貌=0.98, 玉貌花容=0.97(共享3字), 尽态极妍=0.92(共享0字), 碎尸万段=0.20(低于阈值)
        let mut q = [0.0f32; EMBEDDING_DIM];
        q[0] = 1.0;

        let make_vec = |a: f32, b_idx: usize| -> QuantizedVec {
            let mut v = [0.0f32; EMBEDDING_DIM];
            v[0] = a;
            v[b_idx] = (1.0 - a * a).max(0.0).sqrt();
            quantize_sq8(&v)
        };

        let qvs = vec![
            make_vec(0.98, 1),
            make_vec(0.97, 2),
            make_vec(0.92, 3),
            make_vec(0.20, 4),
        ];

        ReverseDictIndex::write_to_file(&path, &FilterConfig::default(), &entries, &qvs).unwrap();
        let idx = ReverseDictIndex::open(&path).unwrap();
        assert!(idx.lookup_word("尽态极妍").is_some());

        let ranking = RankingConfig {
            use_query_prefix: false,
            hybrid_lexical_weight: 0.0,
            freq_boost_weight: 0.0,
            diversity_enabled: true,
            max_shared_chars: 2,
            char_overlap_penalty: 0.25,
            mmr_lambda: 0.85,
            min_vec_score: 0.50,
            ..Default::default()
        };

        let hits = idx.search_with_vec("女子容貌美", &q, &SearchFilter::default(), &ranking, None, 5);
        // 碎尸万段低于 0.50 应被过滤
        assert_eq!(hits.len(), 3);
        // 第1名花容月貌，第2名因共享3字惩罚让位于不同意象的尽态极妍
        assert_eq!(hits[0].word, "花容月貌");
        assert_eq!(hits[1].word, "尽态极妍");
        assert_eq!(hits[2].word, "玉貌花容");

        let _ = std::fs::remove_file(&path);
    }
}
