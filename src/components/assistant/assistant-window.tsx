import { BookMarked, BookOpenText, GripVertical, Sparkles, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { AssistantConfirmModal } from '@/components/assistant/assistant-confirm-modal';
import { DictionaryTab } from '@/components/assistant/dictionary-tab';
import { PocketTab } from '@/components/assistant/pocket-tab';
import { cn } from '@/lib/utils';
import { useAssistantStore } from '@/stores/assistant';
import type { AssistantTab } from '@/types/ipc';

/**
 * 可扩展页签注册表：当前呈现「锦囊」与「描法词典」，
 * 预留未来新增本地 Embedding「据意查词」（`semantic`）的统一扩展位。
 */
const ASSISTANT_TABS: Array<{
  id: AssistantTab;
  label: string;
  icon: typeof Sparkles;
}> = [
  { id: 'pocket', label: '锦囊', icon: Sparkles },
  { id: 'dictionary', label: '描法词典', icon: BookOpenText },
];

/**
 * 统一「写作辅助」页内非遮罩可拖拽/可缩放悬浮窗（V2-S3-FR-1.1 ~ FR-1.3）：
 * - 无全屏遮罩，在工作台打开时可自由点击背后编辑器写稿，并与「设定台」「手账」顺畅共存；
 * - 书架页默认居中打开，工作台记忆坐标与宽高；
 * - 遵守 `F11` 专注模式退避边界（仅由宿主隐匿而不篡改持久化开关）。
 */
export function AssistantWindow({
  surface,
  focusMode = false,
}: {
  surface: 'library' | 'workbench';
  focusMode?: boolean;
}) {
  const prefs = useAssistantStore((s) => s.prefs);
  const libraryOpen = useAssistantStore((s) => s.libraryOpen);
  const saveState = useAssistantStore((s) => s.saveState);
  const saveError = useAssistantStore((s) => s.saveError);
  const confirmState = useAssistantStore((s) => s.confirmState);
  const setLibraryOpen = useAssistantStore((s) => s.setLibraryOpen);
  const setWorkbenchOpen = useAssistantStore((s) => s.setWorkbenchOpen);
  const setActiveTab = useAssistantStore((s) => s.setActiveTab);
  const setFloatRect = useAssistantStore((s) => s.setFloatRect);

  const isOpen = surface === 'library' ? libraryOpen : prefs.open && !focusMode;
  const [dragging, setDragging] = useState(false);
  const [viewport, setViewport] = useState(() => ({
    w: typeof window !== 'undefined' ? window.innerWidth : 1360,
    h: typeof window !== 'undefined' ? window.innerHeight : 860,
  }));
  const [libraryRect, setLibraryRect] = useState<{
    x: number | null;
    y: number | null;
    w: number;
    h: number;
  }>({ x: null, y: null, w: 820, h: 600 });

  const containerRef = useRef<HTMLElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    const onResize = () => {
      setViewport({ w: window.innerWidth, h: window.innerHeight });
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      dragCleanupRef.current?.();
    };
  }, []);

  const closeWindow = () => {
    if (surface === 'library') {
      setLibraryOpen(false);
    } else {
      setWorkbenchOpen(false, true);
    }
  };

  // Esc 交互：书架页直接关闭；工作台仅当焦点落在辅助窗内且无二次确认弹窗时关闭，避免误关旁置参考窗。
  useEffect(() => {
    if (!isOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || confirmState) return;
      if (surface === 'library') {
        event.preventDefault();
        setLibraryOpen(false);
        return;
      }
      const activeEl = document.activeElement;
      if (activeEl && containerRef.current?.contains(activeEl)) {
        event.preventDefault();
        event.stopPropagation();
        setWorkbenchOpen(false, true);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [isOpen, surface, confirmState, setLibraryOpen, setWorkbenchOpen]);

  const rect = useMemo(() => {
    const vw = viewport.w;
    const vh = viewport.h;
    const rawW = surface === 'library' ? libraryRect.w : prefs.floatW;
    const rawH = surface === 'library' ? libraryRect.h : prefs.floatH;
    const w = Math.max(Math.min(480, vw - 24), Math.min(rawW, vw - 24));
    const h = Math.max(Math.min(380, vh - 24), Math.min(rawH, vh - 24));
    const minY = surface === 'workbench' ? 60 : 16;
    const maxY = Math.max(minY, vh - h - (surface === 'workbench' ? 40 : 16));
    const rawX = surface === 'library' ? libraryRect.x : prefs.floatX;
    const rawY = surface === 'library' ? libraryRect.y : prefs.floatY;
    const defaultX = surface === 'workbench' ? vw - w - 28 : Math.round((vw - w) / 2);
    const defaultY = surface === 'workbench' ? vh - h - 52 : Math.round((vh - h) / 2);
    const x = Math.max(12, Math.min(rawX ?? defaultX, vw - w - 12));
    const y = Math.max(minY, Math.min(rawY ?? defaultY, maxY));
    return { x, y, w, h };
  }, [viewport, surface, libraryRect, prefs.floatX, prefs.floatY, prefs.floatW, prefs.floatH]);

  if (!isOpen) return null;

  const updateRect = (
    next: { x: number | null; y: number | null; w: number; h: number },
    persist: boolean,
  ) => {
    if (surface === 'library') {
      setLibraryRect(next);
    } else {
      setFloatRect(next, persist);
    }
  };

  const startDrag = (e: React.PointerEvent<HTMLElement>) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button, input, [role="tab"]')) return;
    dragCleanupRef.current?.();
    const headerEl = e.currentTarget;
    const pointerId = e.pointerId;
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { ...rect };
    let active = false;
    let finished = false;

    const cleanup = () => {
      window.removeEventListener('pointermove', onMove, true);
      window.removeEventListener('pointerup', onUp, true);
      window.removeEventListener('pointercancel', onCancel, true);
      if (headerEl.hasPointerCapture(pointerId)) {
        try {
          headerEl.releasePointerCapture(pointerId);
        } catch {
          // ignore
        }
      }
      if (dragCleanupRef.current === cancel) dragCleanupRef.current = null;
    };

    const cancel = () => {
      if (finished) return;
      finished = true;
      cleanup();
      setDragging(false);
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
          // ignore
        }
      }
      const nextX = Math.max(8, Math.min(orig.x + (ev.clientX - startX), window.innerWidth - orig.w - 8));
      const nextY = Math.max(8, Math.min(orig.y + (ev.clientY - startY), window.innerHeight - orig.h - 8));
      updateRect({ x: nextX, y: nextY, w: orig.w, h: orig.h }, false);
    };

    const onUp = (ev: PointerEvent) => {
      if (finished) return;
      finished = true;
      cleanup();
      setDragging(false);
      if (!active) return;
      const nextX = Math.max(8, Math.min(orig.x + (ev.clientX - startX), window.innerWidth - orig.w - 8));
      const nextY = Math.max(8, Math.min(orig.y + (ev.clientY - startY), window.innerHeight - orig.h - 8));
      updateRect({ x: nextX, y: nextY, w: orig.w, h: orig.h }, true);
    };

    const onCancel = () => cancel();
    dragCleanupRef.current = cancel;
    window.addEventListener('pointermove', onMove, true);
    window.addEventListener('pointerup', onUp, true);
    window.addEventListener('pointercancel', onCancel, true);
  };

  const startResize = (e: React.MouseEvent<HTMLDivElement>) => {
    e.preventDefault();
    e.stopPropagation();
    const startX = e.clientX;
    const startY = e.clientY;
    const orig = { ...rect };
    const onMove = (ev: MouseEvent) => {
      const nextW = Math.max(
        Math.min(480, window.innerWidth - orig.x - 8),
        Math.min(orig.w + (ev.clientX - startX), window.innerWidth - orig.x - 8),
      );
      const nextH = Math.max(
        Math.min(380, window.innerHeight - orig.y - 8),
        Math.min(orig.h + (ev.clientY - startY), window.innerHeight - orig.y - 8),
      );
      updateRect({ x: orig.x, y: orig.y, w: nextW, h: nextH }, false);
    };
    const onUp = (ev: MouseEvent) => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const nextW = Math.max(
        Math.min(480, window.innerWidth - orig.x - 8),
        Math.min(orig.w + (ev.clientX - startX), window.innerWidth - orig.x - 8),
      );
      const nextH = Math.max(
        Math.min(380, window.innerHeight - orig.y - 8),
        Math.min(orig.h + (ev.clientY - startY), window.innerHeight - orig.y - 8),
      );
      updateRect({ x: orig.x, y: orig.y, w: nextW, h: nextH }, true);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <>
      <section
        ref={containerRef}
        role="dialog"
        aria-modal="false"
        aria-label="写作辅助"
        data-assistant-window="true"
        data-surface={surface}
        style={{ left: rect.x, top: rect.y, width: rect.w, height: rect.h }}
        className={cn(
          'mewse-assistant-shell fixed z-[35] flex flex-col overflow-hidden rounded-[var(--r-lg)] border border-[var(--line-strong)] bg-[var(--paper)] text-[var(--ink)] shadow-[var(--shadow)]',
          dragging && 'select-none opacity-95',
        )}
      >
        {/* 极简可拖拽标题栏 */}
        <header
          data-assistant-drag-handle="true"
          onPointerDown={startDrag}
          className="group/assistant-header flex h-11 shrink-0 cursor-grab select-none items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--topbar)] px-3 active:cursor-grabbing"
        >
          <div className="flex min-w-0 flex-1 items-center gap-2">
            <div className="flex shrink-0 items-center gap-1.5 text-[13px] font-medium text-[var(--ink)]">
              <GripVertical
                className="size-3.5 shrink-0 text-[var(--muted)]/55 transition-colors group-hover/assistant-header:text-[var(--muted)]"
                aria-hidden
              />
              <BookMarked className="size-4 text-[var(--p-action)]" aria-hidden />
              <span className="mewse-assistant-brand-text">写作辅助</span>
            </div>

            <nav
              role="tablist"
              aria-label="写作辅助模块"
              className="flex min-w-0 items-center gap-0.5 rounded-[var(--r-sm)] bg-[var(--hover)] p-0.5"
            >
              {ASSISTANT_TABS.map((tab) => {
                const Icon = tab.icon;
                const active = prefs.activeTab === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    data-assistant-tab={tab.id}
                    onClick={() => setActiveTab(tab.id)}
                    className={cn(
                      'flex h-7 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-[4px] px-2.5 text-[12.5px] transition-colors',
                      active
                        ? 'bg-[var(--card)] font-medium text-[var(--ink)] shadow-xs'
                        : 'text-[var(--muted)] hover:text-[var(--ink)]',
                    )}
                  >
                    <Icon className="size-3.5 shrink-0" aria-hidden />
                    <span>{tab.label}</span>
                  </button>
                );
              })}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-1.5">
            {saveState === 'error' ? (
              <span
                title={saveError ?? '保存失败'}
                className="flex items-center gap-1 text-[11px] text-[var(--danger)]"
              >
                <span className="size-1.5 rounded-full bg-[var(--danger)]" aria-hidden />
                <span className="mewse-assistant-save-text">保存异常</span>
              </span>
            ) : (
              <span
                title={saveState === 'saving' ? '正在保存…' : '已保存'}
                className="flex items-center gap-1.5 text-[11px] text-[var(--muted)]"
              >
                <span
                  aria-hidden
                  className={cn(
                    'size-1.5 rounded-full',
                    saveState === 'saving' ? 'bg-[var(--sync-warn)]' : 'bg-[var(--sync-ok)]',
                  )}
                />
                <span className="mewse-assistant-save-text">
                  {saveState === 'saving' ? '保存中…' : '已保存'}
                </span>
              </span>
            )}

            <span className="mx-0.5 h-3.5 w-px bg-[var(--line)]" aria-hidden />

            <button
              type="button"
              onClick={closeWindow}
              title="关闭写作辅助"
              aria-label="关闭写作辅助"
              className="flex size-7 items-center justify-center rounded-[var(--r-sm)] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </div>
        </header>

        {/* 双页签主体 */}
        <div className="flex min-h-0 flex-1 flex-col" role="tabpanel">
          {prefs.activeTab === 'pocket' ? <PocketTab /> : <DictionaryTab />}
        </div>

        {/* 右下角尺寸调节手柄 */}
        <div
          onMouseDown={startResize}
          title="调整大小"
          className="absolute bottom-0 right-0 size-3.5 cursor-nwse-resize"
        />
      </section>

      <AssistantConfirmModal />
    </>
  );
}
