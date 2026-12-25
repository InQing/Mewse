import { MoreHorizontal } from 'lucide-react';

import { coverArt } from '@/components/library/cover-picker';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useUiStore } from '@/stores';
import { BOOK_STATUS_LABELS, type BookSummary } from '@/types/ipc';
import { formatEditedAt, formatWords } from '@/lib/format';
import { cn } from '@/lib/utils';

interface BookCardProps {
  book: BookSummary;
  onOpen: (book: BookSummary) => void;
}

/**
 * 书架作品卡片：点击卡片主体进入作品工作台，
 * 标题行右侧「更多」承载编辑信息、移除与删除。
 */
export function BookCard({ book, onOpen }: BookCardProps) {
  const openModal = useUiStore((state) => state.openModal);
  const cover = coverArt(book.coverPreset);

  const summary = book.summary.trim();

  return (
    <article className="group relative flex min-w-0 flex-col">
      {/* 独立 3:4 实体书本体（悬停时书本轻浮，不再与下方信息粘连成细长卡片） */}
      <div
        className={cn(
          'overflow-hidden rounded-l-[5px] rounded-r-[10px] border border-[var(--line)] shadow-[0_2px_10px_rgba(0,0,0,0.06)]',
          'transition-[transform,box-shadow,border-color] duration-200',
          'group-hover:-translate-y-1 group-hover:border-[var(--line-strong)] group-hover:shadow-[var(--shadow-card)]',
        )}
      >
        <div
          className="mewse-book-cover relative aspect-[3/4] w-full overflow-hidden py-6 pl-7 pr-5 max-[720px]:py-5 max-[720px]:pl-6 max-[720px]:pr-4"
          style={{ background: cover.bg, color: cover.ink }}
        >
          <span
            aria-hidden
            className="absolute bottom-5 left-[15px] top-5 w-px opacity-30 max-[720px]:bottom-4 max-[720px]:left-[13px] max-[720px]:top-4"
            style={{ background: 'currentColor' }}
          />
          <span
            className="relative z-[1] line-clamp-3 font-serif text-[24px] leading-[1.48] tracking-[0.14em] max-[820px]:text-[21px]"
            style={{ textWrap: 'pretty' }}
          >
            {book.title}
          </span>
          {book.author ? (
            <span className="absolute bottom-5 left-7 z-[1] text-[10.5px] tracking-[0.14em] opacity-80 max-[720px]:bottom-4 max-[720px]:left-6">
              {book.author} · 著
            </span>
          ) : null}
          <svg
            aria-hidden
            viewBox="0 0 220 120"
            className="pointer-events-none absolute -right-2 bottom-3 w-[92%] fill-none opacity-40"
            stroke="currentColor"
            strokeWidth={1}
          >
            {cover.svg}
          </svg>
        </div>
      </div>

      {/* 书下无底托轻文字（Stretched Button 覆盖整本书与展签区，Menu Trigger 通过 z-10 浮于其上） */}
      <div className="px-0.5 pt-2.5">
        <div className="flex items-center justify-between gap-1.5">
          <div className="flex min-w-0 flex-1 items-center gap-1.5">
            <h3 className="m-0 min-w-0 truncate font-serif text-[15px] font-semibold text-[var(--ink)]">
              <button
                type="button"
                onClick={() => onOpen(book)}
                aria-label={`打开《${book.title}》`}
                className="block max-w-full truncate text-left outline-none after:absolute after:inset-0 after:z-0 focus-visible:underline"
              >
                {book.title}
              </button>
            </h3>
            <span
              className={cn(
                'shrink-0 whitespace-nowrap rounded px-1.5 py-[2px] text-[10px]',
                book.status === 'serializing' && 'bg-[var(--tag-bg)] text-[var(--tag-ink)]',
                book.status === 'completed' && 'bg-[var(--tag-done-bg)] text-[var(--tag-done-ink)]',
                book.status === 'paused' && 'bg-[var(--hover)] text-[var(--muted)]',
              )}
            >
              {BOOK_STATUS_LABELS[book.status]}
            </span>
          </div>

          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                aria-label={`《${book.title}》作品操作`}
                title="作品信息与移除"
                className="relative z-10 -mr-1 flex size-6 shrink-0 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
              >
                <MoreHorizontal className="size-4" aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-[184px]">
              <DropdownMenuItem onSelect={() => openModal({ type: 'edit-book', book })}>
                作品信息
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => openModal({ type: 'remove-book', book })}>
                从书架移除…
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                destructive
                onSelect={() => openModal({ type: 'delete-book', book })}
              >
                删除作品与本地文件…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {summary ? (
          <p className="mb-0 mt-1 truncate text-[11.5px] text-[var(--muted)] opacity-85">
            {summary}
          </p>
        ) : null}

        <div className="mt-1 flex items-center justify-between gap-2 text-[11px] text-[var(--muted)]">
          <span className="shrink-0">{formatWords(book.wordCount)}</span>
          <span className="truncate">{formatEditedAt(book.updatedAt)}</span>
        </div>
      </div>
    </article>
  );
}
