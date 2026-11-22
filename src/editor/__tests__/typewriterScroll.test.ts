// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';

import { createMewseEditor } from '@/editor/createEditor';
import {
  findScrollContainer,
  scrollCaretToFocus,
  typewriterPluginKey,
} from '@/editor/extensions/typewriterScroll';

/**
 * 打字机居中滚动（FR-5.5）。
 *
 * jsdom 无真实布局，因此桩掉 `getBoundingClientRect` 与 `coordsAtPos`，
 * 只校验**决策逻辑**：开关关闭不滚动、组字期间不滚动、偏离焦点区才滚动、滚动量钳制。
 */
describe('打字机居中滚动', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.innerHTML = '';
  });

  function mountEditor(enabled: boolean) {
    const wrapper = document.createElement('div');
    wrapper.className = 'mewse-writing-scroll';
    document.body.appendChild(wrapper);

    const host = document.createElement('div');
    wrapper.appendChild(host);

    const editor = createMewseEditor({
      initialText: '第一段\n第二段',
      typewriterScroll: () => enabled,
    });
    // 把编辑器 DOM 挂进滚动容器，使 `closest('.mewse-writing-scroll')` 生效。
    wrapper.appendChild(editor.view.dom);

    // 视口高度 600，滚动内容 3000；每行按 30px 递增计算。
    Object.defineProperty(wrapper, 'clientHeight', { configurable: true, value: 600 });
    Object.defineProperty(wrapper, 'scrollHeight', { configurable: true, value: 3000 });
    wrapper.getBoundingClientRect = () =>
      ({ top: 0, left: 0, bottom: 600, right: 800, width: 800, height: 600 }) as DOMRect;

    let scrollTop = 0;
    Object.defineProperty(wrapper, 'scrollTop', {
      configurable: true,
      get: () => scrollTop,
      set: (value: number) => {
        scrollTop = value;
      },
    });
    const scrollTo = vi.fn((options: ScrollToOptions) => {
      scrollTop = options.top ?? scrollTop;
    });
    Object.defineProperty(wrapper, 'scrollTo', { configurable: true, value: scrollTo });

    return { editor, wrapper, scrollTo, getScrollTop: () => scrollTop, setScrollTop: (v: number) => (scrollTop = v) };
  }

  it('插件在启用时注册，关闭开关后不产生滚动', () => {
    const { editor, wrapper, scrollTo } = mountEditor(false);
    expect(editor.state.plugins.some((plugin) => plugin.spec.key === typewriterPluginKey)).toBe(true);
    expect(findScrollContainer(editor.view)).toBe(wrapper);

    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ top: 900, bottom: 930, left: 0, right: 10 });
    editor.commands.setTextSelection(1);
    editor.view.dispatch(editor.state.tr.insertText('新字'));
    // 关闭状态下即便光标远离焦点区也不应滚动。
    expect(scrollTo).not.toHaveBeenCalled();
    editor.destroy();
  });

  it('光标偏离焦点区超过容差时滚动到 45% 位置', () => {
    const { editor, wrapper, scrollTo } = mountEditor(true);
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ top: 1000, bottom: 1030, left: 0, right: 10 });
    const moved = scrollCaretToFocus(editor.view, wrapper, { smooth: false });
    // 目标：1000 + 0(scrollTop) - 600*0.45 = 730
    expect(moved).toBeGreaterThan(0);
    expect(wrapper.scrollTop).toBe(730);
    expect(scrollTo).not.toHaveBeenCalled(); // smooth=false 直接赋值
    editor.destroy();
  });

  it('光标在舒适焦点区内不滚动（容差 56px）', () => {
    const { editor, wrapper } = mountEditor(true);
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ top: 275, bottom: 300, left: 0, right: 10 });
    const moved = scrollCaretToFocus(editor.view, wrapper, { smooth: false });
    expect(moved).toBe(0);
    expect(wrapper.scrollTop).toBe(0);
    editor.destroy();
  });

  it('滚动量被钳制在可滚动区间内，不会越过文档末尾', () => {
    const { editor, wrapper } = mountEditor(true);
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ top: 999_999, bottom: 1_000_030, left: 0, right: 10 });
    scrollCaretToFocus(editor.view, wrapper, { smooth: false });
    expect(wrapper.scrollTop).toBe(2400); // 3000 - 600
    editor.destroy();
  });

  it('输入法组字期间（compositionstart）跳过滚动，结束后恢复正常', () => {
    const { editor, scrollTo } = mountEditor(true);
    vi.spyOn(editor.view, 'coordsAtPos').mockReturnValue({ top: 1000, bottom: 1030, left: 0, right: 10 });

    editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }));
    editor.commands.setTextSelection(1);
    editor.view.dispatch(editor.state.tr.insertText('拼'));
    expect(scrollTo).not.toHaveBeenCalled();

    editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }));
    // 组字结束后下一次普通输入恢复居中滚动。
    editor.view.dispatch(editor.state.tr.insertText('音'));
    // requestAnimationFrame 在 jsdom 下异步执行，这里手动推进。
    return new Promise<void>((resolve) => {
      window.requestAnimationFrame(() => {
        expect(scrollTo).toHaveBeenCalled();
        editor.destroy();
        resolve();
      });
    });
  });
});
