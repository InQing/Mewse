import {
  Activity,
  Diamond,
  GripVertical,
  MessageSquare,
  NotebookPen,
  Pin,
  Sparkles,
  X,
} from 'lucide-react';

import { AnnotationsTab } from '@/components/journal/annotations-tab';
import { CheckTab } from '@/components/journal/check-tab';
import { ForeshadowsTab } from '@/components/journal/foreshadows-tab';
import { NotesTab } from '@/components/journal/notes-tab';
import { cn } from '@/lib/utils';
import { useJournalStore } from '@/stores/journal';
import type { JournalTab } from '@/types/ipc';

const JOURNAL_TABS: Array<{
  id: JournalTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  { id: 'annotations', label: '批注', icon: MessageSquare },
  { id: 'foreshadows', label: '伏笔', icon: Diamond },
  { id: 'notes', label: '灵感', icon: Sparkles },
  { id: 'check', label: '体检', icon: Activity },
];

/**
 * 「手账」统一面板容器（与「设定台」同源三态：停靠分屏 / 独占主画布 / 系统级独立悬浮窗）：
 * - 极简可拖拽标题栏（握把 + 模块标识 + 四页签 + 悬浮置顶 + 收起），无多余说明与保存角标；
 * - 拖曳顶栏进入热区即可切换左/右分屏、顶部独占或弹出独立悬浮窗，双击顶栏最大化/还原。
 */
export function JournalPanel({
  standalone = false,
  dragging = false,
  onHeaderPointerDown,
  onHeaderDoubleClick,
  onClose,
}: {
  standalone?: boolean;
  dragging?: boolean;
  onHeaderPointerDown?: (event: React.PointerEvent<HTMLElement>) => void;
  onHeaderDoubleClick?: () => void;
  onClose?: () => void;
}) {
  const prefs = useJournalStore((s) => s.prefs);
  const loading = useJournalStore((s) => s.loading);
  const setActiveTab = useJournalStore((s) => s.setActiveTab);
  const toggleMaximize = useJournalStore((s) => s.toggleMaximize);
  const togglePin = useJournalStore((s) => s.togglePin);
  const setOpen = useJournalStore((s) => s.setOpen);

  const isFloating = standalone || prefs.mode === 'floating';

  return (
    <section
      aria-label="手账"
      data-journal-panel="true"
      data-journal-mode={standalone ? 'floating' : prefs.mode}
      className={cn(
        'mewse-journal-shell flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--paper)] text-[var(--ink)] transition-opacity duration-150',
        dragging && 'opacity-45',
      )}
    >
      <header
        data-panel-drag-handle="journal"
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
        className="group/journal-header flex h-11 shrink-0 cursor-grab select-none items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--topbar)] px-3 active:cursor-grabbing"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div
            title="按住拖动可停靠分屏或弹出悬浮窗"
            className="flex shrink-0 items-center gap-1.5 text-[13px] font-medium text-[var(--ink)]"
          >
            <GripVertical
              className="size-3.5 shrink-0 text-[var(--muted)]/55 transition-colors group-hover/journal-header:text-[var(--muted)]"
              aria-hidden
            />
            <NotebookPen className="size-4 text-[var(--p-action)]" aria-hidden />
            <span className="mewse-journal-brand-text">手账</span>
          </div>

          <nav
            role="tablist"
            aria-label="手账页签"
            className="flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-[var(--r-sm)] bg-[var(--hover)] p-0.5"
          >
            {JOURNAL_TABS.map((tab) => {
              const Icon = tab.icon;
              const active = prefs.activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-journal-tab={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    'mewse-journal-tab flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] px-2.5 text-[12.5px] transition-colors',
                    active
                      ? 'bg-[var(--card)] font-medium text-[var(--ink)] shadow-sm'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]',
                  )}
                >
                  <Icon className="mewse-journal-tab-icon size-3.5 shrink-0" aria-hidden />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-1">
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
            onClick={() => {
              if (onClose) onClose();
              else void setOpen(false);
            }}
            title="收起手账"
            aria-label="收起手账"
            className="flex size-7 shrink-0 items-center justify-center rounded-[var(--r-sm)] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      </header>

      {loading ? (
        <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--muted)]">
          正在载入手账…
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col bg-[var(--sidebar)] p-3" role="tabpanel">
          {prefs.activeTab === 'annotations' ? (
            <AnnotationsTab />
          ) : prefs.activeTab === 'foreshadows' ? (
            <ForeshadowsTab />
          ) : prefs.activeTab === 'notes' ? (
            <NotesTab />
          ) : (
            <CheckTab />
          )}
        </div>
      )}
    </section>
  );
}
