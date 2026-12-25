/**
 * 兼容入口：保留旧版 `openJournalDrawer` / `openAssistantDrawer` 导出，
 * 底层委托给统一的 `useJournalStore` / `useAssistantStore`（含主窗单槽位互斥）。
 */

import { useAssistantStore } from '@/stores/assistant';
import { useJournalStore } from '@/stores/journal';

/** 展开「手账」（停靠态会自动替换主窗当前停靠面板，悬浮态则直接激活独立窗）。 */
export function openJournalDrawer(persist = true): void {
  void useJournalStore.getState().setOpen(true, persist);
}

/** 展开「锦囊」（停靠态会自动替换主窗当前停靠面板，悬浮态则直接激活独立窗）。 */
export function openAssistantDrawer(persist = true): void {
  void useAssistantStore.getState().setWorkbenchOpen(true, persist);
}
