import { describe, expect, it } from 'vitest';

import {
  computeFloatingAnchorRect,
  EMPTY_DOCK_PREVIEW,
  resolveStudioDockZone,
} from '@/utils/studioDock';

describe('studioDock 热区判定与悬浮锚定', () => {
  const stage = { left: 248, top: 56, width: 1000, height: 700 };
  const viewport = { left: 0, top: 0, width: 1248, height: 792 };

  it('命中全窗口左右边缘（含左上/右上顶栏与左目录）、顶部中央与中间安全区', () => {
    // edgeW = clamp(1000 * 0.25, 140, 320) = 250; topH = clamp(700 * 0.1, 48, 72) = 70
    expect(
      resolveStudioDockZone({ x: 300, y: 300 }, stage, { sidebarCollapsed: false, viewport }),
    ).toEqual({
      zone: 'left',
      blocked: false,
      reason: null,
      autoCollapseSidebar: false,
    });

    // 左上角（左目录 + 顶栏高度）命中 left
    expect(
      resolveStudioDockZone({ x: 100, y: 20 }, stage, { sidebarCollapsed: false, viewport }),
    ).toEqual({
      zone: 'left',
      blocked: false,
      reason: null,
      autoCollapseSidebar: false,
    });

    expect(
      resolveStudioDockZone({ x: 1120, y: 300 }, stage, { sidebarCollapsed: false, viewport }),
    ).toEqual({
      zone: 'right',
      blocked: false,
      reason: null,
      autoCollapseSidebar: false,
    });

    // 右上角顶栏命中 right
    expect(
      resolveStudioDockZone({ x: 1180, y: 20 }, stage, { sidebarCollapsed: false, viewport }),
    ).toEqual({
      zone: 'right',
      blocked: false,
      reason: null,
      autoCollapseSidebar: false,
    });

    // 外缘 16px 贴边容差内命中 right
    expect(
      resolveStudioDockZone({ x: 1258, y: 300 }, stage, { sidebarCollapsed: false, viewport }),
    ).toEqual({
      zone: 'right',
      blocked: false,
      reason: null,
      autoCollapseSidebar: false,
    });

    // 顶部中央（含顶栏中央及舞台顶 10%）命中 top
    expect(
      resolveStudioDockZone({ x: 750, y: 24 }, stage, { sidebarCollapsed: false, viewport }),
    ).toEqual({
      zone: 'top',
      blocked: false,
      reason: null,
      autoCollapseSidebar: false,
    });

    // 中间安全区
    expect(
      resolveStudioDockZone({ x: 750, y: 360 }, stage, { sidebarCollapsed: false, viewport }),
    ).toEqual(EMPTY_DOCK_PREVIEW);

    // 彻底超出窗口外缘容差
    expect(
      resolveStudioDockZone({ x: -30, y: 300 }, stage, { sidebarCollapsed: false, viewport }),
    ).toEqual(EMPTY_DOCK_PREVIEW);

    // 未传 viewport 时兼容沿用 stage 作为外边界
    expect(resolveStudioDockZone({ x: 100, y: 300 }, stage, { sidebarCollapsed: false })).toEqual(
      EMPTY_DOCK_PREVIEW,
    );
  });

  it('窄窗口下支持自动折叠目录或明确阻塞左右停靠，但不阻塞顶部独占', () => {
    const narrowStage = { left: 248, top: 56, width: 560, height: 600 };

    // 目录展开且折叠后 560 + 204 >= 650 → 自动折叠目录放行
    expect(
      resolveStudioDockZone({ x: 300, y: 300 }, narrowStage, { sidebarCollapsed: false }),
    ).toEqual({
      zone: 'left',
      blocked: false,
      reason: null,
      autoCollapseSidebar: true,
    });

    // 目录已折叠仍不足 650 → 阻塞停靠
    expect(
      resolveStudioDockZone({ x: 300, y: 300 }, narrowStage, { sidebarCollapsed: true }),
    ).toEqual({
      zone: 'left',
      blocked: true,
      reason: '窗口较窄，无法停靠分屏',
      autoCollapseSidebar: false,
    });

    // 顶部独占在窄窗下始终可用
    expect(
      resolveStudioDockZone({ x: 520, y: 80 }, narrowStage, { sidebarCollapsed: true }),
    ).toEqual({
      zone: 'top',
      blocked: false,
      reason: null,
      autoCollapseSidebar: false,
    });
  });

  it('悬浮窗锚定坐标居中对齐指针且安全钳位在视口边距内', () => {
    expect(
      computeFloatingAnchorRect({ x: 700, y: 200 }, { width: 1440, height: 900 }, { w: 800, h: 600 }),
    ).toEqual({ x: 300, y: 178 });

    expect(
      computeFloatingAnchorRect({ x: 50, y: 5 }, { width: 1440, height: 900 }, { w: 800, h: 600 }),
    ).toEqual({ x: 12, y: 12 });

    expect(
      computeFloatingAnchorRect(
        { x: 1420, y: 890 },
        { width: 1440, height: 900 },
        { w: 800, h: 600 },
      ),
    ).toEqual({ x: 628, y: 288 });
  });
});
