import { ArrowRight, FileText, Lightbulb, Search, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { formatEditedAt } from '@/lib/format';
import { cn } from '@/lib/utils';
import { searchBook } from '@/services/ipc';
import { useAppStore, useUiStore } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useWorkbenchStore } from '@/stores/workbench';
import type { SearchMatch } from '@/types/ipc';

/**
 * 全书关键词检索浮层（需求 FR-4.7、UI 设计 §5.1）。
 *
 * - 合并当前内存未落盘修改（`dirtyOverrides`），严格剔除回收站内容；
 * - 支持 `↑` / `↓` 导航与 `Enter` 跳章定位高亮，`Esc` 关闭并安全归还编辑器焦点。
 */
export function GlobalSearchModal() {
  const open = useUiStore((state) => state.globalSearchOpen);
  const close = useUiStore((state) => state.closeGlobalSearch);
  const workspacePath = useAppStore((state) => state.workspace?.workspacePath);
  const bookId = useWorkbenchStore((state) => state.bookId);
  const openDocAtMatch = useWorkbenchStore((state) => state.openDocAtMatch);

  const [query, setQuery] = useState('');
  const [results, setResults] = useState<SearchMatch[]>([]);
  const [loading, setLoading] = useState(false);
  const [selectedIndex, setSelectedIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!open) {
      setQuery('');
      setResults([]);
      setSelectedIndex(0);
      return;
    }
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
  }, [open]);

  useEffect(() => {
    if (!open || !workspacePath || !bookId) return;
    const trimmed = query.trim();
    if (!trimmed) {
      setResults([]);
      setSelectedIndex(0);
      setLoading(false);
      return;
    }
    setLoading(true);
    let cancelled = false;
    const timer = window.setTimeout(() => {
      const overrides = useDocumentSessionStore.getState().getDirtyOverrides();
      void searchBook(workspacePath, bookId, trimmed, overrides)
        .then((hits) => {
          if (cancelled) return;
          setResults(hits);
          setSelectedIndex(0);
          setLoading(false);
        })
        .catch(() => {
          if (cancelled) return;
          setResults([]);
          setLoading(false);
        });
    }, 140);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [open, query, workspacePath, bookId]);

  const handleClose = () => {
    close();
    const editor = useDocumentSessionStore.getState().activeEditor;
    if (editor && !editor.isDestroyed) {
      editor.commands.focus();
    }
  };

  const handleSelect = async (match: SearchMatch) => {
    close();
    await openDocAtMatch(
      match.docId,
      match.firstParagraphIndex,
      match.firstUtf16Offset,
      match.matchUtf16Len,
    );
  };

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-start justify-center bg-[color-mix(in_srgb,var(--ink)_22%,transparent)] px-4 pt-16"
      role="presentation"
      onClick={handleClose}
    >
      <section
        role="dialog"
        aria-modal="true"
        aria-labelledby="global-search-title"
        onClick={(event) => event.stopPropagation()}
        className="flex w-[min(600px,100%)] flex-col overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow)]"
      >
        <div className="flex items-center gap-3 border-b border-[var(--line)] px-4 py-3">
          <Search className="size-4 shrink-0 text-[var(--muted)]" aria-hidden />
          <h2 id="global-search-title" className="visually-hidden">
            全书检索
          </h2>
          <input
            ref={inputRef}
            value={query}
            aria-label="全书检索关键词"
            placeholder="搜索全书章节、草稿或关键词…"
            autoComplete="off"
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'ArrowDown') {
                event.preventDefault();
                setSelectedIndex((prev) =>
                  results.length === 0 ? 0 : (prev + 1) % results.length,
                );
              } else if (event.key === 'ArrowUp') {
                event.preventDefault();
                setSelectedIndex((prev) =>
                  results.length === 0 ? 0 : (prev - 1 + results.length) % results.length,
                );
              } else if (event.key === 'Enter') {
                event.preventDefault();
                const target = results[selectedIndex];
                if (target) void handleSelect(target);
              } else if (event.key === 'Escape') {
                event.preventDefault();
                handleClose();
              }
            }}
            className="h-8 min-w-0 flex-1 bg-transparent text-[15px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none"
          />
          <kbd className="rounded border border-[var(--line)] bg-[var(--sidebar)] px-1.5 py-0.5 text-[11px] text-[var(--muted)]">
            Esc
          </kbd>
          <button
            type="button"
            onClick={handleClose}
            aria-label="关闭全书检索"
            className="flex size-7 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <X className="size-4" aria-hidden />
          </button>
        </div>

        <div className="max-h-[420px] min-h-[160px] overflow-y-auto p-2.5">
          {!query.trim() ? (
            <div className="py-12 text-center text-[13px] text-[var(--muted)]">
              输入关键词检索全部正文与灵感草稿
            </div>
          ) : loading ? (
            <div className="py-12 text-center text-[13px] text-[var(--muted)]">正在检索…</div>
          ) : results.length === 0 ? (
            <div className="py-12 text-center text-[13px] text-[var(--muted)]">
              没有找到匹配「{query.trim()}」的章节或草稿
            </div>
          ) : (
            <ul className="m-0 list-none space-y-1 p-0" role="listbox">
              {results.map((item, idx) => {
                const selected = idx === selectedIndex;
                return (
                  <li key={item.docId} role="option" aria-selected={selected}>
                    <button
                      type="button"
                      onMouseEnter={() => setSelectedIndex(idx)}
                      onClick={() => void handleSelect(item)}
                      className={cn(
                        'flex w-full items-start gap-3 rounded-lg px-3 py-2.5 text-left transition-colors',
                        selected ? 'bg-[var(--active)]' : 'hover:bg-[var(--hover)]',
                      )}
                    >
                      <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-md bg-[var(--sidebar)] text-[var(--muted)]">
                        {item.parentType === 'drafts' ? (
                          <Lightbulb className="size-4" aria-hidden />
                        ) : (
                          <FileText className="size-4" aria-hidden />
                        )}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="flex items-center justify-between gap-2">
                          <strong className="truncate text-[13.5px] font-medium text-[var(--ink)]">
                            {item.title}
                          </strong>
                          <span className="shrink-0 text-[11px] text-[var(--muted)]">
                            {item.locationLabel} · {item.matchCount} 处匹配
                          </span>
                        </span>
                        <span className="mt-1 block truncate text-[12px] text-[var(--muted)]">
                          {item.snippet.before}
                          {item.snippet.matched && (
                            <mark
                              className="rounded-sm px-0.5 text-[var(--ink)]"
                              style={{
                                background: 'color-mix(in srgb, var(--p-action) 26%, transparent)',
                              }}
                            >
                              {item.snippet.matched}
                            </mark>
                          )}
                          {item.snippet.after}
                        </span>
                        <span className="mt-1 block text-[11px] text-[var(--muted)] opacity-80">
                          {formatEditedAt(item.updatedAt)}
                        </span>
                      </span>
                      <ArrowRight
                        className="mt-2 size-3.5 shrink-0 text-[var(--muted)]"
                        aria-hidden
                      />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>

        <div className="flex items-center justify-between border-t border-[var(--line)] px-4 py-2 text-[11px] text-[var(--muted)]">
          <span>
            {results.length > 0 ? `${results.length} 个匹配文档` : '不包含回收站内文档'}
          </span>
          <span className="flex items-center gap-1.5">
            <kbd className="rounded border border-[var(--line)] bg-[var(--sidebar)] px-1 text-[10px]">
              ↑
            </kbd>
            <kbd className="rounded border border-[var(--line)] bg-[var(--sidebar)] px-1 text-[10px]">
              ↓
            </kbd>
            选择
            <kbd className="rounded border border-[var(--line)] bg-[var(--sidebar)] px-1 text-[10px]">
              ↵
            </kbd>
            打开
          </span>
        </div>
      </section>
    </div>
  );
}
