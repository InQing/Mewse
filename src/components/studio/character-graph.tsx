import {
  ArrowLeftRight,
  Edit3,
  Link2,
  Minus,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';

import { cn } from '@/lib/utils';
import { toast } from '@/stores';
import { useStudioStore } from '@/stores/studio';
import type { CharacterEdge, CharacterItem } from '@/types/ipc';

const NODE_CENTER_DX = 84;
const NODE_CENTER_DY = 20;

function computeEdgeGeometry(
  fromPos: { x: number; y: number },
  toPos: { x: number; y: number },
  offsetIndex = 0,
) {
  const ax = fromPos.x + NODE_CENTER_DX;
  const ay = fromPos.y + NODE_CENTER_DY;
  const bx = toPos.x + NODE_CENTER_DX;
  const by = toPos.y + NODE_CENTER_DY;
  const dx = bx - ax;
  const dy = by - ay;
  const dist = Math.hypot(dx, dy) || 1;
  const ux = dx / dist;
  const uy = dy / dist;
  const sx = ax + ux * Math.min(86, dist * 0.36);
  const sy = ay + uy * Math.min(26, dist * 0.36);
  const ex = bx - ux * Math.min(86, dist * 0.36);
  const ey = by - uy * Math.min(26, dist * 0.36);
  const curve = offsetIndex * 28;
  const nx = -uy;
  const ny = ux;
  const cx = (sx + ex) / 2 + nx * curve;
  const cy = (sy + ey) / 2 + ny * curve;
  const midX = 0.25 * sx + 0.5 * cx + 0.25 * ex;
  const midY = 0.25 * sy + 0.5 * cy + 0.25 * ey;
  return { d: `M ${sx} ${sy} Q ${cx} ${cy} ${ex} ${ey}`, midX, midY };
}

function uid(prefix: string): string {
  return `${prefix}-${Math.random().toString(36).slice(2, 9)}`;
}

/**
 * 轻量人物关系网画布（V2-FR-3.2）：
 * - 自由拖拽人物节点坐标并持久化；
 * - 从节点手柄拖拽拉线或点选模式建立单向（→）/ 双向（↔）关系；
 * - 支持编辑关系词、切换方向、反转方向、简短备注与二次确认删除；
 * - 画布支持拖拽平移、滚轮缩放与一键复位。
 */
export function CharacterGraphView({
  onOpenProfile,
  connectSourceId,
  setConnectSourceId,
}: {
  onOpenProfile: (charId: string) => void;
  connectSourceId: string | null;
  setConnectSourceId: (id: string | null) => void;
}) {
  const data = useStudioStore((s) => s.data);
  const updateCharacterGraph = useStudioStore((s) => s.updateCharacterGraph);
  const openConfirm = useStudioStore((s) => s.openConfirm);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [activeEdgeId, setActiveEdgeId] = useState<string | null>(null);
  const [tempLine, setTempLine] = useState<{ d: string; hoverTargetId: string | null } | null>(
    null,
  );
  const [panning, setPanning] = useState(false);

  const items = data?.characters.items ?? [];
  const graph = data?.characters.graph ?? {
    schemaVersion: 1,
    view: { scale: 1, tx: 30, ty: 20 },
    nodes: {},
    edges: [],
  };

  const graphChars = useMemo(
    () => items.filter((c) => graph.nodes[c.id]?.inGraph),
    [items, graph.nodes],
  );

  const charMap = useMemo(() => new Map(graphChars.map((c) => [c.id, c])), [graphChars]);

  const activeEdge = useMemo(
    () => graph.edges.find((e) => e.id === activeEdgeId) ?? null,
    [graph.edges, activeEdgeId],
  );

  // 计算每条可见边的几何路径（同对节点多条边自动错开弧度）
  const edgeGeometries = useMemo(() => {
    const visible = graph.edges.filter((e) => charMap.has(e.from) && charMap.has(e.to));
    const pairCounts = new Map<string, number>();
    return visible.map((edge) => {
      const key = [edge.from, edge.to].sort().join('::');
      const idx = pairCounts.get(key) ?? 0;
      pairCounts.set(key, idx + 1);
      const offset = idx === 0 ? 0 : (idx % 2 === 1 ? 1 : -1) * Math.ceil(idx / 2);
      const fromPos = graph.nodes[edge.from] ?? { inGraph: true, x: 160, y: 160 };
      const toPos = graph.nodes[edge.to] ?? { inGraph: true, x: 360, y: 160 };
      return {
        edge,
        geom: computeEdgeGeometry(fromPos, toPos, offset),
      };
    });
  }, [graph.edges, graph.nodes, charMap]);

  useEffect(() => {
    if (activeEdgeId && !activeEdge) setActiveEdgeId(null);
  }, [activeEdgeId, activeEdge]);

  const createEdgeBetween = (fromId: string, toId: string) => {
    if (fromId === toId) return;
    const created: CharacterEdge = {
      id: uid('e'),
      from: fromId,
      to: toId,
      label: '新关系',
      bidirectional: false,
      note: '',
    };
    updateCharacterGraph(
      (prev) => ({
        ...prev,
        edges: [...prev.edges, created],
      }),
      true,
    );
    setActiveEdgeId(created.id);
  };

  const handleStartNodeDrag = (ch: CharacterItem, e: React.MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, .mewse-graph-handle')) return;
    e.stopPropagation();

    if (connectSourceId) {
      if (connectSourceId === '__pick__') {
        setConnectSourceId(ch.id);
      } else if (connectSourceId !== ch.id) {
        createEdgeBetween(connectSourceId, ch.id);
        setConnectSourceId(null);
      }
      return;
    }

    const startX = e.clientX;
    const startY = e.clientY;
    const pos = graph.nodes[ch.id] ?? { inGraph: true, x: 180, y: 180 };
    const origX = pos.x;
    const origY = pos.y;
    const scale = graph.view.scale || 1;

    const onMove = (ev: MouseEvent) => {
      const nextX = Math.max(20, Math.round(origX + (ev.clientX - startX) / scale));
      const nextY = Math.max(20, Math.round(origY + (ev.clientY - startY) / scale));
      updateCharacterGraph((prev) => ({
        ...prev,
        nodes: {
          ...prev.nodes,
          [ch.id]: { inGraph: true, x: nextX, y: nextY },
        },
      }));
    };
    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const latest = useStudioStore.getState().data?.characters.graph;
      if (latest) updateCharacterGraph(() => latest, true);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleStartConnectDrag = (sourceId: string, e: React.MouseEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const vp = viewportRef.current;
    if (!vp) return;
    const srcPos = graph.nodes[sourceId] ?? { inGraph: true, x: 180, y: 180 };
    const sx = srcPos.x + NODE_CENTER_DX;
    const sy = srcPos.y + NODE_CENTER_DY;
    let currentTarget: string | null = null;

    const onMove = (ev: MouseEvent) => {
      const rect = vp.getBoundingClientRect();
      const gv = useStudioStore.getState().data?.characters.graph.view ?? graph.view;
      const ptX = (ev.clientX - rect.left - gv.tx) / gv.scale;
      const ptY = (ev.clientY - rect.top - gv.ty) / gv.scale;
      const hit = document.elementFromPoint(ev.clientX, ev.clientY)?.closest('[data-graph-node-id]') as HTMLElement | null;
      const nextTarget =
        hit && hit.dataset.graphNodeId !== sourceId ? (hit.dataset.graphNodeId ?? null) : null;
      currentTarget = nextTarget;
      setTempLine({ d: `M ${sx} ${sy} L ${ptX} ${ptY}`, hoverTargetId: nextTarget });
    };

    const onUp = () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      setTempLine(null);
      if (currentTarget) {
        createEdgeBetween(sourceId, currentTarget);
      }
    };

    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleViewportPan = (e: React.MouseEvent<HTMLDivElement>) => {
    const target = e.target as HTMLElement;
    if (target.closest('[data-graph-node-id], .mewse-edge-pill, .mewse-edge-popover, .mewse-graph-controls')) {
      return;
    }
    if (activeEdgeId) setActiveEdgeId(null);

    const startX = e.clientX;
    const startY = e.clientY;
    const origTx = graph.view.tx;
    const origTy = graph.view.ty;
    setPanning(true);

    const onMove = (ev: MouseEvent) => {
      updateCharacterGraph((prev) => ({
        ...prev,
        view: {
          ...prev.view,
          tx: origTx + (ev.clientX - startX),
          ty: origTy + (ev.clientY - startY),
        },
      }));
    };
    const onUp = () => {
      setPanning(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      const latest = useStudioStore.getState().data?.characters.graph;
      if (latest) updateCharacterGraph(() => latest, true);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  const handleWheelZoom = (e: React.WheelEvent<HTMLDivElement>) => {
    const vp = viewportRef.current;
    if (!vp) return;
    const factor = e.deltaY < 0 ? 1.08 : 0.92;
    const nextScale = Math.max(0.45, Math.min(1.8, +(graph.view.scale * factor).toFixed(2)));
    const rect = vp.getBoundingClientRect();
    const mx = e.clientX - rect.left;
    const my = e.clientY - rect.top;
    const nextTx = mx - ((mx - graph.view.tx) / graph.view.scale) * nextScale;
    const nextTy = my - ((my - graph.view.ty) / graph.view.scale) * nextScale;
    updateCharacterGraph((prev) => ({
      ...prev,
      view: { scale: nextScale, tx: nextTx, ty: nextTy },
    }));
  };

  const adjustZoom = (delta: number) => {
    const next = Math.max(0.45, Math.min(1.8, +(graph.view.scale + delta).toFixed(2)));
    updateCharacterGraph((prev) => ({ ...prev, view: { ...prev.view, scale: next } }), true);
  };

  const resetView = () => {
    updateCharacterGraph((prev) => ({ ...prev, view: { scale: 1, tx: 30, ty: 20 } }), true);
  };

  // 计算当前连线浮层坐标
  const edgePopoverStyle = (() => {
    if (!activeEdge || !viewportRef.current) return null;
    const fromPos = graph.nodes[activeEdge.from];
    const toPos = graph.nodes[activeEdge.to];
    if (!fromPos || !toPos) return null;
    const vx = ((fromPos.x + toPos.x) / 2 + NODE_CENTER_DX) * graph.view.scale + graph.view.tx;
    const vy = ((fromPos.y + toPos.y) / 2 + NODE_CENTER_DY) * graph.view.scale + graph.view.ty;
    const vw = viewportRef.current.clientWidth || 640;
    const vh = viewportRef.current.clientHeight || 420;
    return {
      left: Math.max(12, Math.min(vx - 130, vw - 276)),
      top: Math.max(12, Math.min(vy + 14, vh - 220)),
    };
  })();

  return (
    <div
      ref={viewportRef}
      onMouseDown={handleViewportPan}
      onWheel={handleWheelZoom}
      className={cn(
        'mewse-graph-viewport relative min-h-0 flex-1 overflow-hidden select-none',
        panning ? 'cursor-grabbing' : 'cursor-grab',
      )}
    >
      {/* 画布舞台 */}
      <div
        className="pointer-events-none absolute left-0 top-0 h-[2400px] w-[2400px] origin-top-left"
        style={{
          transform: `translate(${graph.view.tx}px, ${graph.view.ty}px) scale(${graph.view.scale})`,
        }}
      >
        {/* SVG 连线层 */}
        <svg className="pointer-events-auto absolute inset-0 h-full w-full overflow-visible">
          <defs>
            <marker
              id="mewse-arrow-end"
              viewBox="0 0 10 10"
              refX="8.5"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto"
            >
              <path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="currentColor" />
            </marker>
            <marker
              id="mewse-arrow-start"
              viewBox="0 0 10 10"
              refX="1.5"
              refY="5"
              markerWidth="6.5"
              markerHeight="6.5"
              orient="auto"
            >
              <path d="M 9 1.5 L 1 5 L 9 8.5 z" fill="currentColor" />
            </marker>
          </defs>

          {edgeGeometries.map(({ edge, geom }) => {
            const isSelected = activeEdgeId === edge.id;
            return (
              <g
                key={edge.id}
                onClick={(e) => {
                  e.stopPropagation();
                  setActiveEdgeId(edge.id);
                }}
                className="cursor-pointer"
              >
                <path d={geom.d} fill="none" stroke="transparent" strokeWidth={14} />
                <path
                  d={geom.d}
                  fill="none"
                  stroke={isSelected ? 'var(--p-action)' : 'var(--line-strong)'}
                  strokeWidth={isSelected ? 2 : 1.5}
                  markerEnd="url(#mewse-arrow-end)"
                  markerStart={edge.bidirectional ? 'url(#mewse-arrow-start)' : undefined}
                  style={{ color: isSelected ? 'var(--p-action)' : 'var(--muted)' }}
                />
              </g>
            );
          })}

          {tempLine ? (
            <path
              d={tempLine.d}
              fill="none"
              stroke="var(--p-action)"
              strokeWidth={1.6}
              strokeDasharray="5 4"
            />
          ) : null}
        </svg>

        {/* 关系词中点胶囊 */}
        {edgeGeometries.map(({ edge, geom }) => (
          <button
            key={`lbl-${edge.id}`}
            type="button"
            onClick={(e) => {
              e.stopPropagation();
              setActiveEdgeId(edge.id);
            }}
            style={{ left: geom.midX, top: geom.midY }}
            className={cn(
              'mewse-edge-pill pointer-events-auto absolute -translate-x-1/2 -translate-y-1/2 whitespace-nowrap rounded-full border px-2 py-0.5 text-[11px] shadow-sm transition-colors',
              activeEdgeId === edge.id
                ? 'border-[var(--p-action)] bg-[var(--p-action)] text-[var(--p-action-ink)]'
                : 'border-[var(--line-strong)] bg-[var(--card)] text-[var(--ink)] hover:border-[var(--p-action)]',
            )}
          >
            {edge.label || '关系'}
          </button>
        ))}

        {/* 人物节点层 */}
        {graphChars.map((ch) => {
          const pos = graph.nodes[ch.id] ?? { inGraph: true, x: 180, y: 180 };
          const isSource = connectSourceId === ch.id;
          const isTarget = tempLine?.hoverTargetId === ch.id;
          return (
            <div
              key={ch.id}
              data-graph-node-id={ch.id}
              onMouseDown={(e) => handleStartNodeDrag(ch, e)}
              style={{ left: pos.x, top: pos.y }}
              className={cn(
                'group pointer-events-auto absolute flex w-[168px] cursor-move items-center justify-between gap-2 rounded-[var(--r-md)] border bg-[var(--card)] px-3 py-2 shadow-[var(--shadow-card)] transition-shadow',
                isSource || isTarget
                  ? 'border-[var(--p-action)] ring-2 ring-[var(--p-action)]'
                  : 'border-[var(--line-strong)] hover:border-[var(--p-action)]',
              )}
            >
              <span className="min-w-0 flex-1 truncate font-serif text-[13.5px] font-semibold text-[var(--ink)]">
                {ch.name || '未命名'}
              </span>

              {ch.roles[0] ? (
                <span className="max-w-[74px] shrink-0 truncate rounded bg-[var(--tag-bg)] px-1.5 py-0.5 text-[10.5px] leading-tight text-[var(--tag-ink)] transition-opacity group-hover:opacity-0">
                  {ch.roles[0]}
                </span>
              ) : null}

              <div className="pointer-events-none absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-0.5 rounded bg-[var(--card)] pl-1 opacity-0 transition-opacity group-hover:pointer-events-auto group-hover:opacity-100">
                <button
                  type="button"
                  title="查看档案"
                  aria-label={`查看 ${ch.name} 档案`}
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenProfile(ch.id);
                  }}
                  className="rounded p-1 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                >
                  <Edit3 className="size-3" aria-hidden />
                </button>
                <button
                  type="button"
                  title="移出画布"
                  aria-label={`将 ${ch.name} 移出画布`}
                  onClick={(e) => {
                    e.stopPropagation();
                    updateCharacterGraph(
                      (prev) => ({
                        ...prev,
                        nodes: {
                          ...prev.nodes,
                          [ch.id]: { ...pos, inGraph: false },
                        },
                      }),
                      true,
                    );
                  }}
                  className="rounded p-1 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--danger)]"
                >
                  <X className="size-3" aria-hidden />
                </button>
              </div>

              {/* 拖拽拉线建关系手柄 */}
              <div
                onMouseDown={(e) => handleStartConnectDrag(ch.id, e)}
                title="拖向另一人物建立关系"
                className="mewse-graph-handle absolute -right-1.5 top-1/2 size-3 -translate-y-1/2 cursor-crosshair rounded-full border border-[var(--p-action)] bg-[var(--card)] opacity-0 transition-opacity group-hover:opacity-100"
              />
            </div>
          );
        })}
      </div>

      {/* 画布空态 */}
      {graphChars.length === 0 ? (
        <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[13px] text-[var(--muted)]">
          从右上角下拉将已建档人物加入关系网画布
        </div>
      ) : null}

      {/* 点选连线提示徽标 */}
      {connectSourceId ? (
        <div className="absolute left-3 top-3 z-20 flex items-center gap-2 rounded-full border border-[var(--line-strong)] bg-[var(--card)] px-3 py-1 text-[12px] text-[var(--ink)] shadow-[var(--shadow-card)]">
          <Link2 className="size-3.5 text-[var(--p-action)]" aria-hidden />
          <span>
            {connectSourceId === '__pick__'
              ? '点选第一个人物作为起点'
              : `起点：${charMap.get(connectSourceId)?.name ?? ''}，请点选目标人物`}
          </span>
          <button
            type="button"
            onClick={() => setConnectSourceId(null)}
            className="rounded px-1.5 py-0.5 text-[11px] text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            取消
          </button>
        </div>
      ) : null}

      {/* 连线编辑浮层 */}
      {activeEdge && edgePopoverStyle ? (
        <EdgeEditorPopover
          edge={activeEdge}
          fromName={charMap.get(activeEdge.from)?.name ?? '角色'}
          toName={charMap.get(activeEdge.to)?.name ?? '角色'}
          style={edgePopoverStyle}
          onClose={() => setActiveEdgeId(null)}
          onUpdate={(patch) =>
            updateCharacterGraph(
              (prev) => ({
                ...prev,
                edges: prev.edges.map((e) => (e.id === activeEdge.id ? { ...e, ...patch } : e)),
              }),
              true,
            )
          }
          onRequestDelete={() =>
            openConfirm({
              kind: 'delete-edge',
              edge: activeEdge,
              fromName: charMap.get(activeEdge.from)?.name ?? '角色',
              toName: charMap.get(activeEdge.to)?.name ?? '角色',
            })
          }
        />
      ) : null}

      {/* 右下角画布缩放控制 */}
      <div
        aria-label="画布缩放控制"
        className="mewse-graph-controls absolute bottom-3 right-3 z-20 flex items-center gap-1 rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[var(--card)] px-1.5 py-1 shadow-[var(--shadow-card)]"
      >
        <button
          type="button"
          title="缩小"
          aria-label="缩小"
          onClick={() => adjustZoom(-0.12)}
          className="flex size-6 items-center justify-center rounded text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          <Minus className="size-3.5" aria-hidden />
        </button>
        <span className="min-w-[40px] text-center text-[11.5px] text-[var(--muted)]">
          {Math.round(graph.view.scale * 100)}%
        </span>
        <button
          type="button"
          title="放大"
          aria-label="放大"
          onClick={() => adjustZoom(0.12)}
          className="flex size-6 items-center justify-center rounded text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          <Plus className="size-3.5" aria-hidden />
        </button>
        <span className="mx-0.5 h-3.5 w-px bg-[var(--line)]" aria-hidden />
        <button
          type="button"
          title="视图复位"
          aria-label="视图复位"
          onClick={resetView}
          className="flex size-6 items-center justify-center rounded text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          <RotateCcw className="size-3.5" aria-hidden />
        </button>
      </div>
    </div>
  );
}

function EdgeEditorPopover({
  edge,
  fromName,
  toName,
  style,
  onClose,
  onUpdate,
  onRequestDelete,
}: {
  edge: CharacterEdge;
  fromName: string;
  toName: string;
  style: { left: number; top: number };
  onClose: () => void;
  onUpdate: (patch: Partial<CharacterEdge>) => void;
  onRequestDelete: () => void;
}) {
  const [label, setLabel] = useState(edge.label);
  const [note, setNote] = useState(edge.note);

  useEffect(() => {
    setLabel(edge.label);
    setNote(edge.note);
  }, [edge.id, edge.label, edge.note]);

  const handleSave = () => {
    const trimmed = label.trim();
    if (!trimmed) {
      toast('请填写关系词', 'warning');
      return;
    }
    onUpdate({ label: trimmed, note: note.trim() });
    onClose();
  };

  return (
    <div
      style={style}
      onMouseDown={(e) => e.stopPropagation()}
      className="mewse-edge-popover mewse-popover-enter absolute z-30 w-[264px] space-y-2.5 rounded-[var(--r-md)] border border-[var(--line-strong)] bg-[var(--card)] p-3 text-[var(--ink)] shadow-[var(--shadow)]"
    >
      <div className="flex items-center justify-between gap-2 text-[12px] font-medium">
        <span className="truncate">
          {fromName} {edge.bidirectional ? '↔' : '→'} {toName}
        </span>
        <button
          type="button"
          aria-label="关闭"
          onClick={onClose}
          className="rounded p-0.5 text-[var(--muted)] hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>

      <input
        type="text"
        value={label}
        onChange={(e) => setLabel(e.target.value)}
        placeholder="关系词（必填，如 暗恋 / 室友）"
        autoComplete="off"
        onKeyDown={(e) => {
          if (e.key === 'Enter') handleSave();
        }}
        className="h-8 w-full rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--paper)] px-2.5 text-[12.5px] text-[var(--ink)] focus:border-[var(--p-action)] focus:outline-none"
      />

      <div className="grid grid-cols-2 gap-1.5">
        <button
          type="button"
          onClick={() => onUpdate({ bidirectional: false })}
          className={cn(
            'h-7 rounded-[var(--r-sm)] border text-[12px] transition-colors',
            !edge.bidirectional
              ? 'border-[var(--p-action)] bg-[var(--tag-bg)] font-medium text-[var(--tag-ink)]'
              : 'border-[var(--line)] text-[var(--muted)] hover:bg-[var(--hover)]',
          )}
        >
          单向 →
        </button>
        <button
          type="button"
          onClick={() => onUpdate({ bidirectional: true })}
          className={cn(
            'h-7 rounded-[var(--r-sm)] border text-[12px] transition-colors',
            edge.bidirectional
              ? 'border-[var(--p-action)] bg-[var(--tag-bg)] font-medium text-[var(--tag-ink)]'
              : 'border-[var(--line)] text-[var(--muted)] hover:bg-[var(--hover)]',
          )}
        >
          双向 ↔
        </button>
      </div>

      <input
        type="text"
        value={note}
        onChange={(e) => setNote(e.target.value)}
        placeholder="简短备注（选填）"
        autoComplete="off"
        className="h-8 w-full rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--paper)] px-2.5 text-[12px] text-[var(--ink)] focus:border-[var(--p-action)] focus:outline-none"
      />

      <div className="flex items-center justify-between pt-0.5">
        <button
          type="button"
          disabled={edge.bidirectional}
          onClick={() => onUpdate({ from: edge.to, to: edge.from })}
          className="inline-flex items-center gap-1 rounded-[var(--r-sm)] px-2 py-1 text-[11.5px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)] disabled:opacity-40"
        >
          <ArrowLeftRight className="size-3" aria-hidden />
          反转方向
        </button>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={onRequestDelete}
            className="inline-flex items-center gap-1 rounded-[var(--r-sm)] px-2 py-1 text-[11.5px] text-[var(--danger)] hover:bg-[var(--hover)]"
          >
            <Trash2 className="size-3" aria-hidden />
            删除
          </button>
          <button
            type="button"
            onClick={handleSave}
            className="rounded-[var(--r-sm)] bg-[var(--p-action)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--p-action-ink)]"
          >
            确定
          </button>
        </div>
      </div>
    </div>
  );
}
