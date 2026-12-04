import { BookMarked, BookOpenText, Sparkles, X } from 'lucide-react';

import { AssistantConfirmModal } from '@/components/assistant/assistant-confirm-modal';
import { DictionaryTab } from '@/components/assistant/dictionary-tab';
import { PocketTab } from '@/components/assistant/pocket-tab';
import { Modal, ModalContent, ModalTitle } from '@/components/ui/modal';
import { cn } from '@/lib/utils';
import { useAssistantStore } from '@/stores/assistant';
import type { AssistantTab } from '@/types/ipc';

/**
 * 可扩展页签注册表：当前呈现「锦囊」与「描法词典」，
 * 预留未来新增本地 Embedding「据意查词」（`semantic`）的统一扩展位。
 */
const ASSISTANT_TABS: Array<{
  id: AssistantTab;
  label: string;
  icon: typeof Sparkles;
}> = [
  { id: 'pocket', label: '锦囊', icon: Sparkles },
  { id: 'dictionary', label: '描法词典', icon: BookOpenText },
];

/**
 * 「写作辅助」核心面板（V2-S3-FR-1.1 ~ FR-1.3）：
 * - `variant="drawer"`：工作台右侧推挤式抽屉，顶栏风格与「手账」统一，仅保留紧凑页签、保存指示与收起按钮；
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
  const saveState = useAssistantStore((s) => s.saveState);
  const saveError = useAssistantStore((s) => s.saveError);
  const setActiveTab = useAssistantStore((s) => s.setActiveTab);

  const isDrawer = variant === 'drawer';

  return (
    <section
      aria-label="写作辅助"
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
              <span className="mewse-assistant-brand-text">写作辅助</span>
            </div>
          ) : null}

          <nav
            role="tablist"
            aria-label="写作辅助模块"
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
                  <Icon className="size-3.5 shrink-0" aria-hidden />
                  <span>{tab.label}</span>
                </button>
              );
            })}
          </nav>
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {saveState === 'error' ? (
            <span
              title={saveError ?? '保存失败'}
              className="flex items-center gap-1 text-[11px] text-[var(--danger)]"
            >
              <span className="size-1.5 rounded-full bg-[var(--danger)]" aria-hidden />
              {!isDrawer ? <span>保存异常</span> : null}
            </span>
          ) : (
            <span
              title={saveState === 'saving' ? '正在保存…' : '已保存'}
              className="flex items-center gap-1.5 text-[11px] text-[var(--muted)]"
            >
              <span
                aria-hidden
                className={cn(
                  'size-1.5 rounded-full',
                  saveState === 'saving' ? 'bg-[var(--sync-warn)]' : 'bg-[var(--sync-ok)]',
                )}
              />
              {!isDrawer ? <span>{saveState === 'saving' ? '保存中…' : '已保存'}</span> : null}
            </span>
          )}

          <button
            type="button"
            onClick={onClose}
            title={isDrawer ? '收起写作辅助' : '关闭写作辅助'}
            aria-label={isDrawer ? '收起写作辅助' : '关闭写作辅助'}
            className="flex size-7 shrink-0 items-center justify-center rounded-[var(--r-sm)] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      </header>

      <div className="flex min-h-0 flex-1 flex-col" role="tabpanel">
        {activeTab === 'pocket' ? <PocketTab /> : <DictionaryTab />}
      </div>

      <AssistantConfirmModal />
    </section>
  );
}

/**
 * 书架首页「写作辅助」居中模态弹窗：
 * 无正文编辑区的书架场景下以宽敞居中弹窗呈现锦囊与描法词典。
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
        <ModalTitle className="sr-only">写作辅助</ModalTitle>
        <AssistantPanel variant="modal" onClose={() => setLibraryOpen(false)} />
      </ModalContent>
    </Modal>
  );
}
