import { ArrowLeft, Check, ChevronDown, Edit3, GripVertical, Plus, Search, Trash2 } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { ChipInput } from '@/components/studio/chip-input';
import { MarkdownEditor } from '@/components/studio/markdown-editor';
import { StudioOccurrenceSection } from '@/components/studio/studio-occurrence';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { toast } from '@/stores';
import { plainStudioSummary, useStudioStore } from '@/stores/studio';

/**
 * 世界书页签（V2-FR-2.1 / V2-FR-2.2）：
 * - 自由分类管理（内置默认分类、新建、内联重命名、拖拽排序、非空迁移/连带直删确认）；
 * - 极简词条档案（名称、分类、别名、标签、Markdown 正文）与实时关键词/分类检索。
 */
export function WorldTab() {
  const data = useStudioStore((s) => s.data);
  const worldSearch = useStudioStore((s) => s.worldSearch);
  const activeCategoryId = useStudioStore((s) => s.activeCategoryId);
  const activeEntryId = useStudioStore((s) => s.activeEntryId);
  const setWorldSearch = useStudioStore((s) => s.setWorldSearch);
  const setActiveCategoryId = useStudioStore((s) => s.setActiveCategoryId);
  const setActiveEntryId = useStudioStore((s) => s.setActiveEntryId);
  const addWorldCategory = useStudioStore((s) => s.addWorldCategory);
  const renameWorldCategory = useStudioStore((s) => s.renameWorldCategory);
  const reorderWorldCategories = useStudioStore((s) => s.reorderWorldCategories);
  const createWorldEntry = useStudioStore((s) => s.createWorldEntry);
  const updateWorldEntry = useStudioStore((s) => s.updateWorldEntry);
  const openConfirm = useStudioStore((s) => s.openConfirm);

  const [mobileView, setMobileView] = useState<'list' | 'detail'>('list');
  const [creatingCat, setCreatingCat] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [renamingCatId, setRenamingCatId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');
  const [dragCatId, setDragCatId] = useState<string | null>(null);
  const [dragOverCatId, setDragOverCatId] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  const categories = data?.world.categories ?? [];
  const entries = data?.world.entries ?? [];

  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);

  const catCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const e of entries) {
      map.set(e.categoryId, (map.get(e.categoryId) ?? 0) + 1);
    }
    return map;
  }, [entries]);

  const filteredEntries = useMemo(() => {
    const q = worldSearch.trim().toLowerCase();
    return entries.filter((e) => {
      if (activeCategoryId !== 'all' && e.categoryId !== activeCategoryId) return false;
      if (!q) return true;
      const hay = [e.name, ...e.aliases, ...e.tags, e.body].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [entries, activeCategoryId, worldSearch]);

  const activeEntry = entries.find((e) => e.id === activeEntryId) ?? null;

  useEffect(() => {
    if (activeEntryId) {
      setMobileView('detail');
    }
  }, [activeEntryId]);

  const handleCommitNewCategory = async () => {
    const trimmed = newCatName.trim();
    if (!trimmed) return;
    setNewCatName('');
    setCreatingCat(false);
    await addWorldCategory(trimmed);
  };

  const handleCommitRenameCategory = async (catId: string) => {
    const trimmed = renameDraft.trim();
    setRenamingCatId(null);
    if (trimmed) {
      await renameWorldCategory(catId, trimmed);
    }
  };

  const handleCreateEntry = async () => {
    const id = await createWorldEntry('');
    if (id) {
      setMobileView('detail');
      setTimeout(() => nameInputRef.current?.focus(), 40);
    }
  };

  return (
    <div className="mewse-studio-split flex min-h-0 flex-1" data-mobile-view={mobileView}>
      {/* 左侧主列表（分类 + 词条） */}
      <aside
        aria-label="世界书分类与词条"
        className="mewse-studio-master flex w-[268px] shrink-0 flex-col border-r border-[var(--line)] bg-[var(--sidebar)]"
      >
        <div className="p-2.5 pb-2">
          <div className="flex h-8 items-center gap-1.5 rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--card)] px-2.5 focus-within:border-[var(--p-action)]">
            <Search className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
            <input
              type="search"
              value={worldSearch}
              onChange={(e) => setWorldSearch(e.target.value)}
              placeholder="搜索词条、别名、标签..."
              aria-label="搜索世界书词条"
              autoComplete="off"
              className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none"
            />
          </div>
        </div>

        {/* 自由分类区 */}
        <div className="border-b border-[var(--line)] px-2.5 pb-2">
          <div className="mb-1 flex items-center justify-between px-1">
            <span className="text-[11px] font-medium tracking-wide text-[var(--muted)]">分类</span>
            <button
              type="button"
              onClick={() => {
                setCreatingCat(true);
                setNewCatName('');
              }}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11.5px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <Plus className="size-3" aria-hidden />
              新建
            </button>
          </div>

          {creatingCat ? (
            <div className="mb-1.5 flex items-center gap-1">
              <input
                type="text"
                autoFocus
                maxLength={20}
                value={newCatName}
                onChange={(e) => setNewCatName(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') void handleCommitNewCategory();
                  if (e.key === 'Escape') setCreatingCat(false);
                }}
                placeholder="分类名称"
                autoComplete="off"
                className="h-7 min-w-0 flex-1 rounded-[var(--r-sm)] border border-[var(--p-action)] bg-[var(--card)] px-2 text-[12px] text-[var(--ink)] focus:outline-none"
              />
              <button
                type="button"
                onClick={() => void handleCommitNewCategory()}
                className="h-7 rounded-[var(--r-sm)] bg-[var(--p-action)] px-2 text-[11.5px] text-[var(--p-action-ink)]"
              >
                添加
              </button>
              <button
                type="button"
                onClick={() => setCreatingCat(false)}
                className="h-7 rounded-[var(--r-sm)] px-1.5 text-[11.5px] text-[var(--muted)] hover:bg-[var(--hover)]"
              >
                取消
              </button>
            </div>
          ) : null}

          <div className="max-h-[164px] space-y-0.5 overflow-y-auto">
            <div
              role="button"
              tabIndex={0}
              onClick={() => setActiveCategoryId('all')}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') setActiveCategoryId('all');
              }}
              className={cn(
                'flex cursor-pointer items-center justify-between rounded-[var(--r-sm)] px-2 py-1 text-[12.5px] transition-colors',
                activeCategoryId === 'all'
                  ? 'bg-[var(--active)] font-medium text-[var(--ink)]'
                  : 'text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
              )}
            >
              <span>全部词条</span>
              <span className="text-[11px] opacity-75">{entries.length}</span>
            </div>

            {categories.map((cat) => {
              const count = catCounts.get(cat.id) ?? 0;
              const isActive = activeCategoryId === cat.id;
              const isEditing = renamingCatId === cat.id;

              return (
                <div
                  key={cat.id}
                  draggable={!isEditing}
                  onDragStart={() => setDragCatId(cat.id)}
                  onDragOver={(e) => {
                    if (dragCatId && dragCatId !== cat.id) {
                      e.preventDefault();
                      setDragOverCatId(cat.id);
                    }
                  }}
                  onDragLeave={() => setDragOverCatId((prev) => (prev === cat.id ? null : prev))}
                  onDrop={(e) => {
                    e.preventDefault();
                    setDragOverCatId(null);
                    if (dragCatId && dragCatId !== cat.id) {
                      void reorderWorldCategories(dragCatId, cat.id);
                    }
                    setDragCatId(null);
                  }}
                  onDragEnd={() => {
                    setDragCatId(null);
                    setDragOverCatId(null);
                  }}
                  onClick={() => {
                    if (!isEditing) setActiveCategoryId(cat.id);
                  }}
                  className={cn(
                    'group flex cursor-pointer items-center gap-1 rounded-[var(--r-sm)] px-1.5 py-1 text-[12.5px] transition-colors',
                    isActive
                      ? 'bg-[var(--active)] font-medium text-[var(--ink)]'
                      : 'text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                    dragOverCatId === cat.id && 'ring-1 ring-[var(--p-action)]',
                  )}
                >
                  <GripVertical
                    className="size-3 shrink-0 cursor-grab opacity-35 group-hover:opacity-75"
                    aria-hidden
                  />
                  {isEditing ? (
                    <input
                      type="text"
                      autoFocus
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onClick={(e) => e.stopPropagation()}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleCommitRenameCategory(cat.id);
                        if (e.key === 'Escape') setRenamingCatId(null);
                      }}
                      onBlur={() => void handleCommitRenameCategory(cat.id)}
                      className="h-5 min-w-0 flex-1 rounded border border-[var(--p-action)] bg-[var(--card)] px-1 text-[12px] text-[var(--ink)] focus:outline-none"
                    />
                  ) : (
                    <>
                      <span className="min-w-0 flex-1 truncate">{cat.name}</span>
                      <span className="text-[11px] opacity-70 group-hover:hidden">{count}</span>
                      <span
                        className="hidden items-center gap-0.5 group-hover:flex"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          title="重命名分类"
                          aria-label={`重命名 ${cat.name}`}
                          onClick={() => {
                            setRenamingCatId(cat.id);
                            setRenameDraft(cat.name);
                          }}
                          className="rounded p-0.5 hover:bg-[var(--card)] hover:text-[var(--ink)]"
                        >
                          <Edit3 className="size-3" aria-hidden />
                        </button>
                        <button
                          type="button"
                          title="删除分类"
                          aria-label={`删除 ${cat.name}`}
                          onClick={() => {
                            const others = categories.filter((c) => c.id !== cat.id);
                            if (others.length === 0 && count > 0) {
                              toast('至少保留一个分类，或先将词条删除', 'warning');
                              return;
                            }
                            openConfirm({
                              kind: 'delete-world-category',
                              category: cat,
                              entryCount: count,
                              otherCategories: others,
                            });
                          }}
                          className="rounded p-0.5 hover:bg-[var(--card)] hover:text-[var(--danger)]"
                        >
                          <Trash2 className="size-3" aria-hidden />
                        </button>
                      </span>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* 词条列表 */}
        <div className="flex items-center justify-between px-3 py-2">
          <span className="text-[11px] font-medium text-[var(--muted)]">
            词条 ({filteredEntries.length})
          </span>
          <button
            type="button"
            onClick={() => void handleCreateEntry()}
            className="inline-flex items-center gap-1 rounded-[var(--r-sm)] bg-[var(--p-action)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--p-action-ink)] transition-opacity hover:opacity-90"
          >
            <Plus className="size-3" aria-hidden />
            新建词条
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2.5 pb-3">
          {filteredEntries.length === 0 ? (
            <div className="py-8 text-center text-[12px] text-[var(--muted)]">暂无匹配词条</div>
          ) : (
            filteredEntries.map((entry) => {
              const selected = entry.id === activeEntryId;
              return (
                <button
                  key={entry.id}
                  type="button"
                  onClick={() => {
                    setActiveEntryId(entry.id);
                    setMobileView('detail');
                  }}
                  className={cn(
                    'w-full rounded-[var(--r-sm)] border px-2.5 py-2 text-left transition-colors',
                    selected
                      ? 'border-[var(--line-strong)] bg-[var(--card)] shadow-[var(--shadow-card)]'
                      : 'border-transparent hover:bg-[var(--hover)]',
                  )}
                >
                  <div className="mb-0.5 flex items-center justify-between gap-2">
                    <span className="truncate text-[13px] font-medium text-[var(--ink)]">
                      {entry.name || '未命名词条'}
                    </span>
                    <span className="shrink-0 rounded bg-[var(--tag-bg)] px-1.5 py-0.5 text-[10.5px] text-[var(--tag-ink)]">
                      {catMap.get(entry.categoryId) ?? '未分类'}
                    </span>
                  </div>
                  <div className="truncate text-[11.5px] text-[var(--muted)]">
                    {plainStudioSummary(entry.body, 36)}
                  </div>
                </button>
              );
            })
          )}
        </div>
      </aside>

      {/* 右侧详情区 */}
      <div className="mewse-studio-detail flex min-w-0 flex-1 flex-col overflow-y-auto bg-[var(--paper)] p-5">
        {!activeEntry ? (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[13px] text-[var(--muted)]">
            <span>选择或新建一条世界书词条</span>
            <button
              type="button"
              onClick={() => void handleCreateEntry()}
              className="inline-flex items-center gap-1 rounded-[var(--r-sm)] bg-[var(--p-action)] px-3 py-1.5 text-[12.5px] font-medium text-[var(--p-action-ink)]"
            >
              <Plus className="size-3.5" aria-hidden />
              新建词条
            </button>
          </div>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col gap-4">
            <div className="mewse-studio-back-bar hidden">
              <button
                type="button"
                onClick={() => setMobileView('list')}
                className="inline-flex items-center gap-1 rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--card)] px-2 py-1 text-[12px] text-[var(--muted)] hover:text-[var(--ink)]"
              >
                <ArrowLeft className="size-3.5" aria-hidden />
                返回词条列表
              </button>
            </div>

            <div className="flex items-center gap-2.5">
              <input
                ref={nameInputRef}
                type="text"
                value={activeEntry.name}
                onChange={(e) => updateWorldEntry(activeEntry.id, { name: e.target.value })}
                placeholder="词条名称"
                aria-label="词条名称"
                autoComplete="off"
                className="min-w-0 flex-1 border-0 border-b border-[var(--line)] bg-transparent pb-1 font-serif text-[20px] font-semibold text-[var(--ink)] placeholder:text-[var(--muted)] focus:border-[var(--p-action)] focus:outline-none"
              />
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <button
                    type="button"
                    aria-label="所属分类"
                    className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--card)] px-2.5 text-[12.5px] text-[var(--ink)] transition-colors hover:bg-[var(--hover)]"
                  >
                    <span className="max-w-[120px] truncate">
                      {categories.find((c) => c.id === activeEntry.categoryId)?.name ?? '选择分类'}
                    </span>
                    <ChevronDown className="size-3.5 text-[var(--muted)]" aria-hidden />
                  </button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="max-h-64 min-w-[152px] overflow-y-auto">
                  {categories.map((c) => {
                    const selected = c.id === activeEntry.categoryId;
                    return (
                      <DropdownMenuItem
                        key={c.id}
                        onSelect={() => updateWorldEntry(activeEntry.id, { categoryId: c.id })}
                        className={cn('justify-between', selected && 'bg-[var(--active)] font-medium')}
                      >
                        <span className="truncate">{c.name}</span>
                        {selected ? <Check className="size-3.5 shrink-0 text-[var(--p-action)]" aria-hidden /> : null}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuContent>
              </DropdownMenu>
              <button
                type="button"
                title="删除词条"
                aria-label="删除词条"
                onClick={() => openConfirm({ kind: 'delete-world-entry', entry: activeEntry })}
                className="flex size-8 shrink-0 items-center justify-center rounded-[var(--r-sm)] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--danger)]"
              >
                <Trash2 className="size-4" aria-hidden />
              </button>
            </div>

            <div className="grid gap-2.5">
              <div className="grid grid-cols-[76px_1fr] items-center gap-2">
                <span className="text-[12px] text-[var(--muted)]">别名 / 简称</span>
                <ChipInput
                  items={activeEntry.aliases}
                  placeholder="输入后回车添加别名"
                  onChange={(aliases) => updateWorldEntry(activeEntry.id, { aliases })}
                />
              </div>
              <div className="grid grid-cols-[76px_1fr] items-center gap-2">
                <span className="text-[12px] text-[var(--muted)]">标签</span>
                <ChipInput
                  items={activeEntry.tags}
                  placeholder="输入后回车添加标签"
                  tone="neutral"
                  onChange={(tags) => updateWorldEntry(activeEntry.id, { tags })}
                />
              </div>
            </div>

            <StudioOccurrenceSection name={activeEntry.name} aliases={activeEntry.aliases} />

            <MarkdownEditor
              key={activeEntry.id}
              title="正文描述"
              value={activeEntry.body}
              placeholder="支持 Markdown 自由书写..."
              onChange={(body) => updateWorldEntry(activeEntry.id, { body })}
              fullHeight
            />
          </div>
        )}
      </div>
    </div>
  );
}
