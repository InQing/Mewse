import { describe, expect, it } from 'vitest';

import type { HeatmapDay, HeatmapResult } from '@/types/ipc';
import {
  buildHeatmapDay,
  buildYearGrid,
  dateKey,
  monthLabels,
  parseDateKey,
  recalcCurrentStreak,
  summarizeHeatmap,
} from '@/utils/heatmap';
import {
  canEnableSplit,
  clampSplitRatio,
  countLines,
  describeDiffSummary,
  describeSnapshotTime,
  splitLinesWithOffsets,
  splitMinWidth,
} from '@/utils/writingSession';

function makeResult(year: number, days: HeatmapDay[]): HeatmapResult {
  return {
    year,
    scope: 'workspace',
    bookId: null,
    bookTitle: null,
    days,
    totalWords: days.reduce((sum, day) => sum + day.words, 0),
    monthWords: 0,
    currentStreak: 0,
    longestStreak: 0,
    bestDay: null,
    activeDays: days.length,
  };
}

describe('码字热力图网格与指标', () => {
  it('年度网格按周一开始铺满，且首尾补位正确', () => {
    const result = makeResult(2026, [
      { date: '2026-01-01', words: 320, level: 2 },
      { date: '2026-12-31', words: 1200, level: 4 },
    ]);
    const grid = buildYearGrid(result);
    // 2026-01-01 是周四，因此首列前 3 格为 2025 年补位。
    const firstWeek = grid[0] ?? [];
    expect(firstWeek[0]?.inYear).toBe(false);
    expect(firstWeek[3]?.date).toBe('2026-01-01');
    expect(firstWeek[3]?.inYear).toBe(true);
    expect(firstWeek[3]?.level).toBe(2);

    // 每一列都要满 7 格，且日期连续不重复。
    for (const week of grid) expect(week.length).toBe(7);
    const keys = grid.flat().map((cell) => cell?.date).filter(Boolean) as string[];
    expect(new Set(keys).size).toBe(keys.length);
    expect(keys[0]).toBe('2025-12-29');
    expect(keys.includes('2026-12-31')).toBe(true);
  });

  it('闰年 2 月 29 日能正确铺进网格', () => {
    const result = makeResult(2028, [{ date: '2028-02-29', words: 500, level: 3 }]);
    const keys = buildYearGrid(result)
      .flat()
      .map((cell) => cell?.date);
    expect(keys).toContain('2028-02-29');
  });

  it('无记录年份也能铺出完整网格且全部为 0 档', () => {
    const grid = buildYearGrid(makeResult(2024, []));
    expect(grid.length).toBeGreaterThanOrEqual(52);
    const inYear = grid.flat().filter((cell) => cell?.inYear);
    expect(inYear.every((cell) => cell?.level === 0 && cell.words === 0)).toBe(true);
    expect(inYear.length).toBe(366); // 2024 为闰年
  });

  it('月份刻度落在正确的周列上', () => {
    const labels = monthLabels(makeResult(2026, []));
    expect(labels.length).toBe(12);
    expect(labels[0]?.label).toBe('1月');
    // 月份刻度单调不减，且不超过总列数。
    const grid = buildYearGrid(makeResult(2026, []));
    for (let i = 1; i < labels.length; i++) {
      expect(labels[i]?.weekIndex).toBeGreaterThanOrEqual(labels[i - 1]?.weekIndex ?? 0);
    }
    expect(labels[11]?.weekIndex).toBeLessThan(grid.length);
  });

  it('连续创作天数允许“今天未写但昨天有产出”', () => {
    const days: HeatmapDay[] = [
      { date: '2026-11-19', words: 100, level: 1 },
      { date: '2026-11-20', words: 100, level: 1 },
      { date: '2026-11-21', words: 100, level: 1 },
    ];
    expect(recalcCurrentStreak(days, '2026-11-22')).toBe(3);
    expect(recalcCurrentStreak(days, '2026-11-21')).toBe(3);
    expect(recalcCurrentStreak(days, '2026-11-23')).toBe(0);
  });

  it('展示口径负值归零由 level 表达，汇总指标兜底最佳单日', () => {
    const result = makeResult(2026, [
      { date: '2026-03-01', words: 800, level: 3 },
      { date: '2026-03-02', words: 0, level: 0 },
    ]);
    const summary = summarizeHeatmap(result);
    expect(summary.bestDay?.date).toBe('2026-03-01');
    expect(summary.totalWords).toBe(800);
  });

  it('日期键解析拒绝非法日期', () => {
    expect(parseDateKey('2026-11-22')?.getDate()).toBe(22);
    expect(parseDateKey('2026-02-30')).toBeNull();
    expect(parseDateKey('2026-13-01')).toBeNull();
    expect(parseDateKey('not-a-date')).toBeNull();
    expect(dateKey(new Date(2026, 0, 5))).toBe('2026-01-05');
  });
});

describe('写作会话与双栏尺寸工具', () => {
  it('行偏移切分与后端按 \\n 切行口径一致', () => {
    const { lines, offsets } = splitLinesWithOffsets('第一行\n第二行\n');
    expect(lines).toEqual(['第一行', '第二行', '']);
    expect(offsets).toEqual([0, 4, 8]);
    expect(splitLinesWithOffsets('')).toEqual({ lines: [], offsets: [] });
    expect(countLines('a\nb')).toBe(2);
  });

  it('差异摘要文案无歧义', () => {
    expect(describeDiffSummary({ addedLines: 0, removedLines: 0 })).toBe('与当前正文一致');
    expect(describeDiffSummary({ addedLines: 3, removedLines: 1 })).toBe('新增 3 行 · 删除 1 行');
  });

  it('快照时间文案区分今天、昨天与更早', () => {
    const now = new Date(2026, 10, 22, 20, 30).getTime();
    expect(describeSnapshotTime(now - 20_000, now)).toBe('刚刚');
    expect(describeSnapshotTime(now - 5 * 60_000, now)).toBe('5 分钟前');
    expect(describeSnapshotTime(new Date(2026, 10, 22, 9, 5).getTime(), now)).toBe('今天 09:05');
    expect(describeSnapshotTime(new Date(2026, 10, 21, 23, 0).getTime(), now)).toBe('昨天 23:00');
    expect(describeSnapshotTime(new Date(2026, 10, 2, 8, 3).getTime(), now)).toBe('2026-11-02 08:03');
  });

  it('双栏比例与最小宽度守卫', () => {
    expect(clampSplitRatio(0.05)).toBe(0.2);
    expect(clampSplitRatio(0.95)).toBe(0.8);
    expect(clampSplitRatio(Number.NaN)).toBe(0.46);
    const withSidebar = splitMinWidth(680, { sidebarVisible: true });
    const withoutSidebar = splitMinWidth(680, { sidebarVisible: false });
    expect(withSidebar).toBeGreaterThan(withoutSidebar);
    expect(canEnableSplit(withSidebar, 680, { sidebarVisible: true })).toBe(true);
    expect(canEnableSplit(withSidebar - 1, 680, { sidebarVisible: true })).toBe(false);
    // 版心越大，双栏所需宽度越大。
    expect(splitMinWidth(820, { sidebarVisible: true })).toBeGreaterThan(withSidebar);
  });

  it('buildHeatmapDay 按阈值给出 5 档色阶', () => {
    expect(buildHeatmapDay('2026-01-01', 0).level).toBe(0);
    expect(buildHeatmapDay('2026-01-01', -500).level).toBe(0);
    expect(buildHeatmapDay('2026-01-01', 199).level).toBe(1);
    expect(buildHeatmapDay('2026-01-01', 200).level).toBe(2);
    expect(buildHeatmapDay('2026-01-01', 500).level).toBe(3);
    expect(buildHeatmapDay('2026-01-01', 1000).level).toBe(4);
  });
});
