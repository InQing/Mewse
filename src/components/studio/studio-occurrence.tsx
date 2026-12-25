import { ArrowRight, ChevronDown, ChevronRight, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import {
  Modal,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from '@/components/ui/modal';
import { cn } from '@/lib/utils';
import { applyStudioRename, dispatchPanelAction, scanStudioOccurrences } from '@/services/ipc';
import { toast } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useStudioStore } from '@/stores/studio';
import { useWorkbenchStore } from '@/stores/workbench';
import type {
  ChapterOccurrenceCount,
  CheckTextOverride,
  OccurrenceHit,
  OccurrenceReport,
  RenameSelection,
} from '@/types/ipc';

/**
 * 设定台「全书出场反查 + 改名预览」（V2-S2-FR-7.3）。
 *
 * 直接嵌入世界书词条与人物卡详情，不新增顶栏入口：
 * - **出场反查**：按卷章顺序扫描主名称及全部别名，展示总次数、分章统计与上下文摘录，
 *   点击即跨章跳转至主编辑器对应位置；
 * - **改名联动**：输入新名称后弹出可逐条勾选/取消勾选的上下文预览清单（防误伤同字普通词汇），
 *   确认后由内核为受影响章节逐章创建 V1 历史快照，再原子替换全书正文。
 */

/** 收集前端尚未落盘的内存正文，保证反查包含刚写的段落。 */
function collectOverrides(): CheckTextOverride[] {
  const sessions = useDocumentSessionStore.getState().sessions;
  return Object.entries(sessions)
    .filter(([, session]) => Boolean(session))
    .map(([docId, session]) => ({ docId, content: session?.content ?? '' }));
}

export function StudioOccurrenceSection({
  name,
  aliases,
}: {
  name: string;
  aliases: string[];
}) {
  const workspacePath = useStudioStore((s) => s.workspacePath);
  const bookId = useStudioStore((s) => s.bookId);

  const [report, setReport] = useState<OccurrenceReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [renameOpen, setRenameOpen] = useState(false);

  const aliasKey = aliases.join('\u0001');
  const termsKey = `${name}\u0000${aliasKey}`;

  const refresh = useCallback(async () => {
    if (!workspacePath || !bookId || !name.trim()) {
      setReport(null);
      return;
    }
    setLoading(true);
    try {
      const next = await scanStudioOccurrences(
        workspacePath,
        bookId,
        name,
        aliases,
        collectOverrides(),
      );
      setReport(next);
    } catch (err) {
      setReport(null);
      toast(`全书出场反查失败：${String(err)}`, 'danger');
    } finally {
      setLoading(false);
    }
    // `termsKey` 已覆盖 name 与 aliases 的实际内容。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspacePath, bookId, termsKey]);

  useEffect(() => {
    setReport(null);
    setExpanded(false);
  }, [termsKey]);

  useEffect(() => {
    if (!expanded) return;
    void refresh();
  }, [expanded, refresh]);

  const topChapters = useMemo(() => (report?.chapters ?? []).slice(0, 3), [report]);

  return (
    <section
      data-studio-occurrence
      className="rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--card)] p-3"
    >
      <div className="flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={() => setExpanded((v) => !v)}
          aria-expanded={expanded}
          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
        >
          {expanded ? (
            <ChevronDown className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
          ) : (
            <ChevronRight className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
          )}
          <Search className="size-3.5 shrink-0 text-[var(--p-action)]" aria-hidden />
          <span className="truncate text-[12px] font-medium text-[var(--ink)]">全书出场反查</span>
          {report ? (
            <span className="shrink-0 text-[11.5px] text-[var(--muted)]">
              {report.totalCount} 处 · {report.chapterCount} 章
            </span>
          ) : null}
        </button>
        <button
          type="button"
          data-studio-rename-open
          onClick={() => setRenameOpen(true)}
          disabled={!name.trim()}
          className="shrink-0 rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--paper)] px-2 py-1 text-[11.5px] text-[var(--ink)] transition-colors hover:bg-[var(--hover)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          全书改名
        </button>
      </div>

      {expanded ? (
        <div className="mt-2.5 space-y-2 border-t border-[var(--line)] pt-2.5">
          {loading ? (
            <div className="py-3 text-center text-[11.5px] text-[var(--muted)]">正在扫描全书…</div>
          ) : !report || report.totalCount === 0 ? (
            <div className="py-3 text-center text-[11.5px] text-[var(--muted)]">
              全书正文中暂无该词条或别名
            </div>
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5" data-studio-occurrence-chapters>
                {topChapters.map((chapter) => (
                  <button
                    key={chapter.docId}
                    type="button"
                    onClick={() => void jumpToChapter(chapter)}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--line)] bg-[var(--paper)] px-2 py-0.5 text-[11px] text-[var(--muted)] transition-colors hover:text-[var(--ink)]"
                  >
                    <span className="max-w-[110px] truncate">{chapter.docTitle}</span>
                    <span className="text-[var(--p-action)]">{chapter.count}</span>
                  </button>
                ))}
                {report.chapters.length > topChapters.length ? (
                  <span className="px-1 py-0.5 text-[11px] text-[var(--muted)]">
                    +{report.chapters.length - topChapters.length} 章
                  </span>
                ) : null}
              </div>

              <div className="max-h-52 space-y-1 overflow-y-auto pr-0.5">
                {report.hits.map((hit) => (
                  <OccurrenceRow key={hit.hitId} hit={hit} />
                ))}
              </div>

              {report.truncated > 0 ? (
                <div className="text-[11px] text-[var(--muted)]">
                  另有 {report.truncated} 处未展开，可直接执行全书改名
                </div>
              ) : null}
            </>
          )}
        </div>
      ) : null}

      {renameOpen ? (
        <StudioRenameModal
          name={name}
          aliases={aliases}
          onClose={() => setRenameOpen(false)}
          onDone={() => {
            setRenameOpen(false);
            void refresh();
          }}
        />
      ) : null}
    </section>
  );
}

function OccurrenceRow({ hit }: { hit: OccurrenceHit }) {
  return (
    <button
      type="button"
      onClick={() => void jumpToHit(hit)}
      className="flex w-full items-baseline gap-1 rounded-[var(--r-sm)] px-1.5 py-1 text-left transition-colors hover:bg-[var(--hover)]"
      title={`${hit.docTitle} · 第 ${hit.ordinal} 处`}
    >
      <span className="min-w-0 flex-1 truncate text-[11.5px] text-[var(--muted)]">
        {hit.snippet.before}
        <span className="font-medium text-[var(--ink)]">{hit.snippet.matched}</span>
        {hit.snippet.after}
      </span>
      <span className="shrink-0 text-[10.5px] text-[var(--muted)]/80">{hit.docTitle}</span>
    </button>
  );
}

async function jumpToHit(hit: OccurrenceHit) {
  if (useStudioStore.getState().isStandaloneWindow) {
    await dispatchPanelAction(
      {
        type: 'open-doc-match',
        docId: hit.docId,
        paragraphIndex: hit.paragraphIndex,
        utf16Offset: hit.utf16Offset,
        utf16Len: hit.utf16Len,
      },
      true,
    );
    return;
  }
  await useWorkbenchStore
    .getState()
    .openDocAtMatch(hit.docId, hit.paragraphIndex, hit.utf16Offset, hit.utf16Len);
}

async function jumpToChapter(chapter: ChapterOccurrenceCount) {
  if (useStudioStore.getState().isStandaloneWindow) {
    await dispatchPanelAction({ type: 'open-doc', docId: chapter.docId }, true);
    return;
  }
  await useWorkbenchStore.getState().setActiveDoc(chapter.docId);
}

type RenameFilter = 'all' | 'literary' | 'dialogue';

const RENAME_FILTERS: Array<{ id: RenameFilter; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'literary', label: '叙述' },
  { id: 'dialogue', label: '对话' },
];

function StudioRenameModal({
  name,
  aliases,
  onClose,
  onDone,
}: {
  name: string;
  aliases: string[];
  onClose: () => void;
  onDone: () => void;
}) {
  const workspacePath = useStudioStore((s) => s.workspacePath);
  const bookId = useStudioStore((s) => s.bookId);

  const [report, setReport] = useState<OccurrenceReport | null>(null);
  const [loading, setLoading] = useState(true);
  const [applying, setApplying] = useState(false);
  const [newName, setNewName] = useState('');
  const [excluded, setExcluded] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<RenameFilter>('all');

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    if (!workspacePath || !bookId) {
      setLoading(false);
      return () => {
        cancelled = true;
      };
    }
    void scanStudioOccurrences(workspacePath, bookId, name, aliases, collectOverrides())
      .then((next) => {
        if (!cancelled) setReport(next);
      })
      .catch((err) => {
        if (!cancelled) toast(`扫描失败：${String(err)}`, 'danger');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [workspacePath, bookId, name, aliases]);

  const hits = report?.hits ?? [];
  const visibleHits = useMemo(() => {
    if (filter === 'all') return hits;
    return hits.filter((hit) =>
      filter === 'dialogue'
        ? /[「"]/.test(hit.snippet.before + hit.snippet.after)
        : !/[「"]/.test(hit.snippet.before + hit.snippet.after),
    );
  }, [hits, filter]);

  const selectedCount = hits.length - excluded.size;

  const toggle = (hitId: string) => {
    setExcluded((prev) => {
      const next = new Set(prev);
      if (next.has(hitId)) next.delete(hitId);
      else next.add(hitId);
      return next;
    });
  };

  const toggleAllVisible = (checked: boolean) => {
    setExcluded((prev) => {
      const next = new Set(prev);
      for (const hit of visibleHits) {
        if (checked) next.delete(hit.hitId);
        else next.add(hit.hitId);
      }
      return next;
    });
  };

  const handleApply = async () => {
    const target = newName.trim();
    if (!target) return;
    if (!workspacePath || !bookId) return;
    const selections: RenameSelection[] = hits
      .filter((hit) => !excluded.has(hit.hitId))
      .map((hit) => ({
        docId: hit.docId,
        paragraphIndex: hit.paragraphIndex,
        charOffset: hit.charOffset,
        charLen: Array.from(hit.snippet.matched).length,
      }));
    if (selections.length === 0) {
      toast('请至少保留一条替换项', 'info');
      return;
    }
    setApplying(true);
    try {
      const result = await applyStudioRename(
        workspacePath,
        bookId,
        name,
        aliases,
        target,
        selections,
      );
      // 热刷新已打开画布，确保正文立即显示替换结果。
      if (useStudioStore.getState().isStandaloneWindow) {
        await dispatchPanelAction(
          {
            type: 'studio-renamed',
            updates: result.updatedDocs.map((doc) => ({
              docId: doc.docId,
              content: doc.content,
              wordCount: doc.wordCount,
            })),
          },
          false,
        );
      } else {
        const session = useDocumentSessionStore.getState();
        for (const doc of result.updatedDocs) {
          session.applyExternalContent(doc.docId, doc.content);
        }
      }
      toast(
        `已在 ${result.affectedChapters} 章完成 ${result.replacedCount} 处替换，历史快照已留存`,
        'success',
      );
      onDone();
    } catch (err) {
      toast(`改名失败：${String(err)}`, 'danger');
    } finally {
      setApplying(false);
    }
  };

  return (
    <Modal open onOpenChange={(open) => (!open ? onClose() : undefined)}>
      <ModalContent size="lg" data-studio-rename-modal>
        <ModalHeader>
          <ModalTitle>全书改名替换</ModalTitle>
        </ModalHeader>

        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-[var(--r-sm)] bg-[var(--hover)] px-2 py-1 text-[12px] text-[var(--ink)]">
              {name || '未命名'}
            </span>
            <ArrowRight className="size-3.5 text-[var(--muted)]" aria-hidden />
            <input
              type="text"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="输入新的名称"
              aria-label="新的名称"
              autoComplete="off"
              className="h-8 min-w-0 flex-1 rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--paper)] px-2.5 text-[12.5px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:border-[var(--p-action)] focus:outline-none"
            />
          </div>

          {aliases.length > 0 ? (
            <div className="text-[11.5px] text-[var(--muted)]">
              同时匹配别名：{aliases.join('、')}
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1">
              {RENAME_FILTERS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => setFilter(item.id)}
                  className={cn(
                    'rounded-full border px-2 py-0.5 text-[11px] transition-colors',
                    filter === item.id
                      ? 'border-[var(--p-action)] bg-[var(--tag-bg)] font-medium text-[var(--tag-ink)]'
                      : 'border-[var(--line)] text-[var(--muted)] hover:text-[var(--ink)]',
                  )}
                >
                  {item.label}
                </button>
              ))}
            </div>
            <span className="text-[11.5px] text-[var(--muted)]">
              已选 {selectedCount} / {hits.length} 处
            </span>
          </div>

          {loading ? (
            <div className="py-8 text-center text-[12px] text-[var(--muted)]">正在扫描全书…</div>
          ) : visibleHits.length === 0 ? (
            <div className="rounded-[var(--r-sm)] border border-dashed border-[var(--line)] px-4 py-8 text-center text-[12px] text-[var(--muted)]">
              全书正文中暂无该名称的命中位置
            </div>
          ) : (
            <div className="max-h-[340px] overflow-y-auto rounded-[var(--r-md)] border border-[var(--line)]">
              <div className="sticky top-0 z-10 flex items-center justify-between border-b border-[var(--line)] bg-[var(--card)] px-2.5 py-1.5">
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] text-[var(--muted)]">
                  <input
                    type="checkbox"
                    checked={visibleHits.length > 0 && visibleHits.every((hit) => !excluded.has(hit.hitId))}
                    onChange={(e) => toggleAllVisible(e.target.checked)}
                    className="size-3.5 accent-[var(--p-action)]"
                  />
                  全选当前列表
                </label>
                <span className="text-[11px] text-[var(--muted)]">点击行可取消勾选</span>
              </div>
              {visibleHits.map((hit) => {
                const checked = !excluded.has(hit.hitId);
                return (
                  <button
                    key={hit.hitId}
                    type="button"
                    data-rename-hit={hit.hitId}
                    aria-pressed={checked}
                    onClick={() => toggle(hit.hitId)}
                    className={cn(
                      'flex w-full items-baseline gap-2 border-b border-[var(--line)]/60 px-2.5 py-1.5 text-left transition-colors last:border-b-0 hover:bg-[var(--hover)]',
                      !checked && 'opacity-45',
                    )}
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      readOnly
                      tabIndex={-1}
                      className="mt-0.5 size-3.5 shrink-0 accent-[var(--p-action)]"
                    />
                    <span className="min-w-0 flex-1 truncate text-[12px] text-[var(--ink)]">
                      {hit.snippet.before}
                      <span className="rounded-[2px] bg-[var(--check-hit-bg)] px-0.5 font-medium">
                        {hit.snippet.matched}
                      </span>
                      {hit.snippet.after}
                    </span>
                    <span className="shrink-0 text-[10.5px] text-[var(--muted)]/85">
                      {hit.docTitle}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {report && report.truncated > 0 ? (
            <div className="text-[11.5px] text-[var(--muted)]">
              预览最多展示 {report.hits.length} 处；执行时将按当前勾选范围精确替换
            </div>
          ) : null}
        </div>

        <ModalFooter>
          <Button variant="ghost" onClick={onClose} disabled={applying}>
            取消
          </Button>
          <Button
            onClick={() => void handleApply()}
            disabled={applying || loading || !newName.trim() || selectedCount === 0}
            data-studio-rename-confirm
          >
            {applying ? '正在替换…' : `替换 ${selectedCount} 处`}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
