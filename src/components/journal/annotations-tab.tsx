import {
  AlertTriangle,
  Check,
  Link2,
  MessageSquare,
  Pencil,
  RotateCcw,
  Trash2,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/ui/button';
import { createAnchorFromEditorSelection } from '@/editor/softAnchor';
import { formatEditedAt } from '@/lib/format';
import { cn } from '@/lib/utils';
import { toast } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useJournalStore } from '@/stores/journal';
import { useWorkbenchStore } from '@/stores/workbench';
import type { AnnotationItem, AnnotationType } from '@/types/ipc';
import { buildBookOrderIndex, getDocumentDocDisplayLabel } from '@/utils/foreshadowChain';
import { jumpToTextAnchor } from '@/utils/journalJump';

const TYPE_META: Record<AnnotationType, { label: string; badgeClass: string }> = {
  fix: { label: '待修', badgeClass: 'mewse-j-badge-fix' },
  check: { label: '待查', badgeClass: 'mewse-j-badge-check' },
  note: { label: '脂批', badgeClass: 'mewse-j-badge-note' },
};

/**
 * 手账「批注」页签（V2-S2-FR-3.3）：
 * - 支持「本章（含脂批）」↔「全书待办（仅未解决 待修/待查）」切换；
 * - 支持按类型筛选、跨章一键高亮跳转、原地编辑改类、解决/重开、删除与游离态重锚定。
 */
export function AnnotationsTab() {
  // 浅比较避免 `?? []` 每次返回新数组导致快照永不相等（无限重渲染）。
  const annotations = useJournalStore(
    useShallow((s) => s.data?.annotations ?? []),
  );
  const annScope = useJournalStore((s) => s.annScope);
  const annTypeFilter = useJournalStore((s) => s.annTypeFilter);
  const setAnnScope = useJournalStore((s) => s.setAnnScope);
  const setAnnTypeFilter = useJournalStore((s) => s.setAnnTypeFilter);
  const toggleAnnotationResolved = useJournalStore((s) => s.toggleAnnotationResolved);
  const updateAnnotation = useJournalStore((s) => s.updateAnnotation);
  const rebindAnnotationAnchor = useJournalStore((s) => s.rebindAnnotationAnchor);
  const deleteAnnotation = useJournalStore((s) => s.deleteAnnotation);

  const activeDocId = useWorkbenchStore((s) => s.activeDocId);
  const tree = useWorkbenchStore((s) => s.tree);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editType, setEditType] = useState<AnnotationType>('fix');
  const [editContent, setEditContent] = useState('');

  const orderIndex = useMemo(() => buildBookOrderIndex(tree), [tree]);

  const todoCount = useMemo(
    () => annotations.filter((a) => !a.resolved && a.type !== 'note').length,
    [annotations],
  );

  const filteredList = useMemo(() => {
    const items = annotations.filter((a) => {
      if (annScope === 'chapter') {
        if (!activeDocId || a.docId !== activeDocId) return false;
      } else {
        if (a.resolved || a.type === 'note') return false;
      }
      if (annTypeFilter !== 'all' && a.type !== annTypeFilter) return false;
      return true;
    });

    return [...items].sort((a, b) => {
      if (annScope === 'todo') {
        const oa = orderIndex.byDocId.get(a.docId)?.sortOrder ?? Number.MAX_SAFE_INTEGER;
        const ob = orderIndex.byDocId.get(b.docId)?.sortOrder ?? Number.MAX_SAFE_INTEGER;
        if (oa !== ob) return oa - ob;
      }
      if (a.resolved !== b.resolved) return Number(a.resolved) - Number(b.resolved);
      if (a.anchor.orphaned !== b.anchor.orphaned) return Number(a.anchor.orphaned) - Number(b.anchor.orphaned);
      if (a.anchor.start !== b.anchor.start) return a.anchor.start - b.anchor.start;
      return b.createdAt - a.createdAt;
    });
  }, [annotations, annScope, annTypeFilter, activeDocId, orderIndex]);

  const startEdit = (ann: AnnotationItem) => {
    setEditingId(ann.id);
    setEditType(ann.type);
    setEditContent(ann.content);
  };

  const commitEdit = async (id: string) => {
    const trimmed = editContent.trim();
    if (!trimmed) return;
    await updateAnnotation(id, { type: editType, content: trimmed });
    setEditingId(null);
    toast('批注已更新', 'success');
  };

  const handleRebindToSelection = async (ann: AnnotationItem) => {
    const session = useDocumentSessionStore.getState();
    const editor = session.activeEditor;
    const targetDocId = session.activeDocId;
    if (!editor || editor.isDestroyed || !targetDocId) {
      toast('请先打开章节并在正文中选中目标文句', 'info');
      return;
    }
    const { from, to, empty } = editor.state.selection;
    const anchor = createAnchorFromEditorSelection(
      targetDocId,
      editor.state.doc,
      from,
      to,
      empty ? 'paragraph' : 'range',
    );
    await rebindAnnotationAnchor(ann.id, anchor);
    toast(empty ? '已重新锚定至当前光标所在段落' : '已重新锚定至当前选区', 'success');
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div
        role="tablist"
        aria-label="批注范围"
        className="grid grid-cols-2 rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--paper)] p-0.5"
      >
        <button
          type="button"
          role="tab"
          aria-selected={annScope === 'chapter'}
          data-ann-scope="chapter"
          onClick={() => setAnnScope('chapter')}
          className={cn(
            'h-7 rounded-[4px] text-[12px] transition-colors',
            annScope === 'chapter'
              ? 'bg-[var(--card)] font-medium text-[var(--ink)] shadow-xs'
              : 'text-[var(--muted)] hover:text-[var(--ink)]',
          )}
        >
          本章
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={annScope === 'todo'}
          data-ann-scope="todo"
          onClick={() => setAnnScope('todo')}
          className={cn(
            'h-7 rounded-[4px] text-[12px] transition-colors',
            annScope === 'todo'
              ? 'bg-[var(--card)] font-medium text-[var(--ink)] shadow-xs'
              : 'text-[var(--muted)] hover:text-[var(--ink)]',
          )}
        >
          全书待办 ({todoCount})
        </button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <FilterPill
          active={annTypeFilter === 'all'}
          label="全部"
          onClick={() => setAnnTypeFilter('all')}
        />
        <FilterPill
          active={annTypeFilter === 'fix'}
          label="待修"
          onClick={() => setAnnTypeFilter('fix')}
        />
        <FilterPill
          active={annTypeFilter === 'check'}
          label="待查"
          onClick={() => setAnnTypeFilter('check')}
        />
        {annScope === 'chapter' ? (
          <FilterPill
            active={annTypeFilter === 'note'}
            label="脂批"
            onClick={() => setAnnTypeFilter('note')}
          />
        ) : null}
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
        {filteredList.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-[var(--r-md)] border border-dashed border-[var(--line)] px-4 py-10 text-center text-[12px] text-[var(--muted)]">
            <MessageSquare className="size-4 opacity-70" aria-hidden />
            <span>
              {annScope === 'todo'
                ? '全书暂无未处理的待修或待查批注'
                : '本章暂无批注，可在正文选中文字或右击段落添加'}
            </span>
          </div>
        ) : (
          filteredList.map((ann) => {
            const meta = TYPE_META[ann.type];
            const isEditing = editingId === ann.id;
            const timeLabel = formatEditedAt(ann.createdAt).replace(/编辑$/, '');
            const sourceLabel =
              annScope === 'todo'
                ? getDocumentDocDisplayLabel(ann.docId, orderIndex)
                : ann.anchor.kind === 'paragraph'
                  ? `整段 · ${timeLabel}`
                  : timeLabel;

            return (
              <article
                key={ann.id}
                data-ann-card={ann.id}
                className={cn(
                  'rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--card)] px-3 py-2.5 transition-colors hover:border-[var(--line-strong)]',
                  ann.resolved && 'opacity-70',
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    <span
                      className={cn(
                        'shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium',
                        meta.badgeClass,
                      )}
                    >
                      {meta.label}
                    </span>
                    {ann.anchor.orphaned ? (
                      <span className="mewse-j-badge-orphan inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-medium">
                        <AlertTriangle className="size-2.5" aria-hidden />
                        游离
                      </span>
                    ) : null}
                    <span className="truncate text-[11px] text-[var(--muted)]" title={sourceLabel}>
                      {sourceLabel}
                    </span>
                  </div>

                  <div className="flex shrink-0 items-center gap-0.5">
                    {ann.type !== 'note' ? (
                      <button
                        type="button"
                        onClick={() => void toggleAnnotationResolved(ann.id)}
                        title={ann.resolved ? '重新打开' : '标记已解决'}
                        aria-label={ann.resolved ? '重新打开批注' : '标记批注已解决'}
                        className={cn(
                          'flex size-6 items-center justify-center rounded transition-colors',
                          ann.resolved
                            ? 'text-[var(--sync-ok)] hover:bg-[var(--hover)]'
                            : 'text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                        )}
                      >
                        {ann.resolved ? (
                          <RotateCcw className="size-3" aria-hidden />
                        ) : (
                          <Check className="size-3.5" aria-hidden />
                        )}
                      </button>
                    ) : null}
                    <button
                      type="button"
                      onClick={() => (isEditing ? setEditingId(null) : startEdit(ann))}
                      title="编辑批注"
                      aria-label="编辑批注"
                      className="flex size-6 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                    >
                      <Pencil className="size-3" aria-hidden />
                    </button>
                    <button
                      type="button"
                      onClick={() => void deleteAnnotation(ann.id)}
                      title="删除批注"
                      aria-label="删除批注"
                      className="flex size-6 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--danger)]"
                    >
                      <Trash2 className="size-3" aria-hidden />
                    </button>
                  </div>
                </div>

                <button
                  type="button"
                  onClick={() => void jumpToTextAnchor(ann.anchor)}
                  title={ann.anchor.orphaned ? '原文已变更（游离）' : '点击跳转正文定位'}
                  className="mt-1.5 block w-full truncate rounded-[5px] border-l-2 border-[var(--line-strong)] bg-[var(--paper)] px-2 py-1 text-left text-[11.5px] text-[var(--muted)] transition-colors hover:border-[var(--p-action)] hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                >
                  {ann.anchor.quote || '（空白段落）'}
                </button>

                {ann.anchor.orphaned ? (
                  <div className="mt-1.5 flex items-center justify-between gap-2 rounded bg-[var(--warn-bg)] px-2 py-1 text-[11px] text-[var(--warn-ink)]">
                    <span>原文已变更（游离）</span>
                    <button
                      type="button"
                      onClick={() => void handleRebindToSelection(ann)}
                      className="inline-flex shrink-0 items-center gap-1 font-medium underline-offset-2 hover:underline"
                    >
                      <Link2 className="size-3" aria-hidden />
                      重锚定
                    </button>
                  </div>
                ) : null}

                {isEditing ? (
                  <div className="mt-2 space-y-2 border-t border-[var(--line)] pt-2">
                    <div className="flex gap-1.5">
                      {(['fix', 'check', 'note'] as AnnotationType[]).map((t) => (
                        <button
                          key={t}
                          type="button"
                          onClick={() => setEditType(t)}
                          className={cn(
                            'rounded-full border px-2 py-0.5 text-[11px]',
                            editType === t
                              ? t === 'fix'
                                ? 'mewse-ann-pill-active-fix'
                                : t === 'check'
                                  ? 'mewse-ann-pill-active-check'
                                  : 'mewse-ann-pill-active-note'
                              : 'border-[var(--line)] text-[var(--muted)]',
                          )}
                        >
                          {TYPE_META[t].label}
                        </button>
                      ))}
                    </div>
                    <textarea
                      value={editContent}
                      onChange={(e) => setEditContent(e.target.value)}
                      rows={2}
                      className="mewse-input-field w-full resize-y rounded-[var(--r-sm)] border border-[var(--line-strong)] bg-[var(--paper)] px-2 py-1.5 text-[12px] text-[var(--ink)] focus:outline-none"
                    />
                    <div className="flex justify-end gap-1.5">
                      <Button variant="secondary" size="sm" onClick={() => setEditingId(null)}>
                        取消
                      </Button>
                      <Button variant="primary" size="sm" onClick={() => void commitEdit(ann.id)}>
                        保存
                      </Button>
                    </div>
                  </div>
                ) : (
                  <p className="m-0 mt-1.5 whitespace-pre-wrap break-words text-[12.5px] leading-[1.55] text-[var(--ink)]">
                    {ann.content}
                  </p>
                )}
              </article>
            );
          })
        )}
      </div>
    </div>
  );
}

function FilterPill({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'rounded-full border px-2.5 py-0.5 text-[11px] transition-colors',
        active
          ? 'border-[var(--p-action)] bg-[var(--tag-bg)] font-medium text-[var(--tag-ink)]'
          : 'border-[var(--line)] bg-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
      )}
    >
      {label}
    </button>
  );
}
