import type { Editor } from '@tiptap/core';
import { useEffect, useState } from 'react';

import type { BubbleMenuAction } from '@/editor/extensions/slots/types';

/**
 * 选区气泡菜单扩展槽位组件（V2 正文选区一键收录 / V3 局部诊断）。
 *
 * `actions` 为空或 `disabled` 时保持隐身，保证专注写作零干扰。
 */
export function BubbleMenuSlot({
  editor,
  actions = [],
  disabled = false,
  maxLength = 24,
}: {
  editor: Editor | null;
  actions?: BubbleMenuAction[];
  disabled?: boolean;
  maxLength?: number;
}) {
  const [state, setState] = useState<{
    visible: boolean;
    top: number;
    left: number;
    selectedText: string;
  }>({ visible: false, top: 0, left: 0, selectedText: '' });

  useEffect(() => {
    if (!editor || actions.length === 0 || disabled) {
      setState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
      return;
    }

    const update = () => {
      const { selection } = editor.state;
      if (selection.empty || !editor.isFocused) {
        setState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }
      const selectedText = editor.state.doc
        .textBetween(selection.from, selection.to, '\n')
        .trim()
        .replace(/\s+/g, ' ');
      if (!selectedText || selectedText.length > maxLength) {
        setState((prev) => (prev.visible ? { ...prev, visible: false } : prev));
        return;
      }
      const start = editor.view.coordsAtPos(selection.from);
      const end = editor.view.coordsAtPos(selection.to);
      const rawLeft = (start.left + end.right) / 2;
      const vw = typeof window !== 'undefined' ? window.innerWidth : 1200;
      const clampedLeft = Math.max(110, Math.min(rawLeft, vw - 110));
      const rawTop = Math.min(start.top, end.top) - 42;
      const clampedTop = rawTop < 12 ? Math.max(start.bottom, end.bottom) + 8 : rawTop;
      setState({
        visible: true,
        top: clampedTop,
        left: clampedLeft,
        selectedText,
      });
    };

    editor.on('selectionUpdate', update);
    editor.on('blur', update);
    return () => {
      editor.off('selectionUpdate', update);
      editor.off('blur', update);
    };
  }, [editor, actions, disabled, maxLength]);

  if (!state.visible || actions.length === 0 || disabled) return null;

  return (
    <div
      role="toolbar"
      aria-label="选区快捷动作"
      style={{ top: state.top, left: state.left }}
      className="fixed z-30 flex -translate-x-1/2 items-center gap-1 rounded-lg border border-[var(--line-strong)] bg-[var(--card)] px-1.5 py-1 shadow-[var(--shadow-card)]"
    >
      {actions.map((action, idx) => (
        <span key={action.id} className="flex items-center">
          {idx > 0 ? <span className="mx-0.5 h-3.5 w-px bg-[var(--line)]" aria-hidden /> : null}
          <button
            type="button"
            onMouseDown={(event) => {
              event.preventDefault();
              action.onSelect(state.selectedText);
              setState((prev) => ({ ...prev, visible: false }));
            }}
            className="rounded px-2 py-1 text-[12px] text-[var(--ink)] transition-colors hover:bg-[var(--hover)]"
          >
            {action.label}
          </button>
        </span>
      ))}
    </div>
  );
}
