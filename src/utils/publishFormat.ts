import type { PublishPreset } from '@/types/ipc';

type FormattedBlock =
  | { kind: 'text'; text: string }
  | { kind: 'blank_divider' }
  | { kind: 'empty_line' };

const ALLOWED_DIVIDERS = new Set(['———', '***', '空行']);

/**
 * 按全局发布预设把纯净原稿转换为平台发布纯文本。
 *
 * 与 Rust 端 `mewse_core::export::format_for_publish` 保持逐字一致：
 * - 普通段落剥离首尾空白，开启段首补空格时补齐两个全角空格 `　　`；
 * - 独占行 `---` 按预设替换为 `———` / `***` 或过渡空行；
 * - 段间空行与首行标题开关联动。
 */
export function formatForPublish(title: string, content: string, preset: PublishPreset): string {
  const dividerStyle = ALLOWED_DIVIDERS.has(preset.dividerStyle) ? preset.dividerStyle : '———';
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const separator = preset.blankLineBetweenParagraphs ? '\n\n' : '\n';

  const blocks: FormattedBlock[] = [];
  for (const rawLine of normalized.split('\n')) {
    if (rawLine === '---') {
      if (dividerStyle === '空行') {
        blocks.push({ kind: 'blank_divider' });
      } else {
        blocks.push({ kind: 'text', text: dividerStyle });
      }
      continue;
    }
    const cleaned = rawLine.trim();
    if (cleaned.length === 0) {
      blocks.push({ kind: 'empty_line' });
    } else if (preset.indentFullWidth) {
      blocks.push({ kind: 'text', text: `　　${cleaned}` });
    } else {
      blocks.push({ kind: 'text', text: cleaned });
    }
  }

  while (blocks.length > 0 && blocks[0]?.kind !== 'text') {
    blocks.shift();
  }
  while (blocks.length > 0 && blocks[blocks.length - 1]?.kind !== 'text') {
    blocks.pop();
  }

  const parts: string[] = [];
  let prevWasGap = false;
  let hasEmitted = false;

  const cleanTitle = title.trim();
  if (preset.prependTitle && cleanTitle.length > 0) {
    parts.push(cleanTitle);
    hasEmitted = true;
  }

  for (const block of blocks) {
    if (block.kind === 'text') {
      if (hasEmitted) {
        if (prevWasGap) {
          parts.push(preset.blankLineBetweenParagraphs ? '\n\n\n' : '\n\n');
        } else {
          parts.push(separator);
        }
      }
      parts.push(block.text);
      prevWasGap = false;
      hasEmitted = true;
    } else if (hasEmitted) {
      prevWasGap = true;
    }
  }

  return parts.join('');
}

/** 纯净原稿格式化：保留原始段落换行与 `---` 分割线，可选是否首行附带章节标题。 */
export function formatForPure(title: string, content: string, includeTitle: boolean): string {
  const normalized = content.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  const cleanTitle = title.trim();
  if (!includeTitle || cleanTitle.length === 0) {
    return normalized;
  }
  if (normalized.length === 0) {
    return cleanTitle;
  }
  return `${cleanTitle}\n\n${normalized}`;
}

/**
 * 在已格式化的章节文本末尾附加「作者的话」（与 Rust 端 `append_author_note` 保持逐字一致）。
 */
export function appendAuthorNote(body: string, authorNote: string): string {
  const note = authorNote.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim();
  if (!note) return body;
  if (!body) return `作者的话：\n${note}`;
  return `${body}\n\n---\n作者的话：\n${note}`;
}
