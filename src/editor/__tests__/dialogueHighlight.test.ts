// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { createMewseEditor, serializeDocToPlainText, setEditorDialogueHighlight } from '@/editor/createEditor';
import {
  dialogueHighlightPluginKey,
  findDialogueRangesInParagraph,
} from '@/editor/extensions/dialogueHighlight';

describe('对话文本视觉高亮（严格单段闭合隔离）', () => {
  it('识别中文双引号与直角引号并支持嵌套单引号', () => {
    const line1 = '“听见了吗？”他说，“母亲以前常说‘灯亮着，船就回来’呢。”';
    const r1 = findDialogueRangesInParagraph(line1);
    expect(r1.map((r) => line1.slice(r.from, r.to))).toEqual([
      '“听见了吗？”',
      '“母亲以前常说‘灯亮着，船就回来’呢。”',
    ]);

    const line2 = '「这是『雾港』的规矩。」他补充道。';
    const r2 = findDialogueRangesInParagraph(line2);
    expect(r2.map((r) => line2.slice(r.from, r.to))).toEqual(['「这是『雾港』的规矩。」']);
  });

  it('未闭合的前引号在当前段与后续段落均绝不穿透染色', () => {
    const editor = createMewseEditor({
      initialText: [
        '第一段“这句前引号没有闭合，',
        '第二段正常叙述内容。',
        '第三段“这句是正常闭合的。”结尾叙述。',
      ].join('\n'),
      dialogueHighlight: true,
    });

    const pluginState = dialogueHighlightPluginKey.getState(editor.state);
    expect(pluginState?.enabled).toBe(true);
    const decos = pluginState?.decorations.find() ?? [];
    // 只有第三段里的完整闭合对话被高亮，第一段与第二段无任何装饰！
    expect(decos).toHaveLength(1);
    const highlightedText = editor.state.doc.textBetween(decos[0]!.from, decos[0]!.to);
    expect(highlightedText).toBe('“这句是正常闭合的。”');

    // 关闭开关后立刻清空装饰，且底层纯文本纹丝不动
    setEditorDialogueHighlight(editor, false);
    const offDecos = dialogueHighlightPluginKey.getState(editor.state)?.decorations.find() ?? [];
    expect(offDecos).toHaveLength(0);
    expect(serializeDocToPlainText(editor.state.doc)).toBe(
      ['第一段“这句前引号没有闭合，', '第二段正常叙述内容。', '第三段“这句是正常闭合的。”结尾叙述。'].join(
        '\n',
      ),
    );
    editor.destroy();
  });
});
