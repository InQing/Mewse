/**
 * 写作会话的纯函数工具（M4）：行号换算、摘要生成、Diff 分段渲染辅助。
 *
 * 这里只放**无副作用**的纯逻辑，便于 Vitest 直接覆盖；
 * 与编辑器/磁盘交互的部分分别位于 `extensions/` 与 `services/`。
 */

/**
 * 把纯文本按行切分，同时给出每行在全文中的 UTF-16 起始偏移。
 *
 * 与后端 `snapshot::diff` 的“按 `\n` 切行”口径保持一致：
 * 空文本返回空数组（而不是一个空行），结尾换行不产生额外空行。
 */
export function splitLinesWithOffsets(text: string): { lines: string[]; offsets: number[] } {
  if (text.length === 0) return { lines: [], offsets: [] };
  const normalized = text.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  const offsets: number[] = [];
  let cursor = 0;
  for (const line of lines) {
    offsets.push(cursor);
    cursor += line.length + 1;
  }
  return { lines, offsets };
}

/** 统计文本行数（与编辑器段落数同口径）。 */
export function countLines(text: string): number {
  return splitLinesWithOffsets(text).lines.length;
}

/** 依据后端 Diff 摘要生成一句无歧义的说明文案。 */
export function describeDiffSummary(summary: {
  addedLines: number;
  removedLines: number;
}): string {
  if (summary.addedLines === 0 && summary.removedLines === 0) return '与当前正文一致';
  const parts: string[] = [];
  if (summary.addedLines > 0) parts.push(`新增 ${summary.addedLines} 行`);
  if (summary.removedLines > 0) parts.push(`删除 ${summary.removedLines} 行`);
  return parts.join(' · ');
}

/**
 * 相对时间文案（快照抽屉使用）。
 *
 * 只精确到“刚刚 / N 分钟前 / 今天 HH:mm / 昨天 HH:mm / YYYY-MM-DD HH:mm”，
 * 避免出现“3 天前”这类无法对应到具体时刻的模糊表述。
 */
export function describeSnapshotTime(createdAt: number, now: number = Date.now()): string {
  const date = new Date(createdAt);
  const nowDate = new Date(now);
  const pad = (value: number) => String(value).padStart(2, '0');
  const time = `${pad(date.getHours())}:${pad(date.getMinutes())}`;
  const sameDay =
    date.getFullYear() === nowDate.getFullYear() &&
    date.getMonth() === nowDate.getMonth() &&
    date.getDate() === nowDate.getDate();
  if (sameDay) {
    const diffMinutes = Math.floor((now - createdAt) / 60_000);
    if (diffMinutes < 1) return '刚刚';
    if (diffMinutes < 60) return `${diffMinutes} 分钟前`;
    return `今天 ${time}`;
  }
  const yesterday = new Date(now - 86_400_000);
  if (
    date.getFullYear() === yesterday.getFullYear() &&
    date.getMonth() === yesterday.getMonth() &&
    date.getDate() === yesterday.getDate()
  ) {
    return `昨天 ${time}`;
  }
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${time}`;
}

/** 把横轴比例钳制在允许区间内（双栏分隔线拖拽与持久化共用）。 */
export function clampSplitRatio(ratio: number, min = 0.2, max = 0.8): number {
  if (!Number.isFinite(ratio)) return 0.46;
  return Math.min(max, Math.max(min, ratio));
}

/** 单栏正文可接受的最小版心（低于此值正文会明显挤压、频繁折行）。 */
export const MIN_PANE_TEXT_WIDTH = 320;

/**
 * 双栏最小可用宽度守卫。
 *
 * 两栏并不总能各拿到完整版心（默认 680px）——那样 1440 宽的窗口都开不了分屏，
 * 与实际可用性不符。因此按「每栏正文实际可用宽度」判定：
 * 版心会被 `maxWidth: var(--measure)` 自动收窄，只要每栏仍能保留
 * [`MIN_PANE_TEXT_WIDTH`] 以上的正文宽度即可，窄于该值才明确拒绝并提示。
 *
 * 结构开销：每栏左右内边距、中间分隔线、左侧目录（折叠后仍占 44px）。
 */
export function splitMinWidth(measureWidth: number, options: { sidebarVisible: boolean }): number {
  const panePadding = 40 * 2; // 每栏 `px-5`（窄屏 `px-7` 时更大，此处取下限）
  const divider = 9;
  const sidebar = options.sidebarVisible ? 248 : 44;
  // 版心越大，两栏越难并排：每栏可取「版心的一半」与最小可读宽度的较大者。
  const perPane = Math.max(MIN_PANE_TEXT_WIDTH, Math.round(measureWidth / 2));
  return Math.ceil(perPane * 2 + panePadding * 2 + divider + sidebar);
}

/** 判断当前可用宽度是否允许开启双栏。 */
export function canEnableSplit(
  availableWidth: number,
  measureWidth: number,
  options: { sidebarVisible: boolean },
): boolean {
  return availableWidth >= splitMinWidth(measureWidth, options);
}
