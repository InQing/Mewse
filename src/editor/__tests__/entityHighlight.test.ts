// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import {
  createMewseEditor,
  refreshEntityDecorations,
  serializeDocToPlainText,
} from '@/editor/createEditor';
import {
  createWorldEntityProvider,
  scanParagraphEntities,
} from '@/editor/extensions/entityHighlight';
import { entityDecorationPluginKey } from '@/editor/extensions/slots/types';
import type { EntityDictionaryItem } from '@/stores/studio';

const SAMPLE_DICT: EntityDictionaryItem[] = [
  {
    term: '第四声船鸣',
    kind: 'world',
    id: 'w-horn',
    title: '船鸣法则',
    badge: '设定与规则',
    aliases: ['船鸣'],
    summary: '第四声仅在旧信送达前出现',
  },
  {
    term: '船鸣',
    kind: 'world',
    id: 'w-horn',
    title: '船鸣法则',
    badge: '设定与规则',
    aliases: ['第四声船鸣'],
    summary: '第四声仅在旧信送达前出现',
  },
  {
    term: '沈舟',
    kind: 'character',
    id: 'c-shenzhou',
    title: '沈舟',
    badge: '主角',
    aliases: ['阿舟'],
    summary: '归乡气象员',
  },
  {
    term: '阿舟',
    kind: 'character',
    id: 'c-shenzhou',
    title: '沈舟',
    badge: '主角',
    aliases: ['沈舟'],
    summary: '归乡气象员',
  },
];

describe('entityHighlight 词条识别与零污染', () => {
  it('最长优先匹配且互不重叠，不破坏纯文本序列化', () => {
    const text = '沈舟等待第四声船鸣，阿舟听见了船鸣。';
    const hits = scanParagraphEntities(text, SAMPLE_DICT);
    expect(hits.map((h) => text.slice(h.from, h.to))).toEqual([
      '沈舟',
      '第四声船鸣',
      '阿舟',
      '船鸣',
    ]);
    expect(hits[0]?.item.kind).toBe('character');
    expect(hits[1]?.item.id).toBe('w-horn');
  });

  it('开启/关闭识别与刷新不改变纯文本且不污染撤销栈', () => {
    let enabled = true;
    let version = 1;
    const provider = createWorldEntityProvider(() => ({
      enabled,
      version,
      dict: SAMPLE_DICT,
    }));

    const initial = '沈舟站在旧灯塔下，等待第四声船鸣。';
    const editor = createMewseEditor({
      initialText: initial,
      entityProviders: [provider],
    });

    const decosOn = entityDecorationPluginKey.getState(editor.state);
    expect(decosOn?.find().length).toBe(2);
    expect(serializeDocToPlainText(editor.state.doc)).toBe(initial);

    // 关闭识别后，Decoration 归零且原文丝毫不动
    enabled = false;
    version += 1;
    refreshEntityDecorations(editor);
    const decosOff = entityDecorationPluginKey.getState(editor.state);
    expect(decosOff?.find().length).toBe(0);
    expect(serializeDocToPlainText(editor.state.doc)).toBe(initial);

    // 不可撤销（addToHistory: false），Ctrl+Z 不会撤销识别开关
    expect(editor.can().undo()).toBe(false);
    editor.destroy();
  });

  it('1.5 万字长文增量扫描保持毫秒级流畅度', () => {
    const dict: EntityDictionaryItem[] = Array.from({ length: 120 }, (_, i) => ({
      term: `雾港地标${i}`,
      kind: i % 2 === 0 ? 'world' : 'character',
      id: `id-${i}`,
      title: `雾港地标${i}`,
      badge: '设定',
      aliases: [],
      summary: '摘要',
    }));
    dict.push(...SAMPLE_DICT);

    const para = '沈舟沿着长堤走向雾港地标12，听见远海传来第四声船鸣，风声吹过石阶。';
    const longText = Array.from({ length: 500 }, () => para).join('\n'); // ~16,500 字

    let version = 1;
    const provider = createWorldEntityProvider(() => ({
      enabled: true,
      version,
      dict,
    }));
    const editor = createMewseEditor({
      initialText: longText,
      entityProviders: [provider],
    });

    // 在末尾单段插入文字，仅该段重算，其余 499 段命中 WeakMap 缓存
    const start = performance.now();
    editor.commands.focus('end');
    editor.commands.insertContent('他又听见阿舟的名字。');
    const elapsed = performance.now() - start;

    expect(elapsed).toBeLessThan(120);
    expect(serializeDocToPlainText(editor.state.doc).length).toBeGreaterThan(15000);
    editor.destroy();
  });
});
