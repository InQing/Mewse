import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { getMascotRingSkills } from '@/ai/skills';
import { MewseMascot, type MascotState } from '@/components/mascot/mewse-mascot';
import { cn } from '@/lib/utils';
import { useSettingsStore } from '@/stores';
import { useMuseStore } from '@/stores/muse';
import {
  MASCOT_DOCK_HEIGHT,
  MASCOT_DOCK_WIDTH,
  MASCOT_SIZE,
  clampMascotDragPosition,
  computeMascotDockedPosition,
  computeSkillRingLayout,
  resolveDropSnap,
} from '@/utils/mascotGeometry';

const HOVER_OPEN_DELAY_MS = 180;
const HOVER_CLOSE_DELAY_MS = 320;
const AWAKE_WARM_MS = 3000;
const DONE_HOLD_MS = 2600;
const ERROR_HOLD_MS = 6000;
const DRAG_THRESHOLD_PX = 6;

/**
 * 工作台魔法小黑猫「Mewse」交互宿主与边缘感知弧形技能环（V3 阶段一 S1-4）。
 *
 * - 定位基准为正文画布容器（`containerRef`），右侧停靠面板打开时自动收缩贴合不压内容；
 * - 五态优先级：`thinking > error (6s 或交互解除) > done (2.6s) > awake > sleeping`；
 * - 6px 欧氏位移区分单击与拖拽，松手按水平中线弹性吸附左/右边缘并持久化；
 * - 展开态渲染透明 SVG 扇形安全走廊连接猫体与各技能图标，杜绝鼠标穿越空隙闪退；
 * - 全链路在 `onPointerDown` / `onMouseDown` 调用 `preventDefault()`，保护编辑器焦点与划词选区。
 */
export function MascotDock({
  containerRef,
  focusMode,
  onOpenMuse,
  onOpenModelSettings,
}: {
  containerRef: React.RefObject<HTMLDivElement | null>;
  focusMode: boolean;
  onOpenMuse: () => void;
  onOpenModelSettings: () => void;
}) {
  const mascotPrefs = useSettingsStore((s) => s.mascotPrefs);
  const updateMascotPrefs = useSettingsStore((s) => s.updateMascotPrefs);
  const isStreaming = useMuseStore((s) => s.isStreaming);
  const lastOutcome = useMuseStore((s) => s.lastOutcome);
  const museOpen = useMuseStore((s) => s.prefs.open);
  const clearLastOutcome = useMuseStore((s) => s.clearLastOutcome);

  const [bounds, setBounds] = useState({ width: 960, height: 720 });
  const [ringOpen, setRingOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [awakeWarm, setAwakeWarm] = useState(false);
  const [dragging, setDragging] = useState(false);
  const [dragPos, setDragPos] = useState<{ left: number; top: number } | null>(null);
  const [nowTick, setNowTick] = useState(() => Date.now());

  const hoverOpenTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverCloseTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const awakeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startClientX: number;
    startClientY: number;
    startLeft: number;
    startTop: number;
    moved: boolean;
  } | null>(null);

  const skills = useMemo(() => getMascotRingSkills(), []);

  // 实时跟踪正文画布容器尺寸，停靠右侧面板或缩放窗口时即时重算边缘吸附坐标。
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        setBounds({ width: rect.width, height: rect.height });
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') {
      window.addEventListener('resize', measure);
      return () => window.removeEventListener('resize', measure);
    }
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    return () => observer.disconnect();
  }, [containerRef]);

  // 专注模式进入时立即收起弧形技能环与悬停计时器（绝不中断后台 AI 请求）。
  useEffect(() => {
    if (!focusMode) return;
    if (hoverOpenTimerRef.current) clearTimeout(hoverOpenTimerRef.current);
    if (hoverCloseTimerRef.current) clearTimeout(hoverCloseTimerRef.current);
    setRingOpen(false);
    setHovered(false);
  }, [focusMode]);

  // 全局 Escape 优先收起展开中的弧形技能环。
  useEffect(() => {
    if (!ringOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        setRingOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [ringOpen]);

  // 定时刷新 done/error 自动回落。
  useEffect(() => {
    if (!lastOutcome) return;
    const ttl =
      lastOutcome.kind === 'error'
        ? ERROR_HOLD_MS
        : lastOutcome.kind === 'done'
          ? DONE_HOLD_MS
          : 0;
    if (ttl <= 0) return;
    const remaining = ttl - (Date.now() - lastOutcome.at);
    if (remaining <= 0) return;
    const timer = setTimeout(() => setNowTick(Date.now()), remaining + 20);
    return () => clearTimeout(timer);
  }, [lastOutcome]);

  const boundsRef = useRef(bounds);
  boundsRef.current = bounds;
  const updateMascotPrefsRef = useRef(updateMascotPrefs);
  updateMascotPrefsRef.current = updateMascotPrefs;
  const dragCleanupRef = useRef<(() => void) | null>(null);

  // 清理组件卸载时的全部计时器与可能残留的拖拽监听。
  useEffect(() => {
    return () => {
      if (hoverOpenTimerRef.current) clearTimeout(hoverOpenTimerRef.current);
      if (hoverCloseTimerRef.current) clearTimeout(hoverCloseTimerRef.current);
      if (awakeTimerRef.current) clearTimeout(awakeTimerRef.current);
      dragCleanupRef.current?.();
    };
  }, []);

  const bumpAwakeWarm = useCallback(() => {
    setAwakeWarm(true);
    if (awakeTimerRef.current) clearTimeout(awakeTimerRef.current);
    awakeTimerRef.current = setTimeout(() => {
      awakeTimerRef.current = null;
      setAwakeWarm(false);
    }, AWAKE_WARM_MS);
  }, []);

  const clearHoverTimers = useCallback(() => {
    if (hoverOpenTimerRef.current) {
      clearTimeout(hoverOpenTimerRef.current);
      hoverOpenTimerRef.current = null;
    }
    if (hoverCloseTimerRef.current) {
      clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
  }, []);

  const dismissTransientOutcome = useCallback(() => {
    if (lastOutcome && (lastOutcome.kind === 'error' || lastOutcome.kind === 'done')) {
      clearLastOutcome();
    }
  }, [clearLastOutcome, lastOutcome]);

  const dockedPos = useMemo(
    () =>
      computeMascotDockedPosition({
        containerWidth: bounds.width,
        containerHeight: bounds.height,
        edge: mascotPrefs.edge,
        offsetYRatio: mascotPrefs.offsetYRatio,
      }),
    [bounds.width, bounds.height, mascotPrefs.edge, mascotPrefs.offsetYRatio],
  );

  const activeLeft = dragging && dragPos ? dragPos.left : dockedPos.left;
  const activeTop = dragging && dragPos ? dragPos.top : dockedPos.top;
  const activeCx = activeLeft + MASCOT_DOCK_WIDTH / 2;
  const activeCy = activeTop + MASCOT_DOCK_HEIGHT / 2;

  const ringLayout = useMemo(
    () =>
      computeSkillRingLayout({
        cx: activeCx,
        cy: activeCy,
        edge: mascotPrefs.edge,
        containerWidth: bounds.width,
        containerHeight: bounds.height,
        count: skills.length,
      }),
    [activeCx, activeCy, mascotPrefs.edge, bounds.width, bounds.height, skills.length],
  );

  const ageMs = lastOutcome ? nowTick - lastOutcome.at : Infinity;
  const activeError = lastOutcome?.kind === 'error' && ageMs < ERROR_HOLD_MS;
  const activeDone = lastOutcome?.kind === 'done' && ageMs < DONE_HOLD_MS;

  const mascotState: MascotState = isStreaming
    ? 'thinking'
    : activeError
      ? 'error'
      : activeDone
        ? 'done'
        : ringOpen || hovered || dragging || focused || awakeWarm
          ? 'awake'
          : 'sleeping';

  const badgeTone: 'thinking' | 'done' | 'error' | null = isStreaming
    ? 'thinking'
    : activeError
      ? 'error'
      : activeDone && !museOpen
        ? 'done'
        : null;

  const handleZonePointerEnter = () => {
    if (focusMode || dragging) return;
    if (hoverCloseTimerRef.current) {
      clearTimeout(hoverCloseTimerRef.current);
      hoverCloseTimerRef.current = null;
    }
    setHovered(true);
    bumpAwakeWarm();
    if (!ringOpen && !hoverOpenTimerRef.current) {
      hoverOpenTimerRef.current = setTimeout(() => {
        hoverOpenTimerRef.current = null;
        if (!dragStateRef.current) {
          setRingOpen(true);
        }
      }, HOVER_OPEN_DELAY_MS);
    }
  };

  const handleZonePointerLeave = () => {
    if (dragging) return;
    if (hoverOpenTimerRef.current) {
      clearTimeout(hoverOpenTimerRef.current);
      hoverOpenTimerRef.current = null;
    }
    setHovered(false);
    bumpAwakeWarm();
    if (hoverCloseTimerRef.current) clearTimeout(hoverCloseTimerRef.current);
    hoverCloseTimerRef.current = setTimeout(() => {
      hoverCloseTimerRef.current = null;
      setRingOpen(false);
    }, HOVER_CLOSE_DELAY_MS);
  };

  const handleTriggerPointerDown = (event: React.PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0 || focusMode) return;
    // 严格阻止夺取 ProseMirror 焦点与划词选区。
    event.preventDefault();
    clearHoverTimers();
    dismissTransientOutcome();
    bumpAwakeWarm();
    dragCleanupRef.current?.();

    const drag = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      startClientY: event.clientY,
      startLeft: dockedPos.left,
      startTop: dockedPos.top,
      moved: false,
    };
    dragStateRef.current = drag;

    const cleanup = () => {
      window.removeEventListener('pointermove', onWindowMove, true);
      window.removeEventListener('pointerup', onWindowUp, true);
      window.removeEventListener('pointercancel', onWindowCancel, true);
      if (dragCleanupRef.current === cleanup) {
        dragCleanupRef.current = null;
      }
    };

    const finish = (clientX: number, clientY: number, cancelled: boolean) => {
      if (dragStateRef.current !== drag) return;
      dragStateRef.current = null;
      cleanup();

      if (drag.moved) {
        setDragging(false);
        setDragPos(null);
        if (!cancelled) {
          const b = boundsRef.current;
          const clamped = clampMascotDragPosition({
            left: drag.startLeft + (clientX - drag.startClientX),
            top: drag.startTop + (clientY - drag.startClientY),
            containerWidth: b.width,
            containerHeight: b.height,
          });
          const snap = resolveDropSnap({
            left: clamped.left,
            top: clamped.top,
            containerWidth: b.width,
            containerHeight: b.height,
          });
          updateMascotPrefsRef.current({ edge: snap.edge, offsetYRatio: snap.offsetYRatio }, true);
        }
        bumpAwakeWarm();
        return;
      }

      if (!cancelled) {
        setRingOpen((prev) => !prev);
        bumpAwakeWarm();
      }
    };

    const onWindowMove = (ev: PointerEvent) => {
      if (ev.pointerId !== drag.pointerId) return;
      const dx = ev.clientX - drag.startClientX;
      const dy = ev.clientY - drag.startClientY;
      if (!drag.moved) {
        if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
        drag.moved = true;
        setDragging(true);
        setRingOpen(false);
      }
      const b = boundsRef.current;
      const clamped = clampMascotDragPosition({
        left: drag.startLeft + dx,
        top: drag.startTop + dy,
        containerWidth: b.width,
        containerHeight: b.height,
      });
      setDragPos({ left: clamped.left, top: clamped.top });
    };

    const onWindowUp = (ev: PointerEvent) => {
      if (ev.pointerId !== drag.pointerId) return;
      finish(ev.clientX, ev.clientY, false);
    };

    const onWindowCancel = (ev: PointerEvent) => {
      if (ev.pointerId !== drag.pointerId) return;
      finish(ev.clientX, ev.clientY, true);
    };

    dragCleanupRef.current = cleanup;
    window.addEventListener('pointermove', onWindowMove, true);
    window.addEventListener('pointerup', onWindowUp, true);
    window.addEventListener('pointercancel', onWindowCancel, true);
  };

  const runSkill = (skillId: string) => {
    const target = skills.find((s) => s.id === skillId);
    if (!target) return;
    clearHoverTimers();
    dismissTransientOutcome();
    setRingOpen(false);
    void target.run({
      openMusePanel: onOpenMuse,
      openModelSettingsModal: onOpenModelSettings,
    });
  };

  if (!mascotPrefs.visible) return null;

  const corridorSize = ringLayout.corridorRadius * 2;

  return (
    <div
      data-mascot-dock="true"
      data-mascot-edge={mascotPrefs.edge}
      data-mascot-ring-open={ringOpen ? 'true' : 'false'}
      data-dragging={dragging ? 'true' : 'false'}
      onPointerEnter={handleZonePointerEnter}
      onPointerLeave={handleZonePointerLeave}
      onMouseDown={(e) => e.preventDefault()}
      style={
        {
          left: activeLeft,
          top: activeTop,
          '--mascot-dock-width': `${MASCOT_DOCK_WIDTH}px`,
          '--mascot-dock-height': `${MASCOT_DOCK_HEIGHT}px`,
        } as CSSProperties
      }
      className={cn(
        'mewse-mascot-dock',
        focusMode ? 'pointer-events-none opacity-0' : 'opacity-100',
      )}
    >
      {/* 透明扇形安全走廊：仅展开态激活，连接猫体与弧形按钮避免穿越空隙闪退 */}
      {ringOpen && !dragging && ringLayout.corridorPath ? (
        <svg
          width={corridorSize}
          height={corridorSize}
          viewBox={`${-ringLayout.corridorRadius} ${-ringLayout.corridorRadius} ${corridorSize} ${corridorSize}`}
          aria-hidden="true"
          data-mascot-corridor="true"
          onMouseDown={(e) => e.preventDefault()}
          onPointerDown={(e) => e.preventDefault()}
          style={{
            position: 'absolute',
            left: MASCOT_DOCK_WIDTH / 2 - ringLayout.corridorRadius,
            top: MASCOT_DOCK_HEIGHT / 2 - ringLayout.corridorRadius,
            pointerEvents: 'none',
            overflow: 'visible',
          }}
        >
          <path
            d={ringLayout.corridorPath}
            fill="transparent"
            style={{ pointerEvents: 'auto' }}
          />
        </svg>
      ) : null}

      {/* 弧形技能按钮环（按 order 排列，边缘感知防裁切） */}
      {skills.map((skill, idx) => {
        const Icon = skill.icon;
        const iconVariant = skill.iconVariant ?? 'glyph';
        const isCharm = iconVariant === 'charm';
        const point = ringLayout.points[idx];
        const style = {
          '--skill-dx': `${point?.dx ?? 0}px`,
          '--skill-dy': `${point?.dy ?? 0}px`,
          '--skill-delay': `${ringOpen ? idx * 32 : 0}ms`,
          '--skill-float-delay': `${idx * 0.6}s`,
        } as CSSProperties;

        return (
          <button
            key={skill.id}
            type="button"
            data-mascot-skill={skill.id}
            data-icon-variant={iconVariant}
            data-open={ringOpen && !dragging && !focusMode ? 'true' : 'false'}
            aria-label={skill.label}
            title={skill.label}
            tabIndex={ringOpen && !focusMode ? 0 : -1}
            style={style}
            onMouseDown={(e) => e.preventDefault()}
            onPointerDown={(e) => e.preventDefault()}
            onClick={(e) => {
              e.stopPropagation();
              runSkill(skill.id);
            }}
            className="mewse-mascot-skill-btn"
          >
            {isCharm ? (
              <span className="mewse-mascot-skill-charm" aria-hidden="true">
                <Icon className="size-[34px]" aria-hidden />
              </span>
            ) : (
              <Icon className="size-4" aria-hidden />
            )}
            <span className="mewse-mascot-skill-label">{skill.label}</span>
          </button>
        );
      })}

      {/* 魔法小黑猫本体触发器 */}
      <button
        type="button"
        data-mascot-trigger="true"
        aria-label="魔法小黑猫 Mewse"
        aria-expanded={ringOpen}
        aria-haspopup="menu"
        tabIndex={focusMode ? -1 : 0}
        onMouseDown={(e) => e.preventDefault()}
        onPointerDown={handleTriggerPointerDown}
        onFocus={() => {
          setFocused(true);
          bumpAwakeWarm();
        }}
        onBlur={() => setFocused(false)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            dismissTransientOutcome();
            setRingOpen((prev) => !prev);
            bumpAwakeWarm();
          } else if (e.key === 'Escape' && ringOpen) {
            e.preventDefault();
            setRingOpen(false);
          }
        }}
        className="mewse-mascot-trigger"
      >
        <MewseMascot state={mascotState} size={MASCOT_SIZE} decorative />
        {badgeTone ? (
          <span
            aria-hidden
            data-tone={badgeTone}
            className="mewse-mascot-badge"
          />
        ) : null}
      </button>
    </div>
  );
}
