import { RotateCcw, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { formatEditedAt } from '@/lib/format';
import { cn } from '@/lib/utils';
import { toast, useUiStore } from '@/stores';
import { useWorkbenchStore } from '@/stores/workbench';
import type { TrashItem } from '@/types/ipc';
import { TRASH_KIND_LABELS } from '@/types/ipc';

/**
 * 作品级回收站抽屉（UI 设计 §5.3）。
 *
 * 列表展示名称、原位置、删除时间与剩余保留天数；支持只读预览、恢复、
 * 复选批量彻底删除与一键清空。彻底删除与清空必须二次确认（由 ModalHost 承载）。
 */
export function TrashDrawer() {
  const drawer = useUiStore((state) => state.drawer);
  const modalType = useUiStore((state) => state.modal.type);
  const trashOpen = useWorkbenchStore((state) => state.trashOpen);
  const open = trashOpen && drawer === 'trash';
  const close = useWorkbenchStore((state) => state.closeTrash);
  const trash = useWorkbenchStore((state) => state.trash);
  const loading = useWorkbenchStore((state) => state.trashLoading);
  const preview = useWorkbenchStore((state) => state.trashPreview);
  const previewItem = useWorkbenchStore((state) => state.previewTrash);
  const closePreview = useWorkbenchStore((state) => state.closeTrashPreview);
  const restore = useWorkbenchStore((state) => state.restoreTrash);
  const requestGuidance = useWorkbenchStore((state) => state.requestRestoreGuidance);
  const guidance = useWorkbenchStore((state) => state.restoreGuidance);
  const clearGuidance = useWorkbenchStore((state) => state.clearRestoreGuidance);
  const openModal = useUiStore((state) => state.openModal);

  const [selected, setSelected] = useState<string[]>([]);

  useEffect(() => {
    if (!open) setSelected([]);
  }, [open]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || modalType !== 'none') return;
      if (preview) {
        event.stopImmediatePropagation();
        closePreview();
      } else if (open) {
        close();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, preview, modalType, close, closePreview]);

  if (!open) return null;

  const items = trash?.items ?? [];
  const allSelected = items.length > 0 && selected.length === items.length;

  const toggle = (id: string) => {
    setSelected((current) =>
      current.includes(id) ? current.filter((item) => item !== id) : [...current, id],
    );
  };

  const handleRestore = async (item: TrashItem) => {
    // 单章/草稿原卷不可用 → 先取恢复去向，由用户在引导中选择。
    if (item.kind !== 'volume' && !item.parentAvailable) {
      const result = await requestGuidance(item.trashId);
      if (!result) return;
      return;
    }
    await restore({ trashId: item.trashId });
  };

  return (
    <>
      <div
        className="mewse-drawer-backdrop fixed inset-0 z-40"
        role="presentation"
        onClick={close}
      />
      <aside
        aria-label="回收站"
        className="mewse-drawer-enter fixed inset-y-0 right-0 z-50 flex w-[min(520px,calc(100vw-48px))] flex-col border-l border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow)]"
      >
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--line)] px-6">
          <h2 className="m-0 font-serif text-[18px] font-medium text-[var(--ink)]">回收站</h2>
          <button
            type="button"
            onClick={close}
            aria-label="关闭回收站"
            className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <X className="size-4" aria-hidden />
          </button>
        </header>

        {items.length > 0 && (
          <div className="flex shrink-0 items-center justify-between border-b border-[var(--line)] px-6 py-2.5 text-[12.5px] text-[var(--muted)]">
            <label className="flex cursor-pointer items-center gap-2">
              <input
                type="checkbox"
                checked={allSelected}
                onChange={() => setSelected(allSelected ? [] : items.map((item) => item.trashId))}
                className="size-3.5 accent-[var(--p-action)]"
              />
              全选
              {selected.length > 0 && <span>已选 {selected.length} 条</span>}
            </label>
            <div className="flex items-center gap-1">
              <Button
                variant="ghost"
                size="sm"
                disabled={selected.length === 0}
                onClick={() => {
                  const titles = items
                    .filter((item) => selected.includes(item.trashId))
                    .map((item) => item.title);
                  openModal({ type: 'purge-trash', trashIds: selected, titles });
                }}
              >
                彻底删除
              </Button>
              <Button
                variant="ghost"
                size="sm"
                onClick={() => openModal({ type: 'empty-trash', count: items.length })}
              >
                清空回收站
              </Button>
            </div>
          </div>
        )}

        <div className="min-h-0 flex-1 overflow-y-auto px-3 py-2">
          {loading && <p className="px-3 py-6 text-[13px] text-[var(--muted)]">读取中…</p>}
          {!loading && items.length === 0 && (
            <p className="px-3 py-10 text-center text-[13px] text-[var(--muted)]">回收站是空的</p>
          )}
          <ul className="m-0 list-none p-0">
            {items.map((item) => (
              <li key={item.trashId} className="rounded-lg">
                <div
                  className={cn(
                    'flex items-start gap-3 rounded-lg px-3 py-2.5 transition-colors hover:bg-[var(--hover)]',
                    item.remainingDays <= 7 && 'mewse-trash-expiring',
                  )}
                >
                  <input
                    type="checkbox"
                    checked={selected.includes(item.trashId)}
                    onChange={() => toggle(item.trashId)}
                    aria-label={`选择 ${item.title}`}
                    className="mt-1 size-3.5 shrink-0 accent-[var(--p-action)]"
                  />
                  <button
                    type="button"
                    onClick={() => void previewItem(item.trashId)}
                    className="min-w-0 flex-1 text-left"
                  >
                    <span className="flex items-center gap-2">
                      <span className="truncate text-[13.5px] text-[var(--ink)]">{item.title}</span>
                      <span className="shrink-0 rounded bg-[var(--hover)] px-1.5 py-0.5 text-[11px] text-[var(--muted)]">
                        {TRASH_KIND_LABELS[item.kind]}
                      </span>
                    </span>
                    <span className="mt-0.5 block truncate text-[12px] text-[var(--muted)]">
                      {item.location} · {formatEditedAt(item.deletedAt).replace('编辑', '删除')} ·{' '}
                      <span className={item.remainingDays <= 7 ? 'font-medium text-[var(--sync-warn)]' : undefined}>
                        剩余 {item.remainingDays} 天
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => void handleRestore(item)}
                    className="mt-0.5 flex shrink-0 items-center gap-1 rounded px-1.5 py-1 text-[12px] text-[var(--p-action)] transition-colors hover:bg-[var(--active)]"
                  >
                    <RotateCcw className="size-3.5" aria-hidden />
                    恢复
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>

        <footer className="flex h-10 shrink-0 items-center justify-between border-t border-[var(--line)] px-6 text-[11px] text-[var(--muted)]">
          <span>删除的草稿、章节与整卷在这里保留 180 天</span>
          <span className="tabular-nums">{items.length} 项</span>
        </footer>
      </aside>

      {/* 只读预览浮层 */}
      {preview && (
        <div
          className="mewse-submodal-backdrop fixed inset-0 z-[60] flex items-center justify-center p-6"
          role="presentation"
          onClick={closePreview}
        >
          <div
            role="dialog"
            aria-label="回收站内容预览"
            className="mewse-modal-enter flex max-h-[80dvh] w-[min(720px,100%)] flex-col overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow)]"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="flex shrink-0 items-start justify-between gap-4 border-b border-[var(--line)] px-5 py-4">
              <div className="min-w-0">
                <p className="m-0 truncate font-serif text-[17px] text-[var(--ink)]">
                  {preview.item.title}
                </p>
                <p className="m-0 mt-1 text-[12px] text-[var(--muted)]">
                  {preview.item.location} · 剩余 {preview.item.remainingDays} 天
                </p>
              </div>
              <button
                type="button"
                onClick={closePreview}
                aria-label="关闭预览"
                className="flex size-8 shrink-0 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
              >
                <X className="size-4" aria-hidden />
              </button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5">
              <div
                className="whitespace-pre-wrap text-[var(--editor-ink)]"
                style={{
                  fontFamily: 'var(--editor-font)',
                  fontSize: '16px',
                  lineHeight: 1.9,
                }}
              >
                {preview.content || '（空章节）'}
              </div>
            </div>
            <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--line)] px-5 py-3">
              <Button variant="secondary" onClick={closePreview}>
                关闭
              </Button>
              <Button
                variant="primary"
                onClick={() => void handleRestore(preview.item)}
              >
                <RotateCcw className="size-3.5" aria-hidden />
                恢复
              </Button>
            </footer>
          </div>
        </div>
      )}

      {/* 恢复去向引导：原卷已删除或仍在回收站时出现 */}
      {guidance && (
        <div
          className="mewse-submodal-backdrop fixed inset-0 z-[70] flex items-center justify-center p-6"
          role="presentation"
          onClick={clearGuidance}
        >
          <div
            role="dialog"
            aria-label="选择恢复位置"
            className="mewse-modal-enter w-[min(460px,100%)] rounded-xl border border-[var(--line)] bg-[var(--card)] p-6 shadow-[var(--shadow)]"
            onClick={(event) => event.stopPropagation()}
          >
            <h3 className="m-0 font-serif text-[18px] text-[var(--ink)]">恢复到哪里？</h3>
            <p className="mb-4 mt-2 text-[13px] leading-relaxed text-[var(--muted)]">
              《{guidance.title}》原属「{guidance.originalParentTitle}」，该卷已不在目录中，
              请选择新的位置。
            </p>
            <div className="flex flex-col gap-1.5">
              {guidance.availableVolumes.map((volume) => (
                <button
                  key={volume.volumeId}
                  type="button"
                  onClick={() =>
                    void restore({
                      trashId: guidance.trashId,
                      targetType: 'volume',
                      targetVolumeId: volume.volumeId,
                    })
                  }
                  className="rounded-md border border-[var(--line-strong)] px-3 py-2 text-left text-[13px] text-[var(--ink)] transition-colors hover:bg-[var(--hover)]"
                >
                  恢复到《{volume.title}》
                </button>
              ))}
              {guidance.canRestoreToDrafts && (
                <button
                  type="button"
                  onClick={() =>
                    void restore({ trashId: guidance.trashId, targetType: 'drafts' })
                  }
                  className="rounded-md border border-[var(--line-strong)] px-3 py-2 text-left text-[13px] text-[var(--ink)] transition-colors hover:bg-[var(--hover)]"
                >
                  移入灵感与草稿箱
                </button>
              )}
            </div>
            <div className="mt-4 flex justify-end">
              <Button variant="ghost" onClick={clearGuidance}>
                取消
              </Button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** 供 ModalHost 复用的彻底删除提示文案。 */
export function purgeMessage(titles: string[]): string {
  const list = titles.slice(0, 3).join('、');
  const more = titles.length > 3 ? ` 等 ${titles.length} 项` : '';
  return `将永久删除：${list}${more}。彻底删除后将从本地磁盘永久清除，不可恢复。`;
}

/** 恢复失败的统一提示（供外部调用）。 */
export function notifyRestoreFailure(message: string): void {
  toast(message, 'danger');
}
