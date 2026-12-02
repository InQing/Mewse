// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { createMewseEditor, serializeDocToPlainText } from '@/editor/createEditor';
import {
  buildJournalDecorations,
  journalDecorationPluginKey,
} from '@/editor/extensions/journalHighlight';
import {
  anchorToJumpMatch,
  buildParagraphSpans,
  createAnchorFromEditorSelection,
  createAnchorFromPlainRange,
  mapAnchorThroughTransaction,
  plainOffsetToPmPos,
  pmPosToPlainOffset,
  reconcileTextAnchor,
} from '@/editor/softAnchor';
import type { AnnotationItem, ForeshadowItem } from '@/types/ipc';

describe('softAnchor 正文软锚定引擎与四层装饰', () => {
  it('双向偏移映射在含场景分割线与多段落文档中精确往返', () => {
    const raw = '第一段雾气渐起。\n---\n第二段「你来了。」\n第三段尾声';
    const editor = createMewseEditor({ initialText: raw });
    const doc = editor.state.doc;
    const spans = buildParagraphSpans(doc);

    expect(spans).toHaveLength(4);
    expect(spans[1]?.isDivider).toBe(true);

    const quote = '「你来了。」';
    const start = raw.indexOf(quote);
    const end = start + quote.length;
    const pmFrom = plainOffsetToPmPos(spans, start)!;
    const pmTo = plainOffsetToPmPos(spans, end)!;

    expect(doc.textBetween(pmFrom, pmTo, '\n')).toBe(quote);
    expect(pmPosToPlainOffset(spans, pmFrom)).toBe(start);
    expect(pmPosToPlainOffset(spans, pmTo)).toBe(end);

    editor.destroy();
  });

  it('编辑态前文增删实时平移区间且不改变摘录，整段删除则置为游离态并保留原快照', () => {
    const raw = '前文铺垫段落。\n沈舟在第三声船鸣时醒来。\n后续内容保留。';
    const editor = createMewseEditor({ initialText: raw });

    const quote = '第三声船鸣';
    const qStart = raw.indexOf(quote);
    const spans = buildParagraphSpans(editor.state.doc);
    let anchor = createAnchorFromEditorSelection(
      'doc-1',
      editor.state.doc,
      plainOffsetToPmPos(spans, qStart)!,
      plainOffsetToPmPos(spans, qStart + quote.length)!,
      'range',
    );

    // 1. 前文插入文字，锚点应精确平移，quote 保持不变
    const insertText = '雾港清晨，';
    const tr1 = editor.state.tr.insertText(insertText, 1);
    const oldDoc1 = editor.state.doc;
    editor.view.dispatch(tr1);
    anchor = mapAnchorThroughTransaction(anchor, tr1, oldDoc1, editor.state.doc);

    expect(anchor.orphaned).toBe(false);
    expect(anchor.quote).toBe(quote);
    expect(anchor.start).toBe(qStart + insertText.length);
    expect(anchor.end).toBe(qStart + insertText.length + quote.length);

    // 2. 删除包含锚点在内的整个段落，应置 orphaned = true 并完整保留原始 quote 快照
    const spans2 = buildParagraphSpans(editor.state.doc);
    const targetSpan = spans2[1]!;
    const tr2 = editor.state.tr.delete(targetSpan.pmPos, targetSpan.pmPos + targetSpan.pmSize);
    const oldDoc2 = editor.state.doc;
    editor.view.dispatch(tr2);
    anchor = mapAnchorThroughTransaction(anchor, tr2, oldDoc2, editor.state.doc);

    expect(anchor.orphaned).toBe(true);
    expect(anchor.quote).toBe(quote);

    // 3. 重新恢复该文本（如撤销或补回），应可自动重新吸附恢复
    const curText = serializeDocToPlainText(editor.state.doc);
    const restoredText = `${curText}\n沈舟在第三声船鸣时醒来。`;
    const recovered = reconcileTextAnchor(restoredText, anchor);
    expect(recovered.orphaned).toBe(false);
    expect(recovered.quote).toBe(quote);
    expect(restoredText.slice(recovered.start, recovered.end)).toBe(quote);

    editor.destroy();
  });

  it('重开章节或外部修改后通过前后文指纹消歧重吸附，原文彻底删除则游离', () => {
    const original = '甲段：灯塔亮起。\n乙段：他看着那扇门。\n丙段：门后是海。';
    const targetStart = original.indexOf('灯塔') + 0;
    // 在第二处出现一个同名片段测试前后文指纹消歧
    const multiDoc = '前半句：旧钥匙放在桌上。\n中间有很多描写。\n后半句：旧钥匙冰冷沉重。';
    const secondIdx = multiDoc.indexOf('旧钥匙', 15);
    const anchor = createAnchorFromPlainRange(
      'doc-x',
      multiDoc,
      'range',
      secondIdx,
      secondIdx + '旧钥匙'.length,
    );

    // 外部在开头加了大量文字导致全部偏移变化，且依然有两处「旧钥匙」
    const externallyEdited = `新增序言段落一大段文字。\n${multiDoc}`;
    const reattached = reconcileTextAnchor(externallyEdited, anchor);
    expect(reattached.orphaned).toBe(false);
    expect(reattached.prefix).toContain('后半句：');
    expect(externallyEdited.slice(reattached.start, reattached.end)).toBe('旧钥匙');
    expect(reattached.start).toBeGreaterThan(20);

    // 若局部改写了几个字（保留主要语义），也应模糊重吸附命中
    const paraDoc = '雾港的钟楼在午夜响了三声。';
    const paraAnchor = createAnchorFromPlainRange('doc-y', paraDoc, 'paragraph', 0, paraDoc.length);
    const slightlyEdited = '序幕。\n雾港的钟楼在午夜低沉响了三声。';
    const fuzzyReattached = reconcileTextAnchor(slightlyEdited, paraAnchor);
    expect(fuzzyReattached.orphaned).toBe(false);
    expect(slightlyEdited.slice(fuzzyReattached.start, fuzzyReattached.end)).toBe(
      '雾港的钟楼在午夜低沉响了三声。',
    );

    // 若原句被彻底删改殆尽，必置 orphaned = true 且保留原始 quote
    const wipedOut = '完全无关的新章节内容。';
    const orphaned = reconcileTextAnchor(wipedOut, anchor);
    expect(orphaned.orphaned).toBe(true);
    expect(orphaned.quote).toBe('旧钥匙');
    expect(targetStart).toBeGreaterThanOrEqual(0);
  });

  it('已解决的行动型批注不再生成正文装饰节点，脂批不受影响', () => {
    const text = '窗外起雾，旧钟敲响第三声。';
    const editor = createMewseEditor({ initialText: text });
    const rangeAnchor = createAnchorFromPlainRange('doc-x', text, 'range', 0, 4);
    const paraAnchor = createAnchorFromPlainRange('doc-x', text, 'paragraph', 0, text.length);

    const build = (annotations: AnnotationItem[]) =>
      buildJournalDecorations(editor.state.doc, {
        docId: 'doc-x',
        showAnnotations: true,
        showForeshadows: false,
        revision: 1,
        annotations,
        foreshadows: [],
      }).find();

    const makeAnn = (
      id: string,
      type: AnnotationItem['type'],
      resolved: boolean,
      anchor: AnnotationItem['anchor'],
    ): AnnotationItem => ({
      id,
      docId: 'doc-x',
      type,
      content: 'c',
      anchor,
      resolved,
      createdAt: 1,
      updatedAt: 1,
    });

    // 未解决：划词与整段均生成装饰
    expect(build([makeAnn('a1', 'fix', false, rangeAnchor)])).toHaveLength(1);
    expect(build([makeAnn('a2', 'check', false, paraAnchor)])).toHaveLength(1);

    // 已解决：不生成任何装饰节点，正文无痕迹也不可点击
    expect(build([makeAnn('a1', 'fix', true, rangeAnchor)])).toHaveLength(0);
    expect(build([makeAnn('a2', 'check', true, paraAnchor)])).toHaveLength(0);

    // 脂批不参与解决流程，即使数据里被置为已解决也不应影响其展示策略
    expect(build([makeAnn('a3', 'note', true, rangeAnchor)])).toHaveLength(1);

    editor.destroy();
  });

  it('四层正交装饰在万字单章高速输入时保持流畅，且底层纯文本零污染', () => {
    const paragraph = '沈舟望着雾港灯塔说道：「今晚潮汐不对，大家先回船舱。」';
    const lines = Array.from({ length: 420 }, (_, i) => `第${i + 1}段，${paragraph}`);
    const bigText = lines.join('\n');
    expect(bigText.length).toBeGreaterThan(12000);

    const annotations: AnnotationItem[] = [
      {
        id: 'ann-1',
        docId: 'doc-big',
        type: 'fix',
        content: '润色',
        anchor: createAnchorFromPlainRange('doc-big', bigText, 'range', 12, 22),
        resolved: false,
        createdAt: 1,
        updatedAt: 1,
      },
      {
        id: 'ann-2',
        docId: 'doc-big',
        type: 'note',
        content: '脂批吐槽',
        anchor: createAnchorFromPlainRange('doc-big', bigText, 'paragraph', 0, lines[0]!.length),
        resolved: false,
        createdAt: 1,
        updatedAt: 1,
      },
    ];
    const foreshadows: ForeshadowItem[] = [
      {
        id: 'fs-1',
        title: '灯塔暗号',
        truth: '秘密',
        status: 'open',
        arcTag: '雾港',
        notes: '',
        anchors: [
          {
            id: 'fa-1',
            role: 'plant',
            note: '',
            anchor: createAnchorFromPlainRange('doc-big', bigText, 'range', 16, 26),
            createdAt: 1,
          },
        ],
        createdAt: 1,
        updatedAt: 1,
      },
    ];

    const editor = createMewseEditor({
      initialText: bigText,
      dialogueHighlight: true,
      entityProviders: [
        {
          id: 'test-entity',
          scanParagraph: (node, pos) => {
            const idx = node.textContent.indexOf('沈舟');
            if (idx === -1) return [];
            return [{ from: pos + 1 + idx, to: pos + 1 + idx + 2, className: 'mewse-entity-hit' }];
          },
        },
      ],
      journalSnapshot: () => ({
        docId: 'doc-big',
        showAnnotations: true,
        showForeshadows: true,
        revision: 1,
        annotations,
        foreshadows,
      }),
    });

    const decoSet = buildJournalDecorations(editor.state.doc, {
      docId: 'doc-big',
      showAnnotations: true,
      showForeshadows: true,
      revision: 1,
      annotations,
      foreshadows,
    });
    expect(decoSet.find().length).toBeGreaterThanOrEqual(3);
    expect(journalDecorationPluginKey.getState(editor.state)?.find().length).toBeGreaterThanOrEqual(3);

    // 连续高速输入 60 次事务，验证性能与文本纯净性
    const t0 = performance.now();
    for (let i = 0; i < 60; i++) {
      editor.view.dispatch(editor.state.tr.insertText('风', editor.state.doc.content.size - 1));
    }
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(1500);

    const exportedPlain = serializeDocToPlainText(editor.state.doc);
    expect(exportedPlain.endsWith('风'.repeat(60))).toBe(true);
    expect(exportedPlain).not.toContain('◆');
    expect(exportedPlain).not.toContain('ann-1');

    const jump = anchorToJumpMatch(bigText, annotations[0]!.anchor);
    expect(jump).toEqual({ paragraphIndex: 0, utf16Offset: 12, utf16Len: 10 });

    editor.destroy();
  });
});
