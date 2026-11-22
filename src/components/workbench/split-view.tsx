import { Columns2, PanelLeftOpen, Rows2 } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { EditorPane } from '@/components/workbench/editor-pane';
import type { SessionSyncPayload } from '@/editor/extensions/sessionSync';
import { cn } from '@/lib/utils';
import { useWorkbenchStore } from '@/stores/workbench';
import { clampSplitRatio } from '@/utils/writingSession';

/**
 * 双栏对照写作容器（需求 FR-5.4、功能设计 §5.2、UI 设计 §4.4）。
 *
 * - 左栏为主写区，右栏为对照区，各自拥有独立文档、标题、滚动与光标；
 * - 中间分隔线支持指针拖拽与键盘方向键微调，比例落到 `workspace_state.json`；
 * - 两栏是**同一文档**时，通过 ProseMirror `Step` 实时双向转发；
 *   接收侧若版本不一致则回退为整篇静默同步，绝不产生错位正文；
 * - 窄窗口守卫由上层 `workbench-page` 在开启前判定，此处只负责渲染。
 */
export function SplitView() {
  const tree = useWorkbenchStore((state) => state.tree);
  const activeDocId = useWorkbenchStore((state) => state.activeDocId);
  const referenceDocId = useWorkbenchStore((state) => state.referenceDocId);
  const splitRatio = useWorkbenchStore((state) => state.splitRatio);
  const setSplitRatio = useWorkbenchStore((state) => state.setSplitRatio);
  const caretPane = useWorkbenchStore((state) => state.caretPane);
  const setCaretPane = useWorkbenchStore((state) => state.setCaretPane);
  const persistBookViewState = useWorkbenchStore((state) => state.persistBookViewState);
  const setActiveDoc = useWorkbenchStore((state) => state.setActiveDoc);

  const containerRef = useRef<HTMLDivElement | null>(null);
  const [dragging, setDragging] = useState(false);

  const pairedSameDoc = Boolean(activeDocId && referenceDocId && activeDocId === referenceDocId);

  /** 两侧的“接收对端步骤”入口：由 `EditorPane` 挂载后写入。 */
  const mainReceiveRef = useRef<((payload: SessionSyncPayload) => boolean) | null>(null);
  const referenceReceiveRef = useRef<((payload: SessionSyncPayload) => boolean) | null>(null);

  /** 把一侧的步骤投递给另一侧；接收侧版本不一致时由它自行整篇兜底。 */
  const forwardMain = useCallback((payload: SessionSyncPayload) => {
    referenceReceiveRef.current?.(payload);
  }, []);
  const forwardReference = useCallback((payload: SessionSyncPayload) => {
    mainReceiveRef.current?.(payload);
  }, []);

  // 拖拽分隔线：指针位移映射为比例并钳制在 0.2–0.8。
  useEffect(() => {
    if (!dragging) return;
    const onMove = (event: MouseEvent) => {
      const container = containerRef.current;
      if (!container) return;
      const rect = container.getBoundingClientRect();
      if (rect.width <= 0) return;
      setSplitRatio(clampSplitRatio((event.clientX - rect.left) / rect.width));
    };
    const onUp = () => setDragging(false);
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
    document.body.style.cursor = 'col-resize';
    document.body.style.userSelect = 'none';
    return () => {
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      document.body.style.cursor = '';
      document.body.style.userSelect = '';
    };
  }, [dragging, setSplitRatio]);

  // 拖拽结束落盘一次，避免拖动过程中频繁写盘。
  const previousRatioRef = useRef(splitRatio);
  useEffect(() => {
    if (dragging) return;
    if (previousRatioRef.current !== splitRatio) {
      previousRatioRef.current = splitRatio;
      persistBookViewState();
    }
  }, [dragging, splitRatio, persistBookViewState]);

  const handleDividerKey = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 0.05 : 0.01;
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      setSplitRatio(splitRatio - step);
    } else if (event.key === 'ArrowRight') {
      event.preventDefault();
      setSplitRatio(splitRatio + step);
    } else if (event.key === 'Home') {
      event.preventDefault();
      setSplitRatio(0.2);
    } else if (event.key === 'End') {
      event.preventDefault();
      setSplitRatio(0.8);
    }
  };

  if (!tree || !activeDocId) {
    return (
      <div className="flex flex-1 items-center justify-center text-[13px] text-[var(--muted)]">
        正在打开章节…
      </div>
    );
  }

  const mainLabel = describeLocation(tree, activeDocId);
  const referenceLabel = referenceDocId ? describeLocation(tree, referenceDocId) : null;

  return (
    <div ref={containerRef} className="flex min-h-0 flex-1" data-split="on">
      <section
        className="flex min-w-0 flex-col"
        style={{ flexBasis: `${splitRatio * 100}%`, flexGrow: 0, flexShrink: 1 }}
        aria-label="主写栏"
        data-caret-pane={caretPane === 'main' ? 'true' : 'false'}
        onMouseDownCapture={() => setCaretPane('main')}
      >
        <SplitPaneHeader
          label={mainLabel.parentLabel}
          orderLabel={mainLabel.orderLabel}
          badge={pairedSameDoc ? '同文档' : null}
          side="left"
          isCaretPane={caretPane === 'main'}
        />
        <EditorPane
          docId={activeDocId}
          orderLabel={mainLabel.orderLabel}
          pane="main"
          pairedSameDoc={pairedSameDoc}
          forwardToPeer={forwardMain}
          receiveRef={mainReceiveRef}
        />
      </section>

      <div
        role="separator"
        aria-orientation="vertical"
        aria-label="调整双栏宽度（左右方向键微调）"
        aria-valuenow={Math.round(splitRatio * 100)}
        aria-valuemin={20}
        aria-valuemax={80}
        tabIndex={0}
        onMouseDown={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onKeyDown={handleDividerKey}
        onDoubleClick={() => setSplitRatio(0.5)}
        className={cn(
          'group relative flex w-[9px] shrink-0 cursor-col-resize items-center justify-center',
          'border-x border-[var(--line)] bg-[var(--topbar)] transition-colors',
          'hover:bg-[var(--hover)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-action)]',
          dragging && 'bg-[var(--active)]',
        )}
      >
        <span className="h-8 w-px bg-[var(--line-strong)]" aria-hidden />
      </div>

      <section
        className="flex min-w-0 flex-col"
        style={{ flexBasis: `${(1 - splitRatio) * 100}%`, flexGrow: 0, flexShrink: 1 }}
        aria-label="对照栏"
        data-caret-pane={caretPane === 'reference' ? 'true' : 'false'}
        onMouseDownCapture={() => setCaretPane('reference')}
      >
        <SplitPaneHeader
          label={referenceLabel?.parentLabel ?? '对照栏'}
          orderLabel={referenceLabel?.orderLabel ?? '未选择文档'}
          badge={pairedSameDoc ? '同文档' : null}
          side="right"
          isCaretPane={caretPane === 'reference'}
          onPairSameDoc={
            activeDocId
              ? () => {
                  void setActiveDoc(activeDocId, { pane: 'reference' });
                }
              : undefined
          }
          pairedSameDoc={pairedSameDoc}
          onClose={() => {
            useWorkbenchStore.getState().closeSplit();
          }}
          onSwitchDoc={async () => {
            // 对照栏默认切到“上一篇非当前文档”，避免弹出额外选择器打断写作。
            const candidate = pickSibling(tree, activeDocId, referenceDocId);
            if (candidate) await setActiveDoc(candidate, { pane: 'reference' });
          }}
        />
        {referenceDocId ? (
          <EditorPane
            docId={referenceDocId}
            orderLabel={referenceLabel?.orderLabel ?? '对照'}
            pane="reference"
            pairedSameDoc={pairedSameDoc}
            forwardToPeer={forwardReference}
            receiveRef={referenceReceiveRef}
            compact
          />
        ) : (
          <div className="flex flex-1 flex-col items-center justify-center gap-3 px-6 text-center">
            <Rows2 className="size-5 text-[var(--muted)]" aria-hidden />
            <p className="m-0 text-[13px] text-[var(--muted)]">对照栏还没有打开文档</p>
          </div>
        )}
      </section>
    </div>
  );
}

function SplitPaneHeader({
  label,
  orderLabel,
  badge,
  side,
  onClose,
  onSwitchDoc,
  onPairSameDoc,
  pairedSameDoc = false,
  isCaretPane = false,
}: {
  label: string;
  orderLabel: string;
  badge: string | null;
  side: 'left' | 'right';
  onClose?: () => void;
  onSwitchDoc?: () => void;
  /** 把对照栏切换为与主写栏同一篇文档（长章节“前文对照、后文续写”）。 */
  onPairSameDoc?: () => void;
  pairedSameDoc?: boolean;
  /** 该栏是「光标所在栏」：点击目录章节会替换本栏，故以柔和指示点标明。 */
  isCaretPane?: boolean;
}) {
  return (
    <div className="flex h-10 shrink-0 items-center justify-between gap-2 border-b border-[var(--line)] px-4 sm:px-5">
      <span className="flex min-w-0 items-center gap-1.5 text-[12px] text-[var(--muted)]">
        {isCaretPane ? (
          <span
            className="size-1.5 shrink-0 rounded-full bg-[var(--p-action)]"
            title="光标所在栏：点击目录章节会在此栏打开"
            aria-label="光标所在栏"
            aria-hidden
          />
        ) : null}
        {side === 'left' ? (
          <Columns2 className="size-3.5 shrink-0" aria-hidden />
        ) : (
          <PanelLeftOpen className="size-3.5 shrink-0" aria-hidden />
        )}
        <span className="truncate">{label}</span>
        <span className="shrink-0 opacity-50" aria-hidden>
          /
        </span>
        <span className="shrink-0">{orderLabel}</span>
        {badge ? (
          <span className="ml-1 shrink-0 rounded bg-[var(--tag-bg)] px-1.5 py-0.5 text-[10px] text-[var(--tag-ink)]">
            {badge}
          </span>
        ) : null}
      </span>
      {side === 'right' ? (
        <span className="flex shrink-0 items-center gap-1">
          {onPairSameDoc && !pairedSameDoc ? (
            <button
              type="button"
              onClick={onPairSameDoc}
              title="对照栏打开同一篇文档（内容实时同步，滚动位置独立）"
              aria-label="同篇对照"
              className="flex h-7 items-center rounded px-1.5 text-[11px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              同篇对照
            </button>
          ) : null}
          <button
            type="button"
            onClick={onSwitchDoc}
            title="对照上一篇"
            aria-label="切换对照文档"
            className="flex h-7 items-center rounded px-1.5 text-[11px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            换一篇
          </button>
          <button
            type="button"
            onClick={onClose}
            title="退出双栏（Ctrl + \\）"
            aria-label="退出双栏"
            className="flex h-7 items-center rounded px-1.5 text-[11px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            退出
          </button>
        </span>
      ) : null}
    </div>
  );
}

function describeLocation(tree: import('@/types/ipc').BookTree, docId: string) {
  const draft = tree.drafts.find((doc) => doc.docId === docId);
  if (draft) {
    return { parentLabel: '灵感与草稿箱', orderLabel: `草稿 ${String(draft.order).padStart(3, '0')}` };
  }
  for (const volume of tree.volumes) {
    const chapter = volume.chapters.find((doc) => doc.docId === docId);
    if (chapter) return { parentLabel: volume.title, orderLabel: `第 ${chapter.order} 章` };
  }
  return { parentLabel: '未知位置', orderLabel: '—' };
}

function pickSibling(
  tree: import('@/types/ipc').BookTree,
  activeDocId: string,
  currentReference: string | null,
): string | null {
  const flat = [
    ...tree.drafts.map((doc) => doc.docId),
    ...tree.volumes.flatMap((volume) => volume.chapters.map((chapter) => chapter.docId)),
  ];
  if (flat.length === 0) return null;
  const currentIndex = currentReference ? flat.indexOf(currentReference) : -1;
  const base = currentIndex >= 0 ? currentIndex : flat.indexOf(activeDocId);
  for (let step = 1; step < flat.length; step++) {
    const candidate = flat[(base - step + flat.length) % flat.length];
    if (candidate && candidate !== activeDocId) return candidate;
  }
  return flat.find((docId) => docId !== activeDocId) ?? null;
}
