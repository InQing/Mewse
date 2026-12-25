import { Activity, Ban, ChevronRight, RotateCcw, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { cn } from '@/lib/utils';
import { dispatchPanelAction } from '@/services/ipc';
import { toast } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useJournalStore } from '@/stores/journal';
import { useWorkbenchStore } from '@/stores/workbench';
import type { CheckScope, CheckTextOverride } from '@/types/ipc';

/**
 * 手账「体检」页签（V2-S2-FR-7.1 / 7.2）：
 *
 * - 节奏体感：对话占比、平均/最长段长、超长段落一键定位；
 * - 章节字数波动：极轻量柱状图，点击可跨章切换；
 * - 个人高频用词：自动剔除虚词与本书设定专名，支持「忽略此词」作品级持久化，
 *   点击词语即联动正文统一高亮并支持逐处复核。
 *
 * 全部统计在 Rust 内核完成，本组件仅负责渲染与少量交互；
 * 正文高亮通过 `useJournalStore.activeCheckWord` 驱动编辑器装饰层，绝不改动 `.txt`。
 */

/** 构造尚未落盘的内存正文覆盖项（仅包含已打开且存在未保存修改的章节）。 */
export function buildCheckOverrides(): CheckTextOverride[] {
  const sessions = useDocumentSessionStore.getState().sessions;
  const overrides: CheckTextOverride[] = [];
  for (const [docId, session] of Object.entries(sessions)) {
    if (!session) continue;
    overrides.push({ docId, content: session.content ?? '' });
  }
  return overrides;
}

export function CheckTab() {
  const checkScope = useJournalStore((s) => s.checkScope);
  const checkReport = useJournalStore((s) => s.checkReport);
  const activeCheckWord = useJournalStore((s) => s.activeCheckWord);
  const setCheckScope = useJournalStore((s) => s.setCheckScope);
  const refreshCheckReport = useJournalStore((s) => s.refreshCheckReport);
  const setActiveCheckWord = useJournalStore((s) => s.setActiveCheckWord);
  const ignoreCheckWord = useJournalStore((s) => s.ignoreCheckWord);
  const restoreCheckWord = useJournalStore((s) => s.restoreCheckWord);
  const ignoredWords = useJournalStore(
    useShallow((s) => s.data?.checkPrefs.ignoredWords ?? []),
  );
  /** 忽略/恢复词后递增，触发报告重新统计。 */
  const [prefsTick, setPrefsTick] = useState(0);

  const activeDocId = useWorkbenchStore((s) => s.activeDocId);
  const openDocAtMatch = useWorkbenchStore((s) => s.openDocAtMatch);
  const setActiveDoc = useWorkbenchStore((s) => s.setActiveDoc);

  const [refreshing, setRefreshing] = useState(false);
  const requestSeq = useRef(0);

  // 切章、切范围或进入页签时静默刷新；用序号防止乱序响应覆盖新结果。
  useEffect(() => {
    const seq = requestSeq.current + 1;
    requestSeq.current = seq;
    setRefreshing(true);
    void refreshCheckReport(activeDocId, buildCheckOverrides()).finally(() => {
      if (requestSeq.current === seq) setRefreshing(false);
    });
  }, [activeDocId, checkScope, refreshCheckReport, prefsTick]);

  const metrics = checkReport?.metrics;
  const scopeDocCount = checkReport?.docCount ?? 0;
  const maxTrend = useMemo(
    () => Math.max(1, ...(checkReport?.trend ?? []).map((p) => p.wordCount)),
    [checkReport],
  );
  /** 面板较窄，仅保留最近 8 章并将标签改为纯序号，避免文字挤压重叠。 */
  const trendPoints = useMemo(() => (checkReport?.trend ?? []).slice(-8), [checkReport]);

  const jumpToLongParagraph = async (paragraphIndex: number) => {
    if (!activeDocId) return;
    if (useJournalStore.getState().isStandaloneWindow) {
      await dispatchPanelAction(
        {
          type: 'open-doc-match',
          docId: activeDocId,
          paragraphIndex,
          utf16Offset: 0,
          utf16Len: 0,
        },
        true,
      );
      return;
    }
    await openDocAtMatch(activeDocId, paragraphIndex, 0, 0);
  };

  const openTrendChapter = async (docId: string) => {
    if (useJournalStore.getState().isStandaloneWindow) {
      await dispatchPanelAction({ type: 'open-doc', docId }, true);
      return;
    }
    await setActiveDoc(docId);
  };

  const pickWord = (word: string) => {
    setActiveCheckWord(activeCheckWord === word ? null : word);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-0.5">
      {/* 统计范围切换 */}
      <div
        role="tablist"
        aria-label="体检范围"
        className="inline-flex w-fit items-center gap-0.5 rounded-[var(--r-sm)] bg-[var(--hover)] p-0.5"
      >
        {(
          [
            { id: 'chapter' as CheckScope, label: '本章' },
            { id: 'book' as CheckScope, label: '全书' },
          ] satisfies Array<{ id: CheckScope; label: string }>
        ).map((item) => (
          <button
            key={item.id}
            type="button"
            role="tab"
            aria-selected={checkScope === item.id}
            data-check-scope={item.id}
            onClick={() => setCheckScope(item.id)}
            className={cn(
              'h-6 rounded-[3px] px-2.5 text-[12px] transition-colors',
              checkScope === item.id
                ? 'bg-[var(--paper)] font-medium text-[var(--ink)] shadow-xs'
                : 'text-[var(--muted)] hover:text-[var(--ink)]',
            )}
          >
            {item.label}
            {item.id === 'book' && scopeDocCount > 0 ? ` ${scopeDocCount} 章` : ''}
          </button>
        ))}
        {refreshing ? (
          <span className="px-1.5 text-[11px] text-[var(--muted)]/80" aria-live="polite">
            统计中…
          </span>
        ) : null}
      </div>

      {/* 三大节奏指标 */}
      <div className="grid grid-cols-3 gap-2" data-check-metrics>
        <MetricCard value={`${metrics?.dialoguePercent ?? 0}%`} label="对话占比" />
        <MetricCard value={`${metrics?.averageParagraphLength ?? 0}字`} label="平均段长" />
        <MetricCard value={`${metrics?.maxParagraphLength ?? 0}字`} label="最长段落" />
      </div>

      {/* 近期章节字数波动 */}
      <section className="rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--paper)] p-3">
        <h3 className="mb-2 text-[12px] font-medium text-[var(--muted)]">近期章节字数波动</h3>
        {trendPoints.length > 0 ? (
          <div className="flex gap-1" data-check-trend>
            {trendPoints.map((point) => {
              const height = Math.max(8, Math.round((point.wordCount / maxTrend) * 100));
              return (
                <button
                  key={point.docId}
                  type="button"
                  title={`${point.title}：${point.wordCount} 字`}
                  aria-label={`${point.title} ${point.wordCount} 字`}
                  onClick={() => void openTrendChapter(point.docId)}
                  className="group flex h-[76px] min-w-0 flex-1 items-end justify-center"
                >
                  <span
                    className={cn(
                      'w-full max-w-7 rounded-t-[2px] transition-colors',
                      point.active
                        ? 'bg-[var(--p-action)]'
                        : 'bg-[var(--line-strong)] group-hover:bg-[var(--p-action)]/60',
                    )}
                    style={{ height: `${height}%` }}
                  />
                </button>
              );
            })}
          </div>
        ) : (
          <EmptyHint text="暂无可统计的章节" />
        )}
        {trendPoints.length > 0 ? (
          <div className="mt-1 flex gap-1">
            {trendPoints.map((point) => (
              <span
                key={`label-${point.docId}`}
                title={point.title}
                className={cn(
                  'min-w-0 flex-1 truncate text-center text-[9px] leading-tight',
                  point.active ? 'font-medium text-[var(--p-action)]' : 'text-[var(--muted)]',
                )}
              >
                {point.shortLabel.replace(/^\d+\//, '')}
              </span>
            ))}
          </div>
        ) : null}
      </section>

      {/* 超长段落定位 */}
      {metrics && metrics.longParagraphs.length > 0 ? (
        <section className="rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--paper)] p-3">
          <h3 className="mb-2 text-[12px] font-medium text-[var(--muted)]">
            超长段落定位（≥100字）
          </h3>
          <div className="space-y-1">
            {metrics.longParagraphs.slice(0, 8).map((item) => (
              <button
                key={`${item.paragraphIndex}-${item.length}`}
                type="button"
                onClick={() => void jumpToLongParagraph(item.paragraphIndex)}
                className="flex w-full items-center gap-2 rounded-[var(--r-sm)] px-1.5 py-1 text-left transition-colors hover:bg-[var(--hover)]"
              >
                <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--ink)]">
                  {item.preview}…
                </span>
                <span className="shrink-0 text-[11px] text-[var(--muted)]">{item.length}字</span>
                <ChevronRight className="size-3 shrink-0 text-[var(--muted)]/70" aria-hidden />
              </button>
            ))}
          </div>
        </section>
      ) : null}

      {/* 个人高频用词 */}
      <section className="rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--paper)] p-3">
        <h3 className="mb-2 flex items-center gap-1.5 text-[12px] font-medium text-[var(--muted)]">
          <Activity className="size-3.5" aria-hidden />
          <span>个人高频用词（已排除专名）</span>
        </h3>

        {checkReport && checkReport.phrases.length > 0 ? (
          <div className="flex flex-wrap gap-1.5" data-check-words>
            {checkReport.phrases.map((phrase) => {
              const active = activeCheckWord === phrase.word;
              return (
                <div
                  key={phrase.word}
                  className={cn(
                    'group inline-flex shrink-0 items-center gap-1 rounded-full border px-2 py-0.5 transition-colors',
                    active
                      ? 'border-[var(--p-action)] bg-[var(--tag-bg)] text-[var(--tag-ink)]'
                      : 'border-[var(--line)] bg-[var(--card)] text-[var(--ink)] hover:border-[var(--p-action)]',
                  )}
                >
                  <button
                    type="button"
                    data-check-word={phrase.word}
                    onClick={() => pickWord(phrase.word)}
                    className="whitespace-nowrap text-[12px]"
                  >
                    {phrase.word}
                    <span className="ml-1 text-[10.5px] text-[var(--muted)]">
                      {phrase.count}
                    </span>
                  </button>
                  <button
                    type="button"
                    title="忽略此词"
                    aria-label={`忽略 ${phrase.word}`}
                    data-check-ignore={phrase.word}
                    onClick={() => {
                      void ignoreCheckWord(phrase.word).finally(() =>
                        setPrefsTick((v) => v + 1),
                      );
                      toast(`已忽略「${phrase.word}」`, 'info');
                    }}
                    className="flex size-3.5 shrink-0 items-center justify-center rounded-full text-[var(--muted)]/70 transition-colors hover:text-[var(--danger)]"
                  >
                    <Ban className="size-3" aria-hidden />
                  </button>
                </div>
              );
            })}
          </div>
        ) : (
          <EmptyHint text={refreshing ? '正在统计…' : '暂无明显高频重复词'} />
        )}

        {ignoredWords.length > 0 ? (
          <div className="mt-2.5 flex flex-wrap items-center gap-1.5 border-t border-dashed border-[var(--line)] pt-2">
            <span className="text-[11px] text-[var(--muted)]">已忽略</span>
            {ignoredWords.map((word) => (
              <button
                key={word}
                type="button"
                title="点击恢复统计"
                data-check-restore={word}
                onClick={() =>
                  void restoreCheckWord(word).finally(() => setPrefsTick((v) => v + 1))
                }
                className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--card)] px-2 py-0.5 text-[11px] text-[var(--muted)] transition-colors hover:text-[var(--ink)]"
              >
                <span>{word}</span>
                <RotateCcw className="size-2.5" aria-hidden />
              </button>
            ))}
          </div>
        ) : null}
      </section>

      {/* 高频词正文定位条 */}
      {activeCheckWord ? (
        <div
          data-check-active-word={activeCheckWord}
          className="flex items-center justify-between gap-2 rounded-[var(--r-sm)] border border-[var(--p-action)]/40 bg-[var(--tag-bg)] px-2.5 py-1.5"
        >
          <span className="min-w-0 truncate text-[11.5px] text-[var(--tag-ink)]">
            正文已高亮「{activeCheckWord}」
          </span>
          <button
            type="button"
            aria-label="清除正文高亮"
            onClick={() => setActiveCheckWord(null)}
            className="flex size-4 shrink-0 items-center justify-center rounded-full text-[var(--tag-ink)]/80 hover:text-[var(--tag-ink)]"
          >
            <X className="size-3" aria-hidden />
          </button>
        </div>
      ) : null}
    </div>
  );
}

function MetricCard({ value, label }: { value: string; label: string }) {
  return (
    <div
      data-check-metric
      className="flex flex-col items-center gap-0.5 rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--paper)] py-2"
    >
      <span className="font-serif text-[17px] font-semibold leading-none text-[var(--ink)]">
        {value}
      </span>
      <span className="text-[11px] text-[var(--muted)]">{label}</span>
    </div>
  );
}

function EmptyHint({ text }: { text: string }) {
  return (
    <div className="rounded-[var(--r-sm)] border border-dashed border-[var(--line)] px-3 py-4 text-center text-[11.5px] text-[var(--muted)]">
      {text}
    </div>
  );
}
