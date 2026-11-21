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
 * M1 范围：选择/新建本地书库并进入书架。
 * 「从云端备份目录导入整库」属于 M5，本页不放置占位按钮，也不以说明文字预支未实现的能力。
 */
export function OnboardingPage() {
  const chooseWorkspace = useAppStore((state) => state.chooseWorkspace);
  const busy = useAppStore((state) => state.busy);
  const [manualPath, setManualPath] = useState('');
  const [pending, setPending] = useState(false);

  const mount = async (path: string) => {
    const trimmed = path.trim();
    if (!trimmed) {
      toast('请先选择一个本地文件夹作为书库', 'warning');
      return;
    }
    try {
      const probe = await probeWorkspacePath(trimmed);
      if (probe.exists && !probe.isDir) {
        toast('所选路径不是文件夹，请重新选择', 'warning');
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

      <main className="mx-auto flex w-full max-w-[680px] flex-1 flex-col justify-center px-6 pb-16 md:px-0">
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
            'group mb-3 flex w-full items-center gap-4 rounded-lg border border-[var(--line)] bg-[var(--card)] px-5 py-6 text-left transition-colors',
            'hover:border-[var(--p-action)] hover:bg-[var(--active)]',
            disabled && 'pointer-events-none opacity-60',
          )}
        >
          <span className="flex size-12 shrink-0 items-center justify-center rounded-md bg-[var(--active)] text-[var(--p-action)]">
            <FolderOpen className="size-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1 text-[15px] font-medium text-[var(--ink)]">
            选择本地文件夹作为主书库
          </span>
          <span className="shrink-0 text-[13px] text-[var(--p-action)]">
            {pending ? '正在打开…' : '浏览'}
          </span>
        </button>

        <div className="flex flex-col gap-2.5 sm:flex-row">
          <input
            aria-label="书库路径"
            value={manualPath}
            onChange={(event) => setManualPath(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void mount(manualPath);
            }}
            placeholder="或填入已有文件夹路径"
            spellCheck={false}
            className="h-12 min-w-0 flex-1 rounded-md border border-[var(--line-strong)] bg-[var(--card)] px-4 font-mono text-[13px] text-[var(--ink)] placeholder:font-sans placeholder:text-[var(--muted)] focus:border-[var(--p-action)] focus:outline-none"
          />
          <Button
            variant="primary"
            onClick={() => void mount(manualPath)}
            disabled={disabled || !manualPath.trim()}
            className="h-12 shrink-0 px-6 text-[14px]"
          >
            使用此路径
          </Button>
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
