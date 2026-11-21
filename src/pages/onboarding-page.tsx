import { CloudOff, FolderOpen, HardDrive, ShieldCheck } from 'lucide-react';
import { useState } from 'react';

import { Brand } from '@/components/layout/brand';
import { ThemeSwitcher } from '@/components/layout/theme-switcher';
import { Button } from '@/components/ui/button';
import { FieldHint } from '@/components/ui/input';
import { pickDirectory, probeWorkspacePath } from '@/services/ipc';
import { toast, useAppStore } from '@/stores';
import { describeError } from '@/types/ipc';
import { shortenPath } from '@/lib/format';
import { cn } from '@/lib/utils';

/**
 * 首次启动引导页。
 *
 * M1 范围：选择/新建本地书库并进入书架。
 * 「从云端备份目录导入整库」属于 M5，此处**不放置占位按钮**，仅以说明性文字交代后续能力。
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
        toast('该文件夹不可写，请换一个位置（例如文档目录）', 'danger');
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
      const selected = await pickDirectory({ title: '选择本地书库文件夹' });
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

      <main className="mx-auto flex w-full max-w-[880px] flex-1 flex-col justify-center px-6 pb-24 pt-6 md:px-0">
        <div className="mb-10">
          <p className="mb-3 inline-flex items-center gap-2 rounded-full border border-[var(--line)] bg-[var(--card)] px-3 py-1 text-[12px] text-[var(--muted)]">
            <ShieldCheck className="size-3.5 text-[var(--p-action)]" aria-hidden />
            作品保存在你自己的磁盘上
          </p>
          <h1 className="mb-3 font-serif text-[34px] font-medium leading-tight tracking-wide text-[var(--ink)]">
            先选一个地方，
            <br />
            安放你的故事。
          </h1>
          <p className="max-w-[560px] text-[14px] leading-[1.9] text-[var(--muted)]">
            Mewse 把每部作品保存为直观可读的本地文件夹，正文是纯文本，随时可以用其他编辑器打开。
            书库是一个普通文件夹，你可以放在文档、D 盘或任何你信任的位置。
          </p>
        </div>

        <button
          type="button"
          onClick={() => void handlePick()}
          disabled={disabled}
          className={cn(
            'group mb-4 flex w-full items-center gap-4 rounded-lg border border-[var(--line)] bg-[var(--card)] px-5 py-5 text-left transition-colors',
            'hover:border-[var(--p-action)] hover:bg-[var(--active)]',
            disabled && 'pointer-events-none opacity-60',
          )}
        >
          <span className="flex size-11 shrink-0 items-center justify-center rounded-md bg-[var(--active)] text-[var(--p-action)]">
            <FolderOpen className="size-5" aria-hidden />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block text-[14px] font-medium text-[var(--ink)]">
              选择本地文件夹作为主书库
            </span>
            <span className="mt-1 block text-[12px] leading-relaxed text-[var(--muted)]">
              本地高速读写，不受网盘文件锁干扰；确定后可随时在书库页切换
            </span>
          </span>
          <span className="shrink-0 text-[12px] text-[var(--p-action)]">
            {pending ? '正在打开…' : '浏览…'}
          </span>
        </button>

        <div className="rounded-lg border border-[var(--line)] bg-[color-mix(in_srgb,var(--sidebar)_60%,transparent)] px-5 py-4">
          <label
            htmlFor="manual-workspace-path"
            className="mb-2 block text-[12px] text-[var(--muted)]"
          >
            或直接填写书库路径
          </label>
          <div className="flex flex-col gap-2 sm:flex-row">
            <input
              id="manual-workspace-path"
              value={manualPath}
              onChange={(event) => setManualPath(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void mount(manualPath);
              }}
              placeholder="例如 D:\Writing\MewseLibrary"
              className="h-10 min-w-0 flex-1 rounded-md border border-[var(--line-strong)] bg-[var(--card)] px-3 font-mono text-[12.5px] text-[var(--ink)] placeholder:font-sans placeholder:text-[var(--muted)] focus:border-[var(--p-action)] focus:outline-none focus:ring-[3px] focus:ring-[color-mix(in_srgb,var(--p-action)_14%,transparent)]"
            />
            <Button
              variant="primary"
              onClick={() => void mount(manualPath)}
              disabled={disabled || !manualPath.trim()}
              className="shrink-0"
            >
              挂载此书库
            </Button>
          </div>
          <FieldHint>
            目录不存在时会自动创建；已存在的目录会保留原有作品，只补齐 `.mewse` 私有配置。
          </FieldHint>
        </div>

        <div className="mt-6 flex items-start gap-3 rounded-lg border border-dashed border-[var(--line-strong)] px-5 py-4">
          <CloudOff className="mt-0.5 size-4 shrink-0 text-[var(--muted)]" aria-hidden />
          <p className="text-[12px] leading-relaxed text-[var(--muted)]">
            <span className="text-[var(--ink)]">从云端备份目录导入整座书库</span>
            将在后续版本提供。当前版本请先把云盘里的书库文件夹挂载为本地书库，作品会按原有目录结构读取。
          </p>
        </div>

        <div className="mt-10 flex items-center gap-2 text-[11.5px] text-[var(--muted)]">
          <HardDrive className="size-3.5" aria-hidden />
          稍后可在书架顶部查看与切换当前书库位置
        </div>
      </main>
    </div>
  );
}

/** 引导失败时的兜底界面：给出可复制的错误信息与重试入口。 */
export function BootErrorScreen({ message }: { message: string }) {
  const boot = useAppStore((state) => state.boot);
  return (
    <div className="flex h-dvh flex-col items-center justify-center gap-5 bg-[var(--bg)] px-6 text-center">
      <Brand />
      <div className="max-w-[560px] rounded-lg border border-[var(--line)] bg-[var(--card)] p-6">
        <h2 className="mb-2 font-serif text-[19px] text-[var(--ink)]">启动时遇到问题</h2>
        <p className="mb-4 break-words text-[12.5px] leading-relaxed text-[var(--muted)]">{message}</p>
        <Button variant="primary" onClick={() => void boot()}>
          重新尝试
        </Button>
      </div>
      <p className="text-[11.5px] text-[var(--muted)]">
        若问题持续存在，可检查应用是否有权限读写配置目录（{shortenPath('AppData/…/com.mewse.app')}）
      </p>
    </div>
  );
}
