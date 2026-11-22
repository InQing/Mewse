import { nodeInputRule } from '@tiptap/core';
import HorizontalRule from '@tiptap/extension-horizontal-rule';
import { TextSelection } from '@tiptap/pm/state';

/**
 * 场景分割线节点（`sceneDivider`）。
 *
 * 基于 `@tiptap/extension-horizontal-rule` 定制：
 * - **禁用 `***` 与 `___` 触发**，以免干扰正文或中文排版符号；
 * - **仅当段落内容严格等于 `---`** 且用户敲击 `Enter` 或输入末尾空格时转为场景分隔线；
 * - 视觉渲染为 `<hr class="mewse-scene-divider" />`，序列化输出纯文本独占行 `---`。
 */
export const SceneDivider = HorizontalRule.extend({
  name: 'sceneDivider',

  addOptions() {
    return {
      HTMLAttributes: {
        class: 'mewse-scene-divider',
      },
    };
  },

  parseHTML() {
    return [{ tag: 'hr' }];
  },

  addInputRules() {
    return [
      nodeInputRule({
        find: /^--- $/,
        type: this.type,
      }),
    ];
  },

  addPasteRules() {
    // 粘贴流由 `serializer.ts` 的 `buildPastedSlice` 按行精确转换，禁用默认规则以免误伤。
    return [];
  },

  addKeyboardShortcuts() {
    return {
      Enter: ({ editor }) => {
        const { state, view } = editor;
        const { selection } = state;
        if (!selection.empty) return false;
        const { $from } = selection;
        if ($from.parent.type.name !== 'paragraph') return false;
        if ($from.parent.textContent !== '---') return false;

        const paragraphType = state.schema.nodes.paragraph;
        if (!paragraphType) return false;

        const from = $from.before($from.depth);
        const to = $from.after($from.depth);
        const tr = state.tr.replaceWith(from, to, [
          this.type.create(),
          paragraphType.create(),
        ]);
        // 把光标落在紧接其后的新空段落内，保证连贯起笔。
        const nextParagraphPos = from + 2;
        if (nextParagraphPos <= tr.doc.content.size) {
          tr.setSelection(TextSelection.near(tr.doc.resolve(nextParagraphPos)));
        }
        view.dispatch(tr.scrollIntoView());
        return true;
      },
    };
  },
});
