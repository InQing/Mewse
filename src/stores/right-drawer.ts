/**
 * 工作台右侧共享抽屉槽位互斥协调（手账 ↔ 写作辅助）：
 *
 * - 工作台内「手账」与「写作辅助」统一表现为右侧推挤式抽屉，同一时刻仅展开其一；
 * - 独立模块单向依赖 `useJournalStore` 与 `useAssistantStore`，避免双向引用循环。
 */

import { useAssistantStore } from '@/stores/assistant';
import { useJournalStore } from '@/stores/journal';

/** 展开右侧「手账」抽屉，若「写作辅助」当前处于打开态则先收起。 */
export function openJournalDrawer(persist = true): void {
  const assistant = useAssistantStore.getState();
  if (assistant.prefs.open) {
    assistant.setWorkbenchOpen(false, persist);
  }
  useJournalStore.getState().setOpen(true, persist);
}

/** 展开右侧「写作辅助」抽屉，若「手账」当前处于打开态则先收起。 */
export function openAssistantDrawer(persist = true): void {
  const journal = useJournalStore.getState();
  if (journal.prefs.open) {
    journal.setOpen(false, persist);
  }
  useAssistantStore.getState().setWorkbenchOpen(true, persist);
}
