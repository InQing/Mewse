// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_ASSISTANT_PREFS,
  normalizeAssistantPrefs,
  useAssistantStore,
} from '@/stores/assistant';
import { DEFAULT_JOURNAL_PREFS, useJournalStore } from '@/stores/journal';
import { openAssistantDrawer, openJournalDrawer } from '@/stores/right-drawer';
import { formatShortcut, isAssistantShortcut } from '@/utils/shortcuts';

describe('useAssistantStore 与阶段三锦囊逻辑', () => {
  beforeEach(() => {
    localStorage.clear();
    useAssistantStore.getState().clearWorkspace();
    useAssistantStore.getState().applyPrefsFromConfig(DEFAULT_ASSISTANT_PREFS);
    useJournalStore.getState().clearBook();
    useJournalStore.getState().applyPrefsFromConfig(DEFAULT_JOURNAL_PREFS);
  });

  it('偏好钳位与旧配置缺省兜底准确', () => {
    const clampedMin = normalizeAssistantPrefs({
      open: true,
      width: 120,
      activeTab: 'unknown' as never,
      pocketCategory: 'bad' as never,
      dictCategory: '   ',
    });
    expect(clampedMin).toEqual({
      open: true,
      width: 320,
      activeTab: 'pocket',
      pocketCategory: 'all',
      dictCategory: 'all',
    });

    const clampedMax = normalizeAssistantPrefs({
      open: false,
      width: 4000,
      activeTab: 'semantic',
    });
    expect(clampedMax.width).toBe(560);
    expect(clampedMax.activeTab).toBe('semantic');
  });

  it('快捷键识别 Ctrl/Cmd + Shift + A 且与设定台/手账无冲突', () => {
    expect(formatShortcut('assistant', false)).toBe('Ctrl + Shift + A');
    expect(formatShortcut('assistant', true)).toBe('⌘⇧A');
    expect(
      isAssistantShortcut({
        key: 'A',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: true,
      }),
    ).toBe(true);
    expect(
      isAssistantShortcut({
        key: 'a',
        ctrlKey: true,
        metaKey: false,
        altKey: true,
        shiftKey: true,
      }),
    ).toBe(false);
  });

  it('锦囊妙计 CRUD、跨类调整与删除默认金句后不复活及每日一句零占位闭环', async () => {
    await useAssistantStore.getState().loadForWorkspace('D:/Writing/MewseLibrary');
    let state = useAssistantStore.getState();

    // 1. 初始包含 1 条默认金句与 7 分类 28 条基础描法词典
    expect(state.data?.pocket.length).toBe(1);
    expect(state.data?.pocket[0]?.id).toBe('seed-quote-001');
    expect(state.dailyQuote?.entry?.id).toBe('seed-quote-001');
    expect(state.data?.techCategories.length).toBe(7);
    expect(state.data?.techEntries.length).toBe(28);

    // 2. 新增词语并跨类移动至灵感
    const createdWord = await useAssistantStore.getState().upsertPocketEntry({
      category: 'word',
      content: '疏影横斜',
      source: '古诗词笔记',
      tags: ['月夜', '意象'],
    });
    expect(createdWord).not.toBeNull();
    expect(createdWord?.category).toBe('word');

    const moved = await useAssistantStore.getState().upsertPocketEntry({
      id: createdWord!.id,
      category: 'idea',
      content: '茶馆名取作「疏影轩」',
      source: '起名备选',
      tags: ['命名'],
    });
    expect(moved?.category).toBe('idea');
    expect(useAssistantStore.getState().data?.pocket.filter((p) => p.category === 'word').length).toBe(0);

    // 3. 删除默认金句后，每日一句自动隐藏为 null，重载书库也绝不塞回默认金句
    await useAssistantStore.getState().deletePocketEntry('seed-quote-001');
    state = useAssistantStore.getState();
    expect(state.dailyQuote?.entry).toBeNull();
    expect(state.data?.pocket.some((p) => p.id === 'seed-quote-001')).toBe(false);

    useAssistantStore.getState().clearWorkspace();
    await useAssistantStore.getState().loadForWorkspace('D:/Writing/MewseLibrary');
    state = useAssistantStore.getState();
    expect(state.dailyQuote?.entry).toBeNull();
    expect(state.data?.pocket.some((p) => p.id === 'seed-quote-001')).toBe(false);
  });

  it('描法词典支持编辑、删除（不复活）与安全恢复缺失预置条目', async () => {
    await useAssistantStore.getState().loadForWorkspace('D:/Writing/MewseLibrary');
    const first = useAssistantStore.getState().data!.techEntries[0]!;
    const second = useAssistantStore.getState().data!.techEntries[1]!;

    // 修改第一条并补充个人笔记
    await useAssistantStore.getState().upsertTechEntry({
      id: first.id,
      categoryId: first.categoryId,
      name: '白描勾勒（个人版）',
      coreIdea: first.coreIdea,
      examples: first.examples,
      tips: first.tips,
      notes: '配角初登场不超过 60 字',
    });

    // 删除第二条并确认重读不复活
    await useAssistantStore.getState().deleteTechEntry(second.id);
    expect(useAssistantStore.getState().data?.techEntries.length).toBe(27);

    useAssistantStore.getState().clearWorkspace();
    await useAssistantStore.getState().loadForWorkspace('D:/Writing/MewseLibrary');
    expect(useAssistantStore.getState().data?.techEntries.length).toBe(27);

    // 显式恢复预置缺失：补回第二条，绝不覆盖第一条的修改
    const res = await useAssistantStore.getState().restorePresetTechniques();
    expect(res?.restoredEntries).toBe(1);
    const updatedFirst = useAssistantStore
      .getState()
      .data?.techEntries.find((t) => t.id === first.id);
    expect(updatedFirst?.name).toBe('白描勾勒（个人版）');
    expect(updatedFirst?.notes).toBe('配角初登场不超过 60 字');
    expect(useAssistantStore.getState().data?.techEntries.length).toBe(28);
  });

  it('书架点击每日一句直达锦囊妙计句子库而不污染工作台抽屉开关态', () => {
    useAssistantStore.getState().openFromDailyQuote('seed-quote-001');
    const s = useAssistantStore.getState();
    expect(s.libraryOpen).toBe(true);
    expect(s.prefs.activeTab).toBe('pocket');
    expect(s.prefs.pocketCategory).toBe('sentence');
    expect(s.focusPocketEntryId).toBe('seed-quote-001');
    expect(s.prefs.open).toBe(false);
  });

  it('工作台右侧共享抽屉槽位：手账与锦囊严格互斥切换', () => {
    openAssistantDrawer(false);
    expect(useAssistantStore.getState().prefs.open).toBe(true);
    expect(useJournalStore.getState().prefs.open).toBe(false);

    openJournalDrawer(false);
    expect(useJournalStore.getState().prefs.open).toBe(true);
    expect(useAssistantStore.getState().prefs.open).toBe(false);

    openAssistantDrawer(false);
    expect(useAssistantStore.getState().prefs.open).toBe(true);
    expect(useJournalStore.getState().prefs.open).toBe(false);
  });
});
