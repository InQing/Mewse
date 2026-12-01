import { useState } from 'react';

import { cn } from '@/lib/utils';

function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatInlineMarkdown(raw: string): string {
  return escapeHtml(raw)
    .replace(/`([^`]+?)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+?)\*\*/g, '<strong>$1</strong>')
    .replace(/\*([^*]+?)\*/g, '<em>$1</em>');
}

/**
 * 零依赖安全 Markdown 渲染器（全量 HTML 转义防 XSS）：
 * 支持一二三级标题、引用块、无序/有序列表、分割线、行内加粗/斜体/代码。
 */
export function renderSimpleMarkdownHtml(md: string): string {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  let html = '';
  let listType: 'ul' | 'ol' | null = null;

  const closeList = () => {
    if (listType) {
      html += `</${listType}>`;
      listType = null;
    }
  };

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line) {
      closeList();
      continue;
    }
    if (line === '---' || line === '***') {
      closeList();
      html += '<hr />';
      continue;
    }
    if (line.startsWith('- ') || line.startsWith('* ')) {
      if (listType !== 'ul') {
        closeList();
        html += '<ul>';
        listType = 'ul';
      }
      html += `<li>${formatInlineMarkdown(line.slice(2))}</li>`;
      continue;
    }
    if (/^\d+\.\s+/.test(line)) {
      if (listType !== 'ol') {
        closeList();
        html += '<ol>';
        listType = 'ol';
      }
      html += `<li>${formatInlineMarkdown(line.replace(/^\d+\.\s+/, ''))}</li>`;
      continue;
    }

    closeList();
    if (line.startsWith('### ')) {
      html += `<h3>${formatInlineMarkdown(line.slice(4))}</h3>`;
    } else if (line.startsWith('## ')) {
      html += `<h2>${formatInlineMarkdown(line.slice(3))}</h2>`;
    } else if (line.startsWith('# ')) {
      html += `<h1>${formatInlineMarkdown(line.slice(2))}</h1>`;
    } else if (line.startsWith('> ')) {
      html += `<blockquote>${formatInlineMarkdown(line.slice(2))}</blockquote>`;
    } else {
      html += `<p>${formatInlineMarkdown(line)}</p>`;
    }
  }

  closeList();
  return html || '<p class="mewse-md-empty">暂无内容</p>';
}

/**
 * 带「编辑 / 预览」切换的轻量 Markdown 自由书写区。
 */
export function MarkdownEditor({
  title,
  value,
  placeholder,
  onChange,
  minHeightClass = 'min-h-[220px]',
  fullHeight = false,
  inputId,
}: {
  title: string;
  value: string;
  placeholder: string;
  onChange: (next: string) => void;
  minHeightClass?: string;
  fullHeight?: boolean;
  inputId?: string;
}) {
  const [preview, setPreview] = useState(false);

  return (
    <div className={cn('flex flex-col gap-2', fullHeight && 'min-h-0 flex-1')}>
      <div className="flex items-center justify-between">
        <span className="text-[12px] font-medium text-[var(--muted)]">{title}</span>
        <button
          type="button"
          onClick={() => setPreview((v) => !v)}
          className="rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--card)] px-2.5 py-0.5 text-[12px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          {preview ? '编辑' : '预览'}
        </button>
      </div>

      {preview ? (
        <div
          className={cn(
            'mewse-md-preview rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--card)] p-3.5 text-[13.5px] leading-relaxed text-[var(--ink)]',
            minHeightClass,
            fullHeight && 'min-h-0 flex-1 overflow-y-auto',
          )}
          dangerouslySetInnerHTML={{ __html: renderSimpleMarkdownHtml(value) }}
        />
      ) : (
        <textarea
          id={inputId}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder={placeholder}
          autoComplete="off"
          className={cn(
            'w-full resize-y rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--card)] p-3.5 font-sans text-[13.5px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--muted)] focus:border-[var(--p-action)] focus:outline-none',
            minHeightClass,
            fullHeight && 'min-h-0 flex-1 resize-none',
          )}
        />
      )}
    </div>
  );
}
