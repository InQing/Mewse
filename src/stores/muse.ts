/**
 * 「问问缪斯」三态面板与流式轻聊会话 Store（V3 阶段一）。
 *
 * - 完整接入 V2 统一三态窗口与主窗单停靠槽位互斥协议（`claimMainPanelSlot` / `registerMainSlotCloser`）；
 * - 阶段一对话消息仅存于前端内存，跨重启不落盘，绝不污染作品目录；
 * - 订阅全局广播 `llm:stream-event`，使主窗桌宠与系统级独立悬浮窗 `?window=muse`
 *   能同步感知 `isStreaming` 与最近结果 `lastOutcome`（供 S1-4 桌宠状态机驱动）。
 */

import { create } from 'zustand';

import {
  closePanelWindow,
  isTauriRuntime,
  llmCancelStream,
  llmStartStream,
  openPanelWindow,
  requestPanelMode,
  setPanelWindowPinned,
  updateMusePrefs as updateMusePrefsIpc,
} from '@/services/ipc';
import { useAppStore } from '@/stores';
import { useLlmStore } from '@/stores/llm';
import { claimMainPanelSlot, registerMainSlotCloser } from '@/stores/panel-dock';
import { useWorkbenchStore } from '@/stores/workbench';
import type {
  LlmMessage,
  LlmStreamEnvelope,
  LlmUsage,
  MusePrefs,
  PanelMode,
} from '@/types/ipc';
import { describeError } from '@/types/ipc';

export const DEFAULT_MUSE_PREFS: MusePrefs = {
  open: false,
  mode: 'docked',
  lastNonFullMode: 'docked',
  dockSide: 'right',
  dockWidthPct: 36,
  pinned: false,
  floatX: null,
  floatY: null,
  floatW: 440,
  floatH: 620,
};

export type MuseMessageStatus = 'streaming' | 'done' | 'error' | 'cancelled';

export interface MuseChatMessage {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  thinking: string;
  status: MuseMessageStatus;
  errorMessage?: string;
  retryable?: boolean;
  usage?: LlmUsage;
  createdAt: number;
  requestId?: string;
}

export interface MuseStreamOutcome {
  kind: 'done' | 'error' | 'cancelled';
  at: number;
  message?: string;
}

let prefsSaveTimer: ReturnType<typeof setTimeout> | null = null;
const remoteActiveRequests = new Set<string>();

function uid(prefix: string): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `${prefix}-${crypto.randomUUID().slice(0, 8)}`;
  }
  return `${prefix}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeMusePrefs(raw?: Partial<MusePrefs> | null): MusePrefs {
  const base = { ...DEFAULT_MUSE_PREFS, ...raw };
  const mode: PanelMode =
    base.mode === 'docked' || base.mode === 'fullscreen' || base.mode === 'floating'
      ? base.mode
      : 'docked';
  const lastNonFullMode: 'floating' | 'docked' =
    base.lastNonFullMode === 'floating' ? 'floating' : 'docked';
  const dockSide: 'left' | 'right' = base.dockSide === 'left' ? 'left' : 'right';

  return {
    open: Boolean(base.open),
    mode,
    lastNonFullMode,
    dockSide,
    dockWidthPct: Math.max(28, Math.min(72, Math.round(base.dockWidthPct || 36))),
    pinned: Boolean(base.pinned),
    floatX: typeof base.floatX === 'number' ? Math.round(base.floatX) : null,
    floatY: typeof base.floatY === 'number' ? Math.round(base.floatY) : null,
    floatW: Math.max(340, Math.round(base.floatW || 440)),
    floatH: Math.max(420, Math.round(base.floatH || 620)),
  };
}

interface MuseState {
  isStandaloneWindow: boolean;
  prefs: MusePrefs;

  /* 会话与流式状态（纯内存） */
  messages: MuseChatMessage[];
  activeRequestId: string | null;
  activeProfileId: string | null;
  isStreaming: boolean;
  lastOutcome: MuseStreamOutcome | null;
  selectedProfileId: string | null;

  /* 窗口控制与三态流转 */
  setStandaloneWindow: (standalone: boolean) => void;
  applyPrefsFromConfig: (raw?: Partial<MusePrefs> | null) => void;
  flushAllPending: () => Promise<boolean>;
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
  setPreviewFloatRect: (
    rect: { x: number; y: number; w: number; h: number },
    persist?: boolean,
  ) => void;
  notifyFloatingWindowClosed: () => void;
  handleModeRequestedFromFloating: (mode: PanelMode, dockSide?: 'left' | 'right' | null) => void;

  /* 轻聊与流式事件 */
  setSelectedProfileId: (profileId: string | null) => void;
  sendMessage: (content: string, profileId?: string | null) => Promise<void>;
  stopGeneration: () => Promise<void>;
  retryLastMessage: () => Promise<void>;
  clearConversation: () => void;
  clearLastOutcome: () => void;
  handleStreamEnvelope: (envelope: LlmStreamEnvelope) => void;
}

function schedulePrefsPersist(get: () => MuseState, immediate = false) {
  if (prefsSaveTimer) {
    clearTimeout(prefsSaveTimer);
    prefsSaveTimer = null;
  }
  const run = () => {
    prefsSaveTimer = null;
    void updateMusePrefsIpc(get().prefs).catch(() => {
      // 偏好写盘失败不阻断当前交互
    });
  };
  if (immediate || typeof window === 'undefined') {
    run();
  } else {
    prefsSaveTimer = setTimeout(run, 300);
  }
}

export const useMuseStore = create<MuseState>((set, get) => ({
  isStandaloneWindow: false,
  prefs: DEFAULT_MUSE_PREFS,

  messages: [],
  activeRequestId: null,
  activeProfileId: null,
  isStreaming: false,
  lastOutcome: null,
  selectedProfileId: null,

  setStandaloneWindow: (standalone) => set({ isStandaloneWindow: standalone }),

  applyPrefsFromConfig: (raw) => {
    if (!raw) return;
    const next = normalizeMusePrefs(raw);
    if (!get().isStandaloneWindow && next.open && next.mode !== 'floating') {
      claimMainPanelSlot('muse');
    }
    set({ prefs: next });
  },

  flushAllPending: async () => {
    if (prefsSaveTimer) {
      clearTimeout(prefsSaveTimer);
      prefsSaveTimer = null;
      await updateMusePrefsIpc(get().prefs).catch(() => {});
    }
    return true;
  },

  setOpen: async (open, persist = true) => {
    const prev = get().prefs;
    if (get().isStandaloneWindow) {
      if (!open && isTauriRuntime()) {
        await closePanelWindow('muse');
      }
      return;
    }

    if (open && prev.mode !== 'floating') {
      claimMainPanelSlot('muse');
    }
    const next: MusePrefs = { ...prev, open };
    set({ prefs: next });
    if (persist) schedulePrefsPersist(get, true);

    if (isTauriRuntime() && next.mode === 'floating') {
      if (open) {
        const ws = useAppStore.getState().workspace?.workspacePath ?? '';
        const wb = useWorkbenchStore.getState();
        await openPanelWindow('muse', {
          workspacePath: ws,
          bookId: wb.bookId,
          activeDocId: wb.activeDocId,
        }).catch(() => {});
      } else {
        await closePanelWindow('muse').catch(() => {});
      }
    }
  },

  toggleOpen: async () => {
    await get().setOpen(!get().prefs.open, true);
  },

  setMode: async (mode, options) => {
    const prev = get().prefs;
    const nextDockSide = options?.dockSide ?? prev.dockSide;
    const nextLastNonFull: 'floating' | 'docked' =
      mode === 'fullscreen' ? prev.lastNonFullMode : mode;

    if (get().isStandaloneWindow) {
      if (mode !== 'floating' && isTauriRuntime()) {
        await requestPanelMode('muse', mode, nextDockSide).catch(() => {});
      }
      return;
    }

    if (mode !== 'floating') {
      claimMainPanelSlot('muse');
    }

    const next: MusePrefs = {
      ...prev,
      open: true,
      mode,
      dockSide: nextDockSide,
      lastNonFullMode: nextLastNonFull,
    };

    if (mode === 'floating' && options?.previewAnchor && !isTauriRuntime()) {
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1360;
      const vh = typeof window !== 'undefined' ? window.innerHeight : 860;
      const w = Math.max(340, Math.min(next.floatW, vw - 24));
      const h = Math.max(420, Math.min(next.floatH, vh - 24));
      next.floatX = Math.max(12, Math.min(Math.round(options.previewAnchor.x - w / 2), vw - w - 12));
      next.floatY = Math.max(12, Math.min(Math.round(options.previewAnchor.y - 22), vh - h - 12));
    }

    set({ prefs: next });
    schedulePrefsPersist(get, true);

    if (isTauriRuntime()) {
      if (mode === 'floating') {
        const ws = useAppStore.getState().workspace?.workspacePath ?? '';
        const wb = useWorkbenchStore.getState();
        await openPanelWindow('muse', {
          workspacePath: ws,
          bookId: wb.bookId,
          activeDocId: wb.activeDocId,
          anchorAtCursor: options?.anchorAtCursor ?? false,
        }).catch(() => {});
      } else if (prev.mode === 'floating') {
        await closePanelWindow('muse').catch(() => {});
      }
    }
  },

  toggleMaximize: async () => {
    const prev = get().prefs;
    if (prev.mode === 'fullscreen') {
      await get().setMode(prev.lastNonFullMode);
    } else {
      await get().setMode('fullscreen');
    }
  },

  togglePin: async () => {
    const nextPinned = !get().prefs.pinned;
    set((s) => ({ prefs: { ...s.prefs, pinned: nextPinned } }));
    if (isTauriRuntime()) {
      await setPanelWindowPinned('muse', nextPinned).catch(() => {});
    } else {
      schedulePrefsPersist(get, true);
    }
  },

  setDockWidthPct: (pct, persist = false) => {
    const clamped = Math.max(28, Math.min(72, Math.round(pct)));
    set((s) => ({ prefs: { ...s.prefs, dockWidthPct: clamped } }));
    if (persist) schedulePrefsPersist(get, true);
  },

  setPreviewFloatRect: (rect, persist = false) => {
    set((s) => ({
      prefs: {
        ...s.prefs,
        floatX: Math.round(rect.x),
        floatY: Math.round(rect.y),
        floatW: Math.max(340, Math.round(rect.w)),
        floatH: Math.max(420, Math.round(rect.h)),
      },
    }));
    if (persist) schedulePrefsPersist(get, false);
  },

  notifyFloatingWindowClosed: () => {
    const prev = get().prefs;
    if (prev.mode === 'floating' && prev.open) {
      set({ prefs: { ...prev, open: false } });
      schedulePrefsPersist(get, true);
    }
  },

  handleModeRequestedFromFloating: (mode, dockSide) => {
    claimMainPanelSlot('muse');
    set((s) => ({
      prefs: {
        ...s.prefs,
        open: true,
        mode,
        dockSide: dockSide ?? s.prefs.dockSide,
        lastNonFullMode: mode === 'fullscreen' ? s.prefs.lastNonFullMode : mode,
      },
    }));
  },

  setSelectedProfileId: (profileId) => set({ selectedProfileId: profileId }),

  sendMessage: async (rawContent, profileId) => {
    const content = rawContent.trim();
    if (!content || get().isStreaming) return;

    const llmCfg = useLlmStore.getState().config;
    const effectiveProfileId =
      profileId ?? get().selectedProfileId ?? llmCfg?.defaultProfileId ?? null;

    const now = Date.now();
    const userMsg: MuseChatMessage = {
      id: uid('usr'),
      role: 'user',
      content,
      thinking: '',
      status: 'done',
      createdAt: now,
    };
    const history: LlmMessage[] = [
      ...get()
        .messages.filter((m) => m.role === 'user' || (m.role === 'assistant' && m.content.trim().length > 0))
        .map((m) => ({ role: m.role, content: m.content })),
      { role: 'user', content },
    ];

    const requestId = uid('req');
    const assistantMsg: MuseChatMessage = {
      id: uid('ast'),
      role: 'assistant',
      content: '',
      thinking: '',
      status: 'streaming',
      createdAt: now + 1,
      requestId,
    };

    set((s) => ({
      messages: [...s.messages, userMsg, assistantMsg],
      activeRequestId: requestId,
      activeProfileId: effectiveProfileId,
      isStreaming: true,
    }));

    try {
      const started = await llmStartStream(
        {
          profileId: effectiveProfileId,
          messages: history,
        },
        requestId,
      );
      set((s) => ({
        messages:
          started.requestId === requestId
            ? s.messages
            : s.messages.map((m) =>
                m.id === assistantMsg.id ? { ...m, requestId: started.requestId } : m,
              ),
        activeRequestId: started.requestId,
        activeProfileId: started.profileId,
      }));
    } catch (err) {
      const message = describeError(err);
      set((s) => ({
        messages: s.messages.map((m) =>
          m.requestId === requestId
            ? { ...m, status: 'error', errorMessage: message, retryable: false }
            : m,
        ),
        activeRequestId: null,
        activeProfileId: null,
        isStreaming: remoteActiveRequests.size > 0,
        lastOutcome: { kind: 'error', at: Date.now(), message },
      }));
    }
  },

  stopGeneration: async () => {
    const requestId = get().activeRequestId;
    if (!requestId) return;
    await llmCancelStream(requestId).catch(() => false);
    set((s) => ({
      messages: s.messages.map((m) =>
        m.requestId === requestId && m.status === 'streaming'
          ? { ...m, status: 'cancelled' }
          : m,
      ),
      activeRequestId: null,
      activeProfileId: null,
      isStreaming: remoteActiveRequests.size > 0,
      lastOutcome: { kind: 'cancelled', at: Date.now() },
    }));
  },

  retryLastMessage: async () => {
    if (get().isStreaming) return;
    const msgs = get().messages;
    let lastUserIdx = -1;
    for (let i = msgs.length - 1; i >= 0; i -= 1) {
      if (msgs[i]?.role === 'user') {
        lastUserIdx = i;
        break;
      }
    }
    const lastUser = lastUserIdx >= 0 ? msgs[lastUserIdx] : undefined;
    if (!lastUser) return;
    const prompt = lastUser.content;
    set({ messages: msgs.slice(0, lastUserIdx) });
    await get().sendMessage(prompt);
  },

  clearConversation: () => {
    const activeReq = get().activeRequestId;
    if (activeReq) {
      void llmCancelStream(activeReq).catch(() => false);
    }
    set({
      messages: [],
      activeRequestId: null,
      activeProfileId: null,
      isStreaming: remoteActiveRequests.size > 0,
    });
  },

  clearLastOutcome: () => set({ lastOutcome: null }),

  handleStreamEnvelope: (envelope) => {
    const { requestId, profileId, event } = envelope;
    const isLocal = get().activeRequestId === requestId;

    if (!isLocal) {
      // 跨窗同步感知（例如独立悬浮窗发起的流式请求驱动主窗桌宠五态变化）。
      if (event.type === 'done' || event.type === 'error' || event.type === 'cancelled') {
        remoteActiveRequests.delete(requestId);
        set({
          isStreaming: Boolean(get().activeRequestId) || remoteActiveRequests.size > 0,
          lastOutcome:
            event.type === 'error'
              ? { kind: 'error', at: Date.now(), message: event.message }
              : { kind: event.type, at: Date.now() },
        });
      } else {
        remoteActiveRequests.add(requestId);
        if (!get().isStreaming) {
          set({ isStreaming: true, activeProfileId: profileId });
        }
      }
      return;
    }

    set((s) => {
      const idx = s.messages.findIndex((m) => m.requestId === requestId);
      if (idx < 0) return s;

      const current = s.messages[idx];
      if (!current) return s;
      let nextMsg: MuseChatMessage = current;
      let finishedOutcome: MuseStreamOutcome | null = null;

      switch (event.type) {
        case 'thinkingDelta':
          nextMsg = { ...current, thinking: current.thinking + event.text };
          break;
        case 'textDelta':
          nextMsg = { ...current, content: current.content + event.text };
          break;
        case 'usage':
          nextMsg = { ...current, usage: event.usage };
          break;
        case 'done':
          nextMsg = { ...current, status: 'done' };
          finishedOutcome = { kind: 'done', at: Date.now() };
          break;
        case 'error':
          nextMsg = {
            ...current,
            status: 'error',
            errorMessage: event.message,
            retryable: event.retryable,
          };
          finishedOutcome = { kind: 'error', at: Date.now(), message: event.message };
          break;
        case 'cancelled':
          nextMsg = { ...current, status: 'cancelled' };
          finishedOutcome = { kind: 'cancelled', at: Date.now() };
          break;
      }

      const nextMessages = [...s.messages];
      nextMessages[idx] = nextMsg;

      if (finishedOutcome) {
        return {
          messages: nextMessages,
          activeRequestId: null,
          activeProfileId: null,
          isStreaming: remoteActiveRequests.size > 0,
          lastOutcome: finishedOutcome,
        };
      }
      return { messages: nextMessages };
    });
  },
}));

// 注册主窗单槽位互斥收起回调（与设定台 / 手账 / 锦囊共享唯一主窗停靠槽位）。
registerMainSlotCloser('muse', () => {
  const s = useMuseStore.getState();
  if (!s.isStandaloneWindow && s.prefs.open && s.prefs.mode !== 'floating') {
    useMuseStore.setState((prev) => ({ prefs: { ...prev.prefs, open: false } }));
    schedulePrefsPersist(useMuseStore.getState, true);
  }
});
