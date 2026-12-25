/**
 * 手账领域 Store（V2 阶段二）：
 *
 * - 掌管批注、伏笔、作品级灵感、单章「作者的话」及体检忽略词；
 * - 350ms 防抖自动保存「作者的话」、600ms 防抖合批保存软锚定坐标平移，结构操作即时落盘 + `flushAllPending` 强刷盘；
 * - 持久化右侧「手账」展开状态、宽度、当前页签及正文装饰开关到 `AppConfig.journalPrefs`。
 */

import { create } from 'zustand';

import { anchorsEqual, reconcileTextAnchor } from '@/editor/softAnchor';
import {
  buildJournalCheckReport,
  closePanelWindow,
  dispatchPanelAction,
  isTauriRuntime,
  loadJournalData,
  openPanelWindow,
  requestPanelMode,
  saveChapterJournalMeta,
  saveJournalAnnotations,
  saveJournalCheckPrefs,
  saveJournalForeshadows,
  saveJournalNotes,
  setPanelWindowPinned,
  updateJournalPrefs,
} from '@/services/ipc';
import { claimMainPanelSlot, registerMainSlotCloser } from '@/stores/panel-dock';
import type {
  AnnotationItem,
  AnnotationType,
  ChapterJournalMeta,
  CheckReport,
  CheckScope,
  CheckTextOverride,
  ForeshadowAnchor,
  ForeshadowAnchorRole,
  ForeshadowItem,
  ForeshadowStatus,
  JournalData,
  JournalPrefs,
  JournalTab,
  NoteItem,
  PanelMode,
  TextAnchor,
} from '@/types/ipc';
import { describeError } from '@/types/ipc';

export const DEFAULT_JOURNAL_PREFS: JournalPrefs = {
  open: false,
  mode: 'docked',
  lastNonFullMode: 'docked',
  dockSide: 'right',
  dockWidthPct: 36,
  pinned: false,
  floatX: null,
  floatY: null,
  floatW: 480,
  floatH: 640,
  activeTab: 'annotations',
  showAnnotations: true,
  showForeshadows: true,
};

export type JournalSaveState = 'saved' | 'saving' | 'error';
export type AnnotationScopeFilter = 'chapter' | 'todo';

interface PendingTask {
  timer: ReturnType<typeof setTimeout> | null;
  run: () => Promise<void>;
}

const pendingTasks = new Map<string, PendingTask>();
let prefsSaveTimer: ReturnType<typeof setTimeout> | null = null;

function clearAllPendingTimers() {
  for (const task of pendingTasks.values()) {
    if (task.timer) clearTimeout(task.timer);
  }
  pendingTasks.clear();
}

function cancelPendingTask(key: string) {
  const prev = pendingTasks.get(key);
  if (prev?.timer) clearTimeout(prev.timer);
  pendingTasks.delete(key);
}

function uid(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeJournalPrefs(raw?: Partial<JournalPrefs> | null): JournalPrefs {
  const base = { ...DEFAULT_JOURNAL_PREFS, ...raw };
  const mode: PanelMode =
    base.mode === 'docked' || base.mode === 'fullscreen' || base.mode === 'floating'
      ? base.mode
      : 'docked';
  const lastNonFullMode: 'floating' | 'docked' =
    base.lastNonFullMode === 'floating' ? 'floating' : 'docked';
  const dockSide: 'left' | 'right' = base.dockSide === 'left' ? 'left' : 'right';
  const activeTab: JournalTab =
    base.activeTab === 'foreshadows' ||
    base.activeTab === 'notes' ||
    base.activeTab === 'check' ||
    base.activeTab === 'annotations'
      ? base.activeTab
      : 'annotations';
  return {
    open: Boolean(base.open),
    mode,
    lastNonFullMode,
    dockSide,
    dockWidthPct: Math.max(28, Math.min(72, Math.round(base.dockWidthPct || 36))),
    pinned: Boolean(base.pinned),
    floatX: typeof base.floatX === 'number' ? Math.round(base.floatX) : null,
    floatY: typeof base.floatY === 'number' ? Math.round(base.floatY) : null,
    floatW: Math.max(360, Math.round(base.floatW || 480)),
    floatH: Math.max(420, Math.round(base.floatH || 640)),
    activeTab,
    showAnnotations: base.showAnnotations !== false,
    showForeshadows: base.showForeshadows !== false,
  };
}

/** 从灵感单行输入解析正文与去重后的 `#标签` 列表。 */
export function parseNoteInput(raw: string): { text: string; tags: string[] } | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const tags: string[] = [];
  const seen = new Set<string>();
  const cleanText = trimmed
    .replace(/#([^\s#]+)/g, (_match, rawTag: string) => {
      const tag = rawTag.trim();
      if (tag && !seen.has(tag)) {
        seen.add(tag);
        tags.push(tag);
      }
      return '';
    })
    .replace(/\s+/g, ' ')
    .trim();
  return {
    text: cleanText || trimmed,
    tags,
  };
}

interface JournalState {
  workspacePath: string | null;
  bookId: string | null;
  bookTitle: string;
  data: JournalData | null;
  loading: boolean;
  saveState: JournalSaveState;
  saveError: string | null;
  isStandaloneWindow: boolean;
  prefs: JournalPrefs;
  /** 每次批注/伏笔或视觉开关变动递增，通知正文装饰刷新。 */
  markRevision: number;

  /* 面板内临时选态 */
  annScope: AnnotationScopeFilter;
  annTypeFilter: 'all' | AnnotationType;
  fsStatusFilter: 'all' | ForeshadowStatus;
  fsGroupByArc: boolean;
  fsSearch: string;
  expandedFsIds: string[];
  noteTagFilter: string;
  noteUsedExpanded: boolean;
  /** 每次右键插入「作者的话」时递增，通知卡片滚动并聚焦输入框。 */
  focusAuthorNoteToken: number;

  /* 体检（S2-4） */
  checkScope: CheckScope;
  checkReport: CheckReport | null;
  checkLoading: boolean;
  /** 当前选中的高频词（正文统一高亮定位）。 */
  activeCheckWord: string | null;
  /** 每次体检报告刷新时递增，供面板触发重新拉取。 */
  checkRevision: number;

  /* 生命周期与跨窗同步 */
  setStandaloneWindow: (standalone: boolean) => void;
  applyPrefsFromConfig: (raw?: Partial<JournalPrefs> | null) => void;
  loadForBook: (workspacePath: string, bookId: string, bookTitle?: string) => Promise<void>;
  reloadFromDisk: () => Promise<void>;
  applyExternalData: (bookId: string, data: JournalData) => void;
  clearBook: () => void;
  flushAllPending: () => Promise<boolean>;

  /* 面板开关、三态流转与偏好 */
  setOpen: (open: boolean, persist?: boolean) => Promise<void>;
  toggleOpen: () => Promise<void>;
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
  setActiveTab: (tab: JournalTab) => void;
  setShowAnnotations: (show: boolean) => void;
  setShowForeshadows: (show: boolean) => void;

  /* 批注筛态、统计与 CRUD */
  setAnnScope: (scope: AnnotationScopeFilter) => void;
  setAnnTypeFilter: (filter: 'all' | AnnotationType) => void;
  getPendingBlockingAnnotationCount: () => number;
  getChapterPendingBlockingAnnotations: (docId: string | null) => AnnotationItem[];
  addAnnotation: (input: {
    docId: string;
    type: AnnotationType;
    content: string;
    anchor: TextAnchor;
  }) => Promise<AnnotationItem>;
  /** 仅更新类型与正文；解决状态为不可逆终态，需走 `resolveAnnotation`。 */
  updateAnnotation: (
    id: string,
    patch: { type?: AnnotationType; content?: string },
  ) => Promise<void>;
  resolveAnnotation: (id: string) => Promise<void>;
  rebindAnnotationAnchor: (id: string, anchor: TextAnchor) => Promise<void>;
  deleteAnnotation: (id: string) => Promise<void>;

  /* 伏笔筛态与 CRUD */
  setFsStatusFilter: (status: 'all' | ForeshadowStatus) => void;
  toggleFsGroupByArc: () => void;
  setFsSearch: (search: string) => void;
  toggleFsExpanded: (id: string) => void;
  expandFs: (id: string) => void;
  createForeshadow: (input: {
    title: string;
    truth?: string;
    arcTag?: string;
    notes?: string;
    status?: ForeshadowStatus;
    anchor?: { role: ForeshadowAnchorRole; note?: string; anchor: TextAnchor } | null;
  }) => Promise<ForeshadowItem>;
  attachForeshadowAnchor: (
    foreshadowId: string,
    input: {
      role: ForeshadowAnchorRole;
      note?: string;
      anchor: TextAnchor;
      markResolved?: boolean;
    },
  ) => Promise<void>;
  updateForeshadow: (
    id: string,
    patch: {
      title?: string;
      truth?: string;
      arcTag?: string;
      notes?: string;
      status?: ForeshadowStatus;
    },
  ) => Promise<void>;
  cycleForeshadowStatus: (id: string) => Promise<void>;
  rebindForeshadowAnchor: (
    foreshadowId: string,
    anchorId: string,
    anchor: TextAnchor,
  ) => Promise<void>;
  removeForeshadowAnchor: (foreshadowId: string, anchorId: string) => Promise<void>;
  deleteForeshadow: (id: string) => Promise<void>;

  /* 软锚定实时平移与重吸附 */
  syncAnchorsFromDocEdit: (docId: string, mapFn: (anchor: TextAnchor) => TextAnchor) => void;
  reconcileAnchorsForDoc: (docId: string, plainText: string) => void;

  /* 单章「作者的话」 */
  getAuthorNote: (docId: string | null) => string | null;
  hasAuthorNote: (docId: string | null) => boolean;
  insertAuthorNote: (docId: string) => Promise<void>;
  updateAuthorNote: (docId: string, text: string) => void;
  removeAuthorNote: (docId: string) => Promise<void>;

  /* 作品级「灵感」 */
  setNoteTagFilter: (tag: string) => void;
  toggleNoteUsedExpanded: () => void;
  addNoteFromInput: (raw: string) => Promise<boolean>;
  toggleNoteUsed: (id: string) => Promise<void>;
  toggleNotePinned: (id: string) => Promise<void>;
  deleteNote: (id: string) => Promise<void>;

  /* 体检（S2-4） */
  setCheckScope: (scope: CheckScope) => void;
  /** 拉取体检报告；`overrides` 为尚未落盘的内存正文。 */
  refreshCheckReport: (
    activeDocId: string | null,
    overrides?: CheckTextOverride[],
  ) => Promise<void>;
  setActiveCheckWord: (word: string | null) => void;
  /** 忽略某高频词（作品级持久化）。 */
  ignoreCheckWord: (word: string) => Promise<void>;
  /** 恢复某个已忽略词。 */
  restoreCheckWord: (word: string) => Promise<void>;
}

function emptyJournalData(): JournalData {
  return {
    schemaVersion: 1,
    annotations: [],
    foreshadows: [],
    notes: [],
    chapters: {},
    checkPrefs: { schemaVersion: 1, ignoredWords: [] },
  };
}

function schedulePrefsPersist(prefs: JournalPrefs, immediate = false) {
  if (prefsSaveTimer) {
    clearTimeout(prefsSaveTimer);
    prefsSaveTimer = null;
  }
  const run = () => {
    void updateJournalPrefs(prefs).catch(() => {
      // 偏好落盘失败不阻塞界面响应
    });
  };
  if (immediate || typeof window === 'undefined') {
    run();
  } else {
    prefsSaveTimer = setTimeout(() => {
      prefsSaveTimer = null;
      run();
    }, 240);
  }
}

export const useJournalStore = create<JournalState>((set, get) => {
  const scheduleSave = (key: string, fn: () => Promise<void>, delayMs = 350) => {
    const prev = pendingTasks.get(key);
    if (prev?.timer) clearTimeout(prev.timer);
    const run = async () => {
      pendingTasks.delete(key);
      set({ saveState: 'saving', saveError: null });
      try {
        await fn();
        if (pendingTasks.size === 0) {
          set({ saveState: 'saved', saveError: null });
        }
      } catch (err) {
        set({ saveState: 'error', saveError: describeError(err) });
      }
    };
    const timer = delayMs > 0 ? setTimeout(() => void run(), delayMs) : null;
    pendingTasks.set(key, { timer, run });
    if (delayMs <= 0) {
      void run();
    }
  };

  const commitAuthorNoteNow = async (docId: string, text: string | null) => {
    const { workspacePath, bookId } = get();
    if (!workspacePath || !bookId) return;
    // 过期的防抖写入必须丢弃：移除作话会先清掉定时器再提交 null，但失焦触发的
    // `flushAllPending` 可能让已排队/在途的旧值任务晚于删除落盘，从而把刚删除的
    // `_journal/chapters/<docId>.json` 重新建出来（同步后再打开作品即表现为复活）。
    // 内存中的最新值才是唯一权威，与本次提交值不一致时直接放弃写盘。
    const currentAuthorNote = get().data?.chapters[docId]?.authorNote ?? null;
    if (currentAuthorNote !== text) return;
    const saved = await saveChapterJournalMeta(workspacePath, bookId, docId, text);
    if (get().bookId === bookId) {
      set((state) => {
        if (!state.data) return { data: saved };
        // 写盘期间用户又改动/移除了作话：保留更新的内存值，避免被较早的落盘结果回灌。
        const latest = state.data.chapters[docId]?.authorNote ?? null;
        if (latest !== text) return {};
        const nextChapters = { ...state.data.chapters };
        const serverMeta = saved.chapters[docId];
        if (serverMeta) {
          nextChapters[docId] = serverMeta;
        } else {
          delete nextChapters[docId];
        }
        return {
          data: {
            ...state.data,
            chapters: nextChapters,
          },
        };
      });
    }
  };

  const commitAnnotationsNow = async (targetBookId: string, annotations: AnnotationItem[]) => {
    const { workspacePath, bookId } = get();
    if (!workspacePath || bookId !== targetBookId) return;
    const saved = await saveJournalAnnotations(workspacePath, targetBookId, annotations);
    if (get().bookId === targetBookId) {
      set((state) => ({
        data: state.data ? { ...state.data, annotations: saved.annotations } : saved,
      }));
    }
  };

  const persistAnnotations = async (nextAnnotations: AnnotationItem[]) => {
    const { workspacePath, bookId } = get();
    if (!workspacePath || !bookId) return;
    cancelPendingTask(`anchors-ann:${bookId}`);
    set({ saveState: 'saving', saveError: null });
    try {
      await commitAnnotationsNow(bookId, nextAnnotations);
      if (pendingTasks.size === 0) {
        set({ saveState: 'saved', saveError: null });
      }
    } catch (err) {
      set({ saveState: 'error', saveError: describeError(err) });
    }
  };

  const commitForeshadowsNow = async (targetBookId: string, foreshadows: ForeshadowItem[]) => {
    const { workspacePath, bookId } = get();
    if (!workspacePath || bookId !== targetBookId) return;
    const saved = await saveJournalForeshadows(workspacePath, targetBookId, foreshadows);
    if (get().bookId === targetBookId) {
      set((state) => ({
        data: state.data ? { ...state.data, foreshadows: saved.foreshadows } : saved,
      }));
    }
  };

  const persistForeshadows = async (nextForeshadows: ForeshadowItem[]) => {
    const { workspacePath, bookId } = get();
    if (!workspacePath || !bookId) return;
    cancelPendingTask(`anchors-fs:${bookId}`);
    set({ saveState: 'saving', saveError: null });
    try {
      await commitForeshadowsNow(bookId, nextForeshadows);
      if (pendingTasks.size === 0) {
        set({ saveState: 'saved', saveError: null });
      }
    } catch (err) {
      set({ saveState: 'error', saveError: describeError(err) });
    }
  };

  const persistNotes = async (nextNotes: NoteItem[]) => {
    const { workspacePath, bookId } = get();
    if (!workspacePath || !bookId) return;
    set({ saveState: 'saving', saveError: null });
    try {
      const saved = await saveJournalNotes(workspacePath, bookId, nextNotes);
      if (get().bookId === bookId) {
        set((state) => ({
          data: state.data ? { ...state.data, notes: saved.notes } : saved,
          saveState: 'saved',
        }));
      }
    } catch (err) {
      set({ saveState: 'error', saveError: describeError(err) });
    }
  };

  return {
    workspacePath: null,
    bookId: null,
    bookTitle: '',
    data: null,
    loading: false,
    saveState: 'saved',
    saveError: null,
    isStandaloneWindow: false,
    prefs: DEFAULT_JOURNAL_PREFS,
    markRevision: 0,

    annScope: 'chapter',
    annTypeFilter: 'all',
    fsStatusFilter: 'all',
    fsGroupByArc: false,
    fsSearch: '',
    expandedFsIds: [],
    noteTagFilter: 'all',
    noteUsedExpanded: false,
    focusAuthorNoteToken: 0,

    checkScope: 'chapter',
    checkReport: null,
    checkLoading: false,
    activeCheckWord: null,
    checkRevision: 0,

    setStandaloneWindow: (standalone) => set({ isStandaloneWindow: standalone }),

    applyPrefsFromConfig: (raw) => {
      set((s) => ({
        prefs: normalizeJournalPrefs(raw),
        markRevision: s.markRevision + 1,
      }));
    },

    loadForBook: async (workspacePath, bookId, bookTitle = '') => {
      clearAllPendingTimers();
      const prevPrefs = get().prefs;
      // 避免进入作品时从历史配置突兀弹出独立悬浮窗（仅停靠/独占态自动恢复，独立窗按需开启）。
      const nextPrefs =
        !get().isStandaloneWindow && prevPrefs.open && prevPrefs.mode === 'floating'
          ? normalizeJournalPrefs({ ...prevPrefs, open: false })
          : prevPrefs;
      set((s) => ({
        workspacePath,
        bookId,
        bookTitle,
        prefs: nextPrefs,
        loading: true,
        saveState: 'saved',
        saveError: null,
        annScope: 'chapter',
        annTypeFilter: 'all',
        fsStatusFilter: 'all',
        fsGroupByArc: false,
        fsSearch: '',
        expandedFsIds: [],
        noteTagFilter: 'all',
        noteUsedExpanded: false,
        markRevision: s.markRevision + 1,
        checkReport: null,
        checkLoading: false,
        activeCheckWord: null,
      }));
      try {
        const data = await loadJournalData(workspacePath, bookId);
        if (get().bookId === bookId) {
          set((s) => ({ data, loading: false, markRevision: s.markRevision + 1 }));
        }
      } catch (err) {
        if (get().bookId === bookId) {
          set((s) => ({
            data: emptyJournalData(),
            loading: false,
            saveState: 'error',
            saveError: describeError(err),
            markRevision: s.markRevision + 1,
          }));
        }
      }
    },

    reloadFromDisk: async () => {
      const { workspacePath, bookId } = get();
      if (!workspacePath || !bookId) return;
      try {
        const data = await loadJournalData(workspacePath, bookId);
        if (get().bookId === bookId) {
          set((s) => ({ data, markRevision: s.markRevision + 1 }));
        }
      } catch {
        // 忽略后台刷新异常
      }
    },

    applyExternalData: (bookId, data) => {
      if (get().bookId !== bookId) return;
      set((s) => ({ data, markRevision: s.markRevision + 1 }));
    },

    clearBook: () => {
      clearAllPendingTimers();
      if (isTauriRuntime() && !get().isStandaloneWindow && get().prefs.open && get().prefs.mode === 'floating') {
        void closePanelWindow('journal').catch(() => {});
      }
      set((s) => ({
        workspacePath: null,
        bookId: null,
        bookTitle: '',
        data: null,
        loading: false,
        saveState: 'saved',
        saveError: null,
        annScope: 'chapter',
        annTypeFilter: 'all',
        fsStatusFilter: 'all',
        fsGroupByArc: false,
        fsSearch: '',
        expandedFsIds: [],
        noteTagFilter: 'all',
        noteUsedExpanded: false,
        markRevision: s.markRevision + 1,
        checkReport: null,
        checkLoading: false,
        activeCheckWord: null,
      }));
    },

    flushAllPending: async () => {
      if (prefsSaveTimer) {
        clearTimeout(prefsSaveTimer);
        prefsSaveTimer = null;
        await updateJournalPrefs(get().prefs).catch(() => {});
      }
      const tasks = [...pendingTasks.values()];
      pendingTasks.clear();
      for (const task of tasks) {
        if (task.timer) clearTimeout(task.timer);
      }
      if (tasks.length === 0) return true;
      set({ saveState: 'saving', saveError: null });
      try {
        for (const task of tasks) {
          await task.run();
        }
        set({ saveState: 'saved', saveError: null });
        return true;
      } catch (err) {
        set({ saveState: 'error', saveError: describeError(err) });
        return false;
      }
    },

    setOpen: async (open, persist = true) => {
      const { workspacePath, bookId, bookTitle, prefs, isStandaloneWindow } = get();
      if (isStandaloneWindow) {
        if (!open) {
          await get().flushAllPending();
          await closePanelWindow('journal');
        }
        return;
      }
      if (open) {
        if (prefs.mode !== 'floating') {
          claimMainPanelSlot('journal');
        }
        const next = normalizeJournalPrefs({ ...get().prefs, open: true });
        set({ prefs: next });
        if (persist) schedulePrefsPersist(next, true);
        if (next.mode === 'floating' && isTauriRuntime() && workspacePath && bookId) {
          await openPanelWindow('journal', { workspacePath, bookId, bookTitle }).catch(() => {});
        }
      } else {
        await get().flushAllPending();
        const next = normalizeJournalPrefs({ ...get().prefs, open: false });
        set({ prefs: next });
        if (persist) schedulePrefsPersist(next, true);
        if (next.mode === 'floating' && isTauriRuntime()) {
          await closePanelWindow('journal').catch(() => {});
        }
      }
    },

    toggleOpen: async () => {
      await get().setOpen(!get().prefs.open, true);
    },

    setMode: async (mode, options) => {
      const { workspacePath, bookId, bookTitle, prefs, isStandaloneWindow } = get();
      await get().flushAllPending();

      const nextDockSide = options?.dockSide ?? prefs.dockSide;
      const nextNonFull: 'floating' | 'docked' =
        mode === 'fullscreen' ? prefs.lastNonFullMode : mode;
      const nextPrefs = normalizeJournalPrefs({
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
        claimMainPanelSlot('journal');
      }
      set({ prefs: nextPrefs });
      await updateJournalPrefs(nextPrefs).catch(() => {});

      if (!isTauriRuntime()) return;

      if (isStandaloneWindow) {
        if (mode !== 'floating') {
          await requestPanelMode('journal', mode, nextDockSide).catch(() => {});
        }
        return;
      }

      if (mode === 'floating') {
        if (workspacePath && bookId) {
          await openPanelWindow('journal', {
            workspacePath,
            bookId,
            bookTitle,
            anchorAtCursor: Boolean(options?.anchorAtCursor),
          }).catch(() => {});
        }
      } else {
        await closePanelWindow('journal').catch(() => {});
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
      const nextPrefs = normalizeJournalPrefs({ ...get().prefs, pinned: nextPinned });
      set({ prefs: nextPrefs });
      if (isTauriRuntime()) {
        await setPanelWindowPinned('journal', nextPinned).catch(() => {});
      } else {
        schedulePrefsPersist(nextPrefs, false);
      }
    },

    setDockWidthPct: (pct, persist = true) => {
      const clamped = Math.max(28, Math.min(72, Math.round(pct)));
      const next = normalizeJournalPrefs({ ...get().prefs, dockWidthPct: clamped });
      set({ prefs: next });
      if (persist) schedulePrefsPersist(next, false);
    },

    setPreviewFloatRect: (rect, persist = true) => {
      const next = normalizeJournalPrefs({
        ...get().prefs,
        floatX: Math.round(rect.x),
        floatY: Math.round(rect.y),
        floatW: Math.max(360, Math.round(rect.w)),
        floatH: Math.max(420, Math.round(rect.h)),
      });
      set({ prefs: next });
      if (persist) schedulePrefsPersist(next, false);
    },

    notifyFloatingWindowClosed: () => {
      if (get().prefs.mode === 'floating' && get().prefs.open) {
        const next = normalizeJournalPrefs({ ...get().prefs, open: false });
        set({ prefs: next });
        schedulePrefsPersist(next, true);
      }
    },

    handleModeRequestedFromFloating: (mode, dockSide) => {
      if (mode !== 'floating') {
        claimMainPanelSlot('journal');
      }
      const next = normalizeJournalPrefs({
        ...get().prefs,
        open: true,
        mode,
        dockSide: dockSide ?? get().prefs.dockSide,
        lastNonFullMode: mode === 'fullscreen' ? get().prefs.lastNonFullMode : mode,
      });
      set({ prefs: next });
      schedulePrefsPersist(next, false);
    },

    setActiveTab: (tab) => {
      const next = normalizeJournalPrefs({ ...get().prefs, activeTab: tab });
      set({ prefs: next });
      schedulePrefsPersist(next, true);
    },

    setShowAnnotations: (show) => {
      const next = normalizeJournalPrefs({ ...get().prefs, showAnnotations: show });
      set((s) => ({ prefs: next, markRevision: s.markRevision + 1 }));
      schedulePrefsPersist(next, true);
    },

    setShowForeshadows: (show) => {
      const next = normalizeJournalPrefs({ ...get().prefs, showForeshadows: show });
      set((s) => ({ prefs: next, markRevision: s.markRevision + 1 }));
      schedulePrefsPersist(next, true);
    },

    /* ------------------------------ 批注 ------------------------------ */

    setAnnScope: (scope) =>
      set((s) => ({
        annScope: scope,
        annTypeFilter: scope === 'todo' && s.annTypeFilter === 'note' ? 'all' : s.annTypeFilter,
      })),

    setAnnTypeFilter: (filter) => set({ annTypeFilter: filter }),

    getPendingBlockingAnnotationCount: () => {
      const anns = get().data?.annotations ?? [];
      return anns.filter((a) => !a.resolved && a.type !== 'note').length;
    },

    getChapterPendingBlockingAnnotations: (docId) => {
      if (!docId) return [];
      const anns = get().data?.annotations ?? [];
      return anns.filter((a) => a.docId === docId && !a.resolved && a.type !== 'note');
    },

    addAnnotation: async ({ docId, type, content, anchor }) => {
      const now = Date.now();
      const item: AnnotationItem = {
        id: uid('ann'),
        docId,
        type,
        content: content.trim(),
        anchor: { ...anchor, docId },
        resolved: false,
        createdAt: now,
        updatedAt: now,
      };
      const base = get().data ?? emptyJournalData();
      const nextAnnotations = [item, ...base.annotations];
      set((s) => ({
        data: { ...base, annotations: nextAnnotations },
        markRevision: s.markRevision + 1,
      }));
      await persistAnnotations(nextAnnotations);
      return item;
    },

    updateAnnotation: async (id, patch) => {
      const base = get().data ?? emptyJournalData();
      const now = Date.now();
      const nextAnnotations = base.annotations.map((ann) => {
        if (ann.id !== id) return ann;
        const nextType = patch.type ?? ann.type;
        // 脂批不参与解决流程；行动型批注保留既有状态（解决为终态，只能经 resolveAnnotation 单向置位）。
        const nextResolved = nextType === 'note' ? false : ann.resolved;
        return {
          ...ann,
          type: nextType,
          content: patch.content !== undefined ? patch.content.trim() : ann.content,
          resolved: nextResolved,
          updatedAt: now,
        };
      });
      set((s) => ({
        data: { ...base, annotations: nextAnnotations },
        markRevision: s.markRevision + 1,
      }));
      await persistAnnotations(nextAnnotations);
    },

    resolveAnnotation: async (id) => {
      const base = get().data ?? emptyJournalData();
      const target = base.annotations.find((ann) => ann.id === id);
      // 已解决是终态，脂批无需解决：这两种情况直接返回，杜绝任何“重开”回流。
      if (!target || target.type === 'note' || target.resolved) return;
      const now = Date.now();
      const nextAnnotations = base.annotations.map((ann) =>
        ann.id === id ? { ...ann, resolved: true, updatedAt: now } : ann,
      );
      set((s) => ({
        data: { ...base, annotations: nextAnnotations },
        markRevision: s.markRevision + 1,
      }));
      await persistAnnotations(nextAnnotations);
    },

    rebindAnnotationAnchor: async (id, anchor) => {
      const base = get().data ?? emptyJournalData();
      const now = Date.now();
      const nextAnnotations = base.annotations.map((ann) =>
        ann.id === id
          ? {
              ...ann,
              docId: anchor.docId,
              anchor: { ...anchor, orphaned: false },
              updatedAt: now,
            }
          : ann,
      );
      set((s) => ({
        data: { ...base, annotations: nextAnnotations },
        markRevision: s.markRevision + 1,
      }));
      await persistAnnotations(nextAnnotations);
    },

    deleteAnnotation: async (id) => {
      const base = get().data ?? emptyJournalData();
      const nextAnnotations = base.annotations.filter((ann) => ann.id !== id);
      set((s) => ({
        data: { ...base, annotations: nextAnnotations },
        markRevision: s.markRevision + 1,
      }));
      await persistAnnotations(nextAnnotations);
    },

    /* ------------------------------ 伏笔 ------------------------------ */

    setFsStatusFilter: (status) => set({ fsStatusFilter: status }),

    toggleFsGroupByArc: () => set((s) => ({ fsGroupByArc: !s.fsGroupByArc })),

    setFsSearch: (search) => set({ fsSearch: search }),

    toggleFsExpanded: (id) =>
      set((s) => ({
        expandedFsIds: s.expandedFsIds.includes(id)
          ? s.expandedFsIds.filter((item) => item !== id)
          : [...s.expandedFsIds, id],
      })),

    expandFs: (id) =>
      set((s) => ({
        expandedFsIds: s.expandedFsIds.includes(id)
          ? s.expandedFsIds
          : [...s.expandedFsIds, id],
      })),

    createForeshadow: async ({ title, truth = '', arcTag = '', notes = '', status = 'open', anchor }) => {
      const now = Date.now();
      const anchors: ForeshadowAnchor[] = anchor
        ? [
            {
              id: uid('fa'),
              role: anchor.role,
              note: (anchor.note ?? '').trim(),
              anchor: { ...anchor.anchor },
              createdAt: now,
            },
          ]
        : [];
      const created: ForeshadowItem = {
        id: uid('fs'),
        title: title.trim(),
        truth: truth.trim(),
        status,
        arcTag: arcTag.trim().replace(/^#+/, ''),
        notes: notes.trim(),
        anchors,
        createdAt: now,
        updatedAt: now,
      };
      const base = get().data ?? emptyJournalData();
      const nextForeshadows = [created, ...base.foreshadows];
      set((s) => ({
        data: { ...base, foreshadows: nextForeshadows },
        expandedFsIds: [created.id, ...s.expandedFsIds],
        markRevision: s.markRevision + 1,
      }));
      await persistForeshadows(nextForeshadows);
      return created;
    },

    attachForeshadowAnchor: async (foreshadowId, { role, note = '', anchor, markResolved = false }) => {
      const base = get().data ?? emptyJournalData();
      const now = Date.now();
      const newAnchor: ForeshadowAnchor = {
        id: uid('fa'),
        role,
        note: note.trim(),
        anchor: { ...anchor },
        createdAt: now,
      };
      const nextForeshadows = base.foreshadows.map((fs) => {
        if (fs.id !== foreshadowId) return fs;
        return {
          ...fs,
          status: markResolved && fs.status === 'open' ? ('resolved' as const) : fs.status,
          anchors: [...fs.anchors, newAnchor],
          updatedAt: now,
        };
      });
      set((s) => ({
        data: { ...base, foreshadows: nextForeshadows },
        expandedFsIds: s.expandedFsIds.includes(foreshadowId)
          ? s.expandedFsIds
          : [...s.expandedFsIds, foreshadowId],
        markRevision: s.markRevision + 1,
      }));
      await persistForeshadows(nextForeshadows);
    },

    updateForeshadow: async (id, patch) => {
      const base = get().data ?? emptyJournalData();
      const now = Date.now();
      const nextForeshadows = base.foreshadows.map((fs) => {
        if (fs.id !== id) return fs;
        return {
          ...fs,
          title: patch.title !== undefined ? patch.title.trim() || fs.title : fs.title,
          truth: patch.truth !== undefined ? patch.truth.trim() : fs.truth,
          arcTag:
            patch.arcTag !== undefined ? patch.arcTag.trim().replace(/^#+/, '') : fs.arcTag,
          notes: patch.notes !== undefined ? patch.notes.trim() : fs.notes,
          status: patch.status ?? fs.status,
          updatedAt: now,
        };
      });
      set((s) => ({
        data: { ...base, foreshadows: nextForeshadows },
        markRevision: s.markRevision + 1,
      }));
      await persistForeshadows(nextForeshadows);
    },

    cycleForeshadowStatus: async (id) => {
      const base = get().data ?? emptyJournalData();
      const now = Date.now();
      const order: ForeshadowStatus[] = ['open', 'resolved', 'setup'];
      const nextForeshadows = base.foreshadows.map((fs) => {
        if (fs.id !== id) return fs;
        const nextStatus = order[(order.indexOf(fs.status) + 1) % order.length] ?? 'open';
        return { ...fs, status: nextStatus, updatedAt: now };
      });
      set((s) => ({
        data: { ...base, foreshadows: nextForeshadows },
        markRevision: s.markRevision + 1,
      }));
      await persistForeshadows(nextForeshadows);
    },

    rebindForeshadowAnchor: async (foreshadowId, anchorId, anchor) => {
      const base = get().data ?? emptyJournalData();
      const now = Date.now();
      const nextForeshadows = base.foreshadows.map((fs) => {
        if (fs.id !== foreshadowId) return fs;
        return {
          ...fs,
          anchors: fs.anchors.map((fa) =>
            fa.id === anchorId ? { ...fa, anchor: { ...anchor, orphaned: false } } : fa,
          ),
          updatedAt: now,
        };
      });
      set((s) => ({
        data: { ...base, foreshadows: nextForeshadows },
        markRevision: s.markRevision + 1,
      }));
      await persistForeshadows(nextForeshadows);
    },

    removeForeshadowAnchor: async (foreshadowId, anchorId) => {
      const base = get().data ?? emptyJournalData();
      const now = Date.now();
      const nextForeshadows = base.foreshadows.map((fs) => {
        if (fs.id !== foreshadowId) return fs;
        return {
          ...fs,
          anchors: fs.anchors.filter((fa) => fa.id !== anchorId),
          updatedAt: now,
        };
      });
      set((s) => ({
        data: { ...base, foreshadows: nextForeshadows },
        markRevision: s.markRevision + 1,
      }));
      await persistForeshadows(nextForeshadows);
    },

    deleteForeshadow: async (id) => {
      const base = get().data ?? emptyJournalData();
      const nextForeshadows = base.foreshadows.filter((fs) => fs.id !== id);
      set((s) => ({
        data: { ...base, foreshadows: nextForeshadows },
        expandedFsIds: s.expandedFsIds.filter((item) => item !== id),
        markRevision: s.markRevision + 1,
      }));
      await persistForeshadows(nextForeshadows);
    },

    /* -------------------------- 软锚定同步与重吸附 -------------------------- */

    syncAnchorsFromDocEdit: (docId, mapFn) => {
      const { data, bookId, workspacePath } = get();
      if (!data || !docId) return;

      let annChanged = false;
      const nextAnnotations = data.annotations.map((ann) => {
        if (ann.docId !== docId) return ann;
        const mapped = mapFn(ann.anchor);
        if (anchorsEqual(ann.anchor, mapped)) return ann;
        annChanged = true;
        return { ...ann, anchor: mapped };
      });

      let fsChanged = false;
      const nextForeshadows = data.foreshadows.map((fs) => {
        let itemChanged = false;
        const nextAnchors = fs.anchors.map((fa) => {
          if (fa.anchor.docId !== docId) return fa;
          const mapped = mapFn(fa.anchor);
          if (anchorsEqual(fa.anchor, mapped)) return fa;
          itemChanged = true;
          return { ...fa, anchor: mapped };
        });
        if (!itemChanged) return fs;
        fsChanged = true;
        return { ...fs, anchors: nextAnchors };
      });

      if (!annChanged && !fsChanged) return;

      set((s) => ({
        data: s.data
          ? {
              ...s.data,
              annotations: annChanged ? nextAnnotations : s.data.annotations,
              foreshadows: fsChanged ? nextForeshadows : s.data.foreshadows,
            }
          : s.data,
        markRevision: s.markRevision + 1,
      }));

      if (!workspacePath || !bookId) return;
      if (annChanged) {
        scheduleSave(
          `anchors-ann:${bookId}`,
          () => commitAnnotationsNow(bookId, get().data?.annotations ?? nextAnnotations),
          600,
        );
      }
      if (fsChanged) {
        scheduleSave(
          `anchors-fs:${bookId}`,
          () => commitForeshadowsNow(bookId, get().data?.foreshadows ?? nextForeshadows),
          600,
        );
      }
    },

    reconcileAnchorsForDoc: (docId, plainText) => {
      get().syncAnchorsFromDocEdit(docId, (anchor) => reconcileTextAnchor(plainText, anchor));
    },

    /* --------------------------- 单章「作者的话」 --------------------------- */

    getAuthorNote: (docId) => {
      if (!docId) return null;
      const meta = get().data?.chapters[docId];
      if (!meta || meta.authorNote === null || meta.authorNote === undefined) return null;
      return meta.authorNote;
    },

    hasAuthorNote: (docId) => {
      return get().getAuthorNote(docId) !== null;
    },

    insertAuthorNote: async (docId) => {
      const state = get();
      if (!docId) return;
      if (state.getAuthorNote(docId) !== null) {
        set((s) => ({ focusAuthorNoteToken: s.focusAuthorNoteToken + 1 }));
        return;
      }
      const existing = state.data?.chapters[docId];
      const nextMeta: ChapterJournalMeta = {
        schemaVersion: 1,
        docId,
        authorNote: '',
        chapterSummary: existing?.chapterSummary ?? null,
        updatedAt: Date.now(),
      };
      set((s) => ({
        data: {
          ...(s.data ?? emptyJournalData()),
          chapters: {
            ...(s.data?.chapters ?? {}),
            [docId]: nextMeta,
          },
        },
        focusAuthorNoteToken: s.focusAuthorNoteToken + 1,
      }));
      scheduleSave(`author-note:${docId}`, () => commitAuthorNoteNow(docId, ''), 0);
    },

    updateAuthorNote: (docId, text) => {
      const state = get();
      if (!docId) return;
      const existing = state.data?.chapters[docId];
      const nextMeta: ChapterJournalMeta = {
        schemaVersion: 1,
        docId,
        authorNote: text,
        chapterSummary: existing?.chapterSummary ?? null,
        updatedAt: Date.now(),
      };
      set((s) => ({
        data: {
          ...(s.data ?? emptyJournalData()),
          chapters: {
            ...(s.data?.chapters ?? {}),
            [docId]: nextMeta,
          },
        },
      }));
      scheduleSave(`author-note:${docId}`, () => commitAuthorNoteNow(docId, text), 350);
    },

    removeAuthorNote: async (docId) => {
      if (!docId) return;
      const taskKey = `author-note:${docId}`;
      const prev = pendingTasks.get(taskKey);
      if (prev?.timer) clearTimeout(prev.timer);
      pendingTasks.delete(taskKey);

      set((s) => {
        if (!s.data) return s;
        const nextChapters = { ...s.data.chapters };
        const existing = nextChapters[docId];
        if (existing?.chapterSummary !== null && existing?.chapterSummary !== undefined) {
          nextChapters[docId] = { ...existing, authorNote: null, updatedAt: Date.now() };
        } else {
          delete nextChapters[docId];
        }
        return {
          data: {
            ...s.data,
            chapters: nextChapters,
          },
        };
      });
      set({ saveState: 'saving', saveError: null });
      try {
        await commitAuthorNoteNow(docId, null);
        set({ saveState: 'saved', saveError: null });
      } catch (err) {
        set({ saveState: 'error', saveError: describeError(err) });
      }
    },

    /* ------------------------------ 灵感 ------------------------------ */

    setNoteTagFilter: (tag) => set({ noteTagFilter: tag }),

    toggleNoteUsedExpanded: () =>
      set((s) => ({ noteUsedExpanded: !s.noteUsedExpanded })),

    addNoteFromInput: async (raw) => {
      const parsed = parseNoteInput(raw);
      if (!parsed) return false;
      const now = Date.now();
      const note: NoteItem = {
        id: uid('note'),
        text: parsed.text,
        tags: parsed.tags,
        pinned: false,
        used: false,
        createdAt: now,
        updatedAt: now,
      };
      const base = get().data ?? emptyJournalData();
      const nextNotes = [note, ...base.notes];
      set({ data: { ...base, notes: nextNotes } });
      await persistNotes(nextNotes);
      return true;
    },

    toggleNoteUsed: async (id) => {
      const base = get().data ?? emptyJournalData();
      const now = Date.now();
      const nextNotes = base.notes.map((n) =>
        n.id === id ? { ...n, used: !n.used, updatedAt: now } : n,
      );
      set({ data: { ...base, notes: nextNotes } });
      await persistNotes(nextNotes);
    },

    toggleNotePinned: async (id) => {
      const base = get().data ?? emptyJournalData();
      const now = Date.now();
      const nextNotes = base.notes.map((n) =>
        n.id === id ? { ...n, pinned: !n.pinned, updatedAt: now } : n,
      );
      set({ data: { ...base, notes: nextNotes } });
      await persistNotes(nextNotes);
    },

    deleteNote: async (id) => {
      const base = get().data ?? emptyJournalData();
      const nextNotes = base.notes.filter((n) => n.id !== id);
      set({ data: { ...base, notes: nextNotes } });
      await persistNotes(nextNotes);
    },

    /* ------------------------------ 体检 ------------------------------ */

    setCheckScope: (scope) => {
      if (get().checkScope === scope) return;
      set({ checkScope: scope });
    },

    refreshCheckReport: async (activeDocId, overrides = []) => {
      const { workspacePath, bookId, checkScope } = get();
      if (!workspacePath || !bookId) return;
      const targetBookId = bookId;
      set({ checkLoading: true });
      try {
        const report = await buildJournalCheckReport(
          workspacePath,
          targetBookId,
          checkScope,
          activeDocId,
          overrides,
        );
        if (get().bookId === targetBookId) {
          set((s) => ({
            checkReport: report,
            checkLoading: false,
            checkRevision: s.checkRevision + 1,
            // 忽略词可能在别处被修改，同步回手账数据面板
            data: s.data ? { ...s.data, checkPrefs: { ...s.data.checkPrefs, ignoredWords: report.ignoredWords } } : s.data,
          }));
        }
      } catch {
        if (get().bookId === targetBookId) {
          set({ checkLoading: false });
        }
      }
    },

    setActiveCheckWord: (word) => {
      set({ activeCheckWord: word });
      if (get().isStandaloneWindow) {
        void dispatchPanelAction({ type: 'set-check-word', word }, false).catch(() => {});
      }
    },

    ignoreCheckWord: async (word) => {
      const trimmed = word.trim();
      if (!trimmed) return;
      const base = get().data ?? emptyJournalData();
      const current = base.checkPrefs.ignoredWords;
      if (current.includes(trimmed)) return;
      const nextPrefs = {
        schemaVersion: base.checkPrefs.schemaVersion,
        ignoredWords: [...current, trimmed],
      };
      set({ data: { ...base, checkPrefs: nextPrefs } });
      const { workspacePath, bookId } = get();
      if (workspacePath && bookId) {
        const saved = await saveJournalCheckPrefs(workspacePath, bookId, nextPrefs);
        if (get().bookId === bookId) {
          set((s) => ({ data: s.data ? { ...s.data, checkPrefs: saved.checkPrefs } : saved }));
        }
      }
      if (get().activeCheckWord === trimmed) set({ activeCheckWord: null });
    },

    restoreCheckWord: async (word) => {
      const base = get().data ?? emptyJournalData();
      const nextPrefs = {
        schemaVersion: base.checkPrefs.schemaVersion,
        ignoredWords: base.checkPrefs.ignoredWords.filter((w) => w !== word),
      };
      set({ data: { ...base, checkPrefs: nextPrefs } });
      const { workspacePath, bookId } = get();
      if (workspacePath && bookId) {
        const saved = await saveJournalCheckPrefs(workspacePath, bookId, nextPrefs);
        if (get().bookId === bookId) {
          set((s) => ({ data: s.data ? { ...s.data, checkPrefs: saved.checkPrefs } : saved }));
        }
      }
    },
  };
});

registerMainSlotCloser('journal', () => {
  const s = useJournalStore.getState();
  if (!s.isStandaloneWindow && s.prefs.open && s.prefs.mode !== 'floating') {
    const next = normalizeJournalPrefs({ ...s.prefs, open: false });
    useJournalStore.setState({ prefs: next });
    schedulePrefsPersist(next, true);
  }
});
