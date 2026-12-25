// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_ASSISTANT_PREFS,
  normalizeAssistantPrefs,
  useAssistantStore,
} from '@/stores/assistant';
import { DEFAULT_JOURNAL_PREFS, normalizeJournalPrefs, useJournalStore } from '@/stores/journal';
import { openAssistantDrawer, openJournalDrawer } from '@/stores/right-drawer';
import { DEFAULT_STUDIO_PREFS, useStudioStore } from '@/stores/studio';
import { formatShortcut, isAssistantShortcut } from '@/utils/shortcuts';

describe('useAssistantStore 与三面板统一窗口形态逻辑', () => {
  beforeEach(() => {
    localStorage.clear();
    useStudioStore.getState().clearBook();
    useStudioStore.getState().applyPrefsFromConfig(DEFAULT_STUDIO_PREFS);
    useAssistantStore.getState().clearWorkspace();
    useAssistantStore.getState().applyPrefsFromConfig(DEFAULT_ASSISTANT_PREFS);
    useJournalStore.getState().clearBook();
    useJournalStore.getState().applyPrefsFromConfig(DEFAULT_JOURNAL_PREFS);
  });

  it('三面板默认均为右侧停靠，偏好钳位与旧配置缺省兜底准确', () => {
    expect(DEFAULT_STUDIO_PREFS.mode).toBe('docked');
    expect(DEFAULT_STUDIO_PREFS.dockSide).toBe('right');
    expect(DEFAULT_JOURNAL_PREFS.mode).toBe('docked');
    expect(DEFAULT_JOURNAL_PREFS.dockSide).toBe('right');
    expect(DEFAULT_ASSISTANT_PREFS.mode).toBe('docked');
    expect(DEFAULT_ASSISTANT_PREFS.dockSide).toBe('right');

    const clampedMin = normalizeAssistantPrefs({
      open: true,
      mode: 'unknown' as never,
      dockWidthPct: 10,
      floatW: 120,
      floatH: 100,
      activeTab: 'unknown' as never,
      pocketCategory: 'bad' as never,
      dictCategory: '   ',
    });
    expect(clampedMin).toEqual({
      open: true,
      mode: 'docked',
      lastNonFullMode: 'docked',
      dockSide: 'right',
      dockWidthPct: 28,
      pinned: false,
      floatX: null,
      floatY: null,
      floatW: 420,
      floatH: 420,
      activeTab: 'pocket',
      pocketCategory: 'all',
      dictCategory: 'all',
    });

    const clampedMax = normalizeAssistantPrefs({
      open: false,
      mode: 'floating',
      dockWidthPct: 95,
      floatW: 1000,
      activeTab: 'semantic',
    });
    expect(clampedMax.mode).toBe('floating');
    expect(clampedMax.dockWidthPct).toBe(72);
    expect(clampedMax.floatW).toBe(1000);
    expect(clampedMax.activeTab).toBe('semantic');

    const journalClamped = normalizeJournalPrefs({
      open: true,
      mode: 'invalid' as never,
      dockWidthPct: 5,
      floatW: 200,
    });
    expect(journalClamped.mode).toBe('docked');
    expect(journalClamped.dockWidthPct).toBe(28);
    expect(journalClamped.floatW).toBe(360);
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

  it('书架点击每日一句直达锦囊妙计句子库，切入工作台无缝衔接为悬浮态', async () => {
    await useAssistantStore.getState().openFromDailyQuote('seed-quote-001');
    const s = useAssistantStore.getState();
    expect(s.libraryOpen).toBe(true);
    expect(s.prefs.activeTab).toBe('pocket');
    expect(s.prefs.pocketCategory).toBe('sentence');
    expect(s.focusPocketEntryId).toBe('seed-quote-001');
    expect(s.prefs.open).toBe(false);

    // 切进作品工作台后自动无缝保持悬浮打开
    await useAssistantStore.getState().syncFloatingOpenOnEnterWorkbench();
    const afterEnter = useAssistantStore.getState();
    expect(afterEnter.prefs.open).toBe(true);
    expect(afterEnter.prefs.mode).toBe('floating');
    expect(afterEnter.libraryOpen).toBe(false);
  });

  it('主窗单槽位互斥（设定台/手账/锦囊停靠或独占互替），独立悬浮窗互不干扰可共存', async () => {
    await useStudioStore.getState().loadForBook('D:/Writing/MewseLibrary', 'book-demo01', '雾港来信');
    await useJournalStore.getState().loadForBook('D:/Writing/MewseLibrary', 'book-demo01', '雾港来信');
    await useAssistantStore.getState().loadForWorkspace('D:/Writing/MewseLibrary');

    // 1. 主窗内停靠：三者严格互斥
    openAssistantDrawer(false);
    expect(useAssistantStore.getState().prefs.open).toBe(true);
    expect(useJournalStore.getState().prefs.open).toBe(false);
    expect(useStudioStore.getState().open).toBe(false);

    openJournalDrawer(false);
    expect(useJournalStore.getState().prefs.open).toBe(true);
    expect(useAssistantStore.getState().prefs.open).toBe(false);

    await useStudioStore.getState().setOpen(true);
    expect(useStudioStore.getState().open).toBe(true);
    expect(useJournalStore.getState().prefs.open).toBe(false);

    // 2. 将设定台切为独立悬浮窗后，再打开停靠手账与独立悬浮锦囊：三者共存
    await useStudioStore.getState().setMode('floating');
    expect(useStudioStore.getState().open).toBe(true);
    expect(useStudioStore.getState().prefs.mode).toBe('floating');

    await useJournalStore.getState().setMode('docked', { dockSide: 'left' });
    expect(useJournalStore.getState().prefs.open).toBe(true);
    expect(useJournalStore.getState().prefs.dockSide).toBe('left');
    // 独立悬浮设定台不受停靠手账影响
    expect(useStudioStore.getState().open).toBe(true);

    await useAssistantStore.getState().setMode('floating');
    expect(useAssistantStore.getState().prefs.open).toBe(true);
    expect(useAssistantStore.getState().prefs.mode).toBe('floating');
    // 停靠手账和悬浮设定台都保持打开
    expect(useJournalStore.getState().prefs.open).toBe(true);
    expect(useStudioStore.getState().open).toBe(true);

    // 3. 锦囊切回主窗独占时，替换停靠手账，但保留悬浮设定台
    await useAssistantStore.getState().setMode('fullscreen');
    expect(useAssistantStore.getState().prefs.open).toBe(true);
    expect(useAssistantStore.getState().prefs.mode).toBe('fullscreen');
    expect(useJournalStore.getState().prefs.open).toBe(false);
    expect(useStudioStore.getState().open).toBe(true);
  });
});
