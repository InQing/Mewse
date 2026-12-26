// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it } from 'vitest';

import { MuseMarkdown } from '@/components/muse/muse-markdown';

// @ts-expect-error React testing act environment flag
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let cleanup: (() => void) | null = null;

function render(content: string): HTMLElement {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  act(() => {
    root.render(<MuseMarkdown content={content} />);
  });
  cleanup = () => {
    act(() => {
      root.unmount();
    });
    host.remove();
  };
  return host;
}

afterEach(() => {
  cleanup?.();
  cleanup = null;
});

describe('MuseMarkdown', () => {
  it('renders headings, lists, quotes, inline formatting, and code blocks', () => {
    const md = [
      '## 雨夜提案',
      '',
      '这是一段**加粗**与*斜体*以及 `code`。',
      '',
      '> 旧书店的灯还亮着',
      '',
      '- 第一条',
      '- 第二条',
      '',
      '```ts',
      'const cat = "Mewse";',
      '```',
    ].join('\n');

    const el = render(md);
    expect(el.textContent).toContain('雨夜提案');
    expect(el.querySelector('strong')?.textContent).toBe('加粗');
    expect(el.querySelector('em')?.textContent).toBe('斜体');
    expect(el.querySelector('blockquote')?.textContent).toContain('旧书店的灯还亮着');
    expect(el.querySelectorAll('ul li')).toHaveLength(2);
    expect(el.querySelector('pre code')?.textContent).toBe('const cat = "Mewse";');
  });

  it('escapes raw HTML tags as plain text without injecting scripts', () => {
    const el = render('安全测试 <script>alert(1)</script> <img src=x onerror=alert(2)>');
    expect(el.querySelector('script')).toBeNull();
    expect(el.querySelector('img')).toBeNull();
    expect(el.textContent).toContain('<script>alert(1)</script>');
  });
});
