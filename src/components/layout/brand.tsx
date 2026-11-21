import { cn } from '@/lib/utils';

/**
 * 应用标识：三笔竖线组成的小书脊符号 + Mewse 字样。
 * 与原型 `.brand-symbol` 的倾斜 -4° 造型保持一致。
 */
export function Brand({ className, size = 'md' }: { className?: string; size?: 'sm' | 'md' }) {
  const large = size === 'md';
  return (
    <span className={cn('inline-flex items-center gap-2.5', className)}>
      <span
        aria-hidden
        className={cn(
          'flex items-end justify-center gap-[3px] rounded-[7px_7px_8px_8px] bg-[var(--ink)]',
          '-rotate-[4deg]',
          large ? 'h-[23px] w-[24px] px-1 py-[5px]' : 'h-5 w-[21px] px-1 py-1',
        )}
      >
        <span className={cn('w-[3px] rounded-[3px] bg-[var(--paper)]', large ? 'h-3' : 'h-2.5')} />
        <span className={cn('w-[3px] rounded-[3px] bg-[var(--paper)]', large ? 'h-[14px]' : 'h-3')} />
        <span className={cn('w-[3px] rounded-[3px] bg-[var(--paper)]', large ? 'h-[9px]' : 'h-2')} />
      </span>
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
