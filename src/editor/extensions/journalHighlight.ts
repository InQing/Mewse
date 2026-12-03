import { Extension, type Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';
import { Plugin, PluginKey } from '@tiptap/pm/state';
import { Decoration, DecorationSet } from '@tiptap/pm/view';

import { buildParagraphSpans, plainOffsetToPmPos } from '@/editor/softAnchor';
import type {
  AnnotationItem,
  AnnotationType,
  ForeshadowItem,
  ForeshadowStatus,
} from '@/types/ipc';

/**
 * Layer 3 & Layer 4：正文批注与伏笔纯前端视觉装饰（V2-S2-FR-3.2 / 4.4）：
 *
 * - 严格处于 ProseMirror `Decoration` 视觉层，绝不向底层 `.txt` 写入任何私有标记；
 * - Layer 3 批注：划词采用三色柔底纹（`.mewse-ann-mark`），整段批注采用左竖线（`.mewse-para-ann`）；
 * - Layer 4 伏笔：区间采用三态极轻底色与底边暗线（`.mewse-fs-mark`），锚点末尾渲染不可编辑微缩签章
 *   （`◆` 未回收 / `◇` 已回收 / `•` 纯铺垫）；
 * - 受 `showAnnotations`、`showForeshadows` 独立开关及专注模式（`focusMode`）控制；
 * - 行动型批注（`待修` / `待查`）一旦解决即不生成任何装饰节点，正文不留痕迹且不可点击，历史仅保留在手账台账。
 */

export interface JournalDecorationSnapshot {
  docId: string;
  showAnnotations: boolean;
  showForeshadows: boolean;
  revision: number;
  annotations: AnnotationItem[];
  foreshadows: ForeshadowItem[];
  /** 体检高频词：非空时在本章统一高亮全部出现处（Layer 5，仅视觉层）。 */
  checkWord?: string | null;
}

export const journalDecorationPluginKey = new PluginKey<DecorationSet>('mewseJournalHighlight');

const FS_SIGIL_MAP: Record<ForeshadowStatus, string> = {
  open: '◆',
  resolved: '◇',
  setup: '•',
};

const FS_STATUS_LABEL: Record<ForeshadowStatus, string> = {
  open: '未回收',
  resolved: '已回收',
  setup: '纯铺垫',
};

const ANN_PRIORITY: Record<AnnotationType, number> = {
  fix: 3,
  check: 2,
  note: 1,
};

/** 纯函数构建当前文档的批注与伏笔 `DecorationSet`（方便测试直接校验结构与性能）。 */
export function buildJournalDecorations(
  doc: ProseMirrorNode,
  snapshot: JournalDecorationSnapshot,
): DecorationSet {
  const { docId, showAnnotations, showForeshadows, annotations, foreshadows } = snapshot;
  const checkWord = snapshot.checkWord?.trim() ?? '';
  if (!docId || (!showAnnotations && !showForeshadows && !checkWord)) {
    return DecorationSet.empty;
  }

  const spans = buildParagraphSpans(doc);
  if (spans.length === 0) return DecorationSet.empty;

  const docSize = doc.content.size;
  const decorations: Decoration[] = [];

  // Layer 5：体检高频词统一高亮（置于最底层，绝不与批注/伏笔标记冲突）。
  if (checkWord) {
    for (const span of spans) {
      if (span.isDivider || !span.text.includes(checkWord)) continue;
      let from = 0;
      while (from <= span.text.length - checkWord.length) {
        const idx = span.text.indexOf(checkWord, from);
        if (idx === -1) break;
        const pmFrom = span.pmPos + 1 + idx;
        const pmTo = pmFrom + checkWord.length;
        if (pmTo <= docSize && pmFrom < pmTo) {
          decorations.push(
            Decoration.inline(pmFrom, pmTo, {
              class: 'mewse-check-hit',
              'data-check-hit': checkWord,
            }),
          );
        }
        from = idx + checkWord.length;
      }
    }
  }

  if (showAnnotations && annotations.length > 0) {
    // 聚合同一段落上的段落级批注，优先呈现未解决且优先级最高的类别竖线
    const paraMap = new Map<
      number,
      {
        paraPos: number;
        paraSize: number;
        primary: AnnotationItem;
        allIds: string[];
      }
    >();

    for (const ann of annotations) {
      if (ann.docId !== docId || ann.anchor.orphaned) continue;
      // 行动型批注一旦解决即不参与正文装饰：不生成任何 DOM 节点，
      // 既无视觉残留，也不会被点击命中而弹出浮卡（历史仅保留在手账台账中）。
      if (ann.resolved && ann.type !== 'note') continue;
      const anchor = ann.anchor;

      if (anchor.kind === 'paragraph') {
        const mid = Math.floor((anchor.start + anchor.end) / 2);
        const span =
          spans.find((s) => !s.isDivider && mid >= s.textStart && mid <= s.textEnd) ??
          spans.find((s) => !s.isDivider && anchor.start <= s.textEnd && anchor.end >= s.textStart);
        if (!span) continue;

        const existing = paraMap.get(span.pmPos);
        if (!existing) {
          paraMap.set(span.pmPos, {
            paraPos: span.pmPos,
            paraSize: span.pmSize,
            primary: ann,
            allIds: [ann.id],
          });
        } else {
          existing.allIds.push(ann.id);
          // 本分支只会收到未解决批注，故按类型优先级挑选主批注即可。
          if (ANN_PRIORITY[ann.type] > ANN_PRIORITY[existing.primary.type]) {
            existing.primary = ann;
          }
        }
        continue;
      }

      if (anchor.end <= anchor.start) continue;
      const pmFrom = plainOffsetToPmPos(spans, anchor.start);
      const pmTo = plainOffsetToPmPos(spans, anchor.end);
      if (pmFrom === null || pmTo === null || pmTo <= pmFrom || pmTo > docSize) continue;

      decorations.push(
        Decoration.inline(pmFrom, pmTo, {
          class: 'mewse-ann-mark',
          'data-ann-id': ann.id,
          'data-ann-type': ann.type,
          'data-ann-resolved': ann.resolved ? 'true' : 'false',
        }),
      );
    }

    for (const group of paraMap.values()) {
      decorations.push(
        Decoration.node(group.paraPos, group.paraPos + group.paraSize, {
          class: 'mewse-para-ann',
          'data-ann-id': group.primary.id,
          'data-ann-ids': group.allIds.join(','),
          'data-ann-type': group.primary.type,
          'data-ann-resolved': group.primary.resolved ? 'true' : 'false',
        }),
      );
    }
  }

  if (showForeshadows && foreshadows.length > 0) {
    for (const fs of foreshadows) {
      for (const fa of fs.anchors) {
        if (fa.anchor.docId !== docId || fa.anchor.orphaned) continue;
        if (fa.anchor.end <= fa.anchor.start) continue;

        const pmFrom = plainOffsetToPmPos(spans, fa.anchor.start);
        const pmTo = plainOffsetToPmPos(spans, fa.anchor.end);
        if (pmFrom === null || pmTo === null || pmTo <= pmFrom || pmTo > docSize) continue;

        decorations.push(
          Decoration.inline(pmFrom, pmTo, {
            class: 'mewse-fs-mark',
            'data-fs-id': fs.id,
            'data-fs-anchor-id': fa.id,
            'data-fs-status': fs.status,
            'data-fs-role': fa.role,
          }),
        );

        decorations.push(
          Decoration.widget(
            pmTo,
            () => {
              const sigil = document.createElement('span');
              sigil.className = `mewse-fs-sigil is-${fs.status}`;
              sigil.contentEditable = 'false';
              sigil.setAttribute('aria-hidden', 'true');
              sigil.dataset.fsId = fs.id;
              sigil.dataset.fsAnchorId = fa.id;
              sigil.title = `伏笔：${fs.title}（${FS_STATUS_LABEL[fs.status]}）`;
              sigil.textContent = FS_SIGIL_MAP[fs.status];
              return sigil;
            },
            {
              side: 1,
              ignoreSelection: true,
              key: `fs-sigil-${fa.id}-${fs.status}`,
            },
          ),
        );
      }
    }
  }

  return decorations.length > 0 ? DecorationSet.create(doc, decorations) : DecorationSet.empty;
}

/** 创建批注与伏笔正文视觉装饰扩展。 */
export function createJournalHighlightExtension(
  getSnapshot: () => JournalDecorationSnapshot,
) {
  return Extension.create({
    name: 'journalHighlight',

    addProseMirrorPlugins() {
      let lastRevision = -1;
      let lastDocId = '';
      let lastFlags = '';

      const rebuild = (doc: ProseMirrorNode) => {
        const snap = getSnapshot();
        lastRevision = snap.revision;
        lastDocId = snap.docId;
        lastFlags = `${snap.showAnnotations}:${snap.showForeshadows}:${snap.checkWord ?? ''}`;
        return buildJournalDecorations(doc, snap);
      };

      return [
        new Plugin<DecorationSet>({
          key: journalDecorationPluginKey,
          state: {
            init: (_cfg, state) => rebuild(state.doc),
            apply: (tr, prev, _oldState, newState) => {
              const snap = getSnapshot();
              const flags = `${snap.showAnnotations}:${snap.showForeshadows}:${snap.checkWord ?? ''}`;
              const force = Boolean(tr.getMeta(journalDecorationPluginKey));
              const metaChanged =
                force ||
                snap.revision !== lastRevision ||
                snap.docId !== lastDocId ||
                flags !== lastFlags;

              if (metaChanged) {
                return rebuild(newState.doc);
              }
              if (tr.docChanged) {
                // 先在当前事务步 O(装饰数) 映射平移，保障连续打字无卡顿
                return prev.map(tr.mapping, tr.doc);
              }
              return prev;
            },
          },
          props: {
            decorations(state) {
              return journalDecorationPluginKey.getState(state) ?? DecorationSet.empty;
            },
          },
        }),
      ];
    },
  });
}

/** 无痕触发编辑器批注与伏笔装饰重算（不触发 Dirty，不写入撤销历史）。 */
export function refreshJournalDecorations(editor: Editor | null): void {
  if (!editor || editor.isDestroyed) return;
  const tr = editor.state.tr
    .setMeta(journalDecorationPluginKey, true)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}
