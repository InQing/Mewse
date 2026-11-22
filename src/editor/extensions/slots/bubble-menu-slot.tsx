import type { Editor } from '@tiptap/core';
import { useEffect, useState } from 'react';

import type { BubbleMenuAction } from '@/editor/extensions/slots/types';

/**
 * 选区气泡菜单预留槽位组件（需求 FR-4.3、架构 §7.3）。
 *
 * V1 默认 `actions` 为空时保持完全隐身，保证写作画布零干扰；
 * V2（录入世界书 / 添加批注）或 V3（局部诊断）传入动作即可在选区上方自然展开。
 */
export function BubbleMenuSlot({
  editor,
  actions = [],
}: {
  editor: Editor | null;
  actions?: BubbleMenuAction[];
}) {
  const [state, setState] = useState<{
    visible: boolean;
    top: number;
    left: number;
    selectedText: string;
  }>({ visible: false, top: 0, left: 0, selectedText: '' });

  useEffect(() => {
    if (!editor || actions.length === 0) {
      setState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }

    const update = () => {
      const { selection } = editor.state;
      if (selection.empty || !editor.isFocused) {
        setState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }
      const selectedText = editor.state.doc.textBetween(selection.from, selection.to, '\n').trim();
      if (!selectedText) {
        setState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }
      const start = editor.view.coordsAtPos(selection.from);
      const end = editor.view.coordsAtPos(selection.to);
      setState({
        visible: true,
        top: Math.max(12, Math.min(start.top, end.top) - 42),
        left: (start.left + end.right) / 2,
        selectedText,
      });
    };

    editor.on('selectionUpdate', update);
    editor.on('blur', update);
    return () => {
      editor.off('selectionUpdate', update);
      editor.off('blur', update);
    };
  }, [editor, actions]);

  if (!state.visible || actions.length === 0) return null;

  return (
    <div
      role="toolbar"
      aria-label="选区快捷动作"
      style={{ top: state.top, left: state.left }}
      className="fixed z-30 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-[var(--line)] bg-[var(--card)] px-1.5 py-1 shadow-[var(--shadow)]"
    >
      {actions.map((action) => (
        <button
          key={action.id}
          type="button"
          onMouseDown={(event) => {
            event.preventDefault();
            action.onSelect(state.selectedText);
          }}
          className="rounded px-2 py-1 text-[12px] text-[var(--ink)] transition-colors hover:bg-[var(--hover)]"
        >
          {action.label}
        </button>
      ))}
    </div>
  );
}
