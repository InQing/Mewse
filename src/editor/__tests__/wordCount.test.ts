// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { createMewseEditor } from '@/editor/createEditor';
import { countTextWords, IncrementalWordCounter } from '@/editor/wordCount';

describe('精准字数统计（前后端口径 1:1 一致）', () => {
  it('统计汉字+标点+英文数字可见字符，剔除空白与独占行 ---', () => {
    // 对齐 crates/mewse-core/src/stats/mod.rs 测试矩阵
    expect(countTextWords('雨停了。')).toEqual({ effective: 4, cjk: 3 });
    expect(countTextWords('「走吧。」')).toEqual({ effective: 5, cjk: 2 });
    expect(countTextWords('Hello world 2026')).toEqual({ effective: 14, cjk: 0 });
    expect(countTextWords('第一段\n---\n第二段——继续\u3000。')).toEqual({
      effective: 11,
      cjk: 8,
    });
    expect(countTextWords('---')).toEqual({ effective: 0, cjk: 0 });
  });

  it('1.5 万字长章下段落级增量字数计算准确且无明显延迟', () => {
    const paragraph = '沈舟站在雾气弥漫的码头上，听着远方传来的低沉船鸣，手里攥紧那封未曾拆开的旧信。'; // 39 字
    // 400 段 ≈ 15,600 字
    const longText = Array.from({ length: 400 }, () => paragraph).join('\n');
    const editor = createMewseEditor({ initialText: longText });
    const counter = new IncrementalWordCounter();

    const first = counter.countDoc(editor.state.doc);
    expect(first.effective).toBe(400 * 39);

    // 在首段末尾插入 2 字，校验耗时与准确度
    const t0 = performance.now();
    editor.view.dispatch(editor.state.tr.insertText('微光', 1));
    const after = counter.countDoc(editor.state.doc);
    const elapsedMs = performance.now() - t0;

    expect(after.effective).toBe(400 * 39 + 2);
    expect(elapsedMs).toBeLessThan(50);
    editor.destroy();
  });
});
