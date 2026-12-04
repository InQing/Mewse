import { AlertTriangle, Copy, FileText, Upload } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/ui/button';
import {
  Modal,
  ModalContent,
  ModalDescription,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from '@/components/ui/modal';
import { previewSafeName } from '@/lib/format';
import {
  confirmAppClose,
  exportChapterToFile,
  isTauriRuntime,
  pickSaveTextFile,
} from '@/services/ipc';
import { toast, useAppStore, useSettingsStore } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useJournalStore } from '@/stores/journal';
import { openJournalDrawer } from '@/stores/right-drawer';
import { useWorkbenchStore } from '@/stores/workbench';
import type { ExportMode } from '@/types/ipc';
import { describeError } from '@/types/ipc';
import { appendAuthorNote, formatForPublish, formatForPure } from '@/utils/publishFormat';

/**
 * 导出本章双模式弹窗（需求 FR-6.3、UI 设计 §5.6）。
 *
 * - 纯净原稿格式 `.txt`（可选是否首行附带章节标题）
 * - 平台发布格式 `.txt`（沿用全局发布预设）
 * - 仅导出独立副本，绝不改动书库中的原始文件。
 */
export function ExportChapterModal({
  docId,
  title,
  content,
  onClose,
}: {
  docId: string;
  title: string;
  content: string;
  onClose: () => void;
}) {
  const publishPreset = useSettingsStore((state) => state.publishPreset);
  const authorNote = useJournalStore((state) => state.getAuthorNote(docId));
  const annotations = useJournalStore(
    useShallow((state) => state.data?.annotations ?? []),
  );
  const pendingBlockingAnns = useMemo(
    () => annotations.filter((a) => a.docId === docId && !a.resolved && a.type !== 'note'),
    [annotations, docId],
  );
  const hasAuthorNote = Boolean(authorNote && authorNote.trim().length > 0);
  const [includeTitleInPure, setIncludeTitleInPure] = useState(true);
  const [includeAuthorNote, setIncludeAuthorNote] = useState(false);
  const [exporting, setExporting] = useState<ExportMode | null>(null);

  const handleCopyAuthorNoteOnly = async () => {
    const clean = authorNote?.trim();
    if (!clean) return;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(clean);
      } else {
        const ta = document.createElement('textarea');
        ta.value = clean;
        ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
      }
      toast('已单独复制作者的话', 'success');
    } catch {
      toast('复制作者的话失败', 'warning');
    }
  };

  const handleExport = async (mode: ExportMode) => {
    const safeTitle = previewSafeName(title) || '未命名章节';
    const defaultFileName =
      mode === 'publish' ? `${safeTitle}-发布版.txt` : `${safeTitle}.txt`;

    setExporting(mode);
    try {
      const targetPath = await pickSaveTextFile({
        title: mode === 'publish' ? '导出发布格式 .txt' : '导出纯净原稿 .txt',
        defaultFileName,
      });
      if (!targetPath) {
        setExporting(null);
        return;
      }
      const result = await exportChapterToFile({
        title,
        content,
        mode,
        preset: publishPreset,
        includeTitleInPure,
        targetPath,
        authorNote: hasAuthorNote ? authorNote : null,
        includeAuthorNote: hasAuthorNote && includeAuthorNote,
      });

      // 非 Tauri 浏览器预览模式触发 Blob 下载，便于在浏览器内完整体验导出结果。
      if (!isTauriRuntime() && typeof document !== 'undefined') {
        const bodyFormatted =
          mode === 'pure'
            ? formatForPure(title, content, includeTitleInPure)
            : formatForPublish(title, content, publishPreset);
        const formatted =
          hasAuthorNote && includeAuthorNote && authorNote
            ? appendAuthorNote(bodyFormatted, authorNote)
            : bodyFormatted;
        const blob = new Blob([formatted], { type: 'text/plain;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = defaultFileName;
        document.body.appendChild(a);
        a.click();
        a.remove();
        window.setTimeout(() => URL.revokeObjectURL(url), 500);
      }

      toast(result.notice, 'success');
      onClose();
    } catch (error) {
      toast(`导出失败：${describeError(error)}`, 'danger');
    } finally {
      setExporting(null);
    }
  };

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="sm">
        <ModalHeader>
          <ModalTitle>导出本章</ModalTitle>
          <ModalDescription>仅导出独立 .txt 副本，不会改动书库中的原始文件。</ModalDescription>
        </ModalHeader>

        <div className="space-y-3">
          {pendingBlockingAnns.length > 0 ? (
            <div
              role="status"
              data-export-pending-warn="true"
              className="mewse-j-soft-warn flex items-center justify-between gap-2 rounded-lg px-3.5 py-2.5 text-[12px]"
            >
              <span className="min-w-0 leading-snug">
                本章尚有 <strong>{pendingBlockingAnns.length}</strong> 条未处理的「待修 / 待查」批注（不含脂批）
              </span>
              <button
                type="button"
                onClick={() => {
                  const j = useJournalStore.getState();
                  j.setAnnScope('chapter');
                  j.setActiveTab('annotations');
                  openJournalDrawer();
                  onClose();
                }}
                className="shrink-0 rounded border border-current/25 px-2 py-1 text-[11.5px] font-medium transition-colors hover:bg-black/5"
              >
                先去处理
              </button>
            </div>
          ) : null}

          {hasAuthorNote ? (
            <div className="flex items-center justify-between gap-2 rounded-lg border border-[var(--line)] bg-[var(--sidebar)] px-3.5 py-2.5">
              <label className="flex cursor-pointer items-center gap-2 text-[12px] text-[var(--ink)]">
                <input
                  type="checkbox"
                  checked={includeAuthorNote}
                  onChange={(event) => setIncludeAuthorNote(event.target.checked)}
                  className="size-3.5 accent-[var(--p-action)]"
                />
                <span>导出文本末尾附带「作者的话」</span>
              </label>
              <button
                type="button"
                onClick={() => void handleCopyAuthorNoteOnly()}
                className="flex shrink-0 items-center gap-1 rounded px-2 py-1 text-[11.5px] font-medium text-[var(--p-action)] transition-colors hover:bg-[var(--hover)]"
              >
                <Copy className="size-3" aria-hidden />
                单独复制作话
              </button>
            </div>
          ) : null}

          <div className="rounded-lg border border-[var(--line)] bg-[var(--card)] p-4 transition-colors hover:border-[var(--p-action)]">
            <button
              type="button"
              disabled={exporting !== null}
              onClick={() => void handleExport('pure')}
              className="flex w-full items-start gap-3 text-left"
            >
              <FileText className="mt-0.5 size-4 shrink-0 text-[var(--muted)]" aria-hidden />
              <div className="min-w-0 flex-1">
                <strong className="block text-[13.5px] font-medium text-[var(--ink)]">
                  纯净原稿格式 · .txt
                </strong>
                <span className="mt-1 block text-[12px] text-[var(--muted)]">
                  保留原始段落换行与 --- 分割线
                </span>
              </div>
            </button>
            <label className="mt-3 flex cursor-pointer items-center gap-2 border-t border-[var(--line)] pt-2.5 text-[12px] text-[var(--muted)]">
              <input
                type="checkbox"
                checked={includeTitleInPure}
                onChange={(event) => setIncludeTitleInPure(event.target.checked)}
                className="size-3.5 accent-[var(--p-action)]"
              />
              <span>首行附带章节标题</span>
            </label>
          </div>

          <button
            type="button"
            disabled={exporting !== null}
            onClick={() => void handleExport('publish')}
            className="flex w-full items-start gap-3 rounded-lg border border-[var(--line)] bg-[var(--card)] p-4 text-left transition-colors hover:border-[var(--p-action)] hover:bg-[var(--hover)]"
          >
            <Upload className="mt-0.5 size-4 shrink-0 text-[var(--muted)]" aria-hidden />
            <div className="min-w-0 flex-1">
              <strong className="block text-[13.5px] font-medium text-[var(--ink)]">
                平台发布格式 · .txt
              </strong>
              <span className="mt-1 block text-[12px] text-[var(--muted)]">
                沿用当前发布预设，自动处理缩进、空行与分割线
              </span>
            </div>
          </button>
        </div>

        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={exporting !== null}>
            取消
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/**
 * 切换文档/返回书架前的保存异常守卫弹窗：
 * 当当前文档写入被锁定或失败时阻断静默切换，避免丢稿。
 */
export function UnsavedSwitchGuardModal({
  targetDocId,
  targetAction,
  errorMessage,
  onClose,
}: {
  targetDocId: string | null;
  targetAction: 'switch-doc' | 'back-library';
  errorMessage: string;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);

  const continueTarget = async (force: boolean) => {
    if (targetAction === 'back-library') {
      const ok = await useWorkbenchStore.getState().requestCloseBook(force);
      if (ok) {
        onClose();
        useAppStore.getState().enterLibrary();
      }
      return;
    }
    const ok = await useWorkbenchStore
      .getState()
      .setActiveDoc(targetDocId, { force });
    if (ok) onClose();
  };

  const handleRetry = async () => {
    setBusy(true);
    try {
      const currentId = useWorkbenchStore.getState().activeDocId;
      const saved = currentId
        ? await useDocumentSessionStore.getState().saveNow(currentId)
        : true;
      if (saved) {
        await continueTarget(false);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDiscard = async () => {
    setBusy(true);
    try {
      const currentId = useWorkbenchStore.getState().activeDocId;
      if (currentId) {
        useDocumentSessionStore.getState().discardUnsavedChanges(currentId);
      }
      await continueTarget(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="sm">
        <ModalHeader>
          <ModalTitle className="flex items-center gap-2 text-[var(--danger)]">
            <AlertTriangle className="size-5 shrink-0" aria-hidden />
            当前章节尚未保存
          </ModalTitle>
          <ModalDescription>{errorMessage}</ModalDescription>
        </ModalHeader>

        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            留在此章
          </Button>
          <Button variant="danger" onClick={() => void handleDiscard()} disabled={busy}>
            放弃未保存更改
          </Button>
          <Button variant="primary" onClick={() => void handleRetry()} disabled={busy}>
            {busy ? '重试中…' : '重试保存'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}

/**
 * 窗口关闭强刷盘发生异常时的保护弹窗：阻断直接退出并给出安全选择。
 */
export function CloseFlushErrorModal({
  failures,
  onClose,
}: {
  failures: Array<{ docId: string; title: string; message: string }>;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);

  const retryAndClose = async () => {
    setBusy(true);
    try {
      const result = await useDocumentSessionStore.getState().flushAllDirty();
      if (result.allSaved) {
        onClose();
        await confirmAppClose();
      } else {
        toast('仍有部分章节未能保存，请检查文件占用状态', 'danger');
      }
    } finally {
      setBusy(false);
    }
  };

  const forceClose = async () => {
    onClose();
    await confirmAppClose();
  };

  return (
    <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent size="sm">
        <ModalHeader>
          <ModalTitle className="flex items-center gap-2 text-[var(--danger)]">
            <AlertTriangle className="size-5 shrink-0" aria-hidden />
            退出前保存异常
          </ModalTitle>
          <ModalDescription>
            以下章节未能成功写入磁盘，已暂停退出以保护你的文稿：
          </ModalDescription>
        </ModalHeader>

        <ul className="m-0 max-h-40 list-none space-y-1.5 overflow-y-auto rounded-md border border-[var(--line)] bg-[var(--sidebar)] p-3 text-[12px]">
          {failures.map((item) => (
            <li key={item.docId} className="text-[var(--ink)]">
              <strong>《{item.title}》</strong>：{item.message}
            </li>
          ))}
        </ul>

        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            留在此处
          </Button>
          <Button variant="danger" onClick={() => void forceClose()} disabled={busy}>
            放弃未保存内容并退出
          </Button>
          <Button variant="primary" onClick={() => void retryAndClose()} disabled={busy}>
            {busy ? '重试中…' : '重试保存并退出'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
