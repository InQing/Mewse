import {
  AlertCircle,
  ArrowLeft,
  BookSearch,
  Check,
  Columns2,
  Copy,
  Download,
  FileText,
  Focus,
  History,
  Import,
  Loader2,
  PanelLeftOpen,
  Plus,
  Search,
  Type,
  Upload,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { ThemeSwitcher } from '@/components/layout/theme-switcher';
import { WorkbenchSyncIndicator } from '@/components/sync/sync-popover';
import { Button } from '@/components/ui/button';
import { EditorPane } from '@/components/workbench/editor-pane';
import { HistoryDrawer } from '@/components/workbench/history-drawer';
import { SplitView } from '@/components/workbench/split-view';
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
import { formatShortcut, isFocusModeShortcut, isReplaceShortcut } from '@/utils/shortcuts';
import { splitMinWidth } from '@/utils/writingSession';
import { formatForPublish } from '@/utils/publishFormat';

/**
 * 作品写作工作台（M3 完整纯文本创作闭环）。
 *
 * 布局严格遵循《UI 设计 §4.3》：
 * - 顶部全局快捷栏（整书/全局级）：返回书架、作品名、全书检索、主题切换、正文排版、发布预设、导入章节；
 * - 左侧三段式目录树：草稿箱 / 卷→章 / 180 天回收站；
 * - 中央写作区：单章位置与轻量工具栏（查找、导出本章、复制本章）+ 独立标题栏 + Headless Tiptap 正文画布；
 * - 底部状态栏：独立保存状态机（已保存 / 待保存 / 保存中… / 保存异常）+ 云端同步指示 + 当前文档位置 + 本章字数明细。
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
  const splitOpen = useWorkbenchStore((state) => state.splitOpen);
  const focusMode = useWorkbenchStore((state) => state.focusMode);
  const toggleSplit = useWorkbenchStore((state) => state.toggleSplit);
  const enterFocusMode = useWorkbenchStore((state) => state.enterFocusMode);
  const measureWidth = useSettingsStore((state) => state.typography.measureWidth);
  const [splitGuardMessage, setSplitGuardMessage] = useState<string | null>(null);

  /** 是否满足双栏最小可用宽度（窄窗口先折叠目录，仍不足则明确拒绝）。 */
  const tryToggleSplit = async () => {
    if (splitOpen) {
      await toggleSplit();
      return;
    }
    const width = typeof window === 'undefined' ? 1440 : window.innerWidth;
    const minWidth = splitMinWidth(measureWidth, { sidebarVisible: !sidebarCollapsed });
    if (width < minWidth) {
      if (!sidebarCollapsed) {
        setSidebarCollapsed(true);
        const retryWidth = width;
        if (retryWidth >= splitMinWidth(measureWidth, { sidebarVisible: false })) {
          setSplitGuardMessage(null);
          await toggleSplit();
          return;
        }
      }
      setSplitGuardMessage('窗口较窄，先折叠左侧目录或拓宽窗口后再开启双栏');
      return;
    }
    setSplitGuardMessage(null);
    await toggleSplit();
  };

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
          return;
        }
        // 浮层全部关闭后，Esc 退出专注模式（UI 设计 §4.5）。
        if (useWorkbenchStore.getState().focusMode) {
          event.preventDefault();
          useWorkbenchStore.getState().exitFocusMode();
        }
        return;
      }

      // 有模态确认弹窗遮挡时，拦截所有底层快捷键。
      if (ui.modal.type !== 'none') return;

      // 专注模式开关：F11 或 macOS Ctrl + Cmd + F。
      if (isFocusModeShortcut(event)) {
        event.preventDefault();
        useWorkbenchStore.getState().toggleFocusMode();
        return;
      }

      const modifier = event.ctrlKey || event.metaKey;
      if (!modifier) return;

      // 双栏对照：Ctrl/Cmd + `\`。
      if (event.key === '\\' || event.code === 'Backslash') {
        event.preventDefault();
        void tryToggleSplitRef.current();
        return;
      }

      const key = event.key.toLowerCase();
      if (isReplaceShortcut(event)) {
        event.preventDefault();
        if (useWorkbenchStore.getState().activeDocId) {
          ui.openFindPanel(true);
        }
      } else if (event.shiftKey && key === 'f') {
        event.preventDefault();
        ui.openGlobalSearch();
      } else if (key === 's') {
        event.preventDefault();
        void triggerManualSave();
      } else if (key === 'f' && !event.altKey) {
        event.preventDefault();
        if (useWorkbenchStore.getState().activeDocId) {
          ui.openFindPanel(false);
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

  // 快捷键闭包引用最新版的双栏切换逻辑（避免把函数塞进依赖导致重复绑定）。
  const tryToggleSplitRef = useRef(tryToggleSplit);
  tryToggleSplitRef.current = tryToggleSplit;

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
    <div className="flex h-dvh flex-col overflow-hidden bg-[var(--paper)]" data-focus-mode={focusMode ? 'true' : 'false'}>
      {focusMode ? (
        <FocusTopBar
          hasActiveDoc={Boolean(activeLocation)}
          historyOpen={drawer === 'history'}
          onFind={() => openFindPanel(false)}
          onToggleHistory={() => setDrawer(drawer === 'history' ? 'none' : 'history')}
          onExport={handleOpenExport}
          onCopy={() => void handleCopyChapter()}
          onExit={() => useWorkbenchStore.getState().exitFocusMode()}
        />
      ) : (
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
          <button
            type="button"
            onClick={() =>
              openModal({
                type: 'import-preview',
                sourcePath: '',
                mode: 'chapters',
                bookId: book.bookId,
              })
            }
            title="导入章节"
            aria-label="导入章节"
            className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <Upload className="size-4" aria-hidden />
          </button>

          <button
            type="button"
            onClick={openGlobalSearch}
            title={`全书检索（${formatShortcut('globalSearch')}）`}
            aria-label="全书检索"
            className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <BookSearch className="size-4" aria-hidden />
          </button>

          <button
            type="button"
            onClick={() => void tryToggleSplit()}
            title={`分屏对照（${formatShortcut('split')}）`}
            aria-label="分屏对照"
            aria-pressed={splitOpen}
            className={cn(
              'flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]',
              splitOpen && 'bg-[var(--hover)] text-[var(--ink)]',
            )}
          >
            <Columns2 className="size-4" aria-hidden />
          </button>

          <span className="mx-1 h-3.5 w-px bg-[var(--line)]" aria-hidden />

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
      )}

      {splitGuardMessage ? (
        <div
          role="status"
          className="flex shrink-0 items-center justify-center gap-2 border-b border-[var(--line)] bg-[var(--tag-bg)] px-4 py-1.5 text-[12px] text-[var(--tag-ink)]"
        >
          {splitGuardMessage}
          <button
            type="button"
            onClick={() => setSplitGuardMessage(null)}
            className="rounded px-1 text-[11px] underline decoration-dotted underline-offset-2"
          >
            知道了
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        {focusMode ? null : (
          <aside
            aria-label="作品目录"
            data-collapsed={sidebarCollapsed ? 'true' : 'false'}
            className={cn(
              'mewse-sidebar-shell relative shrink-0 overflow-hidden border-r border-[var(--line)]',
              sidebarCollapsed ? 'w-11 bg-[var(--paper)]' : 'w-[248px] bg-[var(--sidebar)]',
            )}
          >
            <div
              aria-hidden={sidebarCollapsed}
              inert={sidebarCollapsed || undefined}
              className={cn(
                'mewse-sidebar-content h-full w-[248px]',
                sidebarCollapsed
                  ? 'pointer-events-none -translate-x-5 opacity-0'
                  : 'translate-x-0 opacity-100',
              )}
            >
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
            </div>

            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              title="展开作品目录"
              aria-label="展开作品目录"
              aria-hidden={!sidebarCollapsed}
              tabIndex={sidebarCollapsed ? 0 : -1}
              className={cn(
                'absolute inset-0 flex items-start justify-center pt-4 text-[var(--muted)] transition-[opacity,background-color,color] duration-150 hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                sidebarCollapsed ? 'opacity-100' : 'pointer-events-none opacity-0',
              )}
            >
              <PanelLeftOpen className="size-4" aria-hidden />
            </button>
          </aside>
        )}

        <main className="mewse-ambient-paper relative flex min-w-0 flex-1 flex-col bg-[var(--paper)]">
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
              {/* 单章级顶部章节栏（专注模式下完整隐藏，避免与顶部浮动胶囊重叠） */}
              {!focusMode ? (
              <div className="group/chapterbar flex h-11 shrink-0 items-center justify-between px-6 sm:px-8">
                {splitOpen ? (
                  <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--muted)]/85">
                    <Columns2 className="size-3.5 opacity-75" aria-hidden />
                    双栏对照
                  </span>
                ) : (
                  <span className="truncate text-[12px] text-[var(--muted)]">
                    {activeLocation.parentLabel}
                    <span className="px-1.5 opacity-60">/</span>
                    {activeLocation.orderLabel}
                  </span>
                )}

                <div
                  className={cn(
                    'flex items-center gap-1 opacity-55 transition-opacity duration-150',
                    'group-hover/chapterbar:opacity-100 focus-within:opacity-100',
                    drawer === 'history' && 'opacity-100',
                  )}
                >
                  <button
                    type="button"
                    onClick={() => openFindPanel(false)}
                    title={`本章查找与替换（${formatShortcut('find')}）`}
                    aria-label="本章查找"
                    className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                  >
                    <Search className="size-3.5" aria-hidden />
                  </button>

                  <button
                    type="button"
                    onClick={() => setDrawer(drawer === 'history' ? 'none' : 'history')}
                    title="历史快照"
                    aria-label="历史快照"
                    aria-expanded={drawer === 'history'}
                    className={cn(
                      'flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                      drawer === 'history' && 'bg-[var(--hover)] text-[var(--ink)]',
                    )}
                  >
                    <History className="size-3.5" aria-hidden />
                  </button>

                  <button
                    type="button"
                    onClick={() => (focusMode ? useWorkbenchStore.getState().exitFocusMode() : enterFocusMode())}
                    title={`专注模式（${formatShortcut('focus')}，Esc 退出）`}
                    aria-label="专注模式"
                    aria-pressed={focusMode}
                    className={cn(
                      'flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                      focusMode && 'bg-[var(--hover)] text-[var(--ink)]',
                    )}
                  >
                    <Focus className="size-3.5" aria-hidden />
                  </button>

                  <span className="mx-1 h-3.5 w-px bg-[var(--line)]" aria-hidden />

                  <button
                    type="button"
                    onClick={handleOpenExport}
                    title="导出本章"
                    aria-label="导出本章"
                    className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                  >
                    <Download className="size-3.5" aria-hidden />
                  </button>

                  <button
                    type="button"
                    onClick={() => void handleCopyChapter()}
                    title="复制本章（按当前发布预设）"
                    aria-label="复制本章"
                    className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                  >
                    <Copy className="size-3.5" aria-hidden />
                  </button>
                </div>
              </div>
              ) : null}

              {splitOpen ? (
                <SplitView />
              ) : (
                <EditorPane
                  docId={activeLocation.doc.docId}
                  orderLabel={activeLocation.orderLabel}
                  pane="main"
                  pairedSameDoc={false}
                />
              )}
            </div>
          )}
        </main>
      </div>

      {focusMode ? null : (
        <footer className="flex h-9 shrink-0 items-center justify-between border-t border-[var(--line)] bg-[var(--topbar)] px-4 text-[12px] text-[var(--muted)]">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <SaveStatusIndicator />
            <span className="h-3 w-px bg-[var(--line)]" aria-hidden />
            <WorkbenchSyncIndicator />
            <span className="h-3 w-px bg-[var(--line)]" aria-hidden />
            {/* 当前文档位置：与顶栏面包屑、编辑区位置标签同源（activeLocation），避免二次推导。 */}
            <span
              className="hidden min-w-0 items-center gap-1.5 sm:flex"
              title={activeLocation ? `${activeLocation.parentLabel} / ${activeLocation.orderLabel}` : undefined}
            >
              <FileText className="size-3.5 shrink-0" aria-hidden />
              {activeLocation ? (
                <span className="truncate">
                  {activeLocation.parentLabel}
                  <span className="px-1.5 opacity-60">/</span>
                  {activeLocation.orderLabel}
                </span>
              ) : (
                <span>未打开文档</span>
              )}
            </span>
          </div>

          <WordStatsPopover />
        </footer>
      )}

      <TrashDrawer />
      <TypographyDrawer />
      <HistoryDrawer />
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

/**
 * 专注模式顶部悬浮胶囊：鼠标移至顶部热区或键盘聚焦时平滑淡入，
 * 收纳高频单章操作与极简退出入口，平时完全隐匿不打扰沉浸写作（UI 设计 §4.5）。
 */
function FocusTopBar({
  hasActiveDoc,
  historyOpen,
  onFind,
  onToggleHistory,
  onExport,
  onCopy,
  onExit,
}: {
  hasActiveDoc: boolean;
  historyOpen: boolean;
  onFind: () => void;
  onToggleHistory: () => void;
  onExport: () => void;
  onCopy: () => void;
  onExit: () => void;
}) {
  return (
    <div className="group/focusbar fixed inset-x-0 top-0 z-30 flex h-14 items-center justify-center px-4">
      <div className="mewse-focus-capsule pointer-events-none flex -translate-y-1 items-center gap-1 rounded-full border border-[var(--line)] px-2 py-1 opacity-0 shadow-[var(--shadow-card)] transition-[opacity,transform] duration-200 group-hover/focusbar:pointer-events-auto group-hover/focusbar:translate-y-0 group-hover/focusbar:opacity-100 focus-within:pointer-events-auto focus-within:translate-y-0 focus-within:opacity-100">
        {hasActiveDoc ? (
          <>
            <button
              type="button"
              onClick={onFind}
              title={`本章查找与替换（${formatShortcut('find')}）`}
              aria-label="本章查找"
              className="flex size-7 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <Search className="size-3.5" aria-hidden />
            </button>

            <button
              type="button"
              onClick={onToggleHistory}
              title="历史快照"
              aria-label="历史快照"
              aria-expanded={historyOpen}
              className={cn(
                'flex size-7 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                historyOpen && 'bg-[var(--hover)] text-[var(--ink)]',
              )}
            >
              <History className="size-3.5" aria-hidden />
            </button>

            <span className="mx-0.5 h-3.5 w-px bg-[var(--line)]" aria-hidden />

            <button
              type="button"
              onClick={onExport}
              title="导出本章"
              aria-label="导出本章"
              className="flex size-7 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <Download className="size-3.5" aria-hidden />
            </button>

            <button
              type="button"
              onClick={onCopy}
              title="复制本章（按当前发布预设）"
              aria-label="复制本章"
              className="flex size-7 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <Copy className="size-3.5" aria-hidden />
            </button>

            <span className="mx-0.5 h-3.5 w-px bg-[var(--line)]" aria-hidden />
          </>
        ) : null}

        <button
          type="button"
          onClick={onExit}
          className="flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          退出专注
          <kbd className="rounded bg-[var(--hover)] px-1 text-[10px] text-[var(--muted)]">Esc</kbd>
        </button>
      </div>
    </div>
  );
}
