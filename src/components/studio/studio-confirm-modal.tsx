import { AlertTriangle, Check, ChevronDown } from 'lucide-react';
import { useEffect, useState } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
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
import { useStudioStore, type StudioConfirmRequest } from '@/stores/studio';

/**
 * 设定台统一二次确认直删弹窗（V2-FR-6.3）：
 * 明确指出直接物理删除（不进入 180 天回收站）与级联影响范围，
 * 并在删除非空世界书分类时强制要求选择「迁移词条」或「连同词条直接删除」。
 */
export function StudioConfirmModal() {
  const request = useStudioStore((s) => s.confirmRequest);
  const closeConfirm = useStudioStore((s) => s.closeConfirm);

  if (!request) return null;

  return <StudioConfirmInner request={request} onClose={closeConfirm} />;
}

function StudioConfirmInner({
  request,
  onClose,
}: {
  request: StudioConfirmRequest;
  onClose: () => void;
}) {
  const confirmDeleteWorldCategory = useStudioStore((s) => s.confirmDeleteWorldCategory);
  const confirmDeleteWorldEntry = useStudioStore((s) => s.confirmDeleteWorldEntry);
  const confirmDeleteCharacter = useStudioStore((s) => s.confirmDeleteCharacter);
  const confirmDeleteEdge = useStudioStore((s) => s.confirmDeleteEdge);
  const confirmDeletePlotBeat = useStudioStore((s) => s.confirmDeletePlotBeat);
  const confirmDeleteTimelineTrack = useStudioStore((s) => s.confirmDeleteTimelineTrack);
  const confirmDeleteTimelineEvent = useStudioStore((s) => s.confirmDeleteTimelineEvent);

  const [catMode, setCatMode] = useState<'migrate' | 'purge'>('migrate');
  const [targetCatId, setTargetCatId] = useState('');

  useEffect(() => {
    if (request.kind === 'delete-world-category') {
      const firstOther = request.otherCategories[0]?.id ?? '';
      setTargetCatId(firstOther);
      setCatMode(firstOther ? 'migrate' : 'purge');
    }
  }, [request]);

  const title = (() => {
    switch (request.kind) {
      case 'delete-world-category':
        return request.entryCount > 0 ? '删除非空分类' : '删除空分类';
      case 'delete-world-entry':
        return '删除世界书词条';
      case 'delete-character':
        return '删除人物卡';
      case 'delete-edge':
        return '删除关系连线';
      case 'delete-beat':
        return '删除剧情节点';
      case 'delete-timeline-track':
        return '删除时间轴';
      case 'delete-timeline-event':
        return '删除事件节点';
    }
  })();

  const handleConfirm = async () => {
    switch (request.kind) {
      case 'delete-world-category':
        if (request.entryCount > 0 && catMode === 'migrate' && targetCatId) {
          await confirmDeleteWorldCategory(request.category.id, {
            mode: 'migrate',
            targetCategoryId: targetCatId,
          });
        } else {
          await confirmDeleteWorldCategory(request.category.id, { mode: 'purge_entries' });
        }
        break;
      case 'delete-world-entry':
        await confirmDeleteWorldEntry(request.entry.id);
        break;
      case 'delete-character':
        await confirmDeleteCharacter(request.character.id);
        break;
      case 'delete-edge':
        await confirmDeleteEdge(request.edge.id);
        break;
      case 'delete-beat':
        await confirmDeletePlotBeat(request.beat.id);
        break;
      case 'delete-timeline-track':
        await confirmDeleteTimelineTrack(request.track.id);
        break;
      case 'delete-timeline-event':
        await confirmDeleteTimelineEvent(request.trackId, request.event.id);
        break;
    }
  };

  return (
    <Modal open onOpenChange={(open) => { if (!open) onClose(); }}>
      <ModalContent className="max-w-[420px]">
        <ModalHeader>
          <ModalTitle>{title}</ModalTitle>
        </ModalHeader>

        <div className="space-y-3 text-[13.5px] leading-relaxed text-[var(--ink)]">
          {request.kind === 'delete-world-category' ? (
            request.entryCount > 0 ? (
              <>
                <p className="m-0">
                  分类「<strong>{request.category.name}</strong>」下共有{' '}
                  <strong>{request.entryCount}</strong> 条词条，请选择处理方式：
                </p>
                <div className="space-y-2 rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--paper)] p-2.5">
                  {request.otherCategories.length > 0 ? (
                    <label className="flex cursor-pointer items-center gap-2 text-[13px]">
                      <input
                        type="radio"
                        name="studioCatDeleteMode"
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
                              {request.otherCategories.find((c) => c.id === targetCatId)?.name ?? '选择分类'}
                            </span>
                            <ChevronDown className="size-3.5 text-[var(--muted)]" aria-hidden />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent
                          align="start"
                          className="z-[60] max-h-60 min-w-[152px] overflow-y-auto"
                        >
                          {request.otherCategories.map((c) => {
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
                      name="studioCatDeleteMode"
                      checked={catMode === 'purge'}
                      onChange={() => setCatMode('purge')}
                    />
                    <span>连同其下 {request.entryCount} 条词条一并直接删除</span>
                  </label>
                </div>
              </>
            ) : (
              <p className="m-0">
                确定直接删除空分类「<strong>{request.category.name}</strong>」？
              </p>
            )
          ) : null}

          {request.kind === 'delete-world-entry' ? (
            <p className="m-0">
              确定直接删除世界书词条「<strong>{request.entry.name || '未命名词条'}</strong>」？
            </p>
          ) : null}

          {request.kind === 'delete-character' ? (
            <p className="m-0">
              确定直接删除人物「<strong>{request.character.name || '未命名人物'}</strong>」？
            </p>
          ) : null}

          {request.kind === 'delete-edge' ? (
            <p className="m-0">
              确定删除「<strong>{request.fromName}</strong>」与「<strong>{request.toName}</strong>」之间的「
              {request.edge.label || '关系'}」连线？
            </p>
          ) : null}

          {request.kind === 'delete-beat' ? (
            <p className="m-0">
              确定直接删除剧情节点「<strong>{request.beat.title || '未命名节点'}</strong>」？
            </p>
          ) : null}

          {request.kind === 'delete-timeline-track' ? (
            <p className="m-0">
              确定直接删除时间轴「<strong>{request.track.name}</strong>」及其包含的{' '}
              <strong>{request.track.events.length}</strong> 个事件节点？
            </p>
          ) : null}

          {request.kind === 'delete-timeline-event' ? (
            <p className="m-0">
              确定直接删除事件「<strong>{request.event.title || '未命名事件'}</strong>」？
            </p>
          ) : null}

          <div className="mewse-studio-warn flex items-start gap-2 rounded-[var(--r-sm)] px-2.5 py-2 text-[12px]">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span>
              {request.kind === 'delete-character' && request.relatedEdgeCount > 0
                ? `此操作将直接删除且不进入回收站，并同步清理关系网中相连的 ${request.relatedEdgeCount} 条关系线。`
                : '设定条目采用直接物理删除，不进入 180 天正文回收站。'}
            </span>
          </div>
        </div>

        <ModalFooter>
          <Button variant="secondary" onClick={onClose}>
            取消
          </Button>
          <Button variant="danger" onClick={() => void handleConfirm()}>
            确认删除
          </Button>
        </ModalFooter>
      </ModalContent>
    </Modal>
  );
}
