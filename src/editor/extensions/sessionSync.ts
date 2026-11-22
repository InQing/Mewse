import { Extension, type Editor } from '@tiptap/core';
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state';
import type { Node as PMNode } from '@tiptap/pm/model';
import { Step } from '@tiptap/pm/transform';
import type { EditorView } from '@tiptap/pm/view';

/**
 * 同文档双栏 `ProseMirror Step` 实时双向转发（需求 FR-5.4、功能设计 §5.2）。
 *
 * 设计原则：
 * - 两栏共享上层 `DocumentSession` 唯一权威正文，**绝不各自维护独立副本**；
 * - 一侧产生带文档变更的事务后，把该事务的 `Step[]` 序列化为 JSON 投递给另一侧，
 *   再由**接收侧用自身 schema** 通过 `Step.fromJSON` 重建后应用。
 *   这一步不可省略：跨编辑器实例直接传递 `Step` 对象时，其 `Slice` 绑定的是发送侧的
 *   schema 实例，接收侧 `apply` 会报 `Invalid content for node paragraph`；
 * - ProseMirror 会在接收侧自行 `Mapping` 并对选区做 `map`，两侧光标因此天然互不干扰；
 * - 转发事务带唯一元数据标记，接收侧据此忽略，绝不产生 Ping-Pong（回环），
 *   且不写入撤销栈（远端内容不应污染本地 undo 历史）；
 * - 接收侧文档尺寸与发送侧事务前尺寸不一致时放弃增量应用，由调用方回退整篇静默同步，
 *   宁可重绘也绝不产生错位正文。
 */

/** 远端转发事务的元数据键；接收侧凭此忽略。 */
export const SESSION_SYNC_META = 'mewse:session-sync';

/** 步骤的可跨实例传输形态（`Step.toJSON()` 的返回值）。 */
export type SessionStepJSON = ReturnType<Step['toJSON']>;

/** 一次需要转发的文档变更（可安全跨实例传输的纯数据形态）。 */
export interface SessionSyncPayload {
  /** 步骤的 JSON 形态（`Step.toJSON()`），接收侧用自身 schema 重建。 */
  steps: SessionStepJSON[];
  /** 发送侧事务**之前**的文档尺寸，接收侧据此校验双方版本一致。 */
  baseDocSize: number;
  /** 发送侧事务**之后**的文档尺寸，用于兜底校验。 */
  nextDocSize: number;
}

interface SessionSyncOptions {
  /** 把本侧步骤投递给对端。 */
  forward: (payload: SessionSyncPayload) => void;
  /** 是否需要转发（仅同文档双开时为真）。 */
  shouldEmit: () => boolean;
}

const sessionSyncKey = new PluginKey('mewseSessionSync');

/** 创建扩展：本地文档变更后把步骤序列化并转发出去。 */
export function createSessionSyncExtension(options: SessionSyncOptions) {
  return Extension.create({
    name: 'mewseSessionSync',
    addProseMirrorPlugins() {
      return [
        new Plugin({
          key: sessionSyncKey,
          appendTransaction(transactions) {
            for (const tr of transactions) {
              if (tr.getMeta(SESSION_SYNC_META) === 'remote') continue;
              if (!tr.docChanged || tr.steps.length === 0) continue;
              if (!options.shouldEmit()) continue;
              options.forward({
                steps: tr.steps.map((step) => step.toJSON()),
                baseDocSize: tr.before.content.size,
                nextDocSize: tr.doc.content.size,
              });
            }
            return null;
          },
        }),
      ];
    },
  });
}

/**
 * 把远端步骤应用到本侧编辑器。
 *
 * @returns `true` 表示已成功增量应用；`false` 表示版本不匹配或步骤非法，
 *          调用方应改用整篇静默同步，避免正文错位。
 */
export function applyRemoteSessionSteps(view: EditorView, payload: SessionSyncPayload): boolean {
  if (payload.steps.length === 0) return true;
  if (view.state.doc.content.size !== payload.baseDocSize) return false;

  try {
    const tr = view.state.tr;
    for (const json of payload.steps) {
      tr.step(Step.fromJSON(view.state.schema, json));
    }
    if (tr.doc.content.size !== payload.nextDocSize) return false;
    tr.setMeta(SESSION_SYNC_META, 'remote').setMeta('addToHistory', false);
    view.dispatch(tr);
    return true;
  } catch {
    return false;
  }
}

/**
 * 静默把整篇文档替换为目标文档（无撤销栈、不触发远端转发、不动滚动容器）。
 *
 * 仅在所有段落共享同一节点类型时成立（本编辑器正文模型即为如此），
 * 用于版本偏离后的兜底重绘。
 */
export function syncWholeDocument(view: EditorView, doc: PMNode): boolean {
  if (view.state.doc.eq(doc)) return false;
  const tr = view.state.tr.replaceWith(0, view.state.doc.content.size, doc.content);
  tr.setMeta(SESSION_SYNC_META, 'remote').setMeta('addToHistory', false);
  view.dispatch(tr);
  return true;
}

/** 判断两篇文档是否完全一致（步骤同步后的对账断言）。 */
export function documentsEqual(left: EditorState, right: EditorState): boolean {
  return left.doc.eq(right.doc);
}

/** 供测试：把一组 JSON 步骤按目标 schema 重放到给定文档上。 */
export function replaySteps(
  doc: PMNode,
  schema: PMNode['type']['schema'],
  steps: SessionStepJSON[],
): PMNode {
  return steps.reduce<PMNode>((acc, json) => {
    const result = Step.fromJSON(schema, json).apply(acc);
    return result.doc ?? acc;
  }, doc);
}

export type { Editor };
