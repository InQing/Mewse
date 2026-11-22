//! 每日码字热力图聚合（需求 FR-6.4、功能设计 §6.2）。
//!
//! **数据来源**：只读各作品 `_meta/daily_stats.json` 的 `days[date].devices[*].bookNetDelta`，
//! 跨设备同日求和（多设备零冲突叠加）、跨作品按日期相加；账本本身的真实值不做任何改写。
//!
//! **展示口径**：
//! - 单日求和为负时该日展示为 `0`（大幅删稿不污染色阶），但仍算作「有记录」的日期；
//! - 5 档色阶 `0 / 1 / 2 / 3 / 4` 对应 `0 字 / 1–199 / 200–499 / 500–999 / ≥1000`，
//!   阈值以 [`HEATMAP_LEVEL_MIN_WORDS`] 导出，前端图例须与之严格一致；
//! - `days` 只包含查询年内**账本里有记录**的日期，前端自行铺满全年网格；
//! - `monthWords` 统一取「查询年 12 月」的累计（与前端演示数据、年视图末尾月份一致；
//!   查询非本年时同样是该年最后一个月，不做「当前月」特判）；
//! - `currentStreak` 从 `today_key` 向前回溯：今天有产出则含今天，今天没有但昨天有则从昨天起算，
//!   否则为 0；统计范围限定在查询年有记录的日期集合内（查询历史年份时通常为 0）。

use std::collections::{BTreeMap, BTreeSet};
use std::path::Path;

use chrono::{Days, NaiveDate};
use serde::{Deserialize, Serialize};

use crate::book::library::list_books;
use crate::book::meta::BookLayout;
use crate::book::tree::find_book;
use crate::error::MewseError;
use crate::error::Result;
use crate::stats::DailyStats;

/// 5 档色阶各自的最小有效字数（下标即档位）。
///
/// `0 → 0`、`1 → 1`、`2 → 200`、`3 → 500`、`4 → 1000`；
/// 前端图例「1 档 <200、2 档 <500、3 档 <1000、4 档 ≥1000」与此严格对应。
pub const HEATMAP_LEVEL_MIN_WORDS: [i64; 5] = [0, 1, 200, 500, 1000];
/// 色阶档位数量（含 0 档）。
pub const HEATMAP_LEVEL_COUNT: u8 = 5;

/// 单个自然日的聚合结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeatmapDay {
    /// 自然日键 `YYYY-MM-DD`。
    pub date: String,
    /// 展示口径字数（负值已归 0）。
    pub words: i64,
    /// 色阶档位 `0..=4`，前端可直接映射颜色。
    pub level: u8,
}

/// 一次热力图查询结果。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HeatmapResult {
    pub year: i32,
    /// `workspace`（书库汇总）或 `book`（单部作品）。
    pub scope: String,
    pub book_id: Option<String>,
    pub book_title: Option<String>,
    /// 只包含查询年内账本有记录的日期，按日期升序。
    pub days: Vec<HeatmapDay>,
    pub total_words: i64,
    /// 查询年 12 月的累计展示字数。
    pub month_words: i64,
    /// 连续创作天数：截至今天，或截至昨天（今天尚未产出时）。
    pub current_streak: u32,
    /// 查询年内最长的连续创作天数。
    pub longest_streak: u32,
    /// 年内单日产出最高者；并列取较晚日期。无记录时为 `None`。
    pub best_day: Option<HeatmapDay>,
    /// 有产出（`words > 0`）的天数。
    pub active_days: u32,
}

/// 按展示口径把单日字数映射为 0–4 档。
pub fn heatmap_level(words: i64) -> u8 {
    let words = words.max(0);
    if words >= HEATMAP_LEVEL_MIN_WORDS[4] {
        4
    } else if words >= HEATMAP_LEVEL_MIN_WORDS[3] {
        3
    } else if words >= HEATMAP_LEVEL_MIN_WORDS[2] {
        2
    } else if words >= HEATMAP_LEVEL_MIN_WORDS[1] {
        1
    } else {
        0
    }
}

/// 构建年度热力图。
///
/// - `book_filter = None`：汇总书库内全部作品（`scope = "workspace"`）；
/// - `book_filter = Some(bookId)`：只统计该作品（`scope = "book"`，作品不存在时报错）；
/// - 只读磁盘，不写入任何文件；单个作品的 `daily_stats.json` 损坏时回退为空账本并继续聚合。
pub fn build_heatmap(
    workspace_root: &Path,
    book_filter: Option<&str>,
    year: i32,
    today_key: &str,
) -> Result<HeatmapResult> {
    let mut raw: BTreeMap<String, i64> = BTreeMap::new();
    let (scope, book_id, book_title) = match book_filter {
        Some(book_id) => {
            let (book_root, meta) = find_book(workspace_root, book_id)?;
            accumulate_book(&BookLayout::new(&book_root), year, &mut raw)?;
            ("book".to_string(), Some(meta.book_id), Some(meta.title))
        }
        None => {
            for summary in list_books(workspace_root)? {
                let layout = BookLayout::new(Path::new(&summary.folder_path));
                accumulate_book(&layout, year, &mut raw)?;
            }
            ("workspace".to_string(), None, None)
        }
    };

    let days: Vec<HeatmapDay> = raw
        .into_iter()
        // 展示口径：负值记 0（账本真实值不改动），日期本身仍保留在「有记录」集合里。
        .map(|(date, words)| {
            let words = words.max(0);
            HeatmapDay {
                date,
                words,
                level: heatmap_level(words),
            }
        })
        .collect();

    let total_words = days.iter().map(|day| day.words).sum();
    let month_prefix = format!("{year:04}-12-");
    let month_words = days
        .iter()
        .filter(|day| day.date.starts_with(&month_prefix))
        .map(|day| day.words)
        .sum();
    let active: BTreeSet<String> = days
        .iter()
        .filter(|day| day.words > 0)
        .map(|day| day.date.clone())
        .collect();
    let active_days = active.len() as u32;
    let best_day = days
        .iter()
        // 日期升序遍历，`>` 保证并列时保留较晚日期。
        .fold(None::<&HeatmapDay>, |best, day| match best {
            Some(current) if current.words > day.words => Some(current),
            _ => Some(day),
        })
        .filter(|day| day.words > 0)
        .cloned();

    Ok(HeatmapResult {
        year,
        scope,
        book_id,
        book_title,
        current_streak: current_streak(&active, today_key),
        longest_streak: longest_streak(&active),
        best_day,
        active_days,
        days,
        total_words,
        month_words,
    })
}

/// 把单部作品在查询年内的每日净增累加进 `raw`（同一天跨作品相加）。
fn accumulate_book(layout: &BookLayout, year: i32, raw: &mut BTreeMap<String, i64>) -> Result<()> {
    let stats = DailyStats::load_or_default(&layout.daily_stats_file())?;
    let prefix = format!("{year:04}-");
    for (date, bucket) in &stats.days {
        if !date.starts_with(&prefix) {
            continue;
        }
        let sum: i64 = bucket.devices.values().map(|dev| dev.book_net_delta).sum();
        if sum == 0 {
            // 零净增也视为「有记录」，保留 0 字格子以贴合账本语义。
            raw.entry(date.clone()).or_insert(0);
            continue;
        }
        *raw.entry(date.clone()).or_insert(0) += sum;
    }
    Ok(())
}

/// 连续创作天数：从今天（或昨天）向前回溯，只统计 `words > 0` 的日期。
fn current_streak(active: &BTreeSet<String>, today_key: &str) -> u32 {
    let Ok(today) = NaiveDate::parse_from_str(today_key, "%Y-%m-%d") else {
        return 0;
    };
    // 今天尚未写作不算断：从昨天起算。
    let mut cursor = if active.contains(&today.format("%Y-%m-%d").to_string()) {
        Some(today)
    } else {
        today.checked_sub_days(Days::new(1))
    };
    let mut streak = 0u32;
    while let Some(day) = cursor {
        let key = day.format("%Y-%m-%d").to_string();
        if !active.contains(&key) {
            break;
        }
        streak += 1;
        cursor = day.checked_sub_days(Days::new(1));
    }
    streak
}

/// 年内最长连续创作天数（基于已排序的活跃日期集合）。
fn longest_streak(active: &BTreeSet<String>) -> u32 {
    let mut longest = 0u32;
    let mut run = 0u32;
    let mut previous: Option<NaiveDate> = None;
    for key in active {
        let Ok(date) = NaiveDate::parse_from_str(key, "%Y-%m-%d") else {
            // 非法日期键不参与连续统计，也不打断已有段落。
            continue;
        };
        run = match previous {
            Some(prev) if prev.checked_add_days(Days::new(1)) == Some(date) => run + 1,
            _ => 1,
        };
        longest = longest.max(run);
        previous = Some(date);
    }
    longest
}

/// 供 IPC 层复用的入口校验：年份必须在合理范围内。
pub fn validate_year(year: i32) -> Result<i32> {
    if (1970..=9999).contains(&year) {
        Ok(year)
    } else {
        Err(MewseError::invalid_file_name(format!("年份不合法：{year}")))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::library::{create_book, mount_workspace, CreateBookInput};
    use crate::fs::encoding::write_plain_text;
    use std::path::PathBuf;

    const T0: i64 = 1_795_000_000_000;

    fn workspace() -> tempfile::TempDir {
        let dir = crate::test_support::tempdir();
        mount_workspace(dir.path()).unwrap();
        dir
    }

    fn new_book(root: &Path, title: &str) -> String {
        create_book(
            root,
            CreateBookInput {
                title: title.to_string(),
                author: String::new(),
                summary: String::new(),
                status: "serializing".to_string(),
                cover_preset: "tide".to_string(),
            },
            T0,
        )
        .unwrap()
        .book_id
    }

    fn book_dir(root: &Path, title: &str) -> PathBuf {
        root.join(title)
    }

    /// 直接写入账本：`(day, device, book_net_delta)`。
    fn write_stats(root: &Path, title: &str, rows: &[(&str, &str, i64)]) {
        let layout = BookLayout::new(book_dir(root, title));
        std::fs::create_dir_all(layout.meta_dir()).unwrap();
        let mut stats = DailyStats::load_or_default(&layout.daily_stats_file()).unwrap();
        for (day, device, delta) in rows {
            stats.record_doc_delta(day, device, "doc-ignored", *delta, T0);
        }
        stats.save(&layout.daily_stats_file()).unwrap();
    }

    fn days_map(result: &HeatmapResult) -> BTreeMap<String, i64> {
        result
            .days
            .iter()
            .map(|day| (day.date.clone(), day.words))
            .collect()
    }

    #[test]
    fn level_thresholds_match_legend() {
        assert_eq!(heatmap_level(0), 0);
        assert_eq!(heatmap_level(-120), 0);
        assert_eq!(heatmap_level(1), 1);
        assert_eq!(heatmap_level(199), 1);
        assert_eq!(heatmap_level(200), 2);
        assert_eq!(heatmap_level(499), 2);
        assert_eq!(heatmap_level(500), 3);
        assert_eq!(heatmap_level(999), 3);
        assert_eq!(heatmap_level(1000), 4);
        assert_eq!(heatmap_level(12_345), 4);
        assert_eq!(HEATMAP_LEVEL_MIN_WORDS, [0, 1, 200, 500, 1000]);
    }

    #[test]
    fn multi_device_same_day_is_summed() {
        let dir = workspace();
        new_book(dir.path(), "雾港来信");
        write_stats(
            dir.path(),
            "雾港来信",
            &[
                ("2026-03-01", "dev-a", 400),
                ("2026-03-01", "dev-b", 350),
                ("2026-03-02", "dev-a", 100),
            ],
        );

        let result = build_heatmap(dir.path(), None, 2026, "2026-11-22").unwrap();
        let map = days_map(&result);
        assert_eq!(map.get("2026-03-01"), Some(&750));
        assert_eq!(map.get("2026-03-02"), Some(&100));
        assert_eq!(result.total_words, 850);
        assert_eq!(result.active_days, 2);
        // 750 字落在 3 档（500–999）。
        assert_eq!(
            result
                .days
                .iter()
                .find(|d| d.date == "2026-03-01")
                .unwrap()
                .level,
            3
        );
    }

    #[test]
    fn workspace_scope_sums_across_books() {
        let dir = workspace();
        new_book(dir.path(), "雾港来信");
        new_book(dir.path(), "远海纪");
        write_stats(dir.path(), "雾港来信", &[("2026-05-04", "dev-a", 1200)]);
        write_stats(
            dir.path(),
            "远海纪",
            &[("2026-05-04", "dev-b", 300), ("2026-05-05", "dev-b", -50)],
        );

        let result = build_heatmap(dir.path(), None, 2026, "2026-05-05").unwrap();
        assert_eq!(result.scope, "workspace");
        assert!(result.book_id.is_none());
        assert!(result.book_title.is_none());
        let map = days_map(&result);
        assert_eq!(map.get("2026-05-04"), Some(&1500));
        // 负值展示归 0，但日期仍留在有记录集合里。
        assert_eq!(map.get("2026-05-05"), Some(&0));
        assert_eq!(result.total_words, 1500);
        assert_eq!(result.active_days, 1);
        assert_eq!(result.best_day.as_ref().unwrap().date, "2026-05-04");
        assert_eq!(result.best_day.as_ref().unwrap().level, 4);
    }

    #[test]
    fn negative_days_are_displayed_as_zero() {
        let dir = workspace();
        new_book(dir.path(), "雾港来信");
        write_stats(
            dir.path(),
            "雾港来信",
            &[("2026-06-01", "dev-a", -900), ("2026-06-02", "dev-a", 320)],
        );

        let result = build_heatmap(dir.path(), None, 2026, "2026-06-02").unwrap();
        let first = result.days.iter().find(|d| d.date == "2026-06-01").unwrap();
        assert_eq!(first.words, 0);
        assert_eq!(first.level, 0);
        assert_eq!(result.total_words, 320);
        assert_eq!(result.active_days, 1);
        // 最佳单日不会选中被归零的负值日。
        assert_eq!(result.best_day.as_ref().unwrap().date, "2026-06-02");
    }

    #[test]
    fn other_years_are_filtered_out() {
        let dir = workspace();
        new_book(dir.path(), "雾港来信");
        write_stats(
            dir.path(),
            "雾港来信",
            &[
                ("2025-12-31", "dev-a", 800),
                ("2026-01-01", "dev-a", 200),
                ("2027-01-01", "dev-a", 999),
            ],
        );

        let result = build_heatmap(dir.path(), None, 2026, "2026-01-01").unwrap();
        let map = days_map(&result);
        assert_eq!(map.len(), 1);
        assert_eq!(map.get("2026-01-01"), Some(&200));
        assert_eq!(result.total_words, 200);
        // 月份累计统一取查询年 12 月（本用例 12 月无记录）。
        assert_eq!(result.month_words, 0);

        let with_december = build_heatmap(dir.path(), None, 2025, "2025-12-31").unwrap();
        assert_eq!(with_december.month_words, 800);
        assert_eq!(with_december.total_words, 800);
    }

    #[test]
    fn streaks_span_months_and_allow_today_without_output() {
        let dir = workspace();
        new_book(dir.path(), "雾港来信");
        // 2026-01-30、01-31、02-01 连续三天；另有一段 03-05..03-09 共五天。
        write_stats(
            dir.path(),
            "雾港来信",
            &[
                ("2026-01-30", "dev-a", 100),
                ("2026-01-31", "dev-a", 100),
                ("2026-02-01", "dev-a", 100),
                ("2026-03-05", "dev-a", 100),
                ("2026-03-06", "dev-a", 100),
                ("2026-03-07", "dev-a", 100),
                ("2026-03-08", "dev-a", 100),
                ("2026-03-09", "dev-a", 100),
                // 负值日不参与连续统计。
                ("2026-03-10", "dev-a", -100),
            ],
        );

        // 今天 = 02-02（当天尚无产出）→ 从 02-01 回溯 = 3 天。
        let result = build_heatmap(dir.path(), None, 2026, "2026-02-02").unwrap();
        assert_eq!(result.current_streak, 3);
        assert_eq!(result.longest_streak, 5);

        // 今天 = 02-03，昨天（02-02）也无产出 → 0。
        let result = build_heatmap(dir.path(), None, 2026, "2026-02-03").unwrap();
        assert_eq!(result.current_streak, 0);
        assert_eq!(result.longest_streak, 5);

        // 今天 = 03-10（负值日），昨天 03-09 有产出 → 从昨天起算 5 天。
        let result = build_heatmap(dir.path(), None, 2026, "2026-03-10").unwrap();
        assert_eq!(result.current_streak, 5);
        assert_eq!(result.longest_streak, 5);

        // 今天恰在有产出的日子 → 含今天。
        let result = build_heatmap(dir.path(), None, 2026, "2026-03-09").unwrap();
        assert_eq!(result.current_streak, 5);
    }

    #[test]
    fn best_day_prefers_later_date_on_tie() {
        let dir = workspace();
        new_book(dir.path(), "雾港来信");
        write_stats(
            dir.path(),
            "雾港来信",
            &[
                ("2026-04-02", "dev-a", 900),
                ("2026-04-09", "dev-a", 900),
                ("2026-04-05", "dev-a", 100),
            ],
        );
        let result = build_heatmap(dir.path(), None, 2026, "2026-04-09").unwrap();
        assert_eq!(result.best_day.as_ref().unwrap().date, "2026-04-09");
        assert_eq!(result.best_day.as_ref().unwrap().words, 900);
    }

    #[test]
    fn book_filter_limits_scope_to_one_book() {
        let dir = workspace();
        let fog = new_book(dir.path(), "雾港来信");
        new_book(dir.path(), "远海纪");
        write_stats(dir.path(), "雾港来信", &[("2026-07-01", "dev-a", 600)]);
        write_stats(dir.path(), "远海纪", &[("2026-07-01", "dev-a", 400)]);

        let all = build_heatmap(dir.path(), None, 2026, "2026-07-01").unwrap();
        assert_eq!(all.total_words, 1000);

        let one = build_heatmap(dir.path(), Some(&fog), 2026, "2026-07-01").unwrap();
        assert_eq!(one.scope, "book");
        assert_eq!(one.book_id.as_deref(), Some(fog.as_str()));
        assert_eq!(one.book_title.as_deref(), Some("雾港来信"));
        assert_eq!(one.total_words, 600);
        assert_eq!(days_map(&one).get("2026-07-01"), Some(&600));

        let err = build_heatmap(dir.path(), Some("book-missing"), 2026, "2026-07-01").unwrap_err();
        assert!(matches!(err, MewseError::WorkspaceNotFound { .. }));
    }

    #[test]
    fn no_stats_at_all_returns_empty_result() {
        let dir = workspace();
        new_book(dir.path(), "雾港来信");
        let result = build_heatmap(dir.path(), None, 2026, "2026-11-22").unwrap();
        assert!(result.days.is_empty());
        assert_eq!(result.total_words, 0);
        assert_eq!(result.month_words, 0);
        assert_eq!(result.current_streak, 0);
        assert_eq!(result.longest_streak, 0);
        assert!(result.best_day.is_none());
        assert_eq!(result.active_days, 0);

        // 空书库也不报错。
        let empty = workspace();
        let result = build_heatmap(empty.path(), None, 2026, "2026-11-22").unwrap();
        assert!(result.days.is_empty());
    }

    #[test]
    fn days_are_sorted_and_cover_month_total() {
        let dir = workspace();
        new_book(dir.path(), "雾港来信");
        write_stats(
            dir.path(),
            "雾港来信",
            &[
                ("2026-12-31", "dev-a", 120),
                ("2026-12-01", "dev-a", 80),
                ("2026-11-30", "dev-a", 60),
            ],
        );
        let result = build_heatmap(dir.path(), None, 2026, "2026-12-31").unwrap();
        let dates: Vec<&str> = result.days.iter().map(|d| d.date.as_str()).collect();
        assert_eq!(dates, vec!["2026-11-30", "2026-12-01", "2026-12-31"]);
        assert_eq!(result.month_words, 200);
        assert_eq!(result.total_words, 260);
    }

    #[test]
    fn malformed_daily_stats_falls_back_to_empty_ledger() {
        let dir = workspace();
        new_book(dir.path(), "雾港来信");
        let layout = BookLayout::new(book_dir(dir.path(), "雾港来信"));
        write_plain_text(&layout.daily_stats_file(), "<<<not json at all").unwrap();
        let result = build_heatmap(dir.path(), None, 2026, "2026-11-22").unwrap();
        assert!(result.days.is_empty());
    }

    #[test]
    fn invalid_year_is_rejected_by_helper() {
        assert_eq!(validate_year(2026).unwrap(), 2026);
        assert!(validate_year(0).is_err());
        assert!(validate_year(10_000).is_err());
    }
}
