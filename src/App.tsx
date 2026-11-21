import { useEffect } from 'react';

import { ModalHost } from '@/components/modals/modal-host';
import { Toaster } from '@/components/ui/toaster';
import { LibraryPage } from '@/pages/library-page';
import { BootErrorScreen, OnboardingPage } from '@/pages/onboarding-page';
import { useAppStore } from '@/stores';

/**
 * 应用根：视图路由（启动中 / 引导页 / 书架 / 启动失败）。
 *
 * M1 只包含引导与书架两条主路径；工作台路由将在 M2 接入。
 */
export default function App() {
  const route = useAppStore((state) => state.route);
  const bootError = useAppStore((state) => state.bootError);
  const boot = useAppStore((state) => state.boot);

  useEffect(() => {
    void boot();
  }, [boot]);

  if (route === 'booting') {
    return <BootSplash />;
  }

  if (route === 'error') {
    return <BootErrorScreen message={bootError ?? '未知错误'} />;
  }

  if (route === 'onboarding') {
    return (
      <>
        <OnboardingPage />
        <ModalHost />
        <Toaster />
      </>
    );
  }

  return (
    <>
      <LibraryPage />
      <ModalHost />
      <Toaster />
    </>
  );
}

/** 冷启动占位：只在极短时间内可见，避免白屏闪烁。 */
function BootSplash() {
  return (
    <div className="flex h-dvh items-center justify-center bg-[var(--bg)]">
      <div className="flex flex-col items-center gap-4">
        <span
          aria-hidden
          className="flex items-end justify-center gap-[3px] rounded-[7px_7px_8px_8px] bg-[var(--ink)] px-1 py-[5px] -rotate-[4deg]"
        >
          <span className="h-3 w-[3px] rounded-[3px] bg-[var(--paper)]" />
          <span className="h-[14px] w-[3px] rounded-[3px] bg-[var(--paper)]" />
          <span className="h-[9px] w-[3px] rounded-[3px] bg-[var(--paper)]" />
        </span>
        <p className="text-[12px] tracking-[0.2em] text-[var(--muted)]">正在打开书库…</p>
      </div>
    </div>
  );
}
