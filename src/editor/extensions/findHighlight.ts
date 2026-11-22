import { Extension, type Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/**
 * Layer 2：单章查找替换 & 全书检索跳转定位高亮（`findHighlight`）。
 *
 * 严格遵循《功能设计 §4.7》：
 * - 查找与高亮通过装饰层呈现，不污染底层文本、不产生无效 `Dirty`；
 * - 跳过 `sceneDivider` 节点，仅遍历普通段落可见文本；
 * - 全部替换生成单次逆序替换 `Transaction`，支持一次 `Undo` 整批撤销，绝不破坏 `sceneDivider`。
 */

export interface FindMatchRange {
  from: number;
  to: number;
}

export interface FindHighlightState {
  query: string;
  caseSensitive: boolean;
  activeIndex: number;
  matches: FindMatchRange[];
  /** 全书检索跳转进章时施加的临时定位高亮区间。 */
  flashRange: FindMatchRange | null;
  decorations: DecorationSet;
}

export const findHighlightPluginKey = new PluginKey<FindHighlightState>('mewseFindHighlight');

export interface FindMetaUpdate {
  query?: string;
  caseSensitive?: boolean;
  activeIndex?: number;
  flashRange?: FindMatchRange | null;
}

/** 在文档中遍历所有段落查找匹配绝对位置，严格跳过 `sceneDivider`。 */
export function collectFindMatches(
  doc: ProseMirrorNode,
  query: string,
  caseSensitive: boolean,
): FindMatchRange[] {
  if (!query) return [];
  const needle = caseSensitive ? query : query.toLowerCase();
  if (!needle) return [];

  const matches: FindMatchRange[] = [];
  doc.forEach((node, pos) => {
    if (node.type.name !== 'paragraph' || node.content.size === 0) {
      return;
    }
    const text = node.textContent;
    const haystack = caseSensitive ? text : text.toLowerCase();
    let offset = 0;
    while (true) {
      const idx = haystack.indexOf(needle, offset);
      if (idx === -1) break;
      matches.push({
        from: pos + 1 + idx,
        to: pos + 1 + idx + query.length,
      });
      offset = idx + Math.max(1, query.length);
    }
  });
  return matches;
}

function buildDecorations(
  doc: ProseMirrorNode,
  matches: FindMatchRange[],
  activeIndex: number,
  flashRange: FindMatchRange | null,
): DecorationSet {
  const decorations: Decoration[] = [];
  matches.forEach((match, index) => {
    if (match.from >= 0 && match.to <= doc.content.size && match.from < match.to) {
      decorations.push(
        Decoration.inline(match.from, match.to, {
          class: index === activeIndex ? 'mewse-find-match mewse-find-current' : 'mewse-find-match',
        }),
      );
    }
  });
  if (
    flashRange &&
    flashRange.from >= 0 &&
    flashRange.to <= doc.content.size &&
    flashRange.from < flashRange.to
  ) {
    decorations.push(
      Decoration.inline(flashRange.from, flashRange.to, {
        class: 'mewse-find-match mewse-find-current',
      }),
    );
  }
  return DecorationSet.create(doc, decorations);
}

export const FindHighlight = Extension.create({
  name: 'findHighlight',

  addProseMirrorPlugins() {
    return [
      new Plugin<FindHighlightState>({
        key: findHighlightPluginKey,
        state: {
          init: () => ({
            query: '',
            caseSensitive: false,
            activeIndex: -1,
            matches: [],
            flashRange: null,
            decorations: DecorationSet.empty,
          }),
          apply: (tr, prev, _oldState, newState) => {
            const meta = tr.getMeta(findHighlightPluginKey) as FindMetaUpdate | undefined;
            if (!meta && !tr.docChanged) {
              return prev;
            }
            const query = meta?.query !== undefined ? meta.query : prev.query;
            const caseSensitive =
              meta?.caseSensitive !== undefined ? meta.caseSensitive : prev.caseSensitive;
            let flashRange = meta?.flashRange !== undefined ? meta.flashRange : prev.flashRange;
            // 用户产生实际编辑时，自动清除全书跳转留下的临时定位高亮。
            if (tr.docChanged && meta?.flashRange === undefined) {
              flashRange = null;
            }

            const matches = collectFindMatches(newState.doc, query, caseSensitive);
            let activeIndex =
              meta?.activeIndex !== undefined ? meta.activeIndex : prev.activeIndex;
            if (matches.length === 0) {
              activeIndex = -1;
            } else if (activeIndex < 0 || activeIndex >= matches.length) {
              activeIndex = 0;
            }

            return {
              query,
              caseSensitive,
              activeIndex,
              matches,
              flashRange,
              decorations: buildDecorations(newState.doc, matches, activeIndex, flashRange),
            };
          },
        },
        props: {
          decorations(state) {
            return findHighlightPluginKey.getState(state)?.decorations ?? DecorationSet.empty;
          },
        },
      }),
    ];
  },
});

/** 更新查找关键词/选项/命中索引；不触发文档 Dirty。 */
export function updateFindHighlight(editor: Editor, patch: FindMetaUpdate): FindHighlightState {
  const tr = editor.state.tr
    .setMeta(findHighlightPluginKey, patch)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
  return (
    findHighlightPluginKey.getState(editor.state) ?? {
      query: '',
      caseSensitive: false,
      activeIndex: -1,
      matches: [],
      flashRange: null,
      decorations: DecorationSet.empty,
    }
  );
}

/** 跳转到第 `index` 个匹配项并滚动到居中舒适区域（不窃取查找输入框焦点）。 */
export function scrollToMatch(editor: Editor, match: FindMatchRange): void {
  const { state, view } = editor;
  if (match.from < 0 || match.to > state.doc.content.size) return;
  const domInfo = view.domAtPos(match.from);
  const targetNode = domInfo.node instanceof Element ? domInfo.node : domInfo.node.parentElement;
  const scrollTarget = targetNode?.closest('.mewse-find-current') ?? targetNode;
  scrollTarget?.scrollIntoView({ block: 'center', behavior: 'smooth' });
}

/** 根据段落索引和段内 UTF-16 偏移定位并短暂高亮（全书检索跳转用）。 */
export function jumpToParagraphMatch(
  editor: Editor,
  paragraphIndex: number,
  utf16Offset: number,
  utf16Len: number,
): void {
  const doc = editor.state.doc;
  let currentParaPos: number | null = null;
  let currentParaNode: ProseMirrorNode | null = null;
  let index = 0;
  doc.forEach((node, pos) => {
    if (index === paragraphIndex) {
      currentParaPos = pos;
      currentParaNode = node;
    }
    index += 1;
  });
  if (currentParaPos === null || currentParaNode === null) return;
  const nodeRef = currentParaNode as ProseMirrorNode;
  if (nodeRef.type.name !== 'paragraph') return;

  const maxOffset = nodeRef.content.size;
  const clampedStart = Math.max(0, Math.min(maxOffset, utf16Offset));
  const clampedEnd = Math.max(clampedStart, Math.min(maxOffset, clampedStart + utf16Len));
  const absFrom = currentParaPos + 1 + clampedStart;
  const absTo = currentParaPos + 1 + clampedEnd;

  const tr = editor.state.tr
    .setSelection(TextSelection.create(doc, absFrom, absTo))
    .setMeta(findHighlightPluginKey, {
      flashRange: clampedEnd > clampedStart ? { from: absFrom, to: absTo } : null,
    } satisfies FindMetaUpdate)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr.scrollIntoView());
  editor.commands.focus();
}

/** 替换当前聚焦匹配项，并返回替换是否发生。 */
export function replaceCurrentFindMatch(editor: Editor, replacement: string): boolean {
  const findState = findHighlightPluginKey.getState(editor.state);
  if (!findState || findState.matches.length === 0) return false;
  const idx = findState.activeIndex >= 0 ? findState.activeIndex : 0;
  const match = findState.matches[idx];
  if (!match) return false;

  const tr = editor.state.tr.insertText(replacement, match.from, match.to);
  editor.view.dispatch(tr.scrollIntoView());
  return true;
}

/** 全部替换：单次逆序事务，支持一步 `Ctrl/Cmd + Z` 撤销，绝不破坏 `sceneDivider`。 */
export function replaceAllFindMatches(editor: Editor, replacement: string): number {
  const findState = findHighlightPluginKey.getState(editor.state);
  if (!findState || findState.matches.length === 0) return 0;

  const count = findState.matches.length;
  const tr = editor.state.tr;
  // 按绝对位置从后往前逆序替换，保持前方区间偏移绝对准确。
  for (let i = findState.matches.length - 1; i >= 0; i -= 1) {
    const match = findState.matches[i];
    if (!match) continue;
    tr.insertText(replacement, match.from, match.to);
  }
  editor.view.dispatch(tr);
  return count;
}
