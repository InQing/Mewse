import {
  BookOpen,
  Compass,
  GitBranch,
  Maximize2,
  Minimize2,
  PanelLeft,
  PanelRight,
  PictureInPicture2,
  Pin,
  Users,
  X,
} from 'lucide-react';

import { CharacterTab } from '@/components/studio/character-tab';
import { PlotTab } from '@/components/studio/plot-tab';
import { StudioConfirmModal } from '@/components/studio/studio-confirm-modal';
import { WorldTab } from '@/components/studio/world-tab';
import { cn } from '@/lib/utils';
import { useStudioStore } from '@/stores/studio';
import type { StudioTab } from '@/types/ipc';

const TABS: Array<{ id: StudioTab; label: string; icon: typeof BookOpen }> = [
  { id: 'world', label: '世界书', icon: BookOpen },
  { id: 'character', label: '人物卡', icon: Users },
  { id: 'plot', label: '大纲与时间线', icon: GitBranch },
];

/**
 * 设定台核心容器（V2-FR-1.1 / V2-FR-1.2）：
 * 同时服务于系统级独立悬浮窗、停靠分屏槽位与独占主画布槽位，
 * 并通过 CSS Container Query (`container-name: studio`) 自适应宽窄形态。
 */
export function StudioPanel({
  standalone = false,
  onHeaderMouseDown,
}: {
  standalone?: boolean;
  onHeaderMouseDown?: (event: React.MouseEvent<HTMLElement>) => void;
}) {
  const prefs = useStudioStore((s) => s.prefs);
  const saveState = useStudioStore((s) => s.saveState);
  const saveError = useStudioStore((s) => s.saveError);
  const loading = useStudioStore((s) => s.loading);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const setMode = useStudioStore((s) => s.setMode);
  const toggleMaximize = useStudioStore((s) => s.toggleMaximize);
  const togglePin = useStudioStore((s) => s.togglePin);
  const setOpen = useStudioStore((s) => s.setOpen);
  const flushAllPending = useStudioStore((s) => s.flushAllPending);

  const isFloating = standalone || prefs.mode === 'floating';
  const isDocked = !standalone && prefs.mode === 'docked';
  const isFullscreen = !standalone && prefs.mode === 'fullscreen';

  return (
    <section
      aria-label="设定台"
      data-studio-mode={standalone ? 'floating' : prefs.mode}
      className="mewse-studio-shell flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--paper)] text-[var(--ink)]"
    >
      {/* 设定台标题与三态控制栏 */}
      <header
        onMouseDown={(e) => {
          if ((e.target as HTMLElement).closest('button, input, select, [role="tab"]')) return;
          onHeaderMouseDown?.(e);
        }}
        onDoubleClick={(e) => {
          if (standalone) return;
          if ((e.target as HTMLElement).closest('button, input, select, [role="tab"]')) return;
          void toggleMaximize();
        }}
        className={cn(
          'flex h-11 shrink-0 select-none items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--topbar)] px-3',
          !standalone && prefs.mode === 'floating' && 'cursor-grab active:cursor-grabbing',
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div
            title="设定台"
            className="flex shrink-0 items-center gap-1.5 text-[13px] font-medium text-[var(--ink)]"
          >
            <Compass className="size-4 text-[var(--p-action)]" aria-hidden />
            <span className="mewse-studio-brand-text">设定台</span>
          </div>

          <nav
            role="tablist"
            aria-label="设定台功能模块"
            className="flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-[var(--r-sm)] bg-[var(--hover)] p-0.5"
          >
            {TABS.map((tab) => {
              const Icon = tab.icon;
              const active = prefs.activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    'mewse-studio-tab flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] px-2.5 text-[12.5px] transition-colors',
                    active
                      ? 'bg-[var(--card)] font-medium text-[var(--ink)] shadow-sm'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]',
                  )}
                >
                  <Icon className="size-3.5 shrink-0" aria-hidden />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {/* 自动保存状态指示 */}
          {saveState === 'error' ? (
            <button
              type="button"
              title={`${saveError ?? '保存失败'}（点击重试）`}
              onClick={() => void flushAllPending()}
              className="mr-1 flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--danger)] hover:bg-[var(--hover)]"
            >
              <span className="size-1.5 rounded-full bg-[var(--danger)]" aria-hidden />
              <span>保存异常</span>
            </button>
          ) : (
            <span
              title={saveState === 'saving' ? '正在自动保存…' : '设定台已保存'}
              className="mr-1 flex items-center gap-1.5 text-[11px] text-[var(--muted)]"
            >
              <span
                aria-hidden
                className={cn(
                  'size-1.5 rounded-full',
                  saveState === 'saving' ? 'bg-[var(--sync-warn)]' : 'bg-[var(--sync-ok)]',
                )}
              />
              <span className="mewse-studio-save-text">
                {saveState === 'saving' ? '保存中…' : '已保存'}
              </span>
            </span>
          )}

          <span className="mx-0.5 h-3.5 w-px bg-[var(--line)]" aria-hidden />

          {/* 独立悬浮态：窗口置顶 */}
          {isFloating ? (
            <button
              type="button"
              aria-pressed={prefs.pinned}
              title={prefs.pinned ? '取消窗口置顶' : '窗口置顶'}
              aria-label="窗口置顶"
              onClick={() => void togglePin()}
              className={cn(
                'flex size-7 items-center justify-center rounded-[var(--r-sm)] transition-colors',
                prefs.pinned
                  ? 'bg-[var(--tag-bg)] text-[var(--tag-ink)]'
                  : 'text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
              )}
            >
              <Pin className="size-3.5" aria-hidden />
            </button>
          ) : null}

          {/* 停靠/独占态：一键弹出为独立悬浮窗 */}
          {!isFloating ? (
            <button
              type="button"
              title="独立悬浮窗"
              aria-label="独立悬浮窗"
              onClick={() => void setMode('floating')}
              className="flex size-7 items-center justify-center rounded-[var(--r-sm)] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <PictureInPicture2 className="size-3.5" aria-hidden />
            </button>
          ) : null}

          {/* 停靠左右分屏按钮 */}
          {isDocked ? (
            <button
              type="button"
              title={prefs.dockSide === 'right' ? '切换停靠到左侧' : '切换停靠到右侧'}
              aria-label="切换停靠侧别"
              onClick={() => void setMode('docked', { dockSide: prefs.dockSide === 'right' ? 'left' : 'right' })}
              className="flex size-7 items-center justify-center rounded-[var(--r-sm)] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              {prefs.dockSide === 'right' ? (
                <PanelLeft className="size-3.5" aria-hidden />
              ) : (
                <PanelRight className="size-3.5" aria-hidden />
              )}
            </button>
          ) : (
            <button
              type="button"
              title="停靠分屏对照"
              aria-label="停靠分屏对照"
              onClick={() => void setMode('docked')}
              className="flex size-7 items-center justify-center rounded-[var(--r-sm)] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <PanelRight className="size-3.5" aria-hidden />
            </button>
          )}

          {/* 独占主画布 / 还原 */}
          <button
            type="button"
            title={isFullscreen ? '还原窗口' : '独占主画布'}
            aria-label={isFullscreen ? '还原窗口' : '独占主画布'}
            onClick={() => {
              if (standalone) {
                void setMode('fullscreen');
              } else {
                void toggleMaximize();
              }
            }}
            className={cn(
              'flex size-7 items-center justify-center rounded-[var(--r-sm)] transition-colors',
              isFullscreen
                ? 'bg-[var(--tag-bg)] text-[var(--tag-ink)]'
                : 'text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
            )}
          >
            {isFullscreen ? (
              <Minimize2 className="size-3.5" aria-hidden />
            ) : (
              <Maximize2 className="size-3.5" aria-hidden />
            )}
          </button>

          <button
            type="button"
            title="收起设定台"
            aria-label="收起设定台"
            onClick={() => void setOpen(false)}
            className="flex size-7 items-center justify-center rounded-[var(--r-sm)] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      </header>

      {/* 内容主体 */}
      {loading ? (
        <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--muted)]">
          正在载入设定台…
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col">
          {prefs.activeTab === 'world' ? <WorldTab /> : null}
          {prefs.activeTab === 'character' ? <CharacterTab /> : null}
          {prefs.activeTab === 'plot' ? <PlotTab /> : null}
        </div>
      )}

      <StudioConfirmModal />
    </section>
  );
}
