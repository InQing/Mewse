import {
  AlertCircle,
  ArrowLeft,
  BookSearch,
  Check,
  Copy,
  Download,
  FileText,
  Import,
  Loader2,
  PanelLeftOpen,
  Plus,
  Search,
  Type,
  Upload,
} from 'lucide-react';
import { useEffect } from 'react';

import { ThemeSwitcher } from '@/components/layout/theme-switcher';
import { Button } from '@/components/ui/button';
import { ChapterEditor } from '@/components/workbench/chapter-editor';
import { FindReplacePanel } from '@/components/workbench/find-replace-panel';
import { GlobalSearchModal } from '@/components/workbench/global-search-modal';
import { PublishPresetPopover } from '@/components/workbench/publish-preset-popover';
import { TrashDrawer } from '@/components/workbench/trash-drawer';
import { TypographyDrawer } from '@/components/workbench/typography-drawer';
import { WordStatsPopover } from '@/components/workbench/word-stats-popover';
import { WorkbenchTree } from '@/components/workbench/workbench-tree';
import { countWords } from '@/editor/wordCount';
import { formatWordCount } from '@/lib/format';
import { cn } from '@/lib/utils';
import { toast, useAppStore, useSettingsStore, useUiStore } from '@/stores';
import { triggerManualSave, useDocumentSessionStore } from '@/stores/document-session';
import { useWorkbenchStore } from '@/stores/workbench';
import type { BookStatus, BookSummary } from '@/types/ipc';
import { BOOK_STATUS_LABELS } from '@/types/ipc';
import { formatForPublish } from '@/utils/publishFormat';

/**
 * 作品写作工作台（M3 完整纯文本创作闭环）。
 *
 * 布局严格遵循《UI 设计 §4.3》：
 * - 顶部全局快捷栏（整书/全局级）：返回书架、作品名、全书检索、主题切换、正文排版、发布预设、导入章节；
 * - 左侧三段式目录树：草稿箱 / 卷→章 / 180 天回收站；
 * - 中央写作区：单章位置与轻量工具栏（查找、导出本章、复制本章）+ 独立标题栏 + Headless Tiptap 正文画布；
 * - 底部状态栏：独立保存状态机（已保存 / 待保存 / 保存中… / 保存异常）+ 本章字数明细。
 */
export function WorkbenchPage({ book }: { book: BookSummary }) {
  const sidebarCollapsed = useWorkbenchStore((state) => state.sidebarCollapsed);
  const setSidebarCollapsed = useWorkbenchStore((state) => state.setSidebarCollapsed);
  const tree = useWorkbenchStore((state) => state.tree);
  const activeDocId = useWorkbenchStore((state) => state.activeDocId);
  const addDoc = useWorkbenchStore((state) => state.addDoc);
  const requestCloseBook = useWorkbenchStore((state) => state.requestCloseBook);
  const openModal = useUiStore((state) => state.openModal);
  const setDrawer = useUiStore((state) => state.setDrawer);
  const drawer = useUiStore((state) => state.drawer);
  const openGlobalSearch = useUiStore((state) => state.openGlobalSearch);
  const openFindPanel = useUiStore((state) => state.openFindPanel);

  // 工作台全局快捷键捕获栈与窗口失焦刷盘。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const ui = useUiStore.getState();

      if (event.key === 'Escape') {
        if (ui.closeTopOverlay()) {
          event.preventDefault();
          const editor = useDocumentSessionStore.getState().activeEditor;
          if (editor && !editor.isDestroyed && useUiStore.getState().modal.type === 'none') {
            editor.commands.focus();
          }
        }
        return;
      }

      // 有模态确认弹窗遮挡时，拦截所有底层快捷键。
      if (ui.modal.type !== 'none') return;

      const modifier = event.ctrlKey || event.metaKey;
      if (!modifier) return;

      const key = event.key.toLowerCase();
      if (event.shiftKey && key === 'f') {
        event.preventDefault();
        ui.openGlobalSearch();
      } else if (key === 's') {
        event.preventDefault();
        void triggerManualSave();
      } else if (key === 'f') {
        event.preventDefault();
        if (useWorkbenchStore.getState().activeDocId) {
          ui.openFindPanel(false);
        }
      } else if (key === 'h') {
        event.preventDefault();
        if (useWorkbenchStore.getState().activeDocId) {
          ui.openFindPanel(true);
        }
      }
    };

    const flushOnBlur = () => {
      const docId = useDocumentSessionStore.getState().activeDocId;
      if (!docId) return;
      const session = useDocumentSessionStore.getState().sessions[docId];
      if (session?.saveState === 'dirty') {
        void useDocumentSessionStore.getState().saveNow(docId);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushOnBlur();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', flushOnBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', flushOnBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  const handleBack = async () => {
    const ok = await requestCloseBook(false);
    if (ok) {
      useAppStore.getState().enterLibrary();
    }
  };

  const activeLocation = (() => {
    if (!tree || !activeDocId) return null;
    const draft = tree.drafts.find((doc) => doc.docId === activeDocId);
    if (draft) {
      return {
        doc: draft,
        parentLabel: '灵感与草稿箱',
        orderLabel: `草稿 ${String(draft.order).padStart(3, '0')}`,
      };
    }
    for (const volume of tree.volumes) {
      const chapter = volume.chapters.find((doc) => doc.docId === activeDocId);
      if (chapter) {
        return {
          doc: chapter,
          parentLabel: volume.title,
          orderLabel: `第 ${chapter.order} 章`,
        };
      }
    }
    return null;
  })();

  const handleCopyChapter = async () => {
    if (!activeDocId) return;
    const session = useDocumentSessionStore.getState().sessions[activeDocId];
    if (!session) return;
    const preset = useSettingsStore.getState().publishPreset;
    const text = formatForPublish(session.title, session.content, preset);
    const copiedWords = countWords(text);

    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        fallbackCopy(text);
      }
      toast(`已按发布格式复制，共 ${formatWordCount(copiedWords)} 字`, 'success');
    } catch {
      fallbackCopy(text);
      toast(`已按发布格式复制，共 ${formatWordCount(copiedWords)} 字`, 'success');
    }
  };

  const handleOpenExport = () => {
    if (!activeDocId) return;
    const session = useDocumentSessionStore.getState().sessions[activeDocId];
    if (!session) return;
    openModal({
      type: 'export-chapter',
      docId: session.docId,
      title: session.title,
      content: session.content,
    });
  };

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-[var(--paper)]">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-[var(--line)] bg-[var(--topbar)] px-4">
        <button
          type="button"
          onClick={() => void handleBack()}
          className="flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          <ArrowLeft className="size-4" aria-hidden />
          书架
        </button>
        <div className="h-4 w-px bg-[var(--line)]" aria-hidden />
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="truncate font-serif text-[16px] text-[var(--ink)]">{book.title}</span>
          <StatusTag status={tree?.status ?? book.status} />
        </div>

        <div className="ml-auto flex items-center gap-1">
          <Button
            variant="secondary"
            size="sm"
            onClick={() =>
              openModal({
                type: 'import-preview',
                sourcePath: '',
                mode: 'chapters',
                bookId: book.bookId,
              })
            }
            className="mr-1"
          >
            <Upload className="size-3.5" aria-hidden />
            <span className="hidden sm:inline">导入章节</span>
          </Button>

          <button
            type="button"
            onClick={openGlobalSearch}
            title="全书检索（Ctrl + Shift + F）"
            aria-label="全书检索"
            className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <BookSearch className="size-4" aria-hidden />
          </button>

          <ThemeSwitcher />

          <button
            type="button"
            onClick={() => setDrawer(drawer === 'typography' ? 'none' : 'typography')}
            title="正文排版"
            aria-label="正文排版"
            aria-expanded={drawer === 'typography'}
            className={cn(
              'flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]',
              drawer === 'typography' && 'bg-[var(--hover)] text-[var(--ink)]',
            )}
          >
            <Type className="size-4" aria-hidden />
          </button>

          <PublishPresetPopover />
        </div>
      </header>

      <div className="flex min-h-0 flex-1">
        {sidebarCollapsed ? (
          <button
            type="button"
            onClick={() => setSidebarCollapsed(false)}
            title="展开作品目录"
            aria-label="展开作品目录"
            className="flex w-11 shrink-0 items-start justify-center border-r border-[var(--line)] pt-4 text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <PanelLeftOpen className="size-4" aria-hidden />
          </button>
        ) : (
          <aside className="w-[248px] shrink-0 border-r border-[var(--line)] bg-[var(--sidebar)]">
            <WorkbenchTree
              onRequestImport={() =>
                openModal({
                  type: 'import-preview',
                  sourcePath: '',
                  mode: 'chapters',
                  bookId: book.bookId,
                })
              }
            />
          </aside>
        )}

        <main className="relative flex min-w-0 flex-1 flex-col bg-[var(--paper)]">
          {!tree ? (
            <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--muted)]">
              正在打开作品…
            </div>
          ) : !activeLocation ? (
            <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
              <p className="m-0 text-[14px] text-[var(--ink)]">这部作品还没有可打开的章节</p>
              <Button
                variant="primary"
                onClick={() => void addDoc('volume', tree.volumes[0]?.volumeId ?? null, '第一章')}
                disabled={tree.volumes.length === 0}
              >
                <Plus className="size-4" aria-hidden />
                写第一章
              </Button>
            </div>
          ) : (
            <div className="flex min-h-0 flex-1 flex-col">
              {/* 单章级顶部章节栏 */}
              <div className="flex h-12 shrink-0 items-center justify-between px-6 sm:px-8">
                <span className="truncate text-[12px] text-[var(--muted)]">
                  {activeLocation.parentLabel}
                  <span className="px-1.5 opacity-60">/</span>
                  {activeLocation.orderLabel}
                </span>

                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    onClick={() => openFindPanel(false)}
                    title="本章查找与替换（Ctrl + F）"
                    aria-label="本章查找"
                    className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                  >
                    <Search className="size-3.5" aria-hidden />
                  </button>

                  <span className="mx-1 h-3.5 w-px bg-[var(--line-strong)]" aria-hidden />

                  <button
                    type="button"
                    onClick={handleOpenExport}
                    title="导出本章"
                    aria-label="导出本章"
                    className="flex h-8 items-center gap-1.5 rounded-md px-2 text-[12px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                  >
                    <Download className="size-3.5" aria-hidden />
                    <span className="hidden md:inline">导出本章</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleCopyChapter()}
                    title="复制本章（按当前发布预设）"
                    aria-label="复制本章"
                    className="flex h-8 items-center gap-1.5 rounded-md px-2 text-[12px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                  >
                    <Copy className="size-3.5" aria-hidden />
                    <span className="hidden md:inline">复制本章</span>
                  </button>
                </div>
              </div>

              <ChapterEditor
                docId={activeLocation.doc.docId}
                orderLabel={activeLocation.orderLabel}
              />
            </div>
          )}
        </main>
      </div>

      <footer className="flex h-9 shrink-0 items-center justify-between border-t border-[var(--line)] bg-[var(--topbar)] px-4 text-[12px] text-[var(--muted)]">
        <div className="flex items-center gap-3">
          <SaveStatusIndicator />
          <span className="h-3 w-px bg-[var(--line-strong)]" aria-hidden />
          <span className="hidden items-center gap-1.5 sm:flex">
            <FileText className="size-3.5" aria-hidden />
            {tree
              ? `草稿 ${tree.drafts.length} · 章节 ${tree.volumes.reduce((sum, v) => sum + v.chapters.length, 0)}`
              : '加载中…'}
          </span>
        </div>

        <WordStatsPopover />
      </footer>

      <TrashDrawer />
      <TypographyDrawer />
      <FindReplacePanel />
      <GlobalSearchModal />
    </div>
  );
}

/** 底部状态栏独立保存状态指示器（已保存 / 待保存 / 保存中… / 保存异常）。 */
function SaveStatusIndicator() {
  const activeDocId = useWorkbenchStore((state) => state.activeDocId);
  const session = useDocumentSessionStore((state) =>
    activeDocId ? state.sessions[activeDocId] : undefined,
  );

  if (!activeDocId || !session) {
    return (
      <span className="flex items-center gap-1.5 text-[var(--muted)]">
        <Check className="size-3.5 text-[var(--sync-ok)]" aria-hidden />
        <span>已就绪</span>
      </span>
    );
  }

  if (session.saveState === 'error') {
    return (
      <button
        type="button"
        onClick={() => void triggerManualSave()}
        title={`${session.saveError ?? '写入失败'}（点击重试保存）`}
        className="flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[var(--danger)] transition-colors hover:bg-[var(--hover)]"
      >
        <AlertCircle className="size-3.5 shrink-0" aria-hidden />
        <span>保存异常 · 点击重试</span>
      </button>
    );
  }

  if (session.saveState === 'saving') {
    return (
      <span className="flex items-center gap-1.5 text-[var(--muted)]" aria-live="polite">
        <Loader2 className="size-3.5 animate-spin text-[var(--p-action)]" aria-hidden />
        <span>保存中…</span>
      </span>
    );
  }

  if (session.saveState === 'dirty') {
    return (
      <button
        type="button"
        onClick={() => void triggerManualSave()}
        title="有未落盘改动，即将自动保存（点击立即保存）"
        className="flex items-center gap-1.5 rounded px-1 py-0.5 text-[var(--sync-warn)] transition-colors hover:bg-[var(--hover)]"
      >
        <span className="size-1.5 rounded-full bg-[var(--sync-warn)]" aria-hidden />
        <span>待保存</span>
      </button>
    );
  }

  return (
    <span className="flex items-center gap-1.5 text-[var(--muted)]" aria-live="polite">
      <Check className="size-3.5 text-[var(--sync-ok)]" aria-hidden />
      <span>已保存</span>
    </span>
  );
}

function StatusTag({ status }: { status: BookStatus }) {
  return (
    <span
      className={cn(
        'shrink-0 rounded px-1.5 py-0.5 text-[11px]',
        status === 'serializing' && 'bg-[var(--tag-bg)] text-[var(--tag-ink)]',
        status === 'completed' && 'bg-[var(--tag-done-bg)] text-[var(--tag-done-ink)]',
        status === 'paused' && 'bg-[var(--hover)] text-[var(--muted)]',
      )}
    >
      {BOOK_STATUS_LABELS[status]}
    </span>
  );
}

function fallbackCopy(text: string): void {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  textarea.remove();
}

/** 工作台空态：直接提示导入已有作品。 */
export function WorkbenchImportHint({ onImport }: { onImport: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center">
      <Import className="size-5 text-[var(--muted)]" aria-hidden />
      <p className="m-0 text-[13px] text-[var(--muted)]">把已有的 `.txt` 稿件导入进来试试</p>
      <Button variant="secondary" onClick={onImport}>
        导入作品
      </Button>
    </div>
  );
}
