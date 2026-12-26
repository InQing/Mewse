import { useEffect, useRef } from 'react';

import { ErrorBoundary } from '@/components/layout/error-boundary';
import { ModalHost } from '@/components/modals/modal-host';
import { Toaster } from '@/components/ui/toaster';
import { LibraryPage } from '@/pages/library-page';
import { BootErrorScreen, OnboardingPage } from '@/pages/onboarding-page';
import { WorkbenchPage } from '@/pages/workbench-page';
import { createAnchorFromEditorSelection } from '@/editor/softAnchor';
import {
  confirmAppClose,
  listenAssistantDataUpdated,
  listenAssistantPrefsUpdated,
  listenAssistantSyncReloaded,
  listenCloseRequested,
  listenCloudUpdatesDetected,
  listenJournalDataUpdated,
  listenJournalPrefsUpdated,
  listenJournalSyncReloaded,
  listenLlmConfigUpdated,
  listenLlmStreamEvent,
  listenMascotPrefsUpdated,
  listenMusePrefsUpdated,
  listenPanelModeRequested,
  listenPanelWindowClosed,
  listenPanelWorkbenchAction,
  listenStudioDataUpdated,
  listenStudioPrefsUpdated,
  listenStudioSyncReloaded,
  listenSyncConflictDetected,
  listenSyncStatusChanged,
  listenTrashAutoPurged,
  listenWatcherEvents,
} from '@/services/ipc';
import { toast, useAppStore, useSettingsStore, useUiStore } from '@/stores';
import {
  showCloseFlushFailureModal,
  useDocumentSessionStore,
} from '@/stores/document-session';
import { useAssistantStore } from '@/stores/assistant';
import { useJournalStore } from '@/stores/journal';
import { useLlmStore } from '@/stores/llm';
import { useMuseStore } from '@/stores/muse';
import { useStudioStore } from '@/stores/studio';
import { useSyncStore } from '@/stores/sync';
import { useWorkbenchStore } from '@/stores/workbench';
import { describeError } from '@/types/ipc';
import { jumpToTextAnchor } from '@/utils/journalJump';

/**
 * 应用根：视图路由（启动中 / 引导页 / 书架 / 工作台 / 启动失败）、
 * 主窗口关闭强刷盘守卫与 File Watcher / 云同步事件桥接。
 */
export default function App() {
  const route = useAppStore((state) => state.route);
  const bootError = useAppStore((state) => state.bootError);
  const boot = useAppStore((state) => state.boot);
  const activeBookId = useWorkbenchStore((state) => state.bookId);

  useEffect(() => {
    void boot();
  }, [boot]);

  // 监听后端 `CloseRequested` 强刷盘事件：有未保存内容时先落盘再放行退出（含 1.5s 云同步超时收口）。
  useEffect(() => {
    let disposed = false;
    let unlisten: (() => void) | null = null;

    void listenCloseRequested(async () => {
      const sessionStore = useDocumentSessionStore.getState();
      const currentDocId = sessionStore.activeDocId;
      if (currentDocId) {
        await sessionStore.commitPendingTitle(currentDocId, async (id, title) => {
          await useWorkbenchStore
            .getState()
            .rename({ nodeType: 'doc', nodeId: id, title, silentToast: true });
        });
      }

      const result = await sessionStore.flushAllDirty();
      await useStudioStore.getState().flushAllPending();
      await useJournalStore.getState().flushAllPending();
      await useAssistantStore.getState().flushAllPending();
      await useMuseStore.getState().flushAllPending();
      if (result.allSaved) {
        await confirmAppClose();
        return;
      }

      const sessions = useDocumentSessionStore.getState().sessions;
      showCloseFlushFailureModal(
        result.failed.map((fail) => ({
          docId: fail.docId,
          title: sessions[fail.docId]?.title ?? fail.docId,
          message: describeError(fail.error),
        })),
      );
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });

    return () => {
      disposed = true;
      unlisten?.();
    };
  }, []);

  // 监听后端 File Watcher、云同步状态与后台清理推送事件。
  useEffect(() => {
    let disposed = false;
    const unlisteners: Array<() => void> = [];

    const register = (promise: Promise<() => void>) => {
      void promise.then((fn) => {
        if (disposed) fn();
        else unlisteners.push(fn);
      });
    };

    register(
      listenWatcherEvents((event) => {
        void useSyncStore.getState().handleWatcherEvent(event);
      }),
    );

    register(
      listenSyncStatusChanged((overview) => {
        void useSyncStore.getState().applyOverview(overview, { promptUpdates: false });
      }),
    );

    register(
      listenCloudUpdatesDetected((payload) => {
        const ui = useUiStore.getState();
        if (
          (payload.updates.length > 0 || payload.missingItems.length > 0) &&
          ui.modal.type === 'none'
        ) {
          ui.openModal({ type: 'cloud-updates' });
        }
      }),
    );

    register(
      listenSyncConflictDetected((payload) => {
        if (payload.conflicts.length > 0) {
          const ui = useUiStore.getState();
          if (ui.modal.type === 'none') {
            ui.openModal({ type: 'sync-conflict' });
          }
        }
      }),
    );

    register(
      listenTrashAutoPurged((payload) => {
        if (payload.purgedCount > 0) {
          toast(`回收站已自动清理 ${payload.purgedCount} 条超期（180 天）条目`, 'info');
        }
      }),
    );

    register(
      listenStudioDataUpdated((payload) => {
        if (payload.sourceWindow !== 'main') {
          useStudioStore.getState().applyExternalData(payload.bookId, payload.data);
        }
      }),
    );

    register(
      listenStudioPrefsUpdated((prefs) => {
        useStudioStore.getState().applyPrefsFromConfig(prefs);
      }),
    );

    register(
      listenStudioSyncReloaded(() => {
        void useStudioStore.getState().reloadFromDisk();
      }),
    );

    register(
      listenJournalDataUpdated((payload) => {
        if (payload.sourceWindow !== 'main') {
          useJournalStore.getState().applyExternalData(payload.bookId, payload.data);
        }
      }),
    );

    register(
      listenJournalPrefsUpdated((prefs) => {
        useJournalStore.getState().applyPrefsFromConfig(prefs);
      }),
    );

    register(
      listenJournalSyncReloaded(() => {
        void useJournalStore.getState().reloadFromDisk();
      }),
    );

    register(
      listenAssistantDataUpdated((payload) => {
        if (payload.sourceWindow !== 'main') {
          useAssistantStore.getState().applyExternalData(payload.workspacePath, payload.data);
        }
      }),
    );

    register(
      listenAssistantPrefsUpdated((prefs) => {
        useAssistantStore.getState().applyPrefsFromConfig(prefs);
      }),
    );

    register(
      listenAssistantSyncReloaded(() => {
        void useAssistantStore.getState().reloadFromDisk();
      }),
    );

    register(
      listenLlmConfigUpdated((cfg) => {
        useLlmStore.getState().applyExternalConfig(cfg);
      }),
    );

    register(
      listenLlmStreamEvent((envelope) => {
        useMuseStore.getState().handleStreamEnvelope(envelope);
      }),
    );

    register(
      listenMascotPrefsUpdated((prefs) => {
        useSettingsStore.getState().applyMascotPrefsFromConfig(prefs);
      }),
    );

    register(
      listenMusePrefsUpdated((prefs) => {
        useMuseStore.getState().applyPrefsFromConfig(prefs);
      }),
    );

    register(
      listenPanelWindowClosed(({ panelId }) => {
        if (panelId === 'studio') {
          useStudioStore.getState().notifyFloatingWindowClosed();
        } else if (panelId === 'journal') {
          useJournalStore.getState().notifyFloatingWindowClosed();
        } else if (panelId === 'assistant') {
          useAssistantStore.getState().notifyFloatingWindowClosed();
        } else if (panelId === 'muse') {
          useMuseStore.getState().notifyFloatingWindowClosed();
        }
      }),
    );

    register(
      listenPanelModeRequested((payload) => {
        if (payload.collapseSidebar) {
          useWorkbenchStore.getState().setSidebarCollapsed(true);
        }
        if (payload.panelId === 'studio') {
          useStudioStore
            .getState()
            .handleModeRequestedFromFloating(payload.mode, payload.dockSide);
        } else if (payload.panelId === 'journal') {
          useJournalStore
            .getState()
            .handleModeRequestedFromFloating(payload.mode, payload.dockSide);
        } else if (payload.panelId === 'assistant') {
          useAssistantStore
            .getState()
            .handleModeRequestedFromFloating(payload.mode, payload.dockSide);
        } else if (payload.panelId === 'muse') {
          useMuseStore
            .getState()
            .handleModeRequestedFromFloating(payload.mode, payload.dockSide);
        }
      }),
    );

    register(
      listenPanelWorkbenchAction(async (action) => {
        if (action.type === 'open-llm-settings') {
          void useLlmStore.getState().loadConfig();
          useUiStore.getState().openModal({ type: 'llm-settings' });
          return;
        }
        if (action.type === 'jump-anchor') {
          await jumpToTextAnchor(action.anchor);
          return;
        }
        if (action.type === 'open-doc') {
          await useWorkbenchStore.getState().setActiveDoc(action.docId);
          return;
        }
        if (action.type === 'open-doc-match') {
          await useWorkbenchStore
            .getState()
            .openDocAtMatch(
              action.docId,
              action.paragraphIndex,
              action.utf16Offset,
              action.utf16Len,
            );
          return;
        }
        if (action.type === 'set-check-word') {
          useJournalStore.getState().setActiveCheckWord(action.word);
          return;
        }
        if (action.type === 'studio-renamed') {
          const session = useDocumentSessionStore.getState();
          for (const doc of action.updates) {
            session.applyExternalContent(doc.docId, doc.content);
          }
          return;
        }
        if (action.type === 'rebind-annotation') {
          const session = useDocumentSessionStore.getState();
          const editor = session.activeEditor;
          const targetDocId = session.activeDocId;
          if (!editor || editor.isDestroyed || !targetDocId) {
            toast('请先打开章节并在正文中选中目标文句', 'info');
            return;
          }
          const { from, to, empty } = editor.state.selection;
          const anchor = createAnchorFromEditorSelection(
            targetDocId,
            editor.state.doc,
            from,
            to,
            empty ? 'paragraph' : 'range',
          );
          await useJournalStore.getState().rebindAnnotationAnchor(action.id, anchor);
          toast(empty ? '已重新锚定至当前光标所在段落' : '已重新锚定至当前选区', 'success');
          return;
        }
        if (action.type === 'rebind-foreshadow') {
          const session = useDocumentSessionStore.getState();
          const editor = session.activeEditor;
          const targetDocId = session.activeDocId;
          if (!editor || editor.isDestroyed || !targetDocId) {
            toast('请先打开章节并在正文中选中目标文句', 'info');
            return;
          }
          const { from, to, empty } = editor.state.selection;
          if (empty) {
            toast('请先在正文中拖选要绑定的片段', 'info');
            return;
          }
          const anchor = createAnchorFromEditorSelection(
            targetDocId,
            editor.state.doc,
            from,
            to,
            'range',
          );
          await useJournalStore
            .getState()
            .rebindForeshadowAnchor(action.foreshadowId, action.anchorId, anchor);
          toast('已重新锚定伏笔节点至当前选区', 'success');
        }
      }),
    );

    // 窗口重新获得焦点时做低频云端检查（至少间隔 15 秒，避免频繁打扰）。
    const onFocus = () => {
      const appState = useAppStore.getState();
      if (appState.route !== 'library' && appState.route !== 'workbench') return;
      const sync = useSyncStore.getState();
      if (!sync.overview.cloudPath || sync.busy || sync.hasBlockingConflicts()) return;
      if (Date.now() - sync.lastCheckedAt < 15_000) return;
      void sync.refreshOverview(true, { promptUpdates: true });
    };
    window.addEventListener('focus', onFocus);

    return () => {
      disposed = true;
      window.removeEventListener('focus', onFocus);
      for (const fn of unlisteners) fn();
    };
  }, []);

  if (route === 'booting') {
    return <BootSplash />;
  }

  if (route === 'error') {
    return <BootErrorScreen message={bootError ?? '未知错误'} />;
  }

  if (route === 'onboarding') {
    return (
      <>
        <ErrorBoundary scope="引导">
          <OnboardingPage />
        </ErrorBoundary>
        <ModalHost />
        <Toaster />
      </>
    );
  }

  const content =
    route === 'workbench' && activeBookId ? (
      <WorkbenchRoute bookId={activeBookId} />
    ) : (
      <LibraryPage />
    );

  return (
    <>
      <ErrorBoundary scope={route === 'workbench' ? '工作台' : '书架'}>
        {content}
      </ErrorBoundary>
      <ModalHost />
      <Toaster />
    </>
  );
}

/** 工作台路由：从书架列表中取到对应作品摘要后渲染。 */
function WorkbenchRoute({ bookId }: { bookId: string }) {
  const books = useAppStore((state) => state.workspace?.books);
  const book = books?.find((item) => item.bookId === bookId);
  const openBook = useWorkbenchStore((state) => state.openBook);
  const enterLibrary = useAppStore((state) => state.enterLibrary);
  const refreshWorkspace = useAppStore((state) => state.refreshWorkspace);

  useEffect(() => {
    if (bookId) void openBook(bookId);
  }, [bookId, openBook]);

  // 书架快照可能落后于磁盘（例如刚导入的作品）：先刷新一次，仍找不到才退回书架。
  // 用 ref 记录已尝试过的 bookId，避免 refreshWorkspace 改变 books 引用后反复触发。
  const refreshedForRef = useRef<string | null>(null);
  useEffect(() => {
    if (book || refreshedForRef.current === bookId) return;
    refreshedForRef.current = bookId;
    let cancelled = false;
    void refreshWorkspace().then(() => {
      if (cancelled) return;
      const latest = useAppStore.getState().workspace?.books;
      if (!latest?.some((item) => item.bookId === bookId)) enterLibrary();
    });
    return () => {
      cancelled = true;
    };
  }, [book, bookId, enterLibrary, refreshWorkspace]);

  if (!book) return null;

  return <WorkbenchPage book={book} />;
}

/** 冷启动占位：只在极短时间内可见，避免白屏闪烁。 */
function BootSplash() {
  return (
    <div className="flex h-dvh items-center justify-center bg-[var(--bg)]">
      <div className="flex flex-col items-center gap-4">
        <span
          aria-hidden
          className="flex items-end justify-center gap-[3px] rounded-[7px_7px_8px_8px] bg-[var(--ink)] px-1 py-[5px] -rotate-[4deg]"
        >
          <span className="h-3 w-[3px] rounded-[3px] bg-[var(--paper)]" />
          <span className="h-[14px] w-[3px] rounded-[3px] bg-[var(--paper)]" />
          <span className="h-[9px] w-[3px] rounded-[3px] bg-[var(--paper)]" />
        </span>
        <p className="text-[12px] tracking-[0.2em] text-[var(--muted)]">正在打开书库…</p>
      </div>
    </div>
  );
}
