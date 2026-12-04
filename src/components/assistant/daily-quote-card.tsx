import { ChevronRight, Quote } from 'lucide-react';

import { useAssistantStore } from '@/stores/assistant';

/**
 * 书架首页「每日一句」（V2-S3-FR-3.1 ~ FR-3.3）：
 * - 从「锦囊妙计 → 句子」全员按自然日随机抽取 1 条；
 * - 全清空后严格返回 null（零占位隐藏）；
 * - 点击直达「锦囊 → 锦囊妙计（句子）」视图。
 */
export function DailyQuoteCard() {
  const dailyQuote = useAssistantStore((s) => s.dailyQuote);
  const openFromDailyQuote = useAssistantStore((s) => s.openFromDailyQuote);

  const entry = dailyQuote?.entry ?? null;
  if (!entry) return null;

  return (
    <button
      type="button"
      data-daily-quote="true"
      onClick={() => openFromDailyQuote(entry.id)}
      title="点击打开锦囊妙计句子库"
      className="mewse-daily-quote group mt-8 mb-11 flex w-fit max-w-full items-stretch gap-2.5 rounded-[var(--r-md)] border py-2 pl-1.5 pr-2.5 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-action)] md:max-w-[568px]"
    >
      <span
        aria-hidden
        className="mewse-daily-quote-bar my-0.5 w-[2px] shrink-0 rounded-full transition-colors"
      />
      <Quote
        className="mt-1 size-3.5 shrink-0 text-[var(--p-action)] opacity-75 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100"
        aria-hidden
      />
      <div className="min-w-0 flex-1">
        <p className="m-0 font-serif text-[14.5px] leading-relaxed text-[var(--ink)]">
          {entry.content}
        </p>
        {entry.source.trim().length > 0 ? (
          <p className="mb-0 mt-1 text-[12px] text-[var(--muted)]">—— {entry.source}</p>
        ) : null}
      </div>
      <span className="mt-0.5 inline-flex shrink-0 items-center gap-0.5 self-start text-[12px] text-[var(--muted)] opacity-0 transition-opacity group-hover:opacity-100 group-focus-visible:opacity-100">
        <span>句子库</span>
        <ChevronRight className="size-3.5" aria-hidden />
      </span>
    </button>
  );
}
