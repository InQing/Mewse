import { AlertCircle, Maximize2, PanelLeft, PanelRight } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { StudioPanel } from '@/components/studio/studio-panel';
import { Toaster } from '@/components/ui/toaster';
import { cn } from '@/lib/utils';
import {
  beginStudioWindowDrag,
  confirmStudioClose,
  endStudioWindowDrag,
  getStudioWindowContext,
  listenStudioCloseRequested,
  listenStudioContextChanged,
  listenStudioDataUpdated,
  listenStudioNavigate,
  listenStudioPrefsUpdated,
  listenStudioSyncReloaded,
  listenThemeChanged,
  requestStudioMode,
  startStudioResize,
  toggleStudioMaximize,
  updateStudioWindowDrag,
} from '@/services/ipc';
import { useSettingsStore } from '@/stores';
import { useStudioStore } from '@/stores/studio';
import type { StudioDockPreviewEvent, StudioResizeDirection } from '@/types/ipc';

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

/**
 * 系统级独立悬浮窗入口页（URL 参数 `?window=studio`）：
 * - 采用无边框单顶栏设计，支持八向边缘原生缩放、双击顶栏最大化/还原；
 * - 拖拽顶栏时通过 rAF 持续驱动后端物理光标跟手移动，并在命中主窗热区时自带清晰停靠提示。
 */
export function StudioWindowPage() {
  const [ready, setReady] = useState(false);
  const [maximized, setMaximized] = useState(false);
  const [isDragging, setIsDragging] = useState(false);
  const [dragPreview, setDragPreview] = useState<StudioDockPreviewEvent | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    let disposed = false;
    const store = useStudioStore.getState();
    store.setStandaloneWindow(true);

    void getStudioWindowContext()
      .then((boot) => {
        if (disposed) return;
        useSettingsStore.getState().setInitialConfig(boot.config);
        if (boot.context && boot.data) {
          useStudioStore.setState({
            workspacePath: boot.context.workspacePath,
            bookId: boot.context.bookId,
            bookTitle: boot.context.bookTitle,
            data: boot.data,
            open: true,
            loading: false,
          });
        } else if (boot.context) {
          void useStudioStore
            .getState()
            .loadForBook(boot.context.workspacePath, boot.context.bookId, boot.context.bookTitle);
        }
        if (boot.pendingNavigate) {
          useStudioStore.getState().applyNavigate(boot.pendingNavigate);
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
      listenStudioContextChanged((ctx) => {
        void useStudioStore.getState().loadForBook(ctx.workspacePath, ctx.bookId, ctx.bookTitle);
      }),
    );

    register(
      listenStudioNavigate((nav) => {
        useStudioStore.getState().applyNavigate(nav);
      }),
    );

    register(
      listenStudioSyncReloaded(() => {
        void useStudioStore.getState().reloadFromDisk();
      }),
    );

    register(
      listenStudioCloseRequested(async () => {
        await useStudioStore.getState().flushAllPending();
        await confirmStudioClose();
      }),
    );

    return () => {
      disposed = true;
      dragCleanupRef.current?.();
      for (const fn of unlisteners) fn();
    };
  }, []);

  const handleHeaderDoubleClick = useCallback(() => {
    void toggleStudioMaximize()
      .then((nextMax) => {
        setMaximized(nextMax);
      })
      .catch(() => {});
  }, []);

  const handleHeaderPointerDown = useCallback((event: React.PointerEvent<HTMLElement>) => {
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

    const pumpUpdate = () => {
      rafId = 0;
      if (finished || !active) return;
      if (!updating) {
        updating = true;
        const step = async () => {
          if (beginPromise) await beginPromise;
          if (finished || !active) return null;
          return updateStudioWindowDrag();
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
          .then(() => endStudioWindowDrag(true))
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
        const res = await endStudioWindowDrag(cancelled);
        if (res.action === 'dock' && res.mode) {
          await useStudioStore.getState().flushAllPending();
          await requestStudioMode(res.mode, res.dockSide ?? undefined, {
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
        beginPromise = beginStudioWindowDrag().catch(() => {});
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
  }, []);

  if (!ready) {
    return (
      <div className="flex h-dvh items-center justify-center border border-[var(--line-strong)] bg-[var(--paper)] text-[13px] text-[var(--muted)]">
        正在载入设定台…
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
      <StudioPanel
        standalone
        dragging={isDragging}
        onHeaderPointerDown={handleHeaderPointerDown}
        onHeaderDoubleClick={handleHeaderDoubleClick}
      />

      {isDragging && dragPreview?.zone ? <StandaloneDockBadge preview={dragPreview} /> : null}

      {!maximized
        ? RESIZE_HANDLES.map((handle) => (
            <div
              key={handle.dir}
              aria-hidden
              onMouseDown={(e) => {
                if (e.button !== 0) return;
                e.preventDefault();
                void startStudioResize(handle.dir).catch(() => {});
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
