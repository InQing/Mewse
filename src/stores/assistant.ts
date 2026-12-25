/**
 * 锦囊领域 Store（V2 阶段三，原「写作辅助」）：
 *
 * - 书库级（跨作品共享）掌管「锦囊妙计」（词语/句子/段落/灵感）、「描法词典」与书架「每日一句」；
 * - 持久化工作台右侧抽屉状态、宽度、最近页签与筛选分类到 `AppConfig.assistantPrefs`；
 * - 严格保持与书架页开启态解耦，提供 `flushAllPending` 供关窗/切书强刷盘。
 */

import { create } from 'zustand';

import {
  closePanelWindow,
  deletePocketEntry as deletePocketEntryIpc,
  deleteTechCategory as deleteTechCategoryIpc,
  deleteTechEntry as deleteTechEntryIpc,
  getDailyQuote as getDailyQuoteIpc,
  isPanelWindowOpen,
  isTauriRuntime,
  loadAssistantData as loadAssistantDataIpc,
  openPanelWindow,
  requestPanelMode,
  restorePresetTechniques as restorePresetTechniquesIpc,
  saveTechCategories as saveTechCategoriesIpc,
  setPanelWindowPinned,
  updateAssistantPrefs as updateAssistantPrefsIpc,
  upsertPocketEntry as upsertPocketEntryIpc,
  upsertTechEntry as upsertTechEntryIpc,
} from '@/services/ipc';
import { claimMainPanelSlot, registerMainSlotCloser } from '@/stores/panel-dock';
import type {
  AssistantData,
  AssistantPrefs,
  AssistantTab,
  DailyQuoteResult,
  DeleteTechCategoryStrategy,
  PanelMode,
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
  mode: 'docked',
  lastNonFullMode: 'docked',
  dockSide: 'right',
  dockWidthPct: 40,
  pinned: false,
  floatX: null,
  floatY: null,
  floatW: 780,
  floatH: 600,
  activeTab: 'pocket',
  pocketCategory: 'all',
  dictCategory: 'all',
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
  const mode: PanelMode =
    base.mode === 'docked' || base.mode === 'fullscreen' || base.mode === 'floating'
      ? base.mode
      : 'docked';
  const lastNonFullMode: 'floating' | 'docked' =
    base.lastNonFullMode === 'floating' ? 'floating' : 'docked';
  const dockSide: 'left' | 'right' = base.dockSide === 'left' ? 'left' : 'right';
  const activeTab: AssistantTab =
    base.activeTab === 'dictionary'
      ? 'dictionary'
      : base.activeTab === 'semantic'
        ? 'semantic'
        : 'pocket';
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

  return {
    open: Boolean(base.open),
    mode,
    lastNonFullMode,
    dockSide,
    dockWidthPct: Math.max(28, Math.min(72, Math.round(base.dockWidthPct || 40))),
    pinned: Boolean(base.pinned),
    floatX: typeof base.floatX === 'number' ? Math.round(base.floatX) : null,
    floatY: typeof base.floatY === 'number' ? Math.round(base.floatY) : null,
    floatW: Math.max(420, Math.round(base.floatW || 780)),
    floatH: Math.max(420, Math.round(base.floatH || 600)),
    activeTab,
    pocketCategory,
    dictCategory,
  };
}

interface AssistantState {
  workspacePath: string | null;
  data: AssistantData | null;
  dailyQuote: DailyQuoteResult | null;
  loading: boolean;
  saveState: AssistantSaveState;
  saveError: string | null;
  isStandaloneWindow: boolean;
  prefs: AssistantPrefs;
  /** 书架页悬浮窗开关态（桌面端联动系统级独立悬浮窗，切入工作台可无缝保持）。 */
  libraryOpen: boolean;
  /** 从书架「每日一句」直达句子库时高亮的条目 ID。 */
  focusPocketEntryId: string | null;
  confirmState: AssistantConfirmState;

  /* 生命周期、跨窗同步与偏好 */
  setStandaloneWindow: (standalone: boolean) => void;
  applyPrefsFromConfig: (raw?: Partial<AssistantPrefs> | null) => void;
  loadForWorkspace: (workspacePath: string) => Promise<void>;
  applyExternalData: (workspacePath: string, data: AssistantData) => void;
  applyNavigate: (nav: Record<string, unknown>) => void;
  clearWorkspace: () => void;
  reloadFromDisk: () => Promise<void>;
  refreshDailyQuote: () => Promise<void>;
  flushAllPending: () => Promise<boolean>;

  /* 窗口、三态流转与页签导航 */
  setLibraryOpen: (open: boolean) => Promise<void>;
  openFromDailyQuote: (entryId?: string | null) => Promise<void>;
  syncFloatingOpenOnEnterWorkbench: () => Promise<void>;
  syncFloatingOpenOnEnterLibrary: () => Promise<void>;
  clearFocusPocketEntry: () => void;
  setOpen: (open: boolean, persist?: boolean) => Promise<void>;
  toggleOpen: () => Promise<void>;
  setWorkbenchOpen: (open: boolean, persist?: boolean) => Promise<void>;
  toggleWorkbenchOpen: () => Promise<void>;
  setMode: (
    mode: PanelMode,
    options?: {
      dockSide?: 'left' | 'right';
      anchorAtCursor?: boolean;
      previewAnchor?: { x: number; y: number };
    },
  ) => Promise<void>;
  toggleMaximize: () => Promise<void>;
  togglePin: () => Promise<void>;
  setDockWidthPct: (pct: number, persist?: boolean) => void;
  setPreviewFloatRect: (rect: { x: number; y: number; w: number; h: number }, persist?: boolean) => void;
  notifyFloatingWindowClosed: () => void;
  handleModeRequestedFromFloating: (mode: PanelMode, dockSide?: 'left' | 'right' | null) => void;
  setActiveTab: (tab: AssistantTab) => void;
  setPocketCategory: (category: PocketCategoryFilter) => void;
  setDictCategory: (category: string) => void;
  openConfirm: (confirm: Exclude<AssistantConfirmState, null>) => void;
  closeConfirm: () => void;

  /* 「锦囊妙计」素材管理 */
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
  isStandaloneWindow: false,
  prefs: DEFAULT_ASSISTANT_PREFS,
  libraryOpen: false,
  focusPocketEntryId: null,
  confirmState: null,

  setStandaloneWindow: (standalone) => set({ isStandaloneWindow: standalone }),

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

  applyExternalData: (workspacePath, data) => {
    if (get().workspacePath !== workspacePath) return;
    set({ data });
    void get().refreshDailyQuote();
  },

  applyNavigate: (nav) => {
    const tab = nav.tab;
    const pocketCategory = nav.pocketCategory;
    const focusEntryId = typeof nav.focusEntryId === 'string' ? nav.focusEntryId : null;
    const nextPrefs = normalizeAssistantPrefs({
      ...get().prefs,
      ...(tab === 'pocket' || tab === 'dictionary' || tab === 'semantic' ? { activeTab: tab } : {}),
      ...(pocketCategory === 'all' ||
      pocketCategory === 'word' ||
      pocketCategory === 'sentence' ||
      pocketCategory === 'paragraph' ||
      pocketCategory === 'idea'
        ? { pocketCategory }
        : {}),
    });
    set({
      prefs: nextPrefs,
      ...(focusEntryId ? { focusPocketEntryId: focusEntryId } : {}),
    });
  },

  clearWorkspace: () => {
    if (prefsSaveTimer) {
      clearTimeout(prefsSaveTimer);
      prefsSaveTimer = null;
    }
    loadInFlight = null;
    if (isTauriRuntime() && !get().isStandaloneWindow) {
      void closePanelWindow('assistant').catch(() => {});
    }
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

  setLibraryOpen: async (open) => {
    const { workspacePath, isStandaloneWindow } = get();
    if (isStandaloneWindow) {
      if (!open) {
        await get().flushAllPending();
        await closePanelWindow('assistant');
      }
      return;
    }
    if (open) {
      set({ libraryOpen: true });
      if (isTauriRuntime() && workspacePath) {
        await openPanelWindow('assistant', { workspacePath }).catch(() => {});
      }
    } else {
      set({ libraryOpen: false, confirmState: null, focusPocketEntryId: null });
      if (isTauriRuntime()) {
        await closePanelWindow('assistant').catch(() => {});
      }
    }
  },

  openFromDailyQuote: async (entryId) => {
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

    const { workspacePath, isStandaloneWindow } = get();
    if (!isStandaloneWindow && isTauriRuntime() && workspacePath) {
      await openPanelWindow('assistant', {
        workspacePath,
        navigate: {
          tab: 'pocket',
          pocketCategory: 'sentence',
          focusEntryId: entryId ?? null,
        },
      }).catch(() => {});
    }
  },

  syncFloatingOpenOnEnterWorkbench: async () => {
    if (get().isStandaloneWindow) return;
    if (isTauriRuntime()) {
      const floatingAlive = await isPanelWindowOpen('assistant').catch(() => false);
      if (floatingAlive) {
        const nextPrefs = normalizeAssistantPrefs({
          ...get().prefs,
          open: true,
          mode: 'floating',
        });
        set({ prefs: nextPrefs, libraryOpen: true });
        return;
      }
      if (get().prefs.open && get().prefs.mode === 'floating') {
        const nextPrefs = normalizeAssistantPrefs({ ...get().prefs, open: false });
        set({ prefs: nextPrefs, libraryOpen: false });
      }
      return;
    }
    // 浏览器预览模式：若书架页正开着悬浮锦囊，进入作品时无缝衔接为工作台悬浮态。
    if (get().libraryOpen) {
      const nextPrefs = normalizeAssistantPrefs({
        ...get().prefs,
        open: true,
        mode: 'floating',
      });
      set({ prefs: nextPrefs, libraryOpen: false });
    }
  },

  syncFloatingOpenOnEnterLibrary: async () => {
    if (get().isStandaloneWindow) return;
    if (isTauriRuntime()) {
      const floatingAlive = await isPanelWindowOpen('assistant').catch(() => false);
      set({ libraryOpen: floatingAlive });
      return;
    }
    if (get().prefs.open && get().prefs.mode === 'floating') {
      set({ libraryOpen: true });
    }
  },

  clearFocusPocketEntry: () => set({ focusPocketEntryId: null }),

  setOpen: async (open, persist = true) => {
    const { workspacePath, prefs, isStandaloneWindow } = get();
    if (isStandaloneWindow) {
      if (!open) {
        await get().flushAllPending();
        await closePanelWindow('assistant');
      }
      return;
    }
    if (open) {
      if (prefs.mode !== 'floating') {
        claimMainPanelSlot('assistant');
      }
      const nextPrefs = normalizeAssistantPrefs({ ...get().prefs, open: true });
      set({ prefs: nextPrefs });
      if (persist) schedulePrefsPersist(get, true);
      if (nextPrefs.mode === 'floating' && isTauriRuntime() && workspacePath) {
        set({ libraryOpen: true });
        await openPanelWindow('assistant', { workspacePath }).catch(() => {});
      }
    } else {
      await get().flushAllPending();
      const nextPrefs = normalizeAssistantPrefs({ ...get().prefs, open: false });
      set({
        prefs: nextPrefs,
        libraryOpen: false,
        confirmState: null,
        focusPocketEntryId: null,
      });
      if (persist) schedulePrefsPersist(get, true);
      if (nextPrefs.mode === 'floating' && isTauriRuntime()) {
        await closePanelWindow('assistant').catch(() => {});
      }
    }
  },

  toggleOpen: async () => {
    await get().setOpen(!get().prefs.open, true);
  },

  setWorkbenchOpen: async (open, persist = true) => {
    await get().setOpen(open, persist);
  },

  toggleWorkbenchOpen: async () => {
    await get().toggleOpen();
  },

  setMode: async (mode, options) => {
    const { workspacePath, prefs, isStandaloneWindow } = get();
    await get().flushAllPending();

    const nextDockSide = options?.dockSide ?? prefs.dockSide;
    const nextNonFull: 'floating' | 'docked' =
      mode === 'fullscreen' ? prefs.lastNonFullMode : mode;
    const nextPrefs = normalizeAssistantPrefs({
      ...prefs,
      open: true,
      mode,
      dockSide: nextDockSide,
      lastNonFullMode: nextNonFull,
      ...(mode === 'floating' && options?.previewAnchor
        ? {
            floatX: Math.round(options.previewAnchor.x),
            floatY: Math.round(options.previewAnchor.y),
          }
        : {}),
    });

    if (!isStandaloneWindow && mode !== 'floating') {
      claimMainPanelSlot('assistant');
    }
    set({ prefs: nextPrefs, libraryOpen: mode === 'floating' });
    await updateAssistantPrefsIpc(nextPrefs).catch(() => {});

    if (!isTauriRuntime()) return;

    if (isStandaloneWindow) {
      if (mode !== 'floating') {
        await requestPanelMode('assistant', mode, nextDockSide).catch(() => {});
      }
      return;
    }

    if (mode === 'floating') {
      if (workspacePath) {
        await openPanelWindow('assistant', {
          workspacePath,
          anchorAtCursor: Boolean(options?.anchorAtCursor),
        }).catch(() => {});
      }
    } else {
      await closePanelWindow('assistant').catch(() => {});
    }
  },

  toggleMaximize: async () => {
    const { prefs } = get();
    const target: PanelMode =
      prefs.mode === 'fullscreen' ? prefs.lastNonFullMode : 'fullscreen';
    await get().setMode(target);
  },

  togglePin: async () => {
    const nextPinned = !get().prefs.pinned;
    const nextPrefs = normalizeAssistantPrefs({ ...get().prefs, pinned: nextPinned });
    set({ prefs: nextPrefs });
    if (isTauriRuntime()) {
      await setPanelWindowPinned('assistant', nextPinned).catch(() => {});
    } else {
      schedulePrefsPersist(get, false);
    }
  },

  setDockWidthPct: (pct, persist = true) => {
    const clamped = Math.max(28, Math.min(72, Math.round(pct)));
    const nextPrefs = normalizeAssistantPrefs({ ...get().prefs, dockWidthPct: clamped });
    set({ prefs: nextPrefs });
    if (persist) schedulePrefsPersist(get, false);
  },

  setPreviewFloatRect: (rect, persist = true) => {
    const nextPrefs = normalizeAssistantPrefs({
      ...get().prefs,
      floatX: Math.round(rect.x),
      floatY: Math.round(rect.y),
      floatW: Math.max(420, Math.round(rect.w)),
      floatH: Math.max(420, Math.round(rect.h)),
    });
    set({ prefs: nextPrefs });
    if (persist) schedulePrefsPersist(get, false);
  },

  notifyFloatingWindowClosed: () => {
    const current = get().prefs;
    const shouldClosePrefs = current.mode === 'floating' && current.open;
    const nextPrefs = shouldClosePrefs
      ? normalizeAssistantPrefs({ ...current, open: false })
      : current;
    set({
      prefs: nextPrefs,
      libraryOpen: false,
      confirmState: null,
      focusPocketEntryId: null,
    });
    if (shouldClosePrefs) {
      schedulePrefsPersist(get, true);
    }
  },

  handleModeRequestedFromFloating: (mode, dockSide) => {
    if (mode !== 'floating') {
      claimMainPanelSlot('assistant');
    }
    const nextPrefs = normalizeAssistantPrefs({
      ...get().prefs,
      open: true,
      mode,
      dockSide: dockSide ?? get().prefs.dockSide,
      lastNonFullMode: mode === 'fullscreen' ? get().prefs.lastNonFullMode : mode,
    });
    set({ prefs: nextPrefs, libraryOpen: false });
    schedulePrefsPersist(get, false);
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

registerMainSlotCloser('assistant', () => {
  const s = useAssistantStore.getState();
  if (!s.isStandaloneWindow && s.prefs.open && s.prefs.mode !== 'floating') {
    const nextPrefs = normalizeAssistantPrefs({ ...s.prefs, open: false });
    useAssistantStore.setState({
      prefs: nextPrefs,
      confirmState: null,
      focusPocketEntryId: null,
    });
    schedulePrefsPersist(useAssistantStore.getState, true);
  }
});
