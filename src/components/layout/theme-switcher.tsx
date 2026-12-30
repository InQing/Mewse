import { useState } from 'react';

import { ThemeSwatchMotif } from '@/components/layout/theme-backdrop';
import { toast, useSettingsStore } from '@/stores';
import { THEME_GROUPS, THEME_LABELS, describeError, type ThemeId } from '@/types/ipc';
import { cn } from '@/lib/utils';

/** 六套「漫游切片」主题小样参数：底色、环境微光、正文字色、对话色与主点缀色。 */
const THEME_PREVIEW: Record<
  ThemeId,
  { bg: string; glow: string; fg: string; dialogue: string; accent: string; border: string }
> = {
  paper: {
    bg: '#fbf8f0',
    glow: 'radial-gradient(circle at 86% 12%, rgba(196, 138, 76, 0.22), transparent 65%)',
    fg: '#3a3129',
    dialogue: '#8a5436',
    accent: '#9c5638',
    border: 'rgba(120, 96, 70, 0.14)',
  },
  white: {
    bg: '#ffffff',
    glow: 'radial-gradient(circle at 50% 0%, rgba(96, 148, 204, 0.16), transparent 68%)',
    fg: '#263140',
    dialogue: '#346696',
    accent: '#2f5d8c',
    border: 'rgba(38, 49, 64, 0.1)',
  },
  green: {
    bg: '#f4f8f1',
    glow: 'linear-gradient(145deg, rgba(132, 178, 136, 0.22), transparent 68%)',
    fg: '#293a2e',
    dialogue: '#387259',
    accent: '#2f6b55',
    border: 'rgba(41, 58, 46, 0.12)',
  },
  dark: {
    bg: '#1a212b',
    glow: 'radial-gradient(circle at 50% 0%, rgba(120, 169, 219, 0.28), transparent 68%)',
    fg: '#d2dfee',
    dialogue: '#92c0eb',
    accent: '#78a9db',
    border: 'rgba(210, 223, 238, 0.12)',
  },
  rain: {
    bg: '#231f1b',
    glow: 'radial-gradient(circle at 84% 12%, rgba(218, 164, 90, 0.28), transparent 66%)',
    fg: '#e0d8ca',
    dialogue: '#e0bb84',
    accent: '#d69e54',
    border: 'rgba(224, 216, 202, 0.12)',
  },
  theater: {
    bg: '#211d29',
    glow: 'radial-gradient(circle at 50% 45%, transparent 45%, rgba(8, 5, 14, 0.42) 100%)',
    fg: '#dcd4e5',
    dialogue: '#c8a9df',
    accent: '#b291cf',
    border: 'rgba(220, 212, 229, 0.12)',
  },
};

/** 调色盘图标：外轮廓与左侧三点沿用当前字色，最右侧颜料点填充当前主题强调色。 */
function ThemePaletteIcon({ className }: { className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
      className={className}
    >
      <path d="M12 22a1 1 0 0 1 0-20 10 9 0 0 1 10 9 5 5 0 0 1-5 5h-2.25a1.75 1.75 0 0 0-1.4 2.8l.3.4a1.75 1.75 0 0 1-1.4 2.8z" />
      <circle cx="6.5" cy="12.5" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="8.5" cy="7.5" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="13.5" cy="6.5" r="1.15" fill="currentColor" stroke="none" />
      <circle cx="17.2" cy="10.5" r="2.1" fill="var(--theme-dot-accent)" stroke="none" />
    </svg>
  );
}

/**
 * 全局主题切换按钮：书架页、引导页与工作台共用同一形态。
 * 点击展开「日间 / 夜间」3×2 六套主题小样卡，切换带 200ms 柔和淡过渡并持久化到 `app_config.json`。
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
        className="flex size-9 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
      >
        <ThemePaletteIcon className="size-[18px]" />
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
            className="mewse-popover-enter absolute right-0 top-[calc(100%+8px)] z-50 w-[288px] rounded-xl border border-[var(--line)] bg-[var(--card)] p-3.5 shadow-[var(--shadow)]"
          >
            <div className="space-y-3">
              {THEME_GROUPS.map((group) => (
                <div key={group.id}>
                  <p className="mb-1.5 px-0.5 text-[11px] font-medium tracking-[0.08em] text-[var(--muted)]">
                    {group.label}
                  </p>
                  <div className="grid grid-cols-3 gap-2">
                    {group.themes.map((id) => {
                      const active = id === theme;
                      const preview = THEME_PREVIEW[id];
                      return (
                        <button
                          key={id}
                          type="button"
                          role="menuitemradio"
                          aria-checked={active}
                          data-theme-option={id}
                          onClick={() => void handleSelect(id)}
                          className={cn(
                            'rounded-lg border p-1.5 pb-1.5 text-[12px] transition-colors',
                            active
                              ? 'border-[var(--p-action)] bg-[var(--active)] font-medium text-[var(--ink)]'
                              : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                          )}
                        >
                          <span
                            aria-hidden
                            className="relative mb-1.5 flex h-[50px] flex-col justify-center gap-1.5 overflow-hidden rounded-[5px] px-2.5"
                            style={{
                              backgroundColor: preview.bg,
                              backgroundImage: preview.glow,
                              boxShadow: `inset 0 0 0 1px ${preview.border}`,
                            }}
                          >
                            <ThemeSwatchMotif theme={id} />
                            <span
                              className="absolute right-1.5 top-1.5 z-10 size-1.5 rounded-full"
                              style={{ backgroundColor: preview.accent }}
                            />
                            <i
                              className="relative z-10 block h-[2px] w-3/4 rounded-full opacity-55"
                              style={{ backgroundColor: preview.fg }}
                            />
                            <i
                              className="relative z-10 block h-[2px] w-full rounded-full opacity-25"
                              style={{ backgroundColor: preview.fg }}
                            />
                            <i
                              className="relative z-10 block h-[2px] w-2/3 rounded-full opacity-80"
                              style={{ backgroundColor: preview.dialogue }}
                            />
                          </span>
                          <span className="block truncate">{THEME_LABELS[id]}</span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              ))}
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
