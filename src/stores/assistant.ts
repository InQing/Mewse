/**
 * 写作辅助领域 Store（V2 阶段三）：
 *
 * - 书库级（跨作品共享）掌管「锦囊」（词语/句子/段落/灵感）、「描法词典」与书架「每日一句」；
 * - 持久化工作台浮窗状态、最近页签、筛选分类与位置尺寸到 `AppConfig.assistantPrefs`；
 * - 严格保持与书架页开启态解耦，提供 `flushAllPending` 供关窗/切书强刷盘。
 */

import { create } from 'zustand';

import {
  deletePocketEntry as deletePocketEntryIpc,
  deleteTechCategory as deleteTechCategoryIpc,
  deleteTechEntry as deleteTechEntryIpc,
  getDailyQuote as getDailyQuoteIpc,
  loadAssistantData as loadAssistantDataIpc,
  restorePresetTechniques as restorePresetTechniquesIpc,
  saveTechCategories as saveTechCategoriesIpc,
  updateAssistantPrefs as updateAssistantPrefsIpc,
  upsertPocketEntry as upsertPocketEntryIpc,
  upsertTechEntry as upsertTechEntryIpc,
} from '@/services/ipc';
import type {
  AssistantData,
  AssistantPrefs,
  AssistantTab,
  DailyQuoteResult,
  DeleteTechCategoryStrategy,
  PocketCategory,
  PocketCategoryFilter,
  PocketEntry,
  RestorePresetsResult,
  TechniqueCategory,
  TechniqueEntry,
} from '@/types/ipc';
import { describeError } from '@/types/ipc';

export const DEFAULT_ASSISTANT_PREFS: AssistantPrefs = {
  open: false,
  activeTab: 'pocket',
  pocketCategory: 'all',
  dictCategory: 'all',
  floatX: null,
  floatY: null,
  floatW: 760,
  floatH: 540,
};

export type AssistantSaveState = 'saved' | 'saving' | 'error';

export type AssistantConfirmState =
  | { kind: 'pocket'; entry: PocketEntry }
  | { kind: 'tech-entry'; entry: TechniqueEntry }
  | { kind: 'tech-category'; category: TechniqueCategory; entryCount: number }
  | { kind: 'restore-presets' }
  | null;

let prefsSaveTimer: ReturnType<typeof setTimeout> | null = null;
let loadInFlight: { path: string; promise: Promise<void> } | null = null;

function uid(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeAssistantPrefs(raw?: Partial<AssistantPrefs> | null): AssistantPrefs {
  const base = { ...DEFAULT_ASSISTANT_PREFS, ...raw };
  // 页签校验，预留后续新增 'semantic'
  const activeTab: AssistantTab = base.activeTab === 'dictionary' ? 'dictionary' : 'pocket';
  const pocketCategory: PocketCategoryFilter =
    base.pocketCategory === 'word' ||
    base.pocketCategory === 'sentence' ||
    base.pocketCategory === 'paragraph' ||
    base.pocketCategory === 'idea'
      ? base.pocketCategory
      : 'all';
  const dictCategory =
    typeof base.dictCategory === 'string' && base.dictCategory.trim().length > 0
      ? base.dictCategory
      : 'all';
  const floatW = Math.max(480, Math.min(1280, Math.round(base.floatW || 760)));
  const floatH = Math.max(380, Math.min(960, Math.round(base.floatH || 540)));

  return {
    open: Boolean(base.open),
    activeTab,
    pocketCategory,
    dictCategory,
    floatX: typeof base.floatX === 'number' && Number.isFinite(base.floatX) ? Math.round(base.floatX) : null,
    floatY: typeof base.floatY === 'number' && Number.isFinite(base.floatY) ? Math.round(base.floatY) : null,
    floatW,
    floatH,
  };
}

interface AssistantState {
  workspacePath: string | null;
  data: AssistantData | null;
  dailyQuote: DailyQuoteResult | null;
  loading: boolean;
  saveState: AssistantSaveState;
  saveError: string | null;
  prefs: AssistantPrefs;
  /** 书架页独立弹出开关态，关闭不会污染工作台记忆的 `prefs.open`。 */
  libraryOpen: boolean;
  /** 从书架「每日一句」直达句子库时高亮的条目 ID。 */
  focusPocketEntryId: string | null;
  confirmState: AssistantConfirmState;

  /* 生命周期与偏好 */
  applyPrefsFromConfig: (raw?: Partial<AssistantPrefs> | null) => void;
  loadForWorkspace: (workspacePath: string) => Promise<void>;
  clearWorkspace: () => void;
  reloadFromDisk: () => Promise<void>;
  refreshDailyQuote: () => Promise<void>;
  flushAllPending: () => Promise<boolean>;

  /* 窗口与页签导航 */
  setLibraryOpen: (open: boolean) => void;
  openFromDailyQuote: (entryId?: string | null) => void;
  clearFocusPocketEntry: () => void;
  setWorkbenchOpen: (open: boolean, persist?: boolean) => void;
  toggleWorkbenchOpen: () => void;
  setActiveTab: (tab: AssistantTab) => void;
  setPocketCategory: (category: PocketCategoryFilter) => void;
  setDictCategory: (category: string) => void;
  setFloatRect: (
    rect: { x: number | null; y: number | null; w: number; h: number },
    persist?: boolean,
  ) => void;
  openConfirm: (confirm: Exclude<AssistantConfirmState, null>) => void;
  closeConfirm: () => void;

  /* 「锦囊」素材管理 */
  upsertPocketEntry: (input: {
    id?: string;
    category: PocketCategory;
    content: string;
    source?: string;
    tags?: string[];
  }) => Promise<PocketEntry | null>;
  deletePocketEntry: (entryId: string) => Promise<void>;

  /* 「描法词典」分类与词条管理 */
  addTechCategory: (name: string) => Promise<TechniqueCategory | null>;
  renameTechCategory: (id: string, name: string) => Promise<void>;
  moveTechCategory: (id: string, direction: 'up' | 'down') => Promise<void>;
  deleteTechCategory: (categoryId: string, strategy: DeleteTechCategoryStrategy) => Promise<void>;
  upsertTechEntry: (input: {
    id?: string;
    categoryId: string;
    name: string;
    coreIdea: string;
    examples?: string;
    tips?: string;
    notes?: string;
    isPreset?: boolean;
  }) => Promise<TechniqueEntry | null>;
  deleteTechEntry: (entryId: string) => Promise<void>;
  restorePresetTechniques: () => Promise<RestorePresetsResult | null>;
}

function schedulePrefsPersist(get: () => AssistantState, immediate = false) {
  if (prefsSaveTimer) {
    clearTimeout(prefsSaveTimer);
    prefsSaveTimer = null;
  }
  const run = () => {
    prefsSaveTimer = null;
    void updateAssistantPrefsIpc(get().prefs).catch(() => {
      // 偏好落盘失败不阻断当前交互
    });
  };
  if (immediate || typeof window === 'undefined') {
    run();
  } else {
    prefsSaveTimer = setTimeout(run, 300);
  }
}

export const useAssistantStore = create<AssistantState>((set, get) => ({
  workspacePath: null,
  data: null,
  dailyQuote: null,
  loading: false,
  saveState: 'saved',
  saveError: null,
  prefs: DEFAULT_ASSISTANT_PREFS,
  libraryOpen: false,
  focusPocketEntryId: null,
  confirmState: null,

  applyPrefsFromConfig: (raw) => {
    set({ prefs: normalizeAssistantPrefs(raw) });
  },

  loadForWorkspace: async (workspacePath) => {
    if (!workspacePath) return;
    if (loadInFlight && loadInFlight.path === workspacePath) {
      return loadInFlight.promise;
    }
    set({ workspacePath, loading: true, saveState: 'saved', saveError: null });
    const promise = (async () => {
      try {
        const [data, dailyQuote] = await Promise.all([
          loadAssistantDataIpc(workspacePath),
          getDailyQuoteIpc(workspacePath),
        ]);
        if (get().workspacePath === workspacePath) {
          set({ data, dailyQuote, loading: false });
        }
      } catch (err) {
        if (get().workspacePath === workspacePath) {
          set({ loading: false, saveState: 'error', saveError: describeError(err) });
        }
      } finally {
        if (loadInFlight?.path === workspacePath) {
          loadInFlight = null;
        }
      }
    })();
    loadInFlight = { path: workspacePath, promise };
    return promise;
  },

  clearWorkspace: () => {
    if (prefsSaveTimer) {
      clearTimeout(prefsSaveTimer);
      prefsSaveTimer = null;
    }
    loadInFlight = null;
    set({
      workspacePath: null,
      data: null,
      dailyQuote: null,
      loading: false,
      saveState: 'saved',
      saveError: null,
      libraryOpen: false,
      focusPocketEntryId: null,
      confirmState: null,
    });
  },

  reloadFromDisk: async () => {
    const ws = get().workspacePath;
    if (!ws) return;
    try {
      const [data, dailyQuote] = await Promise.all([
        loadAssistantDataIpc(ws),
        getDailyQuoteIpc(ws),
      ]);
      if (get().workspacePath === ws) {
        set({ data, dailyQuote, saveState: 'saved', saveError: null });
      }
    } catch {
      // 同步刷新异常不覆盖当前内存视图
    }
  },

  refreshDailyQuote: async () => {
    const ws = get().workspacePath;
    if (!ws) return;
    try {
      const dailyQuote = await getDailyQuoteIpc(ws);
      if (get().workspacePath === ws) {
        set({ dailyQuote });
      }
    } catch {
      // ignore
    }
  },

  flushAllPending: async () => {
    if (prefsSaveTimer) {
      clearTimeout(prefsSaveTimer);
      prefsSaveTimer = null;
      try {
        await updateAssistantPrefsIpc(get().prefs);
      } catch {
        return false;
      }
    }
    return true;
  },

  setLibraryOpen: (open) => {
    set({
      libraryOpen: open,
      ...(open ? {} : { confirmState: null, focusPocketEntryId: null }),
    });
  },

  openFromDailyQuote: (entryId) => {
    const nextPrefs = normalizeAssistantPrefs({
      ...get().prefs,
      activeTab: 'pocket',
      pocketCategory: 'sentence',
    });
    set({
      prefs: nextPrefs,
      libraryOpen: true,
      focusPocketEntryId: entryId ?? null,
    });
    schedulePrefsPersist(get, true);
  },

  clearFocusPocketEntry: () => set({ focusPocketEntryId: null }),

  setWorkbenchOpen: (open, persist = true) => {
    const nextPrefs = normalizeAssistantPrefs({ ...get().prefs, open });
    set({
      prefs: nextPrefs,
      ...(open ? {} : { confirmState: null }),
    });
    if (persist) {
      schedulePrefsPersist(get, true);
    }
  },

  toggleWorkbenchOpen: () => {
    get().setWorkbenchOpen(!get().prefs.open, true);
  },

  setActiveTab: (activeTab) => {
    const nextPrefs = normalizeAssistantPrefs({ ...get().prefs, activeTab });
    set({ prefs: nextPrefs });
    schedulePrefsPersist(get, true);
  },

  setPocketCategory: (pocketCategory) => {
    const nextPrefs = normalizeAssistantPrefs({ ...get().prefs, pocketCategory });
    set({ prefs: nextPrefs });
    schedulePrefsPersist(get, false);
  },

  setDictCategory: (dictCategory) => {
    const nextPrefs = normalizeAssistantPrefs({ ...get().prefs, dictCategory });
    set({ prefs: nextPrefs });
    schedulePrefsPersist(get, false);
  },

  setFloatRect: (rect, persist = true) => {
    const nextPrefs = normalizeAssistantPrefs({
      ...get().prefs,
      floatX: rect.x,
      floatY: rect.y,
      floatW: rect.w,
      floatH: rect.h,
    });
    set({ prefs: nextPrefs });
    if (persist) {
      schedulePrefsPersist(get, false);
    }
  },

  openConfirm: (confirmState) => set({ confirmState }),
  closeConfirm: () => set({ confirmState: null }),

  upsertPocketEntry: async (input) => {
    const ws = get().workspacePath;
    if (!ws) return null;
    const trimmedContent = input.content.trim();
    if (!trimmedContent) return null;

    const existing = input.id ? get().data?.pocket.find((p) => p.id === input.id) : undefined;
    const now = Date.now();
    const id = existing?.id ?? input.id ?? uid('pk');
    const entry: PocketEntry = {
      id,
      category: input.category,
      content: trimmedContent,
      source: (input.source ?? '').trim(),
      tags: (input.tags ?? []).map((t) => t.trim()).filter(Boolean),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    set({ saveState: 'saving', saveError: null });
    try {
      const nextData = await upsertPocketEntryIpc(ws, entry);
      const dailyQuote = await getDailyQuoteIpc(ws);
      set({ data: nextData, dailyQuote, saveState: 'saved', saveError: null });
      return nextData.pocket.find((p) => p.id === id) ?? entry;
    } catch (err) {
      set({ saveState: 'error', saveError: describeError(err) });
      throw err;
    }
  },

  deletePocketEntry: async (entryId) => {
    const ws = get().workspacePath;
    if (!ws) return;
    set({ saveState: 'saving', saveError: null });
    try {
      const nextData = await deletePocketEntryIpc(ws, entryId);
      const dailyQuote = await getDailyQuoteIpc(ws);
      set({
        data: nextData,
        dailyQuote,
        saveState: 'saved',
        saveError: null,
        focusPocketEntryId: get().focusPocketEntryId === entryId ? null : get().focusPocketEntryId,
      });
    } catch (err) {
      set({ saveState: 'error', saveError: describeError(err) });
      throw err;
    }
  },

  addTechCategory: async (name) => {
    const ws = get().workspacePath;
    const current = get().data;
    if (!ws || !current) return null;
    const trimmed = name.trim();
    if (!trimmed) return null;
    const cat: TechniqueCategory = { id: uid('tech-cat'), name: trimmed };
    const nextCats = [...current.techCategories, cat];
    set({ saveState: 'saving', saveError: null });
    try {
      const nextData = await saveTechCategoriesIpc(ws, nextCats);
      set({ data: nextData, saveState: 'saved', saveError: null });
      return cat;
    } catch (err) {
      set({ saveState: 'error', saveError: describeError(err) });
      throw err;
    }
  },

  renameTechCategory: async (id, name) => {
    const ws = get().workspacePath;
    const current = get().data;
    if (!ws || !current) return;
    const trimmed = name.trim();
    if (!trimmed) return;
    const nextCats = current.techCategories.map((c) => (c.id === id ? { ...c, name: trimmed } : c));
    set({ saveState: 'saving', saveError: null });
    try {
      const nextData = await saveTechCategoriesIpc(ws, nextCats);
      set({ data: nextData, saveState: 'saved', saveError: null });
    } catch (err) {
      set({ saveState: 'error', saveError: describeError(err) });
      throw err;
    }
  },

  moveTechCategory: async (id, direction) => {
    const ws = get().workspacePath;
    const current = get().data;
    if (!ws || !current) return;
    const idx = current.techCategories.findIndex((c) => c.id === id);
    if (idx < 0) return;
    const targetIdx = direction === 'up' ? idx - 1 : idx + 1;
    if (targetIdx < 0 || targetIdx >= current.techCategories.length) return;
    const nextCats = [...current.techCategories];
    const [moved] = nextCats.splice(idx, 1);
    if (!moved) return;
    nextCats.splice(targetIdx, 0, moved);
    set({ saveState: 'saving', saveError: null });
    try {
      const nextData = await saveTechCategoriesIpc(ws, nextCats);
      set({ data: nextData, saveState: 'saved', saveError: null });
    } catch (err) {
      set({ saveState: 'error', saveError: describeError(err) });
      throw err;
    }
  },

  deleteTechCategory: async (categoryId, strategy) => {
    const ws = get().workspacePath;
    if (!ws) return;
    set({ saveState: 'saving', saveError: null });
    try {
      const nextData = await deleteTechCategoryIpc(ws, categoryId, strategy);
      const nextDictCategory =
        get().prefs.dictCategory === categoryId ? 'all' : get().prefs.dictCategory;
      set({
        data: nextData,
        saveState: 'saved',
        saveError: null,
        prefs: normalizeAssistantPrefs({ ...get().prefs, dictCategory: nextDictCategory }),
      });
    } catch (err) {
      set({ saveState: 'error', saveError: describeError(err) });
      throw err;
    }
  },

  upsertTechEntry: async (input) => {
    const ws = get().workspacePath;
    if (!ws) return null;
    const name = input.name.trim();
    const coreIdea = input.coreIdea.trim();
    if (!name || !coreIdea) return null;

    const existing = input.id ? get().data?.techEntries.find((t) => t.id === input.id) : undefined;
    const now = Date.now();
    const id = existing?.id ?? input.id ?? uid('tech');
    const entry: TechniqueEntry = {
      id,
      categoryId: input.categoryId,
      name,
      coreIdea,
      examples: (input.examples ?? '').trim(),
      tips: (input.tips ?? '').trim(),
      notes: (input.notes ?? '').trim(),
      isPreset: existing?.isPreset ?? Boolean(input.isPreset),
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };

    set({ saveState: 'saving', saveError: null });
    try {
      const nextData = await upsertTechEntryIpc(ws, entry);
      set({ data: nextData, saveState: 'saved', saveError: null });
      return nextData.techEntries.find((t) => t.id === id) ?? entry;
    } catch (err) {
      set({ saveState: 'error', saveError: describeError(err) });
      throw err;
    }
  },

  deleteTechEntry: async (entryId) => {
    const ws = get().workspacePath;
    if (!ws) return;
    set({ saveState: 'saving', saveError: null });
    try {
      const nextData = await deleteTechEntryIpc(ws, entryId);
      set({ data: nextData, saveState: 'saved', saveError: null });
    } catch (err) {
      set({ saveState: 'error', saveError: describeError(err) });
      throw err;
    }
  },

  restorePresetTechniques: async () => {
    const ws = get().workspacePath;
    if (!ws) return null;
    set({ saveState: 'saving', saveError: null });
    try {
      const result = await restorePresetTechniquesIpc(ws);
      set({ data: result.data, saveState: 'saved', saveError: null });
      return result;
    } catch (err) {
      set({ saveState: 'error', saveError: describeError(err) });
      throw err;
    }
  },
}));
