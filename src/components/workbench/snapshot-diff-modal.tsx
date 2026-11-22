import { Loader2, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Modal,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from '@/components/ui/modal';
import { diffSnapshot, listSnapshots, restoreSnapshot } from '@/services/ipc';
import { toast, useAppStore, useUiStore } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useWorkbenchStore } from '@/stores/workbench';
import type { SnapshotDiff, SnapshotMeta } from '@/types/ipc';
import { describeError } from '@/types/ipc';
import { describeDiffSummary, describeSnapshotTime } from '@/utils/writingSession';
import { cn } from '@/lib/utils';

/**
 * 历史快照左右对比与回退弹窗（需求 FR-3.6、UI 设计 §5.2）。
 *
 * - 左侧为历史快照正文，右侧为当前正文，按后端行/词级 Diff 高亮差异；
 * - 回退前由后端强制留存 `pre_revert` 保护快照，弹窗内明示该行为；
 * - 回退成功后把正文回灌会话并立即落盘，关闭抽屉刷新列表。
 */
export function SnapshotDiffModal({
  docId,
  snapId,
  title,
  onClose,
}: {
  docId: string;
  snapId: string;
  title: string;
  onClose: () => void;
}) {
  const bookId = useWorkbenchStore((state) => state.bookId);
  const workspace = useAppStore((state) => state.workspace);

  const [diff, setDiff] = useState<SnapshotDiff | null>(null);
  const [meta, setMeta] = useState<SnapshotMeta | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);

  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (!workspace || !bookId) return;
      try {
        const current = useDocumentSessionStore.getState().sessions[docId]?.content ?? null;
        const result = await diffSnapshot(
          workspace.workspacePath,
          bookId,
          docId,
          snapId,
          current,
        );
        if (!cancelled) setDiff(result);
      } catch (err) {
        if (!cancelled) setError(describeError(err));
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [workspace, bookId, docId, snapId]);

  // 元数据用于展示来源与时间；与 Diff 并行请求，失败不影响对比。
  useEffect(() => {
    let cancelled = false;
    const run = async () => {
      if (!workspace || !bookId) return;
      try {
        const list = await listSnapshots(workspace.workspacePath, bookId, docId);
        if (!cancelled) setMeta(list.find((item) => item.snapId === snapId) ?? null);
      } catch {
        // 忽略：对比视图不依赖元数据渲染。
      }
    };
    void run();
    return () => {
      cancelled = true;
    };
  }, [workspace, bookId, docId, snapId]);

  const handleRestore = async () => {
    if (!workspace || !bookId) return;
    setRestoring(true);
    try {
      const result = await restoreSnapshot(workspace.workspacePath, bookId, docId, snapId);
      // 后端已原子落盘；会话同步到同一正文并标记为已保存，避免重复写盘。
      useDocumentSessionStore.getState().applyExternalContent(docId, result.content);
      useDocumentSessionStore.setState((state) => {
        const current = state.sessions[docId];
        if (!current) return state;
        return {
          sessions: {
            ...state.sessions,
            [docId]: {
              ...current,
              persistedContent: result.content,
              savedHash: result.savedHash,
              persistedWordCount: result.wordCount,
              persistedTodayDelta: result.todayDocDelta,
              persistedBookTotalWords: result.bookTotalWords,
              saveState: 'clean',
              saveError: null,
            },
          },
        };
      });
      useWorkbenchStore.getState().syncDocWordCount(docId, result.wordCount);
      toast('已恢复所选版本，当前正文已自动留存', 'success');
      // 关闭弹窗、保持抽屉打开并刷新列表，让新增的保护快照立即可见。
      onClose();
      useUiStore.getState().setHistoryRefreshToken();
    } catch (err) {
      toast(`恢复失败：${describeError(err)}`, 'danger');
    } finally {
      setRestoring(false);
    }
  };

  const summary = diff?.summary;
  const changedRows = diff?.rows.filter((row) => row.kind !== 'equal').length ?? 0;

  return (
    <Modal open onOpenChange={(next) => !next && onClose()}>
      <ModalContent size="lg" className="max-w-[calc(100vw-48px)] w-[min(1080px,calc(100vw-48px))]">
        <ModalHeader>
          <ModalTitle>版本对比</ModalTitle>
          <ModalDescription>
            {meta
              ? `${describeSnapshotTime(meta.createdAt)} · ${meta.wordCount.toLocaleString()} 字`
              : title}
            {summary ? ` · ${describeDiffSummary(summary)}` : ''}
          </ModalDescription>
        </ModalHeader>

        {error ? (
          <p className="py-10 text-center text-[13px] text-[var(--danger)]">{error}</p>
        ) : !diff ? (
          <div className="flex items-center justify-center gap-2 py-16 text-[13px] text-[var(--muted)]">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            正在计算差异…
          </div>
        ) : (
          <div className="overflow-hidden rounded-lg border border-[var(--line)]">
            <div className="grid grid-cols-2 border-b border-[var(--line)] bg-[var(--sidebar)] text-[12px] text-[var(--muted)]">
              <div className="border-r border-[var(--line)] px-3 py-2">历史版本</div>
              <div className="px-3 py-2">当前正文</div>
            </div>
            <div className="max-h-[54vh] overflow-y-auto">
              {diff.rows.length === 0 ? (
                <p className="py-12 text-center text-[13px] text-[var(--muted)]">两侧正文为空</p>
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
                        <span className="w-8 shrink-0 select-none text-right text-[var(--muted)] opacity-60 tabular-nums">
                          {row.kind === 'insert' ? '' : row.leftLine || ''}
                        </span>
                        <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                          {row.kind === 'equal' || row.leftSegments.length === 0
                            ? row.left || '\u00A0'
                            : row.leftSegments.map((segment, segIndex) => (
                                <span
                                  key={segIndex}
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
                        <span className="w-8 shrink-0 select-none text-right text-[var(--muted)] opacity-60 tabular-nums">
                          {row.kind === 'delete' ? '' : row.rightLine || ''}
                        </span>
                        <span className="min-w-0 flex-1 whitespace-pre-wrap break-words">
                          {row.kind === 'equal' || row.rightSegments.length === 0
                            ? row.right || '\u00A0'
                            : row.rightSegments.map((segment, segIndex) => (
                                <span
                                  key={segIndex}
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
        )}

        <ModalFooter>
          <span className="mr-auto text-[12px] text-[var(--muted)]">
            {diff && !diff.changed ? '与当前正文一致，可随时回退' : changedRows > 0 ? `${changedRows} 处差异` : ''}
          </span>
          <Button variant="ghost" onClick={onClose}>
            取消
          </Button>
          <Button
            variant="primary"
            disabled={!diff || restoring}
            onClick={() => void handleRestore()}
          >
            {restoring ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
            ) : (
              <RotateCcw className="size-3.5" aria-hidden />
            )}
            恢复此版本
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
