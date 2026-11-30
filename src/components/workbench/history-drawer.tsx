import { History, Plus, RotateCcw, X } from 'lucide-react';
import { useCallback, useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { describeSnapshotTime } from '@/utils/writingSession';
import { cn } from '@/lib/utils';
import { createSnapshot, diffSnapshot, listSnapshots } from '@/services/ipc';
import { toast, useAppStore, useUiStore } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useWorkbenchStore } from '@/stores/workbench';
import type { SnapshotKind, SnapshotMeta } from '@/types/ipc';
import { describeError, SNAPSHOT_KIND_LABELS } from '@/types/ipc';

/**
 * 章节历史快照抽屉（需求 FR-3.6、功能设计 §4.6、UI 设计 §5.2）。
 *
 * - 手动新建快照（可附备注）、按时间倒序浏览并区分快照来源；
 * - 点击任意快照打开左右并排的 Diff 对比与回退动作；
 * - 恢复前后端强制留存 `pre_revert` 保护快照，回退可再次反向恢复。
 */

/** 快照来源的轻量标记色（沿用主题灰阶，不引入新色）。 */
const KIND_TONE: Record<SnapshotKind, string> = {
  manual: 'bg-[var(--tag-bg)] text-[var(--tag-ink)]',
  auto: 'bg-[var(--hover)] text-[var(--muted)]',
  pre_revert: 'bg-[var(--tag-done-bg)] text-[var(--tag-done-ink)]',
  conflict_local: 'bg-[var(--tag-done-bg)] text-[var(--tag-done-ink)]',
  conflict_cloud: 'bg-[var(--tag-done-bg)] text-[var(--tag-done-ink)]',
  pre_cloud_update: 'bg-[var(--tag-done-bg)] text-[var(--tag-done-ink)]',
};

export function HistoryDrawer() {
  const drawer = useUiStore((state) => state.drawer);
  const setDrawer = useUiStore((state) => state.setDrawer);
  const openModal = useUiStore((state) => state.openModal);
  const activeDocId = useWorkbenchStore((state) => state.activeDocId);
  const bookId = useWorkbenchStore((state) => state.bookId);
  const workspace = useAppStore((state) => state.workspace);
  const session = useDocumentSessionStore((state) =>
    activeDocId ? state.sessions[activeDocId] : undefined,
  );

  const [snapshots, setSnapshots] = useState<SnapshotMeta[]>([]);
  const [loading, setLoading] = useState(false);
  const [creating, setCreating] = useState(false);
  const [note, setNote] = useState('');
  const [composerOpen, setComposerOpen] = useState(false);

  const open = drawer === 'history';
  const refreshToken = useUiStore((state) => state.historyRefreshToken);

  const reload = useCallback(async () => {
    if (!workspace || !bookId || !activeDocId) return;
    setLoading(true);
    try {
      const list = await listSnapshots(workspace.workspacePath, bookId, activeDocId);
      setSnapshots(list);
    } catch {
      setSnapshots([]);
    } finally {
      setLoading(false);
    }
  }, [workspace, bookId, activeDocId]);

  useEffect(() => {
    if (!open) {
      setComposerOpen(false);
      setNote('');
      return;
    }
    void reload();
  }, [open, reload, refreshToken]);

  if (!open) return null;

  const handleCreate = async () => {
    if (!workspace || !bookId || !activeDocId) return;
    setCreating(true);
    try {
      // 先确保内存正文落盘，再让后端从磁盘读取生成快照，避免抓到旧版本。
      await useDocumentSessionStore.getState().saveNow(activeDocId);
      await createSnapshot(workspace.workspacePath, bookId, activeDocId, note.trim());
      setComposerOpen(false);
      setNote('');
      await reload();
      useUiStore.getState().setHistoryRefreshToken();
      toast('已保存当前版本快照', 'success');
    } catch (error) {
      toast(`新建快照失败：${describeError(error)}`, 'danger');
    } finally {
      setCreating(false);
    }
  };

  const handleCompare = async (snapshot: SnapshotMeta) => {
    if (!workspace || !bookId || !activeDocId) return;
    // 打开对比前不强制落盘：当前正文可能仍有未保存修改，后端会接收内存实时正文。
    try {
      await diffSnapshot(
        workspace.workspacePath,
        bookId,
        activeDocId,
        snapshot.snapId,
        session?.content ?? null,
      );
    } catch (error) {
      toast(`读取快照失败：${describeError(error)}`, 'danger');
      return;
    }
    openModal({
      type: 'snapshot-diff',
      docId: activeDocId,
      snapId: snapshot.snapId,
      currentContent: session?.content ?? '',
      title: session?.title ?? snapshot.docId,
    });
  };

  return (
    <>
      <div
        className="mewse-drawer-backdrop fixed inset-0 z-40"
        role="presentation"
        onClick={() => setDrawer('none')}
      />
      <aside
        aria-label="历史快照"
        className="mewse-drawer-enter fixed inset-y-0 right-0 z-50 flex w-[min(380px,calc(100vw-48px))] flex-col border-l border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow)]"
      >
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--line)] px-6">
          <h2 className="m-0 font-serif text-[18px] font-medium text-[var(--ink)]">历史快照</h2>
          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => setComposerOpen((prev) => !prev)}
              disabled={!activeDocId || creating}
              title="为当前正文新建快照"
              aria-label="新建快照"
              className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)] disabled:opacity-40"
            >
              <Plus className="size-4" aria-hidden />
            </button>
            <button
              type="button"
              onClick={() => setDrawer('none')}
              aria-label="关闭历史快照"
              className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <X className="size-4" aria-hidden />
            </button>
          </div>
        </header>

        {composerOpen ? (
          <div className="shrink-0 border-b border-[var(--line)] px-6 py-4">
            <Input
              value={note}
              autoFocus
              maxLength={60}
              autoComplete="off"
              placeholder="快照备注（可选）"
              onChange={(event) => setNote(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void handleCreate();
                if (event.key === 'Escape') setComposerOpen(false);
              }}
            />
            <div className="mt-3 flex justify-end gap-2">
              <Button variant="ghost" size="sm" onClick={() => setComposerOpen(false)}>
                取消
              </Button>
              <Button variant="primary" size="sm" disabled={creating} onClick={() => void handleCreate()}>
                {creating ? '保存中…' : '保存快照'}
              </Button>
            </div>
          </div>
        ) : null}

        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3">
          {loading && snapshots.length === 0 ? (
            <p className="px-3 py-6 text-[12px] text-[var(--muted)]">正在读取快照…</p>
          ) : snapshots.length === 0 ? (
            <div className="flex flex-col items-center gap-2 px-4 py-16 text-center">
              <History className="size-5 text-[var(--muted)]" aria-hidden />
              <p className="m-0 text-[13px] text-[var(--muted)]">本章还没有历史快照</p>
            </div>
          ) : (
            <ul className="relative m-0 list-none space-y-0.5 p-0">
              {snapshots.length > 1 ? (
                <span
                  aria-hidden
                  className="pointer-events-none absolute bottom-5 left-[17px] top-5 w-px bg-[var(--line)]"
                />
              ) : null}
              {snapshots.map((snapshot) => (
                <li key={snapshot.snapId} className="relative flex items-stretch">
                  <span className="flex w-8 shrink-0 justify-center pt-3.5" aria-hidden>
                    <span
                      className={cn(
                        'relative z-[1] rounded-full ring-[3px] ring-[var(--card)]',
                        snapshot.kind === 'manual'
                          ? 'size-2 bg-[var(--p-action)]'
                          : 'mt-px size-1.5 bg-[var(--line-strong)]',
                      )}
                    />
                  </span>
                  <button
                    type="button"
                    onClick={() => void handleCompare(snapshot)}
                    className="flex min-w-0 flex-1 flex-col gap-1.5 rounded-lg px-2.5 py-2 text-left transition-colors hover:bg-[var(--hover)]"
                  >
                    <span className="flex items-center gap-2">
                      <span
                        className={cn(
                          'shrink-0 rounded px-1.5 py-0.5 text-[10px]',
                          KIND_TONE[snapshot.kind],
                        )}
                      >
                        {SNAPSHOT_KIND_LABELS[snapshot.kind]}
                      </span>
                      <span className="truncate text-[13px] text-[var(--ink)]">
                        {snapshot.note || '（无备注）'}
                      </span>
                    </span>
                    <span className="flex items-center gap-2 text-[11px] text-[var(--muted)]">
                      <span>{describeSnapshotTime(snapshot.createdAt)}</span>
                      <span className="opacity-50" aria-hidden>
                        ·
                      </span>
                      <span className="tabular-nums">{snapshot.wordCount.toLocaleString()} 字</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>

        <footer className="flex h-10 shrink-0 items-center justify-between border-t border-[var(--line)] px-6 text-[11px] text-[var(--muted)]">
          <span className="flex items-center gap-1.5">
            <RotateCcw className="size-3" aria-hidden />
            恢复前会自动留存保护快照
          </span>
          <span className="tabular-nums">{snapshots.length} 条</span>
        </footer>
      </aside>
    </>
  );
}
