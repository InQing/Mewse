import { AlertTriangle, CheckCircle2, Info, X, XCircle } from 'lucide-react';

import { useUiStore, type ToastTone } from '@/stores';
import { cn } from '@/lib/utils';

const toneIcon: Record<ToastTone, typeof Info> = {
  info: Info,
  success: CheckCircle2,
  warning: AlertTriangle,
  danger: XCircle,
};

const toneColor: Record<ToastTone, string> = {
  info: 'text-[#b9c9b4]',
  success: 'text-[#b2c7a9]',
  warning: 'text-[#e6c07a]',
  danger: 'text-[#e3a49c]',
};

/**
 * 轻量 Toast：成功/提示 3.2s 自动消失，位于窗口底部居中。
 * 保存失败、删除等需要持续查看的反馈不走 Toast，而是内联或模态展示。
 */
export function Toaster() {
  const toasts = useUiStore((state) => state.toasts);
  const dismiss = useUiStore((state) => state.dismissToast);

  if (toasts.length === 0) return null;

  return (
    <div
      className="pointer-events-none fixed inset-x-0 bottom-12 z-[60] flex flex-col items-center gap-2"
      role="status"
      aria-live="polite"
    >
      {toasts.map((toast) => {
        const Icon = toneIcon[toast.tone];
        return (
          <div
            key={toast.id}
            className="pointer-events-auto flex max-w-[min(520px,calc(100vw-32px))] items-center gap-2.5 rounded-lg bg-[#344435] px-3 py-2.5 text-[13px] text-[#f4f6ef] shadow-[0_6px_24px_#0002] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1"
          >
            <Icon className={cn('size-4 shrink-0', toneColor[toast.tone])} aria-hidden />
            <span className="leading-snug">{toast.message}</span>
            <button
              type="button"
              onClick={() => dismiss(toast.id)}
              className="ml-1 rounded p-1 text-[#d4ddcf] transition-colors hover:text-white"
              aria-label="关闭提示"
            >
              <X className="size-3.5" />
            </button>
          </div>
        );
      })}
    </div>
  );
}
