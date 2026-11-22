import type { HeatmapDay, HeatmapResult } from '@/types/ipc';

/**
 * 码字热力图日历的纯计算层（需求 FR-6.4、功能设计 §6.2、UI 设计 §5.5）。
 *
 * 后端只返回“有记录的日期”，前端负责铺满全年网格；
 * 这里所有函数无副作用，便于 Vitest 直接覆盖边界（闰年、周起始、跨月）。
 */

/** 5 档色阶阈值文案，与后端 `stats::heatmap` 的 level 计算严格一致。 */
export const HEATMAP_LEVEL_LEGEND: { level: number; label: string }[] = [
  { level: 0, label: '0' },
  { level: 1, label: '<200' },
  { level: 2, label: '<500' },
  { level: 3, label: '<1000' },
  { level: 4, label: '≥1000' },
];

/** 单日格子（含无记录日期）。 */
export interface HeatmapCell {
  date: string;
  words: number;
  level: number;
  /** 是否属于当前查询年份（网格首尾可能包含上/下一年补位）。 */
  inYear: boolean;
}

/**
 * 5 档色阶阈值（与后端 `stats::heatmap` 严格一致的唯一口径）。
 *
 * `0 字=0`、`1..=199=1`、`200..=499=2`、`500..=999=3`、`≥1000=4`；
 * 展示口径负值一律记 0。
 */
export function heatmapLevel(words: number): number {
  if (!Number.isFinite(words) || words <= 0) return 0;
  if (words < 200) return 1;
  if (words < 500) return 2;
  if (words < 1000) return 3;
  return 4;
}

/** 构造单个热力格（展示口径：负值记 0）。 */
export function buildHeatmapDay(date: string, rawWords: number): HeatmapDay & { level: number } {
  const words = Math.max(0, Math.trunc(rawWords));
  return { date, words, level: heatmapLevel(words) };
}

/** 构造 `YYYY-MM-DD` 键（本地时区，与后端自然日口径一致）。 */
export function dateKey(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** 解析 `YYYY-MM-DD`，非法输入返回 `null`。 */
export function parseDateKey(key: string): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(key);
  if (!match) return null;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(year, month - 1, day);
  if (date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) {
    return null;
  }
  return date;
}

/**
 * 把一年铺成 GitHub 风格的周列网格。
 *
 * - 每周从**周一**开始（中文用户习惯），首列可能包含上一年末尾若干天补位；
 * - 补齐到整周，因此最后一列也可能包含下一年开头；
 * - 返回值为 `weeks[weekIndex][dayOfWeek]`，缺失位置用 `null` 占位。
 */
export function buildYearGrid(result: HeatmapResult): (HeatmapCell | null)[][] {
  const lookup = new Map<string, HeatmapDay>();
  for (const day of result.days) lookup.set(day.date, day);

  const firstDay = new Date(result.year, 0, 1);
  const lastDay = new Date(result.year, 11, 31);
  // 周一为 0，周日为 6。
  const leading = (firstDay.getDay() + 6) % 7;
  const start = new Date(firstDay);
  start.setDate(start.getDate() - leading);

  const weeks: (HeatmapCell | null)[][] = [];
  const cursor = new Date(start);
  while (cursor <= lastDay || weeks.length === 0 || weeks[weeks.length - 1]?.length !== 7) {
    const week: (HeatmapCell | null)[] = [];
    for (let i = 0; i < 7; i++) {
      const key = dateKey(cursor);
      const inYear = cursor.getFullYear() === result.year;
      const hit = lookup.get(key);
      week.push({
        date: key,
        words: hit?.words ?? 0,
        level: hit?.level ?? 0,
        inYear,
      });
      cursor.setDate(cursor.getDate() + 1);
    }
    weeks.push(week);
    if (weeks.length > 60) break; // 防御性上限：不可能超过 54 列。
  }
  return weeks;
}

/** 某月的月份标签（1–12）；用于网格上方的月份刻度。 */
export function monthLabels(result: HeatmapResult): { weekIndex: number; label: string }[] {
  const firstDay = new Date(result.year, 0, 1);
  const labels: { weekIndex: number; label: string }[] = [];
  const leading = (firstDay.getDay() + 6) % 7;
  for (let month = 0; month < 12; month++) {
    const date = new Date(result.year, month, 1);
    const offsetDays = Math.round((date.getTime() - firstDay.getTime()) / 86_400_000);
    const weekIndex = Math.floor((offsetDays + leading) / 7);
    labels.push({ weekIndex, label: `${month + 1}月` });
  }
  return labels;
}

/** 单日强度对应的 CSS 变量（0 档用底色，4 档最深）。 */
export const HEATMAP_LEVEL_VAR: Record<number, string> = {
  0: 'var(--line)',
  1: 'color-mix(in srgb, var(--p-action) 18%, var(--card))',
  2: 'color-mix(in srgb, var(--p-action) 38%, var(--card))',
  3: 'color-mix(in srgb, var(--p-action) 62%, var(--card))',
  4: 'var(--p-action)',
};

/** 悬停/点击格的提示文案。 */
export function describeHeatmapCell(cell: HeatmapCell): string {
  if (!cell.inYear) return cell.date;
  if (cell.words <= 0) return `${cell.date} · 未写作`;
  return `${cell.date} · ${cell.words.toLocaleString()} 字`;
}

/**
 * 连续创作天数（展示口径）：后端已给出 `currentStreak`，这里再做一次本地校验，
 * 用于“今天尚未写作但昨天有产出”时仍然显示连续天数。
 */
export function recalcCurrentStreak(days: HeatmapDay[], todayKey: string): number {
  const active = new Set(days.filter((day) => day.words > 0).map((day) => day.date));
  const today = parseDateKey(todayKey);
  if (!today) return 0;
  const cursor = new Date(today);
  if (!active.has(todayKey)) {
    cursor.setDate(cursor.getDate() - 1);
    if (!active.has(dateKey(cursor))) return 0;
  }
  let streak = 0;
  while (active.has(dateKey(cursor))) {
    streak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  return streak;
}

/** 展示用汇总：补齐“最佳单日”缺失时的兜底。 */
export function summarizeHeatmap(result: HeatmapResult): {
  totalWords: number;
  monthWords: number;
  currentStreak: number;
  longestStreak: number;
  activeDays: number;
  bestDay: HeatmapDay | null;
} {
  const bestDay =
    result.bestDay ??
    result.days.reduce<HeatmapDay | null>(
      (best, day) => (best === null || day.words > best.words ? day : best),
      null,
    );
  return {
    totalWords: result.totalWords,
    monthWords: result.monthWords,
    currentStreak: result.currentStreak,
    longestStreak: result.longestStreak,
    activeDays: result.activeDays,
    bestDay,
  };
}
