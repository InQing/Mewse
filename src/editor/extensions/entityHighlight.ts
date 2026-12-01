import type { Editor } from '@tiptap/core';
import type { Node as ProseMirrorNode } from '@tiptap/pm/model';

import {
  entityDecorationPluginKey,
  type EntityDecorationProvider,
  type EntityDecorationRange,
} from '@/editor/extensions/slots/types';
import type { EntityDictionaryItem } from '@/stores/studio';

/**
 * 正文词条/人物识别纯视觉装饰提供器（V2-FR-5.1、V2-NFR-1）：
 *
 * - 严格处于 ProseMirror `Decoration` 视觉层，绝不修改文档节点或底层 `.txt`；
 * - 按首字符分桶 + 词条长度降序最长非重叠匹配；
 * - 利用 `WeakMap<ProseMirrorNode, ...>` 对未变动的段落实现 O(1) 缓存复用，
 *   万字长文连续中文输入仅重算当前正在编辑的单个段落。
 */

export interface EntityMatchSpan {
  from: number;
  to: number;
  item: EntityDictionaryItem;
}

interface BucketIndex {
  version: number;
  byFirstChar: Map<string, EntityDictionaryItem[]>;
}

function buildBucketIndex(dict: EntityDictionaryItem[], version: number): BucketIndex {
  const byFirstChar = new Map<string, EntityDictionaryItem[]>();
  for (const item of dict) {
    const first = item.term[0];
    if (!first) continue;
    let bucket = byFirstChar.get(first);
    if (!bucket) {
      bucket = [];
      byFirstChar.set(first, bucket);
    }
    bucket.push(item);
  }
  for (const bucket of byFirstChar.values()) {
    bucket.sort((a, b) => b.term.length - a.term.length);
  }
  return { version, byFirstChar };
}

/** 扫描单段纯文本中的世界书/人物词条命中区间（最长优先、互不重叠）。 */
export function scanParagraphEntities(
  text: string,
  dict: EntityDictionaryItem[],
  bucketIndex?: BucketIndex,
): EntityMatchSpan[] {
  if (!text || dict.length === 0) return [];
  const index = bucketIndex ?? buildBucketIndex(dict, -1);
  const matches: EntityMatchSpan[] = [];
  const occupied = new Uint8Array(text.length);

  for (let i = 0; i < text.length; i++) {
    if (occupied[i]) continue;
    const ch = text[i];
    if (!ch) continue;
    const bucket = index.byFirstChar.get(ch);
    if (!bucket) continue;

    for (const item of bucket) {
      const len = item.term.length;
      if (i + len > text.length) continue;
      if (!text.startsWith(item.term, i)) continue;

      let overlap = false;
      for (let k = i; k < i + len; k++) {
        if (occupied[k]) {
          overlap = true;
          break;
        }
      }
      if (overlap) continue;

      for (let k = i; k < i + len; k++) occupied[k] = 1;
      matches.push({ from: i, to: i + len, item });
      i += len - 1;
      break;
    }
  }

  return matches;
}

export interface WorldEntitySnapshot {
  enabled: boolean;
  version: number;
  dict: EntityDictionaryItem[];
}

export function createWorldEntityProvider(
  getSnapshot: () => WorldEntitySnapshot,
): EntityDecorationProvider {
  let cachedIndex: BucketIndex | null = null;
  let paraCache = new WeakMap<ProseMirrorNode, { version: number; ranges: EntityDecorationRange[] }>();
  let lastVersion = -1;

  return {
    id: 'world-entity-highlight',
    scanParagraph(paragraph: ProseMirrorNode, absPos: number): EntityDecorationRange[] {
      const snap = getSnapshot();
      if (!snap.enabled || snap.dict.length === 0) {
        return [];
      }
      if (snap.version !== lastVersion) {
        lastVersion = snap.version;
        paraCache = new WeakMap();
        cachedIndex = buildBucketIndex(snap.dict, snap.version);
      } else if (!cachedIndex) {
        cachedIndex = buildBucketIndex(snap.dict, snap.version);
      }

      const cached = paraCache.get(paragraph);
      if (cached && cached.version === snap.version) {
        // 段落文本未变，仅按新段落绝对位置平移偏移量。
        const base = absPos + 1;
        return cached.ranges.map((r) => ({
          ...r,
          from: base + r.from,
          to: base + r.to,
        }));
      }

      const relativeRanges: EntityDecorationRange[] = [];
      let textOffset = 0;
      paragraph.forEach((child) => {
        if (child.isText && child.text) {
          const hits = scanParagraphEntities(child.text, snap.dict, cachedIndex ?? undefined);
          for (const hit of hits) {
            relativeRanges.push({
              from: textOffset + hit.from,
              to: textOffset + hit.to,
              className: 'mewse-entity-hit',
              attributes: {
                'data-entity-kind': hit.item.kind,
                'data-entity-id': hit.item.id,
              },
            });
          }
          textOffset += child.text.length;
        } else {
          textOffset += child.nodeSize;
        }
      });

      paraCache.set(paragraph, { version: snap.version, ranges: relativeRanges });
      const base = absPos + 1;
      return relativeRanges.map((r) => ({
        ...r,
        from: base + r.from,
        to: base + r.to,
      }));
    },
  };
}

/** 无痕触发编辑器词条装饰重算（不触发 Dirty，不写入撤销历史）。 */
export function refreshEntityDecorations(editor: Editor | null): void {
  if (!editor || editor.isDestroyed) return;
  const tr = editor.state.tr
    .setMeta(entityDecorationPluginKey, true)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}
