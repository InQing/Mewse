import { AlertTriangle, Info } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { CoverPicker } from '@/components/library/cover-picker';
import {
  Modal,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from '@/components/ui/modal';
import { FieldLabel, Input, Textarea } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { pickDirectory } from '@/services/ipc';
import { toast, useAppStore, useLibraryStore, useUiStore } from '@/stores';
import {
  BOOK_STATUS_LABELS,

  describeError,
  type BookStatus,
  type BookSummary,
  type CoverPresetId,
} from '@/types/ipc';
import { bookTitle } from '@/lib/format';
import { cn } from '@/lib/utils';
import {
  DeleteVolumeModal,
  EmptyTrashModal,
  ImportPreviewModal,
  NewDocModal,
  NewVolumeModal,
  PurgeTrashModal,
} from '@/components/workbench/workbench-modals';
import {
  CloseFlushErrorModal,
  ExportChapterModal,
  UnsavedSwitchGuardModal,
} from '@/components/workbench/export-chapter-modal';
import { CloudUpdateModal } from '@/components/sync/cloud-update-modal';
import {
  ExternalDeletedModal,
  SyncConflictModal,
  UnlinkCloudModal,
} from '@/components/sync/conflict-modal';
import { ImportCloudWorkspaceModal } from '@/components/sync/import-cloud-modal';
import { HeatmapModal } from '@/components/workbench/heatmap-modal';
import { SnapshotDiffModal } from '@/components/workbench/snapshot-diff-modal';
import { useSyncStore } from '@/stores/sync';

const STATUS_OPTIONS = (Object.keys(BOOK_STATUS_LABELS) as BookStatus[]).map((status) => ({
  value: status,
  label: BOOK_STATUS_LABELS[status],
}));

/** 统一渲染当前弹窗，由 `useUiStore.modal` 单一驱动，避免多弹窗叠加。 */
export function ModalHost() {
  const modal = useUiStore((state) => state.modal);
  const closeModal = useUiStore((state) => state.closeModal);

  switch (modal.type) {
    case 'create-book':
      return <CreateBookModal onClose={closeModal} />;
    case 'edit-book':
      return <EditBookModal book={modal.book} onClose={closeModal} />;
    case 'remove-book':
      return <RemoveBookModal book={modal.book} onClose={closeModal} />;
    case 'delete-book':
      return <DeleteBookModal book={modal.book} onClose={closeModal} />;
    case 'switch-workspace':
      return <SwitchWorkspaceModal onClose={closeModal} />;
    case 'snapshot-diff':
      return (
        <SnapshotDiffModal
          docId={modal.docId}
          snapId={modal.snapId}
          title={modal.title}
          onClose={closeModal}
        />
      );
    case 'heatmap':
      return (
        <HeatmapModal
          bookId={modal.bookId}
          bookTitle={modal.bookTitle}
          onClose={closeModal}
        />
      );
    case 'new-volume':
      return <NewVolumeModal onClose={closeModal} />;
    case 'new-doc':
      return (
        <NewDocModal
          parentType={modal.parentType}
          volumeId={modal.volumeId}
          volumeTitle={modal.volumeTitle}
          onClose={closeModal}
        />
      );
    case 'confirm-delete-volume':
      return (
        <DeleteVolumeModal
          volumeId={modal.volumeId}
          title={modal.title}
          chapterCount={modal.chapterCount}
          onClose={closeModal}
        />
      );
    case 'import-preview':
      return (
        <ImportPreviewModal
          mode={modal.mode}
          bookId={modal.bookId ?? null}
          targetVolumeId={modal.targetVolumeId ?? null}
          onClose={closeModal}
        />
      );
    case 'purge-trash':
      return (
        <PurgeTrashModal trashIds={modal.trashIds} titles={modal.titles} onClose={closeModal} />
      );
    case 'empty-trash':
      return <EmptyTrashModal count={modal.count} onClose={closeModal} />;
    case 'export-chapter':
      return (
        <ExportChapterModal
          docId={modal.docId}
          title={modal.title}
          content={modal.content}
          onClose={closeModal}
        />
      );
    case 'unsaved-switch-guard':
      return (
        <UnsavedSwitchGuardModal
          targetDocId={modal.targetDocId}
          targetAction={modal.targetAction}
          errorMessage={modal.errorMessage}
          onClose={closeModal}
        />
      );
    case 'close-flush-error':
      return <CloseFlushErrorModal failures={modal.failures} onClose={closeModal} />;
    case 'import-cloud-workspace':
      return <ImportCloudWorkspaceModal onClose={closeModal} />;
    case 'cloud-updates':
      return <CloudUpdateModal onClose={closeModal} />;
    case 'sync-conflict':
      return <SyncConflictModal onClose={closeModal} />;
    case 'unlink-cloud':
      return <UnlinkCloudModal onClose={closeModal} />;
    case 'external-deleted':
      return <ExternalDeletedModal onClose={closeModal} />;
    default:
      return null;
  }
}

/* ----------------------------- 新建作品 ----------------------------- */

function CreateBookModal({ onClose }: { onClose: () => void }) {
  const createBook = useLibraryStore((state) => state.createBook);
  const submitting = useLibraryStore((state) => state.submitting);
  const [title, setTitle] = useState('');
  const [author, setAuthor] = useState('');
  const [summary, setSummary] = useState('');
  const [status, setStatus] = useState<BookStatus>('serializing');
  const [cover, setCover] = useState<CoverPresetId>('tide');
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (!title.trim()) {
      setError('请填写作品名称');
      return;
    }
    setError(null);
    try {
      const created = await createBook({
        title: title.trim(),
        author: author.trim(),
        summary: summary.trim(),
        status,
        coverPreset: cover,
      });
      toast(`作品${bookTitle(created.title)}已创建，标准目录已初始化`, 'success');
      onClose();
    } catch (err) {
      setError(describeError(err));
    }
  };

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="md" aria-describedby="create-book-desc">
        <ModalHeader>
          <ModalTitle>新建作品</ModalTitle>
        </ModalHeader>

        <div className="space-y-4">
          <div>
            <FieldLabel htmlFor="book-title">作品名称</FieldLabel>
            <Input
              id="book-title"
              value={title}
              autoFocus
              maxLength={60}
              placeholder="给新的故事一个名字"
              onChange={(event) => {
                setTitle(event.target.value);
                setError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === 'Enter') void submit();
              }}
            />
          </div>

          <div>
            <FieldLabel htmlFor="book-author">作者</FieldLabel>
            <Input
              id="book-author"
              value={author}
              maxLength={40}
              placeholder="可留空"
              onChange={(event) => setAuthor(event.target.value)}
            />
          </div>

          <div>
            <FieldLabel>封面</FieldLabel>
            <CoverPicker value={cover} onChange={(value) => setCover(value as CoverPresetId)} previewTitle={title} />
          </div>

          <div>
            <FieldLabel htmlFor="book-summary">一句话简介</FieldLabel>
            <Textarea
              id="book-summary"
              value={summary}
              maxLength={200}
              rows={2}
              placeholder="可留空"
              onChange={(event) => setSummary(event.target.value)}
            />
          </div>

          <div>
            <FieldLabel>连载状态</FieldLabel>
            <Segmented
              aria-label="连载状态"
              value={status}
              options={STATUS_OPTIONS}
              onChange={(value) => setStatus(value)}
            />
          </div>

          {error ? <InlineError message={error} /> : null}
        </div>

        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={submitting}>
            {submitting ? '正在创建…' : '创建作品'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/* ----------------------------- 编辑作品 ----------------------------- */

function EditBookModal({ book, onClose }: { book: BookSummary; onClose: () => void }) {
  const updateBook = useLibraryStore((state) => state.updateBook);
  const submitting = useLibraryStore((state) => state.submitting);
  const [title, setTitle] = useState(book.title);
  const [author, setAuthor] = useState(book.author);
  const [summary, setSummary] = useState(book.summary);
  const [status, setStatus] = useState<BookStatus>(book.status);
  const [cover, setCover] = useState<CoverPresetId>(book.coverPreset as CoverPresetId);
  const [error, setError] = useState<string | null>(null);

  const trimmed = title.trim();

  const submit = async () => {
    if (!trimmed) {
      setError('作品名称不能为空');
      return;
    }
    setError(null);
    try {
      await updateBook(book.bookId, {
        title: trimmed,
        author: author.trim(),
        summary: summary.trim(),
        status,
        coverPreset: cover,
      });
      toast(`已更新${bookTitle(trimmed)}的信息`, 'success');
      onClose();
    } catch (err) {
      setError(describeError(err));
    }
  };

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="md">
        <ModalHeader>
          <ModalTitle>作品信息</ModalTitle>
        </ModalHeader>

        <div className="space-y-4">
          <div>
            <FieldLabel htmlFor="edit-book-title">作品名称</FieldLabel>
            <Input
              id="edit-book-title"
              value={title}
              autoFocus
              maxLength={60}
              onChange={(event) => {
                setTitle(event.target.value);
                setError(null);
              }}
            />
          </div>

          <div>
            <FieldLabel htmlFor="edit-book-author">作者</FieldLabel>
            <Input
              id="edit-book-author"
              value={author}
              maxLength={40}
              onChange={(event) => setAuthor(event.target.value)}
            />
          </div>

          <div>
            <FieldLabel>封面</FieldLabel>
            <CoverPicker
              value={cover}
              onChange={(value) => setCover(value as CoverPresetId)}
              previewTitle={title}
            />
          </div>

          <div>
            <FieldLabel htmlFor="edit-book-summary">一句话简介</FieldLabel>
            <Textarea
              id="edit-book-summary"
              value={summary}
              maxLength={200}
              rows={2}
              onChange={(event) => setSummary(event.target.value)}
            />
          </div>

          <div>
            <FieldLabel>连载状态</FieldLabel>
            <Segmented
              aria-label="连载状态"
              value={status}
              options={STATUS_OPTIONS}
              onChange={(value) => setStatus(value)}
            />
          </div>

          <div className="rounded-md border border-[var(--line)] bg-[var(--sidebar)] px-3 py-2.5 text-[11.5px] leading-relaxed text-[var(--muted)]">
            <span className="mb-1 flex items-center gap-1.5 text-[var(--ink)]">
              <Info className="size-3.5" aria-hidden />
              磁盘位置
            </span>
            <span className="break-all font-mono">{book.folderPath}</span>
          </div>

          {error ? <InlineError message={error} /> : null}
        </div>

        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button variant="primary" onClick={() => void submit()} disabled={submitting}>
            {submitting ? '正在保存…' : '保存信息'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/* ----------------------------- 从书架移除 ----------------------------- */

function RemoveBookModal({ book, onClose }: { book: BookSummary; onClose: () => void }) {
  const removeBook = useLibraryStore((state) => state.removeBook);
  const submitting = useLibraryStore((state) => state.submitting);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    setError(null);
    try {
      await removeBook(book.bookId, false);
      toast(`${bookTitle(book.title)}已从书架移除，文稿仍完整保留在磁盘`, 'success');
      onClose();
    } catch (err) {
      setError(describeError(err));
    }
  };

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="sm">
        <ModalHeader>
          <ModalTitle>从书架移除{bookTitle(book.title)}？</ModalTitle>
          <ModalDescription>
            仅从书架列表移除，<strong className="text-[var(--ink)]">不会删除任何文稿</strong>，
            作品文件夹会保留在本地可随时找回。
          </ModalDescription>
        </ModalHeader>

        <div className="rounded-md border border-[var(--line)] bg-[var(--sidebar)] px-3 py-2.5 text-[12px] text-[var(--muted)]">
          <p className="mb-1 text-[var(--ink)]">受影响文件夹</p>
          <p className="m-0 break-all font-mono text-[11.5px]">{book.folderPath}</p>
        </div>

        {error ? <InlineError message={error} className="mt-4" /> : null}

        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button variant="danger" onClick={() => void submit()} disabled={submitting}>
            {submitting ? '正在移除…' : '确认移除'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/* ----------------------------- 物理删除 ----------------------------- */

function DeleteBookModal({ book, onClose }: { book: BookSummary; onClose: () => void }) {
  const removeBook = useLibraryStore((state) => state.removeBook);
  const submitting = useLibraryStore((state) => state.submitting);
  const [confirmText, setConfirmText] = useState('');
  const [error, setError] = useState<string | null>(null);

  const expected = useMemo(() => book.title, [book.title]);
  const canDelete = confirmText.trim() === expected;

  const submit = async () => {
    if (!canDelete) return;
    setError(null);
    try {
      await removeBook(book.bookId, true);
      toast(`${bookTitle(book.title)}已彻底删除`, 'success');
      onClose();
    } catch (err) {
      setError(describeError(err));
    }
  };

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="sm">
        <ModalHeader>
          <ModalTitle className="flex items-center gap-2 text-[var(--danger)]">
            <AlertTriangle className="size-5 shrink-0" aria-hidden />
            彻底删除{bookTitle(book.title)}
          </ModalTitle>
          <ModalDescription>
            此操作会<strong className="text-[var(--danger)]">永久删除本地磁盘上的整个作品目录</strong>
            ，包括全部正文、快照与回收站内容，无法撤销。
          </ModalDescription>
        </ModalHeader>

        <div className="space-y-3">
          <div className="rounded-md border border-[color-mix(in_srgb,var(--danger)_35%,var(--line))] bg-[color-mix(in_srgb,var(--danger)_7%,transparent)] px-3 py-2.5 text-[12px] leading-relaxed text-[var(--muted)]">
            <p className="mb-1 text-[var(--ink)]">
              将删除 {book.docCount} 个文档、{book.volumeCount} 个卷，共{' '}
              {book.wordCount.toLocaleString('zh-CN')} 字
            </p>
            <p className="m-0 break-all font-mono text-[11.5px]">{book.folderPath}</p>
          </div>

          <div>
            <FieldLabel htmlFor="delete-confirm">
              请输入作品名称 <span className="font-mono text-[var(--ink)]">{expected}</span> 以确认
            </FieldLabel>
            <Input
              id="delete-confirm"
              value={confirmText}
              autoComplete="off"
              autoFocus
              placeholder={expected}
              onChange={(event) => {
                setConfirmText(event.target.value);
                setError(null);
              }}
            />
          </div>

          {error ? <InlineError message={error} /> : null}
        </div>

        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={submitting}>
            取消
          </Button>
          <Button
            variant="danger"
            onClick={() => void submit()}
            disabled={!canDelete || submitting}
          >
            {submitting ? '正在删除…' : '永久删除'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/* ----------------------------- 切换书库 ----------------------------- */

function SwitchWorkspaceModal({ onClose }: { onClose: () => void }) {
  const workspace = useAppStore((state) => state.workspace);
  const switchToWorkspace = useAppStore((state) => state.switchToWorkspace);
  const busy = useAppStore((state) => state.busy);
  const cloudPath = useSyncStore((state) => state.overview.cloudPath);
  const bindCloudFolder = useSyncStore((state) => state.bindCloudFolder);
  const syncBusy = useSyncStore((state) => state.busy);
  const openModal = useUiStore((state) => state.openModal);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handlePick = async () => {
    setPending(true);
    setError(null);
    try {
      const selected = await pickDirectory({ title: '选择书库文件夹' });
      if (!selected) return;
      if (selected === workspace?.workspacePath) {
        onClose();
        return;
      }
      await switchToWorkspace(selected);
      onClose();
    } catch (err) {
      setError(describeError(err));
    } finally {
      setPending(false);
    }
  };

  const handleBindCloud = async () => {
    setPending(true);
    setError(null);
    try {
      const selected = await pickDirectory({ title: '选择云盘同步文件夹作为备份目录' });
      if (!selected) return;
      await bindCloudFolder(selected);
    } catch (err) {
      setError(describeError(err));
    } finally {
      setPending(false);
    }
  };

  const disabled = busy || pending || syncBusy;

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="md">
        <ModalHeader>
          <ModalTitle>当前书库与云备份</ModalTitle>
        </ModalHeader>

        <div className="space-y-3">
          <div className="rounded-md border border-[var(--line)] bg-[var(--sidebar)] px-3.5 py-2.5">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[12px] text-[var(--muted)]">本地主书库</span>
              <button
                type="button"
                disabled={disabled}
                onClick={() => void handlePick()}
                className="text-[12px] text-[var(--p-action)] underline-offset-2 hover:underline"
              >
                切换书库…
              </button>
            </div>
            <p className="m-0 break-all font-mono text-[12px] text-[var(--ink)]">
              {workspace?.workspacePath ?? '未挂载'}
            </p>
          </div>

          <div className="rounded-md border border-[var(--line)] bg-[var(--sidebar)] px-3.5 py-2.5">
            <div className="mb-1 flex items-center justify-between">
              <span className="text-[12px] text-[var(--muted)]">关联云备份目录</span>
              <button
                type="button"
                disabled={disabled}
                onClick={() => void handleBindCloud()}
                className="text-[12px] text-[var(--p-action)] underline-offset-2 hover:underline"
              >
                {cloudPath ? '更换关联' : '立即关联'}
              </button>
            </div>
            <p className="m-0 break-all font-mono text-[12px] text-[var(--ink)]">
              {cloudPath ?? '尚未关联云备份目录'}
            </p>
          </div>

          {error ? <InlineError message={error} /> : null}
        </div>

        <ModalFooter className="justify-between">
          <button
            type="button"
            disabled={disabled}
            onClick={() => openModal({ type: 'import-cloud-workspace' })}
            className="mr-auto text-[12.5px] text-[var(--muted)] underline-offset-2 transition-colors hover:text-[var(--ink)] hover:underline"
          >
            从云端备份目录导入整库 ›
          </button>
          <div className="flex items-center gap-2.5">
            <Button variant="secondary" onClick={onClose} disabled={disabled}>
              关闭
            </Button>
            <Button variant="primary" onClick={() => void handlePick()} disabled={disabled}>
              {pending || busy ? '正在切换…' : '选择其他本地书库'}
            </Button>
          </div>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/* ----------------------------- 通用 ----------------------------- */

function InlineError({ message, className }: { message: string; className?: string }) {
  return (
    <div
      role="alert"
      className={cn(
        'flex items-start gap-2 rounded-md border border-[color-mix(in_srgb,var(--danger)_38%,var(--line))] bg-[color-mix(in_srgb,var(--danger)_8%,transparent)] px-3 py-2.5 text-[12.5px] leading-relaxed text-[var(--danger)]',
        className,
      )}
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{message}</span>
    </div>
  );
}

/** 弹窗键盘兜底：Esc 关闭（Radix 内建），并阻止 Enter 冒泡触发背景按钮。 */
export function useModalKeyboardGuard(active: boolean) {
  useEffect(() => {
    if (!active) return;
    const handler = (event: KeyboardEvent) => {
      if (event.key === 'Enter') event.stopPropagation();
    };
    document.addEventListener('keydown', handler, true);
    return () => document.removeEventListener('keydown', handler, true);
  }, [active]);
}
