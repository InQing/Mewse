import { describe, expect, it } from 'vitest';
import { shallow } from 'zustand/shallow';

/**
 * 回归护栏：Zustand selector 必须返回稳定快照。
 *
 * 事故背景（V2-S2-3 之后）：`useJournalStore((s) => s.data?.annotations ?? [])`
 * 每次调用都会新建数组字面量，React 的 `useSyncExternalStore` 判定快照变化后
 * 立即重渲染，形成无限循环，最终整窗白屏，控制台报
 * `Maximum update depth exceeded` / `getSnapshot should be cached`。
 *
 * 修复方式：所有「可能为空」的集合类 selector 一律包裹 `useShallow`。
 * 本测试锁住该行为的语义基础——浅比较能让「内容相等但引用不同」的数组判等。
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
});
