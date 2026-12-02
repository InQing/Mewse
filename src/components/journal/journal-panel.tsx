import { Activity, Diamond, MessageSquare, Sparkles, X } from 'lucide-react';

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
 * 右侧常驻可折叠「手账」边栏（V2-S2-FR-2.1）：
 * - 紧凑四页签：批注 / 伏笔 / 灵感 / 体检；
 * - S2-2 完整交付「灵感」闭环，其余页签保持简洁结构骨架等待 S2-3 / S2-4 激活。
 */
export function JournalPanel({ onClose }: { onClose: () => void }) {
  const activeTab = useJournalStore((s) => s.prefs.activeTab);
  const setActiveTab = useJournalStore((s) => s.setActiveTab);

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--sidebar)]">
      <header className="flex h-11 shrink-0 items-center justify-between gap-1 border-b border-[var(--line)] px-2.5">
        <nav role="tablist" aria-label="手账页签" className="flex min-w-0 items-center gap-0.5">
          {JOURNAL_TABS.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={active}
                data-journal-tab={tab.id}
                onClick={() => setActiveTab(tab.id)}
                className={cn(
                  'flex h-7 items-center gap-1 rounded-[var(--r-sm)] px-2 text-[12px] transition-colors',
                  active
                    ? 'bg-[var(--paper)] font-medium text-[var(--ink)] shadow-xs'
                    : 'text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                )}
              >
                <Icon className="size-3.5 shrink-0" aria-hidden />
                <span>{tab.label}</span>
              </button>
            );
          })}
        </nav>

        <button
          type="button"
          onClick={onClose}
          title="收起手账"
          aria-label="收起手账"
          className="flex size-7 shrink-0 items-center justify-center rounded-[var(--r-sm)] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </header>

      <div className="flex min-h-0 flex-1 flex-col p-3" role="tabpanel">
        {activeTab === 'notes' ? (
          <NotesTab />
        ) : activeTab === 'annotations' ? (
          <JournalTabPlaceholder title="批注清单" icon={MessageSquare} />
        ) : activeTab === 'foreshadows' ? (
          <JournalTabPlaceholder title="伏笔台账" icon={Diamond} />
        ) : (
          <JournalTabPlaceholder title="写作体检" icon={Activity} />
        )}
      </div>
    </div>
  );
}

function JournalTabPlaceholder({
  title,
  icon: Icon,
}: {
  title: string;
  icon: React.ComponentType<{ className?: string }>;
}) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-2.5 rounded-[var(--r-md)] border border-dashed border-[var(--line)] px-4 text-center">
      <Icon className="size-5 text-[var(--muted)]/75" aria-hidden />
      <span className="text-[12.5px] font-medium text-[var(--muted)]">{title}</span>
    </div>
  );
}
