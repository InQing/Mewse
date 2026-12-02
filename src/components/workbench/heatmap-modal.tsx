import {
  Check,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  Flame,
  Loader2,
  Sparkles,
  TrendingUp,
} from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';

import {
  Modal,
  ModalContent,
  ModalDescription,
  ModalHeader,
  ModalTitle,
} from '@/components/ui/modal';
import { formatWordCount } from '@/lib/format';
import { cn } from '@/lib/utils';
import { getHeatmap } from '@/services/ipc';
import { useAppStore } from '@/stores';
import type { HeatmapResult } from '@/types/ipc';
import { describeError } from '@/types/ipc';
import {
  buildYearGrid,
  describeHeatmapCell,
  HEATMAP_LEVEL_LEGEND,
  HEATMAP_LEVEL_VAR,
  monthLabels,
  recalcCurrentStreak,
  summarizeHeatmap,
} from '@/utils/heatmap';

/**
 * 每日码字热力图日历（需求 FR-6.4、功能设计 §6.2、UI 设计 §5.5）。
 *
 * - 年度热力图为主体，支持「书库汇总 / 单部作品」切换与年份切换；
 * - 摘要指标：连续创作、累计码字、当月与年度累计、最佳单日；
 * - 方格悬停显示具体日期与当日净增；展示口径负值归零由后端保证。
 */
export function HeatmapModal({
  bookId,
  bookTitle,
  onClose,
}: {
  bookId: string | null;
  bookTitle: string;
  onClose: () => void;
}) {
  const workspace = useAppStore((state) => state.workspace);
  const books = workspace?.books ?? [];
  const currentYear = new Date().getFullYear();

  const [scope, setScope] = useState<'workspace' | 'book'>(bookId ? 'book' : 'workspace');
  const [selectedBookId, setSelectedBookId] = useState<string | null>(bookId);
  const [year, setYear] = useState(currentYear);
  const [result, setResult] = useState<HeatmapResult | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (!workspace) return;
      try {
        const data = await getHeatmap(
          workspace.workspacePath,
          scope === 'book' ? selectedBookId : null,
          year,
        );
        if (!cancelled) {
          setResult(data);
          setError(null);
        }
      } catch (err) {
        if (!cancelled) setError(describeError(err));
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [workspace, scope, selectedBookId, year]);

  const grid = useMemo(() => (result ? buildYearGrid(result) : []), [result]);
  const months = useMemo(() => (result ? monthLabels(result) : []), [result]);
  const summary = useMemo(() => (result ? summarizeHeatmap(result) : null), [result]);
  const streak = useMemo(() => {
    if (!result) return 0;
    const today = new Date();
    return recalcCurrentStreak(result.days, todayKey(today));
  }, [result]);

  const selectedBook = books.find((book) => book.bookId === selectedBookId);
  const scopeLabel =
    scope === 'workspace' ? '全部作品汇总' : (selectedBook?.title ?? bookTitle ?? '这部作品');

  return (
    <Modal open onOpenChange={(next) => !next && onClose()}>
      <ModalContent size="lg" className="w-[min(980px,calc(100vw-48px))] max-w-[calc(100vw-48px)]">
        <ModalHeader>
          <ModalTitle>码字日历</ModalTitle>
          <ModalDescription>{scopeLabel}</ModalDescription>
        </ModalHeader>

        <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-md border border-[var(--line-strong)] p-0.5">
            {(
              [
                { value: 'workspace', label: '书库汇总' },
                { value: 'book', label: '单部作品' },
              ] as const
            ).map((option) => (
              <button
                key={option.value}
                type="button"
                aria-pressed={scope === option.value}
                onClick={() => setScope(option.value)}
                className={cn(
                  'h-7 rounded px-3 text-[12px] transition-colors',
                  scope === option.value
                    ? 'bg-[var(--active)] text-[var(--ink)]'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]',
                )}
              >
                {option.label}
              </button>
            ))}
          </div>

          <div className="flex items-center gap-2">
            {scope === 'book' ? (
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="选择作品"
                    className="inline-flex h-8 items-center gap-1.5 rounded-md border border-[var(--line-strong)] bg-[var(--card)] px-2.5 text-[12px] text-[var(--ink)] transition-colors hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-action)]"
                  >
                    <span className="max-w-[160px] truncate">
                      {books.find((b) => b.bookId === selectedBookId)?.title ?? '选择作品'}
                    </span>
                    <ChevronDown className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="z-[60] max-h-60 min-w-[180px] overflow-y-auto">
                  {books.map((book) => {
                    const selected = book.bookId === selectedBookId;
                    return (
                      <DropdownMenuItem
                        key={book.bookId}
                        onSelect={() => setSelectedBookId(book.bookId)}
                        className={cn('justify-between', selected && 'bg-[var(--active)] font-medium')}
                      >
                        <span className="truncate">{book.title}</span>
                        {selected ? (
                          <Check className="size-3.5 shrink-0 text-[var(--p-action)]" aria-hidden />
                        ) : null}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
            ) : null}

            <div className="flex items-center rounded-md border border-[var(--line-strong)]">
              <button
                type="button"
                aria-label="上一年"
                onClick={() => setYear((prev) => prev - 1)}
                className="flex size-8 items-center justify-center rounded-l-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
              >
                <ChevronLeft className="size-3.5" aria-hidden />
              </button>
              <span className="min-w-[52px] text-center text-[12px] tabular-nums text-[var(--ink)]">
                {year}
              </span>
              <button
                type="button"
                aria-label="下一年"
                disabled={year >= currentYear}
                onClick={() => setYear((prev) => Math.min(currentYear, prev + 1))}
                className="flex size-8 items-center justify-center rounded-r-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)] disabled:opacity-35"
              >
                <ChevronRight className="size-3.5" aria-hidden />
              </button>
            </div>
          </div>
        </div>

        {error ? (
          <p className="py-10 text-center text-[13px] text-[var(--danger)]">{error}</p>
        ) : !result || !summary ? (
          <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-[var(--muted)]">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            正在统计码字记录…
          </div>
        ) : (
          <>
            <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
              <MetricCard
                icon={<Flame className="size-3.5" aria-hidden />}
                label="连续创作"
                value={`${streak} 天`}
              />
              <MetricCard
                icon={<TrendingUp className="size-3.5" aria-hidden />}
                label="年度累计"
                value={`${formatWordCount(summary.totalWords)} 字`}
              />
              <MetricCard
                icon={<Sparkles className="size-3.5" aria-hidden />}
                label="当月累计"
                value={`${formatWordCount(summary.monthWords)} 字`}
              />
              <MetricCard
                icon={<Flame className="size-3.5" aria-hidden />}
                label="最佳单日"
                value={
                  summary.bestDay
                    ? `${formatWordCount(summary.bestDay.words)} 字`
                    : '暂无记录'
                }
              />
            </div>

            <div className="overflow-x-auto pb-1">
              <div className="relative w-max">
                {/*
                  月份刻度：与下方周列严格对齐。
                  左侧先留出星期标签的宽度（20px）+ 3px 竖排间距，
                  再按「每列 12px 格 + 3px 间距 = 15px」定位；超过 10 月的标签不再右溢。
                */}
                <div className="relative mb-1 h-4 text-[10px] text-[var(--muted)]">
                  <div className="relative" style={{ marginLeft: '23px' }}>
                    {months.map((month) => (
                      <span
                        key={month.label}
                        className="absolute top-0 whitespace-nowrap"
                        style={{ left: `${month.weekIndex * 15}px` }}
                      >
                        {month.label}
                      </span>
                    ))}
                  </div>
                </div>
                <div className="flex gap-[3px]">
                  <div className="flex w-5 shrink-0 flex-col gap-[3px] text-[10px] leading-none text-[var(--muted)]">
                    {['一', '二', '三', '四', '五', '六', '日'].map((label, index) => (
                      <span
                        key={label}
                        className="flex h-[12px] items-center"
                        style={{ visibility: index % 2 === 0 ? 'visible' : 'hidden' }}
                      >
                        {label}
                      </span>
                    ))}
                  </div>
                  {grid.map((week, weekIndex) => (
                    <div key={weekIndex} className="flex flex-col gap-[3px]">
                      {week.map((cell, dayIndex) =>
                        cell ? (
                          <div
                            key={`${weekIndex}-${dayIndex}`}
                            title={describeHeatmapCell(cell)}
                            aria-label={describeHeatmapCell(cell)}
                            className={cn(
                              'size-[12px] rounded-[2px] transition-transform duration-100 hover:scale-[1.25]',
                              !cell.inYear && 'opacity-30',
                            )}
                            style={{ background: HEATMAP_LEVEL_VAR[cell.level] ?? HEATMAP_LEVEL_VAR[0] }}
                          />
                        ) : (
                          <div key={`${weekIndex}-${dayIndex}`} className="size-[12px]" />
                        ),
                      )}
                    </div>
                  ))}
                </div>
              </div>
            </div>

            <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-[var(--line)] pt-4 text-[11px] text-[var(--muted)]">
              <span>
                活跃 {summary.activeDays} 天 · 最长连续 {summary.longestStreak} 天
              </span>
              <span className="flex items-center gap-1.5">
                少
                {HEATMAP_LEVEL_LEGEND.map((item) => (
                  <span
                    key={item.level}
                    title={item.label}
                    className="size-[12px] rounded-[2px]"
                    style={{ background: HEATMAP_LEVEL_VAR[item.level] }}
                  />
                ))}
                多
              </span>
            </div>
          </>
        )}
      </ModalContent>
    </Modal>
  );
}

function MetricCard({
  icon,
  label,
  value,
}: {
  icon: React.ReactNode;
  label: string;
  value: string;
}) {
  return (
    <div className="rounded-lg border border-[var(--line)] bg-[var(--sidebar)] px-3.5 py-3">
      <span className="flex items-center gap-1.5 text-[11px] text-[var(--muted)]">
        {icon}
        {label}
      </span>
      <strong className="mt-1.5 block text-[18px] font-normal tabular-nums text-[var(--ink)]">
        {value}
      </strong>
    </div>
  );
}

function todayKey(date: Date): string {
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}
