import { Extension } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

/**
 * V2 / V3 预留扩展槽位契约（架构设计 §7.3 & §11.2）。
 *
 * V1 严格克制：不挂载世界书弹窗或 AI 诊断界面；仅保留干净的结构化扩展点，
 * 让后续版本零侵入地接入实词高亮、行内批注与选区气泡动作。
 */

export interface EntityDecorationRange {
  from: number;
  to: number;
  className: string;
  attributes?: Record<string, string>;
}

/** V2 世界书 / V3 AI 审稿视觉装饰提供器接口。 */
export interface EntityDecorationProvider {
  id: string;
  scanParagraph: (paragraph: ProseMirrorNode, absPos: number) => EntityDecorationRange[];
}

/** V2 / V3 选区气泡菜单扩展动作定义。 */
export interface BubbleMenuAction {
  id: string;
  label: string;
  onSelect: (selectedText: string) => void;
}

/** V3 AI 写作副驾驶预留上下文快照结构（仅脱敏传递纯文本）。 */
export interface EditorContextSnapshot {
  docId: string | null;
  title: string;
  plainText: string;
  cursorParagraphIndex: number;
  selectedText: string;
  contextBefore: string;
  contextAfter: string;
}

export const entityDecorationPluginKey = new PluginKey<DecorationSet>('mewseEntitySlot');

/** 构建可插拔外部装饰槽位扩展（V1 默认空提供器列表）。 */
export function createEntityDecorationSlot(providers: EntityDecorationProvider[] = []) {
  const build = (doc: ProseMirrorNode): DecorationSet => {
    if (providers.length === 0) return DecorationSet.empty;
    const decos: Decoration[] = [];
    doc.forEach((node, pos) => {
      if (node.type.name !== 'paragraph') return;
      for (const provider of providers) {
        for (const item of provider.scanParagraph(node, pos)) {
          decos.push(
            Decoration.inline(item.from, item.to, {
              class: item.className,
              ...item.attributes,
            }),
          );
        }
      }
    });
    return decos.length > 0 ? DecorationSet.create(doc, decos) : DecorationSet.empty;
  };

  return Extension.create({
    name: 'entityDecorationSlot',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: entityDecorationPluginKey,
          state: {
            init: (_cfg, state) => build(state.doc),
            apply: (tr, prev, _old, newState) => {
              if (providers.length === 0) return DecorationSet.empty;
              const forceRefresh = Boolean(tr.getMeta(entityDecorationPluginKey));
              if (!tr.docChanged && !forceRefresh) return prev;
              return build(newState.doc);
            },
          },
          props: {
            decorations(state) {
              return entityDecorationPluginKey.getState(state) ?? DecorationSet.empty;
            },
          },
        }),
      ];
    },
  });
}
