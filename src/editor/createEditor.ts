import { Editor } from '@tiptap/core';
import Document from '@tiptap/extension-document';
import History from '@tiptap/extension-history';
import Paragraph from '@tiptap/extension-paragraph';
import Placeholder from '@tiptap/extension-placeholder';
import Text from '@tiptap/extension-text';
import type { Transaction } from '@tiptap/pm/state';

import {
  createDialogueHighlightExtension,
  dialogueHighlightPluginKey,
} from '@/editor/extensions/dialogueHighlight';
import { FindHighlight } from '@/editor/extensions/findHighlight';
import {
  createJournalHighlightExtension,
  refreshJournalDecorations,
  type JournalDecorationSnapshot,
} from '@/editor/extensions/journalHighlight';
import { SceneDivider } from '@/editor/extensions/sceneDivider';
import {
  createSessionSyncExtension,
  type SessionSyncPayload,
} from '@/editor/extensions/sessionSync';
import { createTypewriterScrollExtension } from '@/editor/extensions/typewriterScroll';
import {
  createEntityDecorationSlot,
  type EntityDecorationProvider,
} from '@/editor/extensions/slots/types';
import { refreshEntityDecorations } from '@/editor/extensions/entityHighlight';
import {
  buildPastedSlice,
  extractClipboardPlainText,
  parsePlainTextToContent,
  purifyPastedLines,
  serializeDocToPlainText,
} from '@/editor/serializer';

/**
 * Tiptap Headless 微内核编辑器工厂。
 *
 * 红线约束（架构设计 §1.2 & §7.1）：
 * - **严禁使用 `@tiptap/starter-kit`**；
 * - 仅按需注册 `Document`、`Paragraph`、`Text`、`SceneDivider`、`History`、`Placeholder`；
 * - 没有任何加粗、斜体、删除线、多级标题或 Markdown 快捷语法；
 * - 粘贴强制纯文本净化（剥离 HTML/样式及段首冗余全角空格），形成单步可撤销事务。
 */

/** 同文档双栏 Step 转发契约（由 `EditorPane` 注入）。 */
export interface SessionSyncOptions {
  forward: (payload: SessionSyncPayload) => void;
  shouldEmit: () => boolean;
}

export interface CreateMewseEditorOptions {
  initialText?: string;
  placeholder?: string;
  dialogueHighlight?: boolean;
  entityProviders?: EntityDecorationProvider[];
  /** V2 阶段二：批注与伏笔正文视觉装饰快照读取器。 */
  journalSnapshot?: () => JournalDecorationSnapshot;
  /** 同文档双栏：把本侧步骤转发给另一侧。 */
  sessionSync?: SessionSyncOptions;
  /** 打字机居中滚动开关读取器；缺省表示不启用。 */
  typewriterScroll?: () => boolean;
  onContentChange?: (editor: Editor) => void;
  onDocTransaction?: (editor: Editor, transaction: Transaction) => void;
  onSelectionChange?: (editor: Editor) => void;
  onBlur?: (editor: Editor) => void;
  onFocus?: (editor: Editor) => void;
}

export function createMewseEditor(options: CreateMewseEditorOptions = {}): Editor {
  const {
    initialText = '',
    placeholder = '从这里落笔…',
    dialogueHighlight = true,
    entityProviders = [],
    journalSnapshot,
    sessionSync,
    typewriterScroll,
    onContentChange,
    onDocTransaction,
    onSelectionChange,
    onBlur,
    onFocus,
  } = options;

  return new Editor({
    extensions: [
      Document,
      Paragraph,
      Text,
      SceneDivider,
      History.configure({
        depth: 200,
        newGroupDelay: 350,
      }),
      Placeholder.configure({
        placeholder,
        emptyEditorClass: 'is-editor-empty',
      }),
      createDialogueHighlightExtension(dialogueHighlight),
      FindHighlight,
      createEntityDecorationSlot(entityProviders),
      ...(journalSnapshot ? [createJournalHighlightExtension(journalSnapshot)] : []),
      ...(sessionSync
        ? [createSessionSyncExtension(sessionSync)]
        : []),
      ...(typewriterScroll
        ? [createTypewriterScrollExtension(typewriterScroll)]
        : []),
    ],
    content: {
      type: 'doc',
      content: parsePlainTextToContent(initialText),
    },
    editorProps: {
      attributes: {
        class: 'mewse-prosemirror-content',
        spellcheck: 'false',
        'aria-label': '章节正文',
        role: 'textbox',
        'aria-multiline': 'true',
      },
      handlePaste(view, event) {
        const raw = extractClipboardPlainText(event.clipboardData);
        if (!raw) return false;
        const lines = purifyPastedLines(raw);
        if (lines.length === 0) {
          event.preventDefault();
          return true;
        }
        const slice = buildPastedSlice(lines, view.state.schema);
        if (!slice) return false;
        event.preventDefault();
        const tr = view.state.tr.replaceSelection(slice).scrollIntoView();
        view.dispatch(tr);
        return true;
      },
    },
    onUpdate: ({ editor }) => {
      onContentChange?.(editor);
    },
    onTransaction: ({ editor, transaction }) => {
      if (transaction.docChanged) {
        onDocTransaction?.(editor, transaction);
      }
    },
    onSelectionUpdate: ({ editor }) => {
      onSelectionChange?.(editor);
    },
    onFocus: ({ editor }) => {
      onFocus?.(editor);
    },
    onBlur: ({ editor }) => {
      onBlur?.(editor);
    },
  });
}

/** 切换对话高亮插件开关（不触发文档变更或 Dirty 状态）。 */
export function setEditorDialogueHighlight(editor: Editor, enabled: boolean): void {
  const tr = editor.state.tr
    .setMeta(dialogueHighlightPluginKey, enabled)
    .setMeta('addToHistory', false);
  editor.view.dispatch(tr);
}

/** 无痕替换整个编辑器文档内容并重置撤销栈（切章加载文档时使用）。 */
export function resetEditorDocument(editor: Editor, plainText: string): void {
  editor.commands.setContent(
    {
      type: 'doc',
      content: parsePlainTextToContent(plainText),
    },
    false,
  );
}

export { refreshEntityDecorations, refreshJournalDecorations, serializeDocToPlainText };
