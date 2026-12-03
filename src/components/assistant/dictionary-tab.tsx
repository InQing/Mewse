import {
  ArrowDown,
  ArrowLeft,
  ArrowUp,
  Check,
  ChevronDown,
  Copy,
  Edit3,
  Plus,
  RotateCcw,
  Search,
  Trash2,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FieldLabel, Input, Textarea } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import { toast } from '@/stores';
import { useAssistantStore } from '@/stores/assistant';
import type { TechniqueEntry } from '@/types/ipc';

function copyExampleText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

/**
 * 「描法词典」写作手法字典页签（V2-S3-FR-4.1 ~ FR-4.4）：
 * - 开箱内置 7 大描写场景分类与 28 条基础手法词条；
 * - 支持场景筛选、实时关键词检索、结构化扫读详情与一键复制示范片段；
 * - 内置条目与自建条目全量可编辑、删除（绝不静默复活），支持受二次确认保护的「恢复预置缺失」。
 */
export function DictionaryTab() {
  const data = useAssistantStore((s) => s.data);
  const activeCatId = useAssistantStore((s) => s.prefs.dictCategory);
  const setDictCategory = useAssistantStore((s) => s.setDictCategory);
  const addTechCategory = useAssistantStore((s) => s.addTechCategory);
  const renameTechCategory = useAssistantStore((s) => s.renameTechCategory);
  const moveTechCategory = useAssistantStore((s) => s.moveTechCategory);
  const upsertTechEntry = useAssistantStore((s) => s.upsertTechEntry);
  const openConfirm = useAssistantStore((s) => s.openConfirm);

  const [search, setSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileView, setMobileView] = useState<'list' | 'detail'>('list');

  /* 分类内联增改 */
  const [creatingCat, setCreatingCat] = useState(false);
  const [newCatName, setNewCatName] = useState('');
  const [renamingCatId, setRenamingCatId] = useState<string | null>(null);
  const [renameDraft, setRenameDraft] = useState('');

  /* 词条新建/编辑态 */
  const [editingMode, setEditingMode] = useState<'view' | 'create' | 'edit'>('view');
  const [draftName, setDraftName] = useState('');
  const [draftCatId, setDraftCatId] = useState('');
  const [draftCoreIdea, setDraftCoreIdea] = useState('');
  const [draftExamples, setDraftExamples] = useState('');
  const [draftTips, setDraftTips] = useState('');
  const [draftNotes, setDraftNotes] = useState('');
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [copiedEx, setCopiedEx] = useState(false);

  const nameInputRef = useRef<HTMLInputElement | null>(null);
  const notesTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const categories = useMemo(() => data?.techCategories ?? [], [data]);
  const entries = useMemo(() => data?.techEntries ?? [], [data]);

  const catMap = useMemo(() => new Map(categories.map((c) => [c.id, c.name])), [categories]);

  const catCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const entry of entries) {
      map.set(entry.categoryId, (map.get(entry.categoryId) ?? 0) + 1);
    }
    return map;
  }, [entries]);

  const effectiveCatId =
    activeCatId === 'all' || catMap.has(activeCatId) ? activeCatId : 'all';

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return entries.filter((item) => {
      if (effectiveCatId !== 'all' && item.categoryId !== effectiveCatId) return false;
      if (!q) return true;
      const hay = [item.name, item.coreIdea, item.examples, item.tips, item.notes]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    });
  }, [entries, effectiveCatId, search]);

  const selectedEntry = useMemo(() => {
    if (selectedId) {
      const hit = entries.find((e) => e.id === selectedId);
      if (hit) return hit;
    }
    return filtered[0] ?? entries[0] ?? null;
  }, [entries, filtered, selectedId]);

  useEffect(() => {
    if (editingMode !== 'view') return;
    if (selectedId && !entries.some((e) => e.id === selectedId)) {
      setSelectedId(filtered[0]?.id ?? null);
    }
  }, [entries, filtered, selectedId, editingMode]);

  const startCreate = () => {
    const defaultCat =
      effectiveCatId !== 'all' && catMap.has(effectiveCatId)
        ? effectiveCatId
        : (categories[0]?.id ?? '');
    setDraftName('');
    setDraftCatId(defaultCat);
    setDraftCoreIdea('');
    setDraftExamples('');
    setDraftTips('');
    setDraftNotes('');
    setFormError(null);
    setEditingMode('create');
    setMobileView('detail');
    window.setTimeout(() => nameInputRef.current?.focus(), 30);
  };

  const startEdit = (entry: TechniqueEntry, focusNotes = false) => {
    setSelectedId(entry.id);
    setDraftName(entry.name);
    setDraftCatId(entry.categoryId);
    setDraftCoreIdea(entry.coreIdea);
    setDraftExamples(entry.examples);
    setDraftTips(entry.tips);
    setDraftNotes(entry.notes);
    setFormError(null);
    setEditingMode('edit');
    setMobileView('detail');
    window.setTimeout(() => {
      if (focusNotes) notesTextareaRef.current?.focus();
      else nameInputRef.current?.focus();
    }, 30);
  };

  const handleSaveEntry = async () => {
    const name = draftName.trim();
    const coreIdea = draftCoreIdea.trim();
    if (!name) {
      setFormError('请填写手法名称');
      return;
    }
    if (!coreIdea) {
      setFormError('请填写核心思路');
      return;
    }
    const targetCatId = draftCatId || categories[0]?.id || '';
    if (!targetCatId) {
      setFormError('请先创建一个描写分类');
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      const saved = await upsertTechEntry({
        id: editingMode === 'edit' ? selectedEntry?.id : undefined,
        categoryId: targetCatId,
        name,
        coreIdea,
        examples: draftExamples,
        tips: draftTips,
        notes: draftNotes,
        isPreset: editingMode === 'edit' ? selectedEntry?.isPreset : false,
      });
      if (saved) setSelectedId(saved.id);
      setEditingMode('view');
      toast(editingMode === 'edit' ? '已保存手法修改' : '已添加描写手法', 'success');
    } catch {
      setFormError('保存失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCommitNewCategory = async () => {
    const trimmed = newCatName.trim();
    setCreatingCat(false);
    setNewCatName('');
    if (!trimmed) return;
    await addTechCategory(trimmed);
  };

  const handleCommitRenameCategory = async (catId: string) => {
    const trimmed = renameDraft.trim();
    setRenamingCatId(null);
    if (trimmed) {
      await renameTechCategory(catId, trimmed);
    }
  };

  const handleCopyExample = async (text: string) => {
    const ok = await copyExampleText(text);
    if (ok) {
      setCopiedEx(true);
      toast('已复制示范片段', 'success');
      window.setTimeout(() => setCopiedEx(false), 1400);
    }
  };

  return (
    <div className="mewse-assistant-split flex min-h-0 flex-1" data-mobile-view={mobileView}>
      {/* 左侧主列表：搜索 + 场景分类 + 手法目录 */}
      <aside
        aria-label="描法分类与词条"
        className="mewse-assistant-master flex w-[252px] shrink-0 flex-col border-r border-[var(--line)] bg-[var(--sidebar)]"
      >
        <div className="p-2.5 pb-2">
          <div className="flex h-8 items-center gap-1.5 rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--card)] px-2.5 focus-within:border-[var(--p-action)]">
            <Search className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索手法、思路、例句…"
              aria-label="搜索描法词典"
              autoComplete="off"
              className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none"
            />
          </div>
        </div>

        {/* 描写场景分类区 */}
        <div className="border-b border-[var(--line)] px-2.5 pb-2">
          <div className="mb-1 flex items-center justify-between px-1">
            <span className="text-[11px] font-medium tracking-wide text-[var(--muted)]">描写场景</span>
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
            </div>
          ) : null}

          <div className="max-h-[148px] space-y-0.5 overflow-y-auto">
            <button
              type="button"
              onClick={() => setDictCategory('all')}
              className={cn(
                'flex w-full items-center justify-between rounded-[var(--r-sm)] px-2 py-1 text-left text-[12px] transition-colors',
                effectiveCatId === 'all'
                  ? 'bg-[var(--active)] font-medium text-[var(--ink)]'
                  : 'text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
              )}
            >
              <span>全部场景</span>
              <span className="text-[11px] opacity-70">{entries.length}</span>
            </button>

            {categories.map((cat, idx) => {
              const active = effectiveCatId === cat.id;
              const count = catCounts.get(cat.id) ?? 0;
              return (
                <div
                  key={cat.id}
                  className={cn(
                    'group flex items-center gap-1 rounded-[var(--r-sm)] px-2 py-1 text-[12px] transition-colors',
                    active
                      ? 'bg-[var(--active)] font-medium text-[var(--ink)]'
                      : 'text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                  )}
                >
                  {renamingCatId === cat.id ? (
                    <input
                      type="text"
                      autoFocus
                      maxLength={20}
                      value={renameDraft}
                      onChange={(e) => setRenameDraft(e.target.value)}
                      onBlur={() => void handleCommitRenameCategory(cat.id)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') void handleCommitRenameCategory(cat.id);
                        if (e.key === 'Escape') setRenamingCatId(null);
                      }}
                      className="h-6 min-w-0 flex-1 rounded border border-[var(--p-action)] bg-[var(--card)] px-1.5 text-[12px] text-[var(--ink)] focus:outline-none"
                    />
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => setDictCategory(cat.id)}
                        className="min-w-0 flex-1 truncate text-left"
                      >
                        {cat.name}
                      </button>
                      <span className="text-[11px] opacity-65 group-hover:hidden">{count}</span>
                      <div className="hidden shrink-0 items-center gap-0.5 group-hover:flex">
                        {idx > 0 ? (
                          <button
                            type="button"
                            onClick={() => void moveTechCategory(cat.id, 'up')}
                            title="上移"
                            aria-label={`上移 ${cat.name}`}
                            className="flex size-5 items-center justify-center rounded hover:bg-[var(--card)]"
                          >
                            <ArrowUp className="size-3" aria-hidden />
                          </button>
                        ) : null}
                        {idx < categories.length - 1 ? (
                          <button
                            type="button"
                            onClick={() => void moveTechCategory(cat.id, 'down')}
                            title="下移"
                            aria-label={`下移 ${cat.name}`}
                            className="flex size-5 items-center justify-center rounded hover:bg-[var(--card)]"
                          >
                            <ArrowDown className="size-3" aria-hidden />
                          </button>
                        ) : null}
                        <button
                          type="button"
                          onClick={() => {
                            setRenamingCatId(cat.id);
                            setRenameDraft(cat.name);
                          }}
                          title="重命名"
                          aria-label={`重命名 ${cat.name}`}
                          className="flex size-5 items-center justify-center rounded hover:bg-[var(--card)]"
                        >
                          <Edit3 className="size-3" aria-hidden />
                        </button>
                        <button
                          type="button"
                          onClick={() =>
                            openConfirm({ kind: 'tech-category', category: cat, entryCount: count })
                          }
                          title="删除分类"
                          aria-label={`删除 ${cat.name}`}
                          className="flex size-5 items-center justify-center rounded hover:bg-[var(--card)] hover:text-[var(--danger)]"
                        >
                          <Trash2 className="size-3" aria-hidden />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              );
            })}
          </div>
        </div>

        {/* 词条列表头 + 列表 */}
        <div className="flex items-center justify-between px-3 py-2">
          <span className="text-[11px] font-medium text-[var(--muted)]">
            手法目录 ({filtered.length})
          </span>
          <button
            type="button"
            data-tech-add="true"
            onClick={startCreate}
            className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[11.5px] font-medium text-[var(--p-action)] transition-colors hover:bg-[var(--hover)]"
          >
            <Plus className="size-3" aria-hidden />
            新建手法
          </button>
        </div>

        <div className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-2 pb-2">
          {filtered.length === 0 ? (
            <p className="px-2 py-8 text-center text-[12px] text-[var(--muted)]">
              暂无匹配的描写手法
            </p>
          ) : (
            filtered.map((item) => {
              const active = editingMode === 'view' && selectedEntry?.id === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  data-tech-id={item.id}
                  onClick={() => {
                    setSelectedId(item.id);
                    setEditingMode('view');
                    setMobileView('detail');
                  }}
                  className={cn(
                    'flex w-full flex-col gap-0.5 rounded-[var(--r-sm)] px-2.5 py-2 text-left transition-colors',
                    active
                      ? 'bg-[var(--card)] text-[var(--ink)] shadow-xs ring-1 ring-[var(--line-strong)]'
                      : 'text-[var(--ink)] hover:bg-[var(--hover)]',
                  )}
                >
                  <span className="truncate text-[12.5px] font-medium">{item.name}</span>
                  <span className="truncate text-[11px] text-[var(--muted)]">
                    {catMap.get(item.categoryId) ?? '未分类'}
                  </span>
                </button>
              );
            })
          )}
        </div>

        {/* 底部显式恢复预置缺失入口 */}
        <div className="shrink-0 border-t border-[var(--line)] px-2.5 py-2">
          <button
            type="button"
            data-tech-restore="true"
            onClick={() => openConfirm({ kind: 'restore-presets' })}
            className="flex w-full items-center justify-center gap-1.5 rounded-[var(--r-sm)] py-1.5 text-[11.5px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <RotateCcw className="size-3" aria-hidden />
            <span>恢复预置缺失词条</span>
          </button>
        </div>
      </aside>

      {/* 右侧详情/编辑区 */}
      <section
        aria-label="描法详情"
        className="mewse-assistant-detail flex min-w-0 flex-1 flex-col bg-[var(--paper)]"
      >
        {/* 窄宽退回条 */}
        <div className="mewse-assistant-back-bar hidden h-10 shrink-0 items-center border-b border-[var(--line)] px-3">
          <button
            type="button"
            onClick={() => {
              setMobileView('list');
              setEditingMode('view');
            }}
            className="inline-flex items-center gap-1 text-[12.5px] text-[var(--muted)] hover:text-[var(--ink)]"
          >
            <ArrowLeft className="size-3.5" aria-hidden />
            <span>返回手法列表</span>
          </button>
        </div>

        {editingMode !== 'view' ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-4">
            <div className="space-y-3.5">
              <div className="flex items-center justify-between">
                <h3 className="m-0 font-serif text-[16px] font-medium text-[var(--ink)]">
                  {editingMode === 'create' ? '新建描写手法' : '编辑描写手法'}
                </h3>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <div>
                  <FieldLabel htmlFor="tech-name">手法名称</FieldLabel>
                  <Input
                    ref={nameInputRef}
                    id="tech-name"
                    value={draftName}
                    maxLength={40}
                    placeholder="如：以静衬动"
                    onChange={(e) => {
                      setDraftName(e.target.value);
                      setFormError(null);
                    }}
                  />
                </div>
                <div>
                  <FieldLabel>所属分类</FieldLabel>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <button
                        type="button"
                        aria-label="选择所属分类"
                        className="flex h-9 w-full items-center justify-between rounded-[var(--r-sm)] border border-[var(--line-strong)] bg-[var(--card)] px-3 text-[13px] text-[var(--ink)] transition-colors hover:bg-[var(--hover)]"
                      >
                        <span className="truncate">
                          {catMap.get(draftCatId) ?? '请选择分类'}
                        </span>
                        <ChevronDown className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
                      </button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent
                      align="start"
                      className="z-[70] max-h-60 min-w-[180px] overflow-y-auto"
                    >
                      {categories.map((cat) => {
                        const selected = cat.id === draftCatId;
                        return (
                          <DropdownMenuItem
                            key={cat.id}
                            onSelect={() => setDraftCatId(cat.id)}
                            className={cn('justify-between', selected && 'bg-[var(--active)] font-medium')}
                          >
                            <span className="truncate">{cat.name}</span>
                            {selected ? (
                              <Check className="size-3.5 text-[var(--p-action)]" aria-hidden />
                            ) : null}
                          </DropdownMenuItem>
                        );
                      })}
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>

              <div>
                <FieldLabel htmlFor="tech-core">核心思路 / 怎么写</FieldLabel>
                <Textarea
                  id="tech-core"
                  value={draftCoreIdea}
                  rows={3}
                  placeholder="点明切入角度、镜头感或操作要诀"
                  onChange={(e) => {
                    setDraftCoreIdea(e.target.value);
                    setFormError(null);
                  }}
                />
              </div>

              <div>
                <FieldLabel htmlFor="tech-examples">示范例句 / 片段</FieldLabel>
                <Textarea
                  id="tech-examples"
                  value={draftExamples}
                  rows={4}
                  placeholder="可写正反对比或示范句段（选填）"
                  onChange={(e) => setDraftExamples(e.target.value)}
                />
              </div>

              <div>
                <FieldLabel htmlFor="tech-tips">适用场景与避坑</FieldLabel>
                <Textarea
                  id="tech-tips"
                  value={draftTips}
                  rows={2}
                  placeholder="适用桥段与易踩的套路雷区（选填）"
                  onChange={(e) => setDraftTips(e.target.value)}
                />
              </div>

              <div>
                <FieldLabel htmlFor="tech-notes">个人笔记</FieldLabel>
                <Textarea
                  ref={notesTextareaRef}
                  id="tech-notes"
                  value={draftNotes}
                  rows={2}
                  placeholder="随手记录自己的体悟或常用变形（选填）"
                  onChange={(e) => setDraftNotes(e.target.value)}
                />
              </div>

              {formError ? (
                <p role="alert" className="m-0 text-[12px] text-[var(--danger)]">
                  {formError}
                </p>
              ) : null}

              <div className="flex justify-end gap-2 pt-1">
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setEditingMode('view')}
                  disabled={submitting}
                >
                  取消
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleSaveEntry()}
                  disabled={submitting}
                >
                  {submitting ? '正在保存…' : '保存'}
                </Button>
              </div>
            </div>
          </div>
        ) : selectedEntry ? (
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            <div className="mb-4 flex flex-wrap items-start justify-between gap-2 border-b border-[var(--line)] pb-3.5">
              <div className="min-w-0 flex-1">
                <div className="mb-1 flex flex-wrap items-center gap-2">
                  <span className="rounded bg-[var(--tag-bg)] px-2 py-0.5 text-[11px] font-medium text-[var(--tag-ink)]">
                    {catMap.get(selectedEntry.categoryId) ?? '未分类'}
                  </span>
                </div>
                <h3 className="m-0 font-serif text-[19px] font-medium text-[var(--ink)]">
                  {selectedEntry.name}
                </h3>
              </div>

              <div className="flex shrink-0 items-center gap-1.5">
                <Button
                  variant="secondary"
                  size="sm"
                  data-tech-edit="true"
                  onClick={() => startEdit(selectedEntry)}
                  className="h-7 px-2.5 text-[12px]"
                >
                  <Edit3 className="size-3.5" aria-hidden />
                  编辑
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  data-tech-delete="true"
                  onClick={() => openConfirm({ kind: 'tech-entry', entry: selectedEntry })}
                  className="h-7 px-2 text-[12px] text-[var(--danger)] hover:text-[var(--danger)]"
                >
                  <Trash2 className="size-3.5" aria-hidden />
                  删除
                </Button>
              </div>
            </div>

            <div className="space-y-4 text-[13.5px] leading-relaxed text-[var(--ink)]">
              <div className="rounded-[var(--r-md)] border-l-2 border-[var(--p-action)] bg-[var(--sidebar)]/65 px-3.5 py-2.5">
                <div className="mb-1 text-[11.5px] font-medium text-[var(--muted)]">
                  核心思路 · 怎么写
                </div>
                <p className="m-0 whitespace-pre-wrap">{selectedEntry.coreIdea}</p>
              </div>

              {selectedEntry.examples ? (
                <div className="rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--card)] px-3.5 py-3">
                  <div className="mb-1.5 flex items-center justify-between">
                    <span className="text-[11.5px] font-medium text-[var(--muted)]">
                      示范例句 / 片段
                    </span>
                    <button
                      type="button"
                      onClick={() => void handleCopyExample(selectedEntry.examples)}
                      className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-[11px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                    >
                      {copiedEx ? (
                        <>
                          <Check className="size-3 text-[var(--sync-ok)]" aria-hidden />
                          <span className="text-[var(--sync-ok)]">已复制</span>
                        </>
                      ) : (
                        <>
                          <Copy className="size-3" aria-hidden />
                          <span>复制示例</span>
                        </>
                      )}
                    </button>
                  </div>
                  <p className="m-0 whitespace-pre-wrap text-[var(--editor-ink)]">
                    {selectedEntry.examples}
                  </p>
                </div>
              ) : null}

              {selectedEntry.tips ? (
                <div className="rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--sidebar)]/40 px-3.5 py-2.5">
                  <div className="mb-1 text-[11.5px] font-medium text-[var(--muted)]">
                    适用场景与避坑
                  </div>
                  <p className="m-0 whitespace-pre-wrap">{selectedEntry.tips}</p>
                </div>
              ) : null}

              {selectedEntry.notes ? (
                <div className="rounded-[var(--r-md)] border border-dashed border-[var(--line-strong)] bg-[var(--card)] px-3.5 py-2.5">
                  <div className="mb-1 flex items-center justify-between">
                    <span className="text-[11.5px] font-medium text-[var(--p-action)]">个人笔记</span>
                    <button
                      type="button"
                      onClick={() => startEdit(selectedEntry, true)}
                      className="text-[11px] text-[var(--muted)] hover:text-[var(--ink)]"
                    >
                      修改
                    </button>
                  </div>
                  <p className="m-0 whitespace-pre-wrap">{selectedEntry.notes}</p>
                </div>
              ) : (
                <div>
                  <button
                    type="button"
                    onClick={() => startEdit(selectedEntry, true)}
                    className="inline-flex items-center gap-1 rounded-[var(--r-sm)] border border-dashed border-[var(--line-strong)] px-2.5 py-1.5 text-[12px] text-[var(--muted)] transition-colors hover:border-[var(--p-action)] hover:text-[var(--ink)]"
                  >
                    <Plus className="size-3" aria-hidden />
                    <span>添加个人笔记</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 p-6 text-center">
            <p className="m-0 text-[13px] text-[var(--muted)]">词典暂无手法条目</p>
            <div className="flex gap-2">
              <Button variant="primary" size="sm" onClick={startCreate}>
                <Plus className="size-3.5" aria-hidden />
                新建手法
              </Button>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => openConfirm({ kind: 'restore-presets' })}
              >
                <RotateCcw className="size-3.5" aria-hidden />
                恢复预置词条
              </Button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
}
