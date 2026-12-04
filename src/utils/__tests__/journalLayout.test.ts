import { describe, expect, it } from 'vitest';

import {
  ASSISTANT_MAX_WIDTH,
  ASSISTANT_MIN_WIDTH,
  evaluateJournalSpace,
} from '@/utils/journalLayout';
import { formatShortcut, isJournalShortcut } from '@/utils/shortcuts';

describe('手账空间共生守卫与快捷键判定', () => {
  it('宽屏展开手账时保持目录与画布同时舒展', () => {
    const res = evaluateJournalSpace({
      viewportWidth: 1440,
      sidebarCollapsed: false,
      journalWidth: 348,
      studioDocked: false,
      studioDockWidthPct: 50,
      splitOpen: false,
    });
    expect(res.autoCollapseSidebar).toBe(false);
    expect(res.blocked).toBe(false);
    expect(res.editorWidth).toBeGreaterThan(700);
  });

  it('中等偏窄窗口展开手账时优先自动折叠左侧目录树', () => {
    const res = evaluateJournalSpace({
      viewportWidth: 960,
      sidebarCollapsed: false,
      journalWidth: 348,
      studioDocked: false,
      studioDockWidthPct: 50,
      splitOpen: false,
    });
    expect(res.autoCollapseSidebar).toBe(true);
    expect(res.blocked).toBe(false);
    expect(res.editorWidth).toBeGreaterThanOrEqual(340);
  });

  it('同时存在停靠设定台且窗口极窄时阻止挤压并提示原因', () => {
    const res = evaluateJournalSpace({
      viewportWidth: 1000,
      sidebarCollapsed: true,
      journalWidth: 360,
      studioDocked: true,
      studioDockWidthPct: 50,
      splitOpen: false,
    });
    expect(res.blocked).toBe(true);
    expect(res.reason).toContain('设定台');
  });

  it('写作辅助右侧抽屉复用空间守卫与定制阻塞提示', () => {
    const res = evaluateJournalSpace({
      viewportWidth: 1000,
      sidebarCollapsed: true,
      journalWidth: 380,
      studioDocked: true,
      studioDockWidthPct: 50,
      splitOpen: false,
      drawerLabel: '写作辅助',
      minWidth: ASSISTANT_MIN_WIDTH,
      maxWidth: ASSISTANT_MAX_WIDTH,
    });
    expect(res.blocked).toBe(true);
    expect(res.reason).toContain('写作辅助');
  });

  it('识别手账快捷键 Ctrl/Cmd + Shift + J 并格式化跨平台提示', () => {
    expect(formatShortcut('journal', false)).toBe('Ctrl + Shift + J');
    expect(formatShortcut('journal', true)).toBe('⌘⇧J');
    expect(
      isJournalShortcut({
        key: 'J',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: true,
      }),
    ).toBe(true);
    expect(
      isJournalShortcut({
        key: 'j',
        ctrlKey: false,
        metaKey: true,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(false);
  });
});
