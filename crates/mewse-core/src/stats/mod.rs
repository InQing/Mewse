//! 字数统计口径（前后端 1:1 对齐）与按自然日 / 设备 ID 分桶的码字净增账本。
//!
//! 口径规范（需求 FR-6.1、功能设计 §6.1、架构设计 §7.4）：
//! - **有效字数（effective）**：汉字 + 中英文标点符号 + 英文字母/数字等所有非空白可见字符；
//!   严格剔除所有空白字符（全角空格 `\u{3000}`、半角空格、制表符、换行符）与独占一行的场景分割线 `---`。
//! - **纯汉字数（cjk）**：仅统计 CJK 统一汉字及扩展区字符（不含标点、字母与数字）。
//! - **每日码字账本**：`_meta/daily_stats.json` 按 `YYYY-MM-DD -> deviceId` 分桶记账，
//!   跨设备合并零冲突；导入/删除/恢复不计入当日净增（由 `countedBaseline` 隔离）。

use std::collections::BTreeMap;
use std::path::Path;

use chrono::Local;
use serde::{Deserialize, Serialize};

use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::atomic_write;
use crate::fs::encoding::normalize_newlines;

pub mod heatmap;

pub use heatmap::{
    build_heatmap, heatmap_level, HeatmapDay, HeatmapResult, HEATMAP_LEVEL_COUNT,
    HEATMAP_LEVEL_MIN_WORDS,
};

/// 每日统计 Schema 版本。
pub const DAILY_STATS_SCHEMA_VERSION: u32 = 1;

fn default_schema_version() -> u32 {
    DAILY_STATS_SCHEMA_VERSION
}

/// 单词统计结果：有效字数与纯汉字数。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WordStats {
    pub effective: u64,
    pub cjk: u64,
}

/// 判断字符是否为纯汉字（CJK 统一汉字与扩展区）。
pub fn is_cjk_han(ch: char) -> bool {
    matches!(
        ch as u32,
        0x3400..=0x4DBF
            | 0x4E00..=0x9FFF
            | 0xF900..=0xFAFF
            | 0x20000..=0x2FA1F
    )
}

/// 统计单个自然段文本的字数（独占行 `---` 场景分割线计为 0）。
pub fn count_paragraph_words(line: &str) -> WordStats {
    if line == "---" {
        return WordStats::default();
    }
    let mut effective = 0u64;
    let mut cjk = 0u64;
    for ch in line.chars() {
        if ch.is_whitespace() {
            continue;
        }
        effective += 1;
        if is_cjk_han(ch) {
            cjk += 1;
        }
    }
    WordStats { effective, cjk }
}

/// 统计整篇纯文本正文的有效字数与纯汉字数。
///
/// 统一换行符后按 `\n` 逐段统计，排除独占行 `---`，与前端增量计数器口径严格一致。
pub fn count_text_words(text: &str) -> WordStats {
    let normalized = normalize_newlines(text);
    let mut total = WordStats::default();
    for line in normalized.split('\n') {
        let row = count_paragraph_words(line);
        total.effective += row.effective;
        total.cjk += row.cjk;
    }
    total
}

/// 快捷返回有效字数。
pub fn count_words(text: &str) -> u64 {
    count_text_words(text).effective
}

/// 单台设备在某自然日对一部作品及各文档的净增字数桶。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct DeviceDailyStat {
    pub book_net_delta: i64,
    #[serde(default)]
    pub doc_deltas: BTreeMap<String, i64>,
    pub updated_at: i64,
}

/// 某自然日的全设备统计桶。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Default)]
#[serde(rename_all = "camelCase")]
pub struct DayBucket {
    #[serde(default)]
    pub devices: BTreeMap<String, DeviceDailyStat>,
}

/// 作品 `_meta/daily_stats.json` 账本。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DailyStats {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub days: BTreeMap<String, DayBucket>,
}

impl Default for DailyStats {
    fn default() -> Self {
        Self {
            schema_version: DAILY_STATS_SCHEMA_VERSION,
            days: BTreeMap::new(),
        }
    }
}

impl DailyStats {
    /// 读取 `_meta/daily_stats.json`；文件缺失或损坏时自动备份并回退到空账本，绝不阻断写稿。
    pub fn load_or_default(path: &Path) -> Result<Self> {
        if !path.exists() {
            return Ok(Self::default());
        }
        let bytes = std::fs::read(path).map_err(|e| io_err("读取每日码字统计失败", &e))?;
        if bytes.iter().all(|b| b.is_ascii_whitespace()) {
            return Ok(Self::default());
        }
        match serde_json::from_slice::<Self>(&bytes) {
            Ok(stats) => Ok(stats),
            Err(_) => {
                let backup = path.with_extension("corrupt.json");
                let _ = std::fs::copy(path, backup);
                Ok(Self::default())
            }
        }
    }

    /// 原子落盘 `_meta/daily_stats.json`。
    pub fn save(&self, path: &Path) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|e| MewseError::internal_io(format!("序列化每日统计失败：{e}")))?;
        atomic_write(path, &bytes)
    }

    /// 记录指定设备在指定自然日对单篇文档的有效字数变动（保留真实 `i64` 差值）。
    pub fn record_doc_delta(
        &mut self,
        date_key: &str,
        device_id: &str,
        doc_id: &str,
        delta: i64,
        now_ms: i64,
    ) {
        if delta == 0 {
            return;
        }
        let day = self.days.entry(date_key.to_string()).or_default();
        let dev = day.devices.entry(device_id.to_string()).or_default();
        dev.book_net_delta += delta;
        let doc_entry = dev.doc_deltas.entry(doc_id.to_string()).or_insert(0);
        *doc_entry += delta;
        dev.updated_at = now_ms;
    }

    /// 计算指定自然日内全设备在该文档上的净增字数（展示口径：负值归零）。
    pub fn doc_today_net_delta_display(&self, date_key: &str, doc_id: &str) -> i64 {
        let raw: i64 = self
            .days
            .get(date_key)
            .map(|day| {
                day.devices
                    .values()
                    .filter_map(|dev| dev.doc_deltas.get(doc_id))
                    .sum()
            })
            .unwrap_or(0);
        raw.max(0)
    }

    /// 计算指定自然日内全设备在整部作品上的净增字数（展示口径：负值归零）。
    pub fn book_today_net_delta_display(&self, date_key: &str) -> i64 {
        let raw: i64 = self
            .days
            .get(date_key)
            .map(|day| day.devices.values().map(|dev| dev.book_net_delta).sum())
            .unwrap_or(0);
        raw.max(0)
    }
}

/// 获取本地时区当前自然日键（`YYYY-MM-DD`）。
pub fn today_date_key() -> String {
    Local::now().format("%Y-%m-%d").to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn word_stats_counts_cjk_punctuation_and_latin_consistently() {
        // 汉字 + 标点全部计入有效字数，纯汉字数剔除标点。
        assert_eq!(
            count_text_words("雨停了。"),
            WordStats {
                effective: 4,
                cjk: 3
            }
        );
        assert_eq!(
            count_text_words("「走吧。」"),
            WordStats {
                effective: 5,
                cjk: 2
            }
        );
        // 英文/数字可见字符计入有效字数，空白剔除。
        assert_eq!(
            count_text_words("Hello world 2026"),
            WordStats {
                effective: 14,
                cjk: 0
            }
        );
        // 独占行 `---` 场景分割线不计入字数；段内破折号/连字符正常计入。
        assert_eq!(
            count_text_words("第一段\n---\n第二段——继续\u{3000}。"),
            WordStats {
                effective: 11,
                cjk: 8
            }
        );
        assert_eq!(
            count_text_words("---"),
            WordStats {
                effective: 0,
                cjk: 0
            }
        );
    }

    #[test]
    fn daily_stats_buckets_by_day_and_device_and_clamps_negative_display() {
        let dir = crate::test_support::tempdir();
        let file = dir.path().join("daily_stats.json");
        let mut stats = DailyStats::load_or_default(&file).unwrap();

        stats.record_doc_delta("2026-11-22", "dev-a", "doc-1", 500, 100);
        stats.record_doc_delta("2026-11-22", "dev-b", "doc-1", 300, 120);
        assert_eq!(
            stats.doc_today_net_delta_display("2026-11-22", "doc-1"),
            800
        );
        assert_eq!(stats.book_today_net_delta_display("2026-11-22"), 800);

        // 大幅删稿导致净增为负时，账本保留真实负值但展示归零。
        stats.record_doc_delta("2026-11-22", "dev-a", "doc-2", -1200, 150);
        assert_eq!(stats.doc_today_net_delta_display("2026-11-22", "doc-2"), 0);
        assert_eq!(stats.book_today_net_delta_display("2026-11-22"), 0);

        stats.save(&file).unwrap();
        let reloaded = DailyStats::load_or_default(&file).unwrap();
        assert_eq!(reloaded, stats);
    }
}
