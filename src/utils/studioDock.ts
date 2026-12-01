/**
 * 设定台（Studio）VS Code 风格拖拽停靠热区判定与悬浮定位工具。
 *
 * 与 Rust 桌面壳 `mewse_core::studio::dock::hit_test_dock_zone` 保持 100% 同源几何规则：
 * - 有效视口：优先取主窗口完整矩形（含左侧目录、顶栏、底栏）并外扩 16px 外缘容差，未传时回退 stage；
 * - 左侧边缘：`point.x <= stage.left + clamp(stage.width * 0.25, 140, 320)`（含左目录与左上顶栏）→ `'left'`
 * - 右侧边缘：`point.x >= stage.left + stage.width - edgeW`（含右上顶栏）→ `'right'`
 * - 顶部中央：非左右边缘且 `point.y <= stage.top + clamp(stage.height * 0.10, 48, 72)`（含顶栏中央）→ `'top'`
 * - 窄窗口守卫：分屏最小舞台宽度 650px；不足时若展开了左侧目录且折叠后（+204px）达标则自动折叠目录，否则阻塞停靠。
 */

export type StudioDockZone = 'left' | 'right' | 'top';

export interface StudioDockPreview {
  zone: StudioDockZone | null;
  blocked: boolean;
  reason: string | null;
  autoCollapseSidebar: boolean;
}

export interface StageRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

export const STUDIO_DOCK_MIN_STAGE_WIDTH = 650;
export const SIDEBAR_EXPANDED_EXTRA_WIDTH = 204;
export const DOCK_OUTER_TOLERANCE_PX = 16;

export const EMPTY_DOCK_PREVIEW: StudioDockPreview = {
  zone: null,
  blocked: false,
  reason: null,
  autoCollapseSidebar: false,
};

function clamp(val: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, val));
}

/** 判定当前指针相对主窗口与写作舞台命中的停靠热区与可用性。 */
export function resolveStudioDockZone(
  point: { x: number; y: number },
  stage: StageRect | null,
  options: { sidebarCollapsed: boolean; viewport?: StageRect | null },
): StudioDockPreview {
  if (!stage || stage.width <= 0 || stage.height <= 0) {
    return EMPTY_DOCK_PREVIEW;
  }

  const vp =
    options.viewport && options.viewport.width > 0 && options.viewport.height > 0
      ? options.viewport
      : stage;

  if (
    point.x < vp.left - DOCK_OUTER_TOLERANCE_PX ||
    point.x > vp.left + vp.width + DOCK_OUTER_TOLERANCE_PX ||
    point.y < vp.top - DOCK_OUTER_TOLERANCE_PX ||
    point.y > vp.top + vp.height + DOCK_OUTER_TOLERANCE_PX
  ) {
    return EMPTY_DOCK_PREVIEW;
  }

  const { left, top, width, height } = stage;
  const edgeW = clamp(width * 0.25, 140, 320);
  const topH = clamp(height * 0.1, 48, 72);

  let zone: StudioDockZone | null = null;
  if (point.x <= left + edgeW) {
    zone = 'left';
  } else if (point.x >= left + width - edgeW) {
    zone = 'right';
  } else if (point.y <= top + topH) {
    zone = 'top';
  }

  if (!zone) {
    return EMPTY_DOCK_PREVIEW;
  }

  if ((zone === 'left' || zone === 'right') && width < STUDIO_DOCK_MIN_STAGE_WIDTH) {
    if (!options.sidebarCollapsed && width + SIDEBAR_EXPANDED_EXTRA_WIDTH >= STUDIO_DOCK_MIN_STAGE_WIDTH) {
      return {
        zone,
        blocked: false,
        reason: null,
        autoCollapseSidebar: true,
      };
    }
    return {
      zone,
      blocked: true,
      reason: '窗口较窄，无法停靠分屏',
      autoCollapseSidebar: false,
    };
  }

  return {
    zone,
    blocked: false,
    reason: null,
    autoCollapseSidebar: false,
  };
}

/** 计算设定台从主窗口拖出变成悬浮窗时，顶栏水平居中对齐指针的锚定坐标。 */
export function computeFloatingAnchorRect(
  cursor: { x: number; y: number },
  viewport: { width: number; height: number },
  size: { w: number; h: number },
): { x: number; y: number } {
  const margin = 12;
  const maxX = Math.max(margin, viewport.width - size.w - margin);
  const maxY = Math.max(margin, viewport.height - size.h - margin);
  const x = clamp(Math.round(cursor.x - size.w / 2), margin, maxX);
  const y = clamp(Math.round(cursor.y - 22), margin, maxY);
  return { x, y };
}
