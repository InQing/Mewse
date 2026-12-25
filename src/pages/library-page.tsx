import { BookMarked, CalendarDays, ChevronRight, Folder, Plus, Upload } from 'lucide-react';
import { useEffect, useMemo } from 'react';

import { DailyQuoteCard } from '@/components/assistant/daily-quote-card';
import { BookCard } from '@/components/library/book-card';
import { Brand } from '@/components/layout/brand';
import { ThemePageBackdrop } from '@/components/layout/theme-backdrop';
import { ThemeSwitcher } from '@/components/layout/theme-switcher';
import { PreviewFloatingPanelHost } from '@/components/panel/preview-floating-panel-host';
import { LibrarySyncPill } from '@/components/sync/sync-popover';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { isTauriRuntime } from '@/services/ipc';
import { useAppStore, useUiStore } from '@/stores';
import { useAssistantStore } from '@/stores/assistant';
import { useWorkbenchStore } from '@/stores/workbench';
import type { BookSummary } from '@/types/ipc';
import { formatWordCount, shortenPath } from '@/lib/format';
import { formatShortcut, isAssistantShortcut } from '@/utils/shortcuts';

/**
 * 书架首页。
 *
 * 顶部：应用标识 + 锦囊统一总入口 + 主题切换；书库路径条（点击切换书库）与作品入口同行；
 * 中部：每日一句（全清空时零占位隐退，作为首屏视觉重心）、作品网格；底部书库汇总与切换入口。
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

  const syncFloatingOnEnterLibrary = useAssistantStore(
    (state) => state.syncFloatingOpenOnEnterLibrary,
  );

  useEffect(() => {
    void syncFloatingOnEnterLibrary();
  }, [syncFloatingOnEnterLibrary]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (useUiStore.getState().modal.type !== 'none') return;
      if (isAssistantShortcut(event)) {
        event.preventDefault();
        const s = useAssistantStore.getState();
        void s.setLibraryOpen(!s.libraryOpen);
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
    // 路由切换后由 WorkbenchRoute 统一触发目录树加载；若「锦囊」独立悬浮窗正开着则无缝保持。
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
            onClick={() => void setAssistantOpen(!assistantOpen)}
            title={`锦囊（${formatShortcut('assistant')}）`}
            aria-label="锦囊"
            aria-pressed={assistantOpen}
            className={cn(
              'flex size-8 items-center justify-center rounded-md border transition-colors',
              assistantOpen
                ? 'border-[var(--line-strong)] bg-[var(--tag-bg)] text-[var(--tag-ink)]'
                : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
            )}
          >
            <BookMarked className="size-4" aria-hidden />
          </button>
          <ThemeSwitcher />
        </div>
      </header>

      <div className="relative mx-auto w-full max-w-[1120px] px-5 pb-7 pt-10 sm:px-8 md:pt-[58px] lg:px-0">
        <ThemePageBackdrop variant="library" />
        {/* 书库路径条、作品入口与云备份状态 */}
        <div className="flex flex-wrap items-center justify-between gap-4">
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

          {/* 静态按钮与云备份状态同排；云备份胶囊刻意不含文字，避免同步文案切换顶动相邻按钮 */}
          <div className="flex flex-wrap items-center gap-2.5 max-[640px]:w-full">
            <Button
              variant="secondary"
              className="h-8 max-[640px]:flex-1"
              onClick={openImport}
            >
              <Upload className="size-3.5" aria-hidden />
              导入作品
            </Button>
            <Button
              variant="primary"
              className="h-8 max-[640px]:flex-1"
              onClick={() => openModal({ type: 'create-book' })}
            >
              <Plus className="size-3.5" aria-hidden />
              新建作品
            </Button>
            <LibrarySyncPill />
          </div>
        </div>

        <DailyQuoteCard />

        {/* 作品区：金句卡片清空时自身不渲染，此处补足与上方路径条的间距 */}
        <div
          className={cn(
            'mb-[18px] flex items-center justify-between',
            !hasDailyQuote && 'mt-8',
          )}
        >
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
          <div className="grid grid-cols-4 gap-x-6 gap-y-8 max-[1060px]:grid-cols-3 max-[1060px]:gap-x-5 max-[1060px]:gap-y-7 max-[720px]:grid-cols-2 max-[720px]:gap-x-4 max-[720px]:gap-y-6 max-[480px]:grid-cols-1">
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

      {!isTauriRuntime() && assistantOpen ? (
        <PreviewFloatingPanelHost
          panelId="assistant"
          surface="library"
          onClose={() => void setAssistantOpen(false)}
        />
      ) : null}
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
