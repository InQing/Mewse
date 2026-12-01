import { useEffect, useState } from 'react';

import type { EntityDictionaryItem } from '@/stores/studio';

export interface EntityHoverState {
  info: EntityDictionaryItem;
  rect: { left: number; top: number; bottom: number };
}

/**
 * 正文词条轻悬停速览浮卡（V2-FR-5.1）：
 * 展示词条/人物名称、分类/定位徽章、别名与摘要，并支持一键跳转设定台详情。
 */
export function EntityHoverCard({
  hover,
  onMouseEnter,
  onMouseLeave,
  onOpenDetail,
}: {
  hover: EntityHoverState | null;
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onOpenDetail: (info: EntityDictionaryItem) => void;
}) {
  const [pos, setPos] = useState<{ left: number; top: number }>({ left: 12, top: 12 });

  useEffect(() => {
    if (!hover || typeof window === 'undefined') return;
    const cardW = 288;
    const estH = 152;
    const left = Math.max(12, Math.min(hover.rect.left, window.innerWidth - cardW - 12));
    const top =
      hover.rect.bottom + estH > window.innerHeight
        ? Math.max(12, hover.rect.top - estH - 8)
        : hover.rect.bottom + 8;
    setPos({ left, top });
  }, [hover]);

  if (!hover) return null;

  const { info } = hover;

  return (
    <div
      role="tooltip"
      onMouseEnter={onMouseEnter}
      onMouseLeave={onMouseLeave}
      style={{ left: pos.left, top: pos.top }}
      className="mewse-popover-enter fixed z-50 w-[288px] rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[var(--card)] p-3 text-[var(--ink)] shadow-[var(--shadow-card)]"
    >
      <div className="mb-1.5 flex items-center justify-between gap-2">
        <span className="truncate font-serif text-[14px] font-semibold">{info.title}</span>
        <span className="shrink-0 rounded bg-[var(--tag-bg)] px-1.5 py-0.5 text-[11px] text-[var(--tag-ink)]">
          {info.badge}
        </span>
      </div>
      {info.aliases.length > 0 ? (
        <div className="mb-1.5 truncate text-[11px] text-[var(--muted)]">
          别名：{info.aliases.join('、')}
        </div>
      ) : null}
      <p className="m-0 mb-2.5 line-clamp-3 text-[12px] leading-relaxed text-[var(--muted)]">
        {info.summary}
      </p>
      <div className="flex justify-end">
        <button
          type="button"
          onClick={() => onOpenDetail(info)}
          className="rounded-[var(--r-sm)] bg-[var(--p-action)] px-2.5 py-1 text-[11px] font-medium text-[var(--p-action-ink)] transition-opacity hover:opacity-90"
        >
          在设定台查看详情
        </button>
      </div>
    </div>
  );
}
