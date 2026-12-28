import { Extension, InputRule, markInputRule } from '@tiptap/core';
import Blockquote from '@tiptap/extension-blockquote';
import Bold from '@tiptap/extension-bold';
import BulletList from '@tiptap/extension-bullet-list';
import Code from '@tiptap/extension-code';
import Document from '@tiptap/extension-document';
import Heading from '@tiptap/extension-heading';
import History from '@tiptap/extension-history';
import HorizontalRule from '@tiptap/extension-horizontal-rule';
import Italic from '@tiptap/extension-italic';
import ListItem from '@tiptap/extension-list-item';
import OrderedList from '@tiptap/extension-ordered-list';
import Paragraph from '@tiptap/extension-paragraph';
import Placeholder from '@tiptap/extension-placeholder';
import Strike from '@tiptap/extension-strike';
import TaskItem from '@tiptap/extension-task-item';
import TaskList from '@tiptap/extension-task-list';
import Text from '@tiptap/extension-text';
import { TextSelection } from '@tiptap/pm/state';
import { EditorContent, useEditor } from '@tiptap/react';
import { useEffect, useRef } from 'react';

import {
  looksLikeMarkdown,
  parseMarkdownToDoc,
  serializeDocToMarkdown,
} from '@/components/studio/studio-markdown';
import { cn } from '@/lib/utils';

export { looksLikeMarkdown, parseInlineMarkdown, parseMarkdownToDoc, serializeDocToMarkdown } from '@/components/studio/studio-markdown';

/**
 * 扩展官方行内 Mark 以支持中文无空格紧邻触发：
 * 例如 `其实**很关键**`、`本来~~已经死了~~`、`携带`青灯``。
 */
const StudioBold = Bold.extend({
  addInputRules() {
    return [
      markInputRule({
        find: /(?<!\*)\*\*([^*\n]+?)\*\*$/,
        type: this.type,
      }),
    ];
  },
});

const StudioStrike = Strike.extend({
  addInputRules() {
    return [
      markInputRule({
        find: /(?<!~)~~([^~\n]+?)~~$/,
        type: this.type,
      }),
    ];
  },
});

const StudioCode = Code.extend({
  addInputRules() {
    return [
      markInputRule({
        find: /(?<!`)`([^`\n]+?)`$/,
        type: this.type,
      }),
    ];
  },
});

const StudioItalic = Italic.extend({
  addInputRules() {
    return [
      markInputRule({
        find: /(?<!\*)\*([^*\n]+?)\*$/,
        type: this.type,
      }),
    ];
  },
});

/**
 * 禁用 TaskItem 自带的 wrappingInputRule，统一由下方的 `StudioMarkdownBehavior`
 * 接管，确保先输入 `- ` 变成无序列表后再输入 `[ ] ` / `[x] ` 时平滑转为纯任务清单，
 * 不会在 `taskList` 外残留无序列表圆点。
 */
const StudioTaskItem = TaskItem.extend({
  addInputRules() {
    return [];
  },
});

const TASK_ITEM_INPUT_RE = /^\[([ xX]?)\]\s$/;

const StudioMarkdownBehavior = Extension.create({
  name: 'studioMarkdownBehavior',

  addInputRules() {
    return [
      new InputRule({
        find: TASK_ITEM_INPUT_RE,
        handler: ({ state, range, match }) => {
          const { schema, tr } = state;
          const taskListType = schema.nodes.taskList;
          const taskItemType = schema.nodes.taskItem;
          const paragraphType = schema.nodes.paragraph;
          if (!taskListType || !taskItemType || !paragraphType) return null;

          const checked = (match[1] ?? '').toLowerCase() === 'x';
          const $from = state.doc.resolve(range.from);

          // 确认匹配从段首开始（range.from 位于段落起始偏移 0）
          if ($from.parent.type !== paragraphType || $from.parentOffset !== 0) {
            return null;
          }

          // 删除 `[ ] ` / `[x] ` / `[] ` 触发文本，保留其后已有内容
          const afterText = $from.parent.textContent.slice(range.to - $from.start());
          const newParagraph = afterText
            ? paragraphType.create(null, schema.text(afterText))
            : paragraphType.create();
          const newTaskItem = taskItemType.create({ checked }, [newParagraph]);

          // 检查父级是否刚通过 `- ` 转为 `bulletList > listItem > paragraph`
          if (
            $from.depth >= 3 &&
            $from.node($from.depth - 1).type.name === 'listItem' &&
            $from.node($from.depth - 2).type.name === 'bulletList'
          ) {
            const listItemDepth = $from.depth - 1;
            const bulletListDepth = $from.depth - 2;
            const listItemNode = $from.node(listItemDepth);
            const bulletListNode = $from.node(bulletListDepth);
            const itemIndex = $from.index(bulletListDepth);

            // 仅当当前 listItem 只有一个段落（无复杂子块）时直接替换；如有子列表则保留子节点
            const extraChildren = [];
            for (let i = 1; i < listItemNode.childCount; i += 1) {
              extraChildren.push(listItemNode.child(i));
            }
            const taskItemWithChildren = extraChildren.length
              ? taskItemType.create({ checked }, [newParagraph, ...extraChildren])
              : newTaskItem;

            const bulletListStart = $from.before(bulletListDepth);
            const bulletListEnd = $from.after(bulletListDepth);
            const bulletListType = schema.nodes.bulletList;
            if (!bulletListType) return null;

            const replacementNodes = [];
            if (itemIndex > 0) {
              const beforeItems = [];
              for (let i = 0; i < itemIndex; i += 1) {
                beforeItems.push(bulletListNode.child(i));
              }
              replacementNodes.push(bulletListType.create(bulletListNode.attrs, beforeItems));
            }

            const taskListPosOffset = replacementNodes.reduce((sum, n) => sum + n.nodeSize, 0);
            replacementNodes.push(taskListType.create(null, [taskItemWithChildren]));

            if (itemIndex < bulletListNode.childCount - 1) {
              const afterItems = [];
              for (let i = itemIndex + 1; i < bulletListNode.childCount; i += 1) {
                afterItems.push(bulletListNode.child(i));
              }
              replacementNodes.push(bulletListType.create(bulletListNode.attrs, afterItems));
            }

            tr.replaceWith(bulletListStart, bulletListEnd, replacementNodes);
            // 光标落在新建 taskItem 的段落起始位置
            const cursorPos = bulletListStart + taskListPosOffset + 3;
            tr.setSelection(TextSelection.create(tr.doc, Math.min(cursorPos, tr.doc.content.size)));
            return;
          }

          // 普通段落行首直接输入 `[ ] ` / `[x] `
          const paraStart = $from.before($from.depth);
          const paraEnd = $from.after($from.depth);
          const taskListNode = taskListType.create(null, [newTaskItem]);
          tr.replaceWith(paraStart, paraEnd, taskListNode);
          const cursorPos = paraStart + 3;
          tr.setSelection(TextSelection.create(tr.doc, Math.min(cursorPos, tr.doc.content.size)));
        },
      }),
    ];
  },

  addKeyboardShortcuts() {
    return {
      Tab: () => {
        if (this.editor.isActive('taskItem')) {
          return this.editor.commands.sinkListItem('taskItem');
        }
        if (this.editor.isActive('listItem')) {
          return this.editor.commands.sinkListItem('listItem');
        }
        return false;
      },
      'Shift-Tab': () => {
        if (this.editor.isActive('taskItem')) {
          return this.editor.commands.liftListItem('taskItem');
        }
        if (this.editor.isActive('listItem')) {
          return this.editor.commands.liftListItem('listItem');
        }
        return false;
      },
    };
  },
});

/**
 * 设定台实时所见即所得 Markdown 编辑器（基于 Tiptap 2.27.3 按需装配）。
 *
 * 对外保持纯字符串 `value / onChange` 契约，无需「编辑 / 预览」切换按钮：
 * - 输入 `# `、`## `、`### `、`> `、`- `、`1. `、`- [ ] `、`- [x] `、`---` 即时转换；
 * - 支持中文无空格行内语法 `**加粗**`、`*斜体*`、`~~删除线~~`、`` `代码` ``；
 * - 支持纯文本 Markdown 粘贴自动解析、任务清单点击勾选与列表 `Tab / Shift+Tab` 缩进。
 */
export function MarkdownEditor({
  title,
  value,
  placeholder,
  onChange,
  minHeightClass = 'min-h-[220px]',
  fullHeight = false,
  inputId,
}: {
  title: string;
  value: string;
  placeholder: string;
  onChange: (next: string) => void;
  minHeightClass?: string;
  fullHeight?: boolean;
  inputId?: string;
}) {
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;

  const lastEmittedRef = useRef(value);

  const editor = useEditor({
    extensions: [
      Document,
      Paragraph,
      Text,
      History.configure({
        depth: 150,
        newGroupDelay: 350,
      }),
      Placeholder.configure({
        placeholder,
        emptyEditorClass: 'is-editor-empty',
      }),
      Heading.configure({ levels: [1, 2, 3] }),
      Blockquote,
      BulletList,
      OrderedList,
      ListItem,
      TaskList,
      StudioTaskItem.configure({ nested: true }),
      HorizontalRule,
      StudioBold,
      StudioItalic,
      StudioStrike,
      StudioCode,
      StudioMarkdownBehavior,
    ],
    content: parseMarkdownToDoc(value),
    editorProps: {
      attributes: {
        ...(inputId ? { id: inputId } : {}),
        'aria-label': title,
        role: 'textbox',
        'aria-multiline': 'true',
        spellcheck: 'false',
      },
      handlePaste(_view, event) {
        const html = event.clipboardData?.getData('text/html') ?? '';
        if (html) return false;
        const plain = event.clipboardData?.getData('text/plain') ?? '';
        if (!plain || !looksLikeMarkdown(plain)) return false;

        const parsed = parseMarkdownToDoc(plain);
        const blocks = parsed.content ?? [];
        if (blocks.length === 0) return false;

        event.preventDefault();
        const firstBlock = blocks[0];
        if (blocks.length === 1 && firstBlock?.type === 'paragraph') {
          const inlineNodes = firstBlock.content ?? [];
          if (inlineNodes.length > 0) {
            editorRef.current?.commands.insertContent(inlineNodes);
          }
          return true;
        }
        editorRef.current?.commands.insertContent(blocks);
        return true;
      },
    },
    onUpdate: ({ editor: instance }) => {
      const next = serializeDocToMarkdown(instance.getJSON());
      if (next !== lastEmittedRef.current) {
        lastEmittedRef.current = next;
        onChangeRef.current(next);
      }
    },
  });

  const editorRef = useRef(editor);
  editorRef.current = editor;

  // 仅当外部 value 与最近一次编辑器输出不一致时才同步，防止回写打断光标与中文输入法。
  useEffect(() => {
    if (!editor) return;
    if (value === lastEmittedRef.current) return;
    lastEmittedRef.current = value;
    editor.commands.setContent(parseMarkdownToDoc(value), false);
  }, [editor, value]);

  return (
    <div className={cn('flex flex-col gap-2', fullHeight && 'min-h-0 flex-1')}>
      <div className="flex items-center justify-between">
        <span className="text-[12px] font-medium text-[var(--muted)]">{title}</span>
      </div>

      <div
        onClick={(e) => {
          if (!editor) return;
          if (e.target === e.currentTarget && !editor.isFocused) {
            editor.commands.focus('end');
          }
        }}
        className={cn(
          'mewse-md-editor w-full cursor-text rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--card)] p-3.5 text-[13.5px] leading-relaxed text-[var(--ink)]',
          minHeightClass,
          fullHeight && 'min-h-0 flex-1 overflow-y-auto',
        )}
      >
        <EditorContent editor={editor} />
      </div>
    </div>
  );
}
