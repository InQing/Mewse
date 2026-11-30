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

  return (
    <article
      className={cn(
        'group relative min-w-0 overflow-hidden rounded-[10px] border border-[var(--line)] bg-[var(--card)]',
        'transition-[border-color,box-shadow,transform] duration-200',
        'hover:-translate-y-0.5 hover:border-[var(--line-strong)] hover:shadow-[var(--shadow-card)]',
      )}
    >
      {/* 上半部实体书装帧封面 */}
      <div
        className="mewse-book-cover relative h-[225px] overflow-hidden px-6 py-6 max-[1150px]:h-[200px] max-[820px]:h-[180px] max-[820px]:px-5 max-[820px]:py-5 max-[640px]:h-[185px] max-[640px]:px-4 max-[640px]:py-4"
        style={{ background: cover.bg, color: cover.ink }}
      >
        <span
          aria-hidden
          className="absolute bottom-5 left-[18px] top-5 w-px opacity-30"
          style={{ background: 'currentColor' }}
        />
        <span
          className="relative z-[1] line-clamp-3 font-serif text-[29px] leading-[1.5] tracking-[0.17em] max-[820px]:text-[25px] max-[640px]:text-[24px]"
          style={{ textWrap: 'pretty' }}
        >
          {book.title}
        </span>
        {book.author ? (
          <span className="absolute bottom-[23px] left-[29px] z-[1] text-[10px] tracking-[0.14em] opacity-80">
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

      {/* 下半部信息区（Stretched Button 覆盖整张卡片，Menu Trigger 通过 z-10 浮于其上） */}
      <div className="p-5 pb-[18px] max-[1150px]:p-[18px] max-[640px]:p-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-center gap-2 max-[820px]:flex-wrap">
            <h3 className="m-0 min-w-0 truncate font-serif text-[18px] font-semibold text-[var(--ink)]">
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
                'shrink-0 whitespace-nowrap rounded px-1.5 py-[3px] text-[10px]',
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
                className="relative z-10 -mr-1 flex size-7 shrink-0 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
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

        <p className="mb-[21px] mt-3 truncate text-[12px] text-[var(--muted)] max-[1150px]:text-[11px]">
          {book.summary || '—'}
        </p>
        <div className="flex justify-between text-[11px] text-[var(--muted)] max-[820px]:flex-col max-[820px]:gap-1.5">
          <span>{formatWords(book.wordCount)}</span>
          <span>{formatEditedAt(book.updatedAt)}</span>
        </div>
      </div>
    </article>
  );
}
