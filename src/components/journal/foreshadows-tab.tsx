import {
  AlertTriangle,
  ChevronDown,
  ChevronRight,
  Diamond,
  Link2,
  Pencil,
  Plus,
  Search,
  Trash2,
  Unlink,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/ui/button';
import { createAnchorFromEditorSelection } from '@/editor/softAnchor';
import { cn } from '@/lib/utils';
import { dispatchPanelAction } from '@/services/ipc';
import { toast } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useJournalStore } from '@/stores/journal';
import { useWorkbenchStore } from '@/stores/workbench';
import type {
  ForeshadowAnchorRole,
  ForeshadowItem,
  ForeshadowStatus,
} from '@/types/ipc';
import {
  buildBookOrderIndex,
  buildForeshadowChain,
  computeForeshadowPendingSpan,
} from '@/utils/foreshadowChain';
import { jumpToTextAnchor } from '@/utils/journalJump';

const STATUS_META: Record<ForeshadowStatus, { label: string; sigil: string; badgeClass: string }> = {
  open: { label: '未回收', sigil: '◆', badgeClass: 'mewse-j-badge-open' },
  resolved: { label: '已回收', sigil: '◇', badgeClass: 'mewse-j-badge-resolved' },
  setup: { label: '纯铺垫', sigil: '•', badgeClass: 'mewse-j-badge-setup' },
};

const ROLE_META: Record<ForeshadowAnchorRole, { label: string; pillClass: string }> = {
  plant: { label: '埋设', pillClass: 'bg-[var(--tag-bg)] text-[var(--tag-ink)]' },
  hint: { label: '铺垫', pillClass: 'bg-[var(--hover)] text-[var(--ink)]' },
  payoff: { label: '回收', pillClass: 'bg-[var(--tag-done-bg)] text-[var(--sync-ok)]' },
};

/**
 * 手账「伏笔」页签（V2-S2-FR-4.1 / 4.2 / 4.3）：
 * - 支持宏观伏笔备忘新建、关键词搜索、三态筛选（未回收/纯铺垫/已回收）与「按暗线」分组；
 * - 展开单条展示按当前目录顺序自动串联的「埋设 → 铺垫 → 回收」足迹链及相邻章距；
 * - 拆章/并章/调序后足迹链顺序与未回收跨章提示自动随目录刷新。
 */
export function ForeshadowsTab() {
  // 浅比较避免 `?? []` 每次返回新数组导致快照永不相等（无限重渲染）。
  const foreshadows = useJournalStore(
    useShallow((s) => s.data?.foreshadows ?? []),
  );
  const fsStatusFilter = useJournalStore((s) => s.fsStatusFilter);
  const fsGroupByArc = useJournalStore((s) => s.fsGroupByArc);
  const fsSearch = useJournalStore((s) => s.fsSearch);
  const expandedFsIds = useJournalStore((s) => s.expandedFsIds);
  const setFsStatusFilter = useJournalStore((s) => s.setFsStatusFilter);
  const toggleFsGroupByArc = useJournalStore((s) => s.toggleFsGroupByArc);
  const setFsSearch = useJournalStore((s) => s.setFsSearch);
  const toggleFsExpanded = useJournalStore((s) => s.toggleFsExpanded);
  const createForeshadow = useJournalStore((s) => s.createForeshadow);
  const updateForeshadow = useJournalStore((s) => s.updateForeshadow);
  const cycleForeshadowStatus = useJournalStore((s) => s.cycleForeshadowStatus);
  const rebindForeshadowAnchor = useJournalStore((s) => s.rebindForeshadowAnchor);
  const removeForeshadowAnchor = useJournalStore((s) => s.removeForeshadowAnchor);
  const deleteForeshadow = useJournalStore((s) => s.deleteForeshadow);

  const tree = useWorkbenchStore((s) => s.tree);

  const [showMacroCreate, setShowMacroCreate] = useState(false);
  const [macroTitle, setMacroTitle] = useState('');
  const [macroArcTag, setMacroArcTag] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editArcTag, setEditArcTag] = useState('');
  const [editTruth, setEditTruth] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);

  const orderIndex = useMemo(() => buildBookOrderIndex(tree), [tree]);

  const filtered = useMemo(() => {
    const q = fsSearch.trim().toLowerCase();
    return foreshadows.filter((f) => {
      if (fsStatusFilter !== 'all' && f.status !== fsStatusFilter) return false;
      if (!q) return true;
      return `${f.title} ${f.truth} ${f.arcTag} ${f.notes}`.toLowerCase().includes(q);
    });
  }, [foreshadows, fsStatusFilter, fsSearch]);

  const arcGroups = useMemo(() => {
    if (!fsGroupByArc) return null;
    const map = new Map<string, ForeshadowItem[]>();
    for (const item of filtered) {
      const key = item.arcTag.trim() || '未归类暗线';
      const bucket = map.get(key) ?? [];
      bucket.push(item);
      map.set(key, bucket);
    }
    return [...map.entries()];
  }, [filtered, fsGroupByArc]);

  const handleCreateMacro = async () => {
    const title = macroTitle.trim();
    if (!title) return;
    await createForeshadow({
      title,
      arcTag: macroArcTag.trim(),
      status: 'open',
      anchor: null,
    });
    setMacroTitle('');
    setMacroArcTag('');
    setShowMacroCreate(false);
    toast(`已新建伏笔「${title}」`, 'success');
  };

  const startEdit = (fs: ForeshadowItem) => {
    setEditingId(fs.id);
    setEditTitle(fs.title);
    setEditArcTag(fs.arcTag);
    setEditTruth(fs.truth);
    setConfirmDeleteId(null);
  };

  const commitEdit = async (id: string) => {
    const title = editTitle.trim();
    if (!title) return;
    await updateForeshadow(id, {
      title,
      arcTag: editArcTag,
      truth: editTruth,
    });
    setEditingId(null);
    toast('伏笔已更新', 'success');
  };

  const handleRebindAnchor = async (fsId: string, anchorId: string) => {
    if (useJournalStore.getState().isStandaloneWindow) {
      await dispatchPanelAction(
        { type: 'rebind-foreshadow', foreshadowId: fsId, anchorId },
        true,
      );
      return;
    }
    const session = useDocumentSessionStore.getState();
    const editor = session.activeEditor;
    const targetDocId = session.activeDocId;
    if (!editor || editor.isDestroyed || !targetDocId) {
      toast('请先打开章节并在正文中选中目标文句', 'info');
      return;
    }
    const { from, to, empty } = editor.state.selection;
    if (empty) {
      toast('请先在正文中拖选要绑定的片段', 'info');
      return;
    }
    const anchor = createAnchorFromEditorSelection(
      targetDocId,
      editor.state.doc,
      from,
      to,
      'range',
    );
    await rebindForeshadowAnchor(fsId, anchorId, anchor);
    toast('已重新锚定伏笔节点至当前选区', 'success');
  };

  const renderCard = (fs: ForeshadowItem) => {
    const meta = STATUS_META[fs.status];
    const expanded = expandedFsIds.includes(fs.id);
    const chain = buildForeshadowChain(fs, orderIndex);
    const pendingSpan = computeForeshadowPendingSpan(fs, orderIndex);
    const isEditing = editingId === fs.id;
    const isConfirmingDelete = confirmDeleteId === fs.id;

    return (
      <article
        key={fs.id}
        data-fs-card={fs.id}
        className={cn(
          'rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--card)] px-3 py-2.5 transition-colors hover:border-[var(--line-strong)]',
          fs.status === 'resolved' && 'opacity-72',
        )}
      >
        <div
          role="button"
          tabIndex={0}
          aria-expanded={expanded}
          data-fs-toggle={fs.id}
          onClick={() => toggleFsExpanded(fs.id)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' || e.key === ' ') {
              e.preventDefault();
              toggleFsExpanded(fs.id);
            }
          }}
          className="flex cursor-pointer items-center gap-1.5 text-left"
        >
          {expanded ? (
            <ChevronDown className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
          )}
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold text-[var(--ink)]">
            {meta.sigil} {fs.title}
          </span>
          <span className={cn('shrink-0 rounded px-1.5 py-0.5 text-[10.5px] font-medium', meta.badgeClass)}>
            {meta.label}
          </span>
        </div>

        <div className="mt-1.5 flex items-center justify-between gap-2">
          <div className="flex min-w-0 flex-wrap items-center gap-1.5">
            {fs.arcTag ? (
              <span className="rounded bg-[var(--hover)] px-1.5 py-0.5 text-[10.5px] text-[var(--muted)]">
                #{fs.arcTag}
              </span>
            ) : null}
            <span className="text-[11px] text-[var(--muted)]">{chain.length} 处足迹</span>
            {pendingSpan !== null && pendingSpan > 0 ? (
              <span className="text-[11px] font-medium text-[var(--p-action)]">
                已跨 {pendingSpan} 章未回收
              </span>
            ) : null}
          </div>

          <div className="flex shrink-0 items-center gap-0.5">
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                void cycleForeshadowStatus(fs.id);
              }}
              title="切换伏笔状态"
              className="rounded border border-[var(--line)] px-1.5 py-0.5 text-[10.5px] text-[var(--muted)] transition-colors hover:border-[var(--line-strong)] hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              切状态
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                if (isEditing) setEditingId(null);
                else startEdit(fs);
              }}
              title="编辑伏笔"
              aria-label="编辑伏笔"
              className="flex size-6 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <Pencil className="size-3" aria-hidden />
            </button>
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                setConfirmDeleteId(isConfirmingDelete ? null : fs.id);
              }}
              title="删除伏笔"
              aria-label="删除伏笔"
              className="flex size-6 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--danger)]"
            >
              <Trash2 className="size-3" aria-hidden />
            </button>
          </div>
        </div>

        {isConfirmingDelete ? (
          <div className="mewse-danger-box mt-2 flex items-center justify-between gap-2 rounded-[var(--r-sm)] border px-2.5 py-1.5 text-[11.5px]">
            <span className="text-[var(--danger)]">直接删除此伏笔及锚点标记？</span>
            <div className="flex shrink-0 gap-1">
              <button
                type="button"
                onClick={() => setConfirmDeleteId(null)}
                className="rounded px-1.5 py-0.5 text-[var(--muted)] hover:bg-[var(--hover)]"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => {
                  void deleteForeshadow(fs.id);
                  setConfirmDeleteId(null);
                  toast('伏笔已删除', 'info');
                }}
                className="rounded bg-[var(--danger)] px-2 py-0.5 text-white"
              >
                删除
              </button>
            </div>
          </div>
        ) : null}

        {isEditing ? (
          <div className="mt-2 space-y-1.5 border-t border-[var(--line)] pt-2">
            <input
              type="text"
              value={editTitle}
              onChange={(e) => setEditTitle(e.target.value)}
              placeholder="伏笔名称"
              className="mewse-input-field h-7 w-full rounded-[var(--r-sm)] border border-[var(--line-strong)] bg-[var(--paper)] px-2 text-[12px] text-[var(--ink)] focus:outline-none"
            />
            <input
              type="text"
              value={editArcTag}
              onChange={(e) => setEditArcTag(e.target.value)}
              placeholder="暗线标签（选填）"
              className="mewse-input-field h-7 w-full rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--paper)] px-2 text-[12px] text-[var(--ink)] focus:outline-none"
            />
            <input
              type="text"
              value={editTruth}
              onChange={(e) => setEditTruth(e.target.value)}
              placeholder="真实谜底或备注（选填）"
              className="mewse-input-field h-7 w-full rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--paper)] px-2 text-[12px] text-[var(--ink)] focus:outline-none"
            />
            <div className="flex justify-end gap-1.5">
              <Button variant="secondary" size="sm" onClick={() => setEditingId(null)}>
                取消
              </Button>
              <Button variant="primary" size="sm" onClick={() => void commitEdit(fs.id)}>
                保存
              </Button>
            </div>
          </div>
        ) : fs.truth ? (
          <p className="m-0 mt-1.5 text-[12px] leading-[1.5] text-[var(--muted)]">{fs.truth}</p>
        ) : null}

        {expanded ? (
          <div className="mt-2.5 space-y-1.5 border-t border-dashed border-[var(--line)] pt-2">
            {chain.length === 0 ? (
              <div className="rounded border border-dashed border-[var(--line)] py-2.5 text-center text-[11.5px] text-[var(--muted)]">
                宏观伏笔备忘，可在正文选中片段后右键「埋为伏笔 → 挂接已有」
              </div>
            ) : (
              chain.map((node, idx) => {
                const roleMeta = ROLE_META[node.anchor.role] ?? ROLE_META.hint;
                const docLabel = node.location?.displayLabel ?? '已移除文档';
                return (
                  <div key={node.anchor.id} className="space-y-1">
                    {idx > 0 && node.gapFromPrev !== null ? (
                      <div className="pl-3 text-[10.5px] text-[var(--muted)]">
                        {node.gapFromPrev === 0 ? '↓ 同章后续' : `↓ 相隔 ${node.gapFromPrev} 章`}
                      </div>
                    ) : null}

                    <div className="group flex items-start gap-2 rounded-[5px] bg-[var(--paper)] px-2 py-1.5 transition-colors hover:bg-[var(--hover)]">
                      <button
                        type="button"
                        onClick={() => void jumpToTextAnchor(node.anchor.anchor)}
                        className="flex min-w-0 flex-1 items-start gap-2 text-left"
                      >
                        <span
                          className={cn(
                            'mt-0.5 shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium',
                            roleMeta.pillClass,
                          )}
                        >
                          {roleMeta.label}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1 text-[11.5px] font-medium text-[var(--ink)]">
                            <span className="truncate">{docLabel}</span>
                            {node.anchor.anchor.orphaned ? (
                              <span className="mewse-j-badge-orphan inline-flex shrink-0 items-center gap-0.5 rounded px-1 py-0 text-[9.5px]">
                                <AlertTriangle className="size-2.5" aria-hidden />
                                游离
                              </span>
                            ) : null}
                          </div>
                          <div className="truncate text-[11.5px] text-[var(--muted)]">
                            {node.anchor.anchor.quote}
                          </div>
                          {node.anchor.note ? (
                            <div className="mt-0.5 truncate text-[11px] text-[var(--muted)]/85">
                              {node.anchor.note}
                            </div>
                          ) : null}
                        </div>
                      </button>

                      <div className="flex shrink-0 items-center gap-0.5">
                        {node.anchor.anchor.orphaned ? (
                          <button
                            type="button"
                            onClick={() => void handleRebindAnchor(fs.id, node.anchor.id)}
                            title="重新锚定至当前选区"
                            aria-label="重新锚定此伏笔节点"
                            className="flex size-5 items-center justify-center rounded text-[var(--p-action)] hover:bg-[var(--card)]"
                          >
                            <Link2 className="size-3" aria-hidden />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => void removeForeshadowAnchor(fs.id, node.anchor.id)}
                          title="移除此正文锚点"
                          aria-label="移除此正文锚点"
                          className="flex size-5 items-center justify-center rounded text-[var(--muted)] opacity-0 transition-opacity hover:text-[var(--danger)] group-hover:opacity-100 focus-visible:opacity-100"
                        >
                          <Unlink className="size-3" aria-hidden />
                        </button>
                      </div>
                    </div>
                  </div>
                );
              })
            )}
          </div>
        ) : null}
      </article>
    );
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2.5">
      <div className="flex items-center gap-1.5">
        <div className="relative min-w-0 flex-1">
          <Search
            className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[var(--muted)]"
            aria-hidden
          />
          <input
            type="search"
            value={fsSearch}
            onChange={(e) => setFsSearch(e.target.value)}
            aria-label="搜索伏笔或暗线"
            placeholder="搜索伏笔或暗线…"
            className="mewse-input-field h-8 w-full rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--paper)] pl-8 pr-2.5 text-[12px] text-[var(--ink)] placeholder:text-[var(--muted)]/75 focus:outline-none"
          />
        </div>
        <Button
          variant="primary"
          size="sm"
          onClick={() => setShowMacroCreate((prev) => !prev)}
          title="新建宏观伏笔备忘"
        >
          <Plus className="size-3.5" aria-hidden />
          新建
        </Button>
      </div>

      {showMacroCreate ? (
        <div className="space-y-1.5 rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[var(--card)] p-2.5">
          <input
            type="text"
            value={macroTitle}
            autoFocus
            onChange={(e) => setMacroTitle(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.nativeEvent.isComposing && e.keyCode !== 229) {
                e.preventDefault();
                void handleCreateMacro();
              } else if (e.key === 'Escape') {
                setShowMacroCreate(false);
              }
            }}
            placeholder="输入宏观伏笔线索，回车添加…"
            className="mewse-input-field h-8 w-full rounded-[var(--r-sm)] border border-[var(--line-strong)] bg-[var(--paper)] px-2.5 text-[12px] text-[var(--ink)] focus:outline-none"
          />
          <div className="flex items-center gap-1.5">
            <input
              type="text"
              value={macroArcTag}
              onChange={(e) => setMacroArcTag(e.target.value)}
              placeholder="暗线标签（选填）"
              className="mewse-input-field h-7 min-w-0 flex-1 rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--paper)] px-2 text-[11.5px] text-[var(--ink)] focus:outline-none"
            />
            <Button variant="secondary" size="sm" onClick={() => setShowMacroCreate(false)}>
              取消
            </Button>
            <Button variant="primary" size="sm" onClick={() => void handleCreateMacro()}>
              添加
            </Button>
          </div>
        </div>
      ) : null}

      <div className="flex items-center justify-between gap-1.5">
        <div className="flex flex-wrap items-center gap-1">
          {(['all', 'open', 'setup', 'resolved'] as const).map((st) => {
            const label =
              st === 'all' ? '全部' : STATUS_META[st].label;
            const active = fsStatusFilter === st;
            return (
              <button
                key={st}
                type="button"
                onClick={() => setFsStatusFilter(st)}
                className={cn(
                  'rounded-full border px-2 py-0.5 text-[11px] transition-colors',
                  active
                    ? 'border-[var(--p-action)] bg-[var(--tag-bg)] font-medium text-[var(--tag-ink)]'
                    : 'border-[var(--line)] bg-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                )}
              >
                {label}
              </button>
            );
          })}
        </div>

        <button
          type="button"
          onClick={toggleFsGroupByArc}
          aria-pressed={fsGroupByArc}
          className={cn(
            'shrink-0 rounded-[var(--r-sm)] border px-2 py-0.5 text-[11px] transition-colors',
            fsGroupByArc
              ? 'border-[var(--p-action)] bg-[var(--tag-bg)] font-medium text-[var(--tag-ink)]'
              : 'border-[var(--line)] text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
          )}
        >
          按暗线
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-2 rounded-[var(--r-md)] border border-dashed border-[var(--line)] px-4 py-10 text-center text-[12px] text-[var(--muted)]">
            <Diamond className="size-4 opacity-70" aria-hidden />
            <span>暂无伏笔记录，在正文选中片段右键「埋为伏笔」或点击上方新建</span>
          </div>
        ) : arcGroups ? (
          arcGroups.map(([arcName, items]) => (
            <div key={arcName} className="space-y-1.5">
              <div className="flex items-center justify-between px-1 pt-1 text-[11.5px] font-semibold text-[var(--muted)]">
                <span>#{arcName}</span>
                <span>{items.length}</span>
              </div>
              {items.map(renderCard)}
            </div>
          ))
        ) : (
          filtered.map(renderCard)
        )}
      </div>
    </div>
  );
}
