/**
 * 设定台领域 Store（V2 阶段一）：
 *
 * - 掌管世界书分类与词条、人物卡与关系网画布、全书总纲、自由剧情节点、多时间轴；
 * - 350ms 按资源键防抖合批自动保存 + 结构操作即时落盘 + `flushAllPending` 强刷盘；
 * - 提供记忆化词典构建器 `getEntityDictionary()` 与 `dictionaryVersion` 供编辑器零延迟感知；
 * - 统一管理三态流转（独立悬浮窗 ↔ 停靠分屏 ↔ 独占主画布）与设定台直删确认弹窗。
 */

import { create } from 'zustand';

import {
  closePanelWindow,
  deleteCharacter as deleteCharacterIpc,
  deleteWorldCategory as deleteWorldCategoryIpc,
  deleteWorldEntry as deleteWorldEntryIpc,
  isTauriRuntime,
  loadStudioData,
  openPanelWindow,
  requestPanelMode,
  saveCharacterGraph as saveCharacterGraphIpc,
  saveMasterOutline as saveMasterOutlineIpc,
  savePlotBeats as savePlotBeatsIpc,
  savePlotTimelines as savePlotTimelinesIpc,
  saveWorldCategories as saveWorldCategoriesIpc,
  setPanelWindowPinned,
  updateStudioPrefs,
  upsertCharacter as upsertCharacterIpc,
  upsertWorldEntry as upsertWorldEntryIpc,
} from '@/services/ipc';
import { claimMainPanelSlot, registerMainSlotCloser } from '@/stores/panel-dock';
import type {
  CharacterEdge,
  CharacterGraph,
  CharacterItem,
  CharSubView,
  DeleteCategoryStrategy,
  PlotBeat,
  PlotSubView,
  PlotTimelines,
  StudioData,
  StudioMode,
  StudioNavigatePayload,
  StudioPrefs,
  StudioTab,
  TimelineEvent,
  TimelineTrack,
  WorldCategory,
  WorldEntry,
} from '@/types/ipc';
import { describeError } from '@/types/ipc';

export const DEFAULT_STUDIO_PREFS: StudioPrefs = {
  mode: 'docked',
  lastNonFullMode: 'docked',
  dockSide: 'right',
  dockWidthPct: 50,
  pinned: false,
  floatX: null,
  floatY: null,
  floatW: 880,
  floatH: 620,
  activeTab: 'world',
  charSub: 'profiles',
  plotSub: 'outline',
  entityHighlight: true,
};

export interface EntityDictionaryItem {
  term: string;
  kind: 'world' | 'character';
  id: string;
  title: string;
  badge: string;
  aliases: string[];
  summary: string;
}

export type StudioConfirmRequest =
  | {
      kind: 'delete-world-category';
      category: WorldCategory;
      entryCount: number;
      otherCategories: WorldCategory[];
    }
  | {
      kind: 'delete-world-entry';
      entry: WorldEntry;
    }
  | {
      kind: 'delete-character';
      character: CharacterItem;
      relatedEdgeCount: number;
    }
  | {
      kind: 'delete-edge';
      edge: CharacterEdge;
      fromName: string;
      toName: string;
    }
  | {
      kind: 'delete-beat';
      beat: PlotBeat;
    }
  | {
      kind: 'delete-timeline-track';
      track: TimelineTrack;
    }
  | {
      kind: 'delete-timeline-event';
      trackId: string;
      event: TimelineEvent;
    };

export type StudioSaveState = 'saved' | 'saving' | 'error';

interface PendingTask {
  timer: ReturnType<typeof setTimeout> | null;
  run: () => Promise<void>;
}

const pendingTasks = new Map<string, PendingTask>();
let prefsSaveTimer: ReturnType<typeof setTimeout> | null = null;
let cachedDictVersion = -1;
let cachedDictResult: EntityDictionaryItem[] = [];

function clearAllPendingTimers() {
  for (const task of pendingTasks.values()) {
    if (task.timer) clearTimeout(task.timer);
  }
  pendingTasks.clear();
}

function uid(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

export function plainStudioSummary(raw: string, max = 68): string {
  const clean = String(raw || '')
    .replace(/[#>*`\-]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '暂无简介';
  return clean.length > max ? `${clean.slice(0, max)}…` : clean;
}

export function normalizeStudioPrefs(raw?: Partial<StudioPrefs> | null): StudioPrefs {
  const base = { ...DEFAULT_STUDIO_PREFS, ...raw };
  const mode: StudioMode =
    base.mode === 'docked' || base.mode === 'fullscreen' || base.mode === 'floating'
      ? base.mode
      : 'docked';
  const lastNonFullMode = base.lastNonFullMode === 'floating' ? 'floating' : 'docked';
  const dockSide = base.dockSide === 'left' ? 'left' : 'right';
  const activeTab: StudioTab =
    base.activeTab === 'character' || base.activeTab === 'plot' || base.activeTab === 'world'
      ? base.activeTab
      : 'world';
  const charSub: CharSubView = base.charSub === 'graph' ? 'graph' : 'profiles';
  const plotSub: PlotSubView = base.plotSub === 'timeline' ? 'timeline' : 'outline';
  return {
    ...base,
    mode,
    lastNonFullMode,
    dockSide,
    dockWidthPct: Math.max(28, Math.min(72, Math.round(base.dockWidthPct || 50))),
    floatW: Math.max(540, Math.round(base.floatW || 880)),
    floatH: Math.max(420, Math.round(base.floatH || 620)),
    activeTab,
    charSub,
    plotSub,
    entityHighlight: base.entityHighlight !== false,
  };
}

interface StudioState {
  workspacePath: string | null;
  bookId: string | null;
  bookTitle: string;
  data: StudioData | null;
  loading: boolean;
  saveState: StudioSaveState;
  saveError: string | null;
  open: boolean;
  isStandaloneWindow: boolean;
  prefs: StudioPrefs;
  /** 词条识别相关字段每次变动自增，用于驱动编辑器装饰 O(1) 感知。 */
  dictionaryVersion: number;

  /* 面板内临时选态（不强制写盘） */
  worldSearch: string;
  activeCategoryId: string;
  activeEntryId: string | null;
  charSearch: string;
  charRoleFilter: string;
  activeCharId: string | null;
  confirmRequest: StudioConfirmRequest | null;

  /* 生命周期与跨窗同步 */
  setStandaloneWindow: (standalone: boolean) => void;
  applyPrefsFromConfig: (raw?: Partial<StudioPrefs> | null) => void;
  loadForBook: (workspacePath: string, bookId: string, bookTitle: string) => Promise<void>;
  reloadFromDisk: () => Promise<void>;
  applyExternalData: (bookId: string, data: StudioData) => void;
  clearBook: () => void;
  flushAllPending: () => Promise<boolean>;

  /* 入口、三态流转与偏好 */
  setOpen: (open: boolean) => Promise<void>;
  toggleOpen: () => Promise<void>;
  openAt: (nav: StudioNavigatePayload) => Promise<void>;
  applyNavigate: (nav: StudioNavigatePayload) => void;
  setMode: (
    mode: StudioMode,
    options?: {
      dockSide?: 'left' | 'right';
      anchorAtCursor?: boolean;
      previewAnchor?: { x: number; y: number };
    },
  ) => Promise<void>;
  toggleMaximize: () => Promise<void>;
  togglePin: () => Promise<void>;
  setDockSide: (side: 'left' | 'right') => void;
  setDockWidthPct: (pct: number, persist?: boolean) => void;
  setPreviewFloatRect: (rect: { x: number; y: number; w: number; h: number }, persist?: boolean) => void;
  setActiveTab: (tab: StudioTab) => void;
  setCharSub: (sub: CharSubView) => void;
  setPlotSub: (sub: PlotSubView) => void;
  toggleEntityHighlight: () => void;
  notifyFloatingWindowClosed: () => void;
  handleModeRequestedFromFloating: (mode: StudioMode, dockSide?: 'left' | 'right' | null) => void;

  /* 选择与筛选 */
  setWorldSearch: (q: string) => void;
  setActiveCategoryId: (id: string) => void;
  setActiveEntryId: (id: string | null) => void;
  setCharSearch: (q: string) => void;
  setCharRoleFilter: (role: string) => void;
  setActiveCharId: (id: string | null) => void;
  openConfirm: (req: StudioConfirmRequest) => void;
  closeConfirm: () => void;

  /* 世界书 CRUD */
  addWorldCategory: (name: string) => Promise<void>;
  renameWorldCategory: (id: string, name: string) => Promise<void>;
  reorderWorldCategories: (fromId: string, toId: string) => Promise<void>;
  confirmDeleteWorldCategory: (categoryId: string, strategy: DeleteCategoryStrategy) => Promise<void>;
  createWorldEntry: (prefillName?: string) => Promise<string | null>;
  updateWorldEntry: (entryId: string, patch: Partial<WorldEntry>) => void;
  confirmDeleteWorldEntry: (entryId: string) => Promise<void>;

  /* 人物卡与关系网 CRUD */
  createCharacter: (prefillName?: string) => Promise<string | null>;
  updateCharacter: (charId: string, patch: Partial<CharacterItem>) => void;
  confirmDeleteCharacter: (charId: string) => Promise<void>;
  updateCharacterGraph: (
    updater: (prev: CharacterGraph) => CharacterGraph,
    immediate?: boolean,
  ) => void;
  confirmDeleteEdge: (edgeId: string) => Promise<void>;

  /* 大纲与多时间轴 CRUD */
  updateMasterOutline: (markdown: string) => void;
  addPlotBeat: () => string | null;
  updatePlotBeat: (beatId: string, patch: Partial<PlotBeat>) => void;
  reorderPlotBeats: (fromId: string, toId: string) => Promise<void>;
  confirmDeletePlotBeat: (beatId: string) => Promise<void>;
  setActiveTimelineTrack: (trackId: string) => void;
  addTimelineTrack: () => void;
  renameTimelineTrack: (trackId: string, name: string) => Promise<void>;
  reorderTimelineTracks: (fromId: string, toId: string) => Promise<void>;
  confirmDeleteTimelineTrack: (trackId: string) => Promise<void>;
  addTimelineEvent: (trackId: string) => string | null;
  updateTimelineEvent: (trackId: string, eventId: string, patch: Partial<TimelineEvent>) => void;
  reorderTimelineEvents: (trackId: string, fromId: string, toId: string) => Promise<void>;
  confirmDeleteTimelineEvent: (trackId: string, eventId: string) => Promise<void>;

  /* 词典读取 */
  getEntityDictionary: () => EntityDictionaryItem[];
}

function pickSelectionDefaults(
  data: StudioData,
  prevEntryId: string | null,
  prevCharId: string | null,
  prevCategoryId: string,
) {
  const activeCategoryId =
    prevCategoryId === 'all' || data.world.categories.some((c) => c.id === prevCategoryId)
      ? prevCategoryId
      : 'all';
  const activeEntryId = data.world.entries.some((e) => e.id === prevEntryId)
    ? prevEntryId
    : (data.world.entries[0]?.id ?? null);
  const activeCharId = data.characters.items.some((c) => c.id === prevCharId)
    ? prevCharId
    : (data.characters.items[0]?.id ?? null);
  return { activeCategoryId, activeEntryId, activeCharId };
}

function schedulePrefsPersist(prefs: StudioPrefs, delayMs = 260) {
  if (prefsSaveTimer) clearTimeout(prefsSaveTimer);
  prefsSaveTimer = setTimeout(() => {
    prefsSaveTimer = null;
    void updateStudioPrefs(prefs).catch(() => {});
  }, delayMs);
}

function enqueueDebouncedSave(
  key: string,
  run: () => Promise<void>,
  set: (partial: Partial<StudioState>) => void,
  delayMs = 350,
) {
  const existing = pendingTasks.get(key);
  if (existing?.timer) clearTimeout(existing.timer);
  set({ saveState: 'saving', saveError: null });

  const execute = async () => {
    pendingTasks.delete(key);
    try {
      await run();
      if (pendingTasks.size === 0) {
        set({ saveState: 'saved', saveError: null });
      }
    } catch (err) {
      set({ saveState: 'error', saveError: describeError(err) });
    }
  };

  const timer = setTimeout(() => {
    void execute();
  }, delayMs);

  pendingTasks.set(key, { timer, run: execute });
}

async function runImmediateMutation(
  keyPrefix: string,
  fn: () => Promise<StudioData>,
  set: (partial: Partial<StudioState> | ((s: StudioState) => Partial<StudioState>)) => void,
  bumpDict = false,
): Promise<StudioData | null> {
  // 清理同前缀挂起防抖任务，避免旧状态晚到覆盖新操作。
  for (const [k, task] of Array.from(pendingTasks.entries())) {
    if (k === keyPrefix || k.startsWith(keyPrefix)) {
      if (task.timer) clearTimeout(task.timer);
      pendingTasks.delete(k);
    }
  }
  set({ saveState: 'saving', saveError: null });
  try {
    const nextData = await fn();
    set((state) => {
      const sel = pickSelectionDefaults(
        nextData,
        state.activeEntryId,
        state.activeCharId,
        state.activeCategoryId,
      );
      return {
        data: nextData,
        ...sel,
        saveState: pendingTasks.size === 0 ? 'saved' : 'saving',
        saveError: null,
        dictionaryVersion: bumpDict ? state.dictionaryVersion + 1 : state.dictionaryVersion,
      };
    });
    return nextData;
  } catch (err) {
    set({ saveState: 'error', saveError: describeError(err) });
    return null;
  }
}

export const useStudioStore = create<StudioState>((set, get) => ({
  workspacePath: null,
  bookId: null,
  bookTitle: '',
  data: null,
  loading: false,
  saveState: 'saved',
  saveError: null,
  open: false,
  isStandaloneWindow: false,
  prefs: DEFAULT_STUDIO_PREFS,
  dictionaryVersion: 0,

  worldSearch: '',
  activeCategoryId: 'all',
  activeEntryId: null,
  charSearch: '',
  charRoleFilter: 'all',
  activeCharId: null,
  confirmRequest: null,

  setStandaloneWindow: (standalone) => set({ isStandaloneWindow: standalone }),

  applyPrefsFromConfig: (raw) => {
    const prefs = normalizeStudioPrefs(raw);
    set({ prefs });
  },

  loadForBook: async (workspacePath, bookId, bookTitle) => {
    if (get().bookId && get().bookId !== bookId) {
      await get().flushAllPending();
    }
    set({
      workspacePath,
      bookId,
      bookTitle,
      loading: true,
      saveState: 'saved',
      saveError: null,
    });
    try {
      const data = await loadStudioData(workspacePath, bookId);
      const sel = pickSelectionDefaults(data, null, null, 'all');
      set((s) => ({
        data,
        loading: false,
        ...sel,
        dictionaryVersion: s.dictionaryVersion + 1,
      }));
      // 若桌面端独立悬浮窗正处于打开状态，切换作品时同步更新独立窗上下文。
      if (isTauriRuntime() && !get().isStandaloneWindow && get().open && get().prefs.mode === 'floating') {
        void openPanelWindow('studio', { workspacePath, bookId, bookTitle }).catch(() => {});
      }
    } catch (err) {
      set({ loading: false, saveState: 'error', saveError: describeError(err) });
    }
  },

  reloadFromDisk: async () => {
    const { workspacePath, bookId } = get();
    if (!workspacePath || !bookId) return;
    try {
      const data = await loadStudioData(workspacePath, bookId);
      set((state) => {
        const sel = pickSelectionDefaults(
          data,
          state.activeEntryId,
          state.activeCharId,
          state.activeCategoryId,
        );
        return {
          data,
          ...sel,
          dictionaryVersion: state.dictionaryVersion + 1,
        };
      });
    } catch {
      // 忽略后台刷新失败
    }
  },

  applyExternalData: (bookId, data) => {
    if (get().bookId !== bookId) return;
    set((state) => {
      const sel = pickSelectionDefaults(
        data,
        state.activeEntryId,
        state.activeCharId,
        state.activeCategoryId,
      );
      return {
        data,
        ...sel,
        dictionaryVersion: state.dictionaryVersion + 1,
      };
    });
  },

  clearBook: () => {
    clearAllPendingTimers();
    if (isTauriRuntime() && !get().isStandaloneWindow && get().open && get().prefs.mode === 'floating') {
      void closePanelWindow('studio').catch(() => {});
    }
    set({
      workspacePath: null,
      bookId: null,
      bookTitle: '',
      data: null,
      loading: false,
      saveState: 'saved',
      saveError: null,
      open: false,
      confirmRequest: null,
      activeEntryId: null,
      activeCharId: null,
    });
  },

  flushAllPending: async () => {
    if (prefsSaveTimer) {
      clearTimeout(prefsSaveTimer);
      prefsSaveTimer = null;
      await updateStudioPrefs(get().prefs).catch(() => {});
    }
    const entries = Array.from(pendingTasks.values());
    if (entries.length === 0) return get().saveState !== 'error';
    for (const task of entries) {
      if (task.timer) clearTimeout(task.timer);
    }
    await Promise.all(entries.map((t) => t.run()));
    return get().saveState !== 'error';
  },

  setOpen: async (open) => {
    const { workspacePath, bookId, bookTitle, prefs, isStandaloneWindow } = get();
    if (isStandaloneWindow) {
      if (!open) {
        await get().flushAllPending();
        await closePanelWindow('studio');
      }
      return;
    }
    if (open) {
      if (!workspacePath || !bookId) return;
      if (prefs.mode !== 'floating') {
        claimMainPanelSlot('studio');
      }
      set({ open: true });
      if (prefs.mode === 'floating' && isTauriRuntime()) {
        await openPanelWindow('studio', { workspacePath, bookId, bookTitle }).catch(() => {});
      }
    } else {
      await get().flushAllPending();
      set({ open: false });
      if (prefs.mode === 'floating' && isTauriRuntime()) {
        await closePanelWindow('studio').catch(() => {});
      }
    }
  },

  toggleOpen: async () => {
    await get().setOpen(!get().open);
  },

  openAt: async (nav) => {
    const { workspacePath, bookId, bookTitle, prefs, isStandaloneWindow } = get();
    if (!workspacePath || !bookId) return;
    get().applyNavigate(nav);

    const nextPrefs = normalizeStudioPrefs({
      ...prefs,
      activeTab: nav.tab,
      charSub: nav.charSub ?? prefs.charSub,
      plotSub: nav.plotSub ?? prefs.plotSub,
    });
    if (!isStandaloneWindow && nextPrefs.mode !== 'floating') {
      claimMainPanelSlot('studio');
    }
    set({ open: true, prefs: nextPrefs });
    schedulePrefsPersist(nextPrefs);

    if (!isStandaloneWindow && nextPrefs.mode === 'floating' && isTauriRuntime()) {
      await openPanelWindow('studio', {
        workspacePath,
        bookId,
        bookTitle,
        navigate: nav as unknown as Record<string, unknown>,
      }).catch(() => {});
    }
  },

  applyNavigate: (nav) => {
    set((state) => ({
      prefs: normalizeStudioPrefs({
        ...state.prefs,
        activeTab: nav.tab,
        charSub: nav.charSub ?? state.prefs.charSub,
        plotSub: nav.plotSub ?? state.prefs.plotSub,
      }),
      activeCategoryId: nav.entryId ? 'all' : state.activeCategoryId,
      activeEntryId: nav.entryId ?? state.activeEntryId,
      activeCharId: nav.charId ?? state.activeCharId,
    }));
  },

  setMode: async (mode, options) => {
    const { workspacePath, bookId, bookTitle, prefs, isStandaloneWindow } = get();
    await get().flushAllPending();

    const nextDockSide = options?.dockSide ?? prefs.dockSide;
    const nextNonFull: 'floating' | 'docked' =
      mode === 'fullscreen' ? prefs.lastNonFullMode : mode;
    const nextPrefs = normalizeStudioPrefs({
      ...prefs,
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
      claimMainPanelSlot('studio');
    }
    set({ prefs: nextPrefs, open: true });
    await updateStudioPrefs(nextPrefs).catch(() => {});

    if (!isTauriRuntime()) return;

    if (isStandaloneWindow) {
      if (mode !== 'floating') {
        await requestPanelMode('studio', mode, nextDockSide).catch(() => {});
      }
      return;
    }

    if (mode === 'floating') {
      if (workspacePath && bookId) {
        await openPanelWindow('studio', {
          workspacePath,
          bookId,
          bookTitle,
          anchorAtCursor: Boolean(options?.anchorAtCursor),
        }).catch(() => {});
      }
    } else {
      await closePanelWindow('studio').catch(() => {});
    }
  },

  toggleMaximize: async () => {
    const { prefs } = get();
    const target: StudioMode =
      prefs.mode === 'fullscreen' ? prefs.lastNonFullMode : 'fullscreen';
    await get().setMode(target);
  },

  togglePin: async () => {
    const nextPinned = !get().prefs.pinned;
    const nextPrefs = normalizeStudioPrefs({ ...get().prefs, pinned: nextPinned });
    set({ prefs: nextPrefs });
    if (isTauriRuntime()) {
      await setPanelWindowPinned('studio', nextPinned).catch(() => {});
    } else {
      schedulePrefsPersist(nextPrefs, 100);
    }
  },

  setDockSide: (side) => {
    const nextPrefs = normalizeStudioPrefs({ ...get().prefs, dockSide: side });
    set({ prefs: nextPrefs });
    schedulePrefsPersist(nextPrefs);
  },

  setDockWidthPct: (pct, persist = true) => {
    const clamped = Math.max(28, Math.min(72, Math.round(pct)));
    const nextPrefs = normalizeStudioPrefs({ ...get().prefs, dockWidthPct: clamped });
    set({ prefs: nextPrefs });
    if (persist) schedulePrefsPersist(nextPrefs);
  },

  setPreviewFloatRect: (rect, persist = true) => {
    const nextPrefs = normalizeStudioPrefs({
      ...get().prefs,
      floatX: Math.round(rect.x),
      floatY: Math.round(rect.y),
      floatW: Math.max(540, Math.round(rect.w)),
      floatH: Math.max(420, Math.round(rect.h)),
    });
    set({ prefs: nextPrefs });
    if (persist) schedulePrefsPersist(nextPrefs);
  },

  setActiveTab: (tab) => {
    const nextPrefs = normalizeStudioPrefs({ ...get().prefs, activeTab: tab });
    set({ prefs: nextPrefs });
    schedulePrefsPersist(nextPrefs);
  },

  setCharSub: (sub) => {
    const nextPrefs = normalizeStudioPrefs({ ...get().prefs, charSub: sub });
    set({ prefs: nextPrefs });
    schedulePrefsPersist(nextPrefs);
  },

  setPlotSub: (sub) => {
    const nextPrefs = normalizeStudioPrefs({ ...get().prefs, plotSub: sub });
    set({ prefs: nextPrefs });
    schedulePrefsPersist(nextPrefs);
  },

  toggleEntityHighlight: () => {
    const next = !get().prefs.entityHighlight;
    const nextPrefs = normalizeStudioPrefs({ ...get().prefs, entityHighlight: next });
    set({ prefs: nextPrefs });
    schedulePrefsPersist(nextPrefs, 150);
  },

  notifyFloatingWindowClosed: () => {
    if (get().prefs.mode === 'floating') {
      set({ open: false });
    }
  },

  handleModeRequestedFromFloating: (mode, dockSide) => {
    if (mode !== 'floating') {
      claimMainPanelSlot('studio');
    }
    const nextPrefs = normalizeStudioPrefs({
      ...get().prefs,
      mode,
      dockSide: dockSide ?? get().prefs.dockSide,
      lastNonFullMode: mode === 'fullscreen' ? get().prefs.lastNonFullMode : mode,
    });
    set({ open: true, prefs: nextPrefs });
    schedulePrefsPersist(nextPrefs, 100);
  },

  setWorldSearch: (q) => set({ worldSearch: q }),
  setActiveCategoryId: (id) => set({ activeCategoryId: id }),
  setActiveEntryId: (id) => set({ activeEntryId: id }),
  setCharSearch: (q) => set({ charSearch: q }),
  setCharRoleFilter: (role) => set({ charRoleFilter: role }),
  setActiveCharId: (id) => set({ activeCharId: id }),
  openConfirm: (req) => set({ confirmRequest: req }),
  closeConfirm: () => set({ confirmRequest: null }),

  addWorldCategory: async (name) => {
    const { workspacePath, bookId, data } = get();
    const trimmed = name.trim();
    if (!workspacePath || !bookId || !data || !trimmed) return;
    const created: WorldCategory = { id: uid('cat'), name: trimmed };
    const nextCats = [...data.world.categories, created];
    set({ activeCategoryId: created.id });
    await runImmediateMutation(
      'world:categories',
      () => saveWorldCategoriesIpc(workspacePath, bookId, nextCats),
      set,
      true,
    );
  },

  renameWorldCategory: async (id, name) => {
    const { workspacePath, bookId, data } = get();
    const trimmed = name.trim();
    if (!workspacePath || !bookId || !data || !trimmed) return;
    const nextCats = data.world.categories.map((c) => (c.id === id ? { ...c, name: trimmed } : c));
    await runImmediateMutation(
      'world:categories',
      () => saveWorldCategoriesIpc(workspacePath, bookId, nextCats),
      set,
      true,
    );
  },

  reorderWorldCategories: async (fromId, toId) => {
    const { workspacePath, bookId, data } = get();
    if (!workspacePath || !bookId || !data || fromId === toId) return;
    const list = [...data.world.categories];
    const fromIdx = list.findIndex((c) => c.id === fromId);
    const toIdx = list.findIndex((c) => c.id === toId);
    if (fromIdx === -1 || toIdx === -1) return;
    const [moved] = list.splice(fromIdx, 1);
    if (!moved) return;
    list.splice(toIdx, 0, moved);
    await runImmediateMutation(
      'world:categories',
      () => saveWorldCategoriesIpc(workspacePath, bookId, list),
      set,
      false,
    );
  },

  confirmDeleteWorldCategory: async (categoryId, strategy) => {
    const { workspacePath, bookId } = get();
    if (!workspacePath || !bookId) return;
    set((s) => ({
      activeCategoryId: s.activeCategoryId === categoryId ? 'all' : s.activeCategoryId,
      confirmRequest: null,
    }));
    await runImmediateMutation(
      'world:',
      () => deleteWorldCategoryIpc(workspacePath, bookId, categoryId, strategy),
      set,
      true,
    );
  },

  createWorldEntry: async (prefillName = '') => {
    const { workspacePath, bookId, data, activeCategoryId } = get();
    if (!workspacePath || !bookId || !data) return null;
    const categoryId =
      activeCategoryId !== 'all' && data.world.categories.some((c) => c.id === activeCategoryId)
        ? activeCategoryId
        : (data.world.categories[0]?.id ?? 'cat-place');
    const created: WorldEntry = {
      id: uid('w'),
      categoryId,
      name: prefillName.trim(),
      aliases: [],
      tags: [],
      body: '',
      updatedAt: Date.now(),
    };
    set((s) => ({
      data: s.data
        ? {
            ...s.data,
            world: { ...s.data.world, entries: [created, ...s.data.world.entries] },
          }
        : s.data,
      activeEntryId: created.id,
      dictionaryVersion: s.dictionaryVersion + (created.name ? 1 : 0),
    }));
    await runImmediateMutation(
      `world:entry:${created.id}`,
      () => upsertWorldEntryIpc(workspacePath, bookId, created),
      set,
      Boolean(created.name),
    );
    return created.id;
  },

  updateWorldEntry: (entryId, patch) => {
    const { workspacePath, bookId, data } = get();
    if (!workspacePath || !bookId || !data) return;
    const current = data.world.entries.find((e) => e.id === entryId);
    if (!current) return;
    const updated: WorldEntry = { ...current, ...patch, updatedAt: Date.now() };
    const affectsDict =
      patch.name !== undefined ||
      patch.aliases !== undefined ||
      patch.categoryId !== undefined ||
      patch.body !== undefined;

    set((s) => ({
      data: s.data
        ? {
            ...s.data,
            world: {
              ...s.data.world,
              entries: s.data.world.entries.map((e) => (e.id === entryId ? updated : e)),
            },
          }
        : s.data,
      dictionaryVersion: affectsDict ? s.dictionaryVersion + 1 : s.dictionaryVersion,
    }));

    enqueueDebouncedSave(
      `world:entry:${entryId}`,
      async () => {
        const latest = get().data?.world.entries.find((e) => e.id === entryId);
        if (!latest) return;
        await upsertWorldEntryIpc(workspacePath, bookId, latest);
      },
      set,
    );
  },

  confirmDeleteWorldEntry: async (entryId) => {
    const { workspacePath, bookId } = get();
    if (!workspacePath || !bookId) return;
    set({ confirmRequest: null });
    await runImmediateMutation(
      `world:entry:${entryId}`,
      () => deleteWorldEntryIpc(workspacePath, bookId, entryId),
      set,
      true,
    );
  },

  createCharacter: async (prefillName = '') => {
    const { workspacePath, bookId, data } = get();
    if (!workspacePath || !bookId || !data) return null;
    const created: CharacterItem = {
      id: uid('c'),
      name: prefillName.trim(),
      aliases: [],
      roles: [],
      summary: '',
      attrs: [],
      notes: '',
      updatedAt: Date.now(),
    };
    set((s) => ({
      data: s.data
        ? {
            ...s.data,
            characters: {
              ...s.data.characters,
              items: [created, ...s.data.characters.items],
              graph: {
                ...s.data.characters.graph,
                nodes: {
                  ...s.data.characters.graph.nodes,
                  [created.id]: { inGraph: false, x: 240, y: 200 },
                },
              },
            },
          }
        : s.data,
      activeCharId: created.id,
      dictionaryVersion: s.dictionaryVersion + (created.name ? 1 : 0),
    }));
    await runImmediateMutation(
      `char:${created.id}`,
      () => upsertCharacterIpc(workspacePath, bookId, created),
      set,
      Boolean(created.name),
    );
    return created.id;
  },

  updateCharacter: (charId, patch) => {
    const { workspacePath, bookId, data } = get();
    if (!workspacePath || !bookId || !data) return;
    const current = data.characters.items.find((c) => c.id === charId);
    if (!current) return;
    const updated: CharacterItem = { ...current, ...patch, updatedAt: Date.now() };
    const affectsDict =
      patch.name !== undefined ||
      patch.aliases !== undefined ||
      patch.roles !== undefined ||
      patch.summary !== undefined ||
      patch.notes !== undefined;

    set((s) => ({
      data: s.data
        ? {
            ...s.data,
            characters: {
              ...s.data.characters,
              items: s.data.characters.items.map((c) => (c.id === charId ? updated : c)),
            },
          }
        : s.data,
      dictionaryVersion: affectsDict ? s.dictionaryVersion + 1 : s.dictionaryVersion,
    }));

    enqueueDebouncedSave(
      `char:${charId}`,
      async () => {
        const latest = get().data?.characters.items.find((c) => c.id === charId);
        if (!latest) return;
        await upsertCharacterIpc(workspacePath, bookId, latest);
      },
      set,
    );
  },

  confirmDeleteCharacter: async (charId) => {
    const { workspacePath, bookId } = get();
    if (!workspacePath || !bookId) return;
    set({ confirmRequest: null });
    await runImmediateMutation(
      `char:${charId}`,
      () => deleteCharacterIpc(workspacePath, bookId, charId),
      set,
      true,
    );
  },

  updateCharacterGraph: (updater, immediate = false) => {
    const { workspacePath, bookId, data } = get();
    if (!workspacePath || !bookId || !data) return;
    const nextGraph = updater(data.characters.graph);
    set((s) => ({
      data: s.data
        ? {
            ...s.data,
            characters: { ...s.data.characters, graph: nextGraph },
          }
        : s.data,
    }));
    if (immediate) {
      void runImmediateMutation(
        'char:graph',
        () => saveCharacterGraphIpc(workspacePath, bookId, get().data?.characters.graph ?? nextGraph),
        set,
        false,
      );
      return;
    }
    enqueueDebouncedSave(
      'char:graph',
      async () => {
        const latest = get().data?.characters.graph;
        if (!latest) return;
        await saveCharacterGraphIpc(workspacePath, bookId, latest);
      },
      set,
      260,
    );
  },

  confirmDeleteEdge: async (edgeId) => {
    set({ confirmRequest: null });
    get().updateCharacterGraph(
      (prev) => ({
        ...prev,
        edges: prev.edges.filter((e) => e.id !== edgeId),
      }),
      true,
    );
  },

  updateMasterOutline: (markdown) => {
    const { workspacePath, bookId, data } = get();
    if (!workspacePath || !bookId || !data) return;
    set((s) => ({
      data: s.data ? { ...s.data, plot: { ...s.data.plot, masterOutline: markdown } } : s.data,
    }));
    enqueueDebouncedSave(
      'plot:master',
      async () => {
        const latest = get().data?.plot.masterOutline;
        if (latest === undefined) return;
        await saveMasterOutlineIpc(workspacePath, bookId, latest);
      },
      set,
    );
  },

  addPlotBeat: () => {
    const { workspacePath, bookId, data } = get();
    if (!workspacePath || !bookId || !data) return null;
    const created: PlotBeat = { id: uid('b'), title: '', body: '', done: false };
    const nextBeats = [...data.plot.beats, created];
    set((s) => ({
      data: s.data ? { ...s.data, plot: { ...s.data.plot, beats: nextBeats } } : s.data,
    }));
    void runImmediateMutation(
      'plot:beats',
      () => savePlotBeatsIpc(workspacePath, bookId, get().data?.plot.beats ?? nextBeats),
      set,
      false,
    );
    return created.id;
  },

  updatePlotBeat: (beatId, patch) => {
    const { workspacePath, bookId, data } = get();
    if (!workspacePath || !bookId || !data) return;
    const nextBeats = data.plot.beats.map((b) => (b.id === beatId ? { ...b, ...patch } : b));
    set((s) => ({
      data: s.data ? { ...s.data, plot: { ...s.data.plot, beats: nextBeats } } : s.data,
    }));
    const immediate = patch.done !== undefined && patch.title === undefined && patch.body === undefined;
    if (immediate) {
      void runImmediateMutation(
        'plot:beats',
        () => savePlotBeatsIpc(workspacePath, bookId, get().data?.plot.beats ?? nextBeats),
        set,
        false,
      );
      return;
    }
    enqueueDebouncedSave(
      'plot:beats',
      async () => {
        const latest = get().data?.plot.beats;
        if (!latest) return;
        await savePlotBeatsIpc(workspacePath, bookId, latest);
      },
      set,
    );
  },

  reorderPlotBeats: async (fromId, toId) => {
    const { workspacePath, bookId, data } = get();
    if (!workspacePath || !bookId || !data || fromId === toId) return;
    const arr = [...data.plot.beats];
    const fromIdx = arr.findIndex((b) => b.id === fromId);
    const toIdx = arr.findIndex((b) => b.id === toId);
    if (fromIdx === -1 || toIdx === -1) return;
    const [moved] = arr.splice(fromIdx, 1);
    if (!moved) return;
    arr.splice(toIdx, 0, moved);
    set((s) => ({
      data: s.data ? { ...s.data, plot: { ...s.data.plot, beats: arr } } : s.data,
    }));
    await runImmediateMutation(
      'plot:beats',
      () => savePlotBeatsIpc(workspacePath, bookId, arr),
      set,
      false,
    );
  },

  confirmDeletePlotBeat: async (beatId) => {
    const { workspacePath, bookId, data } = get();
    set({ confirmRequest: null });
    if (!workspacePath || !bookId || !data) return;
    const nextBeats = data.plot.beats.filter((b) => b.id !== beatId);
    await runImmediateMutation(
      'plot:beats',
      () => savePlotBeatsIpc(workspacePath, bookId, nextBeats),
      set,
      false,
    );
  },

  setActiveTimelineTrack: (trackId) => {
    const { workspacePath, bookId, data } = get();
    if (!workspacePath || !bookId || !data) return;
    const nextTimelines: PlotTimelines = { ...data.plot.timelines, activeTrackId: trackId };
    set((s) => ({
      data: s.data ? { ...s.data, plot: { ...s.data.plot, timelines: nextTimelines } } : s.data,
    }));
    enqueueDebouncedSave(
      'plot:timelines',
      async () => {
        const latest = get().data?.plot.timelines;
        if (!latest) return;
        await savePlotTimelinesIpc(workspacePath, bookId, latest);
      },
      set,
      200,
    );
  },

  addTimelineTrack: () => {
    const { workspacePath, bookId, data } = get();
    if (!workspacePath || !bookId || !data) return;
    const created: TimelineTrack = {
      id: uid('tl'),
      name: `新时间轴 ${data.plot.timelines.tracks.length + 1}`,
      events: [{ id: uid('ev'), time: '时间点', title: '新事件节点', desc: '' }],
    };
    const nextTimelines: PlotTimelines = {
      ...data.plot.timelines,
      activeTrackId: created.id,
      tracks: [...data.plot.timelines.tracks, created],
    };
    set((s) => ({
      data: s.data ? { ...s.data, plot: { ...s.data.plot, timelines: nextTimelines } } : s.data,
    }));
    void runImmediateMutation(
      'plot:timelines',
      () => savePlotTimelinesIpc(workspacePath, bookId, nextTimelines),
      set,
      false,
    );
  },

  renameTimelineTrack: async (trackId, name) => {
    const { workspacePath, bookId, data } = get();
    const trimmed = name.trim();
    if (!workspacePath || !bookId || !data || !trimmed) return;
    const nextTimelines: PlotTimelines = {
      ...data.plot.timelines,
      tracks: data.plot.timelines.tracks.map((t) =>
        t.id === trackId ? { ...t, name: trimmed } : t,
      ),
    };
    await runImmediateMutation(
      'plot:timelines',
      () => savePlotTimelinesIpc(workspacePath, bookId, nextTimelines),
      set,
      false,
    );
  },

  reorderTimelineTracks: async (fromId, toId) => {
    const { workspacePath, bookId, data } = get();
    if (!workspacePath || !bookId || !data || fromId === toId) return;
    const arr = [...data.plot.timelines.tracks];
    const fromIdx = arr.findIndex((t) => t.id === fromId);
    const toIdx = arr.findIndex((t) => t.id === toId);
    if (fromIdx === -1 || toIdx === -1) return;
    const [moved] = arr.splice(fromIdx, 1);
    if (!moved) return;
    arr.splice(toIdx, 0, moved);
    const nextTimelines: PlotTimelines = { ...data.plot.timelines, tracks: arr };
    await runImmediateMutation(
      'plot:timelines',
      () => savePlotTimelinesIpc(workspacePath, bookId, nextTimelines),
      set,
      false,
    );
  },

  confirmDeleteTimelineTrack: async (trackId) => {
    const { workspacePath, bookId, data } = get();
    set({ confirmRequest: null });
    if (!workspacePath || !bookId || !data) return;
    const remaining = data.plot.timelines.tracks.filter((t) => t.id !== trackId);
    if (remaining.length === 0) return;
    const nextActive =
      data.plot.timelines.activeTrackId === trackId
        ? (remaining[0]?.id ?? 'tl-main')
        : data.plot.timelines.activeTrackId;
    const nextTimelines: PlotTimelines = {
      ...data.plot.timelines,
      activeTrackId: nextActive,
      tracks: remaining,
    };
    await runImmediateMutation(
      'plot:timelines',
      () => savePlotTimelinesIpc(workspacePath, bookId, nextTimelines),
      set,
      false,
    );
  },

  addTimelineEvent: (trackId) => {
    const { workspacePath, bookId, data } = get();
    if (!workspacePath || !bookId || !data) return null;
    const created: TimelineEvent = { id: uid('ev'), time: '新时间点', title: '', desc: '' };
    const nextTimelines: PlotTimelines = {
      ...data.plot.timelines,
      tracks: data.plot.timelines.tracks.map((t) =>
        t.id === trackId ? { ...t, events: [...t.events, created] } : t,
      ),
    };
    set((s) => ({
      data: s.data ? { ...s.data, plot: { ...s.data.plot, timelines: nextTimelines } } : s.data,
    }));
    void runImmediateMutation(
      'plot:timelines',
      () => savePlotTimelinesIpc(workspacePath, bookId, get().data?.plot.timelines ?? nextTimelines),
      set,
      false,
    );
    return created.id;
  },

  updateTimelineEvent: (trackId, eventId, patch) => {
    const { workspacePath, bookId, data } = get();
    if (!workspacePath || !bookId || !data) return;
    const nextTimelines: PlotTimelines = {
      ...data.plot.timelines,
      tracks: data.plot.timelines.tracks.map((t) =>
        t.id === trackId
          ? {
              ...t,
              events: t.events.map((ev) => (ev.id === eventId ? { ...ev, ...patch } : ev)),
            }
          : t,
      ),
    };
    set((s) => ({
      data: s.data ? { ...s.data, plot: { ...s.data.plot, timelines: nextTimelines } } : s.data,
    }));
    enqueueDebouncedSave(
      'plot:timelines',
      async () => {
        const latest = get().data?.plot.timelines;
        if (!latest) return;
        await savePlotTimelinesIpc(workspacePath, bookId, latest);
      },
      set,
    );
  },

  reorderTimelineEvents: async (trackId, fromId, toId) => {
    const { workspacePath, bookId, data } = get();
    if (!workspacePath || !bookId || !data || fromId === toId) return;
    const track = data.plot.timelines.tracks.find((t) => t.id === trackId);
    if (!track) return;
    const arr = [...track.events];
    const fromIdx = arr.findIndex((ev) => ev.id === fromId);
    const toIdx = arr.findIndex((ev) => ev.id === toId);
    if (fromIdx === -1 || toIdx === -1) return;
    const [moved] = arr.splice(fromIdx, 1);
    if (!moved) return;
    arr.splice(toIdx, 0, moved);
    const nextTimelines: PlotTimelines = {
      ...data.plot.timelines,
      tracks: data.plot.timelines.tracks.map((t) => (t.id === trackId ? { ...t, events: arr } : t)),
    };
    await runImmediateMutation(
      'plot:timelines',
      () => savePlotTimelinesIpc(workspacePath, bookId, nextTimelines),
      set,
      false,
    );
  },

  confirmDeleteTimelineEvent: async (trackId, eventId) => {
    const { workspacePath, bookId, data } = get();
    set({ confirmRequest: null });
    if (!workspacePath || !bookId || !data) return;
    const nextTimelines: PlotTimelines = {
      ...data.plot.timelines,
      tracks: data.plot.timelines.tracks.map((t) =>
        t.id === trackId ? { ...t, events: t.events.filter((ev) => ev.id !== eventId) } : t,
      ),
    };
    await runImmediateMutation(
      'plot:timelines',
      () => savePlotTimelinesIpc(workspacePath, bookId, nextTimelines),
      set,
      false,
    );
  },

  getEntityDictionary: () => {
    const { data, dictionaryVersion } = get();
    if (!data) return [];
    if (cachedDictVersion === dictionaryVersion) return cachedDictResult;

    const catMap = new Map(data.world.categories.map((c) => [c.id, c.name]));
    const list: EntityDictionaryItem[] = [];

    for (const entry of data.world.entries) {
      const seenTerms = new Set<string>();
      const terms = [entry.name, ...entry.aliases].map((t) => t.trim()).filter(Boolean);
      for (const term of terms) {
        if (seenTerms.has(term)) continue;
        seenTerms.add(term);
        list.push({
          term,
          kind: 'world',
          id: entry.id,
          title: entry.name || '未命名词条',
          badge: catMap.get(entry.categoryId) ?? '世界书',
          aliases: entry.aliases,
          summary: plainStudioSummary(entry.body, 72),
        });
      }
    }

    for (const ch of data.characters.items) {
      const seenTerms = new Set<string>();
      const terms = [ch.name, ...ch.aliases].map((t) => t.trim()).filter(Boolean);
      for (const term of terms) {
        if (seenTerms.has(term)) continue;
        seenTerms.add(term);
        list.push({
          term,
          kind: 'character',
          id: ch.id,
          title: ch.name || '未命名人物',
          badge: ch.roles[0] ?? '人物卡',
          aliases: ch.aliases,
          summary: ch.summary.trim() || plainStudioSummary(ch.notes, 72),
        });
      }
    }

    list.sort((a, b) => b.term.length - a.term.length);
    cachedDictVersion = dictionaryVersion;
    cachedDictResult = list;
    return list;
  },
}));

registerMainSlotCloser('studio', () => {
  const s = useStudioStore.getState();
  if (!s.isStandaloneWindow && s.open && s.prefs.mode !== 'floating') {
    void s.flushAllPending();
    useStudioStore.setState({ open: false });
  }
});
