import { useEffect } from 'react';

import { ModalHost } from '@/components/modals/modal-host';
import { Toaster } from '@/components/ui/toaster';
import { LibraryPage } from '@/pages/library-page';
import { BootErrorScreen, OnboardingPage } from '@/pages/onboarding-page';
import { WorkbenchPage } from '@/pages/workbench-page';
import { useAppStore } from '@/stores';
import { useWorkbenchStore } from '@/stores/workbench';

/**
 * 应用根：视图路由（启动中 / 引导页 / 书架 / 工作台 / 启动失败）。
 */
export default function App() {
  const route = useAppStore((state) => state.route);
  const bootError = useAppStore((state) => state.bootError);
  const boot = useAppStore((state) => state.boot);
  const activeBookId = useWorkbenchStore((state) => state.bookId);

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

  if (route === 'workbench' && activeBookId) {
    return <WorkbenchRoute bookId={activeBookId} />;
  }

  return (
    <>
      <LibraryPage />
      <ModalHost />
      <Toaster />
    </>
  );
}

/** 工作台路由：从书架列表中取到对应作品摘要后渲染。 */
function WorkbenchRoute({ bookId }: { bookId: string }) {
  const books = useAppStore((state) => state.workspace?.books);
  const book = books?.find((item) => item.bookId === bookId);
  const openBook = useWorkbenchStore((state) => state.openBook);

  useEffect(() => {
    if (bookId) void openBook(bookId);
  }, [bookId, openBook]);

  if (!book) {
    return (
      <>
        <LibraryPage />
        <ModalHost />
        <Toaster />
      </>
    );
  }

  return (
    <>
      <WorkbenchPage book={book} />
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
