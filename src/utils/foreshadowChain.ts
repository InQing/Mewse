import type { BookTree, ForeshadowAnchor, ForeshadowItem } from '@/types/ipc';

/**
 * 伏笔同线串联与跨章计数算法（V2-S2-FR-4.3）：
 *
 * - 依据作品当前目录树（卷 → 章）实时计算每个锚点的目录位置与前后间隔章数；
 * - 正文拆章、并章或拖拽调序后，足迹链顺序与未回收跨章提示自动随目录同步更新；
 * - 草稿箱文档的锚点排在正文卷章之后并标明「草稿」，不虚增正文跨章间隔。
 */

export interface DocLocationInfo {
  docId: string;
  isChapter: boolean;
  /** 正文卷章的 0 基连续序号；草稿文档为 `null`。 */
  chapterIndex: number | null;
  /** 排序权重（正文在前 `0..N-1`，草稿在后，未知文档最后）。 */
  sortOrder: number;
  /** 展示用简洁来源，如 `第 3 章 · 旧灯塔` 或 `草稿 001 · 片段`。 */
  displayLabel: string;
  volumeTitle: string;
}

export interface BookOrderIndex {
  totalChapters: number;
  byDocId: Map<string, DocLocationInfo>;
}

/** 从当前 `BookTree` 构建所有文档的实时目录序索引。 */
export function buildBookOrderIndex(tree: BookTree | null): BookOrderIndex {
  const byDocId = new Map<string, DocLocationInfo>();
  if (!tree) {
    return { totalChapters: 0, byDocId };
  }

  let chapterCursor = 0;
  for (const volume of tree.volumes) {
    for (const ch of volume.chapters) {
      byDocId.set(ch.docId, {
        docId: ch.docId,
        isChapter: true,
        chapterIndex: chapterCursor,
        sortOrder: chapterCursor,
        displayLabel: `第 ${ch.order} 章 · ${ch.title}`,
        volumeTitle: volume.title,
      });
      chapterCursor += 1;
    }
  }

  const totalChapters = chapterCursor;
  tree.drafts.forEach((draft, idx) => {
    byDocId.set(draft.docId, {
      docId: draft.docId,
      isChapter: false,
      chapterIndex: null,
      sortOrder: totalChapters + idx,
      displayLabel: `草稿 ${String(draft.order).padStart(3, '0')} · ${draft.title}`,
      volumeTitle: '草稿箱',
    });
  });

  return { totalChapters, byDocId };
}

export interface ForeshadowChainNode {
  anchor: ForeshadowAnchor;
  location: DocLocationInfo | null;
  /** 与上一个正文节点相隔的章节数；同章为 `0`，首位或涉及草稿为 `null`。 */
  gapFromPrev: number | null;
}

/** 按当前目录序串联同一伏笔的全部正文锚点，并计算相邻节点间隔章数。 */
export function buildForeshadowChain(
  foreshadow: ForeshadowItem,
  orderIndex: BookOrderIndex,
): ForeshadowChainNode[] {
  const sorted = [...foreshadow.anchors].sort((a, b) => {
    const orderA = orderIndex.byDocId.get(a.anchor.docId)?.sortOrder ?? Number.MAX_SAFE_INTEGER;
    const orderB = orderIndex.byDocId.get(b.anchor.docId)?.sortOrder ?? Number.MAX_SAFE_INTEGER;
    if (orderA !== orderB) return orderA - orderB;
    if (a.anchor.start !== b.anchor.start) return a.anchor.start - b.anchor.start;
    return a.createdAt - b.createdAt;
  });

  return sorted.map((item, idx) => {
    const loc = orderIndex.byDocId.get(item.anchor.docId) ?? null;
    const prevLoc =
      idx > 0 ? (orderIndex.byDocId.get(sorted[idx - 1]!.anchor.docId) ?? null) : null;

    let gapFromPrev: number | null = null;
    if (loc?.chapterIndex !== null && loc?.chapterIndex !== undefined && prevLoc?.chapterIndex !== null && prevLoc?.chapterIndex !== undefined) {
      gapFromPrev = Math.max(0, loc.chapterIndex - prevLoc.chapterIndex);
    }

    return {
      anchor: item,
      location: loc,
      gapFromPrev,
    };
  });
}

/**
 * 计算 `open`（未回收）伏笔距最近一次正文锚点已跨越的章节数：
 * - 仅 `status === 'open'` 时返回非空数字；
 * - 无正文卷章锚点（例如纯宏观备忘或仅在草稿箱）时返回 `null`。
 */
export function computeForeshadowPendingSpan(
  foreshadow: ForeshadowItem,
  orderIndex: BookOrderIndex,
): number | null {
  if (foreshadow.status !== 'open' || orderIndex.totalChapters === 0) return null;
  const chain = buildForeshadowChain(foreshadow, orderIndex);
  let lastChapterIdx: number | null = null;
  for (const node of chain) {
    if (node.location?.chapterIndex !== null && node.location?.chapterIndex !== undefined) {
      lastChapterIdx = node.location.chapterIndex;
    }
  }
  if (lastChapterIdx === null) return null;
  return Math.max(0, orderIndex.totalChapters - 1 - lastChapterIdx);
}

/** 判断一条伏笔是否属于某个文档。 */
export function getDocumentDocDisplayLabel(
  docId: string,
  orderIndex: BookOrderIndex,
): string {
  return orderIndex.byDocId.get(docId)?.displayLabel ?? '已移除文档';
}
