import { ArrowLeft, FileText, Import, PanelLeftOpen, Plus, Upload } from 'lucide-react';

import { ThemeSwitcher } from '@/components/layout/theme-switcher';
import { Button } from '@/components/ui/button';
import { WorkbenchTree } from '@/components/workbench/workbench-tree';
import { TrashDrawer } from '@/components/workbench/trash-drawer';
import { formatWordCount } from '@/lib/format';
import { cn } from '@/lib/utils';
import { useAppStore, useUiStore } from '@/stores';
import { useWorkbenchStore } from '@/stores/workbench';
import type { BookSummary, BookStatus } from '@/types/ipc';
import { BOOK_STATUS_LABELS } from '@/types/ipc';

/**
 * 作品写作工作台（M2 范围）。
 *
 * 顶部：返回书架、作品名与连载状态、主题切换；
 * 左侧：三段式目录树（草稿箱 / 卷章 / 回收站）；
 * 中央：M2 阶段为只读正文预览 —— 正式编辑器在 M3 交付，这里绝不放置不可用入口。
 */
export function WorkbenchPage({ book }: { book: BookSummary }) {
  const sidebarCollapsed = useWorkbenchStore((state) => state.sidebarCollapsed);
  const setSidebarCollapsed = useWorkbenchStore((state) => state.setSidebarCollapsed);
  const tree = useWorkbenchStore((state) => state.tree);
  const openModal = useUiStore((state) => state.openModal);

  const handleBack = () => {
    useWorkbenchStore.getState().closeBook();
    useAppStore.getState().enterLibrary();
  };

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-[var(--paper)]">
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-[var(--line)] bg-[var(--topbar)] px-4">
        <button
          type="button"
          onClick={handleBack}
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
        <div className="ml-auto flex items-center gap-1.5">
          <Button
            variant="secondary"
            size="sm"
            onClick={() => openModal({ type: 'import-preview', sourcePath: '', mode: 'chapters', bookId: book.bookId })}
          >
            <Upload className="size-3.5" aria-hidden />
            导入章节
          </Button>
          <ThemeSwitcher />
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

        <main className="flex min-w-0 flex-1 flex-col bg-[var(--paper)]">
          <DocumentPreview />
        </main>
      </div>

      <footer className="flex h-9 shrink-0 items-center justify-between border-t border-[var(--line)] bg-[var(--topbar)] px-4 text-[12px] text-[var(--muted)]">
        <span className="flex items-center gap-1.5">
          <FileText className="size-3.5" aria-hidden />
          {tree
            ? `草稿 ${tree.drafts.length} · 章节 ${tree.volumes.reduce((sum, v) => sum + v.chapters.length, 0)}`
            : '加载中…'}
        </span>
        <span>
          {tree
            ? `${formatWordCount(
                tree.drafts.reduce((sum, d) => sum + d.wordCount, 0) +
                  tree.volumes.reduce(
                    (sum, v) => sum + v.chapters.reduce((inner, c) => inner + c.wordCount, 0),
                    0,
                  ),
              )} 字`
            : ''}
        </span>
      </footer>

      <TrashDrawer />
    </div>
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

/** 中央正文：M2 为只读预览，明确说明编辑器在 M3 开放。 */
function DocumentPreview() {
  const document = useWorkbenchStore((state) => state.document);
  const documentLoading = useWorkbenchStore((state) => state.documentLoading);
  const tree = useWorkbenchStore((state) => state.tree);
  const activeDocId = useWorkbenchStore((state) => state.activeDocId);
  const addDoc = useWorkbenchStore((state) => state.addDoc);

  const activeDoc = (() => {
    if (!tree || !activeDocId) return null;
    const draft = tree.drafts.find((doc) => doc.docId === activeDocId);
    if (draft) return { doc: draft, volumeTitle: '灵感与草稿箱' };
    for (const volume of tree.volumes) {
      const chapter = volume.chapters.find((doc) => doc.docId === activeDocId);
      if (chapter) return { doc: chapter, volumeTitle: volume.title };
    }
    return null;
  })();

  if (!tree) {
    return <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--muted)]">正在打开作品…</div>;
  }

  if (!activeDoc) {
    return (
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
    );
  }

  const paragraphs = (document?.docId === activeDoc.doc.docId ? document.content : '')
    .split('\n')
    .map((line) => line.trimEnd());

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center justify-between px-8 text-[12px] text-[var(--muted)]">
        <span className="truncate">{activeDoc.volumeTitle}</span>
        <span className="rounded bg-[var(--hover)] px-2 py-0.5">只读预览 · 编辑器将在 M3 开放</span>
      </div>      <div className="min-h-0 flex-1 overflow-y-auto px-8 pb-16">
        <div className="mx-auto w-full" style={{ maxWidth: 'var(--measure)' }}>
          <h1 className="mb-6 mt-4 font-serif text-[30px] font-medium leading-snug tracking-tight text-[var(--ink)]">
            {activeDoc.doc.title}
          </h1>
          {documentLoading && !document ? (
            <p className="text-[13px] text-[var(--muted)]">读取中…</p>
          ) : paragraphs.length === 0 || paragraphs.every((line) => line === '') ? (
            <p className="text-[13px] text-[var(--muted)]">本章还是空白。</p>
          ) : (
            <div
              className="font-editor text-[var(--editor-ink)]"
              style={{
                fontFamily: 'var(--editor-font)',
                fontSize: 'var(--font-size)',
                lineHeight: 'var(--line-height)',
              }}
            >
              {paragraphs.map((line, index) =>
                line === '' ? (
                  <p key={index} className="m-0 h-[var(--para-gap)]" aria-hidden />
                ) : (
                  <p key={index} className="m-0" style={{ textIndent: '2em', marginBottom: 'var(--para-gap)' }}>
                    {line}
                  </p>
                ),
              )}
            </div>
          )}
        </div>
      </div>
      <div className="shrink-0 border-t border-[var(--line)] px-8 py-3 text-[12px] text-[var(--muted)]">
        正文编辑与自动保存将在 M3 交付；当前可完成目录组织、导入与回收站管理。
      </div>
    </div>
  );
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
