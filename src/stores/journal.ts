/**
 * 手账领域 Store（V2 阶段二）：
 *
 * - 掌管批注、伏笔、作品级灵感、单章「作者的话」及体检忽略词；
 * - 350ms 防抖自动保存「作者的话」，结构操作即时落盘 + `flushAllPending` 强刷盘；
 * - 持久化右侧「手账」展开状态、宽度、当前页签及正文装饰开关到 `AppConfig.journalPrefs`。
 */

import { create } from 'zustand';

import {
  loadJournalData,
  saveChapterJournalMeta,
  saveJournalNotes,
  updateJournalPrefs,
} from '@/services/ipc';
import type {
  ChapterJournalMeta,
  JournalData,
  JournalPrefs,
  JournalTab,
  NoteItem,
} from '@/types/ipc';
import { describeError } from '@/types/ipc';
import { JOURNAL_DEFAULT_WIDTH, JOURNAL_MAX_WIDTH, JOURNAL_MIN_WIDTH } from '@/utils/journalLayout';

export const DEFAULT_JOURNAL_PREFS: JournalPrefs = {
  open: false,
  width: JOURNAL_DEFAULT_WIDTH,
  activeTab: 'annotations',
  showAnnotations: true,
  showForeshadows: true,
};

export type JournalSaveState = 'saved' | 'saving' | 'error';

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

function uid(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeJournalPrefs(raw?: Partial<JournalPrefs> | null): JournalPrefs {
  const base = { ...DEFAULT_JOURNAL_PREFS, ...raw };
  const width = Math.max(
    JOURNAL_MIN_WIDTH,
    Math.min(JOURNAL_MAX_WIDTH, Math.round(base.width || JOURNAL_DEFAULT_WIDTH)),
  );
  const activeTab: JournalTab =
    base.activeTab === 'foreshadows' ||
    base.activeTab === 'notes' ||
    base.activeTab === 'check' ||
    base.activeTab === 'annotations'
      ? base.activeTab
      : 'annotations';
  return {
    open: Boolean(base.open),
    width,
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
  data: JournalData | null;
  loading: boolean;
  saveState: JournalSaveState;
  saveError: string | null;
  prefs: JournalPrefs;

  /* 面板内临时选态 */
  noteTagFilter: string;
  noteUsedExpanded: boolean;
  /** 每次右键插入「作者的话」时递增，通知卡片滚动并聚焦输入框。 */
  focusAuthorNoteToken: number;

  /* 生命周期 */
  applyPrefsFromConfig: (raw?: Partial<JournalPrefs> | null) => void;
  loadForBook: (workspacePath: string, bookId: string) => Promise<void>;
  clearBook: () => void;
  flushAllPending: () => Promise<boolean>;

  /* 面板开关与偏好 */
  setOpen: (open: boolean, persist?: boolean) => void;
  toggleOpen: () => void;
  setWidth: (width: number, persist?: boolean) => void;
  setActiveTab: (tab: JournalTab) => void;
  setShowAnnotations: (show: boolean) => void;
  setShowForeshadows: (show: boolean) => void;

  /* 批注统计（仅计算未解决的 待修 / 待查，严格排除 脂批） */
  getPendingBlockingAnnotationCount: () => number;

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
    const saved = await saveChapterJournalMeta(workspacePath, bookId, docId, text);
    if (get().bookId === bookId) {
      set((state) => {
        if (!state.data) return { data: saved };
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
    data: null,
    loading: false,
    saveState: 'saved',
    saveError: null,
    prefs: DEFAULT_JOURNAL_PREFS,

    noteTagFilter: 'all',
    noteUsedExpanded: false,
    focusAuthorNoteToken: 0,

    applyPrefsFromConfig: (raw) => {
      set({ prefs: normalizeJournalPrefs(raw) });
    },

    loadForBook: async (workspacePath, bookId) => {
      clearAllPendingTimers();
      set({
        workspacePath,
        bookId,
        loading: true,
        saveState: 'saved',
        saveError: null,
        noteTagFilter: 'all',
        noteUsedExpanded: false,
      });
      try {
        const data = await loadJournalData(workspacePath, bookId);
        if (get().bookId === bookId) {
          set({ data, loading: false });
        }
      } catch (err) {
        if (get().bookId === bookId) {
          set({
            data: emptyJournalData(),
            loading: false,
            saveState: 'error',
            saveError: describeError(err),
          });
        }
      }
    },

    clearBook: () => {
      clearAllPendingTimers();
      set({
        workspacePath: null,
        bookId: null,
        data: null,
        loading: false,
        saveState: 'saved',
        saveError: null,
        noteTagFilter: 'all',
        noteUsedExpanded: false,
      });
    },

    flushAllPending: async () => {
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

    setOpen: (open, persist = true) => {
      const next = normalizeJournalPrefs({ ...get().prefs, open });
      set({ prefs: next });
      if (persist) schedulePrefsPersist(next, true);
    },

    toggleOpen: () => {
      get().setOpen(!get().prefs.open, true);
    },

    setWidth: (width, persist = true) => {
      const next = normalizeJournalPrefs({ ...get().prefs, width });
      set({ prefs: next });
      if (persist) schedulePrefsPersist(next, false);
    },

    setActiveTab: (tab) => {
      const next = normalizeJournalPrefs({ ...get().prefs, activeTab: tab });
      set({ prefs: next });
      schedulePrefsPersist(next, true);
    },

    setShowAnnotations: (show) => {
      const next = normalizeJournalPrefs({ ...get().prefs, showAnnotations: show });
      set({ prefs: next });
      schedulePrefsPersist(next, true);
    },

    setShowForeshadows: (show) => {
      const next = normalizeJournalPrefs({ ...get().prefs, showForeshadows: show });
      set({ prefs: next });
      schedulePrefsPersist(next, true);
    },

    getPendingBlockingAnnotationCount: () => {
      const anns = get().data?.annotations ?? [];
      return anns.filter((a) => !a.resolved && a.type !== 'note').length;
    },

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
  };
});
