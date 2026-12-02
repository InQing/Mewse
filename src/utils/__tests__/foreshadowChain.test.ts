import { describe, expect, it } from 'vitest';

import type { BookTree, ForeshadowItem } from '@/types/ipc';
import {
  buildBookOrderIndex,
  buildForeshadowChain,
  computeForeshadowPendingSpan,
} from '@/utils/foreshadowChain';

function makeAnchor(docId: string, start = 0) {
  return {
    docId,
    kind: 'range' as const,
    quote: `片段-${docId}`,
    prefix: '',
    suffix: '',
    start,
    end: start + 6,
    orphaned: false,
  };
}

function makeTree(chapterOrder: Array<{ docId: string; title: string }>): BookTree {
  return {
    bookId: 'book-1',
    title: '测试书',
    status: 'serializing',
    serverTime: 1,
    repaired: [],
    drafts: [
      {
        docId: 'draft-1',
        title: '灵感碎片',
        fileName: '001_灵感碎片.txt',
        order: 1,
        wordCount: 100,
        countedBaseline: 100,
        updatedAt: 1,
      },
    ],
    volumes: [
      {
        volumeId: 'vol-1',
        title: '第一卷',
        folderName: '01_第一卷',
        order: 1,
        updatedAt: 1,
        chapters: chapterOrder.map((ch, idx) => ({
          docId: ch.docId,
          title: ch.title,
          fileName: `${String(idx + 1).padStart(3, '0')}_${ch.title}.txt`,
          order: idx + 1,
          wordCount: 1000,
          countedBaseline: 1000,
          updatedAt: 1,
        })),
      },
    ],
  };
}

describe('foreshadowChain 同线串联与目录变更自适应', () => {
  it('依当前目录顺序串联锚点，并在调序或拆章后自动更新足迹链与跨章数', () => {
    const fs: ForeshadowItem = {
      id: 'fs-1',
      title: '旧船票秘密',
      truth: '指向二十年前事故',
      status: 'open',
      arcTag: '主线',
      notes: '',
      anchors: [
        { id: 'fa-late', role: 'hint', note: '重提', anchor: makeAnchor('ch-3', 10), createdAt: 200 },
        { id: 'fa-early', role: 'plant', note: '初埋', anchor: makeAnchor('ch-1', 5), createdAt: 100 },
        { id: 'fa-draft', role: 'hint', note: '草稿试写', anchor: makeAnchor('draft-1', 0), createdAt: 300 },
      ],
      createdAt: 100,
      updatedAt: 300,
    };

    // 初始顺序：ch-1, ch-2, ch-3, ch-4, ch-5
    const tree1 = makeTree([
      { docId: 'ch-1', title: '序幕' },
      { docId: 'ch-2', title: '风起' },
      { docId: 'ch-3', title: '港口' },
      { docId: 'ch-4', title: '暗潮' },
      { docId: 'ch-5', title: '归来' },
    ]);
    const index1 = buildBookOrderIndex(tree1);
    const chain1 = buildForeshadowChain(fs, index1);

    expect(chain1.map((n) => n.anchor.id)).toEqual(['fa-early', 'fa-late', 'fa-draft']);
    expect(chain1[1]?.gapFromPrev).toBe(2); // ch-1 -> ch-3 相隔 2 章
    expect(chain1[2]?.gapFromPrev).toBeNull(); // 草稿不计正文跨章距
    expect(computeForeshadowPendingSpan(fs, index1)).toBe(2); // 最后正文节点 ch-3 距 ch-5 已跨 2 章

    // 模拟拆章与章节拖拽调序：把 ch-3 调至 ch-1 之前，且中间插入新章 ch-mid
    const tree2 = makeTree([
      { docId: 'ch-3', title: '港口' },
      { docId: 'ch-mid', title: '过渡' },
      { docId: 'ch-1', title: '序幕' },
      { docId: 'ch-2', title: '风起' },
      { docId: 'ch-4', title: '暗潮' },
      { docId: 'ch-5', title: '归来' },
    ]);
    const index2 = buildBookOrderIndex(tree2);
    const chain2 = buildForeshadowChain(fs, index2);

    expect(chain2.map((n) => n.anchor.id)).toEqual(['fa-late', 'fa-early', 'fa-draft']);
    expect(chain2[1]?.gapFromPrev).toBe(2); // ch-3 -> ch-mid -> ch-1 相隔 2 章
    expect(computeForeshadowPendingSpan(fs, index2)).toBe(3); // 最后正文节点变为 ch-1，距末尾 ch-5 已跨 3 章
  });

  it('已回收或纯铺垫状态不展示未回收跨章提醒', () => {
    const tree = makeTree([
      { docId: 'ch-1', title: '第一章' },
      { docId: 'ch-2', title: '第二章' },
    ]);
    const idx = buildBookOrderIndex(tree);

    const setupFs: ForeshadowItem = {
      id: 'fs-setup',
      title: '氛围铺垫',
      truth: '',
      status: 'setup',
      arcTag: '',
      notes: '',
      anchors: [{ id: 'a1', role: 'hint', note: '', anchor: makeAnchor('ch-1'), createdAt: 1 }],
      createdAt: 1,
      updatedAt: 1,
    };
    const resolvedFs: ForeshadowItem = { ...setupFs, id: 'fs-res', status: 'resolved' };

    expect(computeForeshadowPendingSpan(setupFs, idx)).toBeNull();
    expect(computeForeshadowPendingSpan(resolvedFs, idx)).toBeNull();
  });
});
