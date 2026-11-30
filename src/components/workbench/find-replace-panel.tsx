import { CaseSensitive, ChevronDown, ChevronUp, Replace, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  replaceAllFindMatches,
  replaceCurrentFindMatch,
  scrollToMatch,
  updateFindHighlight,
} from '@/editor/extensions/findHighlight';
import { cn } from '@/lib/utils';
import { toast, useUiStore } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useWorkbenchStore } from '@/stores/workbench';

/**
 * 单章查找与替换浮层（需求 FR-4.6、UI 设计 §5.1）。
 *
 * - 快捷键：`Ctrl/Cmd + F` 查找、`Ctrl/Cmd + H` 查找并替换；
 * - 预填当前选区、区分大小写、上下跳转并居中滚屏；
 * - 全部替换支持单步 `Ctrl/Cmd + Z` 撤销，绝不破坏场景分割线 `---`；
 * - 关闭立即清空临时高亮装饰，不产生无效 Dirty，并安全归还编辑器焦点。
 */
export function FindReplacePanel() {
  const open = useUiStore((state) => state.findPanelOpen);
  const showReplace = useUiStore((state) => state.findShowReplace);
  const openFindPanel = useUiStore((state) => state.openFindPanel);
  const closeFindPanel = useUiStore((state) => state.closeFindPanel);
  const activeEditor = useDocumentSessionStore((state) => state.activeEditor);
  const focusMode = useWorkbenchStore((state) => state.focusMode);

  const [query, setQuery] = useState('');
  const [replacement, setReplacement] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [matchCount, setMatchCount] = useState(0);
  const [activeIndex, setActiveIndex] = useState(-1);

  const findInputRef = useRef<HTMLInputElement | null>(null);
  const replaceInputRef = useRef<HTMLInputElement | null>(null);

  // 唤起时自动读取单行非空选区并聚焦。
  useEffect(() => {
    if (!open) {
      if (activeEditor && !activeEditor.isDestroyed) {
        updateFindHighlight(activeEditor, { query: '', activeIndex: -1 });
      }
      return;
    }

    let initialQuery = query;
    if (activeEditor && !activeEditor.isDestroyed) {
      const { from, to } = activeEditor.state.selection;
      if (from < to) {
        const selected = activeEditor.state.doc.textBetween(from, to, '\n');
        if (selected && !selected.includes('\n') && selected.length <= 80) {
          initialQuery = selected;
          setQuery(selected);
        }
      }
      const nextState = updateFindHighlight(activeEditor, {
        query: initialQuery,
        caseSensitive,
        activeIndex: 0,
      });
      setMatchCount(nextState.matches.length);
      setActiveIndex(nextState.activeIndex);
      if (nextState.matches[0]) {
        scrollToMatch(activeEditor, nextState.matches[0]);
      }
    }

    const timer = window.setTimeout(() => {
      if (showReplace && initialQuery) {
        replaceInputRef.current?.focus();
      } else {
        findInputRef.current?.focus();
        findInputRef.current?.select();
      }
    }, 20);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, showReplace]);

  // 关键词或大小写变更时同步更新装饰层。
  const applyQuery = (nextQuery: string, nextCase: boolean) => {
    setQuery(nextQuery);
    setCaseSensitive(nextCase);
    if (!activeEditor || activeEditor.isDestroyed) return;
    const state = updateFindHighlight(activeEditor, {
      query: nextQuery,
      caseSensitive: nextCase,
      activeIndex: 0,
    });
    setMatchCount(state.matches.length);
    setActiveIndex(state.activeIndex);
    const first = state.matches[state.activeIndex];
    if (first) scrollToMatch(activeEditor, first);
  };

  const stepMatch = (delta: 1 | -1) => {
    if (!activeEditor || activeEditor.isDestroyed) return;
    if (!query) return;
    const current = updateFindHighlight(activeEditor, { query, caseSensitive });
    if (current.matches.length === 0) {
      setMatchCount(0);
      setActiveIndex(-1);
      return;
    }
    const base = current.activeIndex >= 0 ? current.activeIndex : 0;
    const nextIdx = (base + delta + current.matches.length) % current.matches.length;
    const updated = updateFindHighlight(activeEditor, { activeIndex: nextIdx });
    setMatchCount(updated.matches.length);
    setActiveIndex(updated.activeIndex);
    const target = updated.matches[updated.activeIndex];
    if (target) scrollToMatch(activeEditor, target);
  };

  const handleReplaceCurrent = () => {
    if (!activeEditor || activeEditor.isDestroyed) return;
    if (!query) {
      findInputRef.current?.focus();
      return;
    }
    const ok = replaceCurrentFindMatch(activeEditor, replacement);
    if (!ok) {
      toast('没有可替换的匹配项', 'info');
      return;
    }
    const updated = updateFindHighlight(activeEditor, { query, caseSensitive });
    setMatchCount(updated.matches.length);
    setActiveIndex(updated.activeIndex);
    const next = updated.matches[updated.activeIndex];
    if (next) scrollToMatch(activeEditor, next);
  };

  const handleReplaceAll = () => {
    if (!activeEditor || activeEditor.isDestroyed) return;
    if (!query) {
      findInputRef.current?.focus();
      return;
    }
    const count = replaceAllFindMatches(activeEditor, replacement);
    if (count === 0) {
      toast('没有可替换的匹配项', 'info');
      return;
    }
    const updated = updateFindHighlight(activeEditor, { query, caseSensitive, activeIndex: -1 });
    setMatchCount(updated.matches.length);
    setActiveIndex(updated.activeIndex);
    toast(`已替换 ${count} 处，可通过撤销恢复`, 'success');
  };

  const handleClose = () => {
    closeFindPanel();
    if (activeEditor && !activeEditor.isDestroyed) {
      updateFindHighlight(activeEditor, { query: '', activeIndex: -1 });
      activeEditor.commands.focus();
    }
  };

  if (!open) return null;

  return (
    <section
      aria-label="本章查找与替换"
      className={cn(
        'fixed right-7 z-30 w-[min(430px,calc(100vw-32px))] rounded-[10px] border border-[var(--line)] bg-[var(--card)] p-2.5 shadow-[var(--shadow)] transition-[top] duration-150',
        focusMode ? 'top-14' : 'top-[108px]',
      )}
    >
      <div className="flex items-center gap-1.5">
        <button
          type="button"
          onClick={() => openFindPanel(!showReplace)}
          title={showReplace ? '收起替换' : '展开替换'}
          aria-label={showReplace ? '收起替换' : '展开替换'}
          aria-expanded={showReplace}
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]',
            showReplace && 'bg-[var(--active)] text-[var(--ink)]',
          )}
        >
          <Replace className="size-3.5" aria-hidden />
        </button>

        <input
          ref={findInputRef}
          value={query}
          aria-label="在本章中查找"
          placeholder="在本章中查找"
          autoComplete="off"
          onChange={(event) => applyQuery(event.target.value, caseSensitive)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              stepMatch(event.shiftKey ? -1 : 1);
            } else if (event.key === 'Escape') {
              event.preventDefault();
              handleClose();
            }
          }}
          className="h-8 min-w-0 flex-1 rounded bg-transparent px-1.5 text-[13px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none"
        />

        <span className="shrink-0 px-1 text-[11px] tabular-nums text-[var(--muted)]">
          {matchCount > 0 ? `${activeIndex + 1} / ${matchCount}` : '0 / 0'}
        </span>

        <button
          type="button"
          onClick={() => applyQuery(query, !caseSensitive)}
          title="区分大小写"
          aria-label="区分大小写"
          aria-pressed={caseSensitive}
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded transition-colors',
            caseSensitive
              ? 'bg-[var(--active)] text-[var(--p-action)]'
              : 'text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
          )}
        >
          <CaseSensitive className="size-3.5" aria-hidden />
        </button>

        <button
          type="button"
          onClick={() => stepMatch(-1)}
          disabled={matchCount === 0}
          title="上一个匹配（Shift + Enter）"
          aria-label="上一个匹配"
          className="flex size-7 shrink-0 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)] disabled:opacity-40"
        >
          <ChevronUp className="size-3.5" aria-hidden />
        </button>

        <button
          type="button"
          onClick={() => stepMatch(1)}
          disabled={matchCount === 0}
          title="下一个匹配（Enter）"
          aria-label="下一个匹配"
          className="flex size-7 shrink-0 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)] disabled:opacity-40"
        >
          <ChevronDown className="size-3.5" aria-hidden />
        </button>

        <button
          type="button"
          onClick={handleClose}
          title="关闭查找（Esc）"
          aria-label="关闭查找"
          className="flex size-7 shrink-0 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>

      {showReplace && (
        <div className="mt-2 flex items-center gap-1.5 border-t border-[var(--line)] pt-2">
          <input
            ref={replaceInputRef}
            value={replacement}
            aria-label="替换为"
            placeholder="替换为"
            autoComplete="off"
            onChange={(event) => setReplacement(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault();
                handleReplaceCurrent();
              } else if (event.key === 'Escape') {
                event.preventDefault();
                handleClose();
              }
            }}
            className="h-8 min-w-0 flex-1 rounded bg-transparent px-2 text-[13px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none"
          />
          <Button
            size="sm"
            variant="secondary"
            disabled={matchCount === 0}
            onClick={handleReplaceCurrent}
          >
            替换
          </Button>
          <Button
            size="sm"
            variant="ghost"
            disabled={matchCount === 0}
            onClick={handleReplaceAll}
          >
            全部替换
          </Button>
        </div>
      )}
    </section>
  );
}
