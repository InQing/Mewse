import { useEffect, useState } from 'react';

import { StudioPanel } from '@/components/studio/studio-panel';
import { Toaster } from '@/components/ui/toaster';
import {
  confirmStudioClose,
  getStudioWindowContext,
  listenStudioCloseRequested,
  listenStudioContextChanged,
  listenStudioDataUpdated,
  listenStudioNavigate,
  listenStudioPrefsUpdated,
  listenStudioSyncReloaded,
  listenThemeChanged,
} from '@/services/ipc';
import { useSettingsStore } from '@/stores';
import { useStudioStore } from '@/stores/studio';

/**
 * 系统级独立悬浮窗入口页（URL 参数 `?window=studio`）：
 * 拥有独立 Webview 进程，通过 Tauri 事件总线与主窗口保持主题、数据与跳转实时一致。
 */
export function StudioWindowPage() {
  const [ready, setReady] = useState(false);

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
      for (const fn of unlisteners) fn();
    };
  }, []);

  if (!ready) {
    return (
      <div className="flex h-dvh items-center justify-center bg-[var(--paper)] text-[13px] text-[var(--muted)]">
        正在载入设定台…
      </div>
    );
  }

  return (
    <div className="flex h-dvh flex-col overflow-hidden bg-[var(--paper)]">
      <StudioPanel standalone />
      <Toaster />
    </div>
  );
}
