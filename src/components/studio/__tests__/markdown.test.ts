import { describe, expect, it } from 'vitest';

import { renderSimpleMarkdownHtml } from '@/components/studio/markdown-editor';

describe('renderSimpleMarkdownHtml', () => {
  it('渲染常用标题、引用、列表、加粗与行内代码', () => {
    const md = [
      '# 一级标题',
      '## 二级标题',
      '> 浓雾起时点亮铜灯',
      '- **第一条** `clue`',
      '- 第二条',
      '---',
      '1. 有序项',
    ].join('\n');

    const html = renderSimpleMarkdownHtml(md);
    expect(html).toContain('<h1>一级标题</h1>');
    expect(html).toContain('<h2>二级标题</h2>');
    expect(html).toContain('<blockquote>浓雾起时点亮铜灯</blockquote>');
    expect(html).toContain('<ul><li><strong>第一条</strong> <code>clue</code></li><li>第二条</li></ul>');
    expect(html).toContain('<hr />');
    expect(html).toContain('<ol><li>有序项</li></ol>');
  });

  it('严格转义原生 HTML 标签防 XSS', () => {
    const html = renderSimpleMarkdownHtml('<script>alert(1)</script><img src=x onerror=alert(2)>');
    expect(html).not.toContain('<script>');
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;script&gt;');
  });
});
