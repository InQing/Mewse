import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/**
 * 右侧抽屉分组卡片（苹果骨相 · 克制圆润）：
 * - 抽屉底面保持微沉底色（`--bg`），分组名以安静的次级眉标置于卡片外上方；
 * - 同组控件收容于亮面微投影圆角卡片（`--card`）内，默认开启组内极细内缩分割线。
 */
export function DrawerSection({
  title,
  children,
  className,
  contentClassName,
  insetList = false,
}: {
  title: string;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
  insetList?: boolean;
}) {
  return (
    <section className={className}>
      <h3 className="m-0 mb-1.5 px-1.5 text-[11.5px] font-medium tracking-[0.02em] text-[var(--muted)]">
        {title}
      </h3>
      <div
        className={cn(
          'mewse-apple-card overflow-hidden',
          insetList ? 'mewse-apple-inset-list' : 'px-4 py-3.5',
          contentClassName,
        )}
      >
        {children}
      </div>
    </section>
  );
}

/** 抽屉卡片内的标准开关行：左标签、右统一苹果开关。 */
export function DrawerSwitchRow({
  label,
  checked,
  onToggle,
  className,
}: {
  label: string;
  checked: boolean;
  onToggle: () => void;
  className?: string;
}) {
  return (
    <div className={cn('flex items-center justify-between gap-3 px-4 py-3', className)}>
      <span className="text-[13px] font-normal text-[var(--ink)]">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={onToggle}
        className="mewse-apple-switch"
      >
        <span className="mewse-apple-switch-knob" />
      </button>
    </div>
  );
}
