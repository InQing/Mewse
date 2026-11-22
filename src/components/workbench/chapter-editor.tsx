import type { Editor } from '@tiptap/core';
import { EditorContent } from '@tiptap/react';
import { useCallback, useEffect, useRef, useState } from 'react';

import {
  createMewseEditor,
  resetEditorDocument,
  serializeDocToPlainText,
  setEditorDialogueHighlight,
} from '@/editor/createEditor';
import { jumpToParagraphMatch } from '@/editor/extensions/findHighlight';
import { BubbleMenuSlot } from '@/editor/extensions/slots/bubble-menu-slot';
import { IncrementalWordCounter } from '@/editor/wordCount';
import { useSettingsStore } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useWorkbenchStore } from '@/stores/workbench';

/**
 * 核心纯文本写作画布（M3）。
 *
 * - 独立章节标题栏（Enter 跳入正文首段，失焦/防抖联动重命名，不写入正文、不计字数）；
 * - Headless Tiptap 正文编辑器（零富文本、纯前端视觉排版与对话高亮、段落级 O(1) 增量字数）；
 * - 在 `useEffect` 中管理编辑器实例生命周期，兼容 React 19 StrictMode 双重挂载；
 * - 独立滚动区与光标位置记忆。
 */
export function ChapterEditor({
  docId,
  orderLabel,
}: {
  docId: string;
  orderLabel: string;
}) {
  const session = useDocumentSessionStore((state) => state.sessions[docId]);
  const focusTitleToken = useDocumentSessionStore((state) => state.focusTitleToken);
  const pendingJump = useDocumentSessionStore((state) => state.pendingJump);
  const dialogueHighlight = useSettingsStore((state) => state.typography.dialogueHighlight);

  const [editor, setEditor] = useState<Editor | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const wordCounterRef = useRef<IncrementalWordCounter>(new IncrementalWordCounter());
  const activeDocIdRef = useRef<string>(docId);
  const isResettingRef = useRef<boolean>(false);
  const lastRestoredDocIdRef = useRef<string | null>(null);

  activeDocIdRef.current = docId;

  const commitTitleCallback = useCallback(async (targetDocId: string, newTitle: string) => {
    await useWorkbenchStore.getState().rename({
      nodeType: 'doc',
      nodeId: targetDocId,
      title: newTitle,
      silentToast: true,
    });
  }, []);

  // 在 useEffect 内创建与销毁编辑器实例，确保 React StrictMode 下不会注册已销毁实例。
  useEffect(() => {
    const initialSession = useDocumentSessionStore.getState().sessions[activeDocIdRef.current];
    const initialHighlight = useSettingsStore.getState().typography.dialogueHighlight;

    const instance = createMewseEditor({
      initialText: initialSession?.content ?? '',
      dialogueHighlight: initialHighlight,
      onContentChange: (ed) => {
        if (isResettingRef.current) return;
        const currentId = activeDocIdRef.current;
        const text = serializeDocToPlainText(ed.state.doc);
        const stats = wordCounterRef.current.countDoc(ed.state.doc);
        useDocumentSessionStore.getState().onBodyEdited(currentId, text, stats);
      },
      onSelectionChange: (ed) => {
        if (isResettingRef.current) return;
        const currentId = activeDocIdRef.current;
        const scrollTop = scrollRef.current?.scrollTop ?? 0;
        useDocumentSessionStore.getState().updateCursor(currentId, {
          scrollTop,
          cursorOffset: ed.state.selection.head,
        });
      },
      onBlur: () => {
        const currentId = activeDocIdRef.current;
        const currentSession = useDocumentSessionStore.getState().sessions[currentId];
        if (currentSession?.saveState === 'dirty') {
          void useDocumentSessionStore.getState().saveNow(currentId);
        }
      },
    });

    setEditor(instance);
    useDocumentSessionStore.getState().registerEditor(instance);
    lastRestoredDocIdRef.current = null;

    return () => {
      useDocumentSessionStore.getState().registerEditor(null);
      setEditor(null);
      instance.destroy();
    };
  }, []);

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
      isResettingRef.current = true;
      resetEditorDocument(editor, loadedContent);
      wordCounterRef.current.countDoc(editor.state.doc);
      isResettingRef.current = false;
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

  // 新建文档时自动聚焦独立章节标题栏。
  useEffect(() => {
    if (focusTitleToken === 0) return;
    const timer = window.setTimeout(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    }, 40);
    return () => window.clearTimeout(timer);
  }, [focusTitleToken]);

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

  return (
    <div
      ref={scrollRef}
      onScroll={handleScroll}
      className="mewse-writing-scroll min-h-0 flex-1 overflow-y-auto px-6 pb-20 sm:px-10"
    >
      <div className="mx-auto w-full pt-10 sm:pt-12" style={{ maxWidth: 'var(--measure)' }}>
        <label className="visually-hidden" htmlFor="mewse-chapter-title-input">
          章节标题
        </label>
        <input
          ref={titleInputRef}
          id="mewse-chapter-title-input"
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

        <div className="mb-9 mt-2.5 flex items-center gap-2.5 text-[12px] tracking-[0.1em] text-[var(--muted)]">
          <span>{orderLabel}</span>
          <span className="opacity-50" aria-hidden>
            ·
          </span>
          <span>正文</span>
        </div>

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
