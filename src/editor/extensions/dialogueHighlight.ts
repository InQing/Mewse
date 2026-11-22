import { Extension } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/**
 * Layer 1：对话文本视觉高亮（`dialogueHighlight`）。
 *
 * 严格遵循《需求分析 FR-4.5》与《功能设计 §4.2》：
 * 1. 仅识别中文双引号 `“……”` 与直角引号 `「……」` 包裹的文本；
 * 2. 支持同段内合法嵌套单引号 `‘……’` / `『……』`，不打断外层对话区间；
 * 3. **严格单段闭合隔离**：扫描在单个自然段末强制重置；未闭合前引号不触发染色，
 *    绝对不渗透至后续段落；
 * 4. 利用 ProseMirror 段落节点不可变引用 + `WeakMap` 缓存，保证万字长文 O(变化段落) 流畅度。
 */

export interface DialogueRange {
  from: number;
  to: number;
}

export const dialogueHighlightPluginKey = new PluginKey<{
  enabled: boolean;
  decorations: DecorationSet;
}>('mewseDialogueHighlight');

/**
 * 扫描单个自然段文本，返回全部闭合对话引号区间（段内 UTF-16 偏移）。
 *
 * 独立导出纯函数，方便单元测试严格验证未闭合隔离与嵌套引号语义。
 */
export function findDialogueRangesInParagraph(text: string): DialogueRange[] {
  if (!text.includes('“') && !text.includes('「')) {
    return [];
  }
  const ranges: DialogueRange[] = [];
  let activeStart = -1;
  let expectedClose: '”' | '」' | null = null;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (expectedClose === null) {
      if (ch === '“') {
        activeStart = i;
        expectedClose = '”';
      } else if (ch === '「') {
        activeStart = i;
        expectedClose = '」';
      }
    } else if (ch === expectedClose) {
      ranges.push({ from: activeStart, to: i + 1 });
      activeStart = -1;
      expectedClose = null;
    }
    // 处于外层对话内时，遇到的 `‘` `’` `『` `』` 均作为内嵌字符保留，不截断外层。
  }

  // 段尾若存在未闭合的前引号（expectedClose !== null），直接舍弃，绝不向后穿透。
  return ranges;
}

function computeDecorations(
  doc: ProseMirrorNode,
  enabled: boolean,
  cache: WeakMap<ProseMirrorNode, DialogueRange[]>,
): DecorationSet {
  if (!enabled) {
    return DecorationSet.empty;
  }
  const decorations: Decoration[] = [];
  doc.forEach((node, pos) => {
    if (node.type.name !== 'paragraph' || node.content.size === 0) {
      return;
    }
    let ranges = cache.get(node);
    if (!ranges) {
      ranges = findDialogueRangesInParagraph(node.textContent);
      cache.set(node, ranges);
    }
    for (const range of ranges) {
      decorations.push(
        Decoration.inline(pos + 1 + range.from, pos + 1 + range.to, {
          class: 'mewse-dialogue',
        }),
      );
    }
  });
  return DecorationSet.create(doc, decorations);
}

/** 构造对话高亮扩展；可通过 `setDialogueHighlightEnabled(editor, bool)` 动态开关。 */
export function createDialogueHighlightExtension(initialEnabled: boolean) {
  return Extension.create({
    name: 'dialogueHighlight',

    addProseMirrorPlugins() {
      const rangeCache = new WeakMap<ProseMirrorNode, DialogueRange[]>();

      return [
        new Plugin({
          key: dialogueHighlightPluginKey,
          state: {
            init: (_config, state) => ({
              enabled: initialEnabled,
              decorations: computeDecorations(state.doc, initialEnabled, rangeCache),
            }),
            apply: (tr, prev, _oldState, newState) => {
              const toggleMeta = tr.getMeta(dialogueHighlightPluginKey) as boolean | undefined;
              const nextEnabled = toggleMeta !== undefined ? toggleMeta : prev.enabled;
              if (!tr.docChanged && toggleMeta === undefined) {
                return prev;
              }
              return {
                enabled: nextEnabled,
                decorations: computeDecorations(newState.doc, nextEnabled, rangeCache),
              };
            },
          },
          props: {
            decorations(state) {
              return dialogueHighlightPluginKey.getState(state)?.decorations ?? DecorationSet.empty;
            },
          },
        }),
      ];
    },
  });
}
