import { Copy, FilePenLine, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef } from 'react';

import { toast } from '@/stores';
import { useJournalStore } from '@/stores/journal';

function copyPlainText(text: string) {
  if (navigator.clipboard && window.isSecureContext) {
    void navigator.clipboard.writeText(text).catch(() => fallbackCopy(text));
  } else {
    fallbackCopy(text);
  }
}

function fallbackCopy(text: string) {
  const ta = document.createElement('textarea');
  ta.value = text;
  ta.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
  document.body.appendChild(ta);
  ta.select();
  document.execCommand('copy');
  ta.remove();
}

/**
 * 零占位章末「作者的话」轻卡片（V2-S2-FR-5.1 / 5.2）：
 * - 本章未创建作者的话时严格返回 `null`，不占任何空间；
 * - 独立落盘至 `_journal/chapters/<docId>.json`，绝不污染 `.txt` 与字数/热力图统计。
 */
export function AuthorNoteCard({ docId, visible }: { docId: string; visible: boolean }) {
  const authorNote = useJournalStore((s) => s.getAuthorNote(docId));
  const focusToken = useJournalStore((s) => s.focusAuthorNoteToken);
  const updateAuthorNote = useJournalStore((s) => s.updateAuthorNote);
  const removeAuthorNote = useJournalStore((s) => s.removeAuthorNote);
  const flushAllPending = useJournalStore((s) => s.flushAllPending);

  const cardRef = useRef<HTMLElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const lastFocusTokenRef = useRef<number>(0);

  const resizeTextarea = () => {
    const ta = textareaRef.current;
    if (!ta) return;
    ta.style.height = 'auto';
    ta.style.height = `${Math.max(68, ta.scrollHeight)}px`;
  };

  useLayoutEffect(() => {
    if (authorNote !== null) {
      resizeTextarea();
    }
  }, [authorNote]);

  useEffect(() => {
    if (!visible || authorNote === null) return;
    if (focusToken > 0 && focusToken !== lastFocusTokenRef.current) {
      lastFocusTokenRef.current = focusToken;
      window.requestAnimationFrame(() => {
        cardRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        textareaRef.current?.focus();
      });
    }
  }, [focusToken, visible, authorNote]);

  if (!visible || authorNote === null) {
    return null;
  }

  return (
    <section
      ref={cardRef}
      aria-label="作者的话"
      data-author-note-card="true"
      className="mt-10 rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--card)] px-4 py-3 shadow-[var(--shadow-card)] transition-colors"
    >
      <div className="mb-2 flex items-center justify-between gap-2">
        <span className="flex items-center gap-1.5 text-[12px] font-medium text-[var(--muted)]">
          <FilePenLine className="size-3.5" aria-hidden />
          <span>作者的话</span>
        </span>
        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={() => {
              if (!authorNote.trim()) {
                toast('作者的话内容为空', 'info');
                return;
              }
              copyPlainText(authorNote.trim());
              toast('已单独复制作者的话', 'success');
            }}
            className="flex items-center gap-1 rounded px-2 py-0.5 text-[11.5px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <Copy className="size-3" aria-hidden />
            单独复制
          </button>
          <button
            type="button"
            onClick={() => {
              void removeAuthorNote(docId).then(() => {
                toast('已移除作者的话，恢复零占位', 'info');
              });
            }}
            aria-label="移除作者的话"
            className="flex items-center gap-1 rounded px-2 py-0.5 text-[11.5px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--danger)]"
          >
            <X className="size-3" aria-hidden />
            移除
          </button>
        </div>
      </div>

      <textarea
        ref={textareaRef}
        aria-label="作者的话内容"
        value={authorNote}
        placeholder="写点只给读者看的话…"
        rows={2}
        onChange={(e) => {
          updateAuthorNote(docId, e.target.value);
          resizeTextarea();
        }}
        onBlur={() => {
          void flushAllPending();
        }}
        className="w-full resize-none bg-transparent text-[13.5px] leading-[1.7] text-[var(--ink)] placeholder:text-[var(--muted)]/70 focus:outline-none"
      />
    </section>
  );
}
