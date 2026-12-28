import { Check, ChevronDown, Copy, Edit3, Plus, Search, Tag, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { ChipInput } from '@/components/studio/chip-input';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FieldLabel, Input, Textarea } from '@/components/ui/input';
import { Segmented } from '@/components/ui/segmented';
import { cn } from '@/lib/utils';
import { toast } from '@/stores';
import { useAssistantStore } from '@/stores/assistant';
import {
  POCKET_CATEGORY_LABELS,
  type PocketCategory,
  type PocketCategoryFilter,
  type PocketEntry,
} from '@/types/ipc';

const FILTER_OPTIONS: Array<{ value: PocketCategoryFilter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'word', label: '词语' },
  { value: 'sentence', label: '句子' },
  { value: 'paragraph', label: '段落' },
  { value: 'idea', label: '灵感' },
];

const ENTRY_CATEGORY_OPTIONS: Array<{ value: PocketCategory; label: string }> = [
  { value: 'word', label: '词语' },
  { value: 'sentence', label: '句子' },
  { value: 'paragraph', label: '段落' },
  { value: 'idea', label: '灵感' },
];

function copyPlainText(text: string): Promise<boolean> {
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
 * 「锦囊妙计」跨作品素材沉淀页签（V2-S3-FR-2.1 ~ FR-2.3）：
 * - 固定四大类：词语 / 句子 / 段落 / 灵感；
 * - 仅在内部由作者自主新增、编辑、检索、一键复制纯文本与直删；
 * - 支持从书架「每日一句」跳转聚焦具体句子。
 */
export function PocketTab() {
  const data = useAssistantStore((s) => s.data);
  const activeCategory = useAssistantStore((s) => s.prefs.pocketCategory);
  const focusEntryId = useAssistantStore((s) => s.focusPocketEntryId);
  const setPocketCategory = useAssistantStore((s) => s.setPocketCategory);
  const clearFocusPocketEntry = useAssistantStore((s) => s.clearFocusPocketEntry);
  const upsertPocketEntry = useAssistantStore((s) => s.upsertPocketEntry);
  const openConfirm = useAssistantStore((s) => s.openConfirm);

  const [search, setSearch] = useState('');
  const [tagFilter, setTagFilter] = useState<string>('all');
  const [formOpen, setFormOpen] = useState(false);
  const [editingEntry, setEditingEntry] = useState<PocketEntry | null>(null);
  const [draftCategory, setDraftCategory] = useState<PocketCategory>('word');
  const [draftContent, setDraftContent] = useState('');
  const [draftSource, setDraftSource] = useState('');
  const [draftTags, setDraftTags] = useState<string[]>([]);
  const [formError, setFormError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);

  const cardRefs = useRef<Record<string, HTMLDivElement | null>>({});

  const pocket = useMemo(() => data?.pocket ?? [], [data]);

  const counts = useMemo(() => {
    const map: Record<PocketCategoryFilter, number> = {
      all: pocket.length,
      word: 0,
      sentence: 0,
      paragraph: 0,
      idea: 0,
    };
    for (const item of pocket) {
      map[item.category] = (map[item.category] ?? 0) + 1;
    }
    return map;
  }, [pocket]);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    for (const item of pocket) {
      for (const tag of item.tags) {
        if (tag.trim()) set.add(tag.trim());
      }
    }
    return [...set].sort((a, b) => a.localeCompare(b, 'zh-CN'));
  }, [pocket]);

  const effectiveTagFilter =
    tagFilter === 'all' || allTags.includes(tagFilter) ? tagFilter : 'all';

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return pocket.filter((item) => {
      if (activeCategory !== 'all' && item.category !== activeCategory) return false;
      if (effectiveTagFilter !== 'all' && !item.tags.includes(effectiveTagFilter)) return false;
      if (!q) return true;
      const hay = [item.content, item.source, ...item.tags].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [pocket, activeCategory, effectiveTagFilter, search]);

  useEffect(() => {
    if (!focusEntryId) return;
    const el = cardRefs.current[focusEntryId];
    if (el) {
      el.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
    const timer = window.setTimeout(() => {
      clearFocusPocketEntry();
    }, 2800);
    return () => window.clearTimeout(timer);
  }, [focusEntryId, clearFocusPocketEntry]);

  const openCreateForm = () => {
    const defaultCat: PocketCategory = activeCategory === 'all' ? 'word' : activeCategory;
    setEditingEntry(null);
    setDraftCategory(defaultCat);
    setDraftContent('');
    setDraftSource('');
    setDraftTags(effectiveTagFilter !== 'all' ? [effectiveTagFilter] : []);
    setFormError(null);
    setFormOpen(true);
  };

  const openEditForm = (entry: PocketEntry) => {
    setEditingEntry(entry);
    setDraftCategory(entry.category);
    setDraftContent(entry.content);
    setDraftSource(entry.source);
    setDraftTags(entry.tags);
    setFormError(null);
    setFormOpen(true);
  };

  const closeForm = () => {
    setFormOpen(false);
    setEditingEntry(null);
    setFormError(null);
  };

  const handleSave = async () => {
    const content = draftContent.trim();
    if (!content) {
      setFormError('请填写素材内容');
      return;
    }
    setSubmitting(true);
    setFormError(null);
    try {
      await upsertPocketEntry({
        id: editingEntry?.id,
        category: draftCategory,
        content,
        source: draftSource,
        tags: draftTags,
      });
      toast(editingEntry ? '已更新锦囊妙计' : '已添加到锦囊妙计', 'success');
      closeForm();
    } catch {
      setFormError('保存失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCopy = async (entry: PocketEntry) => {
    const ok = await copyPlainText(entry.content);
    if (ok) {
      setCopiedId(entry.id);
      toast('已复制内容', 'success');
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === entry.id ? null : cur));
      }, 1500);
    } else {
      toast('复制失败，请手动选中文本复制', 'warning');
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--paper)]">
      {/* 分类胶囊 + 检索工具条 */}
      <div className="mewse-assistant-pad shrink-0 space-y-2.5 border-b border-[var(--line)] bg-[var(--sidebar)]/55 py-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div
            role="tablist"
            aria-label="锦囊妙计分类"
            className="flex flex-wrap items-center gap-1"
          >
            {FILTER_OPTIONS.map((opt) => {
              const active = activeCategory === opt.value;
              return (
                <button
                  key={opt.value}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  data-pocket-cat={opt.value}
                  onClick={() => setPocketCategory(opt.value)}
                  className={cn(
                    'inline-flex h-7 items-center gap-1 rounded-[var(--r-sm)] border px-2.5 text-[12px] transition-colors',
                    active
                      ? 'border-[var(--line-strong)] bg-[var(--card)] font-medium text-[var(--ink)] shadow-xs'
                      : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                  )}
                >
                  <span>{opt.label}</span>
                  <span className="text-[11px] opacity-70">{counts[opt.value]}</span>
                </button>
              );
            })}
          </div>

          <Button
            variant="primary"
            size="sm"
            data-pocket-add="true"
            onClick={openCreateForm}
            className="h-7 px-2.5 text-[12px]"
          >
            <Plus className="size-3.5" aria-hidden />
            新建素材
          </Button>
        </div>

        <div className="flex items-center gap-2">
          <div className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--card)] px-2.5 focus-within:border-[var(--p-action)]">
            <Search className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
            <input
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="搜索内容、来源备注或标签…"
              aria-label="搜索锦囊妙计"
              autoComplete="off"
              className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none"
            />
          </div>

          {allTags.length > 0 ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  aria-label="按标签筛选"
                  className={cn(
                    'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--card)] px-2.5 text-[12px] transition-colors hover:bg-[var(--hover)]',
                    effectiveTagFilter !== 'all'
                      ? 'border-[var(--p-action)] text-[var(--p-action)]'
                      : 'text-[var(--muted)]',
                  )}
                >
                  <Tag className="size-3.5" aria-hidden />
                  <span className="max-w-[96px] truncate">
                    {effectiveTagFilter === 'all' ? '全部标签' : `#${effectiveTagFilter}`}
                  </span>
                  <ChevronDown className="size-3 opacity-75" aria-hidden />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="z-[70] max-h-64 min-w-[152px] overflow-y-auto">
                <DropdownMenuItem
                  onSelect={() => setTagFilter('all')}
                  className={cn('justify-between', effectiveTagFilter === 'all' && 'bg-[var(--active)] font-medium')}
                >
                  <span>全部标签</span>
                  {effectiveTagFilter === 'all' ? (
                    <Check className="size-3.5 text-[var(--p-action)]" aria-hidden />
                  ) : null}
                </DropdownMenuItem>
                {allTags.map((tag) => {
                  const selected = effectiveTagFilter === tag;
                  return (
                    <DropdownMenuItem
                      key={tag}
                      onSelect={() => setTagFilter(tag)}
                      className={cn('justify-between', selected && 'bg-[var(--active)] font-medium')}
                    >
                      <span className="truncate">#{tag}</span>
                      {selected ? <Check className="size-3.5 text-[var(--p-action)]" aria-hidden /> : null}
                    </DropdownMenuItem>
                  );
                })}
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </div>

      {/* 内容区：表单 + 素材卡片列表 */}
      <div className="mewse-assistant-pad mewse-assistant-scroll min-h-0 flex-1 overflow-y-auto py-3">
        {formOpen ? (
          <div className="mb-3 rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[var(--card)] p-3.5 shadow-[var(--shadow-card)]">
            <div className="mb-3 flex items-center justify-between gap-2">
              <span className="text-[13px] font-medium text-[var(--ink)]">
                {editingEntry ? '编辑素材' : '收录新素材'}
              </span>
              <button
                type="button"
                onClick={closeForm}
                aria-label="取消编辑"
                className="flex size-6 items-center justify-center rounded text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </div>

            <div className="space-y-3">
              <div>
                <FieldLabel>所属分类</FieldLabel>
                <Segmented
                  aria-label="所属分类"
                  value={draftCategory}
                  options={ENTRY_CATEGORY_OPTIONS}
                  onChange={(v) => setDraftCategory(v)}
                />
              </div>

              <div>
                <FieldLabel htmlFor="pocket-content">内容正文</FieldLabel>
                <Textarea
                  id="pocket-content"
                  value={draftContent}
                  autoFocus
                  rows={3}
                  placeholder="写下积累的词语、句子、段落或灵感…"
                  onChange={(e) => {
                    setDraftContent(e.target.value);
                    setFormError(null);
                  }}
                />
              </div>

              <div className="mewse-assistant-form-grid">
                <div>
                  <FieldLabel htmlFor="pocket-source">来源 / 备注</FieldLabel>
                  <Input
                    id="pocket-source"
                    value={draftSource}
                    maxLength={80}
                    placeholder="选填"
                    onChange={(e) => setDraftSource(e.target.value)}
                  />
                </div>
                <div>
                  <FieldLabel htmlFor="pocket-tags">标签</FieldLabel>
                  <ChipInput
                    inputId="pocket-tags"
                    size="md"
                    items={draftTags}
                    onChange={setDraftTags}
                    placeholder="输入后回车（选填）"
                    ariaLabel="素材标签"
                  />
                </div>
              </div>

              {formError ? (
                <p role="alert" className="m-0 text-[12px] text-[var(--danger)]">
                  {formError}
                </p>
              ) : null}

              <div className="flex justify-end gap-2 pt-1">
                <Button variant="secondary" size="sm" onClick={closeForm} disabled={submitting}>
                  取消
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  onClick={() => void handleSave()}
                  disabled={submitting}
                >
                  {submitting ? '正在保存…' : '保存'}
                </Button>
              </div>
            </div>
          </div>
        ) : null}

        {filtered.length === 0 ? (
          <div className="flex flex-col items-center justify-center gap-3 py-14 text-center">
            <p className="m-0 text-[13px] text-[var(--muted)]">
              {search.trim() || effectiveTagFilter !== 'all'
                ? '没有符合当前筛选条件的素材'
                : activeCategory === 'all'
                  ? '锦囊妙计暂时为空，点击右上角「新建素材」开始积累'
                  : `「${POCKET_CATEGORY_LABELS[activeCategory]}」分类下还没有记录`}
            </p>
            {!formOpen ? (
              <Button variant="secondary" size="sm" onClick={openCreateForm}>
                <Plus className="size-3.5" aria-hidden />
                新建素材
              </Button>
            ) : null}
          </div>
        ) : (
          <div className="space-y-2.5">
            {filtered.map((item) => {
              const highlighted = focusEntryId === item.id;
              const copied = copiedId === item.id;
              return (
                <div
                  key={item.id}
                  ref={(el) => {
                    cardRefs.current[item.id] = el;
                  }}
                  data-pocket-id={item.id}
                  className={cn(
                    'group rounded-[var(--r-md)] border bg-[var(--card)] px-3.5 py-3 transition-colors',
                    highlighted
                      ? 'border-[var(--p-action)] ring-1 ring-[var(--p-action)]'
                      : 'border-[var(--line)] hover:border-[var(--line-strong)]',
                  )}
                >
                  <p className="m-0 whitespace-pre-wrap break-words text-[13.5px] leading-relaxed text-[var(--ink)]">
                    {item.content}
                  </p>

                  <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                      <span className="rounded bg-[var(--tag-bg)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--tag-ink)]">
                        {POCKET_CATEGORY_LABELS[item.category]}
                      </span>
                      {item.tags.map((tag) => (
                        <button
                          key={tag}
                          type="button"
                          onClick={() => setTagFilter(tag)}
                          className="rounded bg-[var(--hover)] px-1.5 py-0.5 text-[11px] text-[var(--muted)] transition-colors hover:text-[var(--ink)]"
                        >
                          #{tag}
                        </button>
                      ))}
                      {item.source ? (
                        <span className="truncate text-[11.5px] text-[var(--muted)]">
                          · {item.source}
                        </span>
                      ) : null}
                    </div>

                    <div className="flex shrink-0 items-center gap-1 opacity-80 transition-opacity group-hover:opacity-100 focus-within:opacity-100">
                      <button
                        type="button"
                        onClick={() => void handleCopy(item)}
                        aria-label="复制内容"
                        title="复制纯文本内容"
                        className="inline-flex h-6 items-center gap-1 rounded px-2 text-[11.5px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                      >
                        {copied ? (
                          <>
                            <Check className="size-3 text-[var(--sync-ok)]" aria-hidden />
                            <span className="text-[var(--sync-ok)]">已复制</span>
                          </>
                        ) : (
                          <>
                            <Copy className="size-3" aria-hidden />
                            <span>复制</span>
                          </>
                        )}
                      </button>

                      <button
                        type="button"
                        onClick={() => openEditForm(item)}
                        aria-label="编辑素材"
                        title="编辑"
                        className="inline-flex size-6 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                      >
                        <Edit3 className="size-3" aria-hidden />
                      </button>

                      <button
                        type="button"
                        onClick={() => openConfirm({ kind: 'pocket', entry: item })}
                        aria-label="删除素材"
                        title="删除"
                        className="inline-flex size-6 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--danger)]"
                      >
                        <Trash2 className="size-3" aria-hidden />
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
