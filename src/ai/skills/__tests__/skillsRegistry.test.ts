import { Sparkles } from 'lucide-react';
import { describe, expect, it } from 'vitest';

import {
  getMascotRingSkills,
  registerAiSkill,
  unregisterAiSkill,
} from '@/ai/skills';

describe('AI 声明式技能注册表', () => {
  it('默认仅注册 ask-muse 与 model-settings 两个真实闭环入口', () => {
    const skills = getMascotRingSkills();
    expect(skills.map((s) => s.id)).toEqual(['ask-muse', 'model-settings']);
    expect(skills.map((s) => s.order)).toEqual([10, 20]);
  });

  it('支持动态注册、按 order 排序与运行时条件过滤', () => {
    const tempId = 'test-polish-selection';
    registerAiSkill({
      id: tempId,
      label: '润色',
      icon: Sparkles,
      order: 15,
      outputMode: 'inline_diff',
      surface: 'mascot_ring',
      context: { requireSelection: true },
      isEnabled: (state) => state.hasSelection,
      run: () => {},
    });

    try {
      expect(
        getMascotRingSkills({
          hasModelConfigured: true,
          hasActiveDoc: true,
          hasSelection: false,
          isStreaming: false,
        }).map((s) => s.id),
      ).toEqual(['ask-muse', 'model-settings']);

      expect(
        getMascotRingSkills({
          hasModelConfigured: true,
          hasActiveDoc: true,
          hasSelection: true,
          isStreaming: false,
        }).map((s) => s.id),
      ).toEqual(['ask-muse', tempId, 'model-settings']);
    } finally {
      unregisterAiSkill(tempId);
    }
  });
});
