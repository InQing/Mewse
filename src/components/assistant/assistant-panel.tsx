import { BookMarked, BookOpenText, Sparkles, WandSparkles, X } from 'lucide-react';

import { AssistantConfirmModal } from '@/components/assistant/assistant-confirm-modal';
import { DictionaryTab } from '@/components/assistant/dictionary-tab';
import { PocketTab } from '@/components/assistant/pocket-tab';
import { SemanticTab } from '@/components/assistant/semantic-tab';
import { Modal, ModalContent, ModalTitle } from '@/components/ui/modal';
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
 * 「锦囊」核心面板（V2-S3-FR-1.1 ~ FR-1.3）：
 * 原「写作辅助」总入口，内含「锦囊妙计」与「描法词典」两大页签。
 * - `variant="drawer"`：工作台右侧推挤式抽屉，顶栏风格与「手账」统一，仅保留紧凑页签与收起按钮；
 *   保存状态不再在顶栏渲染常驻角标，失败信息由操作处的 toast 反馈，避免视觉噪音；
 * - `variant="modal"`：书架页居中模态弹窗内主体，展示完整标题与宽敞双栏布局；
 * - 通过 CSS Container Query (`container-name: assistant`) 自动切换窄宽单栏与宽屏主从分栏。
 */
export function AssistantPanel({
  variant,
  onClose,
}: {
  variant: 'drawer' | 'modal';
  onClose: () => void;
}) {
  const activeTab = useAssistantStore((s) => s.prefs.activeTab);
  const setActiveTab = useAssistantStore((s) => s.setActiveTab);

  const isDrawer = variant === 'drawer';

  return (
    <section
      aria-label="锦囊"
      data-assistant-panel="true"
      data-surface={isDrawer ? 'workbench' : 'library'}
      className="mewse-assistant-shell flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--paper)] text-[var(--ink)]"
    >
      <header
        className={cn(
          'flex shrink-0 items-center justify-between gap-1.5 border-b border-[var(--line)]',
          isDrawer ? 'h-11 bg-[var(--sidebar)] px-2.5' : 'h-12 bg-[var(--topbar)] px-4',
        )}
      >
        <div className="flex min-w-0 flex-1 items-center gap-2.5">
          {!isDrawer ? (
            <div className="flex shrink-0 items-center gap-1.5 text-[13.5px] font-medium text-[var(--ink)]">
              <BookMarked className="size-4 text-[var(--p-action)]" aria-hidden />
              <span className="mewse-assistant-brand-text">锦囊</span>
            </div>
          ) : null}

          <nav
            role="tablist"
            aria-label="锦囊模块"
            className={cn(
              'flex min-w-0 items-center gap-0.5',
              !isDrawer && 'rounded-[var(--r-sm)] bg-[var(--hover)] p-0.5',
            )}
          >
            {ASSISTANT_TABS.map((tab) => {
              const Icon = tab.icon;
              const active = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-assistant-tab={tab.id}
                  onClick={() => setActiveTab(tab.id)}
                  className={cn(
                    'flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap transition-colors',
                    isDrawer
                      ? cn(
                          'rounded-[var(--r-sm)] px-2 text-[12px]',
                          active
                            ? 'bg-[var(--paper)] font-medium text-[var(--ink)] shadow-xs'
                            : 'text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                        )
                      : cn(
                          'rounded-[4px] px-2.5 text-[12.5px]',
                          active
                            ? 'bg-[var(--card)] font-medium text-[var(--ink)] shadow-xs'
                            : 'text-[var(--muted)] hover:text-[var(--ink)]',
                        ),
                  )}
                >
                  <Icon className="mewse-assistant-tab-icon size-3.5 shrink-0" aria-hidden />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          <button
            type="button"
            onClick={onClose}
            title={isDrawer ? '收起锦囊' : '关闭锦囊'}
            aria-label={isDrawer ? '收起锦囊' : '关闭锦囊'}
            className="flex size-7 shrink-0 items-center justify-center rounded-[var(--r-sm)] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col" role="tabpanel">
        {activeTab === 'pocket' ? (
          <PocketTab />
        ) : activeTab === 'dictionary' ? (
          <DictionaryTab />
        ) : (
          <SemanticTab />
        )}
      </div>

      <AssistantConfirmModal />
    </section>
  );
}

/**
 * 书架首页「锦囊」居中模态弹窗：
 * 无正文编辑区的书架场景下以宽敞居中弹窗呈现锦囊妙计与描法词典。
 */
export function AssistantLibraryModal() {
  const libraryOpen = useAssistantStore((s) => s.libraryOpen);
  const confirmState = useAssistantStore((s) => s.confirmState);
  const setLibraryOpen = useAssistantStore((s) => s.setLibraryOpen);

  if (!libraryOpen) return null;

  return (
    <Modal
      open
      onOpenChange={(open) => {
        if (!open && !confirmState) {
          setLibraryOpen(false);
        }
      }}
    >
      <ModalContent
        showClose={false}
        aria-describedby={undefined}
        className="flex h-[min(640px,calc(100dvh-72px))] max-w-[880px] flex-col overflow-hidden p-0"
      >
        <ModalTitle className="sr-only">锦囊</ModalTitle>
        <AssistantPanel variant="modal" onClose={() => setLibraryOpen(false)} />
      </ModalContent>
    </Modal>
  );
}
