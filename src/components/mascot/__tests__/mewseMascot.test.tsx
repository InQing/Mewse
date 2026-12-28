// @vitest-environment jsdom
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { BUILTIN_AI_SKILLS } from '@/ai/skills';
import { MewseMascot } from '@/components/mascot/mewse-mascot';
import { MagicAstrolabeIcon, MagicBookIcon } from '@/components/mascot/skill-icons';
import {
  MASCOT_SPRITE_MAP,
  MASCOT_STATES,
  MASCOT_TAIL_BASE_SPRITE,
  MASCOT_TAIL_TIP_SPRITE,
  MASCOT_VISUAL_LAYERS,
  MASCOT_VISUAL_SPRITE_MAP,
} from '@/components/mascot/sprites';

function setReducedMotion(matches: boolean): void {
  Object.defineProperty(window, 'matchMedia', {
    writable: true,
    configurable: true,
    value: vi.fn().mockImplementation((query: string) => ({
      matches: query.includes('prefers-reduced-motion') ? matches : false,
      media: query,
      onchange: null,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
      addListener: vi.fn(),
      removeListener: vi.fn(),
      dispatchEvent: vi.fn(),
    })),
  });
}

describe('MewseMascot（方案 A：五态透明 WebP 叠层与微动效）', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    setReducedMotion(false);
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('五态与半睁眼/双关节尾巴 WebP 资源映射完备且路径互不重复', () => {
    expect(MASCOT_STATES).toEqual(['sleeping', 'awake', 'thinking', 'done', 'error']);
    expect(MASCOT_VISUAL_LAYERS).toEqual([
      'sleeping',
      'half-awake',
      'awake',
      'thinking',
      'done',
      'error',
    ]);
    const urls = [
      ...MASCOT_VISUAL_LAYERS.map((s) => MASCOT_VISUAL_SPRITE_MAP[s]),
      MASCOT_TAIL_BASE_SPRITE,
      MASCOT_TAIL_TIP_SPRITE,
    ];
    expect(urls.every((u) => typeof u === 'string' && u.length > 0)).toBe(true);
    expect(new Set(urls).size).toBe(8);
    expect(MASCOT_SPRITE_MAP.awake).toBe(MASCOT_VISUAL_SPRITE_MAP.awake);
  });

  it('五态切换时常驻六层主体 <img> 与嵌套双关节尾巴，且仅当前激活层标记为 active', () => {
    const steadyOrder = ['awake', 'thinking', 'done', 'error', 'sleeping'] as const;
    for (const state of steadyOrder) {
      act(() => {
        root.render(<MewseMascot state={state} size={80} enableBlink={false} />);
      });

      const el = container.querySelector('.mewse-mascot') as HTMLElement | null;
      expect(el).not.toBeNull();
      expect(el?.dataset.mascotState).toBe(state);
      expect(el?.dataset.mascotVisual).toBe(state);
      expect(el?.style.getPropertyValue('--mascot-size')).toBe('80px');
      expect(el?.getAttribute('role')).toBe('img');

      const tailRig = container.querySelector('[data-mascot-tail="true"]') as HTMLElement | null;
      expect(tailRig).not.toBeNull();
      expect(tailRig?.dataset.visible).toBe(state === 'error' ? 'false' : 'true');
      expect(tailRig?.querySelector('img.mewse-mascot-tail-base')).not.toBeNull();
      expect(
        tailRig?.querySelector('.mewse-mascot-tail-tip-rig > img.mewse-mascot-tail-tip'),
      ).not.toBeNull();

      const imgs = Array.from(container.querySelectorAll('img.mewse-mascot-sprite'));
      expect(imgs).toHaveLength(6);
      const activeStates = imgs
        .filter((img) => img.getAttribute('data-active') === 'true')
        .map((img) => img.getAttribute('data-sprite-state'));
      expect(activeStates).toEqual([state]);
    }
  });

  it('sleeping → awake 触发 half-awake (2150ms) → opening (960ms) → idle 起床过渡且暂缓眨眼', () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);

    act(() => {
      root.render(<MewseMascot state="sleeping" enableBlink />);
    });
    const getRoot = () => container.querySelector('.mewse-mascot') as HTMLElement;
    expect(getRoot().dataset.wakePhase).toBe('idle');
    expect(container.querySelector('[data-mascot-fx="sleeping"]')).not.toBeNull();

    // 唤醒：立即切至 half-awake 帧并立刻收起 zzz 特效
    act(() => {
      root.render(<MewseMascot state="awake" enableBlink />);
    });
    expect(getRoot().dataset.wakePhase).toBe('half');
    expect(getRoot().dataset.mascotVisual).toBe('half-awake');
    expect(container.querySelector('[data-mascot-fx]')).toBeNull();
    expect(
      container
        .querySelector('img.mewse-mascot-sprite[data-sprite-state="half-awake"]')
        ?.getAttribute('data-active'),
    ).toBe('true');

    // 推进 1900ms：仍在滞留 + 缓慢半睁 + 愣神阶段，不提前睁开
    act(() => {
      vi.advanceTimersByTime(1900);
    });
    expect(getRoot().dataset.wakePhase).toBe('half');
    expect(getRoot().dataset.mascotVisual).toBe('half-awake');

    // 再推进 250ms（累计 2150ms）：快速全睁并进入 opening 灵动甩尾阶段
    act(() => {
      vi.advanceTimersByTime(250);
    });
    expect(getRoot().dataset.wakePhase).toBe('opening');
    expect(getRoot().dataset.mascotVisual).toBe('awake');

    // 再推进 960ms：起床完成回到 idle，之后可正常触发随机眨眼
    act(() => {
      vi.advanceTimersByTime(960);
    });
    expect(getRoot().dataset.wakePhase).toBe('idle');
    expect(getRoot().dataset.blinking).toBe('false');

    act(() => {
      vi.advanceTimersByTime(4200);
    });
    expect(getRoot().dataset.blinking).toBe('true');
    expect(getRoot().dataset.mascotVisual).toBe('sleeping');
  });

  it('reducedMotion 下或从非 sleeping 态切入 awake 时不触发 half-awake 过渡', () => {
    vi.useFakeTimers();

    // 从 thinking 切到 awake 不经过 half-awake
    act(() => {
      root.render(<MewseMascot state="thinking" enableBlink={false} />);
    });
    act(() => {
      root.render(<MewseMascot state="awake" enableBlink={false} />);
    });
    const getRoot = () => container.querySelector('.mewse-mascot') as HTMLElement;
    expect(getRoot().dataset.wakePhase).toBe('idle');
    expect(getRoot().dataset.mascotVisual).toBe('awake');

    // reducedMotion = true 时重新挂载后，sleeping → awake 直接跳过 half-awake
    act(() => {
      root.unmount();
    });
    setReducedMotion(true);
    root = createRoot(container);
    act(() => {
      root.render(<MewseMascot state="sleeping" enableBlink={false} />);
    });
    act(() => {
      root.render(<MewseMascot state="awake" enableBlink={false} />);
    });
    expect(getRoot().dataset.wakePhase).toBe('idle');
    expect(getRoot().dataset.mascotVisual).toBe('awake');
  });

  it('awake 态自动复用 sleeping 层实现自然眨眼，切离 awake 后停止', () => {
    vi.useFakeTimers();
    vi.spyOn(Math, 'random').mockReturnValue(0);

    act(() => {
      root.render(<MewseMascot state="awake" enableBlink />);
    });

    const getRoot = () => container.querySelector('.mewse-mascot') as HTMLElement;
    expect(getRoot().dataset.blinking).toBe('false');
    expect(getRoot().dataset.mascotVisual).toBe('awake');

    // 推进到最小眨眼间隔（4200ms）：应切换至 sleeping 闭眼层，且不闪出 sleeping 特效
    act(() => {
      vi.advanceTimersByTime(4200);
    });
    expect(getRoot().dataset.blinking).toBe('true');
    expect(getRoot().dataset.mascotVisual).toBe('sleeping');
    expect(container.querySelector('[data-mascot-fx]')).toBeNull();

    // 推进 130ms：仍处于温柔闭眼中
    act(() => {
      vi.advanceTimersByTime(130);
    });
    expect(getRoot().dataset.blinking).toBe('true');

    // 再推进 90ms（累计 220ms）：应自动恢复睁眼 awake 层
    act(() => {
      vi.advanceTimersByTime(90);
    });
    expect(getRoot().dataset.blinking).toBe('false');
    expect(getRoot().dataset.mascotVisual).toBe('awake');

    // 切离 awake 后不再触发眨眼
    act(() => {
      root.render(<MewseMascot state="thinking" enableBlink />);
    });
    act(() => {
      vi.advanceTimersByTime(10000);
    });
    expect(getRoot().dataset.blinking).toBe('false');
    expect(getRoot().dataset.mascotVisual).toBe('thinking');
  });

  it('仅 sleeping、thinking 与 done 态按需渲染轻 SVG 特效叠层', () => {
    for (const state of MASCOT_STATES) {
      act(() => {
        root.render(<MewseMascot state={state} decorative />);
      });
      const el = container.querySelector('.mewse-mascot') as HTMLElement;
      expect(el.getAttribute('aria-hidden')).toBe('true');
      expect(el.getAttribute('role')).toBeNull();

      const fx = container.querySelector('[data-mascot-fx]');
      if (state === 'sleeping' || state === 'thinking' || state === 'done') {
        expect(fx?.getAttribute('data-mascot-fx')).toBe(state);
        if (state === 'sleeping') {
          expect(fx?.querySelectorAll('.mewse-mascot-zzz-glyph')).toHaveLength(3);
        }
      } else {
        expect(fx).toBeNull();
      }
    }
  });

  it('内置技能环默认绑定绘本风无框魔法道具图标且可独立渲染', () => {
    expect(BUILTIN_AI_SKILLS.map((s) => [s.id, s.iconVariant])).toEqual([
      ['ask-muse', 'charm'],
      ['model-settings', 'charm'],
    ]);

    act(() => {
      root.render(
        <div>
          <MagicBookIcon className="size-10" />
          <MagicAstrolabeIcon className="size-10" />
        </div>,
      );
    });

    const svgs = container.querySelectorAll('svg');
    expect(svgs).toHaveLength(2);
    expect(container.querySelector('.mewse-skill-charm-book')).not.toBeNull();
    expect(container.querySelector('.mewse-skill-charm-wheel')).not.toBeNull();
  });
});
