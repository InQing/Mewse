import * as React from 'react';

import { cn } from '@/lib/utils';

/** 表单输入框：与模态内的字段风格统一，高度 42px。 */
const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type = 'text', ...props }, ref) => (
    <input
      ref={ref}
      type={type}
      className={cn(
        'h-[42px] w-full rounded-md border border-[var(--line-strong)] bg-[var(--card)] px-3 text-[13px] text-[var(--ink)]',
        'placeholder:text-[color-mix(in_srgb,var(--muted)_72%,transparent)]',
        'transition-colors hover:border-[color-mix(in_srgb,var(--p-action)_45%,var(--line-strong))]',
        'focus:border-[var(--p-action)] focus:outline-none focus:ring-[3px] focus:ring-[color-mix(in_srgb,var(--p-action)_14%,transparent)]',
        className,
      )}
      {...props}
    />
  ),
);
Input.displayName = 'Input';

const Textarea = React.forwardRef<
  HTMLTextAreaElement,
  React.TextareaHTMLAttributes<HTMLTextAreaElement>
>(({ className, rows = 3, ...props }, ref) => (
  <textarea
    ref={ref}
    rows={rows}
    className={cn(
      'w-full resize-y rounded-md border border-[var(--line-strong)] bg-[var(--card)] px-3 py-2.5 text-[13px] leading-relaxed text-[var(--ink)]',
      'placeholder:text-[color-mix(in_srgb,var(--muted)_72%,transparent)]',
      'transition-colors hover:border-[color-mix(in_srgb,var(--p-action)_45%,var(--line-strong))]',
      'focus:border-[var(--p-action)] focus:outline-none focus:ring-[3px] focus:ring-[color-mix(in_srgb,var(--p-action)_14%,transparent)]',
      className,
    )}
    {...props}
  />
));
Textarea.displayName = 'Textarea';

function FieldLabel({ className, ...props }: React.LabelHTMLAttributes<HTMLLabelElement>) {
  return (
    <label
      className={cn('mb-2 block text-[12px] text-[var(--muted)]', className)}
      {...props}
    />
  );
}

function FieldHint({ className, ...props }: React.HTMLAttributes<HTMLParagraphElement>) {
  return (
    <p className={cn('mt-1.5 text-[11.5px] leading-relaxed text-[var(--muted)]', className)} {...props} />
  );
}

export { FieldHint, FieldLabel, Input, Textarea };
