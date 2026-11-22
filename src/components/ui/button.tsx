import { Slot } from '@radix-ui/react-slot';
import { cva, type VariantProps } from 'class-variance-authority';
import * as React from 'react';

import { cn } from '@/lib/utils';

/**
 * 按钮体系：主按钮（鼠尾草绿实底）、次按钮（纸张卡片描边）、轻量文本按钮、危险按钮。
 * 高度与圆角与原型保持一致，触控目标不小于 36px。
 */
const buttonVariants = cva(
  'inline-flex items-center justify-center gap-2 whitespace-nowrap rounded-md text-[13px] font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-action)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)] disabled:pointer-events-none disabled:cursor-not-allowed disabled:opacity-40',
  {
    variants: {
      variant: {
        // 用显式 style 变量而非 bg-[var(--x)]，避免 Tailwind 对含逗号的 color-mix 值解析失败。
        primary: 'text-[var(--p-action-ink)]',
        // Tailwind v4 无法从 `var()` 推断 `border-[...]` 是颜色还是宽度，
        // 必须用 `border-color-` 显式指明，否则整个类不会被生成。
        secondary: 'border border-[var(--line-strong)] bg-[var(--card)] text-[var(--ink)] hover:bg-[var(--hover)]',
        ghost: 'text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
        text: 'px-0 text-[var(--muted)] hover:text-[var(--ink)]',
        danger: 'text-white',
        dangerOutline: 'border border-[var(--danger)] bg-transparent text-[var(--danger)] hover:bg-[var(--hover)]',
      },
      size: {
        default: 'h-10 px-4',
        sm: 'h-8 px-3 text-[12px]',
        lg: 'h-11 px-5',
        icon: 'size-9',
      },
    },
    defaultVariants: {
      variant: 'secondary',
      size: 'default',
    },
  },
);

/**
 * 实底按钮的常态与 hover 背景需要按主题色计算，统一用内联样式注入。
 *
 * 依据（实测）：`bg-[var(--p-action)]` 这类单值任意色是有效的，但含逗号的
 * `bg-[color-mix(in_srgb,...)]` 工具类不会被正确生成（计算背景为透明）。
 * 为让常态与 hover 使用同一套表达式，二者都走内联样式。
 */
const SOLID_BACKGROUND: Partial<Record<NonNullable<VariantProps<typeof buttonVariants>['variant']>, string>> = {
  primary: 'var(--p-action)',
  danger: 'var(--danger)',
};

const SOLID_HOVER: Partial<Record<NonNullable<VariantProps<typeof buttonVariants>['variant']>, string>> = {
  primary: 'color-mix(in srgb, var(--p-action) 86%, var(--ink))',
  danger: 'color-mix(in srgb, var(--danger) 86%, black)',
};

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {
  asChild?: boolean;
}

const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, asChild = false, type, style, onMouseEnter, onMouseLeave, ...props }, ref) => {
    const Comp = asChild ? Slot : 'button';
    const solid = variant === 'primary' || variant === 'danger';
    const [hovered, setHovered] = React.useState(false);

    return (
      <Comp
        ref={ref}
        type={asChild ? type : (type ?? 'button')}
        className={cn(buttonVariants({ variant, size }), className)}
        style={
          solid
            ? {
                ...style,
                backgroundColor:
                  hovered && variant
                    ? SOLID_HOVER[variant]
                    : variant
                      ? SOLID_BACKGROUND[variant]
                      : undefined,
                
              }
            : style
        }
        onMouseEnter={(event) => {
          setHovered(true);
          onMouseEnter?.(event);
        }}
        onMouseLeave={(event) => {
          setHovered(false);
          onMouseLeave?.(event);
        }}
        {...props}
      />
    );
  },
);
Button.displayName = 'Button';

export { Button, buttonVariants };
