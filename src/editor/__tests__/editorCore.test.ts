// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { createMewseEditor, serializeDocToPlainText } from '@/editor/createEditor';
import {
  collectFindMatches,
  replaceAllFindMatches,
  updateFindHighlight,
} from '@/editor/extensions/findHighlight';
import { buildPastedSlice, purifyPastedLines } from '@/editor/serializer';

describe('Tiptap Headless 微内核、粘贴净化与查找替换', () => {
  it('严格禁用 StarterKit 富文本节点与 Marks，符号不会误触发格式转换', () => {
    const editor = createMewseEditor({
      initialText: '# 一级标题\n*斜体与加粗*\n***\n___\n---\n普通正文',
    });

    const nodeNames = Object.keys(editor.schema.nodes);
    const markNames = Object.keys(editor.schema.marks);
    expect(nodeNames.sort()).toEqual(['doc', 'paragraph', 'sceneDivider', 'text']);
    expect(markNames).toEqual([]);

    // `***` 和 `___` 保持纯文本段落，只有独占行 `---` 是 sceneDivider
    const types: string[] = [];
    editor.state.doc.forEach((node) => types.push(node.type.name));
    expect(types).toEqual([
      'paragraph',
      'paragraph',
      'paragraph',
      'paragraph',
      'sceneDivider',
      'paragraph',
    ]);
    expect(serializeDocToPlainText(editor.state.doc)).toBe(
      '# 一级标题\n*斜体与加粗*\n***\n___\n---\n普通正文',
    );
    editor.destroy();
  });

  it('双向序列化 100% 幂等且保留空段落', () => {
    const raw = '第一段\n\n---\n第二段\n';
    const editor = createMewseEditor({ initialText: raw });
    expect(serializeDocToPlainText(editor.state.doc)).toBe(raw);
    editor.destroy();
  });

  it('纯文本粘贴净化剥离段首全角空格与多余空白并支持单步撤销', () => {
    const editor = createMewseEditor({ initialText: '开头' });
    editor.commands.focus('end');

    const lines = purifyPastedLines('\r\n　　第一段话。\r\n\t  第二段话。\r\n　---\r\n　　第三段。\r\n');
    expect(lines).toEqual(['第一段话。', '第二段话。', '---', '第三段。']);

    const slice = buildPastedSlice(lines, editor.schema);
    expect(slice).not.toBeNull();
    editor.view.dispatch(editor.state.tr.replaceSelection(slice!));
    expect(serializeDocToPlainText(editor.state.doc)).toBe(
      '开头第一段话。\n第二段话。\n---\n第三段。',
    );

    // 单步 Undo 完整撤回整次粘贴
    expect(editor.commands.undo()).toBe(true);
    expect(serializeDocToPlainText(editor.state.doc)).toBe('开头');
    editor.destroy();
  });

  it('单章查找跳过场景分割线，全部替换支持单步撤销且不破坏 ---', () => {
    const initial = '沈舟望向大海。\n---\n沈舟听见船鸣。\n沈舟点亮灯塔。';
    const editor = createMewseEditor({ initialText: initial });

    const matches = collectFindMatches(editor.state.doc, '---', false);
    expect(matches).toEqual([]);

    updateFindHighlight(editor, { query: '沈舟', caseSensitive: false, activeIndex: 0 });
    const count = replaceAllFindMatches(editor, '林舟');
    expect(count).toBe(3);
    expect(serializeDocToPlainText(editor.state.doc)).toBe(
      '林舟望向大海。\n---\n林舟听见船鸣。\n林舟点亮灯塔。',
    );

    // 一次撤销恢复全部 3 处替换且场景分隔线依然完好
    expect(editor.commands.undo()).toBe(true);
    expect(serializeDocToPlainText(editor.state.doc)).toBe(initial);
    editor.destroy();
  });
});
