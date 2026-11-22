import {
  ChevronDown,
  ChevronRight,
  FileText,
  FolderOpen,
  Lightbulb,
  MoreHorizontal,
  Plus,
  Trash2,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { useUiStore } from '@/stores';
import { useWorkbenchStore, type DropTarget } from '@/stores/workbench';
import type { DocNode, TreeVolume } from '@/types/ipc';

/**
 * 左侧三段式目录树（UI 设计 §4.3）：
 * 1. 灵感与草稿箱（固定置顶）；2. 卷 → 章两级正文树；3. 回收站（固定置底）。
 *
 * 不展示数量角标；当前文档以柔和高亮底色 + 轻量指示点标记。
 * 新建、重命名、移动、删除通过明确的添加入口与上下文菜单完成，拖拽只作为效率增强。
 */
export function WorkbenchTree({ onRequestImport }: { onRequestImport: () => void }) {
  const tree = useWorkbenchStore((state) => state.tree);
  const activeDocId = useWorkbenchStore((state) => state.activeDocId);
  const draftsCollapsed = useWorkbenchStore((state) => state.draftsCollapsed);
  const collapsedVolumeIds = useWorkbenchStore((state) => state.collapsedVolumeIds);
  const toggleDrafts = useWorkbenchStore((state) => state.toggleDrafts);
  const toggleVolume = useWorkbenchStore((state) => state.toggleVolume);
  const setActiveDoc = useWorkbenchStore((state) => state.setActiveDoc);

  /**
   * 目录点击的落点规则（FR-5.4）：
   * - 单栏：打开到主写栏；
   * - 双栏：先填对照栏（若对照栏已有文档，则打开到主写栏），符合“左栏对照、右栏续写”的直觉。
   */
  const openDocInPane = async (docId: string) => {
    const { splitOpen, referenceDocId } = useWorkbenchStore.getState();
    if (splitOpen && !referenceDocId) {
      await setActiveDoc(docId, { pane: 'reference' });
      return;
    }
    if (splitOpen && referenceDocId && referenceDocId === docId) return;
    await setActiveDoc(docId);
  };
  const removeDoc = useWorkbenchStore((state) => state.removeDoc);
  const removeVolume = useWorkbenchStore((state) => state.removeVolume);
  const move = useWorkbenchStore((state) => state.move);
  const openTrash = useWorkbenchStore((state) => state.openTrash);
  const setSidebarCollapsed = useWorkbenchStore((state) => state.setSidebarCollapsed);
  const openModal = useUiStore((state) => state.openModal);

  const [dragging, setDragging] = useState<DragState | null>(null);
  const [dropHint, setDropHint] = useState<DropHint | null>(null);

  if (!tree) return null;

  const handleDragStart = (state: DragState) => setDragging(state);
  const handleDragEnd = () => {
    setDragging(null);
    setDropHint(null);
  };

  const commitDrop = async (target: DropTarget) => {
    if (!dragging) return;
    setDragging(null);
    setDropHint(null);
    if (dragging.kind === 'volume') {
      if (target.parentType !== 'volume' || target.volumeId === dragging.volumeId) return;
      const index = tree.volumes.findIndex((volume) => volume.volumeId === target.volumeId);
      if (index < 0) return;
      await move({ nodeType: 'volume', nodeId: dragging.volumeId, targetIndex: index });
      return;
    }
    if (target.parentType === 'volume' && !target.volumeId) return;
    await move({
      nodeType: 'doc',
      nodeId: dragging.docId,
      targetParentType: target.parentType,
      targetVolumeId: target.volumeId,
      targetIndex: target.index,
    });
  };

  const requestDocTitle = (parentType: 'drafts' | 'volume', volumeId: string | null) => {
    openModal({
      type: 'new-doc',
      parentType,
      volumeId,
      volumeTitle:
        parentType === 'drafts'
          ? '灵感与草稿箱'
          : (tree.volumes.find((volume) => volume.volumeId === volumeId)?.title ?? '新章节'),
    });
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-10 shrink-0 items-center justify-between px-3">
        <span className="text-[12px] font-medium tracking-[0.08em] text-[var(--muted)]">作品目录</span>
        <div className="flex items-center gap-0.5">
          <button
            type="button"
            onClick={() => openModal({ type: 'new-volume' })}
            title="新建卷"
            aria-label="新建卷"
            className="flex size-7 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <Plus className="size-3.5" aria-hidden />
          </button>
          <button
            type="button"
            onClick={() => setSidebarCollapsed(true)}
            title="收起目录"
            aria-label="收起目录"
            className="flex size-7 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <ChevronRight className="size-3.5 rotate-180" aria-hidden />
          </button>
        </div>
      </div>

      {/* 中段：草稿箱 + 卷章树，可滚动 */}
      <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
        {/* 灵感与草稿箱（固定置顶） */}
        <section
          className={cn(
            'mb-1 rounded-md transition-colors',
            dropHint?.kind === 'block' && dropHint.parentType === 'drafts' && 'bg-[var(--active)]',
          )}
          onDragOver={(event) => {
            if (dragging?.kind !== 'doc') return;
            event.preventDefault();
            setDropHint({ kind: 'block', parentType: 'drafts' });
          }}
          onDragLeave={() => setDropHint(null)}
          onDrop={(event) => {
            event.preventDefault();
            void commitDrop({ parentType: 'drafts', volumeId: null, index: null });
          }}
        >
          <SectionHeader
            icon={<Lightbulb className="size-3.5" aria-hidden />}
            title="灵感与草稿箱"
            collapsed={draftsCollapsed}
            onToggle={toggleDrafts}
            onAdd={() => requestDocTitle('drafts', null)}
            addLabel="新建草稿"
          />
          {!draftsCollapsed && (
            <ul className="m-0 list-none p-0">
              {tree.drafts.map((doc) => (
                <DocRow
                  key={doc.docId}
                  doc={doc}
                  depth={1}
                  active={activeDocId === doc.docId}
                  onOpen={() => void openDocInPane(doc.docId)}
                  onRename={(title) => renameDoc(doc.docId, title)}
                  onDelete={() => removeDoc(doc.docId)}
                  onDragStart={() => handleDragStart({ kind: 'doc', docId: doc.docId })}
                  onDragEnd={handleDragEnd}
                  dropIndex={dropHint?.kind === 'line' && dropHint.parentType === 'drafts' ? dropHint.index : null}
                  onDragOverIndex={(index) => {
                    if (dragging?.kind !== 'doc') return;
                    setDropHint({ kind: 'line', parentType: 'drafts', index });
                  }}
                  onDropAt={(index) => {
                    void commitDrop({ parentType: 'drafts', volumeId: null, index });
                  }}
                />
              ))}
              {tree.drafts.length === 0 && <EmptyRow text="还没有草稿" />}
            </ul>
          )}
        </section>

        {/* 正文卷章树 */}
        <div className="mt-2 flex items-center justify-between px-1.5 pb-1">
          <span className="text-[12px] font-medium tracking-[0.08em] text-[var(--muted)]">正文</span>
          <button
            type="button"
            onClick={onRequestImport}
            title="导入章节"
            aria-label="导入章节"
            className="flex size-6 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <FileText className="size-3.5" aria-hidden />
          </button>
        </div>

        {tree.volumes.map((volume) => (
          <VolumeSection
            key={volume.volumeId}
            volume={volume}
            collapsed={collapsedVolumeIds.includes(volume.volumeId)}
            activeDocId={activeDocId}
            dragging={dragging}
            dropHint={dropHint}
            onToggle={() => toggleVolume(volume.volumeId)}
            onAddDoc={() => requestDocTitle('volume', volume.volumeId)}
            onRenameVolume={(title) => {
              void useWorkbenchStore.getState().rename({
                nodeType: 'volume',
                nodeId: volume.volumeId,
                title,
              });
            }}
            onDeleteVolume={() => removeVolume(volume.volumeId)}
            onOpenDoc={(docId) => void openDocInPane(docId)}
            onRenameDoc={(docId, title) => renameDoc(docId, title)}
            onDeleteDoc={(docId) => removeDoc(docId)}
            onDragStart={handleDragStart}
            onDragEnd={handleDragEnd}
            setDropHint={setDropHint}
            onDrop={(target) => void commitDrop(target)}
          />
        ))}
        {tree.volumes.length === 0 && <EmptyRow text="还没有正文卷" />}
      </div>

      {/* 底段：回收站（固定置底，与正文目录视觉区分） */}
      <div className="shrink-0 border-t border-[var(--line)] p-2">
        <button
          type="button"
          onClick={() => void openTrash()}
          className="flex w-full items-center gap-2 rounded-md px-2 py-2 text-left text-[13px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          <Trash2 className="size-3.5 shrink-0" aria-hidden />
          回收站
        </button>
      </div>
    </div>
  );

  const renameDoc = (docId: string, title: string) => {
    void useWorkbenchStore.getState().rename({ nodeType: 'doc', nodeId: docId, title });
  };

  function VolumeSection({
    volume,
    collapsed,
    activeDocId: currentDocId,
    dragging: currentDragging,
    dropHint: currentDropHint,
    onToggle,
    onAddDoc,
    onRenameVolume,
    onDeleteVolume,
    onOpenDoc,
    onRenameDoc,
    onDeleteDoc,
    onDragStart: startDrag,
    onDragEnd: endDrag,
    setDropHint: setHint,
    onDrop,
  }: {
    volume: TreeVolume;
    collapsed: boolean;
    activeDocId: string | null;
    dragging: DragState | null;
    dropHint: DropHint | null;
    onToggle: () => void;
    onAddDoc: () => void;
    onRenameVolume: (title: string) => void;
    onDeleteVolume: () => void;
    onOpenDoc: (docId: string) => void;
    onRenameDoc: (docId: string, title: string) => void;
    onDeleteDoc: (docId: string) => void;
    onDragStart: (state: DragState) => void;
    onDragEnd: () => void;
    setDropHint: (hint: DropHint | null) => void;
    onDrop: (target: DropTarget) => void;
  }) {
    const [renaming, setRenaming] = useState(false);
    const blockActive = currentDropHint?.kind === 'block' && currentDropHint.volumeId === volume.volumeId;

    return (
      <section
        className={cn('mb-0.5 rounded-md', blockActive && 'bg-[var(--active)]')}
        onDragOver={(event) => {
          if (currentDragging?.kind !== 'doc') return;
          event.preventDefault();
          setHint({ kind: 'block', parentType: 'volume', volumeId: volume.volumeId });
        }}
        onDragLeave={() => setHint(null)}
        onDrop={(event) => {
          event.preventDefault();
          onDrop({
            parentType: 'volume',
            volumeId: volume.volumeId,
            index: volume.chapters.length,
          });
        }}
      >
        <div
          draggable={!renaming}
          onDragStart={() => startDrag({ kind: 'volume', volumeId: volume.volumeId })}
          onDragEnd={endDrag}
          className="group flex items-center gap-0.5 rounded-md pr-1"
        >
          <button
            type="button"
            onClick={onToggle}
            aria-expanded={!collapsed}
            className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left text-[13px] text-[var(--ink)] transition-colors hover:bg-[var(--hover)]"
          >
            {collapsed ? (
              <ChevronRight className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
            ) : (
              <ChevronDown className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
            )}
            <FolderOpen className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
            {renaming ? (
              <InlineTitle
                value={volume.title}
                onCommit={(title) => {
                  setRenaming(false);
                  if (title) onRenameVolume(title);
                }}
                onCancel={() => setRenaming(false)}
              />
            ) : (              <span className="truncate">{volume.title}</span>
            )}
          </button>
          <RowMenu
            onAdd={onAddDoc}
            addLabel="新建章节"
            onRename={() => setRenaming(true)}
            onDelete={onDeleteVolume}
            deleteLabel="删除整卷"
          />
        </div>
        {!collapsed && (
          <ul className="m-0 list-none p-0">
            {volume.chapters.map((doc, index) => (
              <DocRow
                key={doc.docId}
                doc={doc}
                depth={2}
                active={currentDocId === doc.docId}
                onOpen={() => onOpenDoc(doc.docId)}
                onRename={(title) => onRenameDoc(doc.docId, title)}
                onDelete={() => onDeleteDoc(doc.docId)}
                onDragStart={() => startDrag({ kind: 'doc', docId: doc.docId })}
                onDragEnd={endDrag}
                dropIndex={
                  currentDropHint?.kind === 'line' && currentDropHint.volumeId === volume.volumeId
                    ? currentDropHint.index
                    : null
                }
                onDragOverIndex={(targetIndex) => {
                  if (currentDragging?.kind !== 'doc') return;
                  setHint({ kind: 'line', parentType: 'volume', volumeId: volume.volumeId, index: targetIndex });
                }}
                onDropAt={(targetIndex) => {
                  onDrop({ parentType: 'volume', volumeId: volume.volumeId, index: targetIndex });
                }}
                hintIndex={index}
              />
            ))}
          </ul>
        )}
      </section>
    );
  }
}

type DragState =
  | { kind: 'doc'; docId: string }
  | { kind: 'volume'; volumeId: string };

type DropHint =
  | { kind: 'block'; parentType: 'drafts' | 'volume'; volumeId?: string }
  | { kind: 'line'; parentType: 'drafts' | 'volume'; volumeId?: string; index: number };

function SectionHeader({
  icon,
  title,
  collapsed,
  onToggle,
  onAdd,
  addLabel,
}: {
  icon: React.ReactNode;
  title: string;
  collapsed: boolean;
  onToggle: () => void;
  onAdd: () => void;
  addLabel: string;
}) {
  return (
    <div className="group flex items-center gap-0.5 rounded-md pr-1">
      <button
        type="button"
        onClick={onToggle}
        aria-expanded={!collapsed}
        className="flex min-w-0 flex-1 items-center gap-1.5 rounded-md px-1.5 py-1.5 text-left text-[13px] text-[var(--ink)] transition-colors hover:bg-[var(--hover)]"
      >
        {collapsed ? (
          <ChevronRight className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
        ) : (
          <ChevronDown className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
        )}
        <span className="shrink-0 text-[var(--muted)]">{icon}</span>
        <span className="truncate">{title}</span>
      </button>
      <button
        type="button"
        onClick={onAdd}
        title={addLabel}
        aria-label={addLabel}
        className="flex size-6 shrink-0 items-center justify-center rounded text-[var(--muted)] opacity-0 transition-opacity hover:bg-[var(--hover)] hover:text-[var(--ink)] group-hover:opacity-100 focus-visible:opacity-100"
      >
        <Plus className="size-3.5" aria-hidden />
      </button>
    </div>
  );
}

function DocRow({
  doc,
  depth,
  active,
  onOpen,
  onRename,
  onDelete,
  onDragStart,
  onDragEnd,
  dropIndex,
  onDragOverIndex,
  onDropAt,
  hintIndex,
}: {
  doc: DocNode;
  depth: 1 | 2;
  active: boolean;
  onOpen: () => void;
  onRename: (title: string) => void;
  onDelete: () => void;
  onDragStart: () => void;
  onDragEnd: () => void;
  dropIndex: number | null;
  onDragOverIndex: (index: number) => void;
  onDropAt: (index: number) => void;
  hintIndex?: number;
}) {
  const [renaming, setRenaming] = useState(false);
  const showLine =
    dropIndex !== null && hintIndex !== undefined && dropIndex === hintIndex;

  return (
    <li className="relative">
      {showLine && (
        <span
          aria-hidden
          className="pointer-events-none absolute inset-x-2 top-0 h-0.5 rounded-full bg-[var(--p-action)]"
        />
      )}
      <div
        draggable={!renaming}
        onDragStart={(event) => {
          event.stopPropagation();
          onDragStart();
        }}
        onDragEnd={onDragEnd}
        onDragOver={(event) => {
          event.preventDefault();
          onDragOverIndex(hintIndex ?? 0);
        }}
        onDrop={(event) => {
          event.preventDefault();
          event.stopPropagation();
          onDropAt(hintIndex ?? 0);
        }}
        className={cn(
          'group flex items-center gap-0.5 rounded-md pr-1 transition-colors',
          active ? 'bg-[var(--active)]' : 'hover:bg-[var(--hover)]',
        )}
      >
        <button
          type="button"
          onClick={onOpen}
          className={cn(
            'flex min-w-0 flex-1 items-center gap-1.5 rounded-md py-1.5 pr-1 text-left text-[13px] transition-colors',
            depth === 1 ? 'pl-6' : 'pl-6',
            active ? 'text-[var(--ink)]' : 'text-[var(--muted)] hover:text-[var(--ink)]',
          )}
          title={doc.fileName}
        >
          <span
            aria-hidden
            className={cn(
              'size-1 shrink-0 rounded-full transition-colors',
              active ? 'bg-[var(--p-action)]' : 'bg-transparent',
            )}
          />
          {renaming ? (
            <InlineDocTitle
              value={doc.title}
              onCommit={(title) => {
                setRenaming(false);
                if (title) onRename(title);
              }}
              onCancel={() => setRenaming(false)}
            />
          ) : (
            <>
              {/* 章节显示卷内序号（与磁盘 `001_` 前缀一致），草稿不显示。 */}
              {depth === 2 && (
                <span className="shrink-0 font-mono text-[11px] tabular-nums text-[var(--muted)]">
                  {String(doc.order).padStart(3, '0')}
                </span>
              )}
              <span className="truncate">{doc.title}</span>
            </>
          )}
        </button>
        <RowMenu
          onRename={() => setRenaming(true)}
          onDelete={onDelete}
          deleteLabel="删除到回收站"
        />
      </div>
    </li>
  );
}

/** 卷标题内联编辑：Enter 提交、Esc 取消、失焦提交。 */
function InlineTitle({
  value,
  onCommit,
  onCancel,
}: {
  value: string;
  onCommit: (next: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const committed = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  return (
    <input
      ref={inputRef}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          committed.current = true;
          onCommit(draft.trim());
        } else if (event.key === 'Escape') {
          event.preventDefault();
          committed.current = true;
          onCancel();
        }
      }}
      onBlur={() => {
        if (committed.current) {
          committed.current = false;
          return;
        }
        const next = draft.trim();
        if (next && next !== value) onCommit(next);
        else onCancel();
      }}
      className="w-full min-w-0 rounded border border-[var(--p-action)] bg-[var(--card)] px-1 py-0.5 text-[13px] text-[var(--ink)] outline-none"
    />
  );
}

function InlineDocTitle({  value,
  onCommit,
  onCancel,
}: {
  value: string;
  onCommit: (next: string) => void;
  onCancel: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const committed = useRef(false);
  const inputRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);
  return (
    <input
      ref={inputRef}
      value={draft}
      onChange={(event) => setDraft(event.target.value)}
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        if (event.key === 'Enter') {
          event.preventDefault();
          committed.current = true;
          onCommit(draft.trim());
        } else if (event.key === 'Escape') {
          event.preventDefault();
          committed.current = true;
          onCancel();
        }
      }}
      onBlur={() => {
        if (committed.current) {
          committed.current = false;
          return;
        }
        const next = draft.trim();
        if (next && next !== value) onCommit(next);
        else onCancel();
      }}
      className="w-full rounded border border-[var(--p-action)] bg-[var(--card)] px-1 py-0.5 text-[13px] text-[var(--ink)] outline-none"
    />
  );
}

function RowMenu({
  onAdd,
  addLabel,
  onRename,
  onDelete,
  deleteLabel,
}: {
  onAdd?: () => void;
  addLabel?: string;
  onRename: () => void;
  onDelete: () => void;
  deleteLabel: string;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label="更多操作"
          onClick={(event) => event.stopPropagation()}
          className="flex size-6 shrink-0 items-center justify-center rounded text-[var(--muted)] opacity-0 transition-opacity hover:bg-[var(--hover)] hover:text-[var(--ink)] group-hover:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100"
        >
          <MoreHorizontal className="size-3.5" aria-hidden />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="min-w-[150px]">
        {onAdd && addLabel && (
          <DropdownMenuItem onSelect={() => onAdd()}>
            <Plus className="size-3.5" aria-hidden />
            {addLabel}
          </DropdownMenuItem>
        )}
        <DropdownMenuItem onSelect={() => onRename()}>重命名</DropdownMenuItem>
        <DropdownMenuSeparator />
        <DropdownMenuItem destructive onSelect={() => onDelete()}>
          <Trash2 className="size-3.5" aria-hidden />
          {deleteLabel}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function EmptyRow({ text }: { text: string }) {
  return (
    <li className="list-none px-2 py-1.5 pl-6 text-[12.5px] text-[var(--muted)]">{text}</li>
  );
}
