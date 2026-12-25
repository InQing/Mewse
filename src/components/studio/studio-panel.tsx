import { BookOpen, Compass, GitBranch, GripVertical, Pin, Users, X } from 'lucide-react';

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
 * 并通过 CSS Container Query (`container-name: studio`) 自适应宽窄形态；
 * 形态流转全部由拖曳顶栏进入热区（左/右分屏、顶边独占、拖出悬浮）与双击顶栏驱动。
 */
export function StudioPanel({
  standalone = false,
  dragging = false,
  onHeaderPointerDown,
  onHeaderDoubleClick,
}: {
  standalone?: boolean;
  dragging?: boolean;
  onHeaderPointerDown?: (event: React.PointerEvent<HTMLElement>) => void;
  onHeaderDoubleClick?: () => void;
}) {
  const prefs = useStudioStore((s) => s.prefs);
  const saveState = useStudioStore((s) => s.saveState);
  const saveError = useStudioStore((s) => s.saveError);
  const loading = useStudioStore((s) => s.loading);
  const setActiveTab = useStudioStore((s) => s.setActiveTab);
  const toggleMaximize = useStudioStore((s) => s.toggleMaximize);
  const togglePin = useStudioStore((s) => s.togglePin);
  const setOpen = useStudioStore((s) => s.setOpen);
  const flushAllPending = useStudioStore((s) => s.flushAllPending);

  const isFloating = standalone || prefs.mode === 'floating';

  return (
    <section
      aria-label="设定"
      data-studio-mode={standalone ? 'floating' : prefs.mode}
      className={cn(
        'mewse-studio-shell flex min-h-0 flex-1 flex-col overflow-hidden bg-[var(--paper)] text-[var(--ink)] transition-opacity duration-150',
        dragging && 'opacity-45',
      )}
    >
      {/* 设定台极简标题与拖拽手柄栏 */}
      <header
        data-studio-drag-handle="true"
        data-panel-drag-handle="studio"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          if ((e.target as HTMLElement).closest('button, input, select, [role="tab"]')) return;
          onHeaderPointerDown?.(e);
        }}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('button, input, select, [role="tab"]')) return;
          if (onHeaderDoubleClick) {
            onHeaderDoubleClick();
          } else if (!standalone) {
            void toggleMaximize();
          }
        }}
        className="group/studio-header flex h-11 shrink-0 cursor-grab select-none items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--topbar)] px-3 active:cursor-grabbing"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div
            title="按住拖动可停靠分屏或弹出悬浮窗"
            className="flex shrink-0 items-center gap-1.5 text-[13px] font-medium text-[var(--ink)]"
          >
            <GripVertical
              className="size-3.5 shrink-0 text-[var(--muted)]/55 transition-colors group-hover/studio-header:text-[var(--muted)]"
              aria-hidden
            />
            <Compass className="size-4 text-[var(--p-action)]" aria-hidden />
            <span className="mewse-studio-brand-text">设定</span>
          </div>

          <nav
            role="tablist"
            aria-label="设定功能模块"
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
              title={saveState === 'saving' ? '正在自动保存…' : '设定已保存'}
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

          <button
            type="button"
            title="收起设定"
            aria-label="收起设定"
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
          正在载入设定…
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
