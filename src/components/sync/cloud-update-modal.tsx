import { CloudDownload, Loader2, ShieldAlert } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Modal,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from '@/components/ui/modal';
import { useSyncStore } from '@/stores/sync';
import { describeSnapshotTime } from '@/utils/writingSession';

/**
 * 打开书库 / 同步检测到「仅云端有更新」或「单端缺失」时的确认弹窗（UI 设计 §5.4.4、原型 `cloud-update.png`）。
 */
export function CloudUpdateModal({ onClose }: { onClose: () => void }) {
  const overview = useSyncStore((state) => state.overview);
  const busy = useSyncStore((state) => state.busy);
  const confirmApplyUpdates = useSyncStore((state) => state.confirmApplyUpdates);
  const resolveMissing = useSyncStore((state) => state.resolveMissing);

  const updates = overview.pendingUpdates;
  const missing = overview.missingItems;

  const handleApplyAll = async () => {
    if (updates.length === 0) {
      onClose();
      return;
    }
    await confirmApplyUpdates(updates.map((u) => u.relPath));
    if (useSyncStore.getState().overview.missingItems.length === 0) {
      onClose();
    }
  };

  return (
    <Modal open onOpenChange={(next) => !next && onClose()}>
      <ModalContent size="md">
        <ModalHeader>
          <span className="mb-1 block text-[11.5px] text-[var(--muted)]">
            打开书库 · 云端检测
          </span>
          <ModalTitle>
            {updates.length > 0 ? '检测到云端有新的改动' : '检测到单端文件缺失'}
          </ModalTitle>
          <ModalDescription>
            {updates.length > 0
              ? '以下文件在本地自上次同步后未改动，云备份目录中存在更新版本。拉取覆盖前会自动为本地旧版留存历史快照。'
              : '默认绝不静默删除任何文稿，请选择保留或同步处置方式。'}
          </ModalDescription>
        </ModalHeader>

        <div className="max-h-[46vh] space-y-2.5 overflow-y-auto pr-1">
          {updates.map((item) => (
            <div
              key={item.relPath}
              className="flex items-center justify-between gap-3 rounded-lg border border-[var(--line)] bg-[var(--sidebar)] px-3.5 py-2.5"
            >
              <div className="min-w-0 flex-1">
                <strong className="block truncate text-[13px] font-medium text-[var(--ink)]">
                  {item.bookTitle} · {item.title}
                </strong>
                <span className="block truncate text-[11.5px] text-[var(--muted)]">
                  {item.locationLabel}
                  {item.wordCount !== null ? ` · ${item.wordCount.toLocaleString('zh-CN')} 字` : ''}
                </span>
              </div>
              <span className="shrink-0 rounded bg-[var(--tag-bg)] px-2 py-0.5 text-[11px] text-[var(--tag-ink)]">
                云端较新 · {describeSnapshotTime(item.cloudMtimeMs)}
              </span>
            </div>
          ))}

          {missing.map((item) => (
            <div
              key={item.relPath}
              className="space-y-2 rounded-lg border border-[color-mix(in_srgb,var(--sync-warn)_40%,var(--line))] bg-[color-mix(in_srgb,var(--sync-warn)_8%,transparent)] px-3.5 py-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0 flex-1">
                  <strong className="flex items-center gap-1.5 text-[13px] font-medium text-[var(--ink)]">
                    <ShieldAlert className="size-3.5 shrink-0 text-[var(--sync-warn)]" aria-hidden />
                    {item.bookTitle} · {item.title}
                  </strong>
                  <span className="mt-0.5 block text-[11.5px] text-[var(--muted)]">
                    {item.kind === 'cloud_missing'
                      ? `${item.locationLabel} · 云备份目录缺少该文件（本地仍完整保留）`
                      : `${item.locationLabel} · 本地缺少该文件（云备份目录存在副本）`}
                  </span>
                </div>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                {item.kind === 'cloud_missing' ? (
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() => void resolveMissing(item.relPath, 'move_to_local_trash')}
                    >
                      移入本地回收站
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={() => void resolveMissing(item.relPath, 'rebackup_to_cloud')}
                    >
                      重新备份到云端
                    </Button>
                  </>
                ) : (
                  <>
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={busy}
                      onClick={() => void resolveMissing(item.relPath, 'delete_cloud_copy')}
                    >
                      删除云端副本
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={busy}
                      onClick={() => void resolveMissing(item.relPath, 'restore_from_cloud')}
                    >
                      从云端恢复到本地
                    </Button>
                  </>
                )}
              </div>
            </div>
          ))}
        </div>

        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            稍后处理
          </Button>
          {updates.length > 0 ? (
            <Button variant="primary" disabled={busy} onClick={() => void handleApplyAll()}>
              {busy ? (
                <Loader2 className="size-4 animate-spin" aria-hidden />
              ) : (
                <CloudDownload className="size-4" aria-hidden />
              )}
              {busy ? '正在拉取…' : `从云端更新 (${updates.length})`}
            </Button>
          ) : null}
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
