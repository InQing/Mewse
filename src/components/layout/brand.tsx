import { cn } from '@/lib/utils';

/**
 * 独立品牌图形：猫耳书页 M + 书脊弧线 + 缪斯四芒星。
 * 主轮廓取 `var(--ink)`，书脊弧线与灵感星芒取 `var(--p-action)`，自动适配六套护眼主题。
 */
export function BrandMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      xmlns="http://www.w3.org/2000/svg"
      className={cn('shrink-0', className)}
    >
      <path
        d="M 12 11.2 C 10.3 9.2 8.6 8.0 7.0 7.3 C 6.2 5.9 5.3 4.5 4.5 3.6 C 4.0 3.1 3.3 3.4 3.1 4.1 C 2.4 5.9 2.1 8.0 2.1 10.1 L 2.1 18.0 C 3.8 18.2 5.4 18.6 6.8 19.1 L 6.8 12.4 L 12 16.9 L 17.2 12.4 L 17.2 19.1 C 18.6 18.6 20.2 18.2 21.9 18.0 L 21.9 10.1 C 21.9 8.0 21.6 5.9 20.9 4.1 C 20.7 3.4 20.0 3.1 19.5 3.6 C 18.7 4.5 17.8 5.9 17.0 7.3 C 15.4 8.0 13.7 9.2 12 11.2 Z"
        fill="var(--ink)"
      />
      <path
        d="M 1.9 20.2 C 5.6 20.5 9.2 21.2 12 22.8 C 14.8 21.2 18.4 20.5 22.1 20.2"
        fill="none"
        stroke="var(--p-action)"
        strokeWidth="1.65"
        strokeLinecap="round"
      />
      <path
        d="M 12 1.9 Q 12.4 5.1 15.3 5.5 Q 12.4 5.9 12 9.1 Q 11.6 5.9 8.7 5.5 Q 11.6 5.1 12 1.9 Z"
        fill="var(--p-action)"
      />
    </svg>
  );
}

/**
 * 应用标识：流金折页猫耳 M 符号 + Mewse 喵织梦字样。
 * 与桌面应用图标 `scripts/mewse-icon.svg` 保持统一视觉语言。
 */
export function Brand({ className, size = 'md' }: { className?: string; size?: 'sm' | 'md' }) {
  const large = size === 'md';
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <BrandMark className={large ? 'size-6' : 'size-5'} />
      <span className="flex items-baseline gap-2">
        <span
          className={cn(
            'font-medium tracking-[-0.04em] text-[var(--ink)]',
            large ? 'text-[20px]' : 'text-[17px]',
          )}
        >
          Mewse
        </span>
        <span
          className={cn(
            'tracking-[0.14em] text-[var(--muted)]',
            large ? 'text-[12px]' : 'text-[11px]',
          )}
        >
          喵织梦
        </span>
      </span>
    </span>
  );
}
