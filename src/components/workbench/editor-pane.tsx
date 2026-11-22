import type { Editor } from '@tiptap/core';
import { EditorContent } from '@tiptap/react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

import {
  createMewseEditor,
  resetEditorDocument,
  serializeDocToPlainText,
  setEditorDialogueHighlight,
} from '@/editor/createEditor';
import { jumpToParagraphMatch } from '@/editor/extensions/findHighlight';
import {
  applyRemoteSessionSteps,
  replaySteps,
  syncWholeDocument,
  type SessionSyncPayload,
} from '@/editor/extensions/sessionSync';
import { BubbleMenuSlot } from '@/editor/extensions/slots/bubble-menu-slot';
import { IncrementalWordCounter } from '@/editor/wordCount';
import { useSettingsStore } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useWorkbenchStore } from '@/stores/workbench';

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
  /** 精简头部（对照栏使用）。 */
  compact?: boolean;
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
  compact = false,
}: EditorPaneProps) {
  const session = useDocumentSessionStore((state) => state.sessions[docId]);
  const focusTitleToken = useDocumentSessionStore((state) => state.focusTitleToken);
  const pendingJump = useDocumentSessionStore((state) => state.pendingJump);
  const dialogueHighlight = useSettingsStore((state) => state.typography.dialogueHighlight);
  const typewriterEnabled = useSettingsStore((state) => state.typography.typewriterScroll);

  const [editor, setEditor] = useState<Editor | null>(null);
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
    const instance = createMewseEditor({
      initialText: initialSession?.content ?? '',
      dialogueHighlight: useSettingsStore.getState().typography.dialogueHighlight,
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

        {compact ? (
          <div className="mb-8 mt-2.5 flex items-center gap-2.5 text-[12px] tracking-[0.1em] text-[var(--muted)]">
            <span>{orderLabel}</span>
            {typewriterEnabled && pane === 'main' ? (
              <span className="rounded bg-[var(--tag-bg)] px-1.5 py-0.5 text-[10px] tracking-normal text-[var(--tag-ink)]">
                居中滚动
              </span>
            ) : null}
          </div>
        ) : (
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
        )}

        <EditorContent editor={editor} />

        {/* V2/V3 预留选区气泡菜单槽位（V1 保持克制不挂载冗余条目） */}
        <BubbleMenuSlot editor={editor} />

        <div className="mt-14 flex items-center justify-center gap-2 opacity-45" aria-hidden>
          <span className="size-1 rounded-full bg-[var(--muted)]" />
          <i className="block size-1 rotate-45 bg-[var(--muted)]" />
          <span className="size-1 rounded-full bg-[var(--muted)]" />
        </div>
      </div>
    </div>
  );
}
