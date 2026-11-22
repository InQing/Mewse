import type { JSONContent } from '@tiptap/core';
import { Fragment, type Node as ProseMirrorNode, type Schema, Slice } from '@tiptap/pm/model';

/**
 * 纯文本 <-> 编辑器节点双向序列化与粘贴净化。
 *
 * 严格遵循《架构设计 §7.1》：
 * - 换行符统一为 `\n`；
 * - 独占行 `---` 映射为 `sceneDivider` 节点，其余为 `paragraph`；
 * - 往返序列化 100% 幂等，绝不丢失空段落；
 * - 粘贴仅提取 `text/plain`，剥离段首全角空格 `\u3000` 与前导空白，生成单步可撤销 Slice。
 */

/** 统一换行为 `\n`。 */
export function normalizeNewlines(text: string): string {
  if (!text.includes('\r')) return text;
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
}

/** 把磁盘纯文本解析为 Tiptap JSON 内容节点数组。 */
export function parsePlainTextToContent(text: string): JSONContent[] {
  const normalized = normalizeNewlines(text);
  const lines = normalized.split('\n');
  if (lines.length === 0) {
    return [{ type: 'paragraph' }];
  }
  return lines.map((line) => {
    if (line === '---') {
      return { type: 'sceneDivider' };
    }
    return line.length > 0
      ? { type: 'paragraph', content: [{ type: 'text', text: line }] }
      : { type: 'paragraph' };
  });
}

/** 把 ProseMirror 文档序列化为纯净 `.txt` 文本（与 `parsePlainTextToContent` 100% 幂等）。 */
export function serializeDocToPlainText(doc: ProseMirrorNode): string {
  const lines: string[] = [];
  doc.forEach((node) => {
    if (node.type.name === 'sceneDivider') {
      lines.push('---');
    } else {
      lines.push(node.textContent);
    }
  });
  return lines.join('\n');
}

/**
 * 净化外部粘贴的纯文本：
 * - 剥离每行段首连续全角空格（`\u3000`）、半角空格与制表符（避免与首行视觉缩进叠加）；
 * - 清除粘贴块首尾无效纯空行，保留内部段落分隔与 `---`。
 */
export function purifyPastedLines(rawText: string): string[] {
  const normalized = normalizeNewlines(rawText);
  const lines = normalized.split('\n').map((line) =>
    line.replace(/^[ \t\u3000]+/u, '').replace(/[ \t\u3000]+$/u, ''),
  );
  while (lines.length > 0 && lines[0] === '') {
    lines.shift();
  }
  while (lines.length > 0 && lines[lines.length - 1] === '') {
    lines.pop();
  }
  return lines;
}

/** 把净化后的文本行构建成可用于 `tr.replaceSelection(slice)` 的 ProseMirror Slice。 */
export function buildPastedSlice(lines: string[], schema: Schema): Slice | null {
  if (lines.length === 0) return null;
  const paragraphType = schema.nodes.paragraph;
  const dividerType = schema.nodes.sceneDivider;
  if (!paragraphType) return null;

  const nodes: ProseMirrorNode[] = lines.map((line) => {
    if (line === '---' && dividerType) {
      return dividerType.create();
    }
    return line.length > 0
      ? paragraphType.create(null, schema.text(line))
      : paragraphType.create();
  });

  const firstNode = nodes[0];
  const lastNode = nodes[nodes.length - 1];
  if (!firstNode || !lastNode) return null;
  const openStart = firstNode.type.name === 'paragraph' ? 1 : 0;
  const openEnd = lastNode.type.name === 'paragraph' ? 1 : 0;
  return new Slice(Fragment.from(nodes), openStart, openEnd);
}

/** 从剪贴板数据提取纯文本并丢弃 HTML/富文本样式。 */
export function extractClipboardPlainText(data: DataTransfer | null): string {
  if (!data) return '';
  const plain = data.getData('text/plain');
  if (plain) return plain;
  const html = data.getData('text/html');
  if (!html || typeof DOMParser === 'undefined') return '';
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  return parsed.body.textContent ?? '';
}
