import { ensureBuiltinAiSkills } from '@/ai/skills/builtin';

export { BUILTIN_AI_SKILLS, ensureBuiltinAiSkills } from '@/ai/skills/builtin';
export {
  getAiSkillById,
  getMascotRingSkills,
  listAllAiSkills,
  registerAiSkill,
  unregisterAiSkill,
} from '@/ai/skills/registry';
export type {
  AiSkillContextReq,
  AiSkillDefinition,
  AiSkillExecutionContext,
  AiSkillIcon,
  AiSkillIconVariant,
  AiSkillOutputMode,
  AiSkillRuntimeState,
} from '@/ai/skills/types';

// 模块首次引入时自动幂等完成内置技能注册。
ensureBuiltinAiSkills();
