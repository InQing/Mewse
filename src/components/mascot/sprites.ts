/**
 * 魔法小黑猫「Mewse」五态透明 WebP 立绘映射（方案 A）。
 *
 * 所有资源由 `node scripts/process-mascot.mjs` 从 `docs/V3文档/assets/mascot/*.jpg`
 * 统一在 1024×1024 坐标系去底后降采样导出（384×384），确保五态剪影像素级对齐。
 */
import awakeSprite from '@/assets/mascot/mewse-awake.webp';
import doneSprite from '@/assets/mascot/mewse-done.webp';
import errorSprite from '@/assets/mascot/mewse-error.webp';
import sleepingSprite from '@/assets/mascot/mewse-sleeping.webp';
import thinkingSprite from '@/assets/mascot/mewse-thinking.webp';

export type MascotState = 'sleeping' | 'awake' | 'thinking' | 'done' | 'error';

export const MASCOT_STATES: readonly MascotState[] = [
  'sleeping',
  'awake',
  'thinking',
  'done',
  'error',
] as const;

export const MASCOT_SPRITE_MAP: Record<MascotState, string> = {
  sleeping: sleepingSprite,
  awake: awakeSprite,
  thinking: thinkingSprite,
  done: doneSprite,
  error: errorSprite,
};

export const MASCOT_STATE_LABELS: Record<MascotState, string> = {
  sleeping: 'Mewse 正在打盹',
  awake: 'Mewse 正在待命',
  thinking: 'Mewse 正在思考',
  done: 'Mewse 已完成',
  error: 'Mewse 遇到了问题',
};
