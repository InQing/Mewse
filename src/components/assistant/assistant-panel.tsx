import {
  BookMarked,
  BookOpenText,
  GripVertical,
  Pin,
  Sparkles,
  WandSparkles,
  X,
} from 'lucide-react';

import { AssistantConfirmModal } from '@/components/assistant/assistant-confirm-modal';
import { DictionaryTab } from '@/components/assistant/dictionary-tab';
import { PocketTab } from '@/components/assistant/pocket-tab';
import { SemanticTab } from '@/components/assistant/semantic-tab';
import { cn } from '@/lib/utils';
import { useAssistantStore } from '@/stores/assistant';
import type { AssistantTab } from '@/types/ipc';

/**
 * 「锦囊」页签注册表：锦囊妙计 / 描法词典 / 织意寻词。
 */
const ASSISTANT_TABS: Array<{
  id: AssistantTab;
  label: string;
  icon: typeof Sparkles;
}> = [
  { id: 'pocket', label: '锦囊妙计', icon: Sparkles },
  { id: 'dictionary', label: '描法词典', icon: BookOpenText },
  { id: 'semantic', label: '织意寻词', icon: WandSparkles },
];

/**
 * 「锦囊」统一面板容器（与「设定台」同源三态：停靠分屏 / 独占主画布 / 系统级独立悬浮窗）：
 * - 工作台内支持拖曳顶栏停靠左/右侧、顶部独占主画布或拖出成为独立悬浮窗；
 * - 书架页直接以同一个独立悬浮窗打开，切进作品时无缝保持开启；
 * - 通过 CSS Container Query (`container-name: assistant`) 自动切换窄宽单栏与宽屏主从分栏。
 */
export function AssistantPanel({
  standalone = false,
  surface = 'workbench',
  dragging = false,
  onHeaderPointerDown,
  onHeaderDoubleClick,
  onClose,
}: {
  standalone?: boolean;
  surface?: 'workbench' | 'library';
  dragging?: boolean;
  onHeaderPointerDown?: (event: React.PointerEvent<HTMLElement>) => void;
  onHeaderDoubleClick?: () => void;
  onClose?: () => void;
}) {
  const prefs = useAssistantStore((s) => s.prefs);
  const loading = useAssistantStore((s) => s.loading);
  const setActiveTab = useAssistantStore((s) => s.setActiveTab);
  const toggleMaximize = useAssistantStore((s) => s.toggleMaximize);
  const togglePin = useAssistantStore((s) => s.togglePin);
  const setOpen = useAssistantStore((s) => s.setOpen);

  const isFloating = standalone || surface === 'library' || prefs.mode === 'floating';

  return (
    <section
      aria-label="锦囊"
      data-assistant-panel="true"
      data-assistant-mode={standalone || surface === 'library' ? 'floating' : prefs.mode}
      data-surface={surface}
      className={cn(
        'mewse-assistant-shell flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--paper)] text-[var(--ink)] transition-opacity duration-150',
        dragging && 'opacity-45',
      )}
    >
      <header
        data-panel-drag-handle="assistant"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          if ((e.target as HTMLElement).closest('button, input, select, [role="tab"]')) return;
          onHeaderPointerDown?.(e);
        }}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('button, input, select, [role="tab"]')) return;
          if (onHeaderDoubleClick) {
            onHeaderDoubleClick();
          } else if (!standalone && surface === 'workbench') {
            void toggleMaximize();
          }
        }}
        className="group/assistant-header flex h-11 shrink-0 cursor-grab select-none items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--topbar)] px-3 active:cursor-grabbing"
      >
        <div className="flex min-w-0 flex-1 items-center gap-2">
          <div
            title={
              surface === 'library'
                ? '按住拖动可调整窗口位置'
                : '按住拖动可停靠分屏或弹出悬浮窗'
            }
            className="flex shrink-0 items-center gap-1.5 text-[13px] font-medium text-[var(--ink)]"
          >
            <GripVertical
              className="size-3.5 shrink-0 text-[var(--muted)]/55 transition-colors group-hover/assistant-header:text-[var(--muted)]"
              aria-hidden
            />
            <BookMarked className="size-4 text-[var(--p-action)]" aria-hidden />
            <span className="mewse-assistant-brand-text">锦囊</span>
          </div>

          <nav
            role="tablist"
            aria-label="锦囊模块"
            className="flex min-w-0 items-center gap-0.5 overflow-x-auto rounded-[var(--r-sm)] bg-[var(--hover)] p-0.5"
          >
            {ASSISTANT_TABS.map((tab) => {
              const Icon = tab.icon;
              const active = prefs.activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-assistant-tab={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    'mewse-assistant-tab flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] px-2.5 text-[12.5px] transition-colors',
                    active
                      ? 'bg-[var(--card)] font-medium text-[var(--ink)] shadow-sm'
                      : 'text-[var(--muted)] hover:text-[var(--ink)]',
                  )}
                >
                  <Icon className="mewse-assistant-tab-icon size-3.5 shrink-0" aria-hidden />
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
            title={isFloating ? '关闭锦囊' : '收起锦囊'}
            aria-label={isFloating ? '关闭锦囊' : '收起锦囊'}
            className="flex size-7 shrink-0 items-center justify-center rounded-[var(--r-sm)] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      </header>

      {loading ? (
        <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--muted)]">
          正在载入锦囊…
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col" role="tabpanel">
          {prefs.activeTab === 'pocket' ? (
            <PocketTab />
          ) : prefs.activeTab === 'dictionary' ? (
            <DictionaryTab />
          ) : (
            <SemanticTab />
          )}
        </div>
      )}

      <AssistantConfirmModal />
    </section>
  );
}
