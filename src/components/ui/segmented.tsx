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
  const hasDescriptions = options.some((opt) => Boolean(opt.description));

  if (!hasDescriptions) {
    return (
      <div
        role="radiogroup"
        aria-label={ariaLabel}
        className={cn('mewse-apple-seg-track grid gap-0.5', className)}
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
                'mewse-apple-seg-btn flex h-7 items-center justify-center px-2.5 text-[12.5px] whitespace-nowrap',
                disabled && 'cursor-not-allowed opacity-60',
              )}
            >
              <span>{option.label}</span>
            </button>
          );
        })}
      </div>
    );
  }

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
              'mewse-apple-card flex flex-col items-start gap-1 px-3 py-2.5 text-left',
              selected ? 'mewse-apple-card-highlight' : 'mewse-apple-card-interactive',
              disabled && 'cursor-not-allowed opacity-60',
            )}
          >
            <span className="flex w-full items-center justify-between gap-2">
              <span className="text-[13px] font-medium text-[var(--ink)]">{option.label}</span>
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
      className={cn('mewse-apple-switch', disabled && 'cursor-not-allowed opacity-60')}
    >
      <span className="mewse-apple-switch-knob" />
    </button>
  );
}
