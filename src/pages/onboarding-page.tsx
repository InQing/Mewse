import { CloudDownload, FolderOpen } from 'lucide-react';
import { useState } from 'react';

import { Brand } from '@/components/layout/brand';
import { ThemePageBackdrop } from '@/components/layout/theme-backdrop';
import { ThemeSwitcher } from '@/components/layout/theme-switcher';
import { Button } from '@/components/ui/button';
import { pickDirectory, probeWorkspacePath } from '@/services/ipc';
import { toast, useAppStore, useUiStore } from '@/stores';
import { describeError } from '@/types/ipc';
import { cn } from '@/lib/utils';

/**
 * 首次启动引导页（需求 FR-1.1、UI 设计 §4.1）：
 * - 选择本地文件夹作为主书库（高速读写，随后可在状态栏/书架按需关联云备份目录）；
 * - 从云端备份目录导入整座书库到本地（跨设备接力创作）。
 */
export function OnboardingPage() {
  const chooseWorkspace = useAppStore((state) => state.chooseWorkspace);
  const openModal = useUiStore((state) => state.openModal);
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
    <div className="mewse-ambient-page flex h-dvh flex-col overflow-y-auto bg-[var(--bg)]">
      <ThemePageBackdrop variant="onboarding" />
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

        <div className="space-y-3">
          <button
            type="button"
            onClick={() => void handlePick()}
            disabled={disabled}
            className={cn(
              'group flex w-full items-center gap-4 rounded-lg border border-[var(--line)] bg-[var(--card)] px-5 py-5 text-left transition-colors',
              'hover:border-[var(--p-action)] hover:bg-[var(--active)]',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-action)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]',
              disabled && 'pointer-events-none opacity-60',
            )}
          >
            <span className="flex size-12 shrink-0 items-center justify-center rounded-md bg-[var(--active)] text-[var(--p-action)]">
              <FolderOpen className="size-5" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <strong className="block text-[15px] font-medium text-[var(--ink)]">
                {pending ? '正在打开选择器…' : '选择本地文件夹作为主书库'}
              </strong>
              <span className="mt-0.5 block text-[12px] text-[var(--muted)]">
                本地高速读写，创建后可随时关联云盘目录自动备份
              </span>
            </span>
          </button>

          <button
            type="button"
            onClick={() => openModal({ type: 'import-cloud-workspace' })}
            disabled={disabled}
            className={cn(
              'group flex w-full items-center gap-4 rounded-lg border border-[var(--line)] bg-[var(--card)] px-5 py-5 text-left transition-colors',
              'hover:border-[var(--p-action)] hover:bg-[var(--active)]',
              'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-action)] focus-visible:ring-offset-2 focus-visible:ring-offset-[var(--bg)]',
              disabled && 'pointer-events-none opacity-60',
            )}
          >
            <span className="flex size-12 shrink-0 items-center justify-center rounded-md bg-[var(--sidebar)] text-[var(--muted)] group-hover:bg-[var(--active)] group-hover:text-[var(--p-action)]">
              <CloudDownload className="size-5" aria-hidden />
            </span>
            <span className="min-w-0 flex-1">
              <strong className="block text-[15px] font-medium text-[var(--ink)]">
                从云端备份目录导入书库到本地
              </strong>
              <span className="mt-0.5 block text-[12px] text-[var(--muted)]">
                拉取全部作品、历史快照、回收站与码字热力图记录
              </span>
            </span>
          </button>
        </div>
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
