import type { AiSkillDefinition, AiSkillRuntimeState } from '@/ai/skills/types';

const registry = new Map<string, AiSkillDefinition>();

/** 注册或覆盖一条 AI 技能声明。 */
export function registerAiSkill(skill: AiSkillDefinition): void {
  registry.set(skill.id, skill);
}

/** 注销指定 ID 的 AI 技能（主要用于测试清理与插件卸载）。 */
export function unregisterAiSkill(skillId: string): boolean {
  return registry.delete(skillId);
}

/** 查询指定 ID 的技能声明。 */
export function getAiSkillById(skillId: string): AiSkillDefinition | undefined {
  return registry.get(skillId);
}

/** 返回全部已注册技能（按 `order` 升序）。 */
export function listAllAiSkills(): AiSkillDefinition[] {
  return [...registry.values()].sort((a, b) => a.order - b.order);
}

/** 返回挂载于魔法小黑猫弧形技能环上的启用技能（按 `order` 升序）。 */
export function getMascotRingSkills(runtime?: AiSkillRuntimeState): AiSkillDefinition[] {
  return listAllAiSkills().filter((skill) => {
    if (skill.surface !== 'mascot_ring') return false;
    if (runtime && skill.isEnabled) return skill.isEnabled(runtime);
    return true;
  });
}
