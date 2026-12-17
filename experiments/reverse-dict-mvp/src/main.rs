//! 离线“据意查词”MVP 命令行入口：audit / build / eval / compare / repl（v2）。

mod benchmark;
mod cache;
mod config;
mod corpus;
mod index;
mod model;

use std::io::{self, Write};
use std::path::{Path, PathBuf};
use std::time::Instant;

use anyhow::{Context, Result};
use clap::{Parser, Subcommand};

use crate::benchmark::{
    evaluate_index, load_eval_cases, print_comparison_table, print_eval_detail, EvalSummary,
};
use crate::cache::{hash_encode_text, quantize_sq8, QuantizedVec, VectorCache};
use crate::config::{FilterConfig, FilterOverrides};
use crate::corpus::{load_and_filter_corpus, EntrySource};
use crate::index::{ReverseDictIndex, SearchFilter, SearchHit};
use crate::model::BgeEncoder;

#[derive(Parser)]
#[command(name = "reverse-dict-mvp", about = "Mewse 离线据意查词 MVP 验证工具")]
struct Cli {
    /// 实验根目录（默认自动定位到当前目录或 experiments/reverse-dict-mvp）
    #[arg(long, global = true)]
    root: Option<PathBuf>,

    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// 纯过滤预演（不运行模型，1秒输出各开关淘汰统计与抽样词）
    Audit {
        #[arg(long)]
        config: PathBuf,
        #[command(flatten)]
        overrides: FilterOverrides,
    },
    /// 按配置过滤词库、复用/补齐本地向量缓存并构建 mmap 索引
    Build {
        #[arg(long)]
        config: PathBuf,
        #[arg(long)]
        limit: Option<usize>,
        #[arg(long, default_value_t = 64)]
        batch_size: usize,
        #[command(flatten)]
        overrides: FilterOverrides,
    },
    /// 在指定索引上运行 50 题基准评测（支持免重建调整 ranking 参数）
    Eval {
        #[arg(long)]
        index: PathBuf,
        #[arg(long)]
        cases: Option<PathBuf>,
        #[arg(long)]
        prefix: Option<bool>,
        #[arg(long)]
        lexical: Option<f32>,
        #[arg(long)]
        freq_boost: Option<f32>,
        #[arg(long)]
        diversity: Option<bool>,
        #[arg(long)]
        expand: Option<bool>,
        #[arg(long)]
        min_score: Option<f32>,
    },
    /// 批量构建多套配置（自动复用向量缓存）并打印横向消融对比表
    Compare {
        /// 逗号分隔的多个配置文件路径
        #[arg(long, value_delimiter = ',')]
        configs: Vec<PathBuf>,
        #[arg(long)]
        cases: Option<PathBuf>,
        #[arg(long, default_value_t = 64)]
        batch_size: usize,
        #[arg(long)]
        prefix: Option<bool>,
        #[arg(long)]
        lexical: Option<f32>,
        #[arg(long)]
        freq_boost: Option<f32>,
        #[arg(long)]
        diversity: Option<bool>,
        #[arg(long)]
        min_score: Option<f32>,
    },
    /// 启动交互式“据意查词”终端，支持即时盲测与动态调参
    Repl {
        #[arg(long)]
        index: PathBuf,
    },
}

fn resolve_mvp_root(explicit: Option<PathBuf>) -> Result<PathBuf> {
    if let Some(p) = explicit {
        return Ok(p);
    }
    let cwd = std::env::current_dir()?;
    if cwd.join("Cargo.toml").exists() && cwd.join("eval").exists() {
        return Ok(cwd);
    }
    let candidate = cwd.join("experiments").join("reverse-dict-mvp");
    if candidate.exists() {
        return Ok(candidate);
    }
    Ok(cwd)
}

fn build_index_for_config(
    mvp_root: &Path,
    cfg: &FilterConfig,
    limit: Option<usize>,
    batch_size: usize,
    encoder_opt: &mut Option<BgeEncoder>,
    cache: &mut VectorCache,
) -> Result<(PathBuf, usize)> {
    let corpus_dir = mvp_root.join("assets").join("corpus");
    let model_dir = mvp_root.join("assets").join("model");
    let t_start = Instant::now();

    let (mut entries, audit) = load_and_filter_corpus(&corpus_dir, cfg)?;
    audit.print_summary();

    if let Some(lim) = limit {
        if entries.len() > lim {
            println!("[INFO] --limit 生效，截取前 {lim} 条用于快速验证");
            entries.truncate(lim);
        }
    }

    let mut hashes: Vec<[u8; 32]> = Vec::with_capacity(entries.len());
    let mut missing_indices: Vec<usize> = Vec::new();
    for (idx, entry) in entries.iter().enumerate() {
        let h = hash_encode_text(&entry.encode_text);
        if cache.get(&h).is_none() {
            missing_indices.push(idx);
        }
        hashes.push(h);
    }

    println!(
        "[CACHE] 缓存总库: {} | 本次词条: {} | 命中缓存: {} | 需新编码: {}",
        cache.len(),
        entries.len(),
        entries.len() - missing_indices.len(),
        missing_indices.len()
    );

    if !missing_indices.is_empty() {
        if encoder_opt.is_none() {
            println!("[MODEL] 正在加载本地 BGE 模型 ({})...", model_dir.display());
            *encoder_opt = Some(BgeEncoder::load(&model_dir)?);
        }
        let encoder = encoder_opt.as_ref().unwrap();

        // 按文本长度分桶排序，减少短句 padding 浪费，提升 CPU 吞吐 2~3 倍
        missing_indices.sort_by_key(|&idx| entries[idx].encode_text.chars().count());

        let total_missing = missing_indices.len();
        let t_enc = Instant::now();
        let mut done = 0usize;

        for chunk in missing_indices.chunks(batch_size) {
            let texts: Vec<&str> = chunk
                .iter()
                .map(|&idx| entries[idx].encode_text.as_str())
                .collect();
            let vecs = encoder.encode_batch(&texts)?;
            let mut batch_to_save: Vec<([u8; 32], QuantizedVec)> = Vec::with_capacity(chunk.len());
            for (&idx, vec) in chunk.iter().zip(vecs.iter()) {
                batch_to_save.push((hashes[idx], quantize_sq8(vec)));
            }
            cache.append_batch(&batch_to_save)?;
            done += chunk.len();

            if done % (batch_size * 16) == 0 || done == total_missing {
                let elapsed = t_enc.elapsed().as_secs_f64().max(0.01);
                let speed = (done as f64) / elapsed;
                let eta = ((total_missing - done) as f64) / speed.max(0.1);
                println!(
                    "[ENCODE] 进度 {done}/{total_missing} ({:.1}%) | 速度 {:.1} 条/秒 | 预计剩余 {:.0}s",
                    (done as f64) * 100.0 / (total_missing as f64),
                    speed,
                    eta
                );
            }
        }
    }

    let mut vectors: Vec<QuantizedVec> = Vec::with_capacity(entries.len());
    for h in &hashes {
        let qv = cache
            .get(h)
            .context("内部错误：编码完成后仍未在缓存中找到向量")?
            .clone();
        vectors.push(qv);
    }

    let suffix = if limit.is_some() {
        format!("{}_smoke", cfg.name)
    } else {
        cfg.name.clone()
    };
    let index_path = mvp_root
        .join("assets")
        .join(format!("mewse-rdict-{suffix}.bin"));
    ReverseDictIndex::write_to_file(&index_path, cfg, &entries, &vectors)?;

    let size_mb = (std::fs::metadata(&index_path)?.len() as f64) / (1024.0 * 1024.0);
    println!(
        "[BUILD] 索引已生成: {} ({} 条, {:.2} MB, 总耗时 {:.1}s)",
        index_path.display(),
        entries.len(),
        size_mb,
        t_start.elapsed().as_secs_f64()
    );

    Ok((index_path, entries.len()))
}

fn print_hit_row(rank: usize, h: &SearchHit) {
    println!(
        " {:>2}. 【{}】 ({} / pos={} / freq={}) 综合={:.3} [语义={:.3} 字面={:.2} 词频={:.2}]\n     {}",
        rank,
        h.word,
        h.source.label(),
        h.pos,
        h.freq,
        h.final_score,
        h.vec_score,
        h.lex_score,
        h.freq_score,
        h.display_desc
    );
}

fn run_repl(index: &ReverseDictIndex, encoder: &BgeEncoder) -> Result<()> {
    let mut filter = SearchFilter::default();
    let mut ranking = index.config.ranking.clone();
    let mut top_k = 10usize;
    let mut group_mode = false;

    println!(
        "\n=== Mewse 离线据意查词 REPL v2 [{}] ({} 词) ===",
        index.config.name,
        index.entries.len()
    );
    println!("直接输入描述（据意查词）或单字词（自动先译义再联想）。控制指令:");
    println!("  :len N           仅看 N 字词 (:len 0 取消)");
    println!("  :pos X           按词性过滤 (:pos a / :pos v / :pos i / :pos all)");
    println!("  :idiom / :ci / :all   切换来源范围");
    println!("  :prefix on|off   切换 BGE 查询前缀");
    println!("  :expand on|off   切换「以词先译义再联想」路由");
    println!("  :div on|off      切换 MMR+共享字多样性去重");
    println!("  :minscore F      设置最低语义分阈值 (如 0.50 或 0)");
    println!("  :group on|off    按「雅致四字/成语」与「精炼短词」分组展示");
    println!("  :lexical F / :freq F / :top N / :reset / :quit");

    let stdin = io::stdin();
    loop {
        print!(
            "\n[len={:?} pos={:?} src={:?} pre={} exp={} div={} min={:.2}] > ",
            filter.char_len,
            filter.pos,
            filter.source.map(|s| s.label()),
            ranking.use_query_prefix,
            ranking.word_lookup_expand,
            ranking.diversity_enabled,
            ranking.min_vec_score
        );
        io::stdout().flush()?;

        let mut line = String::new();
        if stdin.read_line(&mut line)? == 0 {
            break;
        }
        let q = line.trim();
        if q.is_empty() {
            continue;
        }

        if let Some(cmd) = q.strip_prefix(':') {
            let parts: Vec<&str> = cmd.split_whitespace().collect();
            match parts.as_slice() {
                ["quit"] | ["q"] | ["exit"] => break,
                ["reset"] => {
                    filter = SearchFilter::default();
                    ranking = index.config.ranking.clone();
                    top_k = 10;
                    group_mode = false;
                    println!("已重置筛选与打分参数。");
                }
                ["idiom"] => filter.source = Some(EntrySource::Idiom),
                ["ci"] => filter.source = Some(EntrySource::Ci),
                ["all"] => {
                    filter.source = None;
                    filter.char_len = None;
                    filter.pos = None;
                }
                ["len", n] => {
                    let parsed: usize = n.parse().unwrap_or(0);
                    filter.char_len = if parsed == 0 { None } else { Some(parsed) };
                }
                ["pos", p] => {
                    filter.pos = if *p == "all" {
                        None
                    } else {
                        Some((*p).to_string())
                    };
                }
                ["prefix", v] => {
                    ranking.use_query_prefix = matches!(*v, "on" | "true" | "1");
                }
                ["expand", v] => {
                    ranking.word_lookup_expand = matches!(*v, "on" | "true" | "1");
                }
                ["div", v] => {
                    ranking.diversity_enabled = matches!(*v, "on" | "true" | "1");
                }
                ["group", v] => {
                    group_mode = matches!(*v, "on" | "true" | "1");
                }
                ["minscore", v] => {
                    if let Ok(f) = v.parse::<f32>() {
                        ranking.min_vec_score = f;
                    }
                }
                ["lexical", v] => {
                    if let Ok(f) = v.parse::<f32>() {
                        ranking.hybrid_lexical_weight = f;
                    }
                }
                ["freq", v] => {
                    if let Ok(f) = v.parse::<f32>() {
                        ranking.freq_boost_weight = f;
                    }
                }
                ["top", n] => {
                    if let Ok(k) = n.parse::<usize>() {
                        top_k = k.clamp(1, 50);
                    }
                }
                _ => println!("未知指令，输入 :reset 或 :quit，或直接输入描述查词。"),
            }
            continue;
        }

        let t0 = Instant::now();
        let resp = index.search_with_routing(q, encoder, &filter, &ranking, top_k)?;
        let ms = t0.elapsed().as_secs_f64() * 1000.0;

        if let Some(exp) = &resp.expanded_from {
            println!("[以词联想] 基准词「{}」→ 译义：{}", exp.word, exp.core_desc);
        }

        if resp.hits.is_empty() {
            println!(
                "没有找到达到语义阈值（minscore={:.2}）的合适词条 ({:.1} ms)。可尝试换个描述或 `:minscore 0` 放宽。",
                ranking.min_vec_score, ms
            );
            continue;
        }

        println!("找到 {} 条结果 ({:.1} ms):", resp.hits.len(), ms);
        if group_mode {
            let short: Vec<(usize, &SearchHit)> = resp
                .hits
                .iter()
                .enumerate()
                .filter(|(_, h)| h.char_len <= 3)
                .collect();
            let long: Vec<(usize, &SearchHit)> = resp
                .hits
                .iter()
                .enumerate()
                .filter(|(_, h)| h.char_len >= 4)
                .collect();

            if !long.is_empty() {
                println!("-- [雅致四字 / 成语] --");
                for (i, h) in long {
                    print_hit_row(i + 1, h);
                }
            }
            if !short.is_empty() {
                println!("-- [精炼短词 (2-3字)] --");
                for (i, h) in short {
                    print_hit_row(i + 1, h);
                }
            }
        } else {
            for (i, h) in resp.hits.iter().enumerate() {
                print_hit_row(i + 1, h);
            }
        }
    }

    Ok(())
}

fn main() -> Result<()> {
    let cli = Cli::parse();
    let mvp_root = resolve_mvp_root(cli.root)?;
    let corpus_dir = mvp_root.join("assets").join("corpus");
    let model_dir = mvp_root.join("assets").join("model");
    let cache_path = mvp_root.join("assets").join("vec_cache.bin");
    let default_cases = mvp_root.join("eval").join("writing_cases.json");

    match cli.command {
        Commands::Audit { config, overrides } => {
            let mut cfg = FilterConfig::from_file(&config)?;
            cfg.apply_overrides(&overrides);
            let (_entries, report) = load_and_filter_corpus(&corpus_dir, &cfg)?;
            report.print_summary();
        }
        Commands::Build {
            config,
            limit,
            batch_size,
            overrides,
        } => {
            let mut cfg = FilterConfig::from_file(&config)?;
            cfg.apply_overrides(&overrides);
            let mut cache = VectorCache::load_or_create(&cache_path)?;
            let mut encoder = None;
            build_index_for_config(
                &mvp_root,
                &cfg,
                limit,
                batch_size,
                &mut encoder,
                &mut cache,
            )?;
        }
        Commands::Eval {
            index,
            cases,
            prefix,
            lexical,
            freq_boost,
            diversity,
            expand,
            min_score,
        } => {
            let idx = ReverseDictIndex::open(&index)?;
            let encoder = BgeEncoder::load(&model_dir)?;
            let cases_path = cases.unwrap_or(default_cases);
            let eval_cases = load_eval_cases(&cases_path)?;

            let mut ranking = idx.config.ranking.clone();
            if let Some(p) = prefix {
                ranking.use_query_prefix = p;
            }
            if let Some(l) = lexical {
                ranking.hybrid_lexical_weight = l;
            }
            if let Some(f) = freq_boost {
                ranking.freq_boost_weight = f;
            }
            if let Some(d) = diversity {
                ranking.diversity_enabled = d;
            }
            if let Some(e) = expand {
                ranking.word_lookup_expand = e;
            }
            if let Some(m) = min_score {
                ranking.min_vec_score = m;
            }

            let summary = evaluate_index(&idx, &index, &encoder, &eval_cases, &ranking)?;
            print_eval_detail(&summary, &ranking);
        }
        Commands::Compare {
            configs,
            cases,
            batch_size,
            prefix,
            lexical,
            freq_boost,
            diversity,
            min_score,
        } => {
            let cases_path = cases.unwrap_or(default_cases);
            let eval_cases = load_eval_cases(&cases_path)?;
            let mut cache = VectorCache::load_or_create(&cache_path)?;
            let mut encoder: Option<BgeEncoder> = None;
            let mut summaries: Vec<EvalSummary> = Vec::new();

            for cfg_path in &configs {
                let cfg = FilterConfig::from_file(cfg_path)?;
                let (index_path, _) = build_index_for_config(
                    &mvp_root,
                    &cfg,
                    None,
                    batch_size,
                    &mut encoder,
                    &mut cache,
                )?;
                if encoder.is_none() {
                    encoder = Some(BgeEncoder::load(&model_dir)?);
                }
                let idx = ReverseDictIndex::open(&index_path)?;
                let mut ranking = idx.config.ranking.clone();
                if let Some(p) = prefix {
                    ranking.use_query_prefix = p;
                }
                if let Some(l) = lexical {
                    ranking.hybrid_lexical_weight = l;
                }
                if let Some(f) = freq_boost {
                    ranking.freq_boost_weight = f;
                }
                if let Some(d) = diversity {
                    ranking.diversity_enabled = d;
                }
                if let Some(m) = min_score {
                    ranking.min_vec_score = m;
                }

                let summary = evaluate_index(
                    &idx,
                    &index_path,
                    encoder.as_ref().unwrap(),
                    &eval_cases,
                    &ranking,
                )?;
                print_eval_detail(&summary, &ranking);
                summaries.push(summary);
            }

            print_comparison_table(&summaries);
        }
        Commands::Repl { index } => {
            let idx = ReverseDictIndex::open(&index)?;
            let encoder = BgeEncoder::load(&model_dir)?;
            run_repl(&idx, &encoder)?;
        }
    }

    Ok(())
}
