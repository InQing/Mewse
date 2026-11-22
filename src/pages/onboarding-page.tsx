import { FolderOpen } from 'lucide-react';
import { useState } from 'react';

import { Brand } from '@/components/layout/brand';
import { ThemeSwitcher } from '@/components/layout/theme-switcher';
import { Button } from '@/components/ui/button';
import { pickDirectory, probeWorkspacePath } from '@/services/ipc';
import { toast, useAppStore } from '@/stores';
import { describeError } from '@/types/ipc';
import { cn } from '@/lib/utils';

/**
 * 首次启动引导页。
 *
 * M1 范围：选择本地书库文件夹并进入书架。
 * 只保留「选择文件夹」一条路径——系统选择器本身即可粘贴路径，无需并列第二种入口。
 * 「从云端备份目录导入整库」属于 M5，本页不放置占位按钮。
 */
export function OnboardingPage() {
  const chooseWorkspace = useAppStore((state) => state.chooseWorkspace);
  const busy = useAppStore((state) => state.busy);
  const [pending, setPending] = useState(false);

  const mount = async (path: string) => {
    const trimmed = path.trim();
    if (!trimmed) return;
    try {
      const probe = await probeWorkspacePath(trimmed);
      if (probe.exists && !probe.isDir) {
        toast('所选位置不是文件夹，请重新选择', 'warning');
        return;
      }
      if (probe.isDir && !probe.writable) {
        toast('该文件夹不可写，请换一个位置', 'danger');
        return;
      }
      await chooseWorkspace(trimmed);
    } catch (error) {
      toast(describeError(error), 'danger');
    }
  };

  const handlePick = async () => {
    setPending(true);
    try {
      const selected = await pickDirectory({ title: '选择书库文件夹' });
      if (selected) await mount(selected);
    } finally {
      setPending(false);
    }
  };

  const disabled = busy || pending;

  return (
    <div className="flex h-dvh flex-col overflow-y-auto bg-[var(--bg)]">
      <header className="flex h-[76px] shrink-0 items-center justify-between px-6 md:px-12">
        <Brand />
        <ThemeSwitcher />
      </header>

      <main className="mx-auto flex w-full max-w-[560px] flex-1 flex-col justify-center px-6 pb-16 md:px-0">
        <h1 className="mb-10 font-serif text-[36px] font-medium leading-[1.45] tracking-wide text-[var(--ink)]">
          先选一个地方，
          <br />
          安放你的故事。
        </h1>

        <button
          type="button"
          onClick={() => void handlePick()}
          disabled={disabled}
          className={cn(
            'group flex w-full items-center gap-4 rounded-lg border border-[var(--line)] bg-[var(--card)] px-5 py-6 text-left transition-colors',
            'hover:border-[var(--p-action)] hover:bg-[var(--active)]',
            'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-action)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]',
            disabled && 'pointer-events-none opacity-60',
          )}
        >
          <span className="flex size-12 shrink-0 items-center justify-center rounded-md bg-[var(--active)] text-[var(--p-action)]">
            <FolderOpen className="size-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1 text-[15px] font-medium text-[var(--ink)]">
            {pending ? '正在打开选择器…' : '选择本地文件夹作为主书库'}
          </span>
        </button>
      </main>
    </div>
  );
}

/** 引导失败时的兜底界面：保留可复制的错误信息与重试入口。 */
export function BootErrorScreen({ message }: { message: string }) {
  const boot = useAppStore((state) => state.boot);
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-5 bg-[var(--bg)] px-6 text-center">
      <Brand />
      <div className="max-w-[560px] rounded-lg border border-[var(--line)] bg-[var(--card)] p-6">
        <h2 className="mb-2 font-serif text-[19px] text-[var(--ink)]">启动时遇到问题</h2>
        <p className="mb-4 break-words text-[12.5px] leading-relaxed text-[var(--muted)]">
          {message}
        </p>
        <Button variant="primary" onClick={() => void boot()}>
          重新尝试
        </Button>
      </div>
    </div>
  );
}
