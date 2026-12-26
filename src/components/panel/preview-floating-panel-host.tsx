import { useEffect, useRef, useState } from 'react';

import { AssistantPanel } from '@/components/assistant/assistant-panel';
import { JournalPanel } from '@/components/journal/journal-panel';
import { MusePanel } from '@/components/muse/muse-panel';
import { StudioPanel } from '@/components/studio/studio-panel';
import { cn } from '@/lib/utils';
import { toast } from '@/stores';
import { useAssistantStore } from '@/stores/assistant';
import { useJournalStore } from '@/stores/journal';
import { useMuseStore } from '@/stores/muse';
import { useStudioStore } from '@/stores/studio';
import { useWorkbenchStore } from '@/stores/workbench';
import type { PanelId, PanelMode, StudioDockPreviewEvent } from '@/types/ipc';
import { resolveStudioDockZone, type StudioDockPreview } from '@/utils/studioDock';

const PANEL_MIN_SIZE: Record<PanelId, { w: number; h: number }> = {
  studio: { w: 540, h: 420 },
  journal: { w: 360, h: 420 },
  assistant: { w: 420, h: 420 },
  muse: { w: 340, h: 420 },
};

function evaluatePreviewDock(
  mainEl: HTMLElement | null | undefined,
  clientX: number,
  clientY: number,
): StudioDockPreview {
  if (!mainEl) {
    return { zone: null, blocked: false, reason: null, autoCollapseSidebar: false };
  }
  const stageRect = mainEl.getBoundingClientRect();
  const collapsed = useWorkbenchStore.getState().sidebarCollapsed;
  const viewport =
    typeof window !== 'undefined'
      ? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
      : null;
  return resolveStudioDockZone(
    { x: clientX, y: clientY },
    {
      left: stageRect.left,
      top: stageRect.top,
      width: stageRect.width,
      height: stageRect.height,
    },
    { sidebarCollapsed: collapsed, viewport },
  );
}

/**
 * 浏览器预览模式下的通用页内悬浮窗宿主（桌面端使用原生独立 WebviewWindow）：
 * - 同时服务 `studio` / `journal` / `assistant`，支持自由拖动、右下角缩放、`Esc` 取消复位；
 * - 传入 `mainRef`（工作台场景）时支持同源左/右/顶部热区停靠吸附预览与落位；
 * - 书架场景不传 `mainRef`，作为纯悬浮窗呈献并可直接切入作品无缝延续。
 */
export function PreviewFloatingPanelHost({
  panelId,
  surface = 'workbench',
  mainRef,
  zIndex = 40,
  onFocus,
  onDockPreviewChange,
  onClose,
}: {
  panelId: PanelId;
  surface?: 'workbench' | 'library';
  mainRef?: React.RefObject<HTMLElement | null>;
  zIndex?: number;
  onFocus?: () => void;
  onDockPreviewChange?: (preview: StudioDockPreviewEvent | null) => void;
  onClose?: () => void;
}) {
  const studioPrefs = useStudioStore((s) => s.prefs);
  const journalPrefs = useJournalStore((s) => s.prefs);
  const assistantPrefs = useAssistantStore((s) => s.prefs);
  const musePrefs = useMuseStore((s) => s.prefs);

  const prefs =
    panelId === 'studio'
      ? studioPrefs
      : panelId === 'journal'
        ? journalPrefs
        : panelId === 'muse'
          ? musePrefs
          : assistantPrefs;

  const [dragging, setDragging] = useState(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      onDockPreviewChange?.(null);
    };
  }, [onDockPreviewChange]);

  const setFloatRect = (rect: { x: number; y: number; w: number; h: number }, persist: boolean) => {
    if (panelId === 'studio') useStudioStore.getState().setPreviewFloatRect(rect, persist);
    else if (panelId === 'journal') useJournalStore.getState().setPreviewFloatRect(rect, persist);
    else if (panelId === 'muse') useMuseStore.getState().setPreviewFloatRect(rect, persist);
    else useAssistantStore.getState().setPreviewFloatRect(rect, persist);
  };

  const setPanelMode = async (mode: PanelMode, dockSide?: 'left' | 'right') => {
    if (panelId === 'studio') await useStudioStore.getState().setMode(mode, { dockSide });
    else if (panelId === 'journal') await useJournalStore.getState().setMode(mode, { dockSide });
    else if (panelId === 'muse') await useMuseStore.getState().setMode(mode, { dockSide });
    else await useAssistantStore.getState().setMode(mode, { dockSide });
  };

  const getLatestPrefs = () =>
    panelId === 'studio'
      ? useStudioStore.getState().prefs
      : panelId === 'journal'
        ? useJournalStore.getState().prefs
        : panelId === 'muse'
          ? useMuseStore.getState().prefs
          : useAssistantStore.getState().prefs;

  const minSize = PANEL_MIN_SIZE[panelId];
  const vw = typeof window !== 'undefined' ? window.innerWidth : 1360;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 860;
  const w = Math.max(minSize.w, Math.min(prefs.floatW, vw - 24));
  const h = Math.max(minSize.h, Math.min(prefs.floatH, vh - 24));
  const defaultOffset = panelId === 'studio' ? 0 : panelId === 'journal' ? 28 : -28;
  const x = Math.max(
    12,
    Math.min(prefs.floatX ?? Math.round((vw - w) / 2) + defaultOffset, vw - w - 12),
  );
  const y = Math.max(12, Math.min(prefs.floatY ?? 72 + Math.abs(defaultOffset), vh - h - 12));

  const startDrag = (e: React.PointerEvent<HTMLElement>) => {
    onFocus?.();
    dragCleanupRef.current?.();
    const headerEl = e.currentTarget;
    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    const origX = x;
    const origY = y;
    let active = false;
    let finished = false;

    const evalPreview = (clientX: number, clientY: number) =>
      evaluatePreviewDock(mainRef?.current, clientX, clientY);

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', onBlur);
      if (headerEl.hasPointerCapture(pointerId)) {
        try {
          headerEl.releasePointerCapture(pointerId);
        } catch {
          // 忽略指针释放异常
        }
      }
      if (dragCleanupRef.current === cancelDrag) {
        dragCleanupRef.current = null;
      }
    };

    const cancelDrag = () => {
      if (finished) return;
      finished = true;
      cleanup();
      setDragging(false);
      onDockPreviewChange?.(null);
      if (active) {
        setFloatRect({ x: origX, y: origY, w, h }, false);
      }
    };

    const onMove = (ev: PointerEvent) => {
      if (finished) return;
      if (!active) {
        if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 4) return;
        active = true;
        setDragging(true);
        try {
          headerEl.setPointerCapture(pointerId);
        } catch {
          // 忽略捕获失败
        }
      }
      const nextX = Math.max(8, Math.min(origX + (ev.clientX - startX), window.innerWidth - w - 8));
      const nextY = Math.max(8, Math.min(origY + (ev.clientY - startY), window.innerHeight - h - 8));
      setFloatRect({ x: nextX, y: nextY, w, h }, false);
      if (mainRef?.current) {
        const preview = evalPreview(ev.clientX, ev.clientY);
        onDockPreviewChange?.(preview.zone ? { ...preview, panelId } : null);
      }
    };

    const onUp = (ev: PointerEvent) => {
      if (finished) return;
      finished = true;
      cleanup();
      setDragging(false);
      onDockPreviewChange?.(null);
      if (!active) return;

      if (mainRef?.current) {
        const preview = evalPreview(ev.clientX, ev.clientY);
        if (preview.zone) {
          if (preview.blocked) {
            toast(preview.reason ?? '窗口较窄，无法停靠分屏', 'info');
            setFloatRect({ x: origX, y: origY, w, h }, false);
            return;
          }
          // 停靠前恢复悬浮记忆坐标，避免边缘临时坐标覆盖持久化。
          setFloatRect({ x: origX, y: origY, w, h }, false);
          if (preview.autoCollapseSidebar) {
            useWorkbenchStore.getState().setSidebarCollapsed(true);
          }
          if (preview.zone === 'top') {
            void setPanelMode('fullscreen');
          } else {
            void setPanelMode('docked', preview.zone);
          }
          return;
        }
      }

      const latest = getLatestPrefs();
      setFloatRect(
        { x: latest.floatX ?? x, y: latest.floatY ?? y, w: latest.floatW, h: latest.floatH },
        true,
      );
    };

    const onCancel = () => cancelDrag();
    const onBlur = () => cancelDrag();
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape' && active) {
        ev.preventDefault();
        cancelDrag();
      }
    };

    dragCleanupRef.current = cancelDrag;
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', onBlur);
  };

  const startResize = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    onFocus?.();
    const startX = e.clientX;
    const startY = e.clientY;
    const origW = w;
    const origH = h;
    const onMove = (ev: MouseEvent) => {
      const nextW = Math.max(
        minSize.w,
        Math.min(origW + (ev.clientX - startX), window.innerWidth - x - 8),
      );
      const nextH = Math.max(
        minSize.h,
        Math.min(origH + (ev.clientY - startY), window.innerHeight - y - 8),
      );
      setFloatRect({ x, y, w: nextW, h: nextH }, false);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const latest = getLatestPrefs();
      setFloatRect(
        { x: latest.floatX ?? x, y: latest.floatY ?? y, w: latest.floatW, h: latest.floatH },
        true,
      );
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div
      data-preview-float-host={panelId}
      onMouseDown={() => onFocus?.()}
      style={{ left: x, top: y, width: w, height: h, zIndex }}
      className={cn(
        'fixed flex flex-col overflow-hidden rounded-[var(--r-lg)] border border-[var(--line-strong)] bg-[var(--paper)] shadow-[var(--shadow)]',
        prefs.pinned && 'ring-1 ring-[var(--p-action)]',
      )}
    >
      {panelId === 'studio' ? (
        <StudioPanel dragging={dragging} onHeaderPointerDown={startDrag} />
      ) : panelId === 'journal' ? (
        <JournalPanel dragging={dragging} onHeaderPointerDown={startDrag} onClose={onClose} />
      ) : panelId === 'muse' ? (
        <MusePanel dragging={dragging} onHeaderPointerDown={startDrag} onClose={onClose} />
      ) : (
        <AssistantPanel
          surface={surface}
          dragging={dragging}
          onHeaderPointerDown={startDrag}
          onClose={onClose}
        />
      )}
      <div
        onMouseDown={startResize}
        title="调整大小"
        className="absolute bottom-0 right-0 size-3.5 cursor-nwse-resize"
      />
    </div>
  );
}
