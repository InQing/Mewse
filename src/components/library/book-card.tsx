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
 * 书架作品卡片：点击卡片主体进入作品工作台（M2 起为真实工作台，M1 以提示替代），
 * 右上角「更多」承载编辑信息、移除与删除。
 */
export function BookCard({ book, onOpen }: BookCardProps) {
  const openModal = useUiStore((state) => state.openModal);
  const cover = coverArt(book.coverPreset);
  const isCompleted = book.status === 'completed';

  return (
    <article
      className={cn(
        'group relative min-w-0 overflow-hidden rounded-[10px] border border-[var(--line)] bg-[var(--card)]',
        'transition-[border-color,box-shadow,transform] duration-150',
        'hover:-translate-y-0.5 hover:border-[var(--line-strong)] hover:shadow-[var(--shadow-card)]',
      )}
    >
      <button
        type="button"
        onClick={() => onOpen(book)}
        aria-label={`打开《${book.title}》`}
        className="block w-full text-left"
      >
        <div
          className="mewse-book-cover relative h-[225px] overflow-hidden px-6 py-6 max-[1150px]:h-[200px] max-[820px]:h-[180px] max-[820px]:px-5 max-[820px]:py-5 max-[640px]:h-[185px] max-[640px]:px-4 max-[640px]:py-4"
          style={{ background: cover.bg, color: cover.ink }}
        >
          <span
            aria-hidden
            className="absolute bottom-5 left-4 top-5 w-px opacity-35"
            style={{ background: 'currentColor' }}
          />
          <span
            className="relative line-clamp-3 font-serif text-[29px] leading-[1.5] tracking-[0.17em] max-[820px]:text-[25px] max-[640px]:text-[24px]"
            style={{ textWrap: 'pretty' }}
          >
            {book.title}
          </span>
          {book.author ? (
            <span className="absolute bottom-[23px] left-[27px] text-[10px] tracking-[0.14em] opacity-80">
              {book.author} · 著
            </span>
          ) : null}
          <svg
            aria-hidden
            viewBox="0 0 220 120"
            className="pointer-events-none absolute -right-2.5 bottom-1 w-[90%] fill-none opacity-40"
            stroke="currentColor"
            strokeWidth={1}
          >
            {cover.svg}
          </svg>
        </div>

        <div className="p-5 pb-[18px] max-[1150px]:p-[18px] max-[640px]:p-4">
          <div className="flex items-center gap-2.5 pr-7 max-[820px]:flex-wrap">
            <h3 className="m-0 min-w-0 truncate font-serif text-[18px] font-semibold text-[var(--ink)]">
              {book.title}
            </h3>
            <span
              className={cn(
                'shrink-0 whitespace-nowrap rounded px-1.5 py-[3px] text-[10px]',
                isCompleted
                  ? 'bg-[var(--tag-done-bg)] text-[var(--tag-done-ink)]'
                  : 'bg-[var(--tag-bg)] text-[var(--tag-ink)]',
              )}
            >
              {BOOK_STATUS_LABELS[book.status]}
            </span>
          </div>
          <p className="mb-[21px] mt-3 truncate text-[12px] text-[var(--muted)] max-[1150px]:text-[11px]">
            {book.summary || '—'}
          </p>
          <div className="flex justify-between text-[11px] text-[var(--muted)] max-[820px]:flex-col max-[820px]:gap-1.5">
            <span>{formatWords(book.wordCount)}</span>
            <span>{formatEditedAt(book.updatedAt)}</span>
          </div>
        </div>
      </button>

      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            aria-label={`《${book.title}》作品操作`}
            title="作品信息与移除"
            className="absolute right-3.5 top-[239px] flex size-7 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)] max-[1150px]:top-[213px] max-[1150px]:right-3 max-[820px]:top-[193px] max-[640px]:top-3.5"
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
    </article>
  );
}
