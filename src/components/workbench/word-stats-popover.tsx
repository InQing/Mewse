import { ChevronUp, X } from 'lucide-react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { formatWordCount } from '@/lib/format';
import { useUiStore } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useWorkbenchStore } from '@/stores/workbench';

/**
 * 底部状态栏字数展示与明细卡片（需求 FR-6.1、UI 设计 §5.5）。
 *
 * 严格遵循统计口径：
 * - 有效字数 = 汉字 + 标点 + 英文/数字可见字符（排除空白与独占行 `---`）
 * - 纯汉字（不含标点）
 * - 本章今日净增字数
 * - 全书总字数
 */
export function WordStatsPopover() {
  const popover = useUiStore((state) => state.popover);
  const setPopover = useUiStore((state) => state.setPopover);
  const activeDocId = useWorkbenchStore((state) => state.activeDocId);
  const tree = useWorkbenchStore((state) => state.tree);
  const session = useDocumentSessionStore((state) =>
    activeDocId ? state.sessions[activeDocId] : undefined,
  );

  const open = popover === 'word-stats';

  const treeTotalWords = tree
    ? tree.drafts.reduce((sum, d) => sum + d.wordCount, 0) +
      tree.volumes.reduce(
        (sum, v) => sum + v.chapters.reduce((inner, c) => inner + c.wordCount, 0),
        0,
      )
    : 0;

  const effectiveWords = session?.wordCount ?? 0;
  const cjkWords = session?.cjkCount ?? 0;
  const todayDelta = session?.todayDocDelta ?? 0;
  const bookTotalWords = session ? session.bookTotalWords : treeTotalWords;

  if (!activeDocId) {
    return (
      <span className="text-[12px] tabular-nums text-[var(--muted)]">
        全书 {formatWordCount(treeTotalWords)} 字
      </span>
    );
  }

  return (
    <Popover
      open={open}
      onOpenChange={(next) => setPopover(next ? 'word-stats' : 'none')}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-expanded={open}
          aria-label="查看本章字数明细"
          className="flex h-full items-center gap-1 rounded px-1.5 text-[12px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          <span>
            本章 <strong className="font-medium tabular-nums text-[var(--ink)]">{formatWordCount(effectiveWords)}</strong> 字
          </span>
          <ChevronUp className="size-3.5 opacity-75" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" side="top" className="w-[280px] p-4">
        <div className="mb-2 flex items-center justify-between">
          <h2 className="m-0 text-[15px] font-medium text-[var(--ink)]">本章字数</h2>
          <button
            type="button"
            onClick={() => setPopover('none')}
            aria-label="关闭字数明细"
            className="flex size-7 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>

        <div className="py-3">
          <strong className="block text-[32px] font-normal leading-none tracking-tight tabular-nums text-[var(--ink)]">
            {formatWordCount(effectiveWords)}
          </strong>
          <span className="mt-1.5 block text-[12px] text-[var(--muted)]">有效字数</span>
        </div>

        <dl className="m-0 text-[12px]">
          <div className="flex justify-between border-t border-[var(--line)] py-2.5">
            <dt className="text-[var(--muted)]">纯汉字（不含标点）</dt>
            <dd className="m-0 tabular-nums text-[var(--ink)]">{formatWordCount(cjkWords)}</dd>
          </div>
          <div className="flex justify-between border-t border-[var(--line)] py-2.5">
            <dt className="text-[var(--muted)]">本章今日净增</dt>
            <dd className="m-0 tabular-nums text-[var(--p-action)]">
              +{formatWordCount(todayDelta)}
            </dd>
          </div>
          <div className="flex justify-between border-t border-[var(--line)] py-2.5">
            <dt className="text-[var(--muted)]">全书总字数</dt>
            <dd className="m-0 tabular-nums text-[var(--ink)]">
              {formatWordCount(bookTotalWords)}
            </dd>
          </div>
        </dl>
      </PopoverContent>
    </Popover>
  );
}
