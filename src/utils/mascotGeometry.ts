/**
 * 魔法小黑猫「Mewse」工作台边缘停靠与边缘感知弧形技能环几何纯函数（V3 阶段一）。
 *
 * 约定屏幕坐标系：右为 `0°`，下为 `+90°`，左为 `180°`，上为 `-90°`。
 */

import type { MascotEdge } from '@/types/ipc';

/** 立绘渲染边长（保持 1:1 居中坐标系，避免五态切换跳动）。 */
export const MASCOT_SIZE = 120;
/** 贴合猫体真实非透明剪影（约 82×98）的紧凑停靠容器尺寸，抵消原图四周透明留白。 */
export const MASCOT_DOCK_WIDTH = 92;
export const MASCOT_DOCK_HEIGHT = 106;
export const MASCOT_MARGIN = 4;
/** 避让工作台 44px 单章顶部章节栏。 */
export const MASCOT_TOP_SAFE_INSET = 52;
export const RING_RADIUS = 78;
export const SKILL_BUTTON_SIZE = 36;
export const VIEWPORT_CLAMP_MARGIN = 12;
export const CORRIDOR_EXTRA_RADIUS = 28;
export const CORRIDOR_PADDING_DEG = 18;

export interface MascotPosition {
  left: number;
  top: number;
  cx: number;
  cy: number;
}

export interface SkillRingPoint {
  index: number;
  angleDeg: number;
  /** 相对于画布容器左上角的最终安全中心 X。 */
  x: number;
  /** 相对于画布容器左上角的最终安全中心 Y。 */
  y: number;
  /** 相对于猫体中心的水平偏移。 */
  dx: number;
  /** 相对于猫体中心的垂直偏移。 */
  dy: number;
}

export interface SkillRingLayout {
  baseAngleDeg: number;
  stepAngleDeg: number;
  corridorRadius: number;
  corridorPath: string;
  points: SkillRingPoint[];
}

function clamp(value: number, min: number, max: number): number {
  if (min > max) return (min + max) / 2;
  return Math.max(min, Math.min(max, value));
}

function toRad(deg: number): number {
  return (deg * Math.PI) / 180;
}

function resolveTopBounds(containerHeight: number): { topMin: number; topMax: number } {
  const safeBottomMax = Math.max(
    MASCOT_MARGIN,
    containerHeight - MASCOT_DOCK_HEIGHT - MASCOT_MARGIN,
  );
  const topMin = Math.min(MASCOT_TOP_SAFE_INSET, safeBottomMax);
  const topMax = Math.max(topMin, safeBottomMax);
  return { topMin, topMax };
}

/** 计算停靠状态下猫体在画布容器内的绝对坐标与中心点。 */
export function computeMascotDockedPosition(params: {
  containerWidth: number;
  containerHeight: number;
  edge: MascotEdge;
  offsetYRatio: number;
}): MascotPosition {
  const { containerWidth, containerHeight, edge, offsetYRatio } = params;
  const safeRatio = Number.isFinite(offsetYRatio) ? clamp(offsetYRatio, 0.06, 0.94) : 0.86;
  const { topMin, topMax } = resolveTopBounds(containerHeight);
  const top = clamp(safeRatio * containerHeight - MASCOT_DOCK_HEIGHT / 2, topMin, topMax);
  const left =
    edge === 'left'
      ? MASCOT_MARGIN
      : Math.max(MASCOT_MARGIN, containerWidth - MASCOT_DOCK_WIDTH - MASCOT_MARGIN);
  return {
    left,
    top,
    cx: left + MASCOT_DOCK_WIDTH / 2,
    cy: top + MASCOT_DOCK_HEIGHT / 2,
  };
}

/** 限制拖拽中的猫体不超出画布安全边界（含顶部章节栏避让）。 */
export function clampMascotDragPosition(params: {
  left: number;
  top: number;
  containerWidth: number;
  containerHeight: number;
}): MascotPosition {
  const { left, top, containerWidth, containerHeight } = params;
  const maxLeft = Math.max(MASCOT_MARGIN, containerWidth - MASCOT_DOCK_WIDTH - MASCOT_MARGIN);
  const { topMin, topMax } = resolveTopBounds(containerHeight);
  const nextLeft = clamp(left, MASCOT_MARGIN, maxLeft);
  const nextTop = clamp(top, topMin, topMax);
  return {
    left: nextLeft,
    top: nextTop,
    cx: nextLeft + MASCOT_DOCK_WIDTH / 2,
    cy: nextTop + MASCOT_DOCK_HEIGHT / 2,
  };
}

/** 拖拽松手时依据水平中线吸附左/右边缘并归一化纵向比例。 */
export function resolveDropSnap(params: {
  left: number;
  top: number;
  containerWidth: number;
  containerHeight: number;
}): { edge: MascotEdge; offsetYRatio: number } {
  const { left, top, containerWidth, containerHeight } = params;
  const cx = left + MASCOT_DOCK_WIDTH / 2;
  const cy = top + MASCOT_DOCK_HEIGHT / 2;
  const edge: MascotEdge = cx < containerWidth / 2 ? 'left' : 'right';
  const rawRatio = containerHeight > 0 ? cy / containerHeight : 0.86;
  const offsetYRatio = Math.round(clamp(rawRatio, 0.06, 0.94) * 10_000) / 10_000;
  return { edge, offsetYRatio };
}

/** 确定边缘感知扇形基础展开角（屏幕坐标）。 */
export function resolveBaseArcAngleDeg(
  edge: MascotEdge,
  cy: number,
  containerHeight: number,
): number {
  const isTopZone = cy < 0.28 * containerHeight;
  const isBottomZone = cy > 0.72 * containerHeight;
  if (edge === 'right') {
    if (isBottomZone) return 225;
    if (isTopZone) return 135;
    return 180;
  }
  if (isBottomZone) return -45;
  if (isTopZone) return 45;
  return 0;
}

/** 生成以 `(0, 0)` 为圆心的 SVG 扇形安全走廊路径（`fill="transparent"`，`pointer-events: auto`）。 */
export function buildSectorCorridorPath(
  radius: number,
  startAngleDeg: number,
  endAngleDeg: number,
): string {
  const sweep = endAngleDeg - startAngleDeg;
  if (sweep >= 359) {
    return `M ${-radius} 0 A ${radius} ${radius} 0 1 0 ${radius} 0 A ${radius} ${radius} 0 1 0 ${-radius} 0 Z`;
  }
  const startRad = toRad(startAngleDeg);
  const endRad = toRad(endAngleDeg);
  const x1 = +(Math.cos(startRad) * radius).toFixed(2);
  const y1 = +(Math.sin(startRad) * radius).toFixed(2);
  const x2 = +(Math.cos(endRad) * radius).toFixed(2);
  const y2 = +(Math.sin(endRad) * radius).toFixed(2);
  const largeArc = Math.abs(sweep) > 180 ? 1 : 0;
  return `M 0 0 L ${x1} ${y1} A ${radius} ${radius} 0 ${largeArc} 1 ${x2} ${y2} Z`;
}

/** 计算边缘感知弧形技能环各按钮安全坐标及透明扇形缓冲走廊路径。 */
export function computeSkillRingLayout(params: {
  cx: number;
  cy: number;
  edge: MascotEdge;
  containerWidth: number;
  containerHeight: number;
  count: number;
}): SkillRingLayout {
  const { cx, cy, edge, containerWidth, containerHeight, count } = params;
  const baseAngleDeg = resolveBaseArcAngleDeg(edge, cy, containerHeight);
  const corridorRadius = RING_RADIUS + CORRIDOR_EXTRA_RADIUS;

  if (count <= 0) {
    return {
      baseAngleDeg,
      stepAngleDeg: 0,
      corridorRadius,
      corridorPath: '',
      points: [],
    };
  }

  const stepAngleDeg = count <= 1 ? 0 : Math.max(34, Math.min(46, 130 / (count - 1)));
  const halfButton = SKILL_BUTTON_SIZE / 2;
  const minX = VIEWPORT_CLAMP_MARGIN + halfButton;
  const maxX = containerWidth - VIEWPORT_CLAMP_MARGIN - halfButton;
  const minY = VIEWPORT_CLAMP_MARGIN + halfButton;
  const maxY = containerHeight - VIEWPORT_CLAMP_MARGIN - halfButton;

  const points: SkillRingPoint[] = [];
  let minAngle = Infinity;
  let maxAngle = -Infinity;

  for (let i = 0; i < count; i += 1) {
    const angleDeg = baseAngleDeg + (i - (count - 1) / 2) * stepAngleDeg;
    minAngle = Math.min(minAngle, angleDeg);
    maxAngle = Math.max(maxAngle, angleDeg);
    const rad = toRad(angleDeg);
    const rawX = cx + RING_RADIUS * Math.cos(rad);
    const rawY = cy + RING_RADIUS * Math.sin(rad);
    const x = clamp(rawX, minX, maxX);
    const y = clamp(rawY, minY, maxY);
    points.push({
      index: i,
      angleDeg,
      x,
      y,
      dx: +(x - cx).toFixed(2),
      dy: +(y - cy).toFixed(2),
    });
  }

  const corridorPath = buildSectorCorridorPath(
    corridorRadius,
    minAngle - CORRIDOR_PADDING_DEG,
    maxAngle + CORRIDOR_PADDING_DEG,
  );

  return {
    baseAngleDeg,
    stepAngleDeg,
    corridorRadius,
    corridorPath,
    points,
  };
}
