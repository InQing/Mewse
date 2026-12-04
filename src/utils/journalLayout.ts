/**
 * 右侧抽屉（手账 / 写作辅助）与工作台空间共生布局计算（V2-S2-FR-2.2 / V2-S3-FR-1.2）。
 *
 * 原则：
 * - 展开右侧抽屉时优先自动折叠左侧目录树腾出横向空间（主写作区宽度 < 420px 时）；
 * - 若折叠目录后主写作区仍低于可读最小宽度保护阈值（340px，或双栏对照单栏 < 300px），
 *   则给出友好提示并阻止继续挤压画布。
 */

export const JOURNAL_MIN_WIDTH = 280;
export const JOURNAL_MAX_WIDTH = 480;
export const JOURNAL_DEFAULT_WIDTH = 348;

export const ASSISTANT_MIN_WIDTH = 320;
export const ASSISTANT_MAX_WIDTH = 560;
export const ASSISTANT_DEFAULT_WIDTH = 380;

export const SIDEBAR_WIDTH = 248;
export const SIDEBAR_COLLAPSED_WIDTH = 44;

export const EDITOR_AUTO_COLLAPSE_THRESHOLD = 420;
export const EDITOR_HARD_MIN_WIDTH = 340;
export const SPLIT_PANE_MIN_WIDTH = 300;

export interface JournalSpaceInput {
  viewportWidth: number;
  sidebarCollapsed: boolean;
  journalWidth: number;
  studioDocked: boolean;
  studioDockWidthPct: number;
  splitOpen: boolean;
  drawerLabel?: string;
  minWidth?: number;
  maxWidth?: number;
}

export interface JournalSpaceEvaluation {
  autoCollapseSidebar: boolean;
  blocked: boolean;
  editorWidth: number;
  reason?: string;
}

function computeEditorWidth(
  viewportWidth: number,
  sidebarCollapsed: boolean,
  journalWidth: number,
  studioDocked: boolean,
  studioDockWidthPct: number,
  minWidth: number,
  maxWidth: number,
): number {
  const sidebarW = sidebarCollapsed ? SIDEBAR_COLLAPSED_WIDTH : SIDEBAR_WIDTH;
  const journalTotalW = Math.max(minWidth, Math.min(maxWidth, journalWidth)) + 9;
  const stageW = viewportWidth - sidebarW - journalTotalW;
  return studioDocked ? stageW * (1 - studioDockWidthPct / 100) : stageW;
}

export function evaluateJournalSpace(input: JournalSpaceInput): JournalSpaceEvaluation {
  const {
    viewportWidth,
    sidebarCollapsed,
    journalWidth,
    studioDocked,
    studioDockWidthPct,
    splitOpen,
    drawerLabel = '手账',
    minWidth = JOURNAL_MIN_WIDTH,
    maxWidth = JOURNAL_MAX_WIDTH,
  } = input;

  let nextCollapsed = sidebarCollapsed;
  let autoCollapseSidebar = false;
  let editorWidth = computeEditorWidth(
    viewportWidth,
    nextCollapsed,
    journalWidth,
    studioDocked,
    studioDockWidthPct,
    minWidth,
    maxWidth,
  );

  if (!nextCollapsed && editorWidth < EDITOR_AUTO_COLLAPSE_THRESHOLD) {
    nextCollapsed = true;
    autoCollapseSidebar = true;
    editorWidth = computeEditorWidth(
      viewportWidth,
      true,
      journalWidth,
      studioDocked,
      studioDockWidthPct,
      minWidth,
      maxWidth,
    );
  }

  const effectiveSplit = splitOpen && !studioDocked;
  const requiredMin = effectiveSplit ? SPLIT_PANE_MIN_WIDTH * 2 : EDITOR_HARD_MIN_WIDTH;

  if (editorWidth < requiredMin) {
    return {
      autoCollapseSidebar,
      blocked: true,
      editorWidth,
      reason: studioDocked
        ? `窗口较窄，先将设定台切为悬浮窗或拓宽窗口后再展开${drawerLabel}`
        : effectiveSplit
          ? `双栏对照下窗口较窄，先收起双栏或拓宽窗口后再展开${drawerLabel}`
          : `窗口过窄，无法继续展开${drawerLabel}，请拓宽窗口后重试`,
    };
  }

  return {
    autoCollapseSidebar,
    blocked: false,
    editorWidth,
  };
}
