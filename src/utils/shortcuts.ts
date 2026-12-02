/**
 * Windows / macOS 跨平台快捷键展示与按键判定工具（需求 NFR-3、功能设计 §7.1）。
 */

export type ShortcutAction =
  | 'save'
  | 'undo'
  | 'redo'
  | 'find'
  | 'replace'
  | 'globalSearch'
  | 'split'
  | 'focus'
  | 'studio'
  | 'journal';

/** 判断当前宿主是否为 macOS（含测试注入平台覆盖）。 */
export function isMacPlatform(platformOverride?: string): boolean {
  const raw =
    platformOverride ??
    (typeof navigator !== 'undefined' ? `${navigator.platform} ${navigator.userAgent}` : '');
  return /mac/i.test(raw);
}

/** 按操作系统返回统一的快捷键提示文本，供按钮 `title` 与无障碍说明复用。 */
export function formatShortcut(action: ShortcutAction, isMac: boolean = isMacPlatform()): string {
  switch (action) {
    case 'save':
      return isMac ? '⌘S' : 'Ctrl + S';
    case 'undo':
      return isMac ? '⌘Z' : 'Ctrl + Z';
    case 'redo':
      return isMac ? '⌘⇧Z' : 'Ctrl + Y';
    case 'find':
      return isMac ? '⌘F' : 'Ctrl + F';
    case 'replace':
      return isMac ? '⌘⌥F' : 'Ctrl + H';
    case 'globalSearch':
      return isMac ? '⌘⇧F' : 'Ctrl + Shift + F';
    case 'split':
      return isMac ? '⌘\\' : 'Ctrl + \\';
    case 'focus':
      return isMac ? '⌃⌘F / F11' : 'F11';
    case 'studio':
      return isMac ? '⌘⇧D' : 'Ctrl + Shift + D';
    case 'journal':
      return isMac ? '⌘⇧J' : 'Ctrl + Shift + J';
  }
}

/** 判断键盘事件是否命中设定台开关快捷键（`Ctrl/Cmd + Shift + D`）。 */
export function isStudioShortcut(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): boolean {
  return (
    (event.ctrlKey || event.metaKey) &&
    event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === 'd'
  );
}

/** 判断键盘事件是否命中手账开关快捷键（`Ctrl/Cmd + Shift + J`）。 */
export function isJournalShortcut(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): boolean {
  return (
    (event.ctrlKey || event.metaKey) &&
    event.shiftKey &&
    !event.altKey &&
    event.key.toLowerCase() === 'j'
  );
}

/** 判断键盘事件是否命中专注模式切换快捷键（`F11` 或 macOS `Ctrl + Cmd + F`）。 */
export function isFocusModeShortcut(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): boolean {
  if (event.key === 'F11') return true;
  return event.ctrlKey && event.metaKey && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'f';
}

/** 判断键盘事件是否命中替换快捷（`Ctrl/Cmd + H` 或 macOS `Cmd + Option + F`）。 */
export function isReplaceShortcut(event: {
  key: string;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
}): boolean {
  const key = event.key.toLowerCase();
  if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && key === 'h') {
    return true;
  }
  return event.metaKey && event.altKey && !event.shiftKey && key === 'f';
}
