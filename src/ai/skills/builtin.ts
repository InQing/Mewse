/**
 * V3 阶段一内置真实闭环技能（严守「零不可用占位按钮」红线，严格仅注册 2 项）。
 */

import { registerAiSkill } from '@/ai/skills/registry';
import type { AiSkillDefinition } from '@/ai/skills/types';
import { MagicAstrolabeIcon, MagicBookIcon } from '@/components/mascot/skill-icons';

export const BUILTIN_AI_SKILLS: readonly AiSkillDefinition[] = [
  {
    id: 'ask-muse',
    label: '问问缪斯',
    icon: MagicBookIcon,
    iconVariant: 'charm',
    order: 10,
    outputMode: 'panel',
    surface: 'mascot_ring',
    run: (ctx) => ctx.openMusePanel(),
  },
  {
    id: 'model-settings',
    label: '模型设置',
    icon: MagicAstrolabeIcon,
    iconVariant: 'charm',
    order: 20,
    outputMode: 'modal',
    surface: 'mascot_ring',
    run: (ctx) => ctx.openModelSettingsModal(),
  },
];

let initialized = false;

/** 幂等注册阶段一内置技能。 */
export function ensureBuiltinAiSkills(): void {
  if (initialized) return;
  initialized = true;
  for (const skill of BUILTIN_AI_SKILLS) {
    registerAiSkill(skill);
  }
}
