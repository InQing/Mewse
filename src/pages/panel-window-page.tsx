import { AlertCircle, Maximize2, PanelLeft, PanelRight } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { AssistantPanel } from '@/components/assistant/assistant-panel';
import { JournalPanel } from '@/components/journal/journal-panel';
import { MusePanel } from '@/components/muse/muse-panel';
import { StudioPanel } from '@/components/studio/studio-panel';
import { Toaster } from '@/components/ui/toaster';
import { cn } from '@/lib/utils';
import {
  beginPanelWindowDrag,
  confirmPanelClose,
  endPanelWindowDrag,
  getPanelWindowContext,
  listenAssistantDataUpdated,
  listenAssistantPrefsUpdated,
  listenAssistantSyncReloaded,
  listenJournalDataUpdated,
  listenJournalPrefsUpdated,
  listenJournalSyncReloaded,
  listenLlmConfigUpdated,
  listenLlmStreamEvent,
  listenMusePrefsUpdated,
  listenPanelCloseRequested,
  listenPanelContextChanged,
  listenPanelNavigate,
  listenPanelTreeUpdated,
  listenStudioDataUpdated,
  listenStudioPrefsUpdated,
  listenStudioSyncReloaded,
  listenThemeChanged,
  requestPanelMode,
  startPanelResize,
  togglePanelMaximize,
  updatePanelWindowDrag,
} from '@/services/ipc';
import { useSettingsStore } from '@/stores';
import { useAssistantStore } from '@/stores/assistant';
import { useJournalStore } from '@/stores/journal';
import { useLlmStore } from '@/stores/llm';
import { useMuseStore } from '@/stores/muse';
import { useStudioStore } from '@/stores/studio';
import { useWorkbenchStore } from '@/stores/workbench';
import type {
  PanelId,
  StudioDockPreviewEvent,
  StudioNavigatePayload,
  StudioResizeDirection,
} from '@/types/ipc';

const RESIZE_HANDLES: Array<{ dir: StudioResizeDirection; className: string }> = [
  { dir: 'n', className: 'inset-x-2 top-0 h-[5px] cursor-ns-resize' },
  { dir: 's', className: 'inset-x-2 bottom-0 h-[5px] cursor-ns-resize' },
  { dir: 'w', className: 'inset-y-2 left-0 w-[5px] cursor-ew-resize' },
  { dir: 'e', className: 'inset-y-2 right-0 w-[5px] cursor-ew-resize' },
  { dir: 'nw', className: 'left-0 top-0 size-2.5 cursor-nwse-resize' },
  { dir: 'ne', className: 'right-0 top-0 size-2.5 cursor-nesw-resize' },
  { dir: 'sw', className: 'bottom-0 left-0 size-2.5 cursor-nesw-resize' },
  { dir: 'se', className: 'bottom-0 right-0 size-2.5 cursor-nwse-resize' },
];

const PANEL_LOADING_LABELS: Record<PanelId, string> = {
  studio: '正在载入设定…',
  journal: '正在载入手账…',
  assistant: '正在载入锦囊…',
  muse: '正在载入问问缪斯…',
};

/**
 * 统一系统级独立悬浮窗入口页（URL 参数 `?window=studio|journal|assistant`）：
 * - 三模块共用无边框单顶栏、八向边缘原生缩放、双击顶栏最大化/还原；
 * - 拖拽顶栏时通过 rAF 持续驱动后端物理光标跟手移动，并在命中主窗热区时自带停靠提示；
 * - 自动同步主题、作品/章节上下文、目录树与数据变更，支持跨窗刷盘安全关闭。
 */
export function PanelWindowPage({ panelId }: { panelId: PanelId }) {
  const [ready, setReady] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [dragPreview, setDragPreview] = useState<StudioDockPreviewEvent | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let disposed = false;

    if (panelId === 'studio') {
      useStudioStore.getState().setStandaloneWindow(true);
    } else if (panelId === 'journal') {
      useJournalStore.getState().setStandaloneWindow(true);
    } else if (panelId === 'muse') {
      useMuseStore.getState().setStandaloneWindow(true);
    } else {
      useAssistantStore.getState().setStandaloneWindow(true);
    }

    const flushCurrentPanel = async () => {
      if (panelId === 'studio') {
        await useStudioStore.getState().flushAllPending();
      } else if (panelId === 'journal') {
        await useJournalStore.getState().flushAllPending();
      } else if (panelId === 'muse') {
        await useMuseStore.getState().flushAllPending();
      } else {
        await useAssistantStore.getState().flushAllPending();
      }
    };

    void getPanelWindowContext(panelId)
      .then((boot) => {
        if (disposed) return;
        useSettingsStore.getState().setInitialConfig(boot.config);
        const ctx = boot.context;

        if (panelId === 'studio' && ctx?.bookId) {
          if (boot.studioData) {
            useStudioStore.setState({
              workspacePath: ctx.workspacePath,
              bookId: ctx.bookId,
              bookTitle: ctx.bookTitle ?? '',
              data: boot.studioData,
              open: true,
              loading: false,
            });
          } else {
            void useStudioStore
              .getState()
              .loadForBook(ctx.workspacePath, ctx.bookId, ctx.bookTitle ?? '');
          }
          if (boot.pendingNavigate) {
            useStudioStore
              .getState()
              .applyNavigate(boot.pendingNavigate as unknown as StudioNavigatePayload);
          }
        } else if (panelId === 'journal' && ctx?.bookId) {
          useWorkbenchStore.setState({
            bookId: ctx.bookId,
            tree: boot.bookTree,
            activeDocId: ctx.activeDocId ?? null,
          });
          if (boot.journalData) {
            useJournalStore.setState({
              workspacePath: ctx.workspacePath,
              bookId: ctx.bookId,
              bookTitle: ctx.bookTitle ?? '',
              data: boot.journalData,
              loading: false,
            });
          } else {
            void useJournalStore
              .getState()
              .loadForBook(ctx.workspacePath, ctx.bookId, ctx.bookTitle ?? '');
          }
        } else if (panelId === 'assistant' && ctx?.workspacePath) {
          if (boot.assistantData) {
            useAssistantStore.setState({
              workspacePath: ctx.workspacePath,
              data: boot.assistantData,
              loading: false,
            });
          } else {
            void useAssistantStore.getState().loadForWorkspace(ctx.workspacePath);
          }
          if (boot.pendingNavigate) {
            useAssistantStore.getState().applyNavigate(boot.pendingNavigate);
          }
        } else if (panelId === 'muse') {
          void useLlmStore.getState().loadConfig();
        }
        setReady(true);
      })
      .catch(() => {
        if (!disposed) setReady(true);
      });

    const unlisteners: Array<() => void> = [];
    const register = (p: Promise<() => void>) => {
      void p.then((fn) => {
        if (disposed) fn();
        else unlisteners.push(fn);
      });
    };

    register(
      listenThemeChanged((theme) => {
        useSettingsStore.getState().applyThemeToDom(theme, { animate: true });
      }),
    );

    register(
      listenPanelContextChanged((ctx) => {
        if (panelId === 'studio' && ctx.bookId) {
          const cur = useStudioStore.getState();
          if (cur.bookId !== ctx.bookId || cur.workspacePath !== ctx.workspacePath) {
            void cur.loadForBook(ctx.workspacePath, ctx.bookId, ctx.bookTitle ?? '');
          }
        } else if (panelId === 'journal') {
          useWorkbenchStore.setState({
            bookId: ctx.bookId,
            activeDocId: ctx.activeDocId ?? null,
          });
          if (ctx.bookId) {
            const cur = useJournalStore.getState();
            if (cur.bookId !== ctx.bookId || cur.workspacePath !== ctx.workspacePath) {
              void cur.loadForBook(ctx.workspacePath, ctx.bookId, ctx.bookTitle ?? '');
            }
          }
        } else if (panelId === 'assistant' && ctx.workspacePath) {
          const cur = useAssistantStore.getState();
          if (cur.workspacePath !== ctx.workspacePath) {
            void cur.loadForWorkspace(ctx.workspacePath);
          }
        }
      }),
    );

    register(
      listenPanelNavigate((nav) => {
        if (panelId === 'studio') {
          useStudioStore.getState().applyNavigate(nav as unknown as StudioNavigatePayload);
        } else if (panelId === 'assistant') {
          useAssistantStore.getState().applyNavigate(nav);
        } else if (panelId === 'journal') {
          const tab = nav.tab;
          if (
            tab === 'annotations' ||
            tab === 'foreshadows' ||
            tab === 'notes' ||
            tab === 'check'
          ) {
            useJournalStore.getState().setActiveTab(tab);
          }
        }
      }),
    );

    if (panelId === 'journal') {
      register(
        listenPanelTreeUpdated((tree) => {
          useWorkbenchStore.setState({ tree });
        }),
      );
      register(
        listenJournalDataUpdated((payload) => {
          if (payload.sourceWindow !== 'journal') {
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
    } else if (panelId === 'studio') {
      register(
        listenStudioDataUpdated((payload) => {
          if (payload.sourceWindow !== 'studio') {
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
    } else if (panelId === 'muse') {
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
        listenMusePrefsUpdated((prefs) => {
          useMuseStore.getState().applyPrefsFromConfig(prefs);
        }),
      );
    } else {
      register(
        listenAssistantDataUpdated((payload) => {
          if (payload.sourceWindow !== 'assistant') {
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
    }

    register(
      listenPanelCloseRequested(async () => {
        await flushCurrentPanel();
        await confirmPanelClose(panelId);
      }),
    );

    return () => {
      disposed = true;
      dragCleanupRef.current?.();
      for (const fn of unlisteners) fn();
    };
  }, [panelId]);

  const handleHeaderDoubleClick = useCallback(() => {
    void togglePanelMaximize()
      .then((nextMax) => {
        setMaximized(nextMax);
      })
      .catch(() => {});
  }, []);

  const handleHeaderPointerDown = useCallback(
    (event: React.PointerEvent<HTMLElement>) => {
      dragCleanupRef.current?.();

      const headerEl = event.currentTarget;
      const pointerId = event.pointerId;
      const startX = event.screenX;
      const startY = event.screenY;

      let active = false;
      let finished = false;
      let rafId = 0;
      let updating = false;
      let beginPromise: Promise<void> | null = null;

      const flushPanel = async () => {
        if (panelId === 'studio') await useStudioStore.getState().flushAllPending();
        else if (panelId === 'journal') await useJournalStore.getState().flushAllPending();
        else await useAssistantStore.getState().flushAllPending();
      };

      const pumpUpdate = () => {
        rafId = 0;
        if (finished || !active) return;
        if (!updating) {
          updating = true;
          const step = async () => {
            if (beginPromise) await beginPromise;
            if (finished || !active) return null;
            return updatePanelWindowDrag(panelId);
          };
          void step()
            .then((preview) => {
              if (!finished && active && preview) {
                setDragPreview(preview.zone ? preview : null);
              }
            })
            .catch(() => {})
            .finally(() => {
              updating = false;
            });
        }
        if (!finished && active) {
          rafId = window.requestAnimationFrame(pumpUpdate);
        }
      };

      const detach = () => {
        if (rafId) {
          window.cancelAnimationFrame(rafId);
          rafId = 0;
        }
        window.removeEventListener('pointermove', onPointerMove, true);
        window.removeEventListener('pointerup', onPointerUp, true);
        window.removeEventListener('pointercancel', onPointerCancel, true);
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('blur', onWindowBlur);
        if (headerEl.hasPointerCapture(pointerId)) {
          try {
            headerEl.releasePointerCapture(pointerId);
          } catch {
            // 忽略指针已释放异常
          }
        }
        if (dragCleanupRef.current === forceCleanup) {
          dragCleanupRef.current = null;
        }
      };

      const forceCleanup = () => {
        if (finished) return;
        finished = true;
        detach();
        setIsDragging(false);
        setDragPreview(null);
        if (active) {
          void (beginPromise ?? Promise.resolve())
            .then(() => endPanelWindowDrag(panelId, true))
            .catch(() => {});
        }
      };

      const finishDrag = async (cancelled: boolean) => {
        if (finished) return;
        finished = true;
        detach();
        setIsDragging(false);
        setDragPreview(null);
        if (!active) return;

        try {
          if (beginPromise) await beginPromise;
          const res = await endPanelWindowDrag(panelId, cancelled);
          if (res.action === 'dock' && res.mode) {
            await flushPanel();
            await requestPanelMode(panelId, res.mode, res.dockSide ?? undefined, {
              collapseSidebar: res.collapseSidebar,
              skipRectPersist: true,
            });
          }
        } catch {
          // 忽略窗口关闭瞬间的 IPC 中断
        }
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (finished) return;
        if (active && ev.buttons === 0) {
          void finishDrag(false);
          return;
        }
        if (!active) {
          const dist = Math.hypot(ev.screenX - startX, ev.screenY - startY);
          if (dist < 4) return;
          active = true;
          setMaximized(false);
          setIsDragging(true);
          try {
            headerEl.setPointerCapture(pointerId);
          } catch {
            // 忽略不支持指针捕获场景
          }
          beginPromise = beginPanelWindowDrag(panelId).catch(() => {});
          rafId = window.requestAnimationFrame(pumpUpdate);
        }
      };

      const onPointerUp = () => {
        void finishDrag(false);
      };

      const onPointerCancel = () => {
        void finishDrag(true);
      };

      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape' && active) {
          ev.preventDefault();
          void finishDrag(true);
        }
      };

      const onWindowBlur = () => {
        if (active) {
          void finishDrag(true);
        }
      };

      dragCleanupRef.current = forceCleanup;
      window.addEventListener('pointermove', onPointerMove, true);
      window.addEventListener('pointerup', onPointerUp, true);
      window.addEventListener('pointercancel', onPointerCancel, true);
      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('blur', onWindowBlur);
    },
    [panelId],
  );

  if (!ready) {
    return (
      <div className="flex h-dvh items-center justify-center border border-[var(--line-strong)] bg-[var(--paper)] text-[13px] text-[var(--muted)]">
        {PANEL_LOADING_LABELS[panelId]}
      </div>
    );
  }

  return (
    <div
      className={cn(
        'relative flex h-dvh flex-col overflow-hidden bg-[var(--paper)]',
        !maximized && 'border border-[var(--line-strong)]',
      )}
    >
      {panelId === 'studio' ? (
        <StudioPanel
          standalone
          dragging={isDragging}
          onHeaderPointerDown={handleHeaderPointerDown}
          onHeaderDoubleClick={handleHeaderDoubleClick}
        />
      ) : panelId === 'journal' ? (
        <JournalPanel
          standalone
          dragging={isDragging}
          onHeaderPointerDown={handleHeaderPointerDown}
          onHeaderDoubleClick={handleHeaderDoubleClick}
        />
      ) : panelId === 'muse' ? (
        <MusePanel
          standalone
          dragging={isDragging}
          onHeaderPointerDown={handleHeaderPointerDown}
          onHeaderDoubleClick={handleHeaderDoubleClick}
        />
      ) : (
        <AssistantPanel
          standalone
          dragging={isDragging}
          onHeaderPointerDown={handleHeaderPointerDown}
          onHeaderDoubleClick={handleHeaderDoubleClick}
        />
      )}

      {isDragging && dragPreview?.zone ? <StandaloneDockBadge preview={dragPreview} /> : null}

      {!maximized
        ? RESIZE_HANDLES.map((handle) => (
            <div
              key={handle.dir}
              aria-hidden
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                void startPanelResize(handle.dir).catch(() => {});
              }}
              className={cn('fixed z-50 select-none', handle.className)}
            />
          ))
        : null}
      <Toaster />
    </div>
  );
}

/** 独立悬浮窗自身顶层停靠提示：防止独立窗挡住主窗口中心预览时用户看不到状态反馈。 */
function StandaloneDockBadge({ preview }: { preview: StudioDockPreviewEvent }) {
  if (!preview.zone) return null;

  const label = preview.blocked
    ? (preview.reason ?? '窗口较窄，无法停靠分屏')
    : preview.zone === 'left'
      ? '松手停靠至左侧'
      : preview.zone === 'right'
        ? '松手停靠至右侧'
        : '松手独占主画布';

  const Icon = preview.blocked
    ? AlertCircle
    : preview.zone === 'left'
      ? PanelLeft
      : preview.zone === 'right'
        ? PanelRight
        : Maximize2;

  return (
    <div
      aria-live="polite"
      className={cn(
        'pointer-events-none fixed inset-0 z-40 flex items-start justify-center pt-14',
        preview.blocked
          ? 'ring-2 ring-inset ring-[var(--sync-warn)]'
          : 'ring-2 ring-inset ring-[var(--p-action)]',
      )}
    >
      <div
        className={cn(
          'mewse-dock-pill flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[12.5px] font-medium',
          preview.blocked && 'text-[var(--sync-warn)]',
        )}
      >
        <Icon className="size-3.5 shrink-0" aria-hidden />
        <span>{label}</span>
      </div>
    </div>
  );
}
