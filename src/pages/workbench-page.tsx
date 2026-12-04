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
  NotebookPen,
  PanelLeftOpen,
  Plus,
  Search,
  Settings,
  Type,
  Upload,
} from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { AssistantPanel } from '@/components/assistant/assistant-panel';
import { ThemeSwitcher } from '@/components/layout/theme-switcher';
import { JournalPanel } from '@/components/journal/journal-panel';
import { StudioDockOverlay, StudioDragGhost } from '@/components/studio/studio-dock-overlay';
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
  isTauriRuntime,
  listenStudioDockPreview,
  reportStudioDockStage,
} from '@/services/ipc';
import { toast, useAppStore, useSettingsStore, useUiStore } from '@/stores';
import { useAssistantStore } from '@/stores/assistant';
import { triggerManualSave, useDocumentSessionStore } from '@/stores/document-session';
import { useJournalStore } from '@/stores/journal';
import { openAssistantDrawer, openJournalDrawer } from '@/stores/right-drawer';
import { useStudioStore } from '@/stores/studio';
import { useWorkbenchStore } from '@/stores/workbench';
import type { BookStatus, BookSummary, StudioDockPreviewEvent } from '@/types/ipc';
import { BOOK_STATUS_LABELS } from '@/types/ipc';
import {
  ASSISTANT_MAX_WIDTH,
  ASSISTANT_MIN_WIDTH,
  evaluateJournalSpace,
  JOURNAL_MAX_WIDTH,
  JOURNAL_MIN_WIDTH,
} from '@/utils/journalLayout';
import {
  formatShortcut,
  isAddAnnotationShortcut,
  isAddForeshadowShortcut,
  isAssistantShortcut,
  isFocusModeShortcut,
  isJournalShortcut,
  isReplaceShortcut,
  isStudioShortcut,
} from '@/utils/shortcuts';
import {
  computeFloatingAnchorRect,
  resolveStudioDockZone,
  type StudioDockPreview,
} from '@/utils/studioDock';
import { splitMinWidth } from '@/utils/writingSession';
import { formatForPublish } from '@/utils/publishFormat';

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
  const measureWidth = useSettingsStore((state) => state.typography.measureWidth);
  const studioOpen = useStudioStore((state) => state.open);
  const studioPrefs = useStudioStore((state) => state.prefs);
  const toggleStudioOpen = useStudioStore((state) => state.toggleOpen);
  const setStudioMode = useStudioStore((state) => state.setMode);
  const setStudioDockWidthPct = useStudioStore((state) => state.setDockWidthPct);
  const journalPrefs = useJournalStore((state) => state.prefs);
  const journalOpen = journalPrefs.open;
  const setJournalOpen = useJournalStore((state) => state.setOpen);
  const setJournalWidth = useJournalStore((state) => state.setWidth);
  const assistantPrefs = useAssistantStore((state) => state.prefs);
  const assistantOpen = assistantPrefs.open;
  const setAssistantOpen = useAssistantStore((state) => state.setWorkbenchOpen);
  const setAssistantWidth = useAssistantStore((state) => state.setWidth);
  const activeRightDrawer: 'none' | 'journal' | 'assistant' = focusMode
    ? 'none'
    : journalOpen
      ? 'journal'
      : assistantOpen
        ? 'assistant'
        : 'none';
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
  const [journalNarrowNotice, setJournalNarrowNotice] = useState<string | null>(null);
  const [studioResizing, setStudioResizing] = useState(false);
  const [journalResizing, setJournalResizing] = useState(false);
  const [remoteDockPreview, setRemoteDockPreview] = useState<StudioDockPreviewEvent | null>(null);
  const [localDockPreview, setLocalDockPreview] = useState<StudioDockPreviewEvent | null>(null);
  const [localDragging, setLocalDragging] = useState(false);
  const [ghostPos, setGhostPos] = useState<{ x: number; y: number } | null>(null);
  const [dockPreviewPaneWidths, setDockPreviewPaneWidths] = useState<{
    leftPx: number;
    rightPx: number;
  } | null>(null);
  const mainRef = useRef<HTMLElement | null>(null);
  const stageRef = useRef<HTMLDivElement | null>(null);
  const editorPaneRef = useRef<HTMLDivElement | null>(null);
  const studioPaneRef = useRef<HTMLDivElement | null>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const suppressTopbarClickRef = useRef(false);

  const measureDockedPaneWidths = useCallback((): {
    leftPx: number;
    rightPx: number;
  } | null => {
    const state = useWorkbenchStore.getState();
    const studioState = useStudioStore.getState();
    if (state.focusMode || !studioState.open || studioState.prefs.mode !== 'docked') {
      return null;
    }
    const editorW = editorPaneRef.current?.getBoundingClientRect().width ?? 0;
    const studioW = studioPaneRef.current?.getBoundingClientRect().width ?? 0;
    if (editorW <= 0 || studioW <= 0) return null;
    return studioState.prefs.dockSide === 'left'
      ? { leftPx: studioW, rightPx: editorW }
      : { leftPx: editorW, rightPx: studioW };
  }, []);

  const commitStudioDockDrop = useCallback(
    (finalPreview: StudioDockPreview, cursor?: { x: number; y: number }) => {
      if (finalPreview.zone) {
        if (finalPreview.blocked) {
          toast(finalPreview.reason ?? '窗口较窄，无法停靠分屏', 'info');
          return;
        }
        if (finalPreview.autoCollapseSidebar) {
          useWorkbenchStore.getState().setSidebarCollapsed(true);
        }
        if (finalPreview.zone === 'top') {
          void setStudioMode('fullscreen');
        } else {
          void setStudioMode('docked', { dockSide: finalPreview.zone });
        }
        return;
      }

      if (isTauriRuntime()) {
        void setStudioMode('floating', { anchorAtCursor: true });
      } else {
        const currentPrefs = useStudioStore.getState().prefs;
        const pt = cursor ?? { x: window.innerWidth / 2, y: 120 };
        const previewAnchor = computeFloatingAnchorRect(
          pt,
          { width: window.innerWidth, height: window.innerHeight },
          { w: currentPrefs.floatW, h: currentPrefs.floatH },
        );
        void setStudioMode('floating', { previewAnchor });
      }
    },
    [setStudioMode],
  );

  // 桌面端：实时向 Rust 同步主写作舞台矩形，供跨窗拖拽独立设定台进行热区命中判定。
  useEffect(() => {
    if (!isTauriRuntime()) return;
    if (focusMode) {
      void reportStudioDockStage(null).catch(() => {});
      return;
    }
    const el = mainRef.current;
    if (!el) return;

    const pushStage = () => {
      const rect = el.getBoundingClientRect();
      void reportStudioDockStage({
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
      void reportStudioDockStage(null).catch(() => {});
    };
  }, [focusMode, sidebarCollapsed]);

  // 桌面端：监听跨窗拖拽发来的主舞台停靠预览事件。
  useEffect(() => {
    if (!isTauriRuntime()) return;
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenStudioDockPreview((payload) => {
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

  // 主窗口内设定台拖拽（既支持从停靠/独占顶栏拖出，也支持初始未分屏时直接按住顶栏「设定台」按钮拖入左右分屏）。
  const beginMainStudioDrag = useCallback(
    (event: React.PointerEvent<HTMLElement>, source: 'docked' | 'topbar') => {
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
        setLocalDragging(false);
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
            suppressTopbarClickRef.current = true;
          }
          setLocalDragging(true);
          setDockPreviewPaneWidths(measureDockedPaneWidths());
          try {
            handleEl.setPointerCapture(pointerId);
          } catch {
            // 忽略捕获失败
          }
        }
        setGhostPos({ x: ev.clientX, y: ev.clientY });
        const preview = evalPreview(ev.clientX, ev.clientY);
        setLocalDockPreview(preview.zone ? preview : null);
      };

      const onPointerUp = (ev: PointerEvent) => {
        if (finished) return;
        finished = true;
        cleanup();
        if (!active) return;

        const finalPreview = evalPreview(ev.clientX, ev.clientY);
        resetVisual();
        commitStudioDockDrop(finalPreview, { x: ev.clientX, y: ev.clientY });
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
    [commitStudioDockDrop, measureDockedPaneWidths],
  );

  const startDockedStudioDrag = useCallback(
    (event: React.PointerEvent<HTMLElement>) => beginMainStudioDrag(event, 'docked'),
    [beginMainStudioDrag],
  );

  const startTopbarStudioDrag = useCallback(
    (event: React.PointerEvent<HTMLElement>) => beginMainStudioDrag(event, 'topbar'),
    [beginMainStudioDrag],
  );

  const activeDockPreview = focusMode ? null : (localDockPreview ?? remoteDockPreview);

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

  const tryToggleJournal = useCallback(() => {
    const wb = useWorkbenchStore.getState();
    if (wb.focusMode) return;
    const jState = useJournalStore.getState();
    if (jState.prefs.open) {
      setJournalOpen(false);
      setJournalNarrowNotice(null);
      return;
    }
    const sState = useStudioStore.getState();
    const vw = typeof window === 'undefined' ? 1440 : window.innerWidth;
    const evalRes = evaluateJournalSpace({
      viewportWidth: vw,
      sidebarCollapsed: wb.sidebarCollapsed,
      journalWidth: jState.prefs.width,
      studioDocked: sState.open && sState.prefs.mode === 'docked',
      studioDockWidthPct: sState.prefs.dockWidthPct,
      splitOpen: wb.splitOpen,
      drawerLabel: '手账',
      minWidth: JOURNAL_MIN_WIDTH,
      maxWidth: JOURNAL_MAX_WIDTH,
    });
    if (evalRes.blocked) {
      toast(evalRes.reason ?? '窗口较窄，无法展开手账', 'info');
      return;
    }
    if (evalRes.autoCollapseSidebar && !wb.sidebarCollapsed) {
      wb.setSidebarCollapsed(true);
      toast('窗口空间紧凑，已自动收起左侧目录树', 'info');
    }
    setJournalNarrowNotice(null);
    openJournalDrawer();
  }, [setJournalOpen]);

  const tryToggleJournalRef = useRef(tryToggleJournal);
  tryToggleJournalRef.current = tryToggleJournal;

  const tryToggleAssistant = useCallback(() => {
    const wb = useWorkbenchStore.getState();
    if (wb.focusMode) return;
    const aState = useAssistantStore.getState();
    const jState = useJournalStore.getState();
    if (aState.prefs.open && !jState.prefs.open) {
      setAssistantOpen(false, true);
      setJournalNarrowNotice(null);
      return;
    }
    const sState = useStudioStore.getState();
    const vw = typeof window === 'undefined' ? 1440 : window.innerWidth;
    const evalRes = evaluateJournalSpace({
      viewportWidth: vw,
      sidebarCollapsed: wb.sidebarCollapsed,
      journalWidth: aState.prefs.width,
      studioDocked: sState.open && sState.prefs.mode === 'docked',
      studioDockWidthPct: sState.prefs.dockWidthPct,
      splitOpen: wb.splitOpen,
      drawerLabel: '写作辅助',
      minWidth: ASSISTANT_MIN_WIDTH,
      maxWidth: ASSISTANT_MAX_WIDTH,
    });
    if (evalRes.blocked) {
      toast(evalRes.reason ?? '窗口较窄，无法展开写作辅助', 'info');
      return;
    }
    if (evalRes.autoCollapseSidebar && !wb.sidebarCollapsed) {
      wb.setSidebarCollapsed(true);
      toast('窗口空间紧凑，已自动收起左侧目录树', 'info');
    }
    setJournalNarrowNotice(null);
    openAssistantDrawer();
  }, [setAssistantOpen]);

  const tryToggleAssistantRef = useRef(tryToggleAssistant);
  tryToggleAssistantRef.current = tryToggleAssistant;

  // 监测窗口尺寸与分屏变化，保护右侧抽屉展开时不挤压主写作区低于可读宽度。
  useEffect(() => {
    const checkSpace = () => {
      if (activeRightDrawer === 'none') {
        setJournalNarrowNotice(null);
        return;
      }
      const vw = typeof window === 'undefined' ? 1440 : window.innerWidth;
      const isJournal = activeRightDrawer === 'journal';
      const evalRes = evaluateJournalSpace({
        viewportWidth: vw,
        sidebarCollapsed,
        journalWidth: isJournal ? journalPrefs.width : assistantPrefs.width,
        studioDocked: studioOpen && studioPrefs.mode === 'docked',
        studioDockWidthPct: studioPrefs.dockWidthPct,
        splitOpen,
        drawerLabel: isJournal ? '手账' : '写作辅助',
        minWidth: isJournal ? JOURNAL_MIN_WIDTH : ASSISTANT_MIN_WIDTH,
        maxWidth: isJournal ? JOURNAL_MAX_WIDTH : ASSISTANT_MAX_WIDTH,
      });
      if (evalRes.autoCollapseSidebar && !sidebarCollapsed) {
        useWorkbenchStore.getState().setSidebarCollapsed(true);
      }
      if (evalRes.blocked) {
        setJournalNarrowNotice('当前主写作区较窄，建议收起一侧面板或将设定台切为悬浮窗。');
      } else {
        setJournalNarrowNotice(null);
      }
    };
    checkSpace();
    window.addEventListener('resize', checkSpace);
    return () => window.removeEventListener('resize', checkSpace);
  }, [
    activeRightDrawer,
    journalPrefs.width,
    assistantPrefs.width,
    sidebarCollapsed,
    studioOpen,
    studioPrefs.mode,
    studioPrefs.dockWidthPct,
    splitOpen,
  ]);

  // 工作台全局快捷键捕获栈与窗口失焦刷盘。
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const ui = useUiStore.getState();

      if (event.key === 'Escape') {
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
          void useStudioStore.getState().toggleOpen();
        }
        return;
      }

      // 手账一键唤起/收起：Ctrl/Cmd + Shift + J（专注模式下禁用）。
      if (isJournalShortcut(event)) {
        event.preventDefault();
        if (!useWorkbenchStore.getState().focusMode) {
          tryToggleJournalRef.current();
        }
        return;
      }

      // 写作辅助一键唤起/收起：Ctrl/Cmd + Shift + A（专注模式下禁用）。
      if (isAssistantShortcut(event)) {
        event.preventDefault();
        if (!useWorkbenchStore.getState().focusMode) {
          tryToggleAssistantRef.current();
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
        <FocusTopBar
          hasActiveDoc={Boolean(activeLocation)}
          historyOpen={drawer === 'history'}
          onFind={() => openFindPanel(false)}
          onToggleHistory={() => setDrawer(drawer === 'history' ? 'none' : 'history')}
          onExport={handleOpenExport}
          onCopy={() => void handleCopyChapter()}
          onExit={() => useWorkbenchStore.getState().exitFocusMode()}
        />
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

          {/* V2 阶段一唯一顶栏总入口：设定台（支持点击开关或直接按住拖入左/右分屏与独占画布） */}
          <button
            type="button"
            onPointerDown={startTopbarStudioDrag}
            onClick={() => {
              if (suppressTopbarClickRef.current) {
                suppressTopbarClickRef.current = false;
                return;
              }
              void toggleStudioOpen();
            }}
            title={`设定台（${formatShortcut('studio')}）`}
            aria-label="设定台"
            aria-pressed={studioOpen}
            className={cn(
              'flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[12.5px] font-medium transition-colors',
              studioOpen
                ? 'border-[var(--line-strong)] bg-[var(--tag-bg)] text-[var(--tag-ink)]'
                : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
            )}
          >
            <Compass className="size-3.5" aria-hidden />
            <span>设定台</span>
          </button>

          {/* V2 阶段二唯一顶栏总入口：手账（含未解决待修/待查轻量状态点，严格排除脂批） */}
          <button
            type="button"
            onClick={() => tryToggleJournal()}
            title={`手账（${formatShortcut('journal')}）`}
            aria-label="手账"
            aria-pressed={activeRightDrawer === 'journal'}
            className={cn(
              'relative flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[12.5px] font-medium transition-colors',
              activeRightDrawer === 'journal'
                ? 'border-[var(--line-strong)] bg-[var(--tag-bg)] text-[var(--tag-ink)]'
                : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
            )}
          >
            <NotebookPen className="size-3.5" aria-hidden />
            <span>手账</span>
            {journalPendingCount > 0 ? (
              <span
                aria-label="有未处理的待修或待查批注"
                className="size-1.5 rounded-full bg-[var(--p-action)]"
              />
            ) : null}
          </button>

          {/* V2 阶段三统一总入口：写作辅助（锦囊与描法词典，与手账共享右侧抽屉槽位） */}
          <button
            type="button"
            data-assistant-trigger="true"
            onClick={() => tryToggleAssistant()}
            title={`写作辅助（${formatShortcut('assistant')}）`}
            aria-label="写作辅助"
            aria-pressed={activeRightDrawer === 'assistant'}
            className={cn(
              'flex h-8 items-center gap-1.5 rounded-md border px-2.5 text-[12.5px] font-medium transition-colors',
              activeRightDrawer === 'assistant'
                ? 'border-[var(--line-strong)] bg-[var(--tag-bg)] text-[var(--tag-ink)]'
                : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
            )}
          >
            <BookMarked className="size-3.5" aria-hidden />
            <span>写作辅助</span>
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

      {journalNarrowNotice && !focusMode ? (
        <div
          role="status"
          className="flex shrink-0 items-center justify-center gap-2 border-b border-[var(--line)] bg-[var(--warn-bg)] px-4 py-1.5 text-[12px] text-[var(--warn-ink)]"
        >
          {journalNarrowNotice}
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
          {!focusMode && studioOpen && studioPrefs.mode === 'fullscreen' ? (
            <StudioPanel dragging={localDragging} onHeaderPointerDown={startDockedStudioDrag} />
          ) : (
            <div
              ref={stageRef}
              className={cn(
                'flex min-h-0 flex-1',
                !focusMode && studioOpen && studioPrefs.mode === 'docked' && studioPrefs.dockSide === 'left'
                  ? 'flex-row-reverse'
                  : 'flex-row',
              )}
            >
              <div ref={editorPaneRef} className="flex min-w-[300px] min-h-0 flex-1 flex-col">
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
                        {splitOpen && !(studioOpen && studioPrefs.mode === 'docked') ? (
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

                    {splitOpen && !(!focusMode && studioOpen && studioPrefs.mode === 'docked') ? (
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
              </div>

              {/* 停靠分屏态设定台 + 1px 发丝可拖拽分隔条 */}
              {!focusMode && studioOpen && studioPrefs.mode === 'docked' ? (
                <>
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="调节设定台分屏宽度"
                    onMouseDown={(e) => {
                      e.preventDefault();
                      const container = stageRef.current;
                      if (!container) return;
                      setStudioResizing(true);
                      const rect = container.getBoundingClientRect();
                      const onMove = (ev: MouseEvent) => {
                        const rawPct =
                          studioPrefs.dockSide === 'right'
                            ? ((rect.right - ev.clientX) / rect.width) * 100
                            : ((ev.clientX - rect.left) / rect.width) * 100;
                        setStudioDockWidthPct(rawPct, false);
                      };
                      const onUp = () => {
                        setStudioResizing(false);
                        window.removeEventListener('mousemove', onMove);
                        window.removeEventListener('mouseup', onUp);
                        setStudioDockWidthPct(useStudioStore.getState().prefs.dockWidthPct, true);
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
                        studioResizing
                          ? 'bg-[var(--p-action)]'
                          : 'bg-[var(--line)] group-hover:bg-[var(--p-action)]',
                      )}
                    />
                    <span
                      aria-hidden
                      className={cn(
                        'pointer-events-none absolute h-7 w-[3px] rounded-full bg-[var(--p-action)] transition-opacity duration-150',
                        studioResizing ? 'opacity-100' : 'opacity-0 group-hover:opacity-85',
                      )}
                    />
                  </div>
                  <div
                    ref={studioPaneRef}
                    className="flex min-w-[340px] min-h-0 flex-col"
                    style={{ flexBasis: `${studioPrefs.dockWidthPct}%`, flexGrow: 0, flexShrink: 1 }}
                  >
                    <StudioPanel
                      dragging={localDragging}
                      onHeaderPointerDown={startDockedStudioDrag}
                    />
                  </div>
                </>
              ) : null}
            </div>
          )}

          <StudioDockOverlay
            preview={activeDockPreview}
            dockWidthPct={studioPrefs.dockWidthPct}
            paneWidths={activeDockPreview?.zone ? dockPreviewPaneWidths : null}
          />

          {localDragging && ghostPos ? (
            <StudioDragGhost x={ghostPos.x} y={ghostPos.y} activeTab={studioPrefs.activeTab} />
          ) : null}

          {/* 浏览器预览模式下的页内可拖拽/缩放悬浮窗宿主（桌面端使用原生独立 WebviewWindow） */}
          {!isTauriRuntime() && !focusMode && studioOpen && studioPrefs.mode === 'floating' ? (
            <PreviewFloatingStudioHost
              mainRef={mainRef}
              onDockPreviewChange={setLocalDockPreview}
            />
          ) : null}
        </main>

        {/* V2 阶段二/三：右侧推挤式可调宽共享抽屉槽位（手账 ↔ 写作辅助，专注模式自动隐退，退出精准还原） */}
        {activeRightDrawer !== 'none' ? (
          <>
            <div
              role="separator"
              aria-orientation="vertical"
              aria-label={activeRightDrawer === 'journal' ? '调节手账面板宽度' : '调节写作辅助面板宽度'}
              data-right-drawer-resizer="true"
              onMouseDown={(e) => {
                e.preventDefault();
                setJournalResizing(true);
                const startX = e.clientX;
                const isJournal = activeRightDrawer === 'journal';
                const startWidth = isJournal
                  ? useJournalStore.getState().prefs.width
                  : useAssistantStore.getState().prefs.width;
                const onMove = (ev: MouseEvent) => {
                  const nextW = startWidth + (startX - ev.clientX);
                  if (isJournal) {
                    setJournalWidth(nextW, false);
                  } else {
                    setAssistantWidth(nextW, false);
                  }
                };
                const onUp = () => {
                  setJournalResizing(false);
                  window.removeEventListener('mousemove', onMove);
                  window.removeEventListener('mouseup', onUp);
                  if (isJournal) {
                    setJournalWidth(useJournalStore.getState().prefs.width, true);
                  } else {
                    setAssistantWidth(useAssistantStore.getState().prefs.width, true);
                  }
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
                  journalResizing
                    ? 'bg-[var(--p-action)]'
                    : 'bg-[var(--line)] group-hover:bg-[var(--p-action)]',
                )}
              />
              <span
                aria-hidden
                className={cn(
                  'pointer-events-none absolute h-7 w-[3px] rounded-full bg-[var(--p-action)] transition-opacity duration-150',
                  journalResizing ? 'opacity-100' : 'opacity-0 group-hover:opacity-85',
                )}
              />
            </div>
            <aside
              aria-label={activeRightDrawer === 'journal' ? '手账' : '写作辅助'}
              style={{
                width: `${activeRightDrawer === 'journal' ? journalPrefs.width : assistantPrefs.width}px`,
              }}
              className="flex min-h-0 shrink-0 flex-col overflow-hidden bg-[var(--sidebar)]"
            >
              {activeRightDrawer === 'journal' ? (
                <JournalPanel onClose={() => setJournalOpen(false)} />
              ) : (
                <AssistantPanel
                  variant="drawer"
                  onClose={() => {
                    setAssistantOpen(false, true);
                    setJournalNarrowNotice(null);
                  }}
                />
              )}
            </aside>
          </>
        ) : null}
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
 * 收纳高频单章操作与极简退出入口，平时完全隐匿不打扰沉浸写作（UI 设计 §4.5）。
 */
function FocusTopBar({
  hasActiveDoc,
  historyOpen,
  onFind,
  onToggleHistory,
  onExport,
  onCopy,
  onExit,
}: {
  hasActiveDoc: boolean;
  historyOpen: boolean;
  onFind: () => void;
  onToggleHistory: () => void;
  onExport: () => void;
  onCopy: () => void;
  onExit: () => void;
}) {
  return (
    <div className="group/focusbar fixed inset-x-0 top-0 z-30 flex h-14 items-center justify-center px-4">
      <div className="mewse-focus-capsule pointer-events-none flex -translate-y-1 items-center gap-1 rounded-full border border-[var(--line)] px-2 py-1 opacity-0 shadow-[var(--shadow-card)] transition-[opacity,transform] duration-200 group-hover/focusbar:pointer-events-auto group-hover/focusbar:translate-y-0 group-hover/focusbar:opacity-100 focus-within:pointer-events-auto focus-within:translate-y-0 focus-within:opacity-100">
        {hasActiveDoc ? (
          <>
            <button
              type="button"
              onClick={onFind}
              title={`本章查找与替换（${formatShortcut('find')}）`}
              aria-label="本章查找"
              className="flex size-7 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <Search className="size-3.5" aria-hidden />
            </button>

            <button
              type="button"
              onClick={onToggleHistory}
              title="历史快照"
              aria-label="历史快照"
              aria-expanded={historyOpen}
              className={cn(
                'flex size-7 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                historyOpen && 'bg-[var(--hover)] text-[var(--ink)]',
              )}
            >
              <History className="size-3.5" aria-hidden />
            </button>

            <span className="mx-0.5 h-3.5 w-px bg-[var(--line)]" aria-hidden />

            <button
              type="button"
              onClick={onExport}
              title="导出本章"
              aria-label="导出本章"
              className="flex size-7 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <Download className="size-3.5" aria-hidden />
            </button>

            <button
              type="button"
              onClick={onCopy}
              title="复制本章（按当前发布预设）"
              aria-label="复制本章"
              className="flex size-7 items-center justify-center rounded-full text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <Copy className="size-3.5" aria-hidden />
            </button>

            <span className="mx-0.5 h-3.5 w-px bg-[var(--line)]" aria-hidden />
          </>
        ) : null}

        <button
          type="button"
          onClick={onExit}
          className="flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          退出专注
          <kbd className="rounded bg-[var(--hover)] px-1 text-[10px] text-[var(--muted)]">Esc</kbd>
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

/** 浏览器预览模式下的页内悬浮窗宿主（支持同源全窗左/右/顶部热区拖拽吸附与 Esc 取消复位）。 */
function PreviewFloatingStudioHost({
  mainRef,
  onDockPreviewChange,
}: {
  mainRef: React.RefObject<HTMLElement | null>;
  onDockPreviewChange: (preview: StudioDockPreviewEvent | null) => void;
}) {
  const prefs = useStudioStore((s) => s.prefs);
  const setPreviewFloatRect = useStudioStore((s) => s.setPreviewFloatRect);
  const setStudioMode = useStudioStore((s) => s.setMode);
  const [dragging, setDragging] = useState(false);
  const dragCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      dragCleanupRef.current?.();
      onDockPreviewChange(null);
    };
  }, [onDockPreviewChange]);

  const vw = typeof window !== 'undefined' ? window.innerWidth : 1360;
  const vh = typeof window !== 'undefined' ? window.innerHeight : 860;
  const w = Math.max(540, Math.min(prefs.floatW, vw - 24));
  const h = Math.max(420, Math.min(prefs.floatH, vh - 24));
  const x = Math.max(12, Math.min(prefs.floatX ?? Math.round((vw - w) / 2), vw - w - 12));
  const y = Math.max(12, Math.min(prefs.floatY ?? 70, vh - h - 12));

  const startDrag = (e: React.PointerEvent<HTMLElement>) => {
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
      evaluateStageDockPreview(mainRef.current, clientX, clientY);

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
      onDockPreviewChange(null);
      if (active) {
        setPreviewFloatRect({ x: origX, y: origY, w, h }, false);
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
      setPreviewFloatRect({ x: nextX, y: nextY, w, h }, false);
      const preview = evalPreview(ev.clientX, ev.clientY);
      onDockPreviewChange(preview.zone ? preview : null);
    };

    const onUp = (ev: PointerEvent) => {
      if (finished) return;
      finished = true;
      cleanup();
      setDragging(false);
      onDockPreviewChange(null);
      if (!active) return;

      const preview = evalPreview(ev.clientX, ev.clientY);
      if (preview.zone) {
        if (preview.blocked) {
          toast(preview.reason ?? '窗口较窄，无法停靠分屏', 'info');
          setPreviewFloatRect({ x: origX, y: origY, w, h }, false);
          return;
        }
        // 停靠前恢复悬浮记忆坐标，避免把边缘拖拽临时坐标覆盖持久化。
        setPreviewFloatRect({ x: origX, y: origY, w, h }, false);
        if (preview.autoCollapseSidebar) {
          useWorkbenchStore.getState().setSidebarCollapsed(true);
        }
        if (preview.zone === 'top') {
          void setStudioMode('fullscreen');
        } else {
          void setStudioMode('docked', { dockSide: preview.zone });
        }
        return;
      }

      const latest = useStudioStore.getState().prefs;
      setPreviewFloatRect(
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
    const startX = e.clientX;
    const startY = e.clientY;
    const origW = w;
    const origH = h;
    const onMove = (ev: MouseEvent) => {
      const nextW = Math.max(540, Math.min(origW + (ev.clientX - startX), window.innerWidth - x - 8));
      const nextH = Math.max(420, Math.min(origH + (ev.clientY - startY), window.innerHeight - y - 8));
      setPreviewFloatRect({ x, y, w: nextW, h: nextH }, false);
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const latest = useStudioStore.getState().prefs;
      setPreviewFloatRect(
        { x: latest.floatX ?? x, y: latest.floatY ?? y, w: latest.floatW, h: latest.floatH },
        true,
      );
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div
      data-preview-float-host="true"
      style={{ left: x, top: y, width: w, height: h }}
      className={cn(
        'fixed z-40 flex flex-col overflow-hidden rounded-[var(--r-lg)] border border-[var(--line-strong)] bg-[var(--paper)] shadow-[var(--shadow)]',
        prefs.pinned && 'ring-1 ring-[var(--p-action)]',
      )}
    >
      <StudioPanel dragging={dragging} onHeaderPointerDown={startDrag} />
      <div
        onMouseDown={startResize}
        title="调整大小"
        className="absolute bottom-0 right-0 size-3.5 cursor-nwse-resize"
      />
    </div>
  );
}
