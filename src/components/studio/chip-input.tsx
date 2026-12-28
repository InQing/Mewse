import { X } from 'lucide-react';
import { useRef, useState } from 'react';

import { cn } from '@/lib/utils';

/**
 * 轻量标签/别名 Chip 编辑器：回车或逗号添加，退格删除最后一项，失焦自动提交。
 */
export function ChipInput({
  items,
  placeholder,
  onChange,
  tone = 'accent',
  size = 'compact',
  inputId,
  ariaLabel,
  className,
}: {
  items: string[];
  placeholder: string;
  onChange: (next: string[]) => void;
  tone?: 'accent' | 'neutral';
  size?: 'compact' | 'md';
  inputId?: string;
  ariaLabel?: string;
  className?: string;
}) {
  const [draft, setDraft] = useState('');
  const inputRef = useRef<HTMLInputElement | null>(null);

  const commitDraft = () => {
    const val = draft.trim().replace(/[,，]$/, '').trim();
    if (val && !items.includes(val)) {
      onChange([...items, val]);
    }
    setDraft('');
  };

  return (
    <div
      onClick={(e) => {
        if (!(e.target as HTMLElement).closest('button')) {
          inputRef.current?.focus();
        }
      }}
      className={cn(
        size === 'md'
          ? 'mewse-input-field flex min-h-[42px] w-full cursor-text flex-wrap items-center gap-1.5 rounded-md border border-[var(--line-strong)] bg-[var(--card)] px-3 py-1.5 transition-[border-color,box-shadow] duration-150'
          : 'flex min-h-[30px] flex-wrap items-center gap-1.5 rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--card)] px-2 py-1 focus-within:border-[var(--p-action)]',
        className,
      )}
    >
      {items.map((item, idx) => (
        <span
          key={`${item}-${idx}`}
          className={cn(
            'inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[12px]',
            tone === 'accent'
              ? 'bg-[var(--tag-bg)] text-[var(--tag-ink)]'
              : 'bg-[var(--tag-done-bg)] text-[var(--tag-done-ink)]',
          )}
        >
          <span>{item}</span>
          <button
            type="button"
            aria-label={`移除 ${item}`}
            onClick={() => onChange(items.filter((_, i) => i !== idx))}
            className="rounded p-0.5 opacity-70 transition-opacity hover:opacity-100"
          >
            <X className="size-3" aria-hidden />
          </button>
        </span>
      ))}
      <input
        ref={inputRef}
        id={inputId}
        type="text"
        aria-label={ariaLabel ?? placeholder}
        value={draft}
        autoComplete="off"
        placeholder={items.length === 0 ? placeholder : ''}
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ',' || e.key === '，') {
            e.preventDefault();
            commitDraft();
          } else if (e.key === 'Backspace' && !draft && items.length > 0) {
            onChange(items.slice(0, -1));
          }
        }}
        onBlur={commitDraft}
        className={cn(
          'min-w-[84px] flex-1 border-0 bg-transparent text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none',
          size === 'md' ? 'text-[13px]' : 'text-[12.5px]',
        )}
      />
    </div>
  );
}
