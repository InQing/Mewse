//! 纯 Rust BGE 语义编码器（基于 candle + tokenizers，100% 本地离线）。

use std::path::Path;

use anyhow::{Context, Result};
use candle_core::{DType, Device, IndexOp, Tensor, D};
use candle_nn::VarBuilder;
use candle_transformers::models::bert::{BertModel, Config as BertConfig};
use tokenizers::{PaddingParams, PaddingStrategy, Tokenizer, TruncationParams};

pub const BGE_QUERY_INSTRUCTION: &str = "为这个句子生成表示以用于检索相关文章：";
pub const EMBEDDING_DIM: usize = 512;

/// 封装 BAAI/bge-small-zh-v1.5 推理逻辑（严格遵循 CLS pooling + L2 归一化）。
pub struct BgeEncoder {
    device: Device,
    model: BertModel,
    tokenizer: Tokenizer,
}

impl BgeEncoder {
    /// 从本地目录加载 `config.json`、`tokenizer.json`、`model.safetensors`。
    pub fn load(model_dir: &Path) -> Result<Self> {
        let config_path = model_dir.join("config.json");
        let tokenizer_path = model_dir.join("tokenizer.json");
        let weights_path = model_dir.join("model.safetensors");

        let config_raw = std::fs::read_to_string(&config_path)
            .with_context(|| format!("读取模型配置失败: {}", config_path.display()))?;
        let bert_config: BertConfig =
            serde_json::from_str(&config_raw).context("解析 BERT config.json 失败")?;

        let mut tokenizer = Tokenizer::from_file(&tokenizer_path)
            .map_err(|e| anyhow::anyhow!("加载 tokenizer.json 失败: {e}"))?;

        tokenizer
            .with_truncation(Some(TruncationParams {
                max_length: 128,
                ..Default::default()
            }))
            .map_err(|e| anyhow::anyhow!("设置分词截断失败: {e}"))?;

        tokenizer.with_padding(Some(PaddingParams {
            strategy: PaddingStrategy::BatchLongest,
            ..Default::default()
        }));

        let device = Device::Cpu;
        // Safety: model.safetensors 为只读静态权重文件，在编码器生命周期内不会被修改
        let vb = unsafe {
            VarBuilder::from_mmaped_safetensors(&[weights_path], DType::F32, &device)
                .context("mmap 加载 model.safetensors 失败")?
        };
        let model = BertModel::load(vb, &bert_config).context("加载 BertModel 权重失败")?;

        Ok(Self {
            device,
            model,
            tokenizer,
        })
    }

    /// 编码单条查询文本（按开关决定是否前置 BGE 官方检索指令）。
    pub fn encode_query(&self, query: &str, use_prefix: bool) -> Result<[f32; EMBEDDING_DIM]> {
        let formatted = if use_prefix {
            format!("{BGE_QUERY_INSTRUCTION}{query}")
        } else {
            query.to_string()
        };
        let mut res = self.encode_batch(&[formatted.as_str()])?;
        Ok(res.swap_remove(0))
    }

    /// 批量编码文本（使用 `[CLS]` pooling + L2 归一化）。
    pub fn encode_batch(&self, texts: &[&str]) -> Result<Vec<[f32; EMBEDDING_DIM]>> {
        if texts.is_empty() {
            return Ok(Vec::new());
        }

        let encodings = self
            .tokenizer
            .encode_batch(texts.to_vec(), true)
            .map_err(|e| anyhow::anyhow!("批量分词失败: {e}"))?;

        let batch_size = encodings.len();
        let seq_len = encodings[0].get_ids().len();

        let mut flat_ids = Vec::with_capacity(batch_size * seq_len);
        let mut flat_mask = Vec::with_capacity(batch_size * seq_len);
        let mut flat_types = Vec::with_capacity(batch_size * seq_len);

        for enc in &encodings {
            flat_ids.extend_from_slice(enc.get_ids());
            flat_mask.extend_from_slice(enc.get_attention_mask());
            flat_types.extend_from_slice(enc.get_type_ids());
        }

        let input_ids = Tensor::from_vec(flat_ids, (batch_size, seq_len), &self.device)?;
        let attention_mask = Tensor::from_vec(flat_mask, (batch_size, seq_len), &self.device)?;
        let token_type_ids = Tensor::from_vec(flat_types, (batch_size, seq_len), &self.device)?;

        let outputs = self
            .model
            .forward(&input_ids, &token_type_ids, Some(&attention_mask))?;

        // BGE v1.5 官方使用 [CLS] token（位置 0）输出
        let cls = outputs.i((.., 0, ..))?;
        let norm = cls
            .sqr()?
            .sum_keepdim(D::Minus1)?
            .sqrt()?
            .clamp(1e-12, f32::MAX)?;
        let normalized = cls.broadcast_div(&norm)?;

        let vecs = normalized.to_vec2::<f32>()?;
        let mut out = Vec::with_capacity(batch_size);
        for v in vecs {
            anyhow::ensure!(
                v.len() == EMBEDDING_DIM,
                "模型输出维度异常: 期望 {EMBEDDING_DIM}, 实际 {}",
                v.len()
            );
            let mut arr = [0.0f32; EMBEDDING_DIM];
            arr.copy_from_slice(&v);
            out.push(arr);
        }
        Ok(out)
    }
}
