//! 纯 Rust 本地 BGE 语义编码器（零 `unsafe`，基于 `candle` + `tokenizers`）。

use std::path::Path;

use candle_core::{DType, Device, IndexOp, Tensor, D};
use candle_nn::VarBuilder;
use candle_transformers::models::bert::{BertModel, Config as BertConfig};
use tokenizers::{PaddingParams, PaddingStrategy, Tokenizer, TruncationParams};

use crate::error::{io_err, MewseError, Result};

/// BGE v1.5 官方查询检索指令前缀。
pub const BGE_QUERY_INSTRUCTION: &str = "为这个句子生成表示以用于检索相关文章：";

/// `BAAI/bge-small-zh-v1.5` 输出向量维度。
pub const EMBEDDING_DIM: usize = 512;

/// 封装本地 `BAAI/bge-small-zh-v1.5` 推理逻辑（`[CLS]` 池化 + L2 归一化）。
pub struct BgeEncoder {
    device: Device,
    model: BertModel,
    tokenizer: Tokenizer,
}

impl BgeEncoder {
    /// 从包含 `config.json`、`tokenizer.json`、`model.safetensors` 的目录加载模型。
    ///
    /// 采用缓冲方式安全加载权重，严格遵守核心库 `#![forbid(unsafe_code)]` 约束。
    pub fn load(pack_dir: &Path) -> Result<Self> {
        let config_path = pack_dir.join("config.json");
        let tokenizer_path = pack_dir.join("tokenizer.json");
        let weights_path = pack_dir.join("model.safetensors");

        let config_raw = std::fs::read_to_string(&config_path)
            .map_err(|e| io_err("读取模型配置文件 config.json 失败", &e))?;
        let bert_config: BertConfig = serde_json::from_str(&config_raw)
            .map_err(|e| MewseError::internal_io(format!("解析模型 config.json 失败：{e}")))?;

        let mut tokenizer = Tokenizer::from_file(&tokenizer_path)
            .map_err(|e| MewseError::internal_io(format!("加载 tokenizer.json 失败：{e}")))?;

        tokenizer
            .with_truncation(Some(TruncationParams {
                max_length: 128,
                ..Default::default()
            }))
            .map_err(|e| MewseError::internal_io(format!("设置分词截断参数失败：{e}")))?;

        tokenizer.with_padding(Some(PaddingParams {
            strategy: PaddingStrategy::BatchLongest,
            ..Default::default()
        }));

        let weights_bytes = std::fs::read(&weights_path)
            .map_err(|e| io_err("读取模型权重 model.safetensors 失败", &e))?;

        let device = Device::Cpu;
        let vb = VarBuilder::from_buffered_safetensors(weights_bytes, DType::F32, &device)
            .map_err(|e| MewseError::internal_io(format!("解析 model.safetensors 失败：{e}")))?;
        let model = BertModel::load(vb, &bert_config)
            .map_err(|e| MewseError::internal_io(format!("初始化 BertModel 权重失败：{e}")))?;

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
        res.pop()
            .ok_or_else(|| MewseError::internal_io("模型编码结果为空"))
    }

    /// 批量编码文本并执行 `[CLS]` 池化与 L2 归一化。
    pub fn encode_batch(&self, texts: &[&str]) -> Result<Vec<[f32; EMBEDDING_DIM]>> {
        if texts.is_empty() {
            return Ok(Vec::new());
        }

        let encodings = self
            .tokenizer
            .encode_batch(texts.to_vec(), true)
            .map_err(|e| MewseError::internal_io(format!("分词编码失败：{e}")))?;

        let batch_size = encodings.len();
        let seq_len = encodings.first().map(|e| e.get_ids().len()).unwrap_or(0);
        if seq_len == 0 {
            return Err(MewseError::internal_io("分词结果序列为空"));
        }

        let mut flat_ids = Vec::with_capacity(batch_size * seq_len);
        let mut flat_mask = Vec::with_capacity(batch_size * seq_len);
        let mut flat_types = Vec::with_capacity(batch_size * seq_len);

        for enc in &encodings {
            flat_ids.extend_from_slice(enc.get_ids());
            flat_mask.extend_from_slice(enc.get_attention_mask());
            flat_types.extend_from_slice(enc.get_type_ids());
        }

        let input_ids = Tensor::from_vec(flat_ids, (batch_size, seq_len), &self.device)
            .map_err(|e| MewseError::internal_io(format!("构建输入张量失败：{e}")))?;
        let attention_mask = Tensor::from_vec(flat_mask, (batch_size, seq_len), &self.device)
            .map_err(|e| MewseError::internal_io(format!("构建注意力掩码失败：{e}")))?;
        let token_type_ids = Tensor::from_vec(flat_types, (batch_size, seq_len), &self.device)
            .map_err(|e| MewseError::internal_io(format!("构建词型张量失败：{e}")))?;

        let outputs = self
            .model
            .forward(&input_ids, &token_type_ids, Some(&attention_mask))
            .map_err(|e| MewseError::internal_io(format!("语义模型前向推理失败：{e}")))?;

        let cls = outputs
            .i((.., 0, ..))
            .map_err(|e| MewseError::internal_io(format!("提取 CLS 向量失败：{e}")))?;
        let norm = cls
            .sqr()
            .and_then(|t| t.sum_keepdim(D::Minus1))
            .and_then(|t| t.sqrt())
            .and_then(|t| t.clamp(1e-12, f32::MAX))
            .map_err(|e| MewseError::internal_io(format!("计算向量范数失败：{e}")))?;
        let normalized = cls
            .broadcast_div(&norm)
            .map_err(|e| MewseError::internal_io(format!("向量归一化失败：{e}")))?;

        let vecs = normalized
            .to_vec2::<f32>()
            .map_err(|e| MewseError::internal_io(format!("读取输出向量失败：{e}")))?;

        let mut out = Vec::with_capacity(batch_size);
        for v in vecs {
            if v.len() != EMBEDDING_DIM {
                return Err(MewseError::internal_io(format!(
                    "模型输出维度异常：期望 {EMBEDDING_DIM}，实际 {}",
                    v.len()
                )));
            }
            let mut arr = [0.0f32; EMBEDDING_DIM];
            arr.copy_from_slice(&v);
            out.push(arr);
        }
        Ok(out)
    }
}
