// @vitest-environment jsdom
import { act, createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it } from 'vitest';
import { shallow } from 'zustand/shallow';

import { CheckTab } from '@/components/journal/check-tab';
import { useJournalStore } from '@/stores/journal';

const sourceFiles = import.meta.glob<string>(
  ['/src/**/*.ts', '/src/**/*.tsx', '!/src/**/__tests__/**'],
  { query: '?raw', import: 'default', eager: true },
);

/**
 * 回归护栏：Zustand selector 必须返回稳定快照。
 *
 * 事故背景（V2-S2-3 之后）：`useJournalStore((s) => s.data?.annotations ?? [])`
 * 每次调用都会新建数组字面量，React 的 `useSyncExternalStore` 判定快照变化后
 * 立即重渲染，形成无限循环，最终整窗白屏，控制台报
 * `Maximum update depth exceeded` / `getSnapshot should be cached`。
 *
 * 修复方式：所有「可能为空」的集合类 selector 一律包裹 `useShallow`，
 * 派生筛选移入组件内 `useMemo`。
 */
describe('zustand 集合 selector 的浅比较语义', () => {
  it('内容相等的两个空数组应被判为相等', () => {
    expect(shallow([], [])).toBe(true);
  });

  it('浮动数据未加载时，两次 `?? []` 的产物必须能判等', () => {
    const load = (): { annotations?: Array<{ id: string }> } | null => null;
    const first = load()?.annotations ?? [];
    const second = load()?.annotations ?? [];
    // 引用不同（每次都是新字面量），这正是无限重渲染的根因。
    expect(first).not.toBe(second);
    // 浅比较把它们视为同一快照，从而终止重渲染循环。
    expect(shallow(first, second)).toBe(true);
  });

  it('内容真正变化时仍必须判定为不等，避免漏渲染', () => {
    const before = [{ id: 'a' }];
    const after = [{ id: 'a' }, { id: 'b' }];
    expect(shallow(before, after)).toBe(false);
  });

  it('同一批元素的顺序变化应被识别', () => {
    const a = [{ id: 'x' }, { id: 'y' }];
    const b = [{ id: 'y' }, { id: 'x' }];
    expect(shallow(a, b)).toBe(false);
  });

  it('hand-journal data 尚未加载（null）时渲染 CheckTab 不得触发无限重渲染', async () => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    useJournalStore.getState().clearBook();
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);

    await act(async () => {
      root.render(createElement(CheckTab));
    });

    expect(container.textContent).toContain('近期章节字数波动');

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('源码中的 Zustand selector 不得裸返回新建集合字面量或 filter/map 结果', () => {
    const storeCallPattern = /use[A-Z]\w*Store\(\s*(?!useShallow\b)\([^)]*\)\s*=>/g;
    const unstableExprPattern = /(\?\?\s*\[\s*\]|\?\?\s*\{\s*\}|\|\|\s*\[\s*\]|\.filter\(|\.map\()/;
    const violations: string[] = [];

    for (const [file, text] of Object.entries(sourceFiles)) {
      for (const match of text.matchAll(storeCallPattern)) {
        const start = match.index ?? 0;
        let depth = 0;
        let end = start;
        for (let i = text.indexOf('(', start); i < text.length; i += 1) {
          const ch = text[i];
          if (ch === '(') depth += 1;
          else if (ch === ')') {
            depth -= 1;
            if (depth === 0) {
              end = i + 1;
              break;
            }
          }
        }
        const callExpr = text.slice(start, end);
        if (unstableExprPattern.test(callExpr)) {
          const line = text.slice(0, start).split('\n').length;
          violations.push(`${file}:${line}`);
        }
      }
    }

    expect(violations).toEqual([]);
  });
});
