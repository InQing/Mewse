import { AlertTriangle, FolderOpen, Info } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { coverArt, CoverPicker } from '@/components/library/cover-picker';
import {
  Modal,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from '@/components/ui/modal';
import { FieldHint, FieldLabel, Input, Textarea } from '@/components/ui/input';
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
import { bookTitle, previewSafeName } from '@/lib/format';
import { cn } from '@/lib/utils';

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
    case 'unsaved-note':
      return <UnsavedNoteModal onClose={closeModal} />;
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

  const safeName = previewSafeName(title);
  const willRename = safeName.length > 0 && safeName !== title.trim();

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
          <ModalDescription id="create-book-desc">
            将在当前书库中创建作品文件夹，并初始化草稿箱、第一卷、回收站与元数据。
          </ModalDescription>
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
            {willRename ? (
              <FieldHint>
                文件夹名将保存为 <span className="font-mono">{safeName || '（空）'}</span>
                ，显示标题仍保留你输入的完整名称。
              </FieldHint>
            ) : null}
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
              placeholder="留空则显示「还没有写简介」"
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
  const safeName = previewSafeName(trimmed);
  const willRenameFolder = trimmed.length > 0 && trimmed !== book.title;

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
          <ModalDescription>
            修改名称会同步重命名本地作品文件夹；若文件夹被占用导致失败，将自动回滚且不改动任何文件。
          </ModalDescription>
        </ModalHeader>

        <div className="space-y-4">
          <div>
            <FieldLabel htmlFor="edit-book-title">作品名称（对应本地文件夹）</FieldLabel>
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
            {willRenameFolder ? (
              <FieldHint>
                文件夹将由 <span className="font-mono">{book.title}</span> 重命名为{' '}
                <span className="font-mono">{safeName || '（空）'}</span>
                {safeName !== trimmed ? '（已自动过滤非法字符）' : ''}
              </FieldHint>
            ) : null}
          </div>

          <div className="grid grid-cols-2 gap-4 max-[520px]:grid-cols-1">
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
              <FieldLabel htmlFor="edit-book-cover">当前封面</FieldLabel>
              <div
                id="edit-book-cover"
                className="flex h-[42px] items-center gap-2 rounded-md border border-[var(--line)] bg-[var(--sidebar)] px-3 text-[12.5px] text-[var(--muted)]"
              >
                <span
                  aria-hidden
                  className="size-4 rounded border border-black/10"
                  style={{ background: coverArt(cover).bg }}
                />
                {coverArt(cover).label}
                <span className="ml-auto text-[11px]">可在下方更换</span>
              </div>
            </div>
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
            仅从书架列表移除此作品，<strong className="text-[var(--ink)]">不会删除任何文稿</strong>。
            作品文件夹会被移动到书库的隐藏目录 <span className="font-mono">.mewse/removed/</span>{' '}
            中，之后仍可手动找回。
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
  const [path, setPath] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (target?: string) => {
    const next = (target ?? path).trim();
    if (!next) {
      setError('请选择或填写书库路径');
      return;
    }
    setError(null);
    try {
      await switchToWorkspace(next);
      onClose();
    } catch (err) {
      setError(describeError(err));
    }
  };

  const handlePick = async () => {
    setPending(true);
    try {
      const selected = await pickDirectory({ title: '选择本地书库文件夹' });
      if (selected) {
        setPath(selected);
        await submit(selected);
      }
    } finally {
      setPending(false);
    }
  };

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="md">
        <ModalHeader>
          <ModalTitle>切换书库</ModalTitle>
          <ModalDescription>
            书库是一个普通本地文件夹。切换后书架会立即刷新为所选书库中的作品，原书库内容不会被移动或修改。
          </ModalDescription>
        </ModalHeader>

        <div className="space-y-4">
          <div className="rounded-md border border-[var(--line)] bg-[var(--sidebar)] px-3 py-2.5 text-[12px]">
            <p className="mb-1 text-[var(--muted)]">当前书库</p>
            <p className="m-0 break-all font-mono text-[11.5px] text-[var(--ink)]">
              {workspace?.workspacePath ?? '未挂载'}
            </p>
          </div>

          <div>
            <FieldLabel htmlFor="switch-workspace-path">新的书库路径</FieldLabel>
            <div className="flex flex-col gap-2 sm:flex-row">
              <Input
                id="switch-workspace-path"
                value={path}
                autoFocus
                spellCheck={false}
                placeholder="例如 D:\Writing\另一部书库"
                onChange={(event) => {
                  setPath(event.target.value);
                  setError(null);
                }}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') void submit();
                }}
                className="font-mono text-[12.5px]"
              />
              <Button
                variant="secondary"
                onClick={() => void handlePick()}
                disabled={busy || pending}
                className="shrink-0"
              >
                <FolderOpen className="size-4" aria-hidden />
                浏览…
              </Button>
            </div>
            <FieldHint>目录不存在时会自动创建并初始化为空白书库。</FieldHint>
          </div>

          {error ? <InlineError message={error} /> : null}
        </div>

        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            variant="primary"
            onClick={() => void submit()}
            disabled={busy || pending || !path.trim()}
          >
            {busy ? '正在切换…' : '挂载此书库'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/* ----------------------------- 通用 ------------ ------------------- */

function UnsavedNoteModal({ onClose }: { onClose: () => void }) {
  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="sm">
        <ModalHeader>
          <ModalTitle>写作工作台即将开放</ModalTitle>
          <ModalDescription>
            目录树、三栏工作台与纯文本编辑器将在下一阶段（M2–M3）交付。当前版本已可安全地建立书库、
            新建与整理作品。
          </ModalDescription>
        </ModalHeader>
        <ModalFooter>
          <Button variant="primary" onClick={onClose}>
            知道了
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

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
