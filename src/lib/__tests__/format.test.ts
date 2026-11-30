import { describe, expect, it } from 'vitest';

import { formatEditedAt, formatWordCount, greeting, previewSafeName, shortenPath } from '@/lib/format';
import {
  BOOK_STATUS_LABELS,
  COVER_PRESETS,
  describeError,
  THEME_GROUPS,
  THEME_IDS,
  THEME_LABELS,
} from '@/types/ipc';

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

describe('字数格式化', () => {
  it('使用千分位分隔', () => {
    expect(formatWordCount(128460)).toBe('128,460');
    expect(formatWordCount(0)).toBe('0');
    expect(formatWordCount(999)).toBe('999');
    expect(formatWordCount(1_000_000)).toBe('1,000,000');
  });
});

describe('编辑时间展示', () => {
  const now = new Date(2026, 10, 21, 15, 30, 0); // 2026-11-21 15:30

  it('一分钟内显示刚刚编辑', () => {
    expect(formatEditedAt(now.getTime() - 30 * 1000, now)).toBe('刚刚编辑');
  });

  it('当天一小时内显示分钟数', () => {
    expect(formatEditedAt(now.getTime() - 12 * MINUTE, now)).toBe('12 分钟前编辑');
  });

  it('当天超过一小时显示具体时刻', () => {
    expect(formatEditedAt(new Date(2026, 10, 21, 10, 24).getTime(), now)).toBe('今天 10:24 编辑');
  });

  it('前一天显示昨天编辑', () => {
    expect(formatEditedAt(now.getTime() - DAY, now)).toBe('昨天编辑');
  });

  it('一周内显示天数', () => {
    expect(formatEditedAt(now.getTime() - 3 * DAY, now)).toBe('3 天前编辑');
  });

  it('同年较早显示月日', () => {
    expect(formatEditedAt(new Date(2026, 7, 12, 9, 0).getTime(), now)).toBe('8 月 12 日编辑');
  });

  it('跨年显示完整年月日', () => {
    expect(formatEditedAt(new Date(2024, 7, 12).getTime(), now)).toBe('2024 年 8 月 12 日编辑');
  });

  it('非法时间戳回退', () => {
    expect(formatEditedAt(0, now)).toBe('尚未编辑');
    expect(formatEditedAt(Number.NaN, now)).toBe('尚未编辑');
  });
});

describe('路���缩写', () => {
  it('短路径原样返回', () => {
    expect(shortenPath('D:/Writing')).toBe('D:/Writing');
  });

  it('长路径折叠中间层级并保留盘符', () => {
    const short = shortenPath('D:/Writing/MewseLibrary/雾港来信', 3);
    expect(short).toBe('D:/…/MewseLibrary/雾港来信');
  });

  it('兼容反斜杠输入', () => {
    const short = shortenPath('D:\\Writing\\MewseLibrary\\雾港来信', 3);
    expect(short).toBe('D:/…/MewseLibrary/雾港来信');
  });

  it('空路径安全', () => {
    expect(shortenPath('')).toBe('');
  });
});

describe('文件名安全预览（与 Rust sanitize_title 口径一致）', () => {
  it('替换 Windows 半角非法字符', () => {
    expect(previewSafeName('雾港/来信：第一卷')).toBe('雾港 来信：第一卷');
  });

  it('保留全角冒号等合法中文字符', () => {
    expect(previewSafeName('第一章？')).toBe('第一章？');
  });

  it('压缩空白并裁剪首尾点号', () => {
    expect(previewSafeName('  旧   灯塔..  ')).toBe('旧 灯塔');
  });

  it('全部非法字符时为空串', () => {
    expect(previewSafeName('///')).toBe('');
  });
});

describe('问候语', () => {
  it('按时段返回', () => {
    expect(greeting(new Date(2026, 0, 1, 3))).toBe('夜深了');
    expect(greeting(new Date(2026, 0, 1, 9))).toBe('上午好');
    expect(greeting(new Date(2026, 0, 1, 15))).toBe('下午好');
    expect(greeting(new Date(2026, 0, 1, 21))).toBe('晚上好');
  });
});

describe('主题常量', () => {
  it('六套主题与六套封面均有四字中文名且分组完整', () => {
    expect([...THEME_IDS]).toEqual(['paper', 'white', 'green', 'dark', 'rain', 'theater']);
    expect(THEME_LABELS).toEqual({
      paper: '旧日书店',
      white: '晴日明窗',
      green: '林荫小道',
      dark: '冷月海港',
      rain: '琥珀书房',
      theater: '午夜剧场',
    });
    for (const id of THEME_IDS) {
      expect([...THEME_LABELS[id]]).toHaveLength(4);
    }
    const grouped = THEME_GROUPS.flatMap((group) => group.themes);
    expect(grouped).toEqual([...THEME_IDS]);
    expect(COVER_PRESETS.map((preset) => preset.id)).toEqual([
      'tide',
      'mountain',
      'summer',
      'terracotta',
      'moonlight',
      'twilight',
    ]);
  });

  it('连载状态三态齐全', () => {
    expect(Object.keys(BOOK_STATUS_LABELS)).toEqual(['serializing', 'completed', 'paused']);
  });
});

describe('错误文案映射', () => {
  it('按错误码给出可读中文', () => {
    expect(
      describeError({ code: 'NAME_CONFLICT', detail: { target: '书库中已存在同名作品：雾港来信' } }),
    ).toContain('名称已存在');
    expect(
      describeError({ code: 'FILE_LOCKED', detail: { path: 'D:/a.txt' } }),
    ).toContain('被其他程序占用');
    expect(describeError({ code: 'UNRESOLVED_CONFLICT_BLOCKING' })).toContain('版本冲突');
  });

  it('优先使用后端提供的 message', () => {
    expect(describeError({ code: 'INTERNAL_IO', message: '磁盘已满' })).toBe('磁盘已满');
  });

  it('字符串错误直接透传', () => {
    expect(describeError('自定义错误')).toBe('自定义错误');
  });

  it('未知形态回退到通用文案', () => {
    expect(describeError(null)).toBe('发生未知错误');
    expect(describeError({ code: 'INTERNAL_IO' })).toContain('读写失败');
  });
});
