//! SQ8 标量量化及持久化本地向量缓存模块（实现秒级调参重建索引）。

use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{BufReader, BufWriter, Read, Write};
use std::path::Path;

use anyhow::{Context, Result};
use sha2::{Digest, Sha256};

use crate::model::EMBEDDING_DIM;

const CACHE_MAGIC: &[u8; 8] = b"MWRDCAC1";
const RECORD_BYTES: usize = 32 + 4 + EMBEDDING_DIM; // hash + scale + i8[512] = 548B

/// 单条 SQ8 量化向量。
#[derive(Debug, Clone)]
pub struct QuantizedVec {
    pub scale: f32,
    pub data: [i8; EMBEDDING_DIM],
}

/// 计算编码文本的 SHA-256 哈希，作为缓存稳定主键。
pub fn hash_encode_text(text: &str) -> [u8; 32] {
    let mut hasher = Sha256::new();
    hasher.update(text.as_bytes());
    hasher.finalize().into()
}

/// 将 L2 归一化的 FP32 向量压缩为 SQ8（127 档对称标量量化）。
pub fn quantize_sq8(vec: &[f32; EMBEDDING_DIM]) -> QuantizedVec {
    let max_abs = vec
        .iter()
        .fold(0.0f32, |acc, &x| acc.max(x.abs()))
        .max(1e-8);
    let scale = max_abs / 127.0;
    let inv_scale = 127.0 / max_abs;

    let mut data = [0i8; EMBEDDING_DIM];
    for i in 0..EMBEDDING_DIM {
        let q = (vec[i] * inv_scale).round().clamp(-127.0, 127.0) as i8;
        data[i] = q;
    }
    QuantizedVec { scale, data }
}

/// 计算查询 FP32 向量与库内 SQ8 向量的近似点积（余弦相似度）。
#[inline]
pub fn dot_f32_sq8(query: &[f32; EMBEDDING_DIM], scale: f32, data: &[i8; EMBEDDING_DIM]) -> f32 {
    let mut sum = 0.0f32;
    for i in 0..EMBEDDING_DIM {
        sum += query[i] * (data[i] as f32);
    }
    sum * scale
}

/// 基于只读追加文件的本地向量缓存，支持跨过滤配置 100% 复用已编码向量。
pub struct VectorCache {
    map: HashMap<[u8; 32], QuantizedVec>,
    path: std::path::PathBuf,
}

impl VectorCache {
    /// 打开或初始化缓存文件。
    pub fn load_or_create(path: &Path) -> Result<Self> {
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }

        let mut map = HashMap::new();
        if path.exists() {
            let file = File::open(path)
                .with_context(|| format!("打开向量缓存失败: {}", path.display()))?;
            let file_len = file.metadata()?.len() as usize;
            let mut reader = BufReader::new(file);

            if file_len >= 12 {
                let mut magic = [0u8; 8];
                reader.read_exact(&mut magic)?;
                anyhow::ensure!(&magic == CACHE_MAGIC, "向量缓存魔数不匹配");

                let mut dim_buf = [0u8; 4];
                reader.read_exact(&mut dim_buf)?;
                let dim = u32::from_le_bytes(dim_buf) as usize;
                anyhow::ensure!(dim == EMBEDDING_DIM, "向量缓存维度不匹配: {dim}");

                let record_count = (file_len - 12) / RECORD_BYTES;
                map.reserve(record_count);

                let mut rec_buf = vec![0u8; RECORD_BYTES];
                for _ in 0..record_count {
                    reader.read_exact(&mut rec_buf)?;
                    let mut hash = [0u8; 32];
                    hash.copy_from_slice(&rec_buf[0..32]);
                    let scale = f32::from_le_bytes(rec_buf[32..36].try_into().unwrap());
                    let mut data = [0i8; EMBEDDING_DIM];
                    for (idx, b) in rec_buf[36..].iter().enumerate() {
                        data[idx] = *b as i8;
                    }
                    map.insert(hash, QuantizedVec { scale, data });
                }
            }
        } else {
            let mut file = File::create(path)?;
            file.write_all(CACHE_MAGIC)?;
            file.write_all(&(EMBEDDING_DIM as u32).to_le_bytes())?;
            file.flush()?;
        }

        Ok(Self {
            map,
            path: path.to_path_buf(),
        })
    }

    #[allow(dead_code)]
    pub fn len(&self) -> usize {
        self.map.len()
    }

    pub fn get(&self, hash: &[u8; 32]) -> Option<&QuantizedVec> {
        self.map.get(hash)
    }

    /// 批量追加新编码结果并立即落盘，避免长任务中途终止丢失已编码进度。
    pub fn append_batch(&mut self, items: &[([u8; 32], QuantizedVec)]) -> Result<()> {
        if items.is_empty() {
            return Ok(());
        }
        let file = OpenOptions::new()
            .append(true)
            .open(&self.path)
            .with_context(|| format!("追加写入向量缓存失败: {}", self.path.display()))?;
        let mut writer = BufWriter::new(file);

        for (hash, qv) in items {
            if self.map.contains_key(hash) {
                continue;
            }
            writer.write_all(hash)?;
            writer.write_all(&qv.scale.to_le_bytes())?;
            let bytes: &[u8] =
                unsafe { std::slice::from_raw_parts(qv.data.as_ptr() as *const u8, EMBEDDING_DIM) };
            writer.write_all(bytes)?;
            self.map.insert(*hash, qv.clone());
        }
        writer.flush()?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sq8_quantization_accuracy() {
        let mut v1 = [0.0f32; EMBEDDING_DIM];
        let mut v2 = [0.0f32; EMBEDDING_DIM];
        for i in 0..EMBEDDING_DIM {
            v1[i] = ((i as f32) * 0.13).sin();
            v2[i] = ((i as f32) * 0.17).cos();
        }
        let n1 = v1.iter().map(|x| x * x).sum::<f32>().sqrt();
        let n2 = v2.iter().map(|x| x * x).sum::<f32>().sqrt();
        for i in 0..EMBEDDING_DIM {
            v1[i] /= n1;
            v2[i] /= n2;
        }

        let exact: f32 = v1.iter().zip(v2.iter()).map(|(a, b)| a * b).sum();
        let q2 = quantize_sq8(&v2);
        let approx = dot_f32_sq8(&v1, q2.scale, &q2.data);
        assert!(
            (exact - approx).abs() < 0.015,
            "SQ8 误差过大: exact={exact}, approx={approx}"
        );
    }

    #[test]
    fn test_vector_cache_roundtrip() {
        let path = std::env::temp_dir().join(format!("mewse_cache_{}.bin", std::process::id()));
        let _ = std::fs::remove_file(&path);

        let mut vec = [0.0f32; EMBEDDING_DIM];
        vec[0] = 0.6;
        vec[1] = -0.8;
        let qv = quantize_sq8(&vec);
        let key = hash_encode_text("测试向量缓存");

        {
            let mut cache = VectorCache::load_or_create(&path).unwrap();
            cache.append_batch(&[(key, qv.clone())]).unwrap();
            assert_eq!(cache.len(), 1);
        }

        {
            let cache2 = VectorCache::load_or_create(&path).unwrap();
            assert_eq!(cache2.len(), 1);
            let loaded = cache2.get(&key).unwrap();
            assert!((loaded.scale - qv.scale).abs() < 1e-6);
            assert_eq!(loaded.data[0], qv.data[0]);
            assert_eq!(loaded.data[1], qv.data[1]);
        }

        let _ = std::fs::remove_file(&path);
    }
}
