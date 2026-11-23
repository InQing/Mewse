import type { Editor } from '@tiptap/core';
import { create } from 'zustand';

import { serializeDocToPlainText } from '@/editor/createEditor';
import type { EditorContextSnapshot } from '@/editor/extensions/slots/types';
import { countTextWords, type WordStats } from '@/editor/wordCount';
import {
  flushAllDirtyDocuments,
  readDocument,
  saveDocCursor,
  saveDocument,
} from '@/services/ipc';
import { toast, useAppStore, useUiStore } from '@/stores';
import type {
  DocCursor,
  DocumentBody,
  FlushResult,
  SaveDocumentInput,
  SearchDirtyOverride,
} from '@/types/ipc';
import { describeError } from '@/types/ipc';

/**
 * 文档编辑会话状态机 & `docId` 串行自动保存协调器（M3）。
 *
 * 状态流转（功能设计 §4.3）：
 * `clean`（已保存）→ 编辑/改标题 → `dirty`（待保存，900ms 防抖）→ `saving`（保存中…）
 * → 成功且无新改动则回落 `clean`，失败则进 `error`（保存异常）并完整保留内存正文。
 */

export type SaveState = 'clean' | 'dirty' | 'saving' | 'error';

export interface DocumentSession {
  bookId: string;
  docId: string;
  /** 磁盘已提交的最新显示标题（供标题防抖对比是否需要重命名）。 */
  persistedTitle: string;
  /** 标题框当前实时展示标题。 */
  title: string;
  /** 编辑器当前最新纯文本内容。 */
  content: string;
  /** 磁盘已落盘内容的哈希指纹。 */
  savedHash: string;
  /** 上次成功保存时本地正文内容（用于快速判断是否真实发生修改）。 */
  persistedContent: string;
  lastSavedAt: number | null;
  wordCount: number;
  cjkCount: number;
  todayDocDelta: number;
  bookTotalWords: number;
  persistedWordCount: number;
  persistedTodayDelta: number;
  persistedBookTotalWords: number;
  cursor: DocCursor | null;
  saveState: SaveState;
  saveError: string | null;
  /** 外部/云端冲突或外部删除待裁决时冻结自动保存，防止静默覆盖外部或本地正文。 */
  saveFrozen?: boolean;
}

const AUTO_SAVE_DELAY_MS = 900;
const TITLE_SAVE_DELAY_MS = 500;
const CURSOR_SAVE_DELAY_MS = 1200;

const autoSaveTimers = new Map<string, number>();
const titleSaveTimers = new Map<string, number>();
const cursorSaveTimers = new Map<string, number>();
const inFlightSaves = new Map<string, Promise<boolean>>();
const inFlightTitleCommits = new Map<string, Promise<void>>();
const pendingSaves = new Set<string>();
let onDocSavedCallback: ((docId: string, wordCount: number) => void) | null = null;

/** 注册文档落盘回调，用于同步目录树节点的字数缓存而避免模块循环依赖。 */
export function registerDocSavedListener(cb: (docId: string, wordCount: number) => void): void {
  onDocSavedCallback = cb;
}

interface DocumentSessionState {
  sessions: Record<string, DocumentSession>;
  activeDocId: string | null;
  activeEditor: Editor | null;
  /** 自增令牌：每次新建文档触发时递增，驱动标题框自动获得焦点。 */
  focusTitleToken: number;
  /** 待执行的全书检索跳转目标（打开文档挂载编辑器后应用定位与闪光高亮）。 */
  pendingJump: {
    docId: string;
    paragraphIndex: number;
    utf16Offset: number;
    utf16Len: number;
  } | null;

  registerEditor: (editor: Editor | null) => void;
  requestFocusTitle: () => void;
  setPendingJump: (
    jump: {
      docId: string;
      paragraphIndex: number;
      utf16Offset: number;
      utf16Len: number;
    } | null,
  ) => void;

  loadDocument: (workspacePath: string, bookId: string, docId: string) => Promise<DocumentBody>;
  setActiveDocId: (docId: string | null) => void;
  onBodyEdited: (docId: string, nextContent: string, stats?: WordStats) => void;
  onTitleEdited: (
    docId: string,
    nextTitle: string,
    onCommitRename: (docId: string, title: string) => Promise<void>,
  ) => void;
  commitPendingTitle: (
    docId: string,
    onCommitRename: (docId: string, title: string) => Promise<void>,
  ) => Promise<void>;
  syncTitleFromTree: (docId: string, title: string) => void;
  updateCursor: (docId: string, cursor: DocCursor) => void;

  saveNow: (docId: string) => Promise<boolean>;
  flushBeforeSwitch: (docId: string) => Promise<{ ok: boolean; error: string | null }>;
  flushAllDirty: () => Promise<FlushResult>;
  discardUnsavedChanges: (docId: string) => void;
  /** 用外部正文（历史快照回退）覆盖会话并进入待保存态。 */
  applyExternalContent: (docId: string, content: string) => void;
  /** 外部/云端 Clean 热更新回灌（直接校准持久态与基准，不触发 Dirty 与重复落盘）。 */
  applyCleanExternalReload: (
    docId: string,
    payload: {
      content: string;
      contentHash: string;
      wordCount: number;
      cjkCount: number;
      bookTotalWords?: number;
      todayDocDelta?: number;
    },
  ) => void;
  freezeForConflict: (docId: string) => void;
  unfreezeDoc: (docId: string) => void;
  evictDocs: (docIds: string[]) => void;
  clearBookSessions: () => void;

  getDirtyOverrides: () => SearchDirtyOverride[];
  getDirtyDocList: () => DocumentSession[];
  getActiveContext: () => EditorContextSnapshot;
}

function clearTimer(map: Map<string, number>, docId: string): void {
  const timer = map.get(docId);
  if (timer !== undefined && typeof window !== 'undefined') {
    window.clearTimeout(timer);
    map.delete(docId);
  }
}

export const useDocumentSessionStore = create<DocumentSessionState>((set, get) => ({
  sessions: {},
  activeDocId: null,
  activeEditor: null,
  focusTitleToken: 0,
  pendingJump: null,

  registerEditor: (editor) => set({ activeEditor: editor }),

  requestFocusTitle: () => set((state) => ({ focusTitleToken: state.focusTitleToken + 1 })),

  setPendingJump: (jump) => set({ pendingJump: jump }),

  loadDocument: async (workspacePath, bookId, docId) => {
    const existing = get().sessions[docId];
    // 若当前内存中有未落盘修改或报错状态，切忌被旧盘覆盖！
    if (existing && (existing.saveState === 'dirty' || existing.saveState === 'error' || existing.saveState === 'saving')) {
      set({ activeDocId: docId });
      return {
        docId: existing.docId,
        title: existing.title,
        content: existing.content,
        wordCount: existing.wordCount,
        cjkCount: existing.cjkCount,
        contentHash: existing.savedHash,
        todayNetDelta: existing.todayDocDelta,
        bookTotalWords: existing.bookTotalWords,
        cursor: existing.cursor,
        encoding: 'utf-8',
      };
    }

    const payload = await readDocument(workspacePath, bookId, docId);
    const session: DocumentSession = {
      bookId,
      docId: payload.docId,
      persistedTitle: payload.title,
      title: payload.title,
      content: payload.content,
      persistedContent: payload.content,
      savedHash: payload.contentHash,
      lastSavedAt: Date.now(),
      wordCount: payload.wordCount,
      cjkCount: payload.cjkCount,
      todayDocDelta: payload.todayNetDelta,
      bookTotalWords: payload.bookTotalWords,
      persistedWordCount: payload.wordCount,
      persistedTodayDelta: payload.todayNetDelta,
      persistedBookTotalWords: payload.bookTotalWords,
      cursor: payload.cursor,
      saveState: 'clean',
      saveError: null,
    };
    set((state) => ({
      activeDocId: docId,
      sessions: { ...state.sessions, [docId]: session },
    }));
    return payload;
  },

  setActiveDocId: (docId) => set({ activeDocId: docId }),

  onBodyEdited: (docId, nextContent, stats) => {
    const current = get().sessions[docId];
    if (!current) return;
    if (nextContent === current.content) return;

    const computed = stats ?? countTextWords(nextContent);
    const liveDelta = computed.effective - current.persistedWordCount;
    const todayDocDelta = Math.max(0, current.persistedTodayDelta + liveDelta);
    const bookTotalWords = Math.max(0, current.persistedBookTotalWords + liveDelta);

    const isBackToPersisted = nextContent === current.persistedContent;
    const nextState: SaveState =
      current.saveState === 'saving'
        ? 'saving'
        : isBackToPersisted
          ? 'clean'
          : 'dirty';

    if (current.saveState === 'saving') {
      pendingSaves.add(docId);
    }

    set((state) => ({
      sessions: {
        ...state.sessions,
        [docId]: {
          ...current,
          content: nextContent,
          wordCount: computed.effective,
          cjkCount: computed.cjk,
          todayDocDelta,
          bookTotalWords,
          saveState: nextState,
          saveError: null,
        },
      },
    }));

    clearTimer(autoSaveTimers, docId);
    if (nextState === 'clean' || current.saveFrozen) {
      return;
    }
    if (typeof window !== 'undefined') {
      const timer = window.setTimeout(() => {
        autoSaveTimers.delete(docId);
        void get().saveNow(docId);
      }, AUTO_SAVE_DELAY_MS);
      autoSaveTimers.set(docId, timer);
    }
  },

  onTitleEdited: (docId, nextTitle, onCommitRename) => {
    const current = get().sessions[docId];
    if (!current) return;
    set((state) => ({
      sessions: {
        ...state.sessions,
        [docId]: { ...current, title: nextTitle },
      },
    }));
    clearTimer(titleSaveTimers, docId);
    if (typeof window !== 'undefined') {
      const timer = window.setTimeout(() => {
        titleSaveTimers.delete(docId);
        void get().commitPendingTitle(docId, onCommitRename);
      }, TITLE_SAVE_DELAY_MS);
      titleSaveTimers.set(docId, timer);
    }
  },

  commitPendingTitle: async (docId, onCommitRename) => {
    clearTimer(titleSaveTimers, docId);
    const existingCommit = inFlightTitleCommits.get(docId);
    if (existingCommit) {
      await existingCommit;
    }

    const run = (async () => {
      const current = get().sessions[docId];
      if (!current) return;
      const trimmed = current.title.trim();
      if (!trimmed) {
        // 标题不允许为空，失焦或提交时回退到上一次有效标题。
        set((state) => ({
          sessions: {
            ...state.sessions,
            [docId]: { ...current, title: current.persistedTitle },
          },
        }));
        return;
      }
      if (trimmed === current.persistedTitle) {
        if (current.title !== trimmed) {
          set((state) => ({
            sessions: {
              ...state.sessions,
              [docId]: { ...current, title: trimmed },
            },
          }));
        }
        return;
      }
      try {
        await onCommitRename(docId, trimmed);
        set((state) => {
          const latest = state.sessions[docId];
          if (!latest) return state;
          return {
            sessions: {
              ...state.sessions,
              [docId]: {
                ...latest,
                persistedTitle: trimmed,
                title: latest.title.trim() === trimmed ? trimmed : latest.title,
              },
            },
          };
        });
      } catch {
        // 物理重命名失败（如文件占用）：保留在输入框并由 workbench.rename 报出具体原因
      }
    })();

    inFlightTitleCommits.set(docId, run);
    try {
      await run;
    } finally {
      if (inFlightTitleCommits.get(docId) === run) {
        inFlightTitleCommits.delete(docId);
      }
    }
  },

  syncTitleFromTree: (docId, title) => {
    const current = get().sessions[docId];
    if (!current) return;
    set((state) => ({
      sessions: {
        ...state.sessions,
        [docId]: {
          ...current,
          persistedTitle: title,
          title,
        },
      },
    }));
  },

  updateCursor: (docId, cursor) => {
    const current = get().sessions[docId];
    if (!current) return;
    set((state) => ({
      sessions: {
        ...state.sessions,
        [docId]: { ...current, cursor },
      },
    }));
    const workspacePath = useAppStore.getState().workspace?.workspacePath;
    if (!workspacePath || typeof window === 'undefined') return;
    clearTimer(cursorSaveTimers, docId);
    const timer = window.setTimeout(() => {
      cursorSaveTimers.delete(docId);
      const latest = get().sessions[docId];
      if (!latest) return;
      void saveDocCursor(workspacePath, latest.bookId, docId, cursor).catch(() => {});
    }, CURSOR_SAVE_DELAY_MS);
    cursorSaveTimers.set(docId, timer);
  },

  saveNow: async (docId) => {
    clearTimer(autoSaveTimers, docId);
    const pendingTitle = inFlightTitleCommits.get(docId);
    if (pendingTitle) {
      await pendingTitle;
    }
    const existingFlight = inFlightSaves.get(docId);
    if (existingFlight) {
      pendingSaves.add(docId);
      return existingFlight;
    }

    const workspacePath = useAppStore.getState().workspace?.workspacePath;
    if (!workspacePath) return false;

    const task = (async (): Promise<boolean> => {
      while (true) {
        pendingSaves.delete(docId);
        const session = get().sessions[docId];
        if (!session) return true;
        if (session.saveFrozen) {
          return false;
        }
        if (session.content === session.persistedContent && session.saveState !== 'error') {
          set((state) => {
            const cur = state.sessions[docId];
            if (!cur) return state;
            return {
              sessions: {
                ...state.sessions,
                [docId]: { ...cur, saveState: 'clean', saveError: null },
              },
            };
          });
          return true;
        }

        const snapshotContent = session.content;
        const expectedHash = session.savedHash;
        set((state) => {
          const cur = state.sessions[docId];
          if (!cur) return state;
          return {
            sessions: {
              ...state.sessions,
              [docId]: { ...cur, saveState: 'saving', saveError: null },
            },
          };
        });

        try {
          const res = await saveDocument(workspacePath, {
            bookId: session.bookId,
            docId,
            content: snapshotContent,
            expectedHash,
          });
          onDocSavedCallback?.(docId, res.wordCount);
          set((state) => {
            const latest = state.sessions[docId];
            if (!latest) return state;
            const changedWhileSaving = latest.content !== snapshotContent;
            const liveDelta = changedWhileSaving ? latest.wordCount - res.wordCount : 0;
            return {
              sessions: {
                ...state.sessions,
                [docId]: {
                  ...latest,
                  persistedContent: snapshotContent,
                  savedHash: res.savedHash,
                  lastSavedAt: res.savedAt,
                  persistedWordCount: res.wordCount,
                  persistedTodayDelta: res.todayDocDelta,
                  persistedBookTotalWords: res.bookTotalWords,
                  todayDocDelta: Math.max(0, res.todayDocDelta + liveDelta),
                  bookTotalWords: Math.max(0, res.bookTotalWords + liveDelta),
                  saveState: changedWhileSaving ? 'dirty' : 'clean',
                  saveError: null,
                },
              },
            };
          });

          const after = get().sessions[docId];
          if (!after || (!pendingSaves.has(docId) && after.content === snapshotContent)) {
            return true;
          }
        } catch (error) {
          const msg = describeError(error);
          pendingSaves.delete(docId);
          set((state) => {
            const latest = state.sessions[docId];
            if (!latest) return state;
            return {
              sessions: {
                ...state.sessions,
                [docId]: {
                  ...latest,
                  saveState: 'error',
                  saveError: msg,
                },
              },
            };
          });
          return false;
        }
      }
    })();

    inFlightSaves.set(docId, task);
    try {
      return await task;
    } finally {
      inFlightSaves.delete(docId);
    }
  },

  flushBeforeSwitch: async (docId) => {
    const session = get().sessions[docId];
    if (!session) return { ok: true, error: null };
    if (session.saveFrozen) {
      return { ok: false, error: '当前章节存在未解决的版本冲突或外部删除，请先处理后再切换' };
    }
    if (session.saveState === 'error') {
      // 如果上次保存报错，切章前尝试再次拯救一次；仍失败则阻断切章
      const ok = await get().saveNow(docId);
      const after = get().sessions[docId];
      return { ok, error: ok ? null : (after?.saveError ?? '保存失败') };
    }
    if (session.saveState === 'dirty' || session.saveState === 'saving') {
      const ok = await get().saveNow(docId);
      const after = get().sessions[docId];
      return { ok, error: ok ? null : (after?.saveError ?? '保存失败') };
    }
    return { ok: true, error: null };
  },

  flushAllDirty: async () => {
    // 清理所有防抖计时器并等待正在执行的单篇保存落地
    for (const docId of [...autoSaveTimers.keys()]) {
      clearTimer(autoSaveTimers, docId);
    }
    await Promise.all([...inFlightSaves.values()]);

    const workspacePath = useAppStore.getState().workspace?.workspacePath;
    const dirty = get().getDirtyDocList();
    if (!workspacePath || dirty.length === 0) {
      return { succeeded: [], failed: [], allSaved: true };
    }
    const frozen = dirty.filter((s) => s.saveFrozen);
    const writableDirty = dirty.filter((s) => !s.saveFrozen);
    const frozenFailures = frozen.map((s) => ({
      bookId: s.bookId,
      docId: s.docId,
      error: {
        code: 'UNRESOLVED_CONFLICT_BLOCKING' as const,
        detail: { message: '存在未处理的版本冲突，已冻结自动保存' },
      },
    }));
    if (writableDirty.length === 0) {
      return { succeeded: [], failed: frozenFailures, allSaved: false };
    }

    const items: SaveDocumentInput[] = writableDirty.map((s) => ({
      bookId: s.bookId,
      docId: s.docId,
      content: s.content,
      expectedHash: s.savedHash,
    }));

    const result = await flushAllDirtyDocuments(workspacePath, items);
    result.failed = [...frozenFailures, ...result.failed];
    result.allSaved = result.failed.length === 0;
    set((state) => {
      const nextSessions = { ...state.sessions };
      for (const ok of result.succeeded) {
        const cur = nextSessions[ok.docId];
        if (!cur) continue;
        nextSessions[ok.docId] = {
          ...cur,
          persistedContent: cur.content,
          savedHash: ok.savedHash,
          lastSavedAt: ok.savedAt,
          persistedWordCount: ok.wordCount,
          persistedTodayDelta: ok.todayDocDelta,
          persistedBookTotalWords: ok.bookTotalWords,
          saveState: 'clean',
          saveError: null,
        };
      }
      for (const fail of result.failed) {
        const cur = nextSessions[fail.docId];
        if (!cur) continue;
        nextSessions[fail.docId] = {
          ...cur,
          saveState: 'error',
          saveError: describeError(fail.error),
        };
      }
      return { sessions: nextSessions };
    });
    return result;
  },

  discardUnsavedChanges: (docId) => {
    clearTimer(autoSaveTimers, docId);
    pendingSaves.delete(docId);
    const current = get().sessions[docId];
    if (!current) return;
    const stats = countTextWords(current.persistedContent);
    set((state) => ({
      sessions: {
        ...state.sessions,
        [docId]: {
          ...current,
          content: current.persistedContent,
          wordCount: stats.effective,
          cjkCount: stats.cjk,
          todayDocDelta: current.persistedTodayDelta,
          bookTotalWords: current.persistedBookTotalWords,
          saveState: 'clean',
          saveError: null,
        },
      },
    }));
  },

  applyExternalContent: (docId, content) => {
    const current = get().sessions[docId];
    if (!current) return;
    const stats = countTextWords(content);
    const liveDelta = stats.effective - current.persistedWordCount;
    set((state) => ({
      sessions: {
        ...state.sessions,
        [docId]: {
          ...current,
          content,
          wordCount: stats.effective,
          cjkCount: stats.cjk,
          todayDocDelta: Math.max(0, current.persistedTodayDelta + liveDelta),
          bookTotalWords: Math.max(0, current.persistedBookTotalWords + liveDelta),
          saveState: content === current.persistedContent ? 'clean' : 'dirty',
          saveError: null,
          saveFrozen: false,
        },
      },
    }));
    clearTimer(autoSaveTimers, docId);
    if (typeof window !== 'undefined' && content !== current.persistedContent) {
      const timer = window.setTimeout(() => {
        autoSaveTimers.delete(docId);
        void get().saveNow(docId);
      }, AUTO_SAVE_DELAY_MS);
      autoSaveTimers.set(docId, timer);
    }
  },

  applyCleanExternalReload: (docId, payload) => {
    clearTimer(autoSaveTimers, docId);
    pendingSaves.delete(docId);
    set((state) => {
      const current = state.sessions[docId];
      if (!current) return state;
      return {
        sessions: {
          ...state.sessions,
          [docId]: {
            ...current,
            content: payload.content,
            persistedContent: payload.content,
            savedHash: payload.contentHash,
            lastSavedAt: Date.now(),
            wordCount: payload.wordCount,
            cjkCount: payload.cjkCount,
            persistedWordCount: payload.wordCount,
            ...(payload.todayDocDelta !== undefined
              ? {
                  todayDocDelta: payload.todayDocDelta,
                  persistedTodayDelta: payload.todayDocDelta,
                }
              : {}),
            ...(payload.bookTotalWords !== undefined
              ? {
                  bookTotalWords: payload.bookTotalWords,
                  persistedBookTotalWords: payload.bookTotalWords,
                }
              : {}),
            saveState: 'clean',
            saveError: null,
            saveFrozen: false,
          },
        },
      };
    });
  },

  freezeForConflict: (docId) => {
    clearTimer(autoSaveTimers, docId);
    pendingSaves.delete(docId);
    set((state) => {
      const current = state.sessions[docId];
      if (!current) return state;
      return {
        sessions: {
          ...state.sessions,
          [docId]: { ...current, saveFrozen: true },
        },
      };
    });
  },

  unfreezeDoc: (docId) => {
    set((state) => {
      const current = state.sessions[docId];
      if (!current || !current.saveFrozen) return state;
      return {
        sessions: {
          ...state.sessions,
          [docId]: { ...current, saveFrozen: false },
        },
      };
    });
  },

  evictDocs: (docIds) => {
    if (docIds.length === 0) return;
    set((state) => {
      const next = { ...state.sessions };
      for (const docId of docIds) {
        clearTimer(autoSaveTimers, docId);
        clearTimer(titleSaveTimers, docId);
        clearTimer(cursorSaveTimers, docId);
        pendingSaves.delete(docId);
        delete next[docId];
      }
      return { sessions: next };
    });
  },

  clearBookSessions: () => {
    for (const docId of [...autoSaveTimers.keys()]) clearTimer(autoSaveTimers, docId);
    for (const docId of [...titleSaveTimers.keys()]) clearTimer(titleSaveTimers, docId);
    for (const docId of [...cursorSaveTimers.keys()]) clearTimer(cursorSaveTimers, docId);
    pendingSaves.clear();
    set({
      sessions: {},
      activeDocId: null,
      activeEditor: null,
      pendingJump: null,
    });
  },

  getDirtyOverrides: () => {
    const overrides: SearchDirtyOverride[] = [];
    for (const session of Object.values(get().sessions)) {
      if (
        session.saveState === 'dirty' ||
        session.saveState === 'saving' ||
        session.saveState === 'error' ||
        session.title !== session.persistedTitle
      ) {
        overrides.push({
          docId: session.docId,
          title: session.title,
          content: session.content,
        });
      }
    }
    return overrides;
  },

  getDirtyDocList: () =>
    Object.values(get().sessions).filter(
      (s) =>
        s.saveState === 'dirty' ||
        s.saveState === 'saving' ||
        s.saveState === 'error' ||
        s.content !== s.persistedContent,
    ),

  getActiveContext: () => {
    const { activeDocId, sessions, activeEditor } = get();
    const session = activeDocId ? sessions[activeDocId] : null;
    if (!session) {
      return {
        docId: null,
        title: '',
        plainText: '',
        cursorParagraphIndex: 0,
        selectedText: '',
        contextBefore: '',
        contextAfter: '',
      };
    }
    if (!activeEditor) {
      return {
        docId: session.docId,
        title: session.title,
        plainText: session.content,
        cursorParagraphIndex: 0,
        selectedText: '',
        contextBefore: session.content.slice(0, 600),
        contextAfter: '',
      };
    }
    const { state } = activeEditor;
    const { from, to } = state.selection;
    const selectedText = from === to ? '' : state.doc.textBetween(from, to, '\n');
    const resolved = state.selection.$from;
    const cursorParagraphIndex = Math.max(0, resolved.index(0));
    const plainText = serializeDocToPlainText(state.doc);
    const beforeRaw = state.doc.textBetween(0, from, '\n');
    const afterRaw = state.doc.textBetween(to, state.doc.content.size, '\n');
    return {
      docId: session.docId,
      title: session.title,
      plainText,
      cursorParagraphIndex,
      selectedText,
      contextBefore: beforeRaw.slice(-800),
      contextAfter: afterRaw.slice(0, 800),
    };
  },
}));

/** 供编辑器快捷触发主动保存（`Ctrl/Cmd + S`），反馈保存结果。 */
export async function triggerManualSave(): Promise<boolean> {
  const store = useDocumentSessionStore.getState();
  const docId = store.activeDocId;
  if (!docId) return true;
  const ok = await store.saveNow(docId);
  if (ok) {
    toast('已保存', 'success');
  } else {
    const err = useDocumentSessionStore.getState().sessions[docId]?.saveError;
    toast(`保存异常：${err ?? '请检查文件占用状态'}`, 'danger');
  }
  return ok;
}

/** 供 UI 在退出拦截发生异常后通知结果弹窗。 */
export function showCloseFlushFailureModal(
  failures: Array<{ docId: string; title: string; message: string }>,
): void {
  useUiStore.getState().openModal({ type: 'close-flush-error', failures });
}
