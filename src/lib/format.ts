/** 展示用格式化工具：字数、时间、路径缩写。 */

/** 千分位字数，如 `128,460`。 */
export function formatWordCount(count: number): string {
  return count.toLocaleString('zh-CN');
}

/** 书库总计字数，如 `128,460 字`。 */
export function formatWords(count: number): string {
  return `${formatWordCount(count)} 字`;
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

/**
 * 相对编辑时间：`刚刚编辑` / `12 分钟前编辑` / `今天 10:24 编辑` / `昨天编辑` / `8 月 12 日编辑`。
 */
export function formatEditedAt(timestamp: number, now: Date = new Date()): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '尚未编辑';
  const diff = now.getTime() - timestamp;
  if (diff < MINUTE) return '刚刚编辑';

  const then = new Date(timestamp);
  const dayDiff = Math.round((startOfDay(now) - startOfDay(then)) / DAY);

  if (dayDiff === 0) {
    if (diff < HOUR) return `${Math.floor(diff / MINUTE)} 分钟前编辑`;
    const hh = String(then.getHours()).padStart(2, '0');
    const mm = String(then.getMinutes()).padStart(2, '0');
    return `今天 ${hh}:${mm} 编辑`;
  }
  if (dayDiff === 1) return '昨天编辑';
  if (dayDiff < 7) return `${dayDiff} 天前编辑`;
  if (then.getFullYear() === now.getFullYear()) {
    return `${then.getMonth() + 1} 月 ${then.getDate()} 日编辑`;
  }
  return `${then.getFullYear()} 年 ${then.getMonth() + 1} 月 ${then.getDate()} 日编辑`;
}

/** 书名号包裹的作品名。 */
export function bookTitle(title: string): string {
  return `《${title}》`;
}

/**
 * 长路径缩写：保留盘符/根与末尾两级，中间以 `…` 折叠。
 * 例：`D:/Writing/MewseLibrary/雾港来信` → `D:/…/MewseLibrary/雾港来信`。
 */
export function shortenPath(path: string, maxSegments = 3): string {
  if (!path) return '';
  const normalized = path.replace(/\\/g, '/');
  const parts = normalized.split('/').filter(Boolean);
  if (parts.length <= maxSegments) return normalized;
  const head = normalized.startsWith('/') ? '' : parts[0];
  const tail = parts.slice(-(maxSegments - 1));
  return [head || '/', '…', ...tail].filter(Boolean).join('/').replace('//', '/');
}

/** 文件名安全化的即时预览（与 Rust 侧 `sanitize_title` 口径一致，仅用于输入提示）。 */
export function previewSafeName(raw: string): string {
  return raw
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+|\.+$/g, '');
}

/** 问候语：按当前时段给出「上午好 / 下午好 / 晚上好」。 */
export function greeting(now: Date = new Date()): string {
  const hour = now.getHours();
  if (hour < 6) return '夜深了';
  if (hour < 12) return '上午好';
  if (hour < 18) return '下午好';
  return '晚上好';
}
