import { Extension } from '@tiptap/core';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import type { EditorView } from '@tiptap/pm/view';

/**
 * 打字机居中滚动（需求 FR-5.5、功能设计 §5.3）。
 *
 * 行为约束：
 * - 仅在“打字机居中滚动”开关开启时生效；
 * - 输入法组字（`compositionstart` ~ `compositionend`）期间**禁止滚动**，
 *   否则候选词框会随视口移动而闪烁，甚至吞掉组合中的字符；
 * - 仅在光标行偏离视口舒适焦点区（默认 45% 处）且超过容差时才滚动，
 *   避免每次按键都触发滚动造成抖动；
 * - 滚动作用于编辑画布自己的滚动容器（`.mewse-writing-scroll`），
 *   双栏同开时两栏互不干扰。
 */

export const typewriterPluginKey = new PluginKey('mewseTypewriterScroll');

export interface TypewriterOptions {
  /** 是否启用（读取排版设置中的 `typewriterScroll`）。 */
  enabled: () => boolean;
  /** 视口纵向舒适焦点比例，默认 0.45。 */
  focusRatio?: number;
  /** 光标允许偏离焦点区的像素容差，默认 56。 */
  tolerance?: number;
}

/** 找到最近的滚动容器（章节画布自身）。 */
export function findScrollContainer(view: EditorView): HTMLElement | null {
  const el = (view.dom as HTMLElement).closest('.mewse-writing-scroll');
  return el instanceof HTMLElement ? el : null;
}

/**
 * 把光标所在行滚动到视口焦点位置。
 *
 * @returns 实际滚动距离（`0` 表示未滚动，便于断言与调试）。
 */
export function scrollCaretToFocus(
  view: EditorView,
  container: HTMLElement,
  options: { focusRatio?: number; tolerance?: number; smooth?: boolean } = {},
): number {
  const focusRatio = options.focusRatio ?? 0.45;
  const tolerance = options.tolerance ?? 56;
  const coords = view.coordsAtPos(view.state.selection.head);
  const rect = container.getBoundingClientRect();
  const caretTop = coords.top - rect.top + container.scrollTop;
  const targetTop = caretTop - container.clientHeight * focusRatio;
  const delta = targetTop - container.scrollTop;
  if (Math.abs(delta) <= tolerance) return 0;

  const maxScroll = Math.max(0, container.scrollHeight - container.clientHeight);
  const next = Math.min(maxScroll, Math.max(0, targetTop));
  const before = container.scrollTop;
  if (options.smooth === false) {
    container.scrollTop = next;
  } else {
    container.scrollTo({ top: next, behavior: 'smooth' });
  }
  return Math.abs(next - before);
}

/** 生成打字机滚动插件（在 `view.update` 中测量，保证 DOM 布局已完成）。 */
export function createTypewriterScrollPlugin(options: TypewriterOptions) {  const focusRatio = options.focusRatio ?? 0.45;
  const tolerance = options.tolerance ?? 56;

  return new Plugin({
    key: typewriterPluginKey,
    view(view) {
      let composing = false;
      const dom = view.dom as HTMLElement;

      const onCompositionStart = () => {
        composing = true;
      };
      const onCompositionEnd = () => {
        composing = false;
      };

      dom.addEventListener('compositionstart', onCompositionStart, true);
      dom.addEventListener('compositionend', onCompositionEnd, true);

      return {
        update(updatedView, prevState) {
          if (composing) return;
          if (!options.enabled()) return;
          const selectionMoved = !updatedView.state.selection.eq(prevState.selection);
          const docChanged = !updatedView.state.doc.eq(prevState.doc);
          if (!selectionMoved && !docChanged) return;
          const container = findScrollContainer(updatedView);
          if (!container) return;
          // 等待浏览器完成本次输入后的重排再测量坐标。
          window.requestAnimationFrame(() => {
            if (updatedView.isDestroyed || composing) return;
            scrollCaretToFocus(updatedView, container, { focusRatio, tolerance });
          });
        },
        destroy() {
          dom.removeEventListener('compositionstart', onCompositionStart, true);
          dom.removeEventListener('compositionend', onCompositionEnd, true);
        },
      };
    },
  });
}

/** Tiptap 扩展包装：把打字机滚动插件注册进编辑器。 */
export function createTypewriterScrollExtension(enabled: () => boolean) {
  return Extension.create({
    name: 'mewseTypewriterScroll',
    addProseMirrorPlugins() {
      return [createTypewriterScrollPlugin({ enabled })];
    },
  });
}
