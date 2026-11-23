import { AlertTriangle, Loader2, Shield } from 'lucide-react';

import { Button } from '@/components/ui/button';
import {
  Modal,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from '@/components/ui/modal';
import { cn } from '@/lib/utils';
import { useSyncStore } from '@/stores/sync';
import type { SnapshotDiff } from '@/types/ipc';
import { describeDiffSummary, describeSnapshotTime } from '@/utils/writingSession';

/**
 * 双端同步分叉 & 外部 File Watcher 同时修改的三选一冲突仲裁弹窗（UI 设计 §5.4.5、原型 `conflict.png`）。
 *
 * - 左侧显示「此设备（本地版本）」，右侧显示「云端备份」或「外部文件」，行/词级差异高亮；
 * - 选择「保留本地版本」或「采用云端/外部版本」时，未采纳一方强制存入本章历史快照；
 * - 选择「另存冲突副本」时，把本地版本另存至草稿箱，主文档采用最新云端/外部版本。
 */
export function SyncConflictModal({ onClose }: { onClose: () => void }) {
  const overview = useSyncStore((state) => state.overview);
  const externalConflicts = useSyncStore((state) => state.externalConflicts);
  const busy = useSyncStore((state) => state.busy);
  const resolveCloudConflict = useSyncStore((state) => state.resolveCloudConflict);
  const resolveExternalConflictAction = useSyncStore((state) => state.resolveExternalConflictAction);

  const ext = externalConflicts[0] ?? null;
  const cloud = ext ? null : (overview.conflicts[0] ?? null);

  if (!ext && !cloud) {
    return null;
  }

  const isExternal = Boolean(ext);
  const title = ext ? ext.title : cloud!.title;
  const diff: SnapshotDiff = ext ? ext.diff : cloud!.diff;
  const totalCount = externalConflicts.length + overview.conflicts.length;

  const leftLabel = ext
    ? `此设备（本地未保存修改） · ${describeSnapshotTime(ext.detectedAt)}`
    : `此设备（本地版本） · ${describeSnapshotTime(cloud!.localUpdatedAt)}`;
  const rightLabel = ext
    ? '外部文件（磁盘最新内容）'
    : `云端备份 · ${describeSnapshotTime(cloud!.cloudUpdatedAt)}`;

  const handleAction = async (choice: 'local' | 'remote' | 'copy') => {
    if (ext) {
      const res =
        choice === 'local'
          ? 'keep_local'
          : choice === 'remote'
            ? 'use_external'
            : 'save_copy';
      await resolveExternalConflictAction(ext.bookId, ext.docId, res);
    } else if (cloud) {
      const res =
        choice === 'local'
          ? 'keep_local'
          : choice === 'remote'
            ? 'use_cloud'
            : 'save_copy';
      await resolveCloudConflict(cloud.relPath, res);
    }

    const nextState = useSyncStore.getState();
    if (nextState.externalConflicts.length === 0 && nextState.overview.conflicts.length === 0) {
      onClose();
    }
  };

  return (
    <Modal open onOpenChange={(next) => !next && onClose()}>
      <ModalContent size="lg" className="w-[min(1080px,calc(100vw-48px))] max-w-[calc(100vw-48px)]">
        <ModalHeader>
          <span className="mb-1 flex items-center gap-1.5 text-[12px] font-medium text-[var(--sync-warn)]">
            <Shield className="size-3.5" aria-hidden />
            {isExternal ? `检测到同时修改 · ${title}` : `检测到双端分叉 · ${title}`}
            {totalCount > 1 ? `（剩余 ${totalCount} 处）` : ''}
          </span>
          <ModalTitle>选择要保留的版本</ModalTitle>
          <ModalDescription>
            {isExternal
              ? '当前章节存在未保存修改，同时磁盘文件被外部程序改写。已暂停自动保存，处理完成前任何版本都不会被静默覆盖。'
              : '自上次同步后，本地书库与云备份目录各自修改了本章。处理完成前，任何版本都不会被静默覆盖。'}
            {diff.summary ? ` · ${describeDiffSummary(diff.summary)}` : ''}
          </ModalDescription>
        </ModalHeader>

        <div className="overflow-hidden rounded-lg border border-[var(--line)]">
          <div className="grid grid-cols-2 border-b border-[var(--line)] bg-[var(--sidebar)] text-[12px] text-[var(--muted)]">
            <div className="border-r border-[var(--line)] px-3 py-2">{leftLabel}</div>
            <div className="px-3 py-2">{rightLabel}</div>
          </div>
          <div className="max-h-[46vh] overflow-y-auto bg-[var(--paper)]">
            {diff.rows.length === 0 ? (
              <p className="py-10 text-center text-[13px] text-[var(--muted)]">两侧正文均为空</p>
            ) : (
              <div className="font-mono text-[12.5px] leading-[1.75]">
                {diff.rows.map((row, index) => (
                  <div
                    key={`${row.leftLine}-${row.rightLine}-${index}`}
                    className={cn(
                      'grid grid-cols-2',
                      row.kind === 'insert' && 'bg-[color-mix(in_srgb,var(--p-action)_8%,transparent)]',
                      row.kind === 'delete' && 'bg-[color-mix(in_srgb,var(--danger)_8%,transparent)]',
                      row.kind === 'replace' && 'bg-[var(--hover)]',
                    )}
                  >
                    <div className="flex min-w-0 gap-2 border-r border-[var(--line)] px-3 py-0.5">
                      <span className="w-7 shrink-0 select-none text-right tabular-nums text-[var(--muted)] opacity-60">
                        {row.kind === 'insert' ? '' : row.leftLine || ''}
                      </span>
                      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[var(--ink)]">
                        {row.kind === 'equal' || row.leftSegments.length === 0
                          ? row.left || '\u00A0'
                          : row.leftSegments.map((segment, segIdx) => (
                              <span
                                key={segIdx}
                                className={
                                  segment.changed
                                    ? 'rounded-sm bg-[color-mix(in_srgb,var(--danger)_22%,transparent)]'
                                    : undefined
                                }
                              >
                                {segment.text}
                              </span>
                            ))}
                      </span>
                    </div>
                    <div className="flex min-w-0 gap-2 px-3 py-0.5">
                      <span className="w-7 shrink-0 select-none text-right tabular-nums text-[var(--muted)] opacity-60">
                        {row.kind === 'delete' ? '' : row.rightLine || ''}
                      </span>
                      <span className="min-w-0 flex-1 whitespace-pre-wrap break-words text-[var(--ink)]">
                        {row.kind === 'equal' || row.rightSegments.length === 0
                          ? row.right || '\u00A0'
                          : row.rightSegments.map((segment, segIdx) => (
                              <span
                                key={segIdx}
                                className={
                                  segment.changed
                                    ? 'rounded-sm bg-[color-mix(in_srgb,var(--p-action)_24%,transparent)]'
                                    : undefined
                                }
                              >
                                {segment.text}
                              </span>
                            ))}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="mt-4 rounded-lg border border-[var(--line)] bg-[var(--sidebar)] px-3.5 py-2.5 text-[12px] leading-relaxed text-[var(--muted)]">
          选择「保留本地版本」或「{isExternal ? '采用外部版本' : '采用云端版本'}」时，
          <strong className="text-[var(--ink)]">未被采用的一方将自动存入本章历史快照</strong>
          ；「另存冲突副本」会把本地冲突内容保存到草稿箱。
        </div>

        <ModalFooter>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void handleAction('local')}
          >
            保留本地版本
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void handleAction('remote')}
          >
            {isExternal ? '采用外部版本' : '采用云端版本'}
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void handleAction('copy')}
          >
            {busy ? <Loader2 className="size-4 animate-spin" aria-hidden /> : null}
            另存冲突副本
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/** 解除云备份目录关联的二次确认弹窗（绝不删文件）。 */
export function UnlinkCloudModal({ onClose }: { onClose: () => void }) {
  const cloudPath = useSyncStore((state) => state.overview.cloudPath);
  const busy = useSyncStore((state) => state.busy);
  const unlinkCloudFolder = useSyncStore((state) => state.unlinkCloudFolder);

  const confirm = async () => {
    await unlinkCloudFolder();
    onClose();
  };

  return (
    <Modal open onOpenChange={(next) => !next && onClose()}>
      <ModalContent size="sm">
        <ModalHeader>
          <ModalTitle>解除云备份关联？</ModalTitle>
          <ModalDescription>
            解除关联后，本地创作将不再自动备份至{' '}
            <span className="break-all font-mono text-[var(--ink)]">{cloudPath}</span>。此操作
            <strong className="text-[var(--ink)]">不会删除</strong>本地书库和云目录中的任何文稿。
          </ModalDescription>
        </ModalHeader>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            保留关联
          </Button>
          <Button variant="primary" onClick={() => void confirm()} disabled={busy}>
            确认解除
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/** 当前打开文档在磁盘被外部删除时的保护处置弹窗（禁止静默清空编辑区）。 */
export function ExternalDeletedModal({ onClose }: { onClose: () => void }) {
  const externalDeleted = useSyncStore((state) => state.externalDeleted);
  const busy = useSyncStore((state) => state.busy);
  const resolveExternalDeletedAction = useSyncStore((state) => state.resolveExternalDeletedAction);

  const item = externalDeleted[0] ?? null;
  if (!item) return null;

  const handle = async (action: 'resave_original' | 'save_to_drafts' | 'discard') => {
    await resolveExternalDeletedAction(item.bookId, item.docId, action);
    if (useSyncStore.getState().externalDeleted.length === 0) {
      onClose();
    }
  };

  return (
    <Modal open onOpenChange={(next) => !next && onClose()}>
      <ModalContent size="sm">
        <ModalHeader>
          <ModalTitle className="flex items-center gap-2 text-[var(--sync-warn)]">
            <AlertTriangle className="size-5 shrink-0" aria-hidden />
            原文件已被外部移除
          </ModalTitle>
          <ModalDescription>
            《{item.title}》对应的磁盘文件在外部被删除或移走。软件已冻结自动保存并完整保留内存正文，请选择处置方式：
          </ModalDescription>
        </ModalHeader>

        <div className="rounded-md border border-[var(--line)] bg-[var(--sidebar)] px-3 py-2 text-[11.5px] text-[var(--muted)]">
          <span className="break-all font-mono">{item.relPath}</span>
        </div>

        <ModalFooter className="flex-wrap">
          <Button
            variant="dangerOutline"
            disabled={busy}
            onClick={() => void handle('discard')}
          >
            确认移除记录
          </Button>
          <Button
            variant="secondary"
            disabled={busy}
            onClick={() => void handle('save_to_drafts')}
          >
            另存至草稿箱
          </Button>
          <Button
            variant="primary"
            disabled={busy}
            onClick={() => void handle('resave_original')}
          >
            重新保存至原路径
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
