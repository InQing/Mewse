/**
 * 工作台三面板（设定台 / 手账 / 锦囊）主窗单槽位互斥协调器：
 *
 * - 主窗口内同一时刻仅停靠（`docked`）或独占（`fullscreen`）一个面板；
 * - 任一面板进入停靠/独占态时，自动收起其他正占用主窗槽位的面板（各自保留记忆的形态与比例）；
 * - 独立悬浮窗（`floating`）互不互斥，三个面板可各自独立悬浮共存；
 * - 采用回调注册机制，彻底避免三大 Store 间的循环依赖。
 */

import type { PanelId } from '@/types/ipc';

const mainSlotClosers = new Map<PanelId, () => void>();

/** 各面板 Store 在模块初始化时注册「若当前正占用主窗停靠/独占槽位则收起」的回调。 */
export function registerMainSlotCloser(panelId: PanelId, closeIfOccupyingSlot: () => void): void {
  mainSlotClosers.set(panelId, closeIfOccupyingSlot);
}

/** 某个面板即将占用主窗停靠/独占槽位时调用，自动收起其他正占用该槽位的面板。 */
export function claimMainPanelSlot(winner: PanelId): void {
  for (const [id, closeIfDocked] of mainSlotClosers.entries()) {
    if (id !== winner) {
      closeIfDocked();
    }
  }
}
