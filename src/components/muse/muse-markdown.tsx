import { Check, Copy } from 'lucide-react';
import { type ReactNode, useState } from 'react';

/**
 * 纯 React 节点轻量 Markdown 渲染器（用于「问问缪斯」回复区）。
 *
 * - 严禁使用 `dangerouslySetInnerHTML`，天然免疫 XSS；
 * - 支持标题（`#`~`###`）、围栏代码块（含语言标签与复制按钮）、引用块、
 *   无序/有序列表、段落及行内代码 / 加粗 / 斜体。
 */
export function MuseMarkdown({ content }: { content: string }) {
  const blocks = parseBlocks(content);
  return (
    <div className="space-y-2.5 text-[13.5px] leading-relaxed text-[var(--ink)]">
      {blocks.map((block, idx) => {
        switch (block.kind) {
          case 'heading': {
            const cls =
              block.level === 1
                ? 'text-[16px] font-semibold'
                : block.level === 2
                  ? 'text-[15px] font-semibold'
                  : 'text-[14px] font-semibold';
            return (
              <p key={idx} className={`m-0 ${cls}`}>
                {renderInline(block.text, `h-${idx}`)}
              </p>
            );
          }
          case 'code':
            return <CodeBlock key={idx} lang={block.lang} code={block.code} />;
          case 'quote':
            return (
              <blockquote
                key={idx}
                className="m-0 border-l-2 border-[var(--line-strong)] pl-3 text-[var(--muted)]"
              >
                {renderInline(block.text, `q-${idx}`)}
              </blockquote>
            );
          case 'ul':
            return (
              <ul key={idx} className="m-0 list-disc space-y-1 pl-5">
                {block.items.map((item, i) => (
                  <li key={i}>{renderInline(item, `ul-${idx}-${i}`)}</li>
                ))}
              </ul>
            );
          case 'ol':
            return (
              <ol key={idx} className="m-0 list-decimal space-y-1 pl-5">
                {block.items.map((item, i) => (
                  <li key={i}>{renderInline(item, `ol-${idx}-${i}`)}</li>
                ))}
              </ol>
            );
          case 'paragraph':
            return (
              <p key={idx} className="m-0 whitespace-pre-wrap break-words">
                {renderInline(block.text, `p-${idx}`)}
              </p>
            );
        }
      })}
    </div>
  );
}

type MdBlock =
  | { kind: 'heading'; level: 1 | 2 | 3; text: string }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'quote'; text: string }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'paragraph'; text: string };

function parseBlocks(raw: string): MdBlock[] {
  const lines = raw.replace(/\r\n/g, '\n').split('\n');
  const blocks: MdBlock[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i] ?? '';
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fenceMatch = /^```([^\s`]*)\s*$/.exec(line);
    if (fenceMatch) {
      const lang = fenceMatch[1] ?? '';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !(lines[i] ?? '').trimEnd().startsWith('```')) {
        codeLines.push(lines[i] ?? '');
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ kind: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    const headingMatch = /^(#{1,3})\s+(.+)$/.exec(line);
    if (headingMatch) {
      const level = Math.min(3, (headingMatch[1] ?? '#').length) as 1 | 2 | 3;
      blocks.push({ kind: 'heading', level, text: headingMatch[2] ?? '' });
      i += 1;
      continue;
    }

    if (line.trimStart().startsWith('> ')) {
      const quoteLines: string[] = [];
      while (i < lines.length && (lines[i] ?? '').trimStart().startsWith('> ')) {
        quoteLines.push((lines[i] ?? '').trimStart().slice(2));
        i += 1;
      }
      blocks.push({ kind: 'quote', text: quoteLines.join('\n') });
      continue;
    }

    if (/^[-*+]\s+/.test(line.trimStart())) {
      const items: string[] = [];
      while (i < lines.length && /^[-*+]\s+/.test((lines[i] ?? '').trimStart())) {
        items.push((lines[i] ?? '').trimStart().replace(/^[-*+]\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'ul', items });
      continue;
    }

    if (/^\d+\.\s+/.test(line.trimStart())) {
      const items: string[] = [];
      while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? '').trimStart())) {
        items.push((lines[i] ?? '').trimStart().replace(/^\d+\.\s+/, ''));
        i += 1;
      }
      blocks.push({ kind: 'ol', items });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i] ?? '';
      if (
        !cur.trim() ||
        /^```/.test(cur) ||
        /^#{1,3}\s+/.test(cur) ||
        cur.trimStart().startsWith('> ') ||
        /^[-*+]\s+/.test(cur.trimStart()) ||
        /^\d+\.\s+/.test(cur.trimStart())
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    blocks.push({ kind: 'paragraph', text: paraLines.join('\n') });
  }

  return blocks;
}

const INLINE_PATTERN = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*\n]+\*)/g;

function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const parts = text.split(INLINE_PATTERN);
  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={key}
          className="rounded bg-[var(--hover)] px-1.5 py-0.5 font-mono text-[12px] text-[var(--ink)]"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={key} className="font-semibold">
          {part.slice(2, -2)}
        </strong>
      );
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length >= 3) {
      return <em key={key}>{part.slice(1, -1)}</em>;
    }
    return part;
  });
}

function CodeBlock({ lang, code }: { lang: string; code: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = () => {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(code).catch(() => {});
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="overflow-hidden rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--sidebar)]">
      <div className="flex h-7 items-center justify-between border-b border-[var(--line)] px-2.5 text-[11px] text-[var(--muted)]">
        <span className="font-mono">{lang || 'text'}</span>
        <button
          type="button"
          onClick={handleCopy}
          className="flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          {copied ? (
            <>
              <Check className="size-3" aria-hidden />
              已复制
            </>
          ) : (
            <>
              <Copy className="size-3" aria-hidden />
              复制
            </>
          )}
        </button>
      </div>
      <pre className="m-0 overflow-x-auto px-3 py-2.5 font-mono text-[12px] leading-relaxed text-[var(--ink)]">
        <code>{code}</code>
      </pre>
    </div>
  );
}
