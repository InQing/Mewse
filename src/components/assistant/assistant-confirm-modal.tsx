import { AlertTriangle, Check, ChevronDown, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useShallow } from 'zustand/react/shallow';

import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Modal,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from '@/components/ui/modal';
import { cn } from '@/lib/utils';
import { toast } from '@/stores';
import { useAssistantStore, type AssistantConfirmState } from '@/stores/assistant';
import { describeError } from '@/types/ipc';

/**
 * 锦囊二次确认弹窗：
 * - 锦囊妙计 / 描法词条直接物理删除确认（不进入 180 天作品回收站）；
 * - 描法非空分类删除支持「迁移词条至其他分类」或「连同词条一并直删」；
 * - 「恢复预置缺失词条」受二次确认保护，承诺绝不覆盖用户已改词条。
 */
export function AssistantConfirmModal() {
  const confirmState = useAssistantStore((s) => s.confirmState);
  const closeConfirm = useAssistantStore((s) => s.closeConfirm);

  if (!confirmState) return null;

  return <AssistantConfirmInner state={confirmState} onClose={closeConfirm} />;
}

function AssistantConfirmInner({
  state,
  onClose,
}: {
  state: Exclude<AssistantConfirmState, null>;
  onClose: () => void;
}) {
  const categories = useAssistantStore(useShallow((s) => s.data?.techCategories ?? []));
  const deletePocketEntry = useAssistantStore((s) => s.deletePocketEntry);
  const deleteTechEntry = useAssistantStore((s) => s.deleteTechEntry);
  const deleteTechCategory = useAssistantStore((s) => s.deleteTechCategory);
  const restorePresetTechniques = useAssistantStore((s) => s.restorePresetTechniques);

  const otherCategories =
    state.kind === 'tech-category'
      ? categories.filter((c) => c.id !== state.category.id)
      : [];

  const [catMode, setCatMode] = useState<'migrate' | 'purge'>('migrate');
  const [targetCatId, setTargetCatId] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (state.kind === 'tech-category') {
      const firstOther = categories.find((c) => c.id !== state.category.id)?.id ?? '';
      setTargetCatId(firstOther);
      setCatMode(firstOther ? 'migrate' : 'purge');
    }
  }, [state, categories]);

  const title = (() => {
    switch (state.kind) {
      case 'pocket':
        return '删除锦囊妙计素材';
      case 'tech-entry':
        return '删除描写手法';
      case 'tech-category':
        return state.entryCount > 0 ? '删除非空描写分类' : '删除描写分类';
      case 'restore-presets':
        return '恢复预置缺失词条';
    }
  })();

  const handleConfirm = async () => {
    setBusy(true);
    try {
      switch (state.kind) {
        case 'pocket':
          await deletePocketEntry(state.entry.id);
          toast('已删除该条锦囊妙计素材', 'success');
          break;
        case 'tech-entry':
          await deleteTechEntry(state.entry.id);
          toast('已删除描写手法', 'success');
          break;
        case 'tech-category':
          if (state.entryCount > 0 && catMode === 'migrate' && targetCatId) {
            await deleteTechCategory(state.category.id, {
              mode: 'migrate',
              targetCategoryId: targetCatId,
            });
          } else {
            await deleteTechCategory(state.category.id, { mode: 'purge_entries' });
          }
          toast(`已删除分类「${state.category.name}」`, 'success');
          break;
        case 'restore-presets': {
          const res = await restorePresetTechniques();
          if (res) {
            if (res.restoredEntries === 0 && res.restoredCategories === 0) {
              toast('所有预置分类与词条均已完整保留，无需恢复', 'info');
            } else {
              toast(
                `已恢复 ${res.restoredCategories} 个预置分类、${res.restoredEntries} 条预置手法`,
                'success',
              );
            }
          }
          break;
        }
      }
      onClose();
    } catch (err) {
      toast(describeError(err), 'danger');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose(); }}>
      <ModalContent className="z-[60] max-w-[420px]">
        <ModalHeader>
          <ModalTitle>{title}</ModalTitle>
        </ModalHeader>

        <div className="space-y-3 text-[13.5px] leading-relaxed text-[var(--ink)]">
          {state.kind === 'pocket' ? (
            <>
              <p className="m-0">
                确定删除以下素材？
                <span className="mt-1.5 block rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--paper)] px-2.5 py-2 text-[12.5px] text-[var(--muted)]">
                  {state.entry.content.slice(0, 80)}
                  {state.entry.content.length > 80 ? '…' : ''}
                </span>
              </p>
              <div className="mewse-studio-warn flex items-start gap-2 rounded-[var(--r-sm)] px-2.5 py-2 text-[12px]">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>确认后将直接删除，不进入 180 天正文回收站。</span>
              </div>
            </>
          ) : null}

          {state.kind === 'tech-entry' ? (
            <>
              <p className="m-0">
                确定删除描写手法「<strong>{state.entry.name}</strong>」？
              </p>
              <div className="mewse-studio-warn flex items-start gap-2 rounded-[var(--r-sm)] px-2.5 py-2 text-[12px]">
                <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
                <span>
                  删除后不会在重启或同步时自动复活；若为内置手法，日后可通过「恢复预置缺失」手动找回。
                </span>
              </div>
            </>
          ) : null}

          {state.kind === 'tech-category' ? (
            state.entryCount > 0 ? (
              <>
                <p className="m-0">
                  分类「<strong>{state.category.name}</strong>」下共有{' '}
                  <strong>{state.entryCount}</strong> 条手法，请选择处理方式：
                </p>
                <div className="space-y-2 rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--paper)] p-2.5">
                  {otherCategories.length > 0 ? (
                    <label className="flex cursor-pointer items-center gap-2 text-[13px]">
                      <input
                        type="radio"
                        name="assistantTechCatDeleteMode"
                        checked={catMode === 'migrate'}
                        onChange={() => setCatMode('migrate')}
                      />
                      <span>迁移至</span>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            onClick={(e) => e.stopPropagation()}
                            aria-label="迁移目标分类"
                            className="inline-flex h-7 items-center gap-1.5 rounded-[var(--r-sm)] border border-[var(--line-strong)] bg-[var(--card)] px-2.5 text-[12.5px] text-[var(--ink)] transition-colors hover:bg-[var(--hover)]"
                          >
                            <span className="max-w-[140px] truncate">
                              {otherCategories.find((c) => c.id === targetCatId)?.name ?? '选择分类'}
                            </span>
                            <ChevronDown className="size-3.5 text-[var(--muted)]" aria-hidden />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          align="start"
                          className="z-[70] max-h-60 min-w-[152px] overflow-y-auto"
                        >
                          {otherCategories.map((c) => {
                            const selected = c.id === targetCatId;
                            return (
                              <DropdownMenuItem
                                key={c.id}
                                onSelect={() => {
                                  setTargetCatId(c.id);
                                  setCatMode('migrate');
                                }}
                                className={cn('justify-between', selected && 'bg-[var(--active)] font-medium')}
                              >
                                <span className="truncate">{c.name}</span>
                                {selected ? (
                                  <Check className="size-3.5 shrink-0 text-[var(--p-action)]" aria-hidden />
                                ) : null}
                              </DropdownMenuItem>
                            );
                          })}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </label>
                  ) : null}
                  <label className="flex cursor-pointer items-center gap-2 text-[13px]">
                    <input
                      type="radio"
                      name="assistantTechCatDeleteMode"
                      checked={catMode === 'purge'}
                      onChange={() => setCatMode('purge')}
                    />
                    <span>连同其下 {state.entryCount} 条手法一并直接删除</span>
                  </label>
                </div>
              </>
            ) : (
              <p className="m-0">
                确定直接删除空分类「<strong>{state.category.name}</strong>」？
              </p>
            )
          ) : null}

          {state.kind === 'restore-presets' ? (
            <div className="flex items-start gap-2 rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--sidebar)] px-3 py-2.5 text-[12.5px] text-[var(--ink)]">
              <RotateCcw className="mt-0.5 size-4 shrink-0 text-[var(--p-action)]" aria-hidden />
              <span>
                将补回当前缺失的预置描写分类与基础词条，<strong>绝不覆盖你已修改或自建的任何条目</strong>。
              </span>
            </div>
          ) : null}
        </div>

        <ModalFooter>
          <Button variant="secondary" onClick={onClose} disabled={busy}>
            取消
          </Button>
          <Button
            variant={state.kind === 'restore-presets' ? 'primary' : 'danger'}
            onClick={() => void handleConfirm()}
            disabled={busy}
          >
            {state.kind === 'restore-presets' ? '确认恢复' : '确认删除'}
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
