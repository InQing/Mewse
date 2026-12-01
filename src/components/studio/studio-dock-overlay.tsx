import { AlertCircle, Compass, Maximize2, PanelLeft, PanelRight } from 'lucide-react';
import type { CSSProperties } from 'react';

import { cn } from '@/lib/utils';
import type { StudioDockPreviewEvent, StudioTab } from '@/types/ipc';

const TAB_LABELS: Record<StudioTab, string> = {
  world: '世界书',
  character: '人物卡',
  plot: '大纲与时间线',
};

/**
 * 主窗口写作舞台内的停靠热区预览蒙层：
 * 拖拽设定台进入左右边缘或顶部中央时亮起对应半透明预览框与居中提示胶囊；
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
      const targetWidth = `calc(max(340px, min(calc(100% - 320px), ${dockWidthPct}%)) - 12px)`;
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

/** 从停靠/独占态或顶栏入口拖出设定台时跟随鼠标指针的轻量提示浮卡。 */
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
    <div
      aria-hidden
      style={{ left: x + 14, top: y + 14 }}
      className="mewse-dock-ghost pointer-events-none fixed z-50 flex items-center gap-2 rounded-[var(--r-md)] px-3 py-1.5 text-[12.5px] font-medium"
    >
      <Compass className="size-3.5 shrink-0 text-[var(--p-action)]" aria-hidden />
      <span>设定台</span>
      <span className="text-[var(--muted)]">·</span>
      <span className="text-[var(--muted)]">{TAB_LABELS[activeTab]}</span>
    </div>
  );
}
