import { describe, expect, it } from 'vitest';

import {
  MASCOT_DOCK_WIDTH,
  MASCOT_MARGIN,
  MASCOT_TOP_SAFE_INSET,
  SKILL_BUTTON_SIZE,
  VIEWPORT_CLAMP_MARGIN,
  clampMascotDragPosition,
  computeMascotDockedPosition,
  computeSkillRingLayout,
  resolveBaseArcAngleDeg,
  resolveDropSnap,
} from '@/utils/mascotGeometry';

describe('mascotGeometry 边缘感知弧形技能环几何计算', () => {
  it('左右边缘上/中/下三段基准角精准镜像', () => {
    expect(resolveBaseArcAngleDeg('right', 100, 800)).toBe(135);
    expect(resolveBaseArcAngleDeg('right', 400, 800)).toBe(180);
    expect(resolveBaseArcAngleDeg('right', 700, 800)).toBe(225);

    expect(resolveBaseArcAngleDeg('left', 100, 800)).toBe(45);
    expect(resolveBaseArcAngleDeg('left', 400, 800)).toBe(0);
    expect(resolveBaseArcAngleDeg('left', 700, 800)).toBe(-45);
  });

  it('n = 1..6 动态间隔角处于安全范围，且默认右下角展开不越界', () => {
    const pos = computeMascotDockedPosition({
      containerWidth: 1000,
      containerHeight: 760,
      edge: 'right',
      offsetYRatio: 0.86,
    });
    const layout1 = computeSkillRingLayout({
      cx: pos.cx,
      cy: pos.cy,
      edge: 'right',
      containerWidth: 1000,
      containerHeight: 760,
      count: 1,
    });
    expect(layout1.stepAngleDeg).toBe(0);
    expect(layout1.points[0]?.angleDeg).toBe(225);

    const layout2 = computeSkillRingLayout({
      cx: pos.cx,
      cy: pos.cy,
      edge: 'right',
      containerWidth: 1000,
      containerHeight: 760,
      count: 2,
    });
    expect(layout2.stepAngleDeg).toBe(46);
    expect(layout2.points.map((p) => p.angleDeg)).toEqual([202, 248]);
    expect(layout2.corridorPath).toMatch(/^M 0 0 L .* Z$/);

    const layout6 = computeSkillRingLayout({
      cx: pos.cx,
      cy: pos.cy,
      edge: 'right',
      containerWidth: 1000,
      containerHeight: 760,
      count: 6,
    });
    expect(layout6.stepAngleDeg).toBe(34);
  });

  it('四角位置与极窄画布下全部技能按钮矩形均在安全边界内（零裁切）', () => {
    const cases: Array<{ w: number; h: number; edge: 'left' | 'right'; ratio: number }> = [
      { w: 960, h: 720, edge: 'left', ratio: 0.06 },
      { w: 960, h: 720, edge: 'right', ratio: 0.06 },
      { w: 960, h: 720, edge: 'left', ratio: 0.94 },
      { w: 960, h: 720, edge: 'right', ratio: 0.94 },
      { w: 300, h: 320, edge: 'right', ratio: 0.5 },
    ];
    const half = SKILL_BUTTON_SIZE / 2;

    for (const c of cases) {
      const pos = computeMascotDockedPosition({
        containerWidth: c.w,
        containerHeight: c.h,
        edge: c.edge,
        offsetYRatio: c.ratio,
      });
      const layout = computeSkillRingLayout({
        cx: pos.cx,
        cy: pos.cy,
        edge: c.edge,
        containerWidth: c.w,
        containerHeight: c.h,
        count: 5,
      });
      for (const p of layout.points) {
        expect(p.x - half).toBeGreaterThanOrEqual(VIEWPORT_CLAMP_MARGIN - 0.01);
        expect(p.x + half).toBeLessThanOrEqual(c.w - VIEWPORT_CLAMP_MARGIN + 0.01);
        expect(p.y - half).toBeGreaterThanOrEqual(VIEWPORT_CLAMP_MARGIN - 0.01);
        expect(p.y + half).toBeLessThanOrEqual(c.h - VIEWPORT_CLAMP_MARGIN + 0.01);
      }
    }
  });

  it('拖拽限幅避让顶部章节栏，松手按水平中线精准吸附', () => {
    const clamped = clampMascotDragPosition({
      left: -50,
      top: 0,
      containerWidth: 900,
      containerHeight: 700,
    });
    expect(clamped.top).toBe(MASCOT_TOP_SAFE_INSET);
    expect(clamped.left).toBe(MASCOT_MARGIN);

    const leftSnap = resolveDropSnap({
      left: 120,
      top: 400,
      containerWidth: 900,
      containerHeight: 700,
    });
    expect(leftSnap.edge).toBe('left');
    expect(leftSnap.offsetYRatio).toBeGreaterThanOrEqual(0.06);
    expect(leftSnap.offsetYRatio).toBeLessThanOrEqual(0.94);

    const rightSnap = resolveDropSnap({
      left: 800 - MASCOT_DOCK_WIDTH,
      top: 900,
      containerWidth: 900,
      containerHeight: 700,
    });
    expect(rightSnap.edge).toBe('right');
    expect(rightSnap.offsetYRatio).toBe(0.94);
  });
});
