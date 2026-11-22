import * as React from 'react';

import { cn } from '@/lib/utils';

/**
 * 表单输入框：与模态内的字段风格统一，高度 42px。
 *
 * 默认关闭自动填充与拼写检查：本应用没有账号密码与地址类表单，
 * 浏览器级的候选浮层只会遮挡界面。Windows 下 WebView2 的候选框
 * 还需由 `tauri.conf.json` 的 `generalAutofillEnabled: false` 关闭。
 */
const Input = React.forwardRef<HTMLInputElement, React.InputHTMLAttributes<HTMLInputElement>>(
  ({ className, type = 'text', autoComplete = 'off', spellCheck = false, ...props }, ref) => (
    <input
      ref={ref}
      type={type}
      autoComplete={autoComplete}
      spellCheck={spellCheck}
      className={cn(
        'h-[42px] w-full rounded-md border border-[var(--line-strong)] bg-[var(--card)] px-3 text-[13px] text-[var(--ink)]',
        'placeholder:text-[var(--muted)]',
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
>(({ className, rows = 3, autoComplete = 'off', spellCheck = false, ...props }, ref) => (
  <textarea
    ref={ref}
    rows={rows}
    autoComplete={autoComplete}
    spellCheck={spellCheck}
    className={cn(
      'w-full resize-y rounded-md border border-[var(--line-strong)] bg-[var(--card)] px-3 py-2.5 text-[13px] leading-relaxed text-[var(--ink)]',
      'placeholder:text-[var(--muted)]',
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

export { FieldLabel, Input, Textarea };
