import { Check, Edit3, GripVertical, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { MarkdownEditor } from '@/components/studio/markdown-editor';
import { cn } from '@/lib/utils';
import { useStudioStore } from '@/stores/studio';

/**
 * 大纲与时间线页签（V2-FR-4.1 ~ 4.5）：
 * 与左侧卷章目录完全松耦合，支持全书总纲、自由剧情节点及多条独立时间轴。
 */
export function PlotTab() {
  const data = useStudioStore((s) => s.data);
  const plotSub = useStudioStore((s) => s.prefs.plotSub);
  const setPlotSub = useStudioStore((s) => s.setPlotSub);
  const updateMasterOutline = useStudioStore((s) => s.updateMasterOutline);
  const addPlotBeat = useStudioStore((s) => s.addPlotBeat);
  const updatePlotBeat = useStudioStore((s) => s.updatePlotBeat);
  const reorderPlotBeats = useStudioStore((s) => s.reorderPlotBeats);
  const setActiveTimelineTrack = useStudioStore((s) => s.setActiveTimelineTrack);
  const addTimelineTrack = useStudioStore((s) => s.addTimelineTrack);
  const renameTimelineTrack = useStudioStore((s) => s.renameTimelineTrack);
  const reorderTimelineTracks = useStudioStore((s) => s.reorderTimelineTracks);
  const addTimelineEvent = useStudioStore((s) => s.addTimelineEvent);
  const updateTimelineEvent = useStudioStore((s) => s.updateTimelineEvent);
  const reorderTimelineEvents = useStudioStore((s) => s.reorderTimelineEvents);
  const openConfirm = useStudioStore((s) => s.openConfirm);

  const [dragBeatId, setDragBeatId] = useState<string | null>(null);
  const [dragOverBeatId, setDragOverBeatId] = useState<string | null>(null);
  const [dragTrackId, setDragTrackId] = useState<string | null>(null);
  const [dragOverTrackId, setDragOverTrackId] = useState<string | null>(null);
  const [renamingTrackId, setRenamingTrackId] = useState<string | null>(null);
  const [renameTrackDraft, setRenameTrackDraft] = useState('');
  const [dragEventId, setDragEventId] = useState<string | null>(null);
  const [dragOverEventId, setDragOverEventId] = useState<string | null>(null);

  const plot = data?.plot;
  const masterOutline = plot?.masterOutline ?? '';
  const beats = plot?.beats ?? [];
  const doneCount = beats.filter((b) => b.done).length;
  const tracks = plot?.timelines.tracks ?? [];
  const activeTrack =
    tracks.find((t) => t.id === plot?.timelines.activeTrackId) ?? tracks[0] ?? null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex h-11 shrink-0 items-center justify-between border-b border-[var(--line)] bg-[var(--paper)] px-4">
        <div
          role="tablist"
          aria-label="大纲与时间线子视图"
          className="inline-flex items-center gap-0.5 rounded-[var(--r-sm)] bg-[var(--hover)] p-0.5"
        >
          {(
            [
              { value: 'outline', label: '总纲与剧情节点' },
              { value: 'timeline', label: '多时间轴' },
            ] as const
          ).map((item) => {
            const active = plotSub === item.value;
            return (
              <button
                key={item.value}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setPlotSub(item.value)}
                className={cn(
                  'h-7 rounded-[4px] px-3 text-[12px] transition-colors',
                  active
                    ? 'bg-[var(--card)] font-medium text-[var(--ink)] shadow-sm'
                    : 'text-[var(--muted)] hover:text-[var(--ink)]',
                )}
              >
                {item.label}
              </button>
            );
          })}
        </div>
      </div>

      {plotSub === 'outline' ? (
        <div className="mewse-plot-grid grid min-h-0 flex-1 grid-cols-2 bg-[var(--paper)]">
          {/* 左列：全书总纲 */}
          <section
            aria-label="全书总纲"
            className="flex min-h-0 flex-col border-r border-[var(--line)] p-4"
          >
            <MarkdownEditor
              title="全书总纲"
              value={masterOutline}
              placeholder="记录全书核心梗概、主线脉络与结局锚点..."
              onChange={updateMasterOutline}
              fullHeight
            />
          </section>

          {/* 右列：自由剧情节点 */}
          <section
            aria-label="自由剧情节点"
            className="flex min-h-0 flex-col p-4"
          >
            <div className="mb-2.5 flex shrink-0 items-center justify-between">
              <div className="flex items-center gap-2">
                <span className="text-[12px] font-medium text-[var(--muted)]">自由剧情节点</span>
                <span className="rounded bg-[var(--tag-bg)] px-1.5 py-0.5 text-[11px] tabular-nums text-[var(--tag-ink)]">
                  {doneCount}/{beats.length} 已完成
                </span>
              </div>
              <button
                type="button"
                onClick={() => addPlotBeat()}
                className="inline-flex h-7 items-center gap-1 rounded-[var(--r-sm)] bg-[var(--p-action)] px-2.5 text-[12px] font-medium text-[var(--p-action-ink)] transition-opacity hover:opacity-90"
              >
                <Plus className="size-3.5" aria-hidden />
                新建节点
              </button>
            </div>

            <div className="min-h-0 flex-1 space-y-2.5 overflow-y-auto pr-1">
              {beats.length === 0 ? (
                <div className="py-12 text-center text-[12.5px] text-[var(--muted)]">
                  可按卷、按剧情阶段或单个桥段自由新增节点
                </div>
              ) : (
                beats.map((beat) => (
                  <article
                    key={beat.id}
                    draggable
                    onDragStart={(e) => {
                      const tag = (e.target as HTMLElement).tagName;
                      if (tag === 'INPUT' || tag === 'TEXTAREA') {
                        e.preventDefault();
                        return;
                      }
                      setDragBeatId(beat.id);
                    }}
                    onDragOver={(e) => {
                      if (dragBeatId && dragBeatId !== beat.id) {
                        e.preventDefault();
                        setDragOverBeatId(beat.id);
                      }
                    }}
                    onDragLeave={() =>
                      setDragOverBeatId((prev) => (prev === beat.id ? null : prev))
                    }
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOverBeatId(null);
                      if (dragBeatId && dragBeatId !== beat.id) {
                        void reorderPlotBeats(dragBeatId, beat.id);
                      }
                      setDragBeatId(null);
                    }}
                    onDragEnd={() => {
                      setDragBeatId(null);
                      setDragOverBeatId(null);
                    }}
                    className={cn(
                      'group/beat rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--card)] px-3.5 py-2.5 transition-colors hover:border-[var(--line-strong)]',
                      beat.done && 'opacity-75',
                      dragOverBeatId === beat.id && 'border-[var(--p-action)] ring-1 ring-[var(--p-action)]',
                    )}
                  >
                    <div className="flex h-6 items-center gap-1.5">
                      <GripVertical
                        className="size-3.5 shrink-0 cursor-grab text-[var(--muted)]/50 transition-colors group-hover/beat:text-[var(--muted)]"
                        aria-hidden
                      />
                      <button
                        type="button"
                        aria-pressed={beat.done}
                        title={beat.done ? '取消已完成' : '标记已完成'}
                        onClick={() => updatePlotBeat(beat.id, { done: !beat.done })}
                        className={cn(
                          'flex size-4 shrink-0 items-center justify-center rounded-full border transition-colors',
                          beat.done
                            ? 'border-[var(--p-action)] bg-[var(--p-action)] text-[var(--p-action-ink)]'
                            : 'border-[var(--line-strong)] bg-transparent hover:border-[var(--p-action)]',
                        )}
                      >
                        {beat.done ? <Check className="size-2.5" aria-hidden /> : null}
                      </button>
                      <input
                        type="text"
                        value={beat.title}
                        onChange={(e) => updatePlotBeat(beat.id, { title: e.target.value })}
                        placeholder="节点标题"
                        autoComplete="off"
                        className={cn(
                          'min-w-0 flex-1 border-0 bg-transparent text-[13.5px] font-medium text-[var(--ink)] placeholder:text-[var(--muted)]/75 focus:outline-none',
                          beat.done && 'line-through',
                        )}
                      />
                      <button
                        type="button"
                        title="删除节点"
                        aria-label="删除节点"
                        onClick={() => openConfirm({ kind: 'delete-beat', beat })}
                        className="rounded p-1 text-[var(--muted)]/60 transition-colors hover:bg-[var(--hover)] hover:text-[var(--danger)]"
                      >
                        <Trash2 className="size-3.5" aria-hidden />
                      </button>
                    </div>
                    <textarea
                      rows={2}
                      value={beat.body}
                      onChange={(e) => updatePlotBeat(beat.id, { body: e.target.value })}
                      placeholder="自由书写剧情节点要点..."
                      className="mt-1.5 w-full resize-y rounded-[var(--r-sm)] border border-transparent bg-transparent px-1.5 py-1 text-[12.5px] leading-relaxed text-[var(--muted)] transition-colors placeholder:text-[var(--muted)]/65 focus:border-[var(--line-strong)] focus:bg-[var(--paper)] focus:text-[var(--ink)] focus:outline-none"
                    />
                  </article>
                ))
              )}
            </div>
          </section>
        </div>
      ) : (
        <div className="flex min-h-0 flex-1 flex-col bg-[var(--paper)]">
          {/* 顶部多时间轴轨道切换条 */}
          <div className="flex min-h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--sidebar)] px-4 py-1.5">
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5">
              {tracks.map((tr) => {
                const active = activeTrack?.id === tr.id;
                const isRenaming = renamingTrackId === tr.id;
                return (
                  <div
                    key={tr.id}
                    draggable={!isRenaming}
                    onDragStart={() => setDragTrackId(tr.id)}
                    onDragOver={(e) => {
                      if (dragTrackId && dragTrackId !== tr.id) {
                        e.preventDefault();
                        setDragOverTrackId(tr.id);
                      }
                    }}
                    onDragLeave={() => setDragOverTrackId((prev) => (prev === tr.id ? null : prev))}
                    onDrop={(e) => {
                      e.preventDefault();
                      setDragOverTrackId(null);
                      if (dragTrackId && dragTrackId !== tr.id) {
                        void reorderTimelineTracks(dragTrackId, tr.id);
                      }
                      setDragTrackId(null);
                    }}
                    onDragEnd={() => {
                      setDragTrackId(null);
                      setDragOverTrackId(null);
                    }}
                    onClick={() => {
                      if (!isRenaming) setActiveTimelineTrack(tr.id);
                    }}
                    onDoubleClick={() => {
                      setRenamingTrackId(tr.id);
                      setRenameTrackDraft(tr.name);
                    }}
                    className={cn(
                      'inline-flex h-7 cursor-pointer items-center rounded-[var(--r-sm)] border px-3 text-[12.5px] transition-colors',
                      active
                        ? 'border-[var(--line-strong)] bg-[var(--card)] font-medium text-[var(--ink)] shadow-sm'
                        : 'border-transparent text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]',
                      dragOverTrackId === tr.id && 'ring-1 ring-[var(--p-action)]',
                    )}
                  >
                    {isRenaming ? (
                      <input
                        type="text"
                        autoFocus
                        value={renameTrackDraft}
                        onChange={(e) => setRenameTrackDraft(e.target.value)}
                        onClick={(e) => e.stopPropagation()}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            setRenamingTrackId(null);
                            if (renameTrackDraft.trim()) {
                              void renameTimelineTrack(tr.id, renameTrackDraft.trim());
                            }
                          }
                          if (e.key === 'Escape') setRenamingTrackId(null);
                        }}
                        onBlur={() => {
                          setRenamingTrackId(null);
                          if (renameTrackDraft.trim()) {
                            void renameTimelineTrack(tr.id, renameTrackDraft.trim());
                          }
                        }}
                        className="h-5 w-28 rounded border border-[var(--p-action)] bg-[var(--paper)] px-1.5 text-[12px] text-[var(--ink)] focus:outline-none"
                      />
                    ) : (
                      <span className="whitespace-nowrap">{tr.name}</span>
                    )}
                  </div>
                );
              })}

              <button
                type="button"
                onClick={addTimelineTrack}
                className="inline-flex h-7 items-center gap-1 rounded-[var(--r-sm)] border border-dashed border-[var(--line-strong)] px-2.5 text-[12px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
              >
                <Plus className="size-3.5" aria-hidden />
                新建时间轴
              </button>
            </div>

            {activeTrack ? (
              <div className="flex shrink-0 items-center gap-1">
                <span className="mr-1 rounded bg-[var(--tag-bg)] px-1.5 py-0.5 text-[11px] tabular-nums text-[var(--tag-ink)]">
                  {activeTrack.events.length} 个节点
                </span>
                <button
                  type="button"
                  title="重命名当前时间轴"
                  aria-label={`重命名 ${activeTrack.name}`}
                  onClick={() => {
                    setRenamingTrackId(activeTrack.id);
                    setRenameTrackDraft(activeTrack.name);
                  }}
                  className="flex size-7 items-center justify-center rounded-[var(--r-sm)] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                >
                  <Edit3 className="size-3.5" aria-hidden />
                </button>
                {tracks.length > 1 ? (
                  <button
                    type="button"
                    title="删除当前时间轴"
                    aria-label={`删除 ${activeTrack.name}`}
                    onClick={() =>
                      openConfirm({ kind: 'delete-timeline-track', track: activeTrack })
                    }
                    className="flex size-7 items-center justify-center rounded-[var(--r-sm)] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--danger)]"
                  >
                    <Trash2 className="size-3.5" aria-hidden />
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>

          {/* 竖向时间轴画布 */}
          {activeTrack ? (
            <div className="min-h-0 flex-1 overflow-y-auto px-5 py-6">
              <div className="mx-auto max-w-[740px]">
                {activeTrack.events.length === 0 ? (
                  <div className="flex flex-col items-center gap-3 rounded-[var(--r-md)] border border-dashed border-[var(--line)] bg-[var(--card)]/45 px-6 py-10 text-center">
                    <span className="text-[12.5px] text-[var(--muted)]">
                      当前时间轴还没有事件节点
                    </span>
                    <button
                      type="button"
                      onClick={() => addTimelineEvent(activeTrack.id)}
                      className="inline-flex h-8 items-center gap-1.5 rounded-[var(--r-sm)] bg-[var(--p-action)] px-3 text-[12px] font-medium text-[var(--p-action-ink)] transition-opacity hover:opacity-90"
                    >
                      <Plus className="size-3.5" aria-hidden />
                      新增事件节点
                    </button>
                  </div>
                ) : (
                  <>
                    {activeTrack.events.map((ev, idx) => {
                      const isLast = idx === activeTrack.events.length - 1;
                      return (
                        <div
                          key={ev.id}
                          draggable
                          onDragStart={(e) => {
                            const tag = (e.target as HTMLElement).tagName;
                            if (tag === 'INPUT' || tag === 'TEXTAREA') {
                              e.preventDefault();
                              return;
                            }
                            setDragEventId(ev.id);
                          }}
                          onDragOver={(e) => {
                            if (dragEventId && dragEventId !== ev.id) {
                              e.preventDefault();
                              setDragOverEventId(ev.id);
                            }
                          }}
                          onDragLeave={() =>
                            setDragOverEventId((prev) => (prev === ev.id ? null : prev))
                          }
                          onDrop={(e) => {
                            e.preventDefault();
                            setDragOverEventId(null);
                            if (dragEventId && dragEventId !== ev.id) {
                              void reorderTimelineEvents(activeTrack.id, dragEventId, ev.id);
                            }
                            setDragEventId(null);
                          }}
                          onDragEnd={() => {
                            setDragEventId(null);
                            setDragOverEventId(null);
                          }}
                          className="mewse-tl-row items-stretch"
                        >
                          {/* 左列：自适应内容宽度的右对齐时间胶囊 */}
                          <div className="flex items-start justify-end pt-[9px]">
                            <div className="relative inline-block max-w-full">
                              <span
                                aria-hidden
                                className="invisible block max-w-full overflow-hidden whitespace-pre border border-transparent px-2.5 py-1 text-[12px] font-medium"
                              >
                                {ev.time || '时间点'}
                              </span>
                              <input
                                type="text"
                                size={1}
                                value={ev.time}
                                onChange={(e) =>
                                  updateTimelineEvent(activeTrack.id, ev.id, {
                                    time: e.target.value,
                                  })
                                }
                                placeholder="时间点"
                                aria-label="事件时间点"
                                autoComplete="off"
                                className="absolute inset-0 h-full w-full rounded-[var(--r-sm)] border border-transparent bg-[var(--tag-bg)] px-2.5 py-1 text-right text-[12px] font-medium text-[var(--tag-ink)] transition-colors placeholder:text-[var(--muted)]/75 hover:border-[var(--line-strong)] focus:border-[var(--p-action)] focus:bg-[var(--card)] focus:text-[var(--ink)] focus:outline-none"
                              />
                            </div>
                          </div>

                          {/* 中列：贯穿行间距的连续脊柱线与实心轴点 */}
                          <div className="relative flex justify-center">
                            {activeTrack.events.length > 1 ? (
                              <span
                                aria-hidden
                                className={cn(
                                  'absolute w-[1.5px] bg-[var(--line-strong)]',
                                  idx === 0
                                    ? 'top-[22px] bottom-0'
                                    : isLast
                                      ? 'top-0 h-[22px]'
                                      : 'inset-y-0',
                                )}
                              />
                            ) : null}
                            <span
                              aria-hidden
                              className="relative z-10 mt-[17px] size-2.5 shrink-0 rounded-full bg-[var(--p-action)] ring-[3px] ring-[var(--paper)]"
                            />
                          </div>

                          {/* 右列：轻量事件卡片（行间距放在列内部以保持中列轴线连续不中断） */}
                          <div className={cn('min-w-0', !isLast && 'pb-3.5')}>
                            <div
                              className={cn(
                                'group/card min-w-0 rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--card)] px-3.5 py-2.5 transition-colors hover:border-[var(--line-strong)]',
                                dragOverEventId === ev.id &&
                                  'border-[var(--p-action)] ring-1 ring-[var(--p-action)]',
                              )}
                            >
                              <div className="flex h-6 items-center gap-1.5">
                                <GripVertical
                                  className="size-3.5 shrink-0 cursor-grab text-[var(--muted)]/50 transition-colors group-hover/card:text-[var(--muted)]"
                                  aria-hidden
                                />
                                <input
                                  type="text"
                                  value={ev.title}
                                  onChange={(e) =>
                                    updateTimelineEvent(activeTrack.id, ev.id, {
                                      title: e.target.value,
                                    })
                                  }
                                  placeholder="事件标题"
                                  aria-label="事件标题"
                                  autoComplete="off"
                                  className="min-w-0 flex-1 border-0 bg-transparent text-[13.5px] font-medium text-[var(--ink)] placeholder:text-[var(--muted)]/75 focus:outline-none"
                                />
                                <button
                                  type="button"
                                  title="删除事件"
                                  aria-label="删除事件"
                                  onClick={() =>
                                    openConfirm({
                                      kind: 'delete-timeline-event',
                                      trackId: activeTrack.id,
                                      event: ev,
                                    })
                                  }
                                  className="rounded p-1 text-[var(--muted)]/60 transition-colors hover:bg-[var(--hover)] hover:text-[var(--danger)]"
                                >
                                  <Trash2 className="size-3.5" aria-hidden />
                                </button>
                              </div>
                              <textarea
                                rows={1}
                                value={ev.desc}
                                onChange={(e) =>
                                  updateTimelineEvent(activeTrack.id, ev.id, { desc: e.target.value })
                                }
                                placeholder="可选简短说明..."
                                className="mt-1.5 min-h-[38px] w-full resize-none rounded-[var(--r-sm)] border border-transparent bg-transparent px-1.5 py-1 text-[12.5px] leading-relaxed text-[var(--muted)] transition-colors [field-sizing:content] placeholder:text-[var(--muted)]/65 focus:border-[var(--line-strong)] focus:bg-[var(--paper)] focus:text-[var(--ink)] focus:outline-none"
                              />
                            </div>
                          </div>
                        </div>
                      );
                    })}

                    <div className="mewse-tl-row pt-3.5">
                      <div className="col-start-3 flex items-center">
                        <button
                          type="button"
                          onClick={() => addTimelineEvent(activeTrack.id)}
                          className="inline-flex h-8 items-center gap-1.5 rounded-[var(--r-sm)] bg-[var(--p-action)] px-3 text-[12px] font-medium text-[var(--p-action-ink)] transition-opacity hover:opacity-90"
                        >
                          <Plus className="size-3.5" aria-hidden />
                          新增事件节点
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </div>
            </div>
          ) : null}
        </div>
      )}
    </div>
  );
}
