import {
  AlertCircle,
  BookMarked,
  Compass,
  Maximize2,
  NotebookPen,
  PanelLeft,
  PanelRight,
  Sparkles,
} from 'lucide-react';
import type { CSSProperties } from 'react';

import { cn } from '@/lib/utils';
import type {
  AssistantTab,
  JournalTab,
  PanelId,
  StudioDockPreviewEvent,
  StudioTab,
} from '@/types/ipc';

const STUDIO_TAB_LABELS: Record<StudioTab, string> = {
  world: '世界书',
  character: '人物卡',
  plot: '大纲与时间线',
};

const JOURNAL_TAB_LABELS: Record<JournalTab, string> = {
  annotations: '批注',
  foreshadows: '伏笔',
  notes: '灵感',
  check: '体检',
};

const ASSISTANT_TAB_LABELS: Record<AssistantTab, string> = {
  pocket: '锦囊妙计',
  dictionary: '描法词典',
  semantic: '织意寻词',
};

const PANEL_META: Record<PanelId, { label: string; icon: typeof Compass }> = {
  studio: { label: '设定', icon: Compass },
  journal: { label: '手账', icon: NotebookPen },
  assistant: { label: '锦囊', icon: BookMarked },
  muse: { label: '问问缪斯', icon: Sparkles },
};

/**
 * 主窗口写作舞台内的停靠热区预览蒙层（设定台 / 手账 / 锦囊三面板共用）：
 * 拖拽面板进入左右边缘或顶部中央时亮起对应半透明预览框与居中提示胶囊；
 * 若当前舞台已处于停靠分屏态，优先按左右栏实测宽度精准贴齐分隔线，避免留白空隙。
 */
export function StudioDockOverlay({
  preview,
  dockWidthPct,
  paneWidths,
}: {
  preview: StudioDockPreviewEvent | null;
  dockWidthPct: number;
  paneWidths?: { leftPx: number; rightPx: number } | null;
}) {
  if (!preview?.zone) return null;

  const isTop = preview.zone === 'top';
  const isLeft = preview.zone === 'left';

  let dockStyle: CSSProperties | undefined;
  if (!isTop) {
    if (paneWidths) {
      const targetPx = isLeft ? paneWidths.leftPx : paneWidths.rightPx;
      const widthPx = Math.max(120, Math.round(targetPx) - 10);
      dockStyle = isLeft ? { left: 6, width: widthPx } : { right: 6, width: widthPx };
    } else {
      const targetWidth = `calc(max(320px, min(calc(100% - 300px), ${dockWidthPct}%)) - 12px)`;
      dockStyle = isLeft ? { left: 6, width: targetWidth } : { right: 6, width: targetWidth };
    }
  }

  const label = preview.blocked
    ? (preview.reason ?? '窗口较窄，无法停靠分屏')
    : isLeft
      ? '停靠至左侧'
      : preview.zone === 'right'
        ? '停靠至右侧'
        : '独占主画布';

  const Icon = preview.blocked
    ? AlertCircle
    : isLeft
      ? PanelLeft
      : preview.zone === 'right'
        ? PanelRight
        : Maximize2;

  return (
    <div
      aria-live="polite"
      data-dock-preview={preview.zone}
      data-dock-blocked={preview.blocked ? 'true' : 'false'}
      className="pointer-events-none absolute inset-0 z-[45]"
    >
      <div
        style={dockStyle}
        className={cn(
          'absolute flex items-center justify-center rounded-[var(--r-lg)]',
          preview.blocked ? 'mewse-dock-preview-blocked' : 'mewse-dock-preview',
          isTop ? 'inset-2' : 'inset-y-2',
        )}
      >
        <div
          className={cn(
            'mewse-dock-pill flex items-center gap-2 rounded-full px-3.5 py-1.5 text-[12.5px] font-medium',
            preview.blocked && 'text-[var(--sync-warn)]',
          )}
        >
          <Icon className="size-3.5 shrink-0" aria-hidden />
          <span>{label}</span>
        </div>
      </div>
    </div>
  );
}

/** 从停靠/独占态或顶栏入口拖出面板时跟随鼠标指针的轻量提示浮卡。 */
export function PanelDragGhost({
  panelId,
  x,
  y,
  tabLabel,
}: {
  panelId: PanelId;
  x: number;
  y: number;
  tabLabel: string;
}) {
  const meta = PANEL_META[panelId];
  const Icon = meta.icon;
  return (
    <div
      aria-hidden
      style={{ left: x + 14, top: y + 14 }}
      className="mewse-dock-ghost pointer-events-none fixed z-50 flex items-center gap-2 rounded-[var(--r-md)] px-3 py-1.5 text-[12.5px] font-medium"
    >
      <Icon className="size-3.5 shrink-0 text-[var(--p-action)]" aria-hidden />
      <span>{meta.label}</span>
      <span className="text-[var(--muted)]">·</span>
      <span className="text-[var(--muted)]">{tabLabel}</span>
    </div>
  );
}

export function getPanelTabLabel(
  panelId: PanelId,
  tab: StudioTab | JournalTab | AssistantTab | 'chat',
): string {
  if (panelId === 'studio') return STUDIO_TAB_LABELS[tab as StudioTab] ?? '世界书';
  if (panelId === 'journal') return JOURNAL_TAB_LABELS[tab as JournalTab] ?? '批注';
  if (panelId === 'muse') return '对话';
  return ASSISTANT_TAB_LABELS[tab as AssistantTab] ?? '锦囊妙计';
}

export function StudioDragGhost({
  x,
  y,
  activeTab,
}: {
  x: number;
  y: number;
  activeTab: StudioTab;
}) {
  return (
    <PanelDragGhost
      panelId="studio"
      x={x}
      y={y}
      tabLabel={STUDIO_TAB_LABELS[activeTab]}
    />
  );
}
