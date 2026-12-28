import type { JSONContent } from '@tiptap/core';

/**
 * 设定台轻量 Markdown ↔ Tiptap 文档双向纯函数编解码器（零 DOM / React 依赖）。
 *
 * 支持语法：
 * - 块级：一二三级标题（`#`~`###`）、引用（`>`）、无序列表（`-`/`*`/`+`）、
 *   有序列表（`1.`）、任务清单（`- [ ]` / `- [x]`）、分割线（`---`/`***`）、段落。
 * - 行内：行内代码（`` `...` ``）、加粗（`**...**`）、删除线（`~~...~~`）、斜体（`*...*`）。
 * - 嵌套：支持基于前导缩进（每 2 空格或 1 Tab 为 1 级）的多级列表与任务清单互嵌。
 * - 安全：所有原生 HTML 标签均作为普通 `text` 节点内容原样保留，不做 HTML 解析。
 */

type ListNodeType = 'bulletList' | 'orderedList' | 'taskList';

interface MarkSpec {
  type: 'bold' | 'italic' | 'strike' | 'code';
}

interface ParsedInlineResult {
  nodes: JSONContent[];
}

function makeTextNode(text: string, marks: MarkSpec[]): JSONContent {
  if (marks.length === 0) {
    return { type: 'text', text };
  }
  return {
    type: 'text',
    text,
    marks: marks.map((m) => ({ type: m.type })),
  };
}

function pushText(out: JSONContent[], text: string, marks: MarkSpec[]): void {
  if (!text) return;
  const prev = out[out.length - 1];
  const prevSig = prev?.marks ? prev.marks.map((m) => m.type).join(',') : '';
  const curSig = marks.map((m) => m.type).join(',');
  if (prev && prev.type === 'text' && prevSig === curSig) {
    prev.text = (prev.text ?? '') + text;
    return;
  }
  out.push(makeTextNode(text, marks));
}

function hasMark(marks: MarkSpec[], type: MarkSpec['type']): boolean {
  return marks.some((m) => m.type === type);
}

/**
 * 解析行内 Markdown 为 Tiptap text 节点数组。
 * 优先级：行内代码 `` `...` `` > 加粗 `**...**` > 删除线 `~~...~~` > 斜体 `*...*`。
 */
function parseInlineWithMarks(raw: string, activeMarks: MarkSpec[]): ParsedInlineResult {
  const nodes: JSONContent[] = [];
  let i = 0;
  let plain = '';

  const flushPlain = () => {
    if (plain) {
      pushText(nodes, plain, activeMarks);
      plain = '';
    }
  };

  while (i < raw.length) {
    // 1. 行内代码：优先且内部不再解析其他标记（支持 ``...`` 与 `...`）
    if (raw[i] === '`') {
      let tickCount = 1;
      while (i + tickCount < raw.length && raw[i + tickCount] === '`') {
        tickCount += 1;
      }
      const delimiter = '`'.repeat(tickCount);
      const closeIdx = raw.indexOf(delimiter, i + tickCount);
      if (closeIdx > i + tickCount) {
        flushPlain();
        let inner = raw.slice(i + tickCount, closeIdx);
        // 还原双反引号包裹反引号时的首尾缓冲空格
        if (tickCount > 1 && inner.length >= 2 && inner.startsWith(' ') && inner.endsWith(' ')) {
          inner = inner.slice(1, -1);
        }
        pushText(nodes, inner, [...activeMarks, { type: 'code' }]);
        i = closeIdx + tickCount;
        continue;
      }
      plain += delimiter;
      i += tickCount;
      continue;
    }

    // 2. 加粗：**...**
    if (raw.startsWith('**', i) && !hasMark(activeMarks, 'bold')) {
      const closeIdx = findClosingDelimiter(raw, i + 2, '**');
      if (closeIdx !== -1) {
        flushPlain();
        const inner = raw.slice(i + 2, closeIdx);
        const parsed = parseInlineWithMarks(inner, [...activeMarks, { type: 'bold' }]);
        for (const n of parsed.nodes) {
          pushText(
            nodes,
            n.text ?? '',
            (n.marks ?? []).map((m) => ({ type: m.type as MarkSpec['type'] })),
          );
        }
        i = closeIdx + 2;
        continue;
      }
    }

    // 3. 删除线：~~...~~
    if (raw.startsWith('~~', i) && !hasMark(activeMarks, 'strike')) {
      const closeIdx = findClosingDelimiter(raw, i + 2, '~~');
      if (closeIdx !== -1) {
        flushPlain();
        const inner = raw.slice(i + 2, closeIdx);
        const parsed = parseInlineWithMarks(inner, [...activeMarks, { type: 'strike' }]);
        for (const n of parsed.nodes) {
          pushText(
            nodes,
            n.text ?? '',
            (n.marks ?? []).map((m) => ({ type: m.type as MarkSpec['type'] })),
          );
        }
        i = closeIdx + 2;
        continue;
      }
    }

    // 4. 斜体：*...*（排除连续两个 *）
    if (raw[i] === '*' && raw[i + 1] !== '*' && !hasMark(activeMarks, 'italic')) {
      const closeIdx = findClosingSingleAsterisk(raw, i + 1);
      if (closeIdx !== -1) {
        flushPlain();
        const inner = raw.slice(i + 1, closeIdx);
        const parsed = parseInlineWithMarks(inner, [...activeMarks, { type: 'italic' }]);
        for (const n of parsed.nodes) {
          pushText(
            nodes,
            n.text ?? '',
            (n.marks ?? []).map((m) => ({ type: m.type as MarkSpec['type'] })),
          );
        }
        i = closeIdx + 1;
        continue;
      }
    }

    plain += raw[i];
    i += 1;
  }

  flushPlain();
  return { nodes };
}

function findClosingDelimiter(raw: string, start: number, delimiter: string): number {
  let pos = start;
  while (pos < raw.length) {
    if (raw[pos] === '`') {
      let tickCount = 1;
      while (pos + tickCount < raw.length && raw[pos + tickCount] === '`') tickCount += 1;
      const tickDelim = '`'.repeat(tickCount);
      const closeTick = raw.indexOf(tickDelim, pos + tickCount);
      pos = closeTick !== -1 ? closeTick + tickCount : pos + tickCount;
      continue;
    }
    if (raw.startsWith(delimiter, pos)) {
      if (pos === start) return -1;
      return pos;
    }
    pos += 1;
  }
  return -1;
}

function findClosingSingleAsterisk(raw: string, start: number): number {
  let pos = start;
  while (pos < raw.length) {
    if (raw[pos] === '`') {
      let tickCount = 1;
      while (pos + tickCount < raw.length && raw[pos + tickCount] === '`') tickCount += 1;
      const tickDelim = '`'.repeat(tickCount);
      const closeTick = raw.indexOf(tickDelim, pos + tickCount);
      pos = closeTick !== -1 ? closeTick + tickCount : pos + tickCount;
      continue;
    }
    if (raw.startsWith('**', pos)) {
      const innerClose = findClosingDelimiter(raw, pos + 2, '**');
      if (innerClose !== -1) {
        pos = innerClose + 2;
        continue;
      }
    }
    if (raw[pos] === '*' && raw[pos - 1] !== '*' && raw[pos + 1] !== '*') {
      if (pos === start) return -1;
      return pos;
    }
    pos += 1;
  }
  return -1;
}

export function parseInlineMarkdown(raw: string): JSONContent[] {
  if (!raw) return [];
  return parseInlineWithMarks(raw, []).nodes;
}

function makeParagraph(raw: string): JSONContent {
  const inline = parseInlineMarkdown(raw);
  return inline.length > 0 ? { type: 'paragraph', content: inline } : { type: 'paragraph' };
}

function calcIndentLevel(leading: string): number {
  let cols = 0;
  for (const ch of leading) {
    cols += ch === '\t' ? 2 : 1;
  }
  return Math.floor(cols / 2);
}

interface ListItemMatch {
  indent: number;
  listType: ListNodeType;
  checked?: boolean;
  text: string;
}

function matchListLine(rawLine: string): ListItemMatch | null {
  // 任务清单必须先于普通无序列表匹配
  const task = rawLine.match(/^([ \t]*)[-*+]\s+\[([ xX])\]\s+(.*)$/);
  if (task) {
    return {
      indent: calcIndentLevel(task[1] ?? ''),
      listType: 'taskList',
      checked: (task[2] ?? '').toLowerCase() === 'x',
      text: task[3] ?? '',
    };
  }
  // 支持空内容的任务项 `- [ ]`
  const emptyTask = rawLine.match(/^([ \t]*)[-*+]\s+\[([ xX])\]$/);
  if (emptyTask) {
    return {
      indent: calcIndentLevel(emptyTask[1] ?? ''),
      listType: 'taskList',
      checked: (emptyTask[2] ?? '').toLowerCase() === 'x',
      text: '',
    };
  }
  const bullet = rawLine.match(/^([ \t]*)[-*+]\s+(.*)$/);
  if (bullet) {
    return {
      indent: calcIndentLevel(bullet[1] ?? ''),
      listType: 'bulletList',
      text: bullet[2] ?? '',
    };
  }
  const ordered = rawLine.match(/^([ \t]*)\d+\.\s+(.*)$/);
  if (ordered) {
    return {
      indent: calcIndentLevel(ordered[1] ?? ''),
      listType: 'orderedList',
      text: ordered[2] ?? '',
    };
  }
  return null;
}

function makeListNode(listType: ListNodeType): JSONContent {
  if (listType === 'taskList') {
    return { type: 'taskList', content: [] };
  }
  return { type: listType, content: [] };
}

function makeListItemNode(match: ListItemMatch): JSONContent {
  if (match.listType === 'taskList') {
    return {
      type: 'taskItem',
      attrs: { checked: Boolean(match.checked) },
      content: [makeParagraph(match.text)],
    };
  }
  return {
    type: 'listItem',
    content: [makeParagraph(match.text)],
  };
}

/**
 * 将 Markdown 纯文本解析为 Tiptap `JSONContent` 文档。
 * 空字符串或纯空白返回包含单个空段落的文档。
 */
export function parseMarkdownToDoc(md: string): JSONContent {
  const normalized = String(md ?? '').replace(/\r\n?/g, '\n');
  if (!normalized.trim()) {
    return { type: 'doc', content: [{ type: 'paragraph' }] };
  }

  const lines = normalized.split('\n');
  const blocks: JSONContent[] = [];

  // 引用块缓冲
  let quoteLines: string[] | null = null;
  const flushQuote = () => {
    if (!quoteLines) return;
    blocks.push({
      type: 'blockquote',
      content: quoteLines.map((q) => makeParagraph(q)),
    });
    quoteLines = null;
  };

  // 嵌套列表栈：每项记录该层缩进级、列表节点、最近一个列表项节点
  interface ListFrame {
    indent: number;
    listNode: JSONContent;
    lastItem: JSONContent | null;
  }
  let listStack: ListFrame[] = [];
  const flushLists = () => {
    listStack = [];
  };

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) {
      flushQuote();
      flushLists();
      continue;
    }

    // 1. 列表与任务清单（先于分割线外的普通段落；支持缩进嵌套）
    const listMatch = matchListLine(rawLine);
    if (listMatch) {
      flushQuote();
      if (listStack.length === 0) {
        const listNode = makeListNode(listMatch.listType);
        const itemNode = makeListItemNode(listMatch);
        listNode.content = [itemNode];
        blocks.push(listNode);
        listStack.push({ indent: listMatch.indent, listNode, lastItem: itemNode });
        continue;
      }

      // 回退到不大于当前缩进的栈顶
      while (listStack.length > 0 && (listStack[listStack.length - 1]?.indent ?? -1) > listMatch.indent) {
        listStack.pop();
      }

      const top = listStack[listStack.length - 1];
      if (!top) {
        const listNode = makeListNode(listMatch.listType);
        const itemNode = makeListItemNode(listMatch);
        listNode.content = [itemNode];
        blocks.push(listNode);
        listStack.push({ indent: listMatch.indent, listNode, lastItem: itemNode });
      } else if (listMatch.indent > top.indent && top.lastItem) {
        // 子级嵌套列表挂在上一个列表项内部
        const subList = makeListNode(listMatch.listType);
        const itemNode = makeListItemNode(listMatch);
        subList.content = [itemNode];
        top.lastItem.content = [...(top.lastItem.content ?? []), subList];
        listStack.push({ indent: listMatch.indent, listNode: subList, lastItem: itemNode });
      } else if (top.listNode.type === listMatch.listType) {
        // 同级同类型列表，追加项
        const itemNode = makeListItemNode(listMatch);
        top.listNode.content = [...(top.listNode.content ?? []), itemNode];
        top.lastItem = itemNode;
      } else {
        // 同级不同类型列表，切分新列表
        const newList = makeListNode(listMatch.listType);
        const itemNode = makeListItemNode(listMatch);
        newList.content = [itemNode];
        if (listStack.length === 1) {
          blocks.push(newList);
          listStack[0] = { indent: listMatch.indent, listNode: newList, lastItem: itemNode };
        } else {
          const parentFrame = listStack[listStack.length - 2];
          if (parentFrame?.lastItem) {
            parentFrame.lastItem.content = [...(parentFrame.lastItem.content ?? []), newList];
            listStack[listStack.length - 1] = {
              indent: listMatch.indent,
              listNode: newList,
              lastItem: itemNode,
            };
          } else {
            blocks.push(newList);
            listStack = [{ indent: listMatch.indent, listNode: newList, lastItem: itemNode }];
          }
        }
      }
      continue;
    }

    flushLists();

    // 2. 分割线
    if (trimmed === '---' || trimmed === '***') {
      flushQuote();
      blocks.push({ type: 'horizontalRule' });
      continue;
    }

    // 3. 引用块（连续 `> ` 行合并进同一个 blockquote）
    if (trimmed.startsWith('> ') || trimmed === '>') {
      const text = trimmed === '>' ? '' : trimmed.slice(2);
      if (!quoteLines) {
        quoteLines = [text];
      } else {
        quoteLines.push(text);
      }
      continue;
    }

    flushQuote();

    // 4. 标题（H1 ~ H3）
    const headingMatch = trimmed.match(/^(#{1,3})\s+(.*)$/);
    if (headingMatch && headingMatch[1]) {
      const level = headingMatch[1].length as 1 | 2 | 3;
      const inline = parseInlineMarkdown(headingMatch[2] ?? '');
      blocks.push({
        type: 'heading',
        attrs: { level },
        ...(inline.length > 0 ? { content: inline } : {}),
      });
      continue;
    }

    // 5. 普通段落（保留原生 HTML 标签为纯文本）
    blocks.push(makeParagraph(rawLine));
  }

  flushQuote();
  flushLists();

  return {
    type: 'doc',
    content: blocks.length > 0 ? blocks : [{ type: 'paragraph' }],
  };
}

function serializeInlineNode(node: JSONContent): string {
  if (node.type === 'hardBreak') return '\n';
  if (node.type !== 'text') return '';
  const text = node.text ?? '';
  if (!text) return '';
  const markTypes = new Set((node.marks ?? []).map((m) => m.type));

  if (markTypes.has('code')) {
    if (text.includes('`')) {
      const needsPad = text.startsWith('`') || text.endsWith('`') || text.startsWith(' ') || text.endsWith(' ');
      return needsPad ? `\`\` ${text} \`\`` : `\`\`${text}\`\``;
    }
    return `\`${text}\``;
  }

  let out = text;
  if (markTypes.has('italic')) out = `*${out}*`;
  if (markTypes.has('strike')) out = `~~${out}~~`;
  if (markTypes.has('bold')) out = `**${out}**`;
  return out;
}

function serializeInlineContent(content?: JSONContent[]): string {
  if (!content || content.length === 0) return '';
  return content.map(serializeInlineNode).join('');
}

function serializeListNode(node: JSONContent, depth: number): string[] {
  const indent = '  '.repeat(depth);
  const lines: string[] = [];
  const items = node.content ?? [];

  items.forEach((item, index) => {
    const prefix =
      node.type === 'taskList'
        ? `${indent}- [${item.attrs?.checked ? 'x' : ' '}] `
        : node.type === 'orderedList'
          ? `${indent}${index + 1}. `
          : `${indent}- `;

    const children = item.content ?? [];
    if (children.length === 0) {
      lines.push(prefix.trimEnd());
      return;
    }

    let firstRendered = false;
    for (const child of children) {
      if (child.type === 'paragraph') {
        const text = serializeInlineContent(child.content);
        if (!firstRendered) {
          lines.push(text ? `${prefix}${text}` : prefix.trimEnd());
          firstRendered = true;
        } else {
          lines.push(`${indent}  ${text}`);
        }
      } else if (
        child.type === 'bulletList' ||
        child.type === 'orderedList' ||
        child.type === 'taskList'
      ) {
        if (!firstRendered) {
          lines.push(prefix.trimEnd());
          firstRendered = true;
        }
        lines.push(...serializeListNode(child, depth + 1));
      } else {
        const fallback = serializeBlockNode(child);
        if (fallback) {
          if (!firstRendered) {
            lines.push(`${prefix}${fallback}`);
            firstRendered = true;
          } else {
            lines.push(`${indent}  ${fallback}`);
          }
        }
      }
    }
  });

  return lines;
}

function serializeBlockNode(node: JSONContent): string {
  switch (node.type) {
    case 'paragraph':
      return serializeInlineContent(node.content);
    case 'heading': {
      const rawLevel = Number(node.attrs?.level ?? 1);
      const level = rawLevel >= 1 && rawLevel <= 3 ? rawLevel : 1;
      const text = serializeInlineContent(node.content);
      return `${'#'.repeat(level)} ${text}`.trimEnd();
    }
    case 'blockquote': {
      const inner = (node.content ?? []).map((child) => serializeBlockNode(child));
      const lines: string[] = [];
      for (const block of inner) {
        if (!block) {
          lines.push('>');
        } else {
          for (const line of block.split('\n')) {
            lines.push(line ? `> ${line}` : '>');
          }
        }
      }
      return lines.join('\n');
    }
    case 'horizontalRule':
      return '---';
    case 'bulletList':
    case 'orderedList':
    case 'taskList':
      return serializeListNode(node, 0).join('\n');
    default:
      return serializeInlineContent(node.content);
  }
}

/**
 * 将 Tiptap `JSONContent` 文档序列化为规整的 Markdown 字符串。
 * 若文档仅含空白段落，返回空字符串 `''`。
 */
export function serializeDocToMarkdown(doc: JSONContent): string {
  const blocks = doc.content ?? [];
  if (blocks.length === 0) return '';

  // 仅存在空段落时视为完全空内容
  const hasMeaningfulBlock = blocks.some((block) => {
    if (block.type === 'paragraph') {
      return serializeInlineContent(block.content).length > 0;
    }
    return true;
  });
  if (!hasMeaningfulBlock) return '';

  return blocks
    .map((block) => serializeBlockNode(block))
    .join('\n\n')
    .replace(/\n{3,}/g, '\n\n')
    .trimEnd();
}

const BLOCK_MD_LINE_RE = /^(?:[ \t]*)(?:#{1,3}\s+|>\s|[-*+]\s+\[[ xX]\]|[-*+]\s+|\d+\.\s+|---|[*]{3})/;
const INLINE_MD_RE = /(?:\*\*[^*\n]+\*\*|~~[^~\n]+~~|`[^`\n]+`|(?<!\*)\*[^*\n]+\*(?!\*))/;

/**
 * 判断纯文本粘贴内容是否可能包含 Markdown 语法，供编辑器决定是否解析为富结构插入。
 */
export function looksLikeMarkdown(text: string): boolean {
  if (!text) return false;
  const normalized = text.replace(/\r\n?/g, '\n');
  if (normalized.includes('\n')) return true;
  if (BLOCK_MD_LINE_RE.test(normalized)) return true;
  if (INLINE_MD_RE.test(normalized)) return true;
  return false;
}
