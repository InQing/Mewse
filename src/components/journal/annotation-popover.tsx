import { AlertTriangle, Check, Link2, Trash2, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { toast } from '@/stores';
import { useJournalStore } from '@/stores/journal';
import type { AnnotationItem, AnnotationType, TextAnchor } from '@/types/ipc';

export type AnnotationPopoverState =
  | {
      mode: 'create';
      x: number;
      y: number;
      anchor: TextAnchor;
      defaultType?: AnnotationType;
    }
  | {
      mode: 'edit';
      x: number;
      y: number;
      annotationId: string;
    };

const ANN_TYPES: Array<{ id: AnnotationType; label: string; hint: string }> = [
  { id: 'fix', label: '待修', hint: '润色、重写或逻辑调整' },
  { id: 'check', label: '待查', hint: '查资料或核对前文设定' },
  { id: 'note', label: '脂批', hint: '吐槽弹幕与随笔（不进待办）' },
];

/**
 * 原位批注轻浮卡（V2-S2-FR-3.1）：
 * - 支持划词批注与段落批注创建、三类快速切换、查看编辑、标记解决与删除；
 * - 游离态支持一键重锚定至当前选区。
 */
export function AnnotationPopover({
  state,
  currentSelectionAnchor,
  onClose,
}: {
  state: AnnotationPopoverState | null;
  currentSelectionAnchor: TextAnchor | null;
  onClose: () => void;
}) {
  // `?? []` 每次调用都会新建数组，Zustand 按引用比较会判定“快照已变”，
  // 进而触发 useSyncExternalStore 无限重渲染（Maximum update depth exceeded）。
  // 因此用浅比较让「内容相等」的数组保持稳定引用。
  const annotations = useJournalStore(
    useShallow((s) => s.data?.annotations ?? []),
  );
  const addAnnotation = useJournalStore((s) => s.addAnnotation);
  const updateAnnotation = useJournalStore((s) => s.updateAnnotation);
  const toggleAnnotationResolved = useJournalStore((s) => s.toggleAnnotationResolved);
  const rebindAnnotationAnchor = useJournalStore((s) => s.rebindAnnotationAnchor);
  const deleteAnnotation = useJournalStore((s) => s.deleteAnnotation);

  const editItem: AnnotationItem | null =
    state?.mode === 'edit'
      ? (annotations.find((a) => a.id === state.annotationId) ?? null)
      : null;

  const [annType, setAnnType] = useState<AnnotationType>('fix');
  const [content, setContent] = useState('');
  const [coords, setCoords] = useState({ left: 0, top: 0 });
  const popRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (!state) return;
    if (state.mode === 'create') {
      setAnnType(state.defaultType ?? 'fix');
      setContent('');
    } else if (editItem) {
      setAnnType(editItem.type);
      setContent(editItem.content);
    }
    const timer = window.setTimeout(() => {
      textareaRef.current?.focus();
    }, 20);
    return () => window.clearTimeout(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  useLayoutEffect(() => {
    if (!state) return;
    const el = popRef.current;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const w = el?.offsetWidth || 328;
    const h = el?.offsetHeight || 270;
    const left = Math.max(10, Math.min(state.x, vw - w - 10));
    const top = Math.max(10, Math.min(state.y, vh - h - 10));
    setCoords({ left, top });
  }, [state, annType]);

  useEffect(() => {
    if (!state) return;
    const onPointerDown = (ev: MouseEvent) => {
      if (popRef.current && popRef.current.contains(ev.target as Node)) return;
      onClose();
    };
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        ev.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('mousedown', onPointerDown, true);
    window.addEventListener('keydown', onKeyDown, true);
    return () => {
      window.removeEventListener('mousedown', onPointerDown, true);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [state, onClose]);

  if (!state || typeof document === 'undefined') return null;
  if (state.mode === 'edit' && !editItem) return null;

  const anchor = state.mode === 'create' ? state.anchor : editItem!.anchor;
  const quoteText = anchor.quote.trim();
  const titleText =
    state.mode === 'edit'
      ? '编辑批注'
      : anchor.kind === 'paragraph'
        ? '给本段添加批注'
        : '添加划词批注';

  const handleSubmit = async () => {
    const trimmed = content.trim();
    if (!trimmed) {
      textareaRef.current?.focus();
      return;
    }
    if (state.mode === 'create') {
      await addAnnotation({
        docId: state.anchor.docId,
        type: annType,
        content: trimmed,
        anchor: state.anchor,
      });
      const label = ANN_TYPES.find((t) => t.id === annType)?.label ?? '批注';
      toast(`已添加${label}批注`, 'success');
    } else if (editItem) {
      await updateAnnotation(editItem.id, { type: annType, content: trimmed });
      toast('批注已更新', 'success');
    }
    onClose();
  };

  return createPortal(
    <div
      ref={popRef}
      role="dialog"
      aria-label={titleText}
      data-annotation-popover="true"
      style={{ left: coords.left, top: coords.top }}
      onContextMenu={(e) => e.preventDefault()}
      className="mewse-popover-enter fixed z-[75] flex w-[328px] flex-col gap-2.5 rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[var(--card)] p-3.5 shadow-[var(--shadow)]"
    >
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <span className="text-[13px] font-semibold text-[var(--ink)]">{titleText}</span>
          {anchor.orphaned ? (
            <span className="mewse-j-badge-orphan inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px] font-medium">
              <AlertTriangle className="size-3" aria-hidden />
              原文已变更
            </span>
          ) : null}
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label="关闭批注浮卡"
          className="flex size-6 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>

      {quoteText ? (
        <div className="line-clamp-2 rounded-[5px] border-l-2 border-[var(--p-action)] bg-[var(--sidebar)] px-2.5 py-1.5 text-[12px] leading-[1.5] text-[var(--muted)]">
          {quoteText}
        </div>
      ) : null}

      {anchor.orphaned && editItem && currentSelectionAnchor ? (
        <button
          type="button"
          onClick={() => {
            void rebindAnnotationAnchor(editItem.id, currentSelectionAnchor).then(() => {
              toast('已重新锚定至当前选区', 'success');
            });
          }}
          className="flex items-center justify-center gap-1.5 rounded-[var(--r-sm)] border border-[var(--line-strong)] bg-[var(--paper)] px-2.5 py-1.5 text-[12px] font-medium text-[var(--p-action)] transition-colors hover:bg-[var(--hover)]"
        >
          <Link2 className="size-3.5" aria-hidden />
          重新锚定至当前选区
        </button>
      ) : null}

      <div role="radiogroup" aria-label="批注类型" className="flex flex-wrap gap-1.5">
        {ANN_TYPES.map((item) => {
          const active = annType === item.id;
          return (
            <button
              key={item.id}
              type="button"
              role="radio"
              aria-checked={active}
              title={item.hint}
              data-ann-pill={item.id}
              onClick={() => setAnnType(item.id)}
              className={cn(
                'h-[26px] rounded-full border px-2.5 text-[12px] transition-colors',
                active
                  ? item.id === 'fix'
                    ? 'mewse-ann-pill-active-fix'
                    : item.id === 'check'
                      ? 'mewse-ann-pill-active-check'
                      : 'mewse-ann-pill-active-note'
                  : 'border-[var(--line)] bg-[var(--paper)] text-[var(--muted)] hover:border-[var(--line-strong)] hover:text-[var(--ink)]',
              )}
            >
              {item.label}
            </button>
          );
        })}
      </div>

      <textarea
        ref={textareaRef}
        value={content}
        onChange={(e) => setContent(e.target.value)}
        onKeyDown={(e) => {
          if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
            e.preventDefault();
            void handleSubmit();
          }
        }}
        placeholder="写下修稿意见、待查事项或一句脂批…"
        className="mewse-input-field min-h-[78px] w-full resize-y rounded-[var(--r-sm)] border border-[var(--line-strong)] bg-[var(--paper)] px-2.5 py-2 text-[12.5px] leading-[1.6] text-[var(--ink)] placeholder:text-[var(--muted)]/75 focus:outline-none"
      />

      <div className="flex items-center justify-between gap-2">
        {editItem ? (
          <button
            type="button"
            onClick={() => {
              void deleteAnnotation(editItem.id);
              toast('批注已删除', 'info');
              onClose();
            }}
            className="flex h-7 items-center gap-1 rounded-[var(--r-sm)] px-2 text-[12px] text-[var(--danger)] transition-colors hover:bg-[var(--hover)]"
          >
            <Trash2 className="size-3.5" aria-hidden />
            删除
          </button>
        ) : (
          <span />
        )}

        <div className="flex items-center gap-1.5">
          {editItem && annType !== 'note' ? (
            <Button
              variant="secondary"
              size="sm"
              onClick={() => {
                void toggleAnnotationResolved(editItem.id);
                toast(editItem.resolved ? '已重新打开批注' : '已标记为已解决', 'success');
                onClose();
              }}
            >
              <Check className="size-3.5" aria-hidden />
              {editItem.resolved ? '重开' : '解决'}
            </Button>
          ) : null}
          <Button variant="primary" size="sm" onClick={() => void handleSubmit()}>
            {editItem ? '保存' : '添加'}
          </Button>
        </div>
      </div>
    </div>,
    document.body,
  );
}
