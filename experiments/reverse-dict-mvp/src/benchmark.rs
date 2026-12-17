//! 50 题标准化中文写作“据意查词”基准评测与消融对比模块（v2）。

use std::fs;
use std::path::Path;
use std::time::Instant;

use anyhow::{Context, Result};
use serde::Deserialize;

use crate::config::RankingConfig;
use crate::index::{ReverseDictIndex, SearchFilter};
use crate::model::BgeEncoder;

#[derive(Debug, Clone, Deserialize)]
pub struct EvalCase {
    pub id: usize,
    pub category: String,
    pub query: String,
    pub expected: Vec<String>,
}

#[derive(Debug, Clone)]
pub struct MissedCase {
    pub id: usize,
    pub category: String,
    pub query: String,
    pub expected: Vec<String>,
    pub got_top5: Vec<String>,
    pub best_rank: Option<usize>,
}

#[derive(Debug, Clone)]
pub struct EvalSummary {
    pub config_name: String,
    pub total_entries: usize,
    pub index_mb: f64,
    pub case_count: usize,
    pub acc1: f64,
    pub acc5: f64,
    pub acc10: f64,
    pub acc20: f64,
    pub mrr: f64,
    pub p50_ms: f64,
    pub p95_ms: f64,
    pub missed_top10: Vec<MissedCase>,
}

pub fn load_eval_cases(path: &Path) -> Result<Vec<EvalCase>> {
    let raw = fs::read_to_string(path)
        .with_context(|| format!("读取评测集失败: {}", path.display()))?;
    let cases: Vec<EvalCase> = serde_json::from_str(&raw)
        .with_context(|| format!("解析评测集 JSON 失败: {}", path.display()))?;
    Ok(cases)
}

pub fn evaluate_index(
    index: &ReverseDictIndex,
    index_path: &Path,
    encoder: &BgeEncoder,
    cases: &[EvalCase],
    ranking: &RankingConfig,
) -> Result<EvalSummary> {
    let index_bytes = fs::metadata(index_path).map(|m| m.len()).unwrap_or(0);
    let index_mb = (index_bytes as f64) / (1024.0 * 1024.0);

    // 预热两次，避免首次 CPU 指令/缓存冷启动扭曲 P95
    if let Some(first) = cases.first() {
        for _ in 0..2 {
            let _ = index.search_with_routing(
                &first.query,
                encoder,
                &SearchFilter::default(),
                ranking,
                20,
            )?;
        }
    }

    let mut hit1 = 0usize;
    let mut hit5 = 0usize;
    let mut hit10 = 0usize;
    let mut hit20 = 0usize;
    let mut mrr_sum = 0.0f64;
    let mut latencies_ms = Vec::with_capacity(cases.len());
    let mut missed_top10 = Vec::new();

    for case in cases {
        let t0 = Instant::now();
        let resp = index.search_with_routing(
            &case.query,
            encoder,
            &SearchFilter::default(),
            ranking,
            20,
        )?;
        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        latencies_ms.push(elapsed_ms);

        let first_rank = resp
            .hits
            .iter()
            .position(|h| case.expected.iter().any(|exp| exp == &h.word))
            .map(|pos| pos + 1);

        if let Some(rank) = first_rank {
            if rank <= 1 {
                hit1 += 1;
            }
            if rank <= 5 {
                hit5 += 1;
            }
            if rank <= 10 {
                hit10 += 1;
            }
            if rank <= 20 {
                hit20 += 1;
            }
            mrr_sum += 1.0 / (rank as f64);
        }

        if first_rank.map(|r| r > 10).unwrap_or(true) {
            missed_top10.push(MissedCase {
                id: case.id,
                category: case.category.clone(),
                query: case.query.clone(),
                expected: case.expected.clone(),
                got_top5: resp.hits.iter().take(5).map(|h| h.word.clone()).collect(),
                best_rank: first_rank,
            });
        }
    }

    latencies_ms.sort_by(|a, b| a.total_cmp(b));
    let p50_ms = percentile(&latencies_ms, 0.50);
    let p95_ms = percentile(&latencies_ms, 0.95);
    let n = cases.len().max(1) as f64;

    Ok(EvalSummary {
        config_name: index.config.name.clone(),
        total_entries: index.entries.len(),
        index_mb,
        case_count: cases.len(),
        acc1: (hit1 as f64) * 100.0 / n,
        acc5: (hit5 as f64) * 100.0 / n,
        acc10: (hit10 as f64) * 100.0 / n,
        acc20: (hit20 as f64) * 100.0 / n,
        mrr: mrr_sum / n,
        p50_ms,
        p95_ms,
        missed_top10,
    })
}

fn percentile(sorted: &[f64], p: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = ((sorted.len() - 1) as f64 * p).round() as usize;
    sorted[idx.min(sorted.len() - 1)]
}

pub fn print_eval_detail(summary: &EvalSummary, ranking: &RankingConfig) {
    println!("\n================ 评测报告 [{}] ================", summary.config_name);
    println!(
        "词库规模: {} | 索引体积: {:.2} MB | Ranking(prefix={}, lex={:.2}, freq={:.2}, div={}, min={:.2})",
        summary.total_entries,
        summary.index_mb,
        ranking.use_query_prefix,
        ranking.hybrid_lexical_weight,
        ranking.freq_boost_weight,
        ranking.diversity_enabled,
        ranking.min_vec_score
    );
    println!(
        "Acc@1: {:>5.1}% | Acc@5: {:>5.1}% | Acc@10: {:>5.1}% | Acc@20: {:>5.1}% | MRR: {:.3}",
        summary.acc1, summary.acc5, summary.acc10, summary.acc20, summary.mrr
    );
    println!(
        "端到端延迟: P50 = {:.1} ms | P95 = {:.1} ms (含 CPU 编码 + 全库检索)",
        summary.p50_ms, summary.p95_ms
    );

    if summary.missed_top10.is_empty() {
        println!("Top-10 全部命中！");
    } else {
        println!(
            "\n--- 未进 Top-10 错题清单 ({}/{}) ---",
            summary.missed_top10.len(),
            summary.case_count
        );
        for m in &summary.missed_top10 {
            let rank_str = m
                .best_rank
                .map(|r| format!("第{r}名"))
                .unwrap_or_else(|| "未进Top20".to_string());
            println!(
                "#{:02} [{}] {} -> 期望: [{}] | 实际Top5: [{}] ({})",
                m.id,
                m.category,
                m.query,
                m.expected.join("/"),
                m.got_top5.join("、"),
                rank_str
            );
        }
    }
    println!("=========================================================");
}

pub fn print_comparison_table(summaries: &[EvalSummary]) {
    println!("\n### 横向消融实验对比表（50 题写作基准）\n");
    println!(
        "| 配置方案 | 词库规模 | 索引体积 | Acc@1 | Acc@5 | Acc@10 | Acc@20 | MRR | P50(ms) | P95(ms) |"
    );
    println!("| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |");
    for s in summaries {
        println!(
            "| {} | {} | {:.2} MB | {:.1}% | {:.1}% | {:.1}% | {:.1}% | {:.3} | {:.1} | {:.1} |",
            s.config_name,
            s.total_entries,
            s.index_mb,
            s.acc1,
            s.acc5,
            s.acc10,
            s.acc20,
            s.mrr,
            s.p50_ms,
            s.p95_ms
        );
    }
}
