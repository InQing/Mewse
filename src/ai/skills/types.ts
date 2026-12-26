/**
 * 前端声明式 AI 技能注册表契约（V3 阶段一）。
 *
 * 阶段二新增「续写 / 润色 / 精简」等技能时仅需注册新定义并挂载提示词组装，
 * 无需重构桌宠弧形技能环与底层流式通信。
 */

import type { LucideIcon } from 'lucide-react';

export type AiSkillOutputMode = 'panel' | 'modal' | 'inline_insert' | 'inline_diff';

export interface AiSkillContextReq {
  requireSelection?: boolean;
  includeSurrounding?: boolean;
  includeBookEntities?: boolean;
}

export interface AiSkillRuntimeState {
  hasModelConfigured: boolean;
  hasActiveDoc: boolean;
  hasSelection: boolean;
  isStreaming: boolean;
}

export interface AiSkillExecutionContext {
  openMusePanel: () => void;
  openModelSettingsModal: () => void;
}

export interface AiSkillDefinition {
  id: string;
  label: string;
  icon: LucideIcon;
  order: number;
  outputMode: AiSkillOutputMode;
  surface: 'mascot_ring' | 'hidden';
  context?: AiSkillContextReq;
  isEnabled?: (state: AiSkillRuntimeState) => boolean;
  run: (ctx: AiSkillExecutionContext) => void | Promise<void>;
}
