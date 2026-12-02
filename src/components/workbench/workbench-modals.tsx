import { AlertTriangle, Check, ChevronDown, FolderSearch, Upload } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Modal,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from '@/components/ui/modal';
import { FieldLabel, Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { executeImport, getBookTree, pickDirectory, pickTextFiles, previewImport } from '@/services/ipc';
import { toast, useAppStore, useUiStore } from '@/stores';
import { useWorkbenchStore } from '@/stores/workbench';
import type { ImportMode, ImportPreview } from '@/types/ipc';
import { describeError } from '@/types/ipc';

/* ------------------------------ 新建卷 ------------------------------ */

export function NewVolumeModal({ onClose }: { onClose: () => void }) {
  const addVolume = useWorkbenchStore((state) => state.addVolume);
  const busy = useWorkbenchStore((state) => state.busy);
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const next = title.trim();
    if (!next) {
      setError('请输入卷名');
      return;
    }
    await addVolume(next);
    onClose();
  };

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="sm">
        <ModalHeader>
          <ModalTitle>新建卷</ModalTitle>
        </ModalHeader>
        <div>
          <FieldLabel htmlFor="volume-title">卷名</FieldLabel>
          <Input
            id="volume-title"
            value={title}
            autoFocus
            autoComplete="off"
            placeholder="例如：第二卷·远海"
            onChange={(event) => {
              setTitle(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit();
            }}
          />
          {error ? <p className="mt-2 text-[12.5px] text-[var(--danger)]">{error}</p> : null}
        </div>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy}>
            {busy ? '创建中…' : '创建卷'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/* ---------------------------- 新建草稿/章节 ---------------------------- */

export function NewDocModal({
  parentType,
  volumeId,
  volumeTitle,
  onClose,
}: {
  parentType: 'drafts' | 'volume';
  volumeId: string | null;
  volumeTitle: string;
  onClose: () => void;
}) {
  const addDoc = useWorkbenchStore((state) => state.addDoc);
  const busy = useWorkbenchStore((state) => state.busy);
  const [title, setTitle] = useState('');
  const [error, setError] = useState<string | null>(null);
  const isDraft = parentType === 'drafts';

  const submit = async () => {
    const next = title.trim();
    if (!next) {
      setError(isDraft ? '请输入草稿标题' : '请输入章节标题');
      return;
    }
    await addDoc(parentType, volumeId, next);
    onClose();
  };

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="sm">
        <ModalHeader>
          <ModalTitle>{isDraft ? '新建草稿' : '新建章节'}</ModalTitle>
          <ModalDescription>{volumeTitle}</ModalDescription>
        </ModalHeader>
        <div>
          <FieldLabel htmlFor="doc-title">{isDraft ? '草稿标题' : '章节标题'}</FieldLabel>
          <Input
            id="doc-title"
            value={title}
            autoFocus
            autoComplete="off"
            placeholder={isDraft ? '例如：第三卷分章大纲' : '例如：雾中的船鸣'}
            onChange={(event) => {
              setTitle(event.target.value);
              setError(null);
            }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') void submit();
            }}
          />
          {error ? <p className="mt-2 text-[12.5px] text-[var(--danger)]">{error}</p> : null}
        </div>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={busy}>
            {busy ? '创建中…' : isDraft ? '创建草稿' : '创建章节'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/* ----------------------------- 删除整卷确认 ----------------------------- */

export function DeleteVolumeModal({
  volumeId,
  title,
  chapterCount,
  onClose,
}: {
  volumeId: string;
  title: string;
  chapterCount: number;
  onClose: () => void;
}) {
  const removeVolume = useWorkbenchStore((state) => state.removeVolume);
  const busy = useWorkbenchStore((state) => state.busy);

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="sm">
        <ModalHeader>
          <ModalTitle>删除整卷《{title}》？</ModalTitle>
          <ModalDescription>
            该卷及其下 {chapterCount} 个章节会一并移入回收站，保留 180 天，可随时恢复。
          </ModalDescription>
        </ModalHeader>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            variant="dangerOutline"
            onClick={async () => {
              await removeVolume(volumeId);
              onClose();
            }}
            disabled={busy}
          >
            移入回收站
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/* --------------------------- 彻底删除回收站条目 --------------------------- */

export function PurgeTrashModal({
  trashIds,
  titles,
  onClose,
}: {
  trashIds: string[];
  titles: string[];
  onClose: () => void;
}) {
  const purge = useWorkbenchStore((state) => state.purgeTrash);
  const busy = useWorkbenchStore((state) => state.busy);
  const summary =
    titles.length <= 3
      ? titles.map((title) => `《${title}》`).join('、')
      : `${titles.slice(0, 3).map((title) => `《${title}》`).join('、')} 等 ${titles.length} 项`;

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="sm">
        <ModalHeader>
          <ModalTitle className="flex items-center gap-2 text-[var(--danger)]">
            <AlertTriangle className="size-5 shrink-0" aria-hidden />
            彻底删除 {titles.length} 项
          </ModalTitle>
          <ModalDescription>
            {summary} 将从本地磁盘永久清除，包括其历史快照，
            <strong className="text-[var(--danger)]">无法恢复</strong>。
          </ModalDescription>
        </ModalHeader>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            variant="danger"
            onClick={async () => {
              const removed = await purge(trashIds);
              if (removed > 0) onClose();
            }}
            disabled={busy}
          >
            {busy ? '正在删除…' : '永久删除'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/* ------------------------------ 清空回收站 ------------------------------ */

export function EmptyTrashModal({ count, onClose }: { count: number; onClose: () => void }) {
  const clear = useWorkbenchStore((state) => state.clearTrash);
  const busy = useWorkbenchStore((state) => state.busy);

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="sm">
        <ModalHeader>
          <ModalTitle className="flex items-center gap-2 text-[var(--danger)]">
            <AlertTriangle className="size-5 shrink-0" aria-hidden />
            清空回收站
          </ModalTitle>
          <ModalDescription>
            回收站中的 {count} 项内容将被永久清除，包括关联的历史快照，
            <strong className="text-[var(--danger)]">无法恢复</strong>。
          </ModalDescription>
        </ModalHeader>
        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            variant="danger"
            onClick={async () => {
              const removed = await clear();
              if (removed > 0) onClose();
            }}
            disabled={busy}
          >
            {busy ? '正在清空…' : '清空回收站'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/* ------------------------------ 导入预览 ------------------------------ */

const ENCODING_LABELS: Record<string, string> = {
  'utf-8': 'UTF-8',
  'utf-8-bom': 'UTF-8 BOM',
  gb18030: 'GB18030',
  'gb18030-lossy': 'GB18030（部分替换）',
  GBK: 'GBK',
  windows_1252: 'Windows-1252',
};

function encodingLabel(raw: string): string {
  return ENCODING_LABELS[raw] ?? raw.toUpperCase();
}

export function ImportPreviewModal({
  mode,
  bookId,
  targetVolumeId,
  onClose,
}: {
  mode: ImportMode;
  bookId: string | null;
  targetVolumeId: string | null;
  onClose: () => void;
}) {
  const workspace = useAppStore((state) => state.workspace);
  const refreshWorkspace = useAppStore((state) => state.refreshWorkspace);
  const tree = useWorkbenchStore((state) => state.tree);

  const [sourcePath, setSourcePath] = useState<string>('');
  const [filePaths, setFilePaths] = useState<string[]>([]);
  const [autoSort, setAutoSort] = useState(true);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isBookImport = mode === 'folder_as_book';
  const volumeOptions = tree?.volumes ?? [];
  const [volumeChoice, setVolumeChoice] = useState<string | null>(targetVolumeId ?? null);

  // 章节导入时切换目标卷后立即重新预览。
  const source = isBookImport ? sourcePath : filePaths.join('|');
  useEffect(() => {
    if (!source) {
      setPreview(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    previewImport({
      mode,
      sourcePath: isBookImport ? sourcePath : (filePaths[0] ?? ''),
      filePaths: isBookImport ? [] : filePaths,
      autoSort,
      targetVolumeId: isBookImport ? null : volumeChoice,
      bookId: isBookImport ? null : bookId,
    })
      .then((result) => {
        if (!cancelled) {
          setPreview(result);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled) setError(describeError(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [source, autoSort, mode, sourcePath, filePaths, volumeChoice, bookId, isBookImport]);

  const totals = useMemo(() => {
    if (!preview) return { words: 0, count: 0 };
    return {
      words: preview.items.reduce((sum, item) => sum + item.wordCount, 0),
      count: preview.items.length,
    };
  }, [preview]);

  const chooseSource = async () => {
    setError(null);
    if (isBookImport) {
      const selected = await pickDirectory({ title: '选择要导入的作品文件夹' });
      if (selected) {
        setSourcePath(selected);
        setFilePaths([]);
      }
      return;
    }
    const files = await pickTextFiles({ title: '选择要导入的 .txt 章节' });
    if (files.length > 0) {
      setFilePaths(files);
      setSourcePath(files[0] ?? '');
    }
  };

  const submit = async () => {
    if (!workspace || !preview || preview.items.length === 0) return;
    setSubmitting(true);
    setError(null);
    try {
      const report = await executeImport(workspace.workspacePath, {
        mode,
        sourcePath: isBookImport ? sourcePath : (filePaths[0] ?? ''),
        filePaths: isBookImport ? [] : filePaths,
        autoSort,
        bookId: isBookImport ? null : bookId,
        targetVolumeId: isBookImport ? null : volumeChoice,
        titlePrefix: null,
      });
      await refreshWorkspace();
      if (isBookImport) {
        toast(`已导入《${report.bookTitle ?? '新作品'}》：${report.imported} 章`, 'success');
      } else {
        toast(`已导入 ${report.imported} 个章节`, 'success');
        if (tree && bookId) {
          // 章节导入后刷新当前工作台目录树。
          const next = await getBookTree(workspace.workspacePath, bookId);
          useWorkbenchStore.setState({ tree: next });
        }
      }
      onClose();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="lg">
        <ModalHeader>
          <ModalTitle>{isBookImport ? '导入已有作品' : '导入章节'}</ModalTitle>
          <ModalDescription>
            {isBookImport
              ? '选择一个装有 .txt 稿件的文件夹，子文件夹会映射为卷。'
              : '选择一个或多个 .txt 文件，导入到指定卷或草稿箱。'}
          </ModalDescription>
        </ModalHeader>

        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => void chooseSource()} disabled={loading}>
              <FolderSearch className="size-4" aria-hidden />
              {isBookImport ? '选择文件夹' : '选择 .txt 文件'}
            </Button>
            <span className="min-w-0 flex-1 truncate text-[12px] font-mono text-[var(--muted)]">
              {isBookImport
                ? sourcePath || '尚未选择文件夹'
                : filePaths.length > 0
                  ? `已选择 ${filePaths.length} 个文件`
                  : '尚未选择文件'}
            </span>
          </div>

          {!isBookImport && volumeOptions.length > 0 && (
            <div>
              <FieldLabel htmlFor="import-target">导入到</FieldLabel>
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    id="import-target"
                    type="button"
                    aria-label="导入到"
                    className="flex h-10 w-full items-center justify-between gap-2 rounded-md border border-[var(--line-strong)] bg-[var(--card)] px-3 text-left text-[13px] text-[var(--ink)] transition-colors hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-action)]"
                  >
                    <span className="truncate">
                      {volumeChoice
                        ? (volumeOptions.find((v) => v.volumeId === volumeChoice)?.title ??
                          '灵感与草稿箱')
                        : '灵感与草稿箱'}
                    </span>
                    <ChevronDown className="size-4 shrink-0 text-[var(--muted)]" aria-hidden />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent
                  align="start"
                  className="z-[60] max-h-60 w-[var(--radix-dropdown-menu-trigger-width)] overflow-y-auto"
                >
                  <DropdownMenuItem
                    onSelect={() => setVolumeChoice(null)}
                    className={cn(
                      'justify-between',
                      volumeChoice === null && 'bg-[var(--active)] font-medium',
                    )}
                  >
                    <span className="truncate">灵感与草稿箱</span>
                    {volumeChoice === null ? (
                      <Check className="size-3.5 shrink-0 text-[var(--p-action)]" aria-hidden />
                    ) : null}
                  </DropdownMenuItem>
                  {volumeOptions.map((volume) => {
                    const selected = volumeChoice === volume.volumeId;
                    return (
                      <DropdownMenuItem
                        key={volume.volumeId}
                        onSelect={() => setVolumeChoice(volume.volumeId)}
                        className={cn('justify-between', selected && 'bg-[var(--active)] font-medium')}
                      >
                        <span className="truncate">{volume.title}</span>
                        {selected ? (
                          <Check className="size-3.5 shrink-0 text-[var(--p-action)]" aria-hidden />
                        ) : null}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          )}

          <label className="flex cursor-pointer items-center gap-2 text-[13px] text-[var(--ink)]">
            <input
              type="checkbox"
              checked={autoSort}
              onChange={(event) => setAutoSort(event.target.checked)}
              className="size-4 accent-[var(--p-action)]"
            />
            按文件名首个阿拉伯数字排序
          </label>

          {loading && <p className="text-[13px] text-[var(--muted)]">正在读取并嗅探编码…</p>}

          {preview && !loading && (
            <>
              <div className="max-h-[280px] overflow-y-auto rounded-md border border-[var(--line)]">
                <table className="w-full border-collapse text-[12.5px]">
                  <thead className="sticky top-0 bg-[var(--sidebar)] text-left text-[var(--muted)]">
                    <tr>
                      <th className="px-3 py-2 font-normal">文件</th>
                      <th className="px-3 py-2 font-normal">编码</th>
                      <th className="px-3 py-2 font-normal">字数</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.items.map((item) => (
                      <tr key={item.sourcePath} className="border-t border-[var(--line)]">
                        <td className="max-w-[360px] truncate px-3 py-2 text-[var(--ink)]">
                          {item.folder ? <span className="text-[var(--muted)]">{item.folder} / </span> : null}
                          {item.fileName}
                          {item.leadingNumber !== null && (
                            <span className="ml-2 rounded bg-[var(--hover)] px-1 text-[11px] text-[var(--muted)]">
                              #{item.leadingNumber}
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-[var(--muted)]">{encodingLabel(item.encoding)}</td>
                        <td className="px-3 py-2 text-[var(--muted)]">
                          {item.wordCount.toLocaleString('zh-CN')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap gap-x-4 gap-y-1 text-[12px] text-[var(--muted)]">
                <span>
                  共 {totals.count} 个文件 · {totals.words.toLocaleString('zh-CN')} 字
                </span>
                {preview.folders.length > 0 && <span>卷：{preview.folders.join('、')}</span>}
                {preview.skippedNonTxt > 0 && <span>跳过非 .txt 文件 {preview.skippedNonTxt} 个</span>}
                {preview.skippedFailed > 0 && (
                  <span className="text-[var(--danger)]">读取失败 {preview.skippedFailed} 个</span>
                )}
              </div>
              <p className="m-0 text-[12px] text-[var(--ink)]">{preview.readOnlyNotice}</p>
            </>
          )}

          {preview && !loading && preview.items.length === 0 && (
            <p className="text-[13px] text-[var(--muted)]">没有可导入的 .txt 文件</p>
          )}

          {error && <p className="m-0 text-[12.5px] text-[var(--danger)]">{error}</p>}
        </div>

        <ModalFooter className="justify-between">
          {isBookImport ? (
            <button
              type="button"
              onClick={() => useUiStore.getState().openModal({ type: 'import-cloud-workspace' })}
              className="mr-auto text-[12.5px] text-[var(--muted)] underline-offset-2 transition-colors hover:text-[var(--ink)] hover:underline"
            >
              改为导入整座云端书库 ›
            </button>
          ) : (
            <span />
          )}
          <div className="flex items-center gap-2.5">
            <Button variant="secondary" onClick={onClose} disabled={submitting}>
              取消
            </Button>
            <Button
              variant="primary"
              onClick={() => void submit()}
              disabled={submitting || loading || !preview || preview.items.length === 0}
            >
              <Upload className="size-4" aria-hidden />
              {submitting ? '正在导入…' : `确认导入${preview ? ` ${preview.items.length} 项` : ''}`}
            </Button>
          </div>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
