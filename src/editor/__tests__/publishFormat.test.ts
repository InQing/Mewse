import { describe, expect, it } from 'vitest';

import { appendAuthorNote, formatForPublish, formatForPure } from '@/utils/publishFormat';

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

  it('可选在导出末尾附加「作者的话」且空作话不污染正文', () => {
    expect(appendAuthorNote('正文内容。', '   ')).toBe('正文内容。');
    expect(appendAuthorNote('正文内容。', '感谢追读~')).toBe(
      '正文内容。\n\n---\n作者的话：\n感谢追读~',
    );
  });
});
