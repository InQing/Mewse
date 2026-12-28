import { type CSSProperties, useEffect, useId, useRef, useState } from 'react';

import {
  MASCOT_STATE_LABELS,
  MASCOT_TAIL_BASE_SPRITE,
  MASCOT_TAIL_TIP_SPRITE,
  MASCOT_VISUAL_LAYERS,
  MASCOT_VISUAL_SPRITE_MAP,
  type MascotState,
  type MascotVisualLayer,
} from '@/components/mascot/sprites';
import { cn } from '@/lib/utils';

export type { MascotState } from '@/components/mascot/sprites';

type WakePhase = 'idle' | 'half' | 'opening';

const WAKE_HALF_DURATION_MS = 2150;
const WAKE_OPENING_DURATION_MS = 960;

export interface MewseMascotProps {
  /** 当前桌宠逻辑状态（五态共享同一端坐剪影）。 */
  state: MascotState;
  /** 渲染边长（像素），默认 `76`。 */
  size?: number;
  /** `awake` 态是否启用基于 `sleeping` 层的零成本随机眨眼，默认 `true`。 */
  enableBlink?: boolean;
  /** 外层附加类名。 */
  className?: string;
  /** 为 `true` 时作为纯装饰元素隐藏语义标签。 */
  decorative?: boolean;
}

const BLINK_MIN_DELAY_MS = 4200;
const BLINK_MAX_DELAY_MS = 7400;
const BLINK_DURATION_MS = 220;

const FOUR_POINT_STAR_PATH =
  'M0 -1 C0.12 -0.25 0.25 -0.12 1 0 C0.25 0.12 0.12 0.25 0 1 C-0.12 0.25 -0.25 0.12 -1 0 C-0.25 -0.12 -0.12 -0.25 0 -1 Z';

function readPrefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(readPrefersReducedMotion);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return;
    }
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const onChange = (event: MediaQueryListEvent) => setReduced(event.matches);
    setReduced(media.matches);
    media.addEventListener('change', onChange);
    return () => media.removeEventListener('change', onChange);
  }, []);

  return reduced;
}

/**
 * 魔法小黑猫「Mewse」桌宠渲染组件（方案 A + E2 半睁眼起床过渡 + T1 双关节尾巴骨骼）。
 *
 * - 6 张透明 WebP 主体 + 父子双关节尾巴层常驻同坐标系叠层，通过 `opacity` 交叉淡入零跳变切换；
 * - 纯 CSS 硬件加速五态微动效与双关节波浪甩尾，尊重 `prefers-reduced-motion`；
 * - `sleeping → awake` 触发 `half-awake (2150ms：滞留+1s超缓半睁+愣住) → opening (960ms：快睁+灵动甩尾) → idle` 起床动效；
 * - `awake` 态自动复用 `sleeping` 图层实现 220ms 温柔随机眨眼（起床过渡期内暂缓）；
 * - `sleeping`、`thinking` 与 `done` 态按需叠加极轻量 SVG 特效（原地轻亮 `zzz`、星光与弯月柔光，颜色取自主题 Token）。
 */
export function MewseMascot({
  state,
  size = 76,
  enableBlink = true,
  className,
  decorative = false,
}: MewseMascotProps) {
  const uid = useId().replace(/:/g, '');
  const reducedMotion = usePrefersReducedMotion();
  const [isBlinking, setIsBlinking] = useState(false);
  const [wakePhase, setWakePhase] = useState<WakePhase>('idle');
  const prevStateRef = useRef<MascotState>(state);

  // 触发 sleeping → awake 起床过渡（StrictMode 安全：阶段计时器独立挂载于 wakePhase effect）。
  useEffect(() => {
    const prev = prevStateRef.current;
    prevStateRef.current = state;

    if (state !== 'awake' || reducedMotion) {
      setWakePhase('idle');
      return;
    }
    if (prev === 'sleeping') {
      setWakePhase('half');
    }
  }, [state, reducedMotion]);

  useEffect(() => {
    if (state !== 'awake' || reducedMotion || wakePhase === 'idle') {
      return;
    }

    if (wakePhase === 'half') {
      const timer = setTimeout(() => setWakePhase('opening'), WAKE_HALF_DURATION_MS);
      return () => clearTimeout(timer);
    }

    const timer = setTimeout(() => setWakePhase('idle'), WAKE_OPENING_DURATION_MS);
    return () => clearTimeout(timer);
  }, [wakePhase, state, reducedMotion]);

  useEffect(() => {
    if (state !== 'awake' || !enableBlink || reducedMotion || wakePhase !== 'idle') {
      setIsBlinking(false);
      return;
    }

    let cancelled = false;
    let blinkTimer: ReturnType<typeof setTimeout> | undefined;
    let wakeTimer: ReturnType<typeof setTimeout> | undefined;

    const scheduleNextBlink = () => {
      const span = BLINK_MAX_DELAY_MS - BLINK_MIN_DELAY_MS;
      const delay = BLINK_MIN_DELAY_MS + Math.random() * span;
      blinkTimer = setTimeout(() => {
        if (cancelled) return;
        setIsBlinking(true);
        wakeTimer = setTimeout(() => {
          if (cancelled) return;
          setIsBlinking(false);
          scheduleNextBlink();
        }, BLINK_DURATION_MS);
      }, delay);
    };

    scheduleNextBlink();

    return () => {
      cancelled = true;
      if (blinkTimer !== undefined) clearTimeout(blinkTimer);
      if (wakeTimer !== undefined) clearTimeout(wakeTimer);
      setIsBlinking(false);
    };
  }, [state, enableBlink, reducedMotion, wakePhase]);

  const visualLayer: MascotVisualLayer =
    state === 'awake' && wakePhase === 'half'
      ? 'half-awake'
      : state === 'awake' && isBlinking
        ? 'sleeping'
        : state;
  const glowGradId = `mewse-mascot-glow-${uid}`;

  const rootStyle = {
    '--mascot-size': `${size}px`,
  } as CSSProperties;

  return (
    <span
      className={cn('mewse-mascot', className)}
      style={rootStyle}
      data-mascot-state={state}
      data-mascot-visual={visualLayer}
      data-wake-phase={wakePhase}
      data-blinking={isBlinking ? 'true' : 'false'}
      {...(decorative
        ? { 'aria-hidden': true }
        : { role: 'img', 'aria-label': MASCOT_STATE_LABELS[state] })}
    >
      <span className="mewse-mascot-stage">
        <span
          className="mewse-mascot-tail-rig"
          data-mascot-tail="true"
          data-visible={visualLayer !== 'error' ? 'true' : 'false'}
          aria-hidden="true"
        >
          <img
            src={MASCOT_TAIL_BASE_SPRITE}
            alt=""
            decoding="async"
            draggable={false}
            className="mewse-mascot-tail-part mewse-mascot-tail-base"
          />
          <span className="mewse-mascot-tail-tip-rig">
            <img
              src={MASCOT_TAIL_TIP_SPRITE}
              alt=""
              decoding="async"
              draggable={false}
              className="mewse-mascot-tail-part mewse-mascot-tail-tip"
            />
          </span>
        </span>

        {MASCOT_VISUAL_LAYERS.map((layer) => (
          <img
            key={layer}
            src={MASCOT_VISUAL_SPRITE_MAP[layer]}
            alt=""
            aria-hidden="true"
            decoding="async"
            draggable={false}
            data-sprite-state={layer}
            data-active={visualLayer === layer ? 'true' : 'false'}
            className="mewse-mascot-sprite"
          />
        ))}

        {state === 'sleeping' ? (
          <svg
            viewBox="0 0 100 100"
            className="mewse-mascot-fx"
            data-mascot-fx="sleeping"
            fill="none"
            stroke="var(--mascot-sparkle-lilac)"
            strokeLinecap="round"
            strokeLinejoin="round"
            aria-hidden="true"
          >
            <g transform="translate(29 19) rotate(-8)">
              <path
                d="M -1.5 -1.6 L 1.5 -1.6 L -1.5 1.6 L 1.5 1.6"
                strokeWidth="1.2"
                className="mewse-mascot-zzz-glyph mewse-mascot-zzz-glyph--1"
              />
            </g>
            <g transform="translate(23.5 14.5) rotate(-5)">
              <path
                d="M -2 -2.1 L 2 -2.1 L -2 2.1 L 2 2.1"
                strokeWidth="1.35"
                className="mewse-mascot-zzz-glyph mewse-mascot-zzz-glyph--2"
              />
            </g>
            <g transform="translate(17 9.5) rotate(-2)">
              <path
                d="M -2.5 -2.6 L 2.5 -2.6 L -2.5 2.6 L 2.5 2.6"
                strokeWidth="1.5"
                className="mewse-mascot-zzz-glyph mewse-mascot-zzz-glyph--3"
              />
            </g>
          </svg>
        ) : null}

        {state === 'thinking' ? (
          <svg
            viewBox="0 0 100 100"
            className="mewse-mascot-fx"
            data-mascot-fx="thinking"
            aria-hidden="true"
          >
            <defs>
              <radialGradient id={glowGradId} cx="50%" cy="50%" r="50%">
                <stop offset="0%" stopColor="var(--mascot-sparkle-gold)" stopOpacity="0.85" />
                <stop offset="100%" stopColor="var(--mascot-sparkle-gold)" stopOpacity="0" />
              </radialGradient>
            </defs>
            <circle
              cx="79"
              cy="26.5"
              r="9"
              fill={`url(#${glowGradId})`}
              className="mewse-mascot-glow-pulse"
            />
            <circle
              cx="48.5"
              cy="62.5"
              r="7.5"
              fill={`url(#${glowGradId})`}
              className="mewse-mascot-glow-pulse"
            />
            <path
              d={FOUR_POINT_STAR_PATH}
              transform="translate(72 13.5) scale(2.4)"
              fill="var(--mascot-sparkle-gold)"
              className="mewse-mascot-sparkle-float"
            />
            <path
              d={FOUR_POINT_STAR_PATH}
              transform="translate(38 18.5) scale(1.7)"
              fill="var(--mascot-sparkle-lilac)"
              className="mewse-mascot-sparkle-float mewse-mascot-sparkle-float--delay"
            />
          </svg>
        ) : null}

        {state === 'done' ? (
          <svg
            viewBox="0 0 100 100"
            className="mewse-mascot-fx"
            data-mascot-fx="done"
            aria-hidden="true"
          >
            <path
              d={FOUR_POINT_STAR_PATH}
              transform="translate(24 42) scale(2.5)"
              fill="var(--mascot-sparkle-gold)"
              className="mewse-mascot-sparkle-pop"
            />
            <path
              d={FOUR_POINT_STAR_PATH}
              transform="translate(21.5 47.5) scale(1.6)"
              fill="var(--mascot-sparkle-gold)"
              className="mewse-mascot-sparkle-pop mewse-mascot-sparkle-pop--delay"
            />
          </svg>
        ) : null}
      </span>
    </span>
  );
}
