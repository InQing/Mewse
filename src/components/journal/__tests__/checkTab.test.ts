// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { createMewseEditor, serializeDocToPlainText } from '@/editor/createEditor';
import { journalDecorationPluginKey, type JournalDecorationSnapshot } from '@/editor/extensions/journalHighlight';
import { countDemoDialogueChars, demoCheckReport, demoLocateWord } from '@/services/demo';

function makeSnapshot(overrides: Partial<JournalDecorationSnapshot>): JournalDecorationSnapshot {
  return {
    docId: 'doc-1',
    showAnnotations: true,
    showForeshadows: true,
    revision: 1,
    annotations: [],
    foreshadows: [],
    checkWord: null,
    ...overrides,
  };
}

describe('写作体检：对话识别与节奏口径', () => {
  it('仅统计段内闭合引号，未闭合前引号不向后穿透', () => {
    expect(countDemoDialogueChars('「走吧。」他说。')).toBe(5);
    expect(countDemoDialogueChars('“你 好”')).toBe(4);
    expect(countDemoDialogueChars('「没闭合呢')).toBe(0);
    expect(countDemoDialogueChars('没有对话')).toBe(0);
  });

  it('体检报告剔除分割线与空行，并输出节奏指标', () => {
    const content = `第一段只有几个字。

---

「这是对话。」母亲说。
${'长'.repeat(120)}`;
    const report = demoCheckReport(
      'chapter',
      'doc-ch-5',
      [{ docId: 'doc-ch-5', content }],
      null,
      [],
    );
    expect(report.docCount).toBe(1);
    expect(report.metrics.paragraphCount).toBe(3);
    expect(report.metrics.dialoguePercent).toBeGreaterThan(0);
    expect(report.metrics.longParagraphs).toHaveLength(1);
    // 段落序号沿用原始行索引（含空行与分割线）
    expect(report.metrics.longParagraphs[0]?.paragraphIndex).toBe(5);
    expect(report.metrics.maxParagraphLength).toBe(120);
  });

  it('高频词过滤虚词与设定专名，并去残片', () => {
    const content =
      '沈舟微微一笑。雨棚滴水，雨棚滴水，雨棚滴水。微微一笑。微微一笑。沈舟微微一笑。';
    const studio = {
      schemaVersion: 1,
      world: {
        categories: [],
        entries: [
          {
            id: 'w-1',
            categoryId: 'cat-place',
            name: '沈舟',
            aliases: [],
            tags: [],
            body: '',
            updatedAt: 0,
          },
        ],
      },
      characters: { items: [], graph: { schemaVersion: 1, view: { scale: 1, tx: 0, ty: 0 }, nodes: {}, edges: [] } },
      plot: {
        masterOutline: '',
        beats: [],
        timelines: { schemaVersion: 1, activeTrackId: 'tl-main', tracks: [] },
      },
    } as never;

    // 使用单章范围，确保统计只覆盖本次传入的覆盖正文。
    const report = demoCheckReport('chapter', 'doc-ch-5', [{ docId: 'doc-ch-5', content }], studio, []);
    const words = report.phrases.map((p) => p.word);
    expect(words).toContain('微微一笑');
    expect(words).toContain('雨棚滴水');
    // 残片不得出现
    expect(words).not.toContain('微一');
    expect(words).not.toContain('一笑');
    // 设定专名必须排除
    expect(words.some((w) => w.includes('沈舟'))).toBe(false);
  });

  it('忽略词会从高频列表消失', () => {
    const content = '雨棚滴水。雨棚滴水。雨棚滴水。';
    const report = demoCheckReport('chapter', 'doc-ch-5', [{ docId: 'doc-ch-5', content }], null, [
      '雨棚滴水',
    ]);
    expect(report.phrases.map((p) => p.word)).not.toContain('雨棚滴水');
    expect(report.ignoredWords).toEqual(['雨棚滴水']);
  });

  it('高频词定位跳过分割线段落并返回 UTF-16 偏移', () => {
    const content = '沈舟微微一笑。\n---\n她微微一笑，微微一笑。';
    const hits = demoLocateWord(content, '微微一笑');
    expect(hits).toHaveLength(3);
    expect(hits.every(([para]) => para !== 1)).toBe(true);
    expect(hits[0]).toEqual([0, 2, 4]);
  });
});

describe('体检高频词正文联动高亮（Layer 5）', () => {
  it('高亮全部出现处且不污染底层纯文本', () => {
    const text = '微微一笑，微微一笑，微微一笑。\n这是一段没有关联的文字。';
    const editor = createMewseEditor({
      initialText: text,
      journalSnapshot: () => makeSnapshot({ checkWord: '微微一笑' }),
    });

    const decos = journalDecorationPluginKey.getState(editor.state)?.find() ?? [];
    expect(decos).toHaveLength(3);
    expect(serializeDocToPlainText(editor.state.doc)).toBe(text);
  });

  it('空词与专注模式退避时不产生任何高亮装饰', () => {
    const editor = createMewseEditor({
      initialText: '微微一笑。',
      journalSnapshot: () => makeSnapshot({ checkWord: null }),
    });
    expect(journalDecorationPluginKey.getState(editor.state)?.find() ?? []).toHaveLength(0);
  });
});
