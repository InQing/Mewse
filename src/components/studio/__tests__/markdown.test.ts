import { describe, expect, it } from 'vitest';

import {
  looksLikeMarkdown,
  parseMarkdownToDoc,
  serializeDocToMarkdown,
} from '@/components/studio/studio-markdown';

describe('studio-markdown 双向编解码器', () => {
  it('解析全部 11 种块级与行内语法并支持嵌套列表', () => {
    const md = [
      '# 一级标题',
      '## 二级标题',
      '### 三级标题',
      '> 浓雾起时点亮铜灯',
      '> 第二行引用',
      '- **第一条** `clue`',
      '  - 子项 ~~已划掉~~',
      '- 第二条 *斜体*',
      '---',
      '1. 有序第一项',
      '2. 有序第二项',
      '- [ ] 待补充背景',
      '- [x] 已完成人物小传',
      '  - [ ] 子任务',
    ].join('\n');

    const doc = parseMarkdownToDoc(md);
    const blocks = doc.content ?? [];
    const types = blocks.map((n) => n.type);
    expect(types).toEqual([
      'heading',
      'heading',
      'heading',
      'blockquote',
      'bulletList',
      'horizontalRule',
      'orderedList',
      'taskList',
    ]);

    expect(blocks[0]?.attrs?.level).toBe(1);
    expect(blocks[1]?.attrs?.level).toBe(2);
    expect(blocks[2]?.attrs?.level).toBe(3);

    // 引用块两行合并为一个 blockquote
    expect(blocks[3]?.content).toHaveLength(2);

    // 无序列表包含嵌套子列表及删除线 mark
    const subBullet = blocks[4]?.content?.[0]?.content?.[1];
    expect(subBullet?.type).toBe('bulletList');
    const strikeNode = subBullet?.content?.[0]?.content?.[0]?.content?.[1];
    expect(strikeNode?.text).toBe('已划掉');
    expect(strikeNode?.marks).toEqual([{ type: 'strike' }]);

    // 任务清单勾选态与子任务嵌套
    const taskList = blocks[7];
    expect(taskList?.content?.[0]?.attrs?.checked).toBe(false);
    expect(taskList?.content?.[1]?.attrs?.checked).toBe(true);
    expect(taskList?.content?.[1]?.content?.[1]?.type).toBe('taskList');
    expect(taskList?.content?.[1]?.content?.[1]?.content?.[0]?.attrs?.checked).toBe(false);
  });

  it('支持中文无空格紧邻行内混合语法', () => {
    const md = '他本来~~已经死了~~，其实是**关键角色**并携带`青灯`与*秘信*。';
    const doc = parseMarkdownToDoc(md);
    const nodes = doc.content?.[0]?.content ?? [];

    expect(nodes).toEqual([
      { type: 'text', text: '他本来' },
      { type: 'text', text: '已经死了', marks: [{ type: 'strike' }] },
      { type: 'text', text: '，其实是' },
      { type: 'text', text: '关键角色', marks: [{ type: 'bold' }] },
      { type: 'text', text: '并携带' },
      { type: 'text', text: '青灯', marks: [{ type: 'code' }] },
      { type: 'text', text: '与' },
      { type: 'text', text: '秘信', marks: [{ type: 'italic' }] },
      { type: 'text', text: '。' },
    ]);

    expect(serializeDocToMarkdown(doc)).toBe(md);
  });

  it('往返序列化具备幂等性', () => {
    const md = [
      '# 设定总纲',
      '',
      '> 旧港失火案',
      '',
      '- **林晚**：守灯人后裔',
      '  - 随身携带`铜灯`',
      '- ~~旧设定已废弃~~',
      '',
      '---',
      '',
      '1. 第一幕',
      '2. 第二幕',
      '',
      '- [ ] 补全反派动机',
      '- [x] 敲定结局锚点',
      '  - [ ] 核对时间线',
    ].join('\n');

    const firstPass = serializeDocToMarkdown(parseMarkdownToDoc(md));
    const secondPass = serializeDocToMarkdown(parseMarkdownToDoc(firstPass));
    expect(firstPass).toBe(md);
    expect(secondPass).toBe(firstPass);
  });

  it('原生 HTML 标签作为纯文本安全保留且往返不丢字', () => {
    const raw = '<script>alert(1)</script><img src=x onerror=alert(2)>';
    const doc = parseMarkdownToDoc(raw);
    expect(doc).toEqual({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: raw }],
        },
      ],
    });
    expect(serializeDocToMarkdown(doc)).toBe(raw);
  });

  it('空字符串、纯空白、CRLF 与粘贴探测边界', () => {
    expect(parseMarkdownToDoc('')).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph' }],
    });
    expect(parseMarkdownToDoc('   \r\n\t  ')).toEqual({
      type: 'doc',
      content: [{ type: 'paragraph' }],
    });
    expect(serializeDocToMarkdown({ type: 'doc', content: [{ type: 'paragraph' }] })).toBe('');

    const crlf = '# 标题\r\n\r\n正文段落\r\n- [x] 已完成';
    expect(serializeDocToMarkdown(parseMarkdownToDoc(crlf))).toBe(
      '# 标题\n\n正文段落\n\n- [x] 已完成',
    );

    expect(looksLikeMarkdown('普通单行文字')).toBe(false);
    expect(looksLikeMarkdown('# 标题')).toBe(true);
    expect(looksLikeMarkdown('- [ ] 待办')).toBe(true);
    expect(looksLikeMarkdown('包含~~删除线~~文字')).toBe(true);
    expect(looksLikeMarkdown('第一行\n第二行')).toBe(true);
  });
});
