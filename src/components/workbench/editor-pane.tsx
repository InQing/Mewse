import type { Editor } from '@tiptap/core';
import { TextSelection } from '@tiptap/pm/state';
import { EditorContent } from '@tiptap/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import {
  AnnotationPopover,
  type AnnotationPopoverState,
} from '@/components/journal/annotation-popover';
import {
  ForeshadowPopover,
  type ForeshadowPopoverState,
} from '@/components/journal/foreshadow-popover';
import { AuthorNoteCard } from '@/components/workbench/author-note-card';
import {
  EditorContextMenu,
  type EditorContextMenuState,
} from '@/components/workbench/editor-context-menu';
import {
  createMewseEditor,
  refreshEntityDecorations,
  refreshJournalDecorations,
  resetEditorDocument,
  serializeDocToPlainText,
  setEditorDialogueHighlight,
} from '@/editor/createEditor';
import { createWorldEntityProvider } from '@/editor/extensions/entityHighlight';
import { jumpToParagraphMatch } from '@/editor/extensions/findHighlight';
import {
  applyRemoteSessionSteps,
  replaySteps,
  syncWholeDocument,
  type SessionSyncPayload,
} from '@/editor/extensions/sessionSync';
import {
  buildParagraphSpans,
  createAnchorFromEditorSelection,
  mapAnchorThroughTransaction,
  pmPosToPlainOffset,
} from '@/editor/softAnchor';
import { buildPastedSlice, purifyPastedLines } from '@/editor/serializer';
import { EntityHoverCard, type EntityHoverState } from '@/components/workbench/entity-hover-card';
import { IncrementalWordCounter } from '@/editor/wordCount';
import { toast, useSettingsStore } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useJournalStore } from '@/stores/journal';
import { useStudioStore, type EntityDictionaryItem } from '@/stores/studio';
import { useWorkbenchStore } from '@/stores/workbench';
import type { AnnotationItem, ForeshadowItem, TextAnchor } from '@/types/ipc';
import { isMacPlatform } from '@/utils/shortcuts';

/**
 * 单个写作画布（M4 由 M3 的 `ChapterEditor` 泛化而来）。
 *
 * 同组件同时服务单栏与双栏：
 * - 每个 pane 拥有**独立的编辑器实例、滚动容器与光标**；
 * - 正文唯一权威源仍是 `DocumentSession.content`，变更后统一回写会话并触发自动保存；
 * - 双栏同文档时通过父级注入的 `forwardToPeer` 转发 ProseMirror `Step`，
 *   接收侧增量 `apply` 后不写回会话（避免二次保存与 Ping-Pong 回环）；
 * - 不同文档时两个 pane 完全独立。
 */
export interface EditorPaneProps {
  docId: string;
  orderLabel: string;
  /** 栏位标识：`main` 为主写区，`reference` 为对照区。 */
  pane: 'main' | 'reference';
  /** 双栏且两栏是同一文档时置真：启用 Step 转发与“跟随权威源”策略。 */
  pairedSameDoc: boolean;
  /**
   * 把本侧步骤投递给对端。
   *
   * 父级负责调用另一 pane 的 `receiveRef`；两侧尺寸不一致时由接收侧自行整篇兜底。
   */
  forwardToPeer?: (payload: SessionSyncPayload) => void;
  /** 父级持有的“接收对端步骤”入口（`EditorPane` 挂载后写入，卸载时清空）。 */
  receiveRef?: React.MutableRefObject<((payload: SessionSyncPayload) => boolean) | null>;
  /** 编辑器实例创建 / 销毁回调，父级据此建立两侧对端关系。 */
  onEditorReady?: (instance: Editor | null) => void;
  /** 当前 pane 成为活动 pane（点击、聚焦）时通知外层。 */
  onActivate?: () => void;
}

/** 把一组步骤重放到给定文档上（版本偏离时用于生成整篇目标文档）。 */
function replayToDoc(doc: import('@tiptap/pm/model').Node, payload: SessionSyncPayload) {
  try {
    return replaySteps(doc, doc.type.schema, payload.steps);
  } catch {
    return doc;
  }
}

export function EditorPane({
  docId,
  orderLabel,
  pane,
  pairedSameDoc,
  forwardToPeer,
  receiveRef,
  onEditorReady,
  onActivate,
}: EditorPaneProps) {
  const session = useDocumentSessionStore((state) => state.sessions[docId]);
  const focusTitleToken = useDocumentSessionStore((state) => state.focusTitleToken);
  const pendingJump = useDocumentSessionStore((state) => state.pendingJump);
  const dialogueHighlight = useSettingsStore((state) => state.typography.dialogueHighlight);
  const typewriterEnabled = useSettingsStore((state) => state.typography.typewriterScroll);
  const focusMode = useWorkbenchStore((state) => state.focusMode);
  const entityHighlightEnabled = useStudioStore((state) => state.prefs.entityHighlight);
  const dictionaryVersion = useStudioStore((state) => state.dictionaryVersion);
  const showAnnotations = useJournalStore((state) => state.prefs.showAnnotations);
  const showForeshadows = useJournalStore((state) => state.prefs.showForeshadows);
  const journalRevision = useJournalStore((state) => state.markRevision);
  const journalLoaded = useJournalStore((state) => state.data !== null);
  const tree = useWorkbenchStore((state) => state.tree);
  const isChapter = Boolean(
    tree?.volumes.some((vol) => vol.chapters.some((ch) => ch.docId === docId)),
  );

  const [editor, setEditor] = useState<Editor | null>(null);
  const [entityHover, setEntityHover] = useState<EntityHoverState | null>(null);
  const [contextMenu, setContextMenu] = useState<EditorContextMenuState | null>(null);
  const [annPopover, setAnnPopover] = useState<AnnotationPopoverState | null>(null);
  const [fsPopover, setFsPopover] = useState<ForeshadowPopoverState | null>(null);
  const hoverShowTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const hoverHideTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const wordCounterRef = useRef<IncrementalWordCounter>(new IncrementalWordCounter());
  const docIdRef = useRef<string>(docId);
  const isResettingRef = useRef<boolean>(false);
  const lastRestoredDocIdRef = useRef<string | null>(null);
  /** 应用远端步骤期间置真：不把远端变更再次当成本地编辑回写与转发。 */
  const applyingRemoteRef = useRef<boolean>(false);
  /**
   * 整篇重绘（切章 / 权威源回灌 / 远端兜底）期间置真：
   * 此时产生的事务属于“同一份权威正文的重画”，既不该回写会话，也不该转发给对端，
   * 否则双栏同文档时会互相触发整篇替换。
   */
  const suppressEmitRef = useRef<boolean>(false);

  docIdRef.current = docId;

  const commitTitleCallback = useCallback(async (targetDocId: string, newTitle: string) => {
    await useWorkbenchStore.getState().rename({
      nodeType: 'doc',
      nodeId: targetDocId,
      title: newTitle,
      silentToast: true,
    });
  }, []);

  // 生命周期回调通过 ref 读取最新值，保证编辑器实例只在挂载时创建一次。
  const pairedRef = useRef(pairedSameDoc);
  pairedRef.current = pairedSameDoc;
  const forwardRef = useRef(forwardToPeer);
  forwardRef.current = forwardToPeer;
  const activateRef = useRef(onActivate);
  activateRef.current = onActivate;
  const onReadyRef = useRef(onEditorReady);
  onReadyRef.current = onEditorReady;

  // 在 useEffect 内创建与销毁编辑器实例，确保 React StrictMode 下不会注册已销毁实例。
  useEffect(() => {
    const initialSession = useDocumentSessionStore.getState().sessions[docIdRef.current];
    const entityProvider = createWorldEntityProvider(() => {
      const studio = useStudioStore.getState();
      const isFocus = useWorkbenchStore.getState().focusMode;
      return {
        enabled: studio.prefs.entityHighlight && !isFocus,
        version: studio.dictionaryVersion,
        dict: studio.getEntityDictionary(),
      };
    });
    const instance = createMewseEditor({
      initialText: initialSession?.content ?? '',
      dialogueHighlight: useSettingsStore.getState().typography.dialogueHighlight,
      entityProviders: [entityProvider],
      journalSnapshot: () => {
        const j = useJournalStore.getState();
        const isFocus = useWorkbenchStore.getState().focusMode;
        return {
          docId: docIdRef.current,
          showAnnotations: j.prefs.showAnnotations && !isFocus,
          showForeshadows: j.prefs.showForeshadows && !isFocus,
          revision: j.markRevision,
          annotations: j.data?.annotations ?? [],
          foreshadows: j.data?.foreshadows ?? [],
          // 体检高频词高亮：专注模式自动退避，避免打断沉浸写作。
          checkWord: isFocus ? null : j.activeCheckWord,
        };
      },
      typewriterScroll: () => useSettingsStore.getState().typography.typewriterScroll,
      sessionSync: {
        shouldEmit: () => pairedRef.current && !suppressEmitRef.current,
        forward: (payload) => {
          if (suppressEmitRef.current) return;
          forwardRef.current?.(payload);
        },
      },
      onContentChange: (ed) => {
        if (isResettingRef.current || applyingRemoteRef.current || suppressEmitRef.current) return;
        const currentId = docIdRef.current;
        const text = serializeDocToPlainText(ed.state.doc);
        const stats = wordCounterRef.current.countDoc(ed.state.doc);
        useDocumentSessionStore.getState().onBodyEdited(currentId, text, stats);
      },
      onDocTransaction: (ed, tr) => {
        if (isResettingRef.current || applyingRemoteRef.current || suppressEmitRef.current) return;
        const currentId = docIdRef.current;
        const jStore = useJournalStore.getState();
        const data = jStore.data;
        if (!data) return;
        const hasAnchors =
          data.annotations.some((a) => a.docId === currentId) ||
          data.foreshadows.some((f) => f.anchors.some((fa) => fa.anchor.docId === currentId));
        if (!hasAnchors) return;
        const plainAfter = serializeDocToPlainText(ed.state.doc);
        jStore.syncAnchorsFromDocEdit(currentId, (anchor) =>
          mapAnchorThroughTransaction(anchor, tr, tr.before, ed.state.doc, plainAfter),
        );
      },
      onSelectionChange: (ed) => {
        if (isResettingRef.current) return;
        // 光标落在哪一栏，目录点击就替换哪一栏（多栏协同的落点依据）。
        useWorkbenchStore.getState().setCaretPane(pane);
        const currentId = docIdRef.current;
        const scrollTop = scrollRef.current?.scrollTop ?? 0;
        useDocumentSessionStore.getState().updateCursor(currentId, {
          scrollTop,
          cursorOffset: ed.state.selection.head,
        });
      },
      onFocus: () => {
        // 双栏：最近聚焦的一栏同时成为“活动编辑器”与“光标所在栏”。
        useWorkbenchStore.getState().setCaretPane(pane);
        const sessionStore = useDocumentSessionStore.getState();
        if (sessionStore.activeEditor !== instance) {
          sessionStore.registerEditor(instance);
          const currentId = docIdRef.current;
          if (sessionStore.activeDocId !== currentId) sessionStore.setActiveDocId(currentId);
        }
        activateRef.current?.();
      },
      onBlur: () => {
        const currentId = docIdRef.current;
        const currentSession = useDocumentSessionStore.getState().sessions[currentId];
        if (currentSession?.saveState === 'dirty') {
          void useDocumentSessionStore.getState().saveNow(currentId);
        }
      },
    });

    setEditor(instance);
    onReadyRef.current?.(instance);
    lastRestoredDocIdRef.current = null;

    // 单栏时直接登记为全局活动编辑器；双栏时由 focus 事件决定当前活动栏。
    if (pane === 'main' && !useDocumentSessionStore.getState().activeEditor) {
      useDocumentSessionStore.getState().registerEditor(instance);
    }

    return () => {
      if (useDocumentSessionStore.getState().activeEditor === instance) {
        useDocumentSessionStore.getState().registerEditor(null);
      }
      onReadyRef.current?.(null);
      setEditor(null);
      instance.destroy();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // 把“接收对端步骤”的入口交给父级；尺寸不一致时整篇静默同步兜底。
  const applyDeliver = useCallback(
    (payload: SessionSyncPayload) => {
      const target = editor;
      if (!target || target.isDestroyed) return false;
      applyingRemoteRef.current = true;
      try {
        const ok = applyRemoteSessionSteps(target.view, payload);
        if (!ok) {
          // 双方版本已偏离：退化为整篇替换，宁可重绘也不产生错位正文。
          suppressEmitRef.current = true;
          try {
            syncWholeDocument(target.view, replayToDoc(target.state.doc, payload));
          } finally {
            suppressEmitRef.current = false;
          }
        }
        return true;
      } finally {
        applyingRemoteRef.current = false;
      }
    },
    [editor],
  );

  useLayoutEffect(() => {
    if (!receiveRef) return;
    receiveRef.current = applyDeliver;
    return () => {
      if (receiveRef.current === applyDeliver) receiveRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [applyDeliver, receiveRef]);

  // 同步对话高亮开关到 ProseMirror 插件，不触发 Dirty。
  useEffect(() => {
    if (editor && !editor.isDestroyed) {
      setEditorDialogueHighlight(editor, dialogueHighlight);
    }
  }, [editor, dialogueHighlight]);

  // 设定台词条/人物变更、识别开关或专注模式切换时，无痕刷新正文视觉装饰。
  useEffect(() => {
    refreshEntityDecorations(editor);
    if (!entityHighlightEnabled || focusMode) {
      setEntityHover(null);
    }
  }, [editor, entityHighlightEnabled, focusMode, dictionaryVersion]);

  // 批注与伏笔视觉装饰随数据变更、设置开关或专注模式无痕刷新。
  useEffect(() => {
    refreshJournalDecorations(editor);
    if (focusMode) {
      setAnnPopover(null);
      setFsPopover(null);
      setContextMenu(null);
    }
  }, [editor, docId, showAnnotations, showForeshadows, focusMode, journalRevision]);

  // 体检高频词选择变化时无痕重刷正文高亮（不产生 Dirty、不进入撤销历史）。
  const activeCheckWord = useJournalStore((state) => state.activeCheckWord);
  useEffect(() => {
    refreshJournalDecorations(editor);
  }, [editor, activeCheckWord]);

  // 手账数据异步加载完成后，对当前打开文档执行一次锚点重吸附校准。
  useEffect(() => {
    if (!journalLoaded || !editor || editor.isDestroyed) return;
    const text = serializeDocToPlainText(editor.state.doc);
    useJournalStore.getState().reconcileAnchorsForDoc(docId, text);
  }, [editor, docId, journalLoaded]);

  // 响应工作台快捷键（Ctrl/Cmd + Alt + M 添加批注，Ctrl/Cmd + Alt + F 埋为伏笔）。
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const handler = (ev: Event) => {
      if (!editor || editor.isDestroyed) return;
      if (useDocumentSessionStore.getState().activeEditor !== editor) return;
      if (useWorkbenchStore.getState().focusMode) return;
      const detail = (ev as CustomEvent<'annotation' | 'foreshadow'>).detail;
      const { from, to, empty } = editor.state.selection;
      const coords = editor.view.coordsAtPos(from);
      const x = coords.left;
      const y = coords.bottom + 8;

      if (detail === 'annotation') {
        const anchor = createAnchorFromEditorSelection(
          docIdRef.current,
          editor.state.doc,
          from,
          to,
          empty ? 'paragraph' : 'range',
        );
        setContextMenu(null);
        setFsPopover(null);
        setAnnPopover({ mode: 'create', x, y, anchor });
      } else if (detail === 'foreshadow') {
        if (empty) {
          toast('请先在正文中选中要埋为伏笔的片段', 'info');
          return;
        }
        const anchor = createAnchorFromEditorSelection(
          docIdRef.current,
          editor.state.doc,
          from,
          to,
          'range',
        );
        setContextMenu(null);
        setAnnPopover(null);
        setFsPopover({ mode: 'create-or-attach', x, y, anchor });
      }
    };
    window.addEventListener('mewse:journal-shortcut', handler);
    return () => window.removeEventListener('mewse:journal-shortcut', handler);
  }, [editor]);

  useEffect(() => {
    return () => {
      if (hoverShowTimerRef.current) clearTimeout(hoverShowTimerRef.current);
      if (hoverHideTimerRef.current) clearTimeout(hoverHideTimerRef.current);
    };
  }, []);

  const handleOpenHoverDetail = (info: EntityDictionaryItem) => {
    setEntityHover(null);
    const studio = useStudioStore.getState();
    if (info.kind === 'world') {
      void studio.openAt({ tab: 'world', entryId: info.id });
    } else {
      void studio.openAt({ tab: 'character', charSub: 'profiles', charId: info.id });
    }
  };

  const writeClipboard = async (text: string): Promise<boolean> => {
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch {
      // 回落到 execCommand
    }
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
      document.body.appendChild(ta);
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return ok;
    } catch {
      return false;
    }
  };

  const resolveHitJournalMarks = (
    targetEl: HTMLElement | null,
    clientX: number,
    clientY: number,
  ): {
    hitAnnotation: AnnotationItem | null;
    hitForeshadow: { item: ForeshadowItem; anchorId: string | null } | null;
  } => {
    const jData = useJournalStore.getState().data;
    if (!jData || !editor || editor.isDestroyed || focusMode) {
      return { hitAnnotation: null, hitForeshadow: null };
    }

    let hitAnnotation: AnnotationItem | null = null;
    let hitForeshadow: { item: ForeshadowItem; anchorId: string | null } | null = null;

    if (showAnnotations) {
      const annEl = targetEl?.closest('[data-ann-id]') as HTMLElement | null;
      const annId = annEl?.dataset.annId;
      if (annId) {
        hitAnnotation = jData.annotations.find((a) => a.id === annId) ?? null;
      }
    }

    if (showForeshadows) {
      const fsEl = targetEl?.closest('[data-fs-id]') as HTMLElement | null;
      const fsId = fsEl?.dataset.fsId;
      const fsAnchorId = fsEl?.dataset.fsAnchorId ?? null;
      if (fsId) {
        const found = jData.foreshadows.find((f) => f.id === fsId);
        if (found) hitForeshadow = { item: found, anchorId: fsAnchorId };
      }
    }

    // 坐标区间补充检测：覆盖重叠 span 或段落左侧竖线周边点击
    if ((!hitAnnotation && showAnnotations) || (!hitForeshadow && showForeshadows)) {
      const posInfo = editor.view.posAtCoords({ left: clientX, top: clientY });
      if (posInfo) {
        const offset = pmPosToPlainOffset(buildParagraphSpans(editor.state.doc), posInfo.pos);
        if (!hitAnnotation && showAnnotations) {
          const docAnns = jData.annotations.filter(
            (a) =>
              a.docId === docId &&
              !a.anchor.orphaned &&
              offset >= a.anchor.start &&
              offset <= a.anchor.end,
          );
          hitAnnotation =
            docAnns.find((a) => a.anchor.kind === 'range') ?? docAnns[0] ?? null;
        }
        if (!hitForeshadow && showForeshadows) {
          for (const fs of jData.foreshadows) {
            const matched = fs.anchors.find(
              (fa) =>
                fa.anchor.docId === docId &&
                !fa.anchor.orphaned &&
                offset >= fa.anchor.start &&
                offset <= fa.anchor.end,
            );
            if (matched) {
              hitForeshadow = { item: fs, anchorId: matched.id };
              break;
            }
          }
        }
      }
    }

    return { hitAnnotation, hitForeshadow };
  };

  const handleEditorClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (focusMode || !editor || editor.isDestroyed) return;
    // 拖选文本时不误触原位查看浮卡
    if (!editor.state.selection.empty) return;
    const targetEl = event.target as HTMLElement | null;
    if (!targetEl) return;

    const sigilEl = targetEl.closest('.mewse-fs-sigil') as HTMLElement | null;
    if (sigilEl && showForeshadows) {
      const fsId = sigilEl.dataset.fsId;
      const anchorId = sigilEl.dataset.fsAnchorId ?? null;
      if (fsId) {
        setAnnPopover(null);
        setFsPopover({
          mode: 'inspect',
          x: event.clientX,
          y: event.clientY + 12,
          foreshadowId: fsId,
          anchorId,
        });
        return;
      }
    }

    const annEl = targetEl.closest('.mewse-ann-mark') as HTMLElement | null;
    if (annEl && showAnnotations) {
      const annId = annEl.dataset.annId;
      if (annId) {
        setFsPopover(null);
        setAnnPopover({
          mode: 'edit',
          x: event.clientX,
          y: event.clientY + 12,
          annotationId: annId,
        });
        return;
      }
    }

    const fsEl = targetEl.closest('.mewse-fs-mark') as HTMLElement | null;
    if (fsEl && showForeshadows) {
      const fsId = fsEl.dataset.fsId;
      const anchorId = fsEl.dataset.fsAnchorId ?? null;
      if (fsId) {
        setAnnPopover(null);
        setFsPopover({
          mode: 'inspect',
          x: event.clientX,
          y: event.clientY + 12,
          foreshadowId: fsId,
          anchorId,
        });
      }
    }
  };

  const handleEditorContextMenu = (event: React.MouseEvent<HTMLDivElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setEntityHover(null);
    setAnnPopover(null);
    setFsPopover(null);
    if (!editor || editor.isDestroyed) return;

    const { from, to, empty } = editor.state.selection;
    const selectedText = empty ? '' : editor.state.doc.textBetween(from, to, '\n');

    let hitEntity: EntityDictionaryItem | null = null;
    if (entityHighlightEnabled && !focusMode) {
      const hitEl = (event.target as HTMLElement | null)?.closest('.mewse-entity-hit') as HTMLElement | null;
      const kind = hitEl?.dataset.entityKind;
      const entityId = hitEl?.dataset.entityId;
      if (kind && entityId) {
        hitEntity =
          useStudioStore
            .getState()
            .getEntityDictionary()
            .find((item) => item.kind === kind && item.id === entityId) ?? null;
      }
    }

    const { hitAnnotation, hitForeshadow } = resolveHitJournalMarks(
      event.target as HTMLElement | null,
      event.clientX,
      event.clientY,
    );

    setContextMenu({
      x: event.clientX,
      y: event.clientY,
      hasSelection: !empty && selectedText.trim().length > 0,
      selectedText,
      selectionFrom: from,
      selectionTo: to,
      isChapter,
      hasAuthorNote: useJournalStore.getState().hasAuthorNote(docId),
      focusMode,
      hitEntity,
      hitAnnotation,
      hitForeshadow,
    });
  };

  const handleContextInsertDivider = () => {
    if (!editor || editor.isDestroyed) return;
    const { state, view } = editor;
    const dividerType = state.schema.nodes.sceneDivider;
    const paragraphType = state.schema.nodes.paragraph;
    if (!dividerType || !paragraphType) return;

    const { $from } = state.selection;
    const blockEnd = $from.parent.type.name === 'paragraph' ? $from.after($from.depth) : state.selection.to;
    const tr = state.tr.insert(blockEnd, [dividerType.create(), paragraphType.create()]);
    const nextCursorPos = Math.min(blockEnd + 2, tr.doc.content.size);
    tr.setSelection(TextSelection.near(tr.doc.resolve(nextCursorPos)));
    view.dispatch(tr.scrollIntoView());
    editor.commands.focus();
  };

  const handleContextCut = () => {
    if (!editor || editor.isDestroyed) return;
    const { from, to, empty } = editor.state.selection;
    if (empty) return;
    const text = editor.state.doc.textBetween(from, to, '\n');
    void writeClipboard(text);
    editor.chain().focus().deleteSelection().run();
  };

  const handleContextCopy = () => {
    if (!editor || editor.isDestroyed) return;
    const { from, to, empty } = editor.state.selection;
    if (empty) return;
    const text = editor.state.doc.textBetween(from, to, '\n');
    void writeClipboard(text);
  };

  const handleContextPaste = () => {
    if (!editor || editor.isDestroyed) return;
    const hint = isMacPlatform() ? '⌘V' : 'Ctrl+V';
    if (!navigator.clipboard || typeof navigator.clipboard.readText !== 'function') {
      toast(`当前环境不支持右键读取剪贴板，请使用 ${hint} 粘贴`, 'info');
      return;
    }
    void navigator.clipboard
      .readText()
      .then((raw) => {
        if (!raw || !editor || editor.isDestroyed) return;
        const lines = purifyPastedLines(raw);
        const slice = buildPastedSlice(lines, editor.state.schema);
        if (!slice) return;
        const tr = editor.state.tr.replaceSelection(slice).scrollIntoView();
        editor.view.dispatch(tr);
        editor.commands.focus();
      })
      .catch(() => {
        toast(`剪贴板权限受限，请使用 ${hint} 粘贴`, 'info');
      });
  };

  const handleEditorMouseOver = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!entityHighlightEnabled || focusMode) return;
    const hit = (event.target as HTMLElement | null)?.closest('.mewse-entity-hit') as HTMLElement | null;
    if (!hit) return;
    const kind = hit.dataset.entityKind;
    const entityId = hit.dataset.entityId;
    if (!kind || !entityId) return;

    const info = useStudioStore
      .getState()
      .getEntityDictionary()
      .find((item) => item.kind === kind && item.id === entityId);
    if (!info) return;

    if (hoverHideTimerRef.current) clearTimeout(hoverHideTimerRef.current);
    if (hoverShowTimerRef.current) clearTimeout(hoverShowTimerRef.current);
    const rect = hit.getBoundingClientRect();
    hoverShowTimerRef.current = setTimeout(() => {
      setEntityHover({
        info,
        rect: { left: rect.left, top: rect.top, bottom: rect.bottom },
      });
    }, 120);
  };

  const handleEditorMouseOut = (event: React.MouseEvent<HTMLDivElement>) => {
    const hit = (event.target as HTMLElement | null)?.closest('.mewse-entity-hit');
    if (!hit) return;
    if (hoverShowTimerRef.current) clearTimeout(hoverShowTimerRef.current);
    if (hoverHideTimerRef.current) clearTimeout(hoverHideTimerRef.current);
    hoverHideTimerRef.current = setTimeout(() => {
      setEntityHover(null);
    }, 180);
  };

  // 切章或完成加载时更新画布内容并恢复滚动位置 / 定位跳转。
  const sessionLoadedKey = session ? `${session.docId}:${session.savedHash}` : null;
  const loadedContent = session?.content;
  const loadedCursor = session?.cursor;

  useEffect(() => {
    if (!editor || editor.isDestroyed || !session || loadedContent === undefined) return;
    const isDocSwitch = lastRestoredDocIdRef.current !== docId;
    const currentInEditor = serializeDocToPlainText(editor.state.doc);
    if (isDocSwitch || currentInEditor !== loadedContent) {
      applyingRemoteRef.current = true;
      suppressEmitRef.current = true;
      try {
        resetEditorDocument(editor, loadedContent);
      } finally {
        applyingRemoteRef.current = false;
        suppressEmitRef.current = false;
      }
      wordCounterRef.current.countDoc(editor.state.doc);
      useJournalStore.getState().reconcileAnchorsForDoc(docId, loadedContent);
      refreshJournalDecorations(editor);
    }

    // 仅在切章加载或存在定位跳转时调整滚动，绝不在自动保存后干扰当前视口滚动。
    const jump = useDocumentSessionStore.getState().pendingJump;
    if (jump && jump.docId === docId) {
      lastRestoredDocIdRef.current = docId;
      window.requestAnimationFrame(() => {
        jumpToParagraphMatch(editor, jump.paragraphIndex, jump.utf16Offset, jump.utf16Len);
        useDocumentSessionStore.getState().setPendingJump(null);
      });
    } else if (isDocSwitch) {
      lastRestoredDocIdRef.current = docId;
      if (scrollRef.current && loadedCursor) {
        scrollRef.current.scrollTop = loadedCursor.scrollTop;
      } else if (scrollRef.current) {
        scrollRef.current.scrollTop = 0;
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor, docId, sessionLoadedKey]);

  // 处理全书检索在同一章内跳转。
  useEffect(() => {
    if (!editor || editor.isDestroyed || !pendingJump || pendingJump.docId !== docId || !session) {
      return;
    }
    jumpToParagraphMatch(
      editor,
      pendingJump.paragraphIndex,
      pendingJump.utf16Offset,
      pendingJump.utf16Len,
    );
    useDocumentSessionStore.getState().setPendingJump(null);
  }, [editor, pendingJump, docId, session]);

  // 新建文档时自动聚焦独立章节标题栏（仅主写栏响应，避免双栏抢焦点）。
  useEffect(() => {
    if (focusTitleToken === 0 || pane !== 'main') return;
    const timer = window.setTimeout(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }, 40);
    return () => window.clearTimeout(timer);
  }, [focusTitleToken, pane]);

  const handleScroll = () => {
    const scroller = scrollRef.current;
    if (!scroller || isResettingRef.current || !editor || editor.isDestroyed) return;
    useDocumentSessionStore.getState().updateCursor(docId, {
      scrollTop: scroller.scrollTop,
      cursorOffset: editor.state.selection.head,
    });
  };

  if (!session) {
    return (
      <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--muted)]">
        正在载入章节…
      </div>
    );
  }

  // 计算当前编辑器选区对应的候选重锚定 Anchor（供游离态浮卡一键绑定）
  const currentSelectionAnchor: TextAnchor | null = (() => {
    if (!editor || editor.isDestroyed) return null;
    const { from, to, empty } = editor.state.selection;
    if (empty) return null;
    return createAnchorFromEditorSelection(docId, editor.state.doc, from, to, 'range');
  })();

  // 主写栏沿用 M3 的稳定 id（界面自检与 aria 关联均依赖它），对照栏使用独立 id。
  const titleInputId =
    pane === 'main' ? 'mewse-chapter-title-input' : `mewse-chapter-title-reference-${docId}`;

  return (
    <div
      ref={scrollRef}
      onScroll={handleScroll}
      onMouseDown={() => onActivate?.()}
      className="mewse-writing-scroll min-h-0 flex-1 overflow-y-auto px-5 pb-20 sm:px-7"
      data-pane={pane}
    >
      <div className="mx-auto w-full pt-10 sm:pt-12" style={{ maxWidth: 'var(--measure)' }}>
        <label className="visually-hidden" htmlFor={titleInputId}>
          章节标题
        </label>
        <input
          ref={titleInputRef}
          id={titleInputId}
          className="mewse-chapter-title"
          value={session.title}
          maxLength={80}
          placeholder="输入章节标题"
          autoComplete="off"
          onChange={(event) => {
            useDocumentSessionStore
              .getState()
              .onTitleEdited(docId, event.target.value, commitTitleCallback);
          }}
          onBlur={() => {
            void useDocumentSessionStore
              .getState()
              .commitPendingTitle(docId, commitTitleCallback);
          }}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault();
              void useDocumentSessionStore
                .getState()
                .commitPendingTitle(docId, commitTitleCallback);
              editor?.commands.focus('start');
            }
          }}
        />

        {/* 左右两栏使用同一套位置信息，保证双栏观感完全对称。 */}
        <div className="mb-9 mt-2.5 flex items-center gap-2.5 text-[12px] tracking-[0.1em] text-[var(--muted)]">
          <span>{orderLabel}</span>
          <span className="opacity-50" aria-hidden>
            ·
          </span>
          <span>正文</span>
          {typewriterEnabled && pane === 'main' ? (
            <span className="ml-1 rounded bg-[var(--tag-bg)] px-1.5 py-0.5 text-[10px] tracking-normal text-[var(--tag-ink)]">
              居中滚动
            </span>
          ) : null}
        </div>

        <div
          onClick={handleEditorClick}
          onMouseOver={handleEditorMouseOver}
          onMouseOut={handleEditorMouseOut}
          onContextMenu={handleEditorContextMenu}
        >
          <EditorContent editor={editor} />
        </div>

        {/* 专属主题右键菜单（全面替代原生菜单与自动划词浮条） */}
        <EditorContextMenu
          menu={contextMenu}
          onClose={() => setContextMenu(null)}
          onViewEntity={handleOpenHoverDetail}
          onViewAnnotation={(ann) => {
            if (!contextMenu) return;
            setFsPopover(null);
            setAnnPopover({
              mode: 'edit',
              x: contextMenu.x,
              y: contextMenu.y,
              annotationId: ann.id,
            });
          }}
          onResolveAnnotation={(ann) => {
            void useJournalStore.getState().resolveAnnotation(ann.id);
            toast('已标记此批注为已解决', 'success');
          }}
          onViewForeshadow={(item, anchorId) => {
            if (!contextMenu) return;
            setAnnPopover(null);
            setFsPopover({
              mode: 'inspect',
              x: contextMenu.x,
              y: contextMenu.y,
              foreshadowId: item.id,
              anchorId,
            });
          }}
          onAddAnnotation={() => {
            if (!editor || editor.isDestroyed || !contextMenu) return;
            const anchor = createAnchorFromEditorSelection(
              docId,
              editor.state.doc,
              contextMenu.selectionFrom,
              contextMenu.selectionTo,
              contextMenu.hasSelection ? 'range' : 'paragraph',
            );
            setFsPopover(null);
            setAnnPopover({
              mode: 'create',
              x: contextMenu.x,
              y: contextMenu.y,
              anchor,
            });
          }}
          onAddForeshadow={() => {
            if (!editor || editor.isDestroyed || !contextMenu || !contextMenu.hasSelection) return;
            const anchor = createAnchorFromEditorSelection(
              docId,
              editor.state.doc,
              contextMenu.selectionFrom,
              contextMenu.selectionTo,
              'range',
            );
            setAnnPopover(null);
            setFsPopover({
              mode: 'create-or-attach',
              x: contextMenu.x,
              y: contextMenu.y,
              anchor,
            });
          }}
          onAddToWorld={(term) => {
            void (async () => {
              const studio = useStudioStore.getState();
              await studio.openAt({ tab: 'world' });
              const createdId = await studio.createWorldEntry(term);
              if (createdId) {
                await studio.openAt({ tab: 'world', entryId: createdId });
              }
              toast(`已收录「${term}」至世界书`, 'success');
            })();
          }}
          onAddCharacter={(term) => {
            void (async () => {
              const studio = useStudioStore.getState();
              await studio.openAt({ tab: 'character', charSub: 'profiles' });
              const createdId = await studio.createCharacter(term);
              if (createdId) {
                await studio.openAt({ tab: 'character', charSub: 'profiles', charId: createdId });
              }
              toast(`已新建人物卡「${term}」`, 'success');
            })();
          }}
          onInsertAuthorNote={() => {
            if (!isChapter) return;
            void useJournalStore.getState().insertAuthorNote(docId);
          }}
          onInsertDivider={handleContextInsertDivider}
          onCut={handleContextCut}
          onCopy={handleContextCopy}
          onPaste={handleContextPaste}
          onSelectAll={() => {
            editor?.chain().focus().selectAll().run();
          }}
        />

        {/* 原位批注 & 伏笔轻浮卡 */}
        <AnnotationPopover
          state={annPopover}
          currentSelectionAnchor={currentSelectionAnchor}
          onClose={() => setAnnPopover(null)}
        />
        <ForeshadowPopover
          state={fsPopover}
          currentSelectionAnchor={currentSelectionAnchor}
          onClose={() => setFsPopover(null)}
        />

        {/* 正文词条悬停速览浮卡 */}
        <EntityHoverCard
          hover={entityHover}
          onMouseEnter={() => {
            if (hoverHideTimerRef.current) clearTimeout(hoverHideTimerRef.current);
          }}
          onMouseLeave={() => {
            if (hoverHideTimerRef.current) clearTimeout(hoverHideTimerRef.current);
            hoverHideTimerRef.current = setTimeout(() => setEntityHover(null), 150);
          }}
          onOpenDetail={handleOpenHoverDetail}
        />

        {/* V2-S2-FR-5.1：零占位章末「作者的话」（仅主写栏正文卷章节且已插入时渲染） */}
        <AuthorNoteCard docId={docId} visible={pane === 'main' && isChapter} />

        <div className="mt-14 flex items-center justify-center gap-2 opacity-45" aria-hidden>
          <span className="size-1 rounded-full bg-[var(--muted)]" />
          <i className="block size-1 rotate-45 bg-[var(--muted)]" />
          <span className="size-1 rounded-full bg-[var(--muted)]" />
        </div>
      </div>
    </div>
  );
}
