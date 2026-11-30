import { Check } from 'lucide-react';
import type { ReactElement } from 'react';

import { cn } from '@/lib/utils';

/**
 * 六套内置封面的视觉定义：与书架卡片使用同一套色板与极简单线插画，
 * 保证选择器里看到的缩略图与最终卡片完全一致。
 */
export const COVER_ART: Record<
  string,
  { bg: string; ink: string; label: string; svg: ReactElement }
> = {
  tide: {
    bg: '#546b65',
    ink: '#eceddc',
    label: '雾港',
    svg: (
      <path d="M-10 75Q35 50 78 74t82-2 80 0M-10 88Q40 64 82 86t87-4 74 4M135 55h31l-8 12h-16ZM150 32v23m0-20 14 16h-14" />
    ),
  },
  mountain: {
    bg: '#d7d5bc',
    ink: '#535d4c',
    label: '山间',
    svg: <path d="m-10 90 52-60 31 38 45-54 56 65 34-28 39 39M61 80V55h25v25M70 55V42h7v13" />,
  },
  summer: {
    bg: '#c5c7a7',
    ink: '#4a5944',
    label: '夏日',
    svg: <path d="M46 91V48l34-23 35 23v43M60 91V60h18v31m20-38v14h-12V53M18 91h172" />,
  },
  terracotta: {
    bg: '#8e5a46',
    ink: '#f5ebe0',
    label: '旧巷',
    svg: (
      <path d="M18 95h184M52 95V52a26 26 0 0 1 52 0v43M68 95V62a10 10 0 0 1 20 0v33M136 95V42h30v53M151 28v14m-6 18h12" />
    ),
  },
  moonlight: {
    bg: '#3b4f6b',
    ink: '#e2ebf5',
    label: '月窗',
    svg: (
      <path d="M62 24h96v72H62ZM110 24v72M62 60h96M136 42a10 10 0 1 1-9-11 8 8 0 0 0 9 11ZM36 96h148" />
    ),
  },
  twilight: {
    bg: '#544663',
    ink: '#ebe4f2',
    label: '夜幕',
    svg: (
      <path d="M22 22q36 32 16 74M198 22q-36 32-16 74M22 22c56 18 120 18 176 0M110 38v12m-6-6h12M152 46v8m-4-4h8M20 96h180" />
    ),
  },
};

export function coverArt(presetId: string) {
  return COVER_ART[presetId] ?? COVER_ART.tide!;
}

interface CoverPickerProps {
  value: string;
  onChange: (presetId: string) => void;
  /** 当前作品名，用于在缩略图里预览真实标题换行效果。 */
  previewTitle?: string;
  disabled?: boolean;
  className?: string;
}

/** 封面预设选择器：以真实缩略图呈现，避免“只有文字选项”的抽象感。 */
export function CoverPicker({
  value,
  onChange,
  previewTitle,
  disabled,
  className,
}: CoverPickerProps) {
  const ids = Object.keys(COVER_ART);
  const title = (previewTitle ?? '').trim() || '新的故事';

  return (
    <div
      role="radiogroup"
      aria-label="封面样式"
      className={cn('grid grid-cols-3 gap-2.5', className)}
    >
      {ids.map((id) => {
        const art = coverArt(id);
        const selected = id === value;
        return (
          <button
            key={id}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={art.label}
            disabled={disabled}
            onClick={() => onChange(id)}
            className={cn(
              'group relative overflow-hidden rounded-md border transition-[border-color,box-shadow,transform] duration-150 hover:-translate-y-px',
              selected
                ? 'border-[var(--p-action)] ring-2 ring-[var(--p-action)]/25'
                : 'border-[var(--line)] hover:border-[var(--line-strong)]',
              disabled && 'cursor-not-allowed opacity-60',
            )}
          >
            <span
              className="mewse-book-cover-thumb relative flex h-[74px] items-center justify-center overflow-hidden px-2.5 pb-2 pt-2.5"
              style={{ background: art.bg, color: art.ink }}
            >
              <span
                aria-hidden
                className="absolute bottom-2 left-2 top-2 w-px opacity-30"
                style={{ background: 'currentColor' }}
              />
              <svg
                aria-hidden
                viewBox="0 0 220 120"
                className="pointer-events-none absolute inset-x-0 -bottom-2 w-full opacity-40"
                fill="none"
                stroke="currentColor"
                strokeWidth={1.5}
              >
                {art.svg}
              </svg>
              <span className="relative z-[1] line-clamp-2 text-center font-serif text-[13px] leading-snug tracking-[0.12em]">
                {title}
              </span>
            </span>
            <span className="flex items-center justify-between bg-[var(--card)] px-2.5 py-1.5">
              <span className="text-[11.5px] text-[var(--ink)]">{art.label}</span>
              {selected ? (
                <Check className="size-3 text-[var(--p-action)]" aria-hidden />
              ) : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}
