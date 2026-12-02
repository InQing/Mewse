import type { ReactNode } from 'react';

import { cn } from '@/lib/utils';

/**
 * 右侧抽屉分组卡片：以「主色竖条 + 次级眉标」区隔分类主题，
 * 下方用微沉底色圆角卡片包裹同组控件，与具体设置项拉开清晰主次。
 */
export function DrawerSection({
  title,
  children,
  className,
  contentClassName,
}: {
  title: string;
  children: ReactNode;
  className?: string;
  contentClassName?: string;
}) {
  return (
    <section className={className}>
      <div className="mb-2 flex items-center gap-2 px-0.5">
        <span className="h-3 w-[3px] shrink-0 rounded-full bg-[var(--p-action)]" aria-hidden />
        <h3 className="m-0 text-[12px] font-semibold tracking-[0.04em] text-[var(--muted)]">
          {title}
        </h3>
      </div>
      <div
        className={cn(
          'rounded-xl border border-[var(--line)] bg-[var(--bg)] px-3.5 py-3',
          contentClassName,
        )}
      >
        {children}
      </div>
    </section>
  );
}

/** 抽屉卡片内的标准开关行：常规字重正文，避免与上方分类眉标混淆。 */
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
    <div className={cn('flex items-center justify-between py-3', className)}>
      <span className="text-[13px] font-normal text-[var(--ink)]">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={onToggle}
        className={cn(
          'relative inline-flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors',
          checked ? 'bg-[var(--p-action)]' : 'bg-[var(--line-strong)]',
        )}
      >
        <span
          className={cn(
            'block size-5 rounded-full bg-[var(--card)] shadow-sm transition-transform',
            checked ? 'translate-x-4' : 'translate-x-0',
          )}
        />
      </button>
    </div>
  );
}
