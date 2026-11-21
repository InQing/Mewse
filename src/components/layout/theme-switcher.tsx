import { Palette } from 'lucide-react';
import { useState } from 'react';

import { toast, useSettingsStore } from '@/stores';
import { THEME_IDS, THEME_LABELS, describeError, type ThemeId } from '@/types/ipc';
import { cn } from '@/lib/utils';

/** 主题预览小样：底色块 + 两行示意线，与原型主题抽屉中的预览一致。 */
const THEME_PREVIEW: Record<ThemeId, { bg: string; fg: string }> = {
  white: { bg: '#ffffff', fg: '#6d736b' },
  paper: { bg: '#f4efdf', fg: '#80765e' },
  green: { bg: '#e5edde', fg: '#73866a' },
  dark: { bg: '#313831', fg: '#c0cbb8' },
};

/**
 * 全局主题切换按钮：书架页与引导页共用同一形态。
 * 点击展开四套主题小样，切换即时生效并持久化到 `app_config.json`。
 */
export function ThemeSwitcher() {
  const theme = useSettingsStore((state) => state.theme);
  const setTheme = useSettingsStore((state) => state.setTheme);
  const [open, setOpen] = useState(false);

  const handleSelect = async (next: ThemeId) => {
    setOpen(false);
    if (next === theme) return;
    try {
      await setTheme(next);
    } catch (error) {
      toast(`主题保存失败：${describeError(error)}`, 'danger');
    }
  };

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-haspopup="true"
        aria-label="切换阅读与界面主题"
        title={`当前主题：${THEME_LABELS[theme]}（点击切换）`}
        className="flex h-9 items-center gap-1.5 rounded-md px-2 text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
      >
        <Palette className="size-4" aria-hidden />
        <span
          aria-hidden
          className="size-2.5 rounded-full border border-[var(--line-strong)] bg-[var(--theme-dot)]"
        />
      </button>

      {open ? (
        <>
          <div
            className="fixed inset-0 z-40"
            aria-hidden
            onClick={() => setOpen(false)}
            onKeyDown={(event) => {
              if (event.key === 'Escape') setOpen(false);
            }}
          />
          <div
            role="menu"
            aria-label="选择界面主题"
            className="absolute right-0 top-[calc(100%+8px)] z-50 w-[264px] rounded-lg border border-[var(--line)] bg-[var(--card)] p-3 shadow-[var(--shadow)] motion-safe:animate-in motion-safe:fade-in-0 motion-safe:zoom-in-95"
          >
            <p className="mb-2.5 text-[12px] text-[var(--muted)]">界面主题</p>
            <div className="grid grid-cols-4 gap-2">
              {THEME_IDS.map((id) => {
                const active = id === theme;
                const preview = THEME_PREVIEW[id];
                return (
                  <button
                    key={id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={active}
                    onClick={() => void handleSelect(id)}
                    className={cn(
                      'rounded-[7px] border p-1.5 pb-2 text-[12px] transition-colors',
                      active
                        ? 'border-[var(--p-action)] bg-[var(--active)] text-[var(--ink)]'
                        : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)]',
                    )}
                  >
                    <span
                      aria-hidden
                      className="mb-1.5 flex h-[46px] flex-col justify-center gap-1.5 rounded border border-black/[0.04] px-2.5"
                      style={{ background: preview.bg, color: preview.fg }}
                    >
                      <i className="block h-0.5 w-full rounded bg-current opacity-30" />
                      <i className="block h-0.5 w-2/3 rounded bg-current opacity-30" />
                    </span>
                    {THEME_LABELS[id]}
                  </button>
                );
              })}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
