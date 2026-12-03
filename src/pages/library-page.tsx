import { BookMarked, CalendarDays, ChevronRight, Folder, Plus, Upload } from 'lucide-react';
import { useEffect, useMemo } from 'react';

import { AssistantWindow } from '@/components/assistant/assistant-window';
import { DailyQuoteCard } from '@/components/assistant/daily-quote-card';
import { BookCard } from '@/components/library/book-card';
import { Brand } from '@/components/layout/brand';
import { ThemePageBackdrop } from '@/components/layout/theme-backdrop';
import { ThemeSwitcher } from '@/components/layout/theme-switcher';
import { LibrarySyncPill } from '@/components/sync/sync-popover';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { useAppStore, useUiStore } from '@/stores';
import { useAssistantStore } from '@/stores/assistant';
import { useWorkbenchStore } from '@/stores/workbench';
import type { BookSummary } from '@/types/ipc';
import { formatWordCount, greeting, shortenPath } from '@/lib/format';
import { formatShortcut, isAssistantShortcut } from '@/utils/shortcuts';

/**
 * 书架首页。
 *
 * 顶部：应用标识 + 写作辅助统一总入口 + 主题切换；书库路径条（点击切换书库）；
 * 中部：标题区、每日一句（全清空时零占位隐退）、新建/导入作品入口；作品网格；底部书库汇总与切换入口。
 *
 * 严格遵循 UI 设计 §4.2：不放置用户头像等冗余入口；「码字日历」是**书库维度**的统计入口，
 * 只在此页作品列表上方提供，工作台顶栏不再重复放置。
 */
export function LibraryPage() {
  const workspace = useAppStore((state) => state.workspace);
  const enterWorkbench = useAppStore((state) => state.enterWorkbench);
  const openModal = useUiStore((state) => state.openModal);
  const assistantOpen = useAssistantStore((state) => state.libraryOpen);
  const setAssistantOpen = useAssistantStore((state) => state.setLibraryOpen);
  const hasDailyQuote = useAssistantStore((state) => Boolean(state.dailyQuote?.entry));

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (useUiStore.getState().modal.type !== 'none') return;
      if (isAssistantShortcut(event)) {
        event.preventDefault();
        const s = useAssistantStore.getState();
        s.setLibraryOpen(!s.libraryOpen);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const books = workspace?.books ?? [];
  const totals = useMemo(() => {
    const wordCount = books.reduce((sum, book) => sum + book.wordCount, 0);
    return { wordCount, count: books.length };
  }, [books]);

  const handleOpenBook = (book: BookSummary) => {
    // 路由切换后由 WorkbenchRoute 统一触发目录树加载，避免重复请求。
    setAssistantOpen(false);
    useWorkbenchStore.setState({ bookId: book.bookId });
    enterWorkbench();
  };

  const openImport = () =>
    openModal({ type: 'import-preview', sourcePath: '', mode: 'folder_as_book' });

  const workspacePath = workspace?.workspacePath ?? '';

  return (
    <div className="mewse-ambient-page flex h-dvh flex-col overflow-y-auto bg-[var(--bg)]">
      <header className="flex h-[76px] shrink-0 items-center justify-between border-b border-[var(--line)] px-6 md:px-12">
        <Brand />
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-assistant-trigger="true"
            onClick={() => setAssistantOpen(!assistantOpen)}
            title={`写作辅助（${formatShortcut('assistant')}）`}
            aria-label="写作辅助"
            aria-pressed={assistantOpen}
            className={cn(
              'flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[12.5px] font-medium transition-colors',
              assistantOpen
                ? 'border-[var(--line-strong)] bg-[var(--tag-bg)] text-[var(--tag-ink)]'
                : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
            )}
          >
            <BookMarked className="size-3.5" aria-hidden />
            <span>写作辅助</span>
          </button>
          <ThemeSwitcher />
        </div>
      </header>

      <div className="relative mx-auto w-full max-w-[1120px] px-5 pb-7 pt-10 sm:px-8 md:pt-[58px] lg:px-0">
        <ThemePageBackdrop variant="library" />
        {/* 书库路径条与云备份状态 */}
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => openModal({ type: 'switch-workspace' })}
            title="管理书库位置、关联云盘或切换到其他书库"
            className="-ml-1 inline-flex min-w-0 items-center gap-2 rounded-md py-1 pl-1 pr-2.5 text-[13px] text-[var(--ink)] transition-colors hover:bg-[var(--hover)]"
          >
            <span className="flex items-center gap-1.5">
              <Folder className="size-3.5 text-[var(--muted)]" aria-hidden />
              我的书库
            </span>
            <span className="truncate font-mono text-[12px] text-[var(--muted)] max-[640px]:hidden">
              {shortenPath(workspacePath, 4)}
            </span>
          </button>

          <LibrarySyncPill />
        </div>

        {/* 标题与主要操作 */}
        <div
          className={cn(
            'mt-5 flex flex-col gap-6 md:flex-row md:items-end md:justify-between',
            hasDailyQuote ? 'mb-6' : 'mb-12',
          )}
        >
          <div>
            <h1 className="mb-3 font-serif text-[35px] font-medium leading-tight tracking-[0.04em] text-[var(--ink)] max-[820px]:text-[29px]">
              故事，从这里继续。
            </h1>
            <p className="m-0 text-[14px] text-[var(--muted)]">
              {greeting()}，今天也写一点吧。
            </p>
          </div>
          <div className="flex gap-2.5 max-[640px]:w-full">
            <Button
              variant="secondary"
              className="h-10 max-[640px]:flex-1"
              onClick={openImport}
            >
              <Upload className="size-4" aria-hidden />
              导入作品
            </Button>
            <Button
              variant="primary"
              className="h-10 max-[640px]:flex-1"
              onClick={() => openModal({ type: 'create-book' })}
            >
              <Plus className="size-4" aria-hidden />
              新建作品
            </Button>
          </div>
        </div>

        <DailyQuoteCard />

        {/* 作品区 */}
        <div className="mb-[18px] flex items-center justify-between">
          <h2 className="m-0 text-[14px] font-medium text-[var(--ink)]">
            全部作品
            <span className="ml-1.5 text-[12px] font-normal text-[var(--muted)]">
              {totals.count}
            </span>
          </h2>
          {books.length > 0 ? (
            <button
              type="button"
              onClick={() => openModal({ type: 'heatmap', bookId: null, bookTitle: '全部作品' })}
              className="flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <CalendarDays className="size-3.5" aria-hidden />
              码字日历
            </button>
          ) : null}
        </div>

        {books.length === 0 ? (
          <EmptyLibrary
            onCreate={() => openModal({ type: 'create-book' })}
            onImport={openImport}
          />
        ) : (
          <div className="grid grid-cols-3 gap-6 max-[1150px]:gap-5 max-[820px]:gap-4 max-[640px]:grid-cols-1">
            {books.map((book) => (
              <BookCard key={book.bookId} book={book} onOpen={handleOpenBook} />
            ))}
          </div>
        )}

        {/* 底部汇总与切换入口 */}
        <div className="mt-7 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-[18px] max-[640px]:mb-5">
          <span className="flex items-center gap-2 text-[12px] text-[var(--muted)]">
            <span aria-hidden className="size-1.5 shrink-0 rounded-full bg-[var(--p-action)]" />
            {totals.count} 部作品 · 共 {formatWordCount(totals.wordCount)} 字
          </span>
          <button
            type="button"
            onClick={() => openModal({ type: 'switch-workspace' })}
            className="inline-flex items-center gap-1.5 rounded py-1 text-[13px] text-[var(--muted)] transition-colors hover:text-[var(--ink)]"
          >
            切换书库
            <ChevronRight className="size-3.5" aria-hidden />
          </button>
        </div>
      </div>

      <AssistantWindow surface="library" />
    </div>
  );
}

function EmptyLibrary({
  onCreate,
  onImport,
}: {
  onCreate: () => void;
  onImport: () => void;
}) {
  return (
    <div className="mewse-empty-surface flex flex-col items-center gap-4 rounded-xl border border-dashed border-[var(--line-strong)] px-6 py-16 text-center">
      <div className="flex size-12 items-center justify-center rounded-full bg-[var(--active)] text-[var(--p-action)]">
        <Plus className="size-5" aria-hidden />
      </div>
      <div>
        <p className="mb-1.5 text-[14px] text-[var(--ink)]">这个书库还是空的</p>
        <p className="m-0 text-[12.5px] leading-relaxed text-[var(--muted)]">
          新建一部作品，或把已经写好的 `.txt` 稿件导入进来。
        </p>
      </div>
      <div className="flex flex-wrap items-center justify-center gap-2.5">
        <Button variant="primary" onClick={onCreate}>
          <Plus className="size-4" aria-hidden />
          新建作品
        </Button>
        <Button variant="secondary" onClick={onImport}>
          <Upload className="size-4" aria-hidden />
          导入作品
        </Button>
      </div>
    </div>
  );
}
