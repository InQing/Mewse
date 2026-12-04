import { AlertTriangle, ExternalLink, Link2, Search, Unlink, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { toast } from '@/stores';
import { useJournalStore } from '@/stores/journal';
import { openJournalDrawer } from '@/stores/right-drawer';
import type {
  ForeshadowAnchorRole,
  ForeshadowItem,
  ForeshadowStatus,
  TextAnchor,
} from '@/types/ipc';

export type ForeshadowPopoverState =
  | {
      mode: 'create-or-attach';
      x: number;
      y: number;
      anchor: TextAnchor;
    }
  | {
      mode: 'inspect';
      x: number;
      y: number;
      foreshadowId: string;
      anchorId?: string | null;
    };

const STATUS_META: Record<ForeshadowStatus, { label: string; sigil: string; badgeClass: string }> = {
  open: { label: '未回收', sigil: '◆', badgeClass: 'mewse-j-badge-open' },
  resolved: { label: '已回收', sigil: '◇', badgeClass: 'mewse-j-badge-resolved' },
  setup: { label: '纯铺垫', sigil: '•', badgeClass: 'mewse-j-badge-setup' },
};

const ROLE_OPTIONS: Array<{ id: ForeshadowAnchorRole; label: string }> = [
  { id: 'plant', label: '埋设' },
  { id: 'hint', label: '铺垫' },
  { id: 'payoff', label: '回收' },
];

/**
 * 原位伏笔轻浮卡（V2-S2-FR-4.1 / 4.2）：
 * - 新建伏笔：仅标题必填（默认预填选中摘录），暗线与谜底选填，支持「未回收 ◆ / 纯铺垫 •」；
 * - 挂接已有：搜索并选定已有伏笔，标注 `埋设 / 铺垫 / 回收`，当向 `未回收` 伏笔挂接 `回收` 锚点时自动提供一键标为 `已回收 ◇`；
 * - 查看已有：从正文标记或右键进入，支持快速流转三态、重锚定游离节点与定位手账足迹链。
 */
export function ForeshadowPopover({
  state,
  currentSelectionAnchor,
  onClose,
}: {
  state: ForeshadowPopoverState | null;
  currentSelectionAnchor: TextAnchor | null;
  onClose: () => void;
}) {
  // 浅比较避免 `?? []` 每次返回新数组导致快照永不相等（无限重渲染）。
  const foreshadows = useJournalStore(
    useShallow((s) => s.data?.foreshadows ?? []),
  );
  const createForeshadow = useJournalStore((s) => s.createForeshadow);
  const attachForeshadowAnchor = useJournalStore((s) => s.attachForeshadowAnchor);
  const updateForeshadow = useJournalStore((s) => s.updateForeshadow);
  const rebindForeshadowAnchor = useJournalStore((s) => s.rebindForeshadowAnchor);
  const removeForeshadowAnchor = useJournalStore((s) => s.removeForeshadowAnchor);
  const setActiveTab = useJournalStore((s) => s.setActiveTab);
  const expandFs = useJournalStore((s) => s.expandFs);

  const [tabMode, setTabMode] = useState<'new' | 'attach'>('new');
  const [newTitle, setNewTitle] = useState('');
  const [newArcTag, setNewArcTag] = useState('');
  const [newTruth, setNewTruth] = useState('');
  const [newStatus, setNewStatus] = useState<'open' | 'setup'>('open');

  const [attachSearch, setAttachSearch] = useState('');
  const [targetFsId, setTargetFsId] = useState('');
  const [attachRole, setAttachRole] = useState<ForeshadowAnchorRole>('hint');
  const [attachNote, setAttachNote] = useState('');
  const [autoResolve, setAutoResolve] = useState(true);

  const [coords, setCoords] = useState({ left: 0, top: 0 });
  const popRef = useRef<HTMLDivElement | null>(null);
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!state) return;
    if (state.mode === 'create-or-attach') {
      setTabMode('new');
      setNewTitle(state.anchor.quote.trim().slice(0, 26));
      setNewArcTag('');
      setNewTruth('');
      setNewStatus('open');
      setAttachSearch('');
      setTargetFsId(foreshadows[0]?.id ?? '');
      setAttachRole('hint');
      setAttachNote('');
      setAutoResolve(true);
      const timer = window.setTimeout(() => {
        titleInputRef.current?.focus();
        titleInputRef.current?.select();
      }, 20);
      return () => window.clearTimeout(timer);
    }
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  useLayoutEffect(() => {
    if (!state) return;
    const el = popRef.current;
    const vw = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const vh = typeof window !== 'undefined' ? window.innerHeight : 800;
    const w = el?.offsetWidth || 336;
    const h = el?.offsetHeight || 320;
    const left = Math.max(10, Math.min(state.x, vw - w - 10));
    const top = Math.max(10, Math.min(state.y, vh - h - 10));
    setCoords({ left, top });
  }, [state, tabMode, attachSearch, attachRole]);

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

  const filteredForeshadows = useMemo(() => {
    const q = attachSearch.trim().toLowerCase();
    if (!q) return foreshadows;
    return foreshadows.filter((f) =>
      `${f.title} ${f.arcTag} ${f.truth}`.toLowerCase().includes(q),
    );
  }, [foreshadows, attachSearch]);

  if (!state || typeof document === 'undefined') return null;

  if (state.mode === 'inspect') {
    const fs: ForeshadowItem | undefined = foreshadows.find((f) => f.id === state.foreshadowId);
    if (!fs) return null;
    const currentAnchor = state.anchorId
      ? fs.anchors.find((a) => a.id === state.anchorId) ?? null
      : null;

    return createPortal(
      <div
        ref={popRef}
        role="dialog"
        aria-label={`伏笔详情：${fs.title}`}
        data-foreshadow-popover="true"
        style={{ left: coords.left, top: coords.top }}
        onContextMenu={(e) => e.preventDefault()}
        className="mewse-popover-enter fixed z-[75] flex w-[336px] flex-col gap-2.5 rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[var(--card)] p-3.5 shadow-[var(--shadow)]"
      >
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5">
              <span className="truncate text-[13.5px] font-semibold text-[var(--ink)]">
                {STATUS_META[fs.status].sigil} {fs.title}
              </span>
            </div>
            {fs.arcTag ? (
              <span className="mt-1 inline-block rounded bg-[var(--hover)] px-1.5 py-0.5 text-[11px] text-[var(--muted)]">
                #{fs.arcTag}
              </span>
            ) : null}
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="关闭伏笔浮卡"
            className="flex size-6 shrink-0 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>

        {fs.truth ? (
          <p className="m-0 rounded-[5px] bg-[var(--sidebar)] px-2.5 py-1.5 text-[12px] leading-[1.5] text-[var(--muted)]">
            {fs.truth}
          </p>
        ) : null}

        {currentAnchor ? (
          <div className="space-y-1.5 rounded-[5px] border border-[var(--line)] bg-[var(--paper)] px-2.5 py-2 text-[12px]">
            <div className="flex items-center justify-between gap-2">
              <span className="rounded bg-[var(--tag-bg)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--tag-ink)]">
                {ROLE_OPTIONS.find((r) => r.id === currentAnchor.role)?.label ?? '铺垫'}
              </span>
              {currentAnchor.anchor.orphaned ? (
                <span className="mewse-j-badge-orphan inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[10.5px]">
                  <AlertTriangle className="size-3" aria-hidden />
                  原文已变更
                </span>
              ) : null}
            </div>
            <div className="line-clamp-2 text-[var(--muted)]">{currentAnchor.anchor.quote}</div>
            {currentAnchor.anchor.orphaned && currentSelectionAnchor ? (
              <button
                type="button"
                onClick={() => {
                  void rebindForeshadowAnchor(
                    fs.id,
                    currentAnchor.id,
                    currentSelectionAnchor,
                  ).then(() => toast('已重新锚定至当前选区', 'success'));
                }}
                className="flex items-center gap-1 text-[11.5px] font-medium text-[var(--p-action)] hover:underline"
              >
                <Link2 className="size-3" aria-hidden />
                重新锚定至当前选区
              </button>
            ) : null}
          </div>
        ) : null}

        <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="伏笔状态">
          {(['open', 'resolved', 'setup'] as ForeshadowStatus[]).map((st) => {
            const active = fs.status === st;
            const meta = STATUS_META[st];
            return (
              <button
                key={st}
                type="button"
                role="radio"
                aria-checked={active}
                onClick={() => {
                  void updateForeshadow(fs.id, { status: st });
                }}
                className={cn(
                  'h-[26px] rounded-full border px-2.5 text-[12px] transition-colors',
                  active
                    ? 'border-[var(--p-action)] bg-[var(--tag-bg)] font-medium text-[var(--tag-ink)]'
                    : 'border-[var(--line)] bg-[var(--paper)] text-[var(--muted)] hover:border-[var(--line-strong)] hover:text-[var(--ink)]',
                )}
              >
                {meta.label} {meta.sigil}
              </button>
            );
          })}
        </div>

        <div className="flex items-center justify-between gap-2 pt-0.5">
          {currentAnchor ? (
            <button
              type="button"
              onClick={() => {
                void removeForeshadowAnchor(fs.id, currentAnchor.id);
                toast('已移除此正文伏笔锚点', 'info');
                onClose();
              }}
              className="flex h-7 items-center gap-1 rounded-[var(--r-sm)] px-2 text-[12px] text-[var(--danger)] transition-colors hover:bg-[var(--hover)]"
            >
              <Unlink className="size-3.5" aria-hidden />
              移除锚点
            </button>
          ) : (
            <span />
          )}

          <Button
            variant="primary"
            size="sm"
            onClick={() => {
              expandFs(fs.id);
              setActiveTab('foreshadows');
              openJournalDrawer();
              onClose();
            }}
          >
            <ExternalLink className="size-3.5" aria-hidden />
            查看足迹链
          </Button>
        </div>
      </div>,
      document.body,
    );
  }

  const effectiveTargetFs =
    filteredForeshadows.find((f) => f.id === targetFsId) ??
    foreshadows.find((f) => f.id === targetFsId) ??
    filteredForeshadows[0] ??
    null;

  const askAutoResolve =
    tabMode === 'attach' &&
    attachRole === 'payoff' &&
    effectiveTargetFs !== null &&
    effectiveTargetFs.status === 'open';

  const handleConfirm = async () => {
    if (tabMode === 'new') {
      const title = newTitle.trim();
      if (!title) {
        titleInputRef.current?.focus();
        return;
      }
      await createForeshadow({
        title,
        arcTag: newArcTag.trim(),
        truth: newTruth.trim(),
        status: newStatus,
        anchor: {
          role: newStatus === 'setup' ? 'hint' : 'plant',
          anchor: state.anchor,
        },
      });
      toast(`已埋下伏笔「${title}」`, 'success');
      onClose();
      return;
    }

    if (!effectiveTargetFs) return;
    await attachForeshadowAnchor(effectiveTargetFs.id, {
      role: attachRole,
      note: attachNote.trim(),
      anchor: state.anchor,
      markResolved: askAutoResolve && autoResolve,
    });
    toast(
      askAutoResolve && autoResolve
        ? `已挂接回收并标为「已回收 ◇」`
        : `已挂接至「${effectiveTargetFs.title}」`,
      'success',
    );
    onClose();
  };

  return createPortal(
    <div
      ref={popRef}
      role="dialog"
      aria-label="埋为伏笔"
      data-foreshadow-popover="true"
      style={{ left: coords.left, top: coords.top }}
      onContextMenu={(e) => e.preventDefault()}
      className="mewse-popover-enter fixed z-[75] flex w-[336px] flex-col gap-2.5 rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[var(--card)] p-3.5 shadow-[var(--shadow)]"
    >
      <div className="flex items-center justify-between gap-2">
        <div
          role="tablist"
          aria-label="伏笔操作方式"
          className="inline-flex rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--sidebar)] p-0.5"
        >
          <button
            type="button"
            role="tab"
            aria-selected={tabMode === 'new'}
            onClick={() => setTabMode('new')}
            className={cn(
              'rounded-[4px] px-2.5 py-1 text-[12px] transition-colors',
              tabMode === 'new'
                ? 'bg-[var(--card)] font-medium text-[var(--ink)] shadow-xs'
                : 'text-[var(--muted)] hover:text-[var(--ink)]',
            )}
          >
            新建伏笔
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tabMode === 'attach'}
            onClick={() => setTabMode('attach')}
            className={cn(
              'rounded-[4px] px-2.5 py-1 text-[12px] transition-colors',
              tabMode === 'attach'
                ? 'bg-[var(--card)] font-medium text-[var(--ink)] shadow-xs'
                : 'text-[var(--muted)] hover:text-[var(--ink)]',
            )}
          >
            挂接已有
          </button>
        </div>

        <button
          type="button"
          onClick={onClose}
          aria-label="关闭伏笔浮卡"
          className="flex size-6 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>

      <div className="line-clamp-2 rounded-[5px] border-l-2 border-[var(--p-action)] bg-[var(--sidebar)] px-2.5 py-1.5 text-[12px] leading-[1.5] text-[var(--muted)]">
        {state.anchor.quote}
      </div>

      {tabMode === 'new' ? (
        <div className="space-y-2">
          <input
            ref={titleInputRef}
            type="text"
            value={newTitle}
            onChange={(e) => setNewTitle(e.target.value)}
            onKeyDown={(e) => {
              if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                e.preventDefault();
                void handleConfirm();
              }
            }}
            placeholder="伏笔名称 / 表层线索（必填）"
            autoComplete="off"
            className="mewse-input-field h-8 w-full rounded-[var(--r-sm)] border border-[var(--line-strong)] bg-[var(--paper)] px-2.5 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)]/75 focus:outline-none"
          />
          <input
            type="text"
            value={newArcTag}
            onChange={(e) => setNewArcTag(e.target.value)}
            placeholder="暗线标签，如 雾港秘闻（选填）"
            autoComplete="off"
            className="mewse-input-field h-8 w-full rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--paper)] px-2.5 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)]/75 focus:outline-none"
          />
          <input
            type="text"
            value={newTruth}
            onChange={(e) => setNewTruth(e.target.value)}
            placeholder="真实谜底或补充备注（选填）"
            autoComplete="off"
            className="mewse-input-field h-8 w-full rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--paper)] px-2.5 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)]/75 focus:outline-none"
          />
          <div className="flex flex-wrap gap-1.5">
            {(['open', 'setup'] as const).map((st) => {
              const active = newStatus === st;
              const meta = STATUS_META[st];
              return (
                <button
                  key={st}
                  type="button"
                  onClick={() => setNewStatus(st)}
                  className={cn(
                    'h-[26px] rounded-full border px-2.5 text-[12px] transition-colors',
                    active
                      ? 'border-[var(--p-action)] bg-[var(--tag-bg)] font-medium text-[var(--tag-ink)]'
                      : 'border-[var(--line)] bg-[var(--paper)] text-[var(--muted)] hover:border-[var(--line-strong)] hover:text-[var(--ink)]',
                  )}
                >
                  {meta.label} {meta.sigil}
                </button>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <div className="relative">
            <Search
              className="pointer-events-none absolute left-2.5 top-1/2 size-3.5 -translate-y-1/2 text-[var(--muted)]"
              aria-hidden
            />
            <input
              type="search"
              value={attachSearch}
              onChange={(e) => setAttachSearch(e.target.value)}
              placeholder="搜索已有伏笔…"
              autoComplete="off"
              className="mewse-input-field h-8 w-full rounded-[var(--r-sm)] border border-[var(--line-strong)] bg-[var(--paper)] pl-8 pr-2.5 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)]/75 focus:outline-none"
            />
          </div>

          <div className="max-h-[128px] space-y-1 overflow-y-auto pr-0.5">
            {filteredForeshadows.length === 0 ? (
              <div className="rounded border border-dashed border-[var(--line)] py-3 text-center text-[12px] text-[var(--muted)]">
                暂无匹配的已有伏笔
              </div>
            ) : (
              filteredForeshadows.map((fs) => {
                const picked = effectiveTargetFs?.id === fs.id;
                const meta = STATUS_META[fs.status];
                return (
                  <button
                    key={fs.id}
                    type="button"
                    onClick={() => setTargetFsId(fs.id)}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-[5px] border px-2.5 py-1.5 text-left text-[12px] transition-colors',
                      picked
                        ? 'border-[var(--p-action)] bg-[var(--tag-bg)] text-[var(--tag-ink)]'
                        : 'border-[var(--line)] bg-[var(--paper)] text-[var(--ink)] hover:bg-[var(--hover)]',
                    )}
                  >
                    <span className="min-w-0 truncate">{fs.title}</span>
                    <span className={cn('shrink-0 rounded px-1.5 py-0.5 text-[10.5px]', meta.badgeClass)}>
                      {meta.label}
                    </span>
                  </button>
                );
              })
            )}
          </div>

          <div className="flex flex-wrap gap-1.5">
            {ROLE_OPTIONS.map((role) => {
              const active = attachRole === role.id;
              return (
                <button
                  key={role.id}
                  type="button"
                  onClick={() => setAttachRole(role.id)}
                  className={cn(
                    'h-[26px] rounded-full border px-2.5 text-[12px] transition-colors',
                    active
                      ? 'border-[var(--p-action)] bg-[var(--tag-bg)] font-medium text-[var(--tag-ink)]'
                      : 'border-[var(--line)] bg-[var(--paper)] text-[var(--muted)] hover:border-[var(--line-strong)] hover:text-[var(--ink)]',
                  )}
                >
                  {role.label}
                </button>
              );
            })}
          </div>

          <input
            type="text"
            value={attachNote}
            onChange={(e) => setAttachNote(e.target.value)}
            placeholder="节点说明（选填）"
            autoComplete="off"
            className="mewse-input-field h-8 w-full rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--paper)] px-2.5 text-[12px] text-[var(--ink)] placeholder:text-[var(--muted)]/75 focus:outline-none"
          />

          {askAutoResolve ? (
            <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--ink)]">
              <input
                type="checkbox"
                checked={autoResolve}
                onChange={(e) => setAutoResolve(e.target.checked)}
                className="size-3.5 accent-[var(--p-action)]"
              />
              <span>顺便将此伏笔标为「已回收 ◇」</span>
            </label>
          ) : null}
        </div>
      )}

      <div className="flex items-center justify-end gap-1.5 pt-0.5">
        <Button variant="secondary" size="sm" onClick={onClose}>
          取消
        </Button>
        <Button
          variant="primary"
          size="sm"
          disabled={tabMode === 'attach' && !effectiveTargetFs}
          onClick={() => void handleConfirm()}
        >
          {tabMode === 'new' ? '确认埋设' : '确认挂接'}
        </Button>
      </div>
    </div>,
    document.body,
  );
}
