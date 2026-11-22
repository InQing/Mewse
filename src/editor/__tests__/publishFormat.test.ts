import { describe, expect, it } from 'vitest';

import { formatForPublish, formatForPure } from '@/utils/publishFormat';

describe('发布格式预设 4 项规则与双模式导出校验', () => {
  const sample = '　　第一段。\n---\n第二段。';

  it('全部开启：段首全角空格、段间空行、首行标题、*** 分割线', () => {
    const result = formatForPublish('雨夜来客', sample, {
      indentFullWidth: true,
      blankLineBetweenParagraphs: true,
      prependTitle: true,
      dividerStyle: '***',
    });
    expect(result).toBe('雨夜来客\n\n　　第一段。\n\n***\n\n　　第二段。');
  });

  it('分割线选择「空行」时不产生多余连续空行', () => {
    const result = formatForPublish('雨夜来客', sample, {
      indentFullWidth: false,
      blankLineBetweenParagraphs: false,
      prependTitle: false,
      dividerStyle: '空行',
    });
    expect(result).toBe('第一段。\n\n第二段。');
  });

  it('分割线选择「———」且关闭缩进与标题', () => {
    const result = formatForPublish('雨夜来客', sample, {
      indentFullWidth: false,
      blankLineBetweenParagraphs: false,
      prependTitle: false,
      dividerStyle: '———',
    });
    expect(result).toBe('第一段。\n———\n第二段。');
  });

  it('纯净原稿模式保留原始换行与 --- 且支持可选首行标题', () => {
    const raw = '第一段\n---\n第二段';
    expect(formatForPure('第一章', raw, true)).toBe('第一章\n\n第一段\n---\n第二段');
    expect(formatForPure('第一章', raw, false)).toBe(raw);
  });
});
