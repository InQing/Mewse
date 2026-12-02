import { Check, ChevronDown, ChevronRight, Pin, Trash2 } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { cn } from '@/lib/utils';
import { useJournalStore } from '@/stores/journal';
import type { NoteItem } from '@/types/ipc';

/**
 * 手账「灵感」页签（V2-S2-FR-6.2）：
 * - 顶部单行极简输入框回车速记（防中文 IME 组合输入误触，支持解析 `#标签`）；
 * - 支持按 `#标签` 筛选、置顶、删除；
 * - 勾选「已使用」后自动归拢折叠至底部「已使用」区。
 */
export function NotesTab() {
  // 浅比较避免 `?? []` 每次返回新数组导致快照永不相等（无限重渲染）。
  const notes = useJournalStore(
    useShallow((s) => s.data?.notes ?? []),
  );
  const noteTagFilter = useJournalStore((s) => s.noteTagFilter);
  const noteUsedExpanded = useJournalStore((s) => s.noteUsedExpanded);
  const setNoteTagFilter = useJournalStore((s) => s.setNoteTagFilter);
  const toggleNoteUsedExpanded = useJournalStore((s) => s.toggleNoteUsedExpanded);
  const addNoteFromInput = useJournalStore((s) => s.addNoteFromInput);
  const toggleNoteUsed = useJournalStore((s) => s.toggleNoteUsed);
  const toggleNotePinned = useJournalStore((s) => s.toggleNotePinned);
  const deleteNote = useJournalStore((s) => s.deleteNote);

  const [draftInput, setDraftInput] = useState('');

  const allTags = useMemo(() => {
    const seen = new Set<string>();
    const out: string[] = [];
    for (const n of notes) {
      for (const tag of n.tags) {
        if (tag && !seen.has(tag)) {
          seen.add(tag);
          out.push(tag);
        }
      }
    }
    return out;
  }, [notes]);

  const effectiveFilter =
    noteTagFilter !== 'all' && !allTags.includes(noteTagFilter) ? 'all' : noteTagFilter;

  const { activeNotes, usedNotes } = useMemo(() => {
    const matches = (n: NoteItem) =>
      effectiveFilter === 'all' || n.tags.includes(effectiveFilter);
    const active = notes
      .filter((n) => !n.used && matches(n))
      .sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.createdAt - a.createdAt);
    const used = notes
      .filter((n) => n.used && matches(n))
      .sort((a, b) => b.updatedAt - a.updatedAt);
    return { activeNotes: active, usedNotes: used };
  }, [notes, effectiveFilter]);

  const handleKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== 'Enter') return;
    if (event.nativeEvent.isComposing || event.keyCode === 229) return;
    event.preventDefault();
    const raw = draftInput;
    if (!raw.trim()) return;
    setDraftInput('');
    void addNoteFromInput(raw);
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3">
      <div>
        <input
          type="text"
          value={draftInput}
          onChange={(e) => setDraftInput(e.target.value)}
          onKeyDown={handleKeyDown}
          aria-label="速记灵感"
          placeholder="记一句灵感或台词（可附 #标签），回车速记…"
          className="h-9 w-full rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--paper)] px-3 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)]/75 transition-colors focus:border-[var(--p-action)] focus:outline-none"
        />
      </div>

      {allTags.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          <FilterPill
            active={effectiveFilter === 'all'}
            label="全部"
            onClick={() => setNoteTagFilter('all')}
          />
          {allTags.map((tag) => (
            <FilterPill
              key={tag}
              active={effectiveFilter === tag}
              label={`#${tag}`}
              onClick={() => setNoteTagFilter(tag)}
            />
          ))}
        </div>
      ) : null}

      <div className="min-h-0 flex-1 space-y-2 overflow-y-auto pr-0.5">
        {activeNotes.length > 0 ? (
          activeNotes.map((note) => (
            <NoteCard
              key={note.id}
              note={note}
              onToggleUsed={() => void toggleNoteUsed(note.id)}
              onTogglePinned={() => void toggleNotePinned(note.id)}
              onDelete={() => void deleteNote(note.id)}
            />
          ))
        ) : (
          <div className="rounded-[var(--r-md)] border border-dashed border-[var(--line)] px-4 py-8 text-center text-[12px] text-[var(--muted)]">
            暂无待用灵感，在上方输入敲回车即可记录
          </div>
        )}

        {usedNotes.length > 0 ? (
          <div className="mt-3 border-t border-[var(--line)] pt-2">
            <button
              type="button"
              onClick={toggleNoteUsedExpanded}
              className="flex w-full items-center justify-between rounded-[var(--r-sm)] px-1.5 py-1.5 text-[12px] font-medium text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <span>已使用 ({usedNotes.length})</span>
              {noteUsedExpanded ? (
                <ChevronDown className="size-3.5" aria-hidden />
              ) : (
                <ChevronRight className="size-3.5" aria-hidden />
              )}
            </button>
            {noteUsedExpanded ? (
              <div className="mt-1.5 space-y-2">
                {usedNotes.map((note) => (
                  <NoteCard
                    key={note.id}
                    note={note}
                    onToggleUsed={() => void toggleNoteUsed(note.id)}
                    onTogglePinned={() => void toggleNotePinned(note.id)}
                    onDelete={() => void deleteNote(note.id)}
                  />
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </div>
  );
}

function FilterPill({
  active,
  label,
  onClick,
}: {
  active: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cn(
        'rounded-full border px-2.5 py-0.5 text-[11px] transition-colors',
        active
          ? 'border-[var(--p-action)] bg-[var(--tag-bg)] font-medium text-[var(--tag-ink)]'
          : 'border-[var(--line)] bg-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
      )}
    >
      {label}
    </button>
  );
}

function NoteCard({
  note,
  onToggleUsed,
  onTogglePinned,
  onDelete,
}: {
  note: NoteItem;
  onToggleUsed: () => void;
  onTogglePinned: () => void;
  onDelete: () => void;
}) {
  return (
    <article
      data-note-id={note.id}
      className={cn(
        'group rounded-[var(--r-md)] border bg-[var(--card)] px-3 py-2.5 transition-colors',
        note.pinned ? 'border-[var(--line-strong)]' : 'border-[var(--line)]',
        note.used && 'opacity-65',
      )}
    >
      <div className="flex items-start gap-2.5">
        <button
          type="button"
          onClick={onToggleUsed}
          aria-label={note.used ? '标记为待用' : '标记为已使用'}
          aria-pressed={note.used}
          className={cn(
            'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-[4px] border transition-colors',
            note.used
              ? 'border-[var(--p-action)] bg-[var(--p-action)] text-[var(--p-action-ink)]'
              : 'border-[var(--line-strong)] bg-transparent hover:border-[var(--p-action)]',
          )}
        >
          {note.used ? <Check className="size-3" aria-hidden /> : null}
        </button>
        <p
          className={cn(
            'm-0 min-w-0 flex-1 whitespace-pre-wrap break-words text-[12.5px] leading-[1.6] text-[var(--ink)]',
            note.used && 'line-through text-[var(--muted)]',
          )}
        >
          {note.text}
        </p>
      </div>

      <div className="mt-2 flex items-center justify-between gap-2 pl-6">
        <div className="flex flex-wrap items-center gap-1">
          {note.tags.map((tag) => (
            <span
              key={tag}
              className="rounded bg-[var(--tag-bg)] px-1.5 py-0.5 text-[10.5px] text-[var(--tag-ink)]"
            >
              #{tag}
            </span>
          ))}
        </div>

        <div className="flex items-center gap-0.5">
          {!note.used ? (
            <button
              type="button"
              onClick={onTogglePinned}
              title={note.pinned ? '取消置顶' : '置顶'}
              aria-label={note.pinned ? '取消置顶' : '置顶'}
              aria-pressed={note.pinned}
              className={cn(
                'flex size-6 items-center justify-center rounded transition-colors',
                note.pinned
                  ? 'text-[var(--p-action)] bg-[var(--tag-bg)]'
                  : 'text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
              )}
            >
              <Pin className="size-3" aria-hidden />
            </button>
          ) : null}
          <button
            type="button"
            onClick={onDelete}
            title="删除"
            aria-label="删除灵感"
            className="flex size-6 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--danger)]"
          >
            <Trash2 className="size-3" aria-hidden />
          </button>
        </div>
      </div>
    </article>
  );
}
