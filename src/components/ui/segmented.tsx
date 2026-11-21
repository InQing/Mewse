import { Check } from 'lucide-react';

import { cn } from '@/lib/utils';

/**
 * 分段选择器：用于封面预设、连载状态等少量互斥选项。
 * 基于原生 radiogroup 语义，保证键盘与读屏可用。
 */
interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  description?: string;
}

interface SegmentedProps<T extends string> {
  value: T;
  options: SegmentedOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
  'aria-label'?: string;
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  disabled,
  className,
  'aria-label': ariaLabel,
}: SegmentedProps<T>) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn('grid gap-2', className)}
      style={{ gridTemplateColumns: `repeat(${options.length}, minmax(0, 1fr))` }}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            disabled={disabled}
            onClick={() => onChange(option.value)}
            className={cn(
              'flex flex-col items-start gap-1 rounded-md border px-3 py-2.5 text-left transition-colors',
              selected
                ? 'border-[var(--p-action)] bg-[var(--active)]'
                : 'border-[var(--line)] bg-[var(--card)] hover:border-[var(--line-strong)]',
              disabled && 'cursor-not-allowed opacity-60',
            )}
          >
            <span className="flex w-full items-center justify-between gap-2">
              <span className="text-[13px] text-[var(--ink)]">{option.label}</span>
              {selected ? <Check className="size-3.5 text-[var(--p-action)]" aria-hidden /> : null}
            </span>
            {option.description ? (
              <span className="text-[11px] leading-snug text-[var(--muted)]">
                {option.description}
              </span>
            ) : null}
          </button>
        );
      })}
    </div>
  );
}

/** 开关：用于布尔型设置项（段首缩进、对话高亮等）。 */
interface SwitchProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  id?: string;
  'aria-label'?: string;
}

export function Switch({ checked, onCheckedChange, disabled, id, ...rest }: SwitchProps) {
  return (
    <button
      type="button"
      role="switch"
      id={id}
      aria-checked={checked}
      aria-label={rest['aria-label']}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        'relative inline-flex h-[22px] w-[38px] shrink-0 items-center rounded-full border transition-colors',
        checked
          ? 'border-[var(--p-action)] bg-[var(--p-action)]'
          : 'border-[var(--line-strong)] bg-[var(--sidebar)]',
        disabled && 'cursor-not-allowed opacity-60',
      )}
    >
      <span
        className={cn(
          'inline-block size-4 rounded-full bg-white shadow-sm transition-transform',
          checked ? 'translate-x-[19px]' : 'translate-x-[3px]',
        )}
      />
    </button>
  );
}
