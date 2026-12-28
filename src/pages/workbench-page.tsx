import {
  AlertCircle,
  ArrowLeft,
  BookMarked,
  BookSearch,
  Check,
  Columns2,
  Compass,
  Copy,
  Download,
  FileText,
  Focus,
  History,
  Import,
  Loader2,
  Minus,
  NotebookPen,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  Type,
  Upload,
  X,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { AssistantPanel } from '@/components/assistant/assistant-panel';
import { ThemeSwitcher } from '@/components/layout/theme-switcher';
import { JournalPanel } from '@/components/journal/journal-panel';
import { MascotDock } from '@/components/mascot/mascot-dock';
import { MusePanel } from '@/components/muse/muse-panel';
import { PreviewFloatingPanelHost } from '@/components/panel/preview-floating-panel-host';
import {
  getPanelTabLabel,
  PanelDragGhost,
  StudioDockOverlay,
} from '@/components/studio/studio-dock-overlay';
import { StudioPanel } from '@/components/studio/studio-panel';
import { WorkbenchSyncIndicator } from '@/components/sync/sync-popover';
import { Button } from '@/components/ui/button';
import { EditorPane } from '@/components/workbench/editor-pane';
import { HistoryDrawer } from '@/components/workbench/history-drawer';
import { SplitView } from '@/components/workbench/split-view';
import { FindReplacePanel } from '@/components/workbench/find-replace-panel';
import { GlobalSearchModal } from '@/components/workbench/global-search-modal';
import { SettingsDrawer } from '@/components/workbench/settings-drawer';
import { TrashDrawer } from '@/components/workbench/trash-drawer';
import { TypographyDrawer } from '@/components/workbench/typography-drawer';
import { WordStatsPopover } from '@/components/workbench/word-stats-popover';
import { WorkbenchTree } from '@/components/workbench/workbench-tree';
import { countWords } from '@/editor/wordCount';
import { formatWordCount } from '@/lib/format';
import { cn } from '@/lib/utils';
import {
  broadcastPanelBookTree,
  closeMainWindow,
  isTauriRuntime,
  listenPanelDockPreview,
  minimizeMainWindow,
  reportPanelDockStage,
  setMainWindowDecorations,
  syncPanelWorkbenchContext,
} from '@/services/ipc';
import { toast, useAppStore, useSettingsStore, useUiStore } from '@/stores';
import { useAssistantStore } from '@/stores/assistant';
import { triggerManualSave, useDocumentSessionStore } from '@/stores/document-session';
import { useJournalStore } from '@/stores/journal';
import { useMuseStore } from '@/stores/muse';
import { openJournalDrawer } from '@/stores/right-drawer';
import { useStudioStore } from '@/stores/studio';
import { useWorkbenchStore } from '@/stores/workbench';
import type {
  BookStatus,
  BookSummary,
  PanelId,
  PanelWindowPrefs,
  StudioDockPreviewEvent,
} from '@/types/ipc';
import { BOOK_STATUS_LABELS } from '@/types/ipc';
import {
  formatShortcut,
  isAddAnnotationShortcut,
  isAddForeshadowShortcut,
  isAssistantShortcut,
  isFocusModeShortcut,
  isJournalShortcut,
  isMuseShortcut,
  isReplaceShortcut,
  isStudioShortcut,
} from '@/utils/shortcuts';
import {
  computeFloatingAnchorRect,
  resolveStudioDockZone,
  SIDEBAR_EXPANDED_EXTRA_WIDTH,
  STUDIO_DOCK_MIN_STAGE_WIDTH,
  type StudioDockPreview,
} from '@/utils/studioDock';
import { splitMinWidth } from '@/utils/writingSession';
import { formatForPublish } from '@/utils/publishFormat';

const PANEL_DOCK_MIN_WIDTH_PX: Record<PanelId, number> = {
  studio: 340,
  journal: 300,
  assistant: 320,
  muse: 300,
};

const PANEL_LABELS: Record<PanelId, string> = {
  studio: '设定',
  journal: '手账',
  assistant: '锦囊',
  muse: '问问缪斯',
};

/**
 * 作品写作工作台（M3 完整纯文本创作闭环）。
 *
 * 布局严格遵循《UI 设计 §4.3》：
 * - 顶部全局快捷栏（整书/全局级）：返回书架、作品名、全书检索、设定台、主题切换、正文排版、设置、导入章节；
 * - 左侧三段式目录树：草稿箱 / 卷→章 / 180 天回收站；
 * - 中央写作区：单章位置与轻量工具栏（查找、导出本章、复制本章）+ 独立标题栏 + Headless Tiptap 正文画布；
 * - 底部状态栏：独立保存状态机（已保存 / 待保存 / 保存中… / 保存异常）+ 云端同步指示 + 当前文档位置 + 本章字数明细。
 */
export function WorkbenchPage({ book }: { book: BookSummary }) {
  const sidebarCollapsed = useWorkbenchStore((state) => state.sidebarCollapsed);
  const setSidebarCollapsed = useWorkbenchStore((state) => state.setSidebarCollapsed);
  const tree = useWorkbenchStore((state) => state.tree);
  const activeDocId = useWorkbenchStore((state) => state.activeDocId);
  const addDoc = useWorkbenchStore((state) => state.addDoc);
  const requestCloseBook = useWorkbenchStore((state) => state.requestCloseBook);
  const openModal = useUiStore((state) => state.openModal);
  const setDrawer = useUiStore((state) => state.setDrawer);
  const drawer = useUiStore((state) => state.drawer);
  const openGlobalSearch = useUiStore((state) => state.openGlobalSearch);
  const openFindPanel = useUiStore((state) => state.openFindPanel);
  const splitOpen = useWorkbenchStore((state) => state.splitOpen);
  const focusMode = useWorkbenchStore((state) => state.focusMode);
  const toggleSplit = useWorkbenchStore((state) => state.toggleSplit);
  const enterFocusMode = useWorkbenchStore((state) => state.enterFocusMode);
  const workspacePath = useAppStore((state) => state.workspace?.workspacePath ?? null);
  const measureWidth = useSettingsStore((state) => state.typography.measureWidth);
  const studioOpen = useStudioStore((state) => state.open);
  const studioPrefs = useStudioStore((state) => state.prefs);
  const journalPrefs = useJournalStore((state) => state.prefs);
  const journalOpen = journalPrefs.open;
  const assistantPrefs = useAssistantStore((state) => state.prefs);
  const assistantOpen = assistantPrefs.open;
  const musePrefs = useMuseStore((state) => state.prefs);
  const museOpen = musePrefs.open;

  // 主窗单槽位互斥：同一时刻主窗口内仅停靠或独占 1 个面板；独立悬浮窗四者可同时共存。
  const activeMainPanel: PanelId | null = focusMode
    ? null
    : studioOpen && studioPrefs.mode !== 'floating'
      ? 'studio'
      : journalOpen && journalPrefs.mode !== 'floating'
        ? 'journal'
        : assistantOpen && assistantPrefs.mode !== 'floating'
          ? 'assistant'
          : museOpen && musePrefs.mode !== 'floating'
            ? 'muse'
            : null;

  const activeMainPrefs: PanelWindowPrefs | null =
    activeMainPanel === 'studio'
      ? studioPrefs
      : activeMainPanel === 'journal'
        ? journalPrefs
        : activeMainPanel === 'assistant'
          ? assistantPrefs
          : activeMainPanel === 'muse'
            ? musePrefs
            : null;

  const isMainFullscreen = activeMainPanel !== null && activeMainPrefs?.mode === 'fullscreen';
  const isMainDocked = activeMainPanel !== null && activeMainPrefs?.mode === 'docked';

  // selector 内 filter 每次都会返回新数组，必须做浅/深度无关的稳定取值：
  // 这里改为直接取原始列表，计数放到 useMemo 中计算，避免快照永不相等导致的无限重渲染。
  const journalAnnotations = useJournalStore(
    useShallow((state) => state.data?.annotations ?? []),
  );
  const journalPendingCount = useMemo(
    () => journalAnnotations.filter((a) => !a.resolved && a.type !== 'note').length,
    [journalAnnotations],
  );
  const [splitGuardMessage, setSplitGuardMessage] = useState<string | null>(null);
  const [panelResizing, setPanelResizing] = useState(false);
  const [remoteDockPreview, setRemoteDockPreview] = useState<StudioDockPreviewEvent | null>(null);
  const [localDockPreview, setLocalDockPreview] = useState<StudioDockPreviewEvent | null>(null);
  const [localDraggingPanel, setLocalDraggingPanel] = useState<PanelId | null>(null);
  const [ghostPos, setGhostPos] = useState<{ x: number; y: number } | null>(null);
  const [floatOrder, setFloatOrder] = useState<PanelId[]>(['studio', 'journal', 'assistant', 'muse']);
  const [dockPreviewPaneWidths, setDockPreviewPaneWidths] = useState<{
    leftPx: number;
    rightPx: number;
  } | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const editorPaneRef = useRef<HTMLDivElement | null>(null);
  const dockedPaneRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const suppressTopbarClickRef = useRef<PanelId | null>(null);

  const bringFloatToFront = useCallback((panelId: PanelId) => {
    setFloatOrder((prev) => [...prev.filter((id) => id !== panelId), panelId]);
  }, []);

  const getPanelPrefs = useCallback((panelId: PanelId): PanelWindowPrefs => {
    if (panelId === 'studio') return useStudioStore.getState().prefs;
    if (panelId === 'journal') return useJournalStore.getState().prefs;
    if (panelId === 'muse') return useMuseStore.getState().prefs;
    return useAssistantStore.getState().prefs;
  }, []);

  const setPanelMode = useCallback(
    async (
      panelId: PanelId,
      mode: 'floating' | 'docked' | 'fullscreen',
      options?: {
        dockSide?: 'left' | 'right';
        anchorAtCursor?: boolean;
        previewAnchor?: { x: number; y: number };
      },
    ) => {
      if (panelId === 'studio') {
        await useStudioStore.getState().setMode(mode, options);
      } else if (panelId === 'journal') {
        await useJournalStore.getState().setMode(mode, options);
      } else if (panelId === 'muse') {
        await useMuseStore.getState().setMode(mode, options);
      } else {
        await useAssistantStore.getState().setMode(mode, options);
      }
    },
    [],
  );

  const setPanelDockWidthPct = useCallback((panelId: PanelId, pct: number, persist: boolean) => {
    if (panelId === 'studio') useStudioStore.getState().setDockWidthPct(pct, persist);
    else if (panelId === 'journal') useJournalStore.getState().setDockWidthPct(pct, persist);
    else if (panelId === 'muse') useMuseStore.getState().setDockWidthPct(pct, persist);
    else useAssistantStore.getState().setDockWidthPct(pct, persist);
  }, []);

  const measureDockedPaneWidths = useCallback((): {
    leftPx: number;
    rightPx: number;
  } | null => {
    const wb = useWorkbenchStore.getState();
    if (wb.focusMode) return null;
    const s = useStudioStore.getState();
    const j = useJournalStore.getState();
    const a = useAssistantStore.getState();
    const m = useMuseStore.getState();
    const activePrefs =
      s.open && s.prefs.mode === 'docked'
        ? s.prefs
        : j.prefs.open && j.prefs.mode === 'docked'
          ? j.prefs
          : a.prefs.open && a.prefs.mode === 'docked'
            ? a.prefs
            : m.prefs.open && m.prefs.mode === 'docked'
              ? m.prefs
              : null;
    if (!activePrefs) return null;
    const editorW = editorPaneRef.current?.getBoundingClientRect().width ?? 0;
    const panelW = dockedPaneRef.current?.getBoundingClientRect().width ?? 0;
    if (editorW <= 0 || panelW <= 0) return null;
    return activePrefs.dockSide === 'left'
      ? { leftPx: panelW, rightPx: editorW }
      : { leftPx: editorW, rightPx: panelW };
  }, []);

  const commitPanelDockDrop = useCallback(
    (panelId: PanelId, finalPreview: StudioDockPreview, cursor?: { x: number; y: number }) => {
      if (finalPreview.zone) {
        if (finalPreview.blocked) {
          toast(finalPreview.reason ?? '窗口较窄，无法停靠分屏', 'info');
          return;
        }
        if (finalPreview.autoCollapseSidebar) {
          useWorkbenchStore.getState().setSidebarCollapsed(true);
        }
        if (finalPreview.zone === 'top') {
          void setPanelMode(panelId, 'fullscreen');
        } else {
          void setPanelMode(panelId, 'docked', { dockSide: finalPreview.zone });
        }
        return;
      }

      if (isTauriRuntime()) {
        void setPanelMode(panelId, 'floating', { anchorAtCursor: true });
      } else {
        const currentPrefs = getPanelPrefs(panelId);
        const pt = cursor ?? { x: window.innerWidth / 2, y: 120 };
        const previewAnchor = computeFloatingAnchorRect(
          pt,
          { width: window.innerWidth, height: window.innerHeight },
          { w: currentPrefs.floatW, h: currentPrefs.floatH },
        );
        bringFloatToFront(panelId);
        void setPanelMode(panelId, 'floating', { previewAnchor });
      }
    },
    [bringFloatToFront, getPanelPrefs, setPanelMode],
  );

  // 进入工作台时同步衔接书架页打开着的「锦囊」独立悬浮窗。
  useEffect(() => {
    void useAssistantStore.getState().syncFloatingOpenOnEnterWorkbench();
  }, []);

  // 主窗口切书/切章时实时同步上下文到全部已打开的独立悬浮窗。
  useEffect(() => {
    if (!workspacePath) return;
    void syncPanelWorkbenchContext({
      workspacePath,
      bookId: book.bookId,
      bookTitle: book.title,
      activeDocId,
    }).catch(() => {});
  }, [workspacePath, book.bookId, book.title, activeDocId]);

  // 目录树变动时同步给独立悬浮窗（手账批注章节名与伏笔足迹链实时更新）。
  useEffect(() => {
    void broadcastPanelBookTree(tree).catch(() => {});
  }, [tree]);

  // 专注模式会隐藏系统标题栏；离开工作台（返回书架、切库等）时必须兜底恢复，
  // 否则原生窗口将永久失去最小化/最大化/关闭三键。
  useEffect(() => {
    if (!isTauriRuntime()) return;
    return () => {
      void setMainWindowDecorations(true).catch(() => {});
    };
  }, []);

  // 桌面端：实时向 Rust 同步主写作舞台矩形，供跨窗拖拽独立悬浮窗进行热区命中判定。
  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (focusMode) {
      void reportPanelDockStage(null).catch(() => {});
      return;
    }
    const el = mainRef.current;
    if (!el) return;

    const pushStage = () => {
      const rect = el.getBoundingClientRect();
      void reportPanelDockStage({
        x: rect.left,
        y: rect.top,
        width: rect.width,
        height: rect.height,
        sidebarCollapsed,
      }).catch(() => {});
    };

    pushStage();
    const observer = new ResizeObserver(pushStage);
    observer.observe(el);
    window.addEventListener('resize', pushStage);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', pushStage);
      void reportPanelDockStage(null).catch(() => {});
    };
  }, [focusMode, sidebarCollapsed]);

  // 桌面端：监听跨窗拖拽发来的主舞台停靠预览事件。
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenPanelDockPreview((payload) => {
      if (useWorkbenchStore.getState().focusMode) {
        setRemoteDockPreview(null);
        setDockPreviewPaneWidths(null);
        return;
      }
      if (payload.zone) {
        setDockPreviewPaneWidths(measureDockedPaneWidths());
        setRemoteDockPreview(payload);
      } else {
        setRemoteDockPreview(null);
        setDockPreviewPaneWidths(null);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      unlisten?.();
    };
  }, [measureDockedPaneWidths]);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
    };
  }, []);

  // 主窗口内面板拖拽（支持三面板的停靠/独占顶栏拖出，也支持直接按住顶栏入口按钮拖入分屏或弹出悬浮窗）。
  const beginMainPanelDrag = useCallback(
    (
      event: React.PointerEvent<HTMLElement>,
      panelId: PanelId,
      source: 'docked' | 'topbar',
    ) => {
      if (event.button !== 0) return;
      if (useWorkbenchStore.getState().focusMode) return;
      dragCleanupRef.current?.();

      const handleEl = event.currentTarget;
      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      let active = false;
      let finished = false;

      const evalPreview = (clientX: number, clientY: number) =>
        evaluateStageDockPreview(mainRef.current, clientX, clientY);

      const cleanup = () => {
        window.removeEventListener('pointermove', onPointerMove, true);
        window.removeEventListener('pointerup', onPointerUp, true);
        window.removeEventListener('pointercancel', onPointerCancel, true);
        window.removeEventListener('keydown', onKeyDown, true);
        window.removeEventListener('blur', onBlur);
        if (handleEl.hasPointerCapture(pointerId)) {
          try {
            handleEl.releasePointerCapture(pointerId);
          } catch {
            // 忽略已释放指针
          }
        }
        if (dragCleanupRef.current === cancelDrag) {
          dragCleanupRef.current = null;
        }
      };

      const resetVisual = () => {
        setLocalDraggingPanel(null);
        setGhostPos(null);
        setLocalDockPreview(null);
        setDockPreviewPaneWidths(null);
      };

      const cancelDrag = () => {
        if (finished) return;
        finished = true;
        cleanup();
        resetVisual();
      };

      const onPointerMove = (ev: PointerEvent) => {
        if (finished) return;
        if (!active) {
          if (Math.hypot(ev.clientX - startX, ev.clientY - startY) < 8) return;
          active = true;
          if (source === 'topbar') {
            suppressTopbarClickRef.current = panelId;
          }
          setLocalDraggingPanel(panelId);
          setDockPreviewPaneWidths(measureDockedPaneWidths());
          try {
            handleEl.setPointerCapture(pointerId);
          } catch {
            // 忽略捕获失败
          }
        }
        setGhostPos({ x: ev.clientX, y: ev.clientY });
        const preview = evalPreview(ev.clientX, ev.clientY);
        setLocalDockPreview(preview.zone ? { ...preview, panelId } : null);
      };

      const onPointerUp = (ev: PointerEvent) => {
        if (finished) return;
        finished = true;
        cleanup();
        if (!active) return;

        const finalPreview = evalPreview(ev.clientX, ev.clientY);
        resetVisual();
        commitPanelDockDrop(panelId, finalPreview, { x: ev.clientX, y: ev.clientY });
      };

      const onPointerCancel = () => cancelDrag();
      const onBlur = () => cancelDrag();
      const onKeyDown = (ev: KeyboardEvent) => {
        if (ev.key === 'Escape' && active) {
          ev.preventDefault();
          cancelDrag();
        }
      };

      dragCleanupRef.current = cancelDrag;
      window.addEventListener('pointermove', onPointerMove, true);
      window.addEventListener('pointerup', onPointerUp, true);
      window.addEventListener('pointercancel', onPointerCancel, true);
      window.addEventListener('keydown', onKeyDown, true);
      window.addEventListener('blur', onBlur);
    },
    [commitPanelDockDrop, measureDockedPaneWidths],
  );

  const activeDockPreview = focusMode ? null : (localDockPreview ?? remoteDockPreview);
  const previewPanelId: PanelId =
    localDraggingPanel ?? remoteDockPreview?.panelId ?? activeMainPanel ?? 'studio';
  const previewDockWidthPct =
    previewPanelId === 'studio'
      ? studioPrefs.dockWidthPct
      : previewPanelId === 'journal'
        ? journalPrefs.dockWidthPct
        : previewPanelId === 'muse'
          ? musePrefs.dockWidthPct
          : assistantPrefs.dockWidthPct;

  /** 统一开关各面板（停靠态窄窗自动折叠左侧目录，仍不足时提示或以悬浮态打开）。 */
  const tryTogglePanel = useCallback(
    async (panelId: PanelId) => {
      const wb = useWorkbenchStore.getState();
      if (wb.focusMode) return;

      const isCurrentlyOpen =
        panelId === 'studio'
          ? useStudioStore.getState().open
          : panelId === 'journal'
            ? useJournalStore.getState().prefs.open
            : panelId === 'muse'
              ? useMuseStore.getState().prefs.open
              : useAssistantStore.getState().prefs.open;

      if (isCurrentlyOpen) {
        if (panelId === 'studio') await useStudioStore.getState().setOpen(false);
        else if (panelId === 'journal') await useJournalStore.getState().setOpen(false, true);
        else if (panelId === 'muse') await useMuseStore.getState().setOpen(false, true);
        else await useAssistantStore.getState().setOpen(false, true);
        return;
      }

      const prefs = getPanelPrefs(panelId);
      if (prefs.mode === 'docked') {
        const stageW = mainRef.current?.getBoundingClientRect().width ?? window.innerWidth;
        if (stageW < STUDIO_DOCK_MIN_STAGE_WIDTH) {
          if (!wb.sidebarCollapsed && stageW + SIDEBAR_EXPANDED_EXTRA_WIDTH >= STUDIO_DOCK_MIN_STAGE_WIDTH) {
            wb.setSidebarCollapsed(true);
            toast('窗口空间紧凑，已自动收起左侧目录树', 'info');
          } else {
            toast(`窗口较窄，无法停靠分屏，已改用悬浮窗打开${PANEL_LABELS[panelId]}`, 'info');
            bringFloatToFront(panelId);
            await setPanelMode(panelId, 'floating');
            return;
          }
        }
      } else if (prefs.mode === 'floating') {
        bringFloatToFront(panelId);
      }

      if (panelId === 'studio') await useStudioStore.getState().setOpen(true);
      else if (panelId === 'journal') await useJournalStore.getState().setOpen(true, true);
      else if (panelId === 'muse') await useMuseStore.getState().setOpen(true, true);
      else await useAssistantStore.getState().setOpen(true, true);
    },
    [bringFloatToFront, getPanelPrefs, setPanelMode],
  );

  const tryTogglePanelRef = useRef(tryTogglePanel);
  tryTogglePanelRef.current = tryTogglePanel;

  /** 是否满足双栏最小可用宽度（窄窗口先折叠目录，仍不足则明确拒绝）。 */
  const tryToggleSplit = async () => {
    if (splitOpen) {
      await toggleSplit();
      return;
    }
    const width = typeof window === 'undefined' ? 1440 : window.innerWidth;
    const minWidth = splitMinWidth(measureWidth, { sidebarVisible: !sidebarCollapsed });
    if (width < minWidth) {
      if (!sidebarCollapsed) {
        setSidebarCollapsed(true);
        const retryWidth = width;
        if (retryWidth >= splitMinWidth(measureWidth, { sidebarVisible: false })) {
          setSplitGuardMessage(null);
          await toggleSplit();
          return;
        }
      }
      setSplitGuardMessage('窗口较窄，先折叠左侧目录或拓宽窗口后再开启双栏');
      return;
    }
    setSplitGuardMessage(null);
    await toggleSplit();
  };

  // 工作台全局快捷键捕获栈与窗口失焦刷盘。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const ui = useUiStore.getState();

      if (event.key === 'Escape') {
        // 若存在已展开的 Radix 浮层（如模型下拉框、协议菜单），优先交由 Radix 收起该浮层，
        // 避免 window 捕获阶段直接关闭外层模态弹窗。
        if (document.querySelector('[data-radix-popper-content-wrapper] [data-state="open"]')) {
          return;
        }
        if (ui.closeTopOverlay()) {
          event.preventDefault();
          const editor = useDocumentSessionStore.getState().activeEditor;
          if (editor && !editor.isDestroyed && useUiStore.getState().modal.type === 'none') {
            editor.commands.focus();
          }
          return;
        }
        // 浮层全部关闭后，Esc 退出专注模式（UI 设计 §4.5）。
        if (useWorkbenchStore.getState().focusMode) {
          event.preventDefault();
          useWorkbenchStore.getState().exitFocusMode();
        }
        return;
      }

      // 有模态确认弹窗遮挡时，拦截所有底层快捷键。
      if (ui.modal.type !== 'none') return;

      // 专注模式开关：F11 或 macOS Ctrl + Cmd + F。
      if (isFocusModeShortcut(event)) {
        event.preventDefault();
        useWorkbenchStore.getState().toggleFocusMode();
        return;
      }

      const modifier = event.ctrlKey || event.metaKey;
      if (!modifier) return;

      // 设定台一键唤起/收起：Ctrl/Cmd + Shift + D（专注模式下禁用，保持纯正沉浸）。
      if (isStudioShortcut(event)) {
        event.preventDefault();
        if (!useWorkbenchStore.getState().focusMode) {
          void tryTogglePanelRef.current('studio');
        }
        return;
      }

      // 手账一键唤起/收起：Ctrl/Cmd + Shift + J（专注模式下禁用）。
      if (isJournalShortcut(event)) {
        event.preventDefault();
        if (!useWorkbenchStore.getState().focusMode) {
          void tryTogglePanelRef.current('journal');
        }
        return;
      }

      // 锦囊一键唤起/收起：Ctrl/Cmd + Shift + A（专注模式下禁用）。
      if (isAssistantShortcut(event)) {
        event.preventDefault();
        if (!useWorkbenchStore.getState().focusMode) {
          void tryTogglePanelRef.current('assistant');
        }
        return;
      }

      // 问问缪斯一键唤起/收起：Ctrl/Cmd + Shift + M（专注模式下禁用）。
      if (isMuseShortcut(event)) {
        event.preventDefault();
        if (!useWorkbenchStore.getState().focusMode) {
          void tryTogglePanelRef.current('muse');
        }
        return;
      }

      // 快捷键添加批注（Ctrl/Cmd + Alt + M）或埋为伏笔（Ctrl/Cmd + Alt + F / Ctrl+Option+F）
      if (isAddAnnotationShortcut(event)) {
        event.preventDefault();
        if (!useWorkbenchStore.getState().focusMode && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('mewse:journal-shortcut', { detail: 'annotation' }));
        }
        return;
      }
      if (isAddForeshadowShortcut(event)) {
        event.preventDefault();
        if (!useWorkbenchStore.getState().focusMode && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('mewse:journal-shortcut', { detail: 'foreshadow' }));
        }
        return;
      }

      // 双栏对照：Ctrl/Cmd + `\`。
      if (event.key === '\\' || event.code === 'Backslash') {
        event.preventDefault();
        void tryToggleSplitRef.current();
        return;
      }

      const key = event.key.toLowerCase();
      if (isReplaceShortcut(event)) {
        event.preventDefault();
        if (useWorkbenchStore.getState().activeDocId) {
          ui.openFindPanel(true);
        }
      } else if (event.shiftKey && key === 'f') {
        event.preventDefault();
        ui.openGlobalSearch();
      } else if (key === 's') {
        event.preventDefault();
        void triggerManualSave();
      } else if (key === 'f' && !event.altKey) {
        event.preventDefault();
        if (useWorkbenchStore.getState().activeDocId) {
          ui.openFindPanel(false);
        }
      }
    };

    const flushOnBlur = () => {
      const docId = useDocumentSessionStore.getState().activeDocId;
      if (!docId) return;
      const session = useDocumentSessionStore.getState().sessions[docId];
      if (session?.saveState === 'dirty') {
        void useDocumentSessionStore.getState().saveNow(docId);
      }
    };

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        flushOnBlur();
      }
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('blur', flushOnBlur);
    document.addEventListener('visibilitychange', onVisibilityChange);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('blur', flushOnBlur);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, []);

  // 快捷键闭包引用最新版的双栏切换逻辑（避免把函数塞进依赖导致重复绑定）。
  const tryToggleSplitRef = useRef(tryToggleSplit);
  tryToggleSplitRef.current = tryToggleSplit;

  const handleBack = async () => {
    const ok = await requestCloseBook(false);
    if (ok) {
      useAppStore.getState().enterLibrary();
    }
  };

  const activeLocation = (() => {
    if (!tree || !activeDocId) return null;
    const draft = tree.drafts.find((doc) => doc.docId === activeDocId);
    if (draft) {
      return {
        doc: draft,
        parentLabel: '草稿箱',
        orderLabel: `草稿 ${String(draft.order).padStart(3, '0')}`,
      };
    }
    for (const volume of tree.volumes) {
      const chapter = volume.chapters.find((doc) => doc.docId === activeDocId);
      if (chapter) {
        return {
          doc: chapter,
          parentLabel: volume.title,
          orderLabel: `第 ${chapter.order} 章`,
        };
      }
    }
    return null;
  })();

  const handleCopyChapter = async () => {
    if (!activeDocId) return;
    const session = useDocumentSessionStore.getState().sessions[activeDocId];
    if (!session) return;
    const preset = useSettingsStore.getState().publishPreset;
    const text = formatForPublish(session.title, session.content, preset);
    const copiedWords = countWords(text);

    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
      } else {
        fallbackCopy(text);
      }
      toast(`已按发布格式复制，共 ${formatWordCount(copiedWords)} 字`, 'success');
    } catch {
      fallbackCopy(text);
      toast(`已按发布格式复制，共 ${formatWordCount(copiedWords)} 字`, 'success');
    }

    const pendingBlocking = useJournalStore
      .getState()
      .getChapterPendingBlockingAnnotations(activeDocId);
    if (pendingBlocking.length > 0) {
      toast(
        `提醒：本章尚有 ${pendingBlocking.length} 条未处理的「待修 / 待查」批注`,
        'warning',
        {
          label: '去查看',
          onClick: () => {
            const j = useJournalStore.getState();
            j.setAnnScope('chapter');
            j.setActiveTab('annotations');
            openJournalDrawer();
          },
        },
      );
    }
  };

  const handleOpenExport = () => {
    if (!activeDocId) return;
    const session = useDocumentSessionStore.getState().sessions[activeDocId];
    if (!session) return;
    openModal({
      type: 'export-chapter',
      docId: session.docId,
      title: session.title,
      content: session.content,
    });
  };

  return (
    <div
      onContextMenu={(e) => {
        e.preventDefault();
      }}
      className="flex h-dvh flex-col overflow-hidden bg-[var(--paper)]"
      data-focus-mode={focusMode ? 'true' : 'false'}
    >
      {focusMode ? (
        <FocusTopBar onExit={() => useWorkbenchStore.getState().exitFocusMode()} />
      ) : (
      <header className="flex h-14 shrink-0 items-center gap-3 border-b border-[var(--line)] bg-[var(--topbar)] px-4">
        <button
          type="button"
          onClick={() => void handleBack()}
          className="flex h-8 items-center gap-1.5 rounded-md px-2 text-[13px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          <ArrowLeft className="size-4" aria-hidden />
          书架
        </button>
        <div className="h-4 w-px bg-[var(--line)]" aria-hidden />
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="truncate font-serif text-[16px] text-[var(--ink)]">{book.title}</span>
          <StatusTag status={tree?.status ?? book.status} />
        </div>

        <div className="ml-auto flex items-center gap-1">
          <button
            type="button"
            onClick={() =>
              openModal({
                type: 'import-preview',
                sourcePath: '',
                mode: 'chapters',
                bookId: book.bookId,
              })
            }
            title="导入章节"
            aria-label="导入章节"
            className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <Upload className="size-4" aria-hidden />
          </button>

          <button
            type="button"
            onClick={openGlobalSearch}
            title={`全书检索（${formatShortcut('globalSearch')}）`}
            aria-label="全书检索"
            className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <BookSearch className="size-4" aria-hidden />
          </button>

          <button
            type="button"
            onClick={() => void tryToggleSplit()}
            title={`分屏对照（${formatShortcut('split')}）`}
            aria-label="分屏对照"
            aria-pressed={splitOpen}
            className={cn(
              'flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]',
              splitOpen && 'bg-[var(--hover)] text-[var(--ink)]',
            )}
          >
            <Columns2 className="size-4" aria-hidden />
          </button>

          <span className="mx-1 h-3.5 w-px bg-[var(--line)]" aria-hidden />

          {/* V2 三大统一辅助面板入口（均支持单击开关，或直接按住拖入左/右分屏、顶部独占与弹出独立悬浮窗） */}
          <button
            type="button"
            onPointerDown={(e) => beginMainPanelDrag(e, 'studio', 'topbar')}
            onClick={() => {
              if (suppressTopbarClickRef.current === 'studio') {
                suppressTopbarClickRef.current = null;
                return;
              }
              void tryTogglePanel('studio');
            }}
            title={`设定（${formatShortcut('studio')}）`}
            aria-label="设定"
            aria-pressed={studioOpen}
            className={cn(
              'flex size-8 items-center justify-center rounded-md border transition-colors',
              studioOpen
                ? 'border-[var(--line-strong)] bg-[var(--tag-bg)] text-[var(--tag-ink)]'
                : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
            )}
          >
            <Compass className="size-4" aria-hidden />
          </button>

          <button
            type="button"
            onPointerDown={(e) => beginMainPanelDrag(e, 'journal', 'topbar')}
            onClick={() => {
              if (suppressTopbarClickRef.current === 'journal') {
                suppressTopbarClickRef.current = null;
                return;
              }
              void tryTogglePanel('journal');
            }}
            title={`手账（${formatShortcut('journal')}）`}
            aria-label="手账"
            aria-pressed={journalOpen}
            className={cn(
              'relative flex size-8 items-center justify-center rounded-md border transition-colors',
              journalOpen
                ? 'border-[var(--line-strong)] bg-[var(--tag-bg)] text-[var(--tag-ink)]'
                : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
            )}
          >
            <NotebookPen className="size-4" aria-hidden />
            {journalPendingCount > 0 ? (
              <span
                aria-label="有未处理的待修或待查批注"
                className="absolute right-1 top-1 size-1.5 rounded-full bg-[var(--p-action)]"
              />
            ) : null}
          </button>

          <button
            type="button"
            data-assistant-trigger="true"
            onPointerDown={(e) => beginMainPanelDrag(e, 'assistant', 'topbar')}
            onClick={() => {
              if (suppressTopbarClickRef.current === 'assistant') {
                suppressTopbarClickRef.current = null;
                return;
              }
              void tryTogglePanel('assistant');
            }}
            title={`锦囊（${formatShortcut('assistant')}）`}
            aria-label="锦囊"
            aria-pressed={assistantOpen}
            className={cn(
              'flex size-8 items-center justify-center rounded-md border transition-colors',
              assistantOpen
                ? 'border-[var(--line-strong)] bg-[var(--tag-bg)] text-[var(--tag-ink)]'
                : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
            )}
          >
            <BookMarked className="size-4" aria-hidden />
          </button>

          <span className="mx-1 h-3.5 w-px bg-[var(--line)]" aria-hidden />

          <ThemeSwitcher />

          <button
            type="button"
            onClick={() => setDrawer(drawer === 'typography' ? 'none' : 'typography')}
            title="正文排版"
            aria-label="正文排版"
            aria-expanded={drawer === 'typography'}
            className={cn(
              'flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]',
              drawer === 'typography' && 'bg-[var(--hover)] text-[var(--ink)]',
            )}
          >
            <Type className="size-4" aria-hidden />
          </button>

          <button
            type="button"
            onClick={() => setDrawer(drawer === 'settings' ? 'none' : 'settings')}
            title="设置"
            aria-label="设置"
            aria-expanded={drawer === 'settings'}
            className={cn(
              'flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]',
              drawer === 'settings' && 'bg-[var(--hover)] text-[var(--ink)]',
            )}
          >
            <Settings className="size-4" aria-hidden />
          </button>
        </div>
      </header>
      )}

      {splitGuardMessage ? (
        <div
          role="status"
          className="flex shrink-0 items-center justify-center gap-2 border-b border-[var(--line)] bg-[var(--tag-bg)] px-4 py-1.5 text-[12px] text-[var(--tag-ink)]"
        >
          {splitGuardMessage}
          <button
            type="button"
            onClick={() => setSplitGuardMessage(null)}
            className="rounded px-1 text-[11px] underline decoration-dotted underline-offset-2"
          >
            知道了
          </button>
        </div>
      ) : null}

      <div className="flex min-h-0 flex-1">
        {focusMode ? null : (
          <aside
            aria-label="作品目录"
            data-collapsed={sidebarCollapsed ? 'true' : 'false'}
            className={cn(
              'mewse-sidebar-shell relative shrink-0 overflow-hidden border-r border-[var(--line)]',
              sidebarCollapsed ? 'w-11 bg-[var(--paper)]' : 'w-[248px] bg-[var(--sidebar)]',
            )}
          >
            <div
              aria-hidden={sidebarCollapsed}
              inert={sidebarCollapsed || undefined}
              className={cn(
                'mewse-sidebar-content h-full w-[248px]',
                sidebarCollapsed
                  ? 'pointer-events-none -translate-x-5 opacity-0'
                  : 'translate-x-0 opacity-100',
              )}
            >
              <WorkbenchTree />
            </div>

            <button
              type="button"
              onClick={() => setSidebarCollapsed(false)}
              title="展开作品目录"
              aria-label="展开作品目录"
              aria-hidden={!sidebarCollapsed}
              tabIndex={sidebarCollapsed ? 0 : -1}
              className={cn(
                'absolute inset-0 flex items-start justify-center pt-4 text-[var(--muted)] transition-[opacity,background-color,color] duration-150 hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                sidebarCollapsed ? 'opacity-100' : 'pointer-events-none opacity-0',
              )}
            >
              <PanelLeftOpen className="size-4" aria-hidden />
            </button>
          </aside>
        )}

        <main
          ref={mainRef}
          className="mewse-ambient-paper relative flex min-w-0 flex-1 flex-col bg-[var(--paper)]"
        >
          {isMainFullscreen && activeMainPanel ? (
            activeMainPanel === 'studio' ? (
              <StudioPanel
                dragging={localDraggingPanel === 'studio'}
                onHeaderPointerDown={(e) => beginMainPanelDrag(e, 'studio', 'docked')}
              />
            ) : activeMainPanel === 'journal' ? (
              <JournalPanel
                dragging={localDraggingPanel === 'journal'}
                onHeaderPointerDown={(e) => beginMainPanelDrag(e, 'journal', 'docked')}
              />
            ) : activeMainPanel === 'muse' ? (
              <MusePanel
                dragging={localDraggingPanel === 'muse'}
                onHeaderPointerDown={(e) => beginMainPanelDrag(e, 'muse', 'docked')}
              />
            ) : (
              <AssistantPanel
                dragging={localDraggingPanel === 'assistant'}
                onHeaderPointerDown={(e) => beginMainPanelDrag(e, 'assistant', 'docked')}
              />
            )
          ) : (
            <div
              ref={stageRef}
              className={cn(
                'flex min-h-0 flex-1',
                isMainDocked && activeMainPrefs?.dockSide === 'left'
                  ? 'flex-row-reverse'
                  : 'flex-row',
              )}
            >
              <div
                ref={editorPaneRef}
                className="relative flex min-h-0 min-w-[300px] flex-1 flex-col"
              >
                {!tree ? (
                  <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--muted)]">
                    正在打开作品…
                  </div>
                ) : !activeLocation ? (
                  <div className="flex flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
                    <p className="m-0 text-[14px] text-[var(--ink)]">这部作品还没有可打开的章节</p>
                    <Button
                      variant="primary"
                      onClick={() => void addDoc('volume', tree.volumes[0]?.volumeId ?? null, '第一章')}
                      disabled={tree.volumes.length === 0}
                    >
                      <Plus className="size-4" aria-hidden />
                      写第一章
                    </Button>
                  </div>
                ) : (
                  <div className="flex min-h-0 flex-1 flex-col">
                    {/* 单章级顶部章节栏（专注模式下完整隐藏，避免与顶部浮动胶囊重叠） */}
                    {!focusMode ? (
                      <div className="group/chapterbar flex h-11 shrink-0 items-center justify-between px-6 sm:px-8">
                        {splitOpen && !isMainDocked ? (
                          <span className="inline-flex items-center gap-1.5 text-[12px] text-[var(--muted)]/85">
                            <Columns2 className="size-3.5 opacity-75" aria-hidden />
                            双栏对照
                          </span>
                        ) : (
                          <span className="truncate text-[12px] text-[var(--muted)]">
                            {activeLocation.parentLabel}
                            <span className="px-1.5 opacity-60">/</span>
                            {activeLocation.orderLabel}
                          </span>
                        )}

                        <div
                          className={cn(
                            'flex items-center gap-1 opacity-55 transition-opacity duration-150',
                            'group-hover/chapterbar:opacity-100 focus-within:opacity-100',
                            drawer === 'history' && 'opacity-100',
                          )}
                        >
                          <button
                            type="button"
                            onClick={() => openFindPanel(false)}
                            title={`本章查找与替换（${formatShortcut('find')}）`}
                            aria-label="本章查找"
                            className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                          >
                            <Search className="size-3.5" aria-hidden />
                          </button>

                          <button
                            type="button"
                            onClick={() => setDrawer(drawer === 'history' ? 'none' : 'history')}
                            title="历史快照"
                            aria-label="历史快照"
                            aria-expanded={drawer === 'history'}
                            className={cn(
                              'flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                              drawer === 'history' && 'bg-[var(--hover)] text-[var(--ink)]',
                            )}
                          >
                            <History className="size-3.5" aria-hidden />
                          </button>

                          <button
                            type="button"
                            onClick={() => (focusMode ? useWorkbenchStore.getState().exitFocusMode() : enterFocusMode())}
                            title={`专注模式（${formatShortcut('focus')}，Esc 退出）`}
                            aria-label="专注模式"
                            aria-pressed={focusMode}
                            className={cn(
                              'flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                              focusMode && 'bg-[var(--hover)] text-[var(--ink)]',
                            )}
                          >
                            <Focus className="size-3.5" aria-hidden />
                          </button>

                          <span className="mx-1 h-3.5 w-px bg-[var(--line)]" aria-hidden />

                          <button
                            type="button"
                            onClick={handleOpenExport}
                            title="导出本章"
                            aria-label="导出本章"
                            className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                          >
                            <Download className="size-3.5" aria-hidden />
                          </button>

                          <button
                            type="button"
                            onClick={() => void handleCopyChapter()}
                            title="复制本章（按当前发布预设）"
                            aria-label="复制本章"
                            className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                          >
                            <Copy className="size-3.5" aria-hidden />
                          </button>
                        </div>
                      </div>
                    ) : null}

                    {splitOpen && !isMainDocked ? (
                      <SplitView />
                    ) : (
                      <EditorPane
                        docId={activeLocation.doc.docId}
                        orderLabel={activeLocation.orderLabel}
                        pane="main"
                        pairedSameDoc={false}
                      />
                    )}
                  </div>
                )}
                <MascotDock
                  containerRef={editorPaneRef}
                  focusMode={focusMode}
                  onOpenMuse={() => void tryTogglePanel('muse')}
                  onOpenModelSettings={() => openModal({ type: 'llm-settings' })}
                />
              </div>

              {/* 主窗单槽位停靠分屏态（设定台 / 手账 / 锦囊 / 问问缪斯共享同一 1px 发丝可拖拽分隔条） */}
              {isMainDocked && activeMainPanel && activeMainPrefs ? (
                <>
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label={`调节${PANEL_LABELS[activeMainPanel]}分屏宽度`}
                    data-panel-dock-resizer={activeMainPanel}
                    onMouseDown={(e) => {
                      e.preventDefault();
                      const container = stageRef.current;
                      if (!container) return;
                      const panelId = activeMainPanel;
                      const dockSide = activeMainPrefs.dockSide;
                      setPanelResizing(true);
                      const rect = container.getBoundingClientRect();
                      const onMove = (ev: MouseEvent) => {
                        const rawPct =
                          dockSide === 'right'
                            ? ((rect.right - ev.clientX) / rect.width) * 100
                            : ((ev.clientX - rect.left) / rect.width) * 100;
                        setPanelDockWidthPct(panelId, rawPct, false);
                      };
                      const onUp = () => {
                        setPanelResizing(false);
                        window.removeEventListener('mousemove', onMove);
                        window.removeEventListener('mouseup', onUp);
                        const latestPct = getPanelPrefs(panelId).dockWidthPct;
                        setPanelDockWidthPct(panelId, latestPct, true);
                      };
                      window.addEventListener('mousemove', onMove);
                      window.addEventListener('mouseup', onUp);
                    }}
                    className="group relative flex w-[9px] shrink-0 cursor-col-resize items-center justify-center bg-transparent"
                  >
                    <span
                      aria-hidden
                      className={cn(
                        'pointer-events-none h-full w-px transition-colors duration-150',
                        panelResizing
                          ? 'bg-[var(--p-action)]'
                          : 'bg-[var(--line)] group-hover:bg-[var(--p-action)]',
                      )}
                    />
                    <span
                      aria-hidden
                      className={cn(
                        'pointer-events-none absolute h-7 w-[3px] rounded-full bg-[var(--p-action)] transition-opacity duration-150',
                        panelResizing ? 'opacity-100' : 'opacity-0 group-hover:opacity-85',
                      )}
                    />
                  </div>
                  <div
                    ref={dockedPaneRef}
                    className="flex min-h-0 flex-col"
                    style={{
                      minWidth: `${PANEL_DOCK_MIN_WIDTH_PX[activeMainPanel]}px`,
                      flexBasis: `${activeMainPrefs.dockWidthPct}%`,
                      flexGrow: 0,
                      flexShrink: 1,
                    }}
                  >
                    {activeMainPanel === 'studio' ? (
                      <StudioPanel
                        dragging={localDraggingPanel === 'studio'}
                        onHeaderPointerDown={(e) => beginMainPanelDrag(e, 'studio', 'docked')}
                      />
                    ) : activeMainPanel === 'journal' ? (
                      <JournalPanel
                        dragging={localDraggingPanel === 'journal'}
                        onHeaderPointerDown={(e) => beginMainPanelDrag(e, 'journal', 'docked')}
                      />
                    ) : activeMainPanel === 'muse' ? (
                      <MusePanel
                        dragging={localDraggingPanel === 'muse'}
                        onHeaderPointerDown={(e) => beginMainPanelDrag(e, 'muse', 'docked')}
                      />
                    ) : (
                      <AssistantPanel
                        dragging={localDraggingPanel === 'assistant'}
                        onHeaderPointerDown={(e) => beginMainPanelDrag(e, 'assistant', 'docked')}
                      />
                    )}
                  </div>
                </>
              ) : null}
            </div>
          )}

          <StudioDockOverlay
            preview={activeDockPreview}
            dockWidthPct={previewDockWidthPct}
            paneWidths={activeDockPreview?.zone ? dockPreviewPaneWidths : null}
          />

          {localDraggingPanel && ghostPos ? (
            <PanelDragGhost
              panelId={localDraggingPanel}
              x={ghostPos.x}
              y={ghostPos.y}
              tabLabel={getPanelTabLabel(
                localDraggingPanel,
                localDraggingPanel === 'studio'
                  ? studioPrefs.activeTab
                  : localDraggingPanel === 'journal'
                    ? journalPrefs.activeTab
                    : localDraggingPanel === 'muse'
                      ? 'chat'
                      : assistantPrefs.activeTab,
              )}
            />
          ) : null}

          {/* 浏览器预览模式下的多面板页内悬浮窗宿主（桌面端使用原生独立 WebviewWindow） */}
          {!isTauriRuntime() && !focusMode
            ? floatOrder.map((pid, idx) => {
                const isFloatingOpen =
                  pid === 'studio'
                    ? studioOpen && studioPrefs.mode === 'floating'
                    : pid === 'journal'
                      ? journalOpen && journalPrefs.mode === 'floating'
                      : pid === 'muse'
                        ? museOpen && musePrefs.mode === 'floating'
                        : assistantOpen && assistantPrefs.mode === 'floating';
                if (!isFloatingOpen) return null;
                return (
                  <PreviewFloatingPanelHost
                    key={pid}
                    panelId={pid}
                    mainRef={mainRef}
                    zIndex={40 + idx}
                    onFocus={() => bringFloatToFront(pid)}
                    onDockPreviewChange={setLocalDockPreview}
                  />
                );
              })
            : null}
        </main>
      </div>

      {focusMode ? null : (
        <footer className="flex h-9 shrink-0 items-center justify-between border-t border-[var(--line)] bg-[var(--topbar)] px-4 text-[12px] text-[var(--muted)]">
          <div className="flex min-w-0 flex-1 items-center gap-3">
            <SaveStatusIndicator />
            <span className="h-3 w-px bg-[var(--line)]" aria-hidden />
            <WorkbenchSyncIndicator />
            <span className="h-3 w-px bg-[var(--line)]" aria-hidden />
            {/* 当前文档位置：与顶栏面包屑、编辑区位置标签同源（activeLocation），避免二次推导。 */}
            <span
              className="hidden min-w-0 items-center gap-1.5 sm:flex"
              title={activeLocation ? `${activeLocation.parentLabel} / ${activeLocation.orderLabel}` : undefined}
            >
              <FileText className="size-3.5 shrink-0" aria-hidden />
              {activeLocation ? (
                <span className="truncate">
                  {activeLocation.parentLabel}
                  <span className="px-1.5 opacity-60">/</span>
                  {activeLocation.orderLabel}
                </span>
              ) : (
                <span>未打开文档</span>
              )}
            </span>
          </div>

          <WordStatsPopover />
        </footer>
      )}

      <TrashDrawer />
      <TypographyDrawer />
      <SettingsDrawer />
      <HistoryDrawer />
      <FindReplacePanel />
      <GlobalSearchModal />
    </div>
  );
}

/** 底部状态栏独立保存状态指示器（已保存 / 待保存 / 保存中… / 保存异常）。 */
function SaveStatusIndicator() {
  const activeDocId = useWorkbenchStore((state) => state.activeDocId);
  const session = useDocumentSessionStore((state) =>
    activeDocId ? state.sessions[activeDocId] : undefined,
  );

  if (!activeDocId || !session) {
    return (
      <span className="flex items-center gap-1.5 text-[var(--muted)]">
        <Check className="size-3.5 text-[var(--sync-ok)]" aria-hidden />
        <span>已就绪</span>
      </span>
    );
  }

  if (session.saveState === 'error') {
    return (
      <button
        type="button"
        onClick={() => void triggerManualSave()}
        title={`${session.saveError ?? '写入失败'}（点击重试保存）`}
        className="flex items-center gap-1.5 rounded px-1.5 py-0.5 text-[var(--danger)] transition-colors hover:bg-[var(--hover)]"
      >
        <AlertCircle className="size-3.5 shrink-0" aria-hidden />
        <span>保存异常 · 点击重试</span>
      </button>
    );
  }

  if (session.saveState === 'saving') {
    return (
      <span className="flex items-center gap-1.5 text-[var(--muted)]" aria-live="polite">
        <Loader2 className="size-3.5 animate-spin text-[var(--p-action)]" aria-hidden />
        <span>保存中…</span>
      </span>
    );
  }

  if (session.saveState === 'dirty') {
    return (
      <button
        type="button"
        onClick={() => void triggerManualSave()}
        title="有未落盘改动，即将自动保存（点击立即保存）"
        className="flex items-center gap-1.5 rounded px-1 py-0.5 text-[var(--sync-warn)] transition-colors hover:bg-[var(--hover)]"
      >
        <span className="size-1.5 rounded-full bg-[var(--sync-warn)]" aria-hidden />
        <span>待保存</span>
      </button>
    );
  }

  return (
    <span className="flex items-center gap-1.5 text-[var(--muted)]" aria-live="polite">
      <Check className="size-3.5 text-[var(--sync-ok)]" aria-hidden />
      <span>已保存</span>
    </span>
  );
}

function StatusTag({ status }: { status: BookStatus }) {
  return (
    <span
      className={cn(
        'shrink-0 rounded px-1.5 py-0.5 text-[11px]',
        status === 'serializing' && 'bg-[var(--tag-bg)] text-[var(--tag-ink)]',
        status === 'completed' && 'bg-[var(--tag-done-bg)] text-[var(--tag-done-ink)]',
        status === 'paused' && 'bg-[var(--hover)] text-[var(--muted)]',
      )}
    >
      {BOOK_STATUS_LABELS[status]}
    </span>
  );
}

function fallbackCopy(text: string): void {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  document.body.appendChild(textarea);
  textarea.select();
  document.execCommand('copy');
  textarea.remove();
}

/** 工作台空态：直接提示导入已有作品。 */
export function WorkbenchImportHint({ onImport }: { onImport: () => void }) {
  return (
    <div className="flex flex-col items-center gap-3 py-16 text-center">
      <Import className="size-5 text-[var(--muted)]" aria-hidden />
      <p className="m-0 text-[13px] text-[var(--muted)]">把已有的 `.txt` 稿件导入进来试试</p>
      <Button variant="secondary" onClick={onImport}>
        导入作品
      </Button>
    </div>
  );
}

/**
 * 专注模式顶部悬浮胶囊：鼠标移至顶部热区或键盘聚焦时平滑淡入，
 * 平时完全隐匿不打扰沉浸写作（UI 设计 §4.5）。
 *
 * 专注模式的语义是「只剩写作」，因此这里刻意不提供查找、历史、导出、
 * 复制等章节级操作——它们仍可在退出专注后的普通顶栏与章节栏使用，
 * 塞进专注胶囊只会与沉浸意图冲突。仅保留退出入口，以及因隐藏系统原生
 * 标题栏而必须补偿的最小化/关闭窗口控制。
 */
function FocusTopBar({ onExit }: { onExit: () => void }) {
  return (
    <div
      data-tauri-drag-region
      className="group/focusbar fixed inset-x-0 top-0 z-30 flex h-14 items-center justify-center px-4"
    >
      <div className="mewse-focus-capsule pointer-events-none flex -translate-y-1 items-center gap-1 rounded-full border border-[var(--line)] px-2 py-1 opacity-0 shadow-[var(--shadow-card)] transition-[opacity,transform] duration-200 group-hover/focusbar:pointer-events-auto group-hover/focusbar:translate-y-0 group-hover/focusbar:opacity-100 focus-within:pointer-events-auto focus-within:translate-y-0 focus-within:opacity-100">
        <button
          type="button"
          onClick={onExit}
          className="flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          退出专注
          <kbd className="rounded bg-[var(--hover)] px-1 text-[10px] text-[var(--muted)]">Esc</kbd>
        </button>

        {/* 专注模式隐藏了原生标题栏，此处补偿最小化与关闭入口 */}
        <span className="mx-0.5 h-3.5 w-px bg-[var(--line)]" aria-hidden />

        <button
          type="button"
          onClick={() => void minimizeMainWindow().catch(() => {})}
          title="最小化窗口"
          aria-label="最小化窗口"
          className="flex size-7 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          <Minus className="size-3.5" aria-hidden />
        </button>

        <button
          type="button"
          onClick={() => void closeMainWindow().catch(() => {})}
          title="关闭窗口"
          aria-label="关闭窗口"
          className="flex size-7 items-center justify-center rounded-full text-[var(--muted)] transition-colors"
          onMouseEnter={(e) => {
            e.currentTarget.style.backgroundColor = 'var(--hover)';
            e.currentTarget.style.color = 'var(--danger)';
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.backgroundColor = '';
            e.currentTarget.style.color = '';
          }}
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>
    </div>
  );
}

function evaluateStageDockPreview(
  mainEl: HTMLElement | null,
  clientX: number,
  clientY: number,
): StudioDockPreview {
  const stageRect = mainEl?.getBoundingClientRect() ?? null;
  const collapsed = useWorkbenchStore.getState().sidebarCollapsed;
  const viewport =
    typeof window !== 'undefined'
      ? { left: 0, top: 0, width: window.innerWidth, height: window.innerHeight }
      : null;
  return resolveStudioDockZone(
    { x: clientX, y: clientY },
    stageRect
      ? {
          left: stageRect.left,
          top: stageRect.top,
          width: stageRect.width,
          height: stageRect.height,
        }
      : null,
    { sidebarCollapsed: collapsed, viewport },
  );
}
