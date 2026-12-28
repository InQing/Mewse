import { ArrowLeft, ChevronDown, Link2, Plus, Search, Trash2, X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { CharacterGraphView } from '@/components/studio/character-graph';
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
import { useStudioStore } from '@/stores/studio';

/**
 * 人物卡页签（V2-FR-3.1 / V2-FR-3.2）：
 * - 人物档案子视图：无头像纯文字+首字徽章、定位筛选、自选键值属性项增删、Markdown 详情笔记；
 * - 关系网子视图：无限画布拖拽布线与单/双向关系维护。
 */
export function CharacterTab() {
  const data = useStudioStore((s) => s.data);
  const charSub = useStudioStore((s) => s.prefs.charSub);
  const charSearch = useStudioStore((s) => s.charSearch);
  const charRoleFilter = useStudioStore((s) => s.charRoleFilter);
  const activeCharId = useStudioStore((s) => s.activeCharId);
  const setCharSub = useStudioStore((s) => s.setCharSub);
  const setCharSearch = useStudioStore((s) => s.setCharSearch);
  const setCharRoleFilter = useStudioStore((s) => s.setCharRoleFilter);
  const setActiveCharId = useStudioStore((s) => s.setActiveCharId);
  const createCharacter = useStudioStore((s) => s.createCharacter);
  const updateCharacter = useStudioStore((s) => s.updateCharacter);
  const updateCharacterGraph = useStudioStore((s) => s.updateCharacterGraph);
  const openConfirm = useStudioStore((s) => s.openConfirm);

  const [mobileView, setMobileView] = useState<'list' | 'detail'>('list');
  const [connectSourceId, setConnectSourceId] = useState<string | null>(null);
  const nameInputRef = useRef<HTMLInputElement | null>(null);

  const items = data?.characters.items ?? [];
  const graph = data?.characters.graph;
  const edges = graph?.edges ?? [];

  const allRoles = useMemo(
    () => Array.from(new Set(items.flatMap((c) => c.roles))).filter(Boolean),
    [items],
  );

  const effectiveRoleFilter =
    charRoleFilter !== 'all' && !allRoles.includes(charRoleFilter) ? 'all' : charRoleFilter;

  const filteredChars = useMemo(() => {
    const q = charSearch.trim().toLowerCase();
    return items.filter((c) => {
      if (effectiveRoleFilter !== 'all' && !c.roles.includes(effectiveRoleFilter)) return false;
      if (!q) return true;
      const hay = [c.name, ...c.aliases, ...c.roles, c.summary, c.notes].join(' ').toLowerCase();
      return hay.includes(q);
    });
  }, [items, effectiveRoleFilter, charSearch]);

  const activeChar = items.find((c) => c.id === activeCharId) ?? null;

  const offGraphChars = useMemo(
    () => items.filter((c) => !graph?.nodes[c.id]?.inGraph),
    [items, graph],
  );

  useEffect(() => {
    if (activeCharId) setMobileView('detail');
  }, [activeCharId]);

  const handleCreateChar = async () => {
    const id = await createCharacter('');
    if (id) {
      setMobileView('detail');
      setTimeout(() => nameInputRef.current?.focus(), 40);
    }
  };

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--bg)]">
      {/* 顶部子视图切换栏 */}
      <div className="flex h-11 shrink-0 items-center justify-between gap-2 border-b border-[var(--hairline)] bg-[var(--bg)] px-4">
        <div
          role="tablist"
          aria-label="人物卡子视图"
          className="mewse-apple-seg-track inline-flex items-center gap-0.5"
        >
          {(
            [
              { value: 'profiles', label: '人物档案' },
              { value: 'graph', label: '关系网' },
            ] as const
          ).map((item) => {
            const active = charSub === item.value;
            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => {
                  setConnectSourceId(null);
                  setCharSub(item.value);
                }}
                className="mewse-apple-seg-btn h-[26px] px-3 text-[12px]"
              >
                {item.label}
              </button>
            );
          })}
        </div>

        {charSub === 'graph' ? (
          <div className="flex items-center gap-2">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  type="button"
                  disabled={offGraphChars.length === 0}
                  aria-label="添加人物到画布"
                  className="inline-flex h-7 items-center gap-1.5 rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--card)] px-2.5 text-[12px] text-[var(--ink)] transition-colors hover:bg-[var(--hover)] disabled:cursor-not-allowed disabled:opacity-50"
                >
                  <span>{offGraphChars.length > 0 ? '+ 添加人物到画布…' : '已全部在画布中'}</span>
                  <ChevronDown className="size-3.5 text-[var(--muted)]" aria-hidden />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="max-h-64 min-w-[176px] overflow-y-auto">
                {offGraphChars.map((c) => (
                  <DropdownMenuItem
                    key={c.id}
                    onSelect={() => {
                      updateCharacterGraph(
                        (prev) => ({
                          ...prev,
                          nodes: {
                            ...prev.nodes,
                            [c.id]: { inGraph: true, x: 220, y: 180 },
                          },
                        }),
                        true,
                      );
                    }}
                    className="justify-between"
                  >
                    <span className="truncate">{c.name || '未命名人物'}</span>
                    {c.roles[0] ? (
                      <span className="shrink-0 rounded bg-[var(--tag-bg)] px-1.5 py-0.5 text-[10.5px] text-[var(--tag-ink)]">
                        {c.roles[0]}
                      </span>
                    ) : null}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>

            <button
              type="button"
              onClick={() => {
                if (connectSourceId) {
                  setConnectSourceId(null);
                } else {
                  const hasAny = items.some((c) => graph?.nodes[c.id]?.inGraph);
                  if (!hasAny) {
                    toast('画布中暂无人物节点', 'info');
                    return;
                  }
                  setConnectSourceId('__pick__');
                }
              }}
              className={cn(
                'inline-flex h-7 items-center gap-1 rounded-[var(--r-sm)] border px-2.5 text-[12px] transition-colors',
                connectSourceId
                  ? 'border-[var(--p-action)] bg-[var(--p-action)] text-[var(--p-action-ink)]'
                  : 'border-[var(--line)] bg-[var(--card)] text-[var(--ink)] hover:bg-[var(--hover)]',
              )}
            >
              <Link2 className="size-3.5" aria-hidden />
              {connectSourceId ? '取消连线' : '连线'}
            </button>
          </div>
        ) : null}
      </div>

      {charSub === 'graph' ? (
        <CharacterGraphView
          connectSourceId={connectSourceId}
          setConnectSourceId={setConnectSourceId}
          onOpenProfile={(charId) => {
            setActiveCharId(charId);
            setCharSub('profiles');
            setMobileView('detail');
          }}
        />
      ) : (
        <div className="mewse-studio-split flex min-h-0 flex-1 bg-[var(--bg)]" data-mobile-view={mobileView}>
          {/* 左侧人物列表 */}
          <aside
            aria-label="人物列表"
            className="mewse-studio-master mewse-apple-sidebar flex w-[264px] shrink-0 flex-col"
          >
            <div className="p-3 pb-2.5">
              <div className="mewse-apple-search flex h-8 items-center gap-1.5 px-2.5">
                <Search className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
                <input
                  type="search"
                  value={charSearch}
                  onChange={(e) => setCharSearch(e.target.value)}
                  placeholder="搜索姓名、别名、定位..."
                  aria-label="搜索人物"
                  autoComplete="off"
                  className="min-w-0 flex-1 border-0 bg-transparent text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none"
                />
              </div>
            </div>

            {allRoles.length > 0 ? (
              <div className="flex flex-wrap gap-1 px-2.5 pb-2">
                <button
                  type="button"
                  data-active={effectiveRoleFilter === 'all'}
                  onClick={() => setCharRoleFilter('all')}
                  className="mewse-apple-chip px-2 py-0.5 text-[11.5px]"
                >
                  全部
                </button>
                {allRoles.map((role) => (
                  <button
                    key={role}
                    type="button"
                    data-active={effectiveRoleFilter === role}
                    onClick={() => setCharRoleFilter(role)}
                    className="mewse-apple-chip px-2 py-0.5 text-[11.5px]"
                  >
                    {role}
                  </button>
                ))}
              </div>
            ) : null}

            <div className="flex items-center justify-between px-3.5 py-1.5">
              <span className="text-[11px] font-medium text-[var(--muted)]">
                人物 ({filteredChars.length})
              </span>
              <button
                type="button"
                onClick={() => void handleCreateChar()}
                className="inline-flex items-center gap-1 rounded-[7px] bg-[var(--p-action)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--p-action-ink)] transition-opacity hover:opacity-90"
              >
                <Plus className="size-3" aria-hidden />
                新建人物
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-1 overflow-y-auto px-2.5 pb-3">
              {filteredChars.length === 0 ? (
                <div className="py-8 text-center text-[12px] text-[var(--muted)]">暂无匹配人物</div>
              ) : (
                filteredChars.map((ch) => {
                  const selected = ch.id === activeCharId;
                  const initial = (ch.name.trim()[0] ?? '角').toUpperCase();
                  return (
                    <button
                      key={ch.id}
                      type="button"
                      data-active={selected}
                      onClick={() => {
                        setActiveCharId(ch.id);
                        setMobileView('detail');
                      }}
                      className="mewse-apple-list-item flex w-full items-start gap-2.5 px-3 py-2 text-left"
                    >
                      <span
                        aria-hidden
                        className="mt-0.5 flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--tag-bg)] font-serif text-[12px] font-semibold text-[var(--tag-ink)]"
                      >
                        {initial}
                      </span>
                      <div className="min-w-0 flex-1">
                        <div className="mb-0.5 flex items-center justify-between gap-1.5">
                          <span className="truncate text-[13px] font-medium text-[var(--ink)]">
                            {ch.name || '未命名人物'}
                          </span>
                          {ch.roles[0] ? (
                            <span className="shrink-0 rounded-[5px] bg-[var(--tag-bg)] px-1.5 py-0 text-[10.5px] text-[var(--tag-ink)]">
                              {ch.roles[0]}
                            </span>
                          ) : null}
                        </div>
                        <div className="truncate text-[11.5px] text-[var(--muted)]">
                          {ch.summary || '暂无一句话概括'}
                        </div>
                      </div>
                    </button>
                  );
                })
              )}
            </div>
          </aside>

          {/* 右侧人物档案详情 */}
          <div className="mewse-studio-detail flex min-w-0 flex-1 flex-col overflow-y-auto bg-[var(--bg)] p-5">
            {!activeChar ? (
              <div className="flex flex-1 flex-col items-center justify-center gap-3 text-[13px] text-[var(--muted)]">
                <span>选择或新建一张人物卡</span>
                <button
                  type="button"
                  onClick={() => void handleCreateChar()}
                  className="inline-flex items-center gap-1 rounded-[8px] bg-[var(--p-action)] px-3.5 py-1.5 text-[12.5px] font-medium text-[var(--p-action-ink)]"
                >
                  <Plus className="size-3.5" aria-hidden />
                  新建人物
                </button>
              </div>
            ) : (
              <div className="flex flex-col gap-4">
                <div className="mewse-studio-back-bar hidden">
                  <button
                    type="button"
                    onClick={() => setMobileView('list')}
                    className="mewse-apple-chip inline-flex items-center gap-1 bg-[var(--card)] px-2.5 py-1 text-[12px] text-[var(--muted)] hover:text-[var(--ink)]"
                  >
                    <ArrowLeft className="size-3.5" aria-hidden />
                    返回人物列表
                  </button>
                </div>

                <div className="flex items-center gap-2.5">
                  <input
                    ref={nameInputRef}
                    type="text"
                    value={activeChar.name}
                    onChange={(e) => updateCharacter(activeChar.id, { name: e.target.value })}
                    placeholder="人物姓名"
                    aria-label="人物姓名"
                    autoComplete="off"
                    className="min-w-0 flex-1 border-0 border-b border-[var(--hairline)] bg-transparent pb-1 font-serif text-[20px] font-semibold text-[var(--ink)] placeholder:text-[var(--muted)] focus:border-[var(--p-action)] focus:outline-none"
                  />
                  <button
                    type="button"
                    title="删除人物卡"
                    aria-label="删除人物卡"
                    onClick={() => {
                      const relatedEdgeCount = edges.filter(
                        (e) => e.from === activeChar.id || e.to === activeChar.id,
                      ).length;
                      openConfirm({
                        kind: 'delete-character',
                        character: activeChar,
                        relatedEdgeCount,
                      });
                    }}
                    className="mewse-apple-icon-btn flex size-8 shrink-0 items-center justify-center hover:text-[var(--danger)]"
                  >
                    <Trash2 className="size-4" aria-hidden />
                  </button>
                </div>

                <div className="mewse-apple-card grid gap-2.5 p-3.5">
                  <div className="grid grid-cols-[84px_1fr] items-center gap-2">
                    <span className="text-[12px] text-[var(--muted)]">别名 / 称谓</span>
                    <ChipInput
                      items={activeChar.aliases}
                      placeholder="输入后回车添加别名"
                      onChange={(aliases) => updateCharacter(activeChar.id, { aliases })}
                    />
                  </div>
                  <div className="grid grid-cols-[84px_1fr] items-center gap-2">
                    <span className="text-[12px] text-[var(--muted)]">定位标签</span>
                    <ChipInput
                      items={activeChar.roles}
                      placeholder="如 主角、反派"
                      tone="neutral"
                      onChange={(roles) => updateCharacter(activeChar.id, { roles })}
                    />
                  </div>
                  <div className="grid grid-cols-[84px_1fr] items-center gap-2">
                    <span className="text-[12px] text-[var(--muted)]">一句话概括</span>
                    <input
                      type="text"
                      value={activeChar.summary}
                      onChange={(e) => updateCharacter(activeChar.id, { summary: e.target.value })}
                      placeholder="用于列表预览与正文悬停速览"
                      aria-label="一句话概括"
                      autoComplete="off"
                      className="mewse-apple-search h-8 px-2.5 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none"
                    />
                  </div>
                </div>

                {/* 自选键值属性项 */}
                <div className="mewse-apple-card space-y-2.5 p-3.5">
                  <div className="flex items-center justify-between">
                    <span className="text-[12px] font-medium text-[var(--muted)]">自选属性</span>
                    <button
                      type="button"
                      onClick={() =>
                        updateCharacter(activeChar.id, {
                          attrs: [...activeChar.attrs, { key: '', value: '' }],
                        })
                      }
                      className="mewse-apple-icon-btn inline-flex items-center gap-1 bg-[var(--surface-ctrl)] px-2 py-1 text-[11.5px] text-[var(--ink)]"
                    >
                      <Plus className="size-3" aria-hidden />
                      添加属性
                    </button>
                  </div>

                  {activeChar.attrs.length > 0 ? (
                    <div className="space-y-1.5">
                      {activeChar.attrs.map((attr, idx) => (
                        <div key={idx} className="flex items-center gap-1.5">
                          <input
                            type="text"
                            value={attr.key}
                            placeholder="属性名"
                            autoComplete="off"
                            onChange={(e) => {
                              const next = activeChar.attrs.map((a, i) =>
                                i === idx ? { ...a, key: e.target.value } : a,
                              );
                              updateCharacter(activeChar.id, { attrs: next });
                            }}
                            className="mewse-apple-search h-7 w-[112px] px-2 text-[12px] text-[var(--ink)] focus:outline-none"
                          />
                          <input
                            type="text"
                            value={attr.value}
                            placeholder="属性值"
                            autoComplete="off"
                            onChange={(e) => {
                              const next = activeChar.attrs.map((a, i) =>
                                i === idx ? { ...a, value: e.target.value } : a,
                              );
                              updateCharacter(activeChar.id, { attrs: next });
                            }}
                            className="mewse-apple-search h-7 min-w-0 flex-1 px-2 text-[12px] text-[var(--ink)] focus:outline-none"
                          />
                          <button
                            type="button"
                            aria-label="删除属性"
                            onClick={() =>
                              updateCharacter(activeChar.id, {
                                attrs: activeChar.attrs.filter((_, i) => i !== idx),
                              })
                            }
                            className="mewse-apple-icon-btn flex size-7 items-center justify-center hover:text-[var(--danger)]"
                          >
                            <X className="size-3.5" aria-hidden />
                          </button>
                        </div>
                      ))}
                    </div>
                  ) : null}
                </div>

                <StudioOccurrenceSection name={activeChar.name} aliases={activeChar.aliases} />

                <MarkdownEditor
                  key={activeChar.id}
                  title="人物详情笔记"
                  value={activeChar.notes}
                  placeholder="支持 Markdown 自由书写..."
                  onChange={(notes) => updateCharacter(activeChar.id, { notes })}
                  minHeightClass="min-h-[180px]"
                />
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
