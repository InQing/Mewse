import { describe, expect, it } from 'vitest';

import {
  formatShortcut,
  isFocusModeShortcut,
  isMacPlatform,
  isReplaceShortcut,
} from '@/utils/shortcuts';

describe('跨平台快捷键提示与按键匹配', () => {
  it('正确区分 Windows 与 macOS 平台标识', () => {
    expect(isMacPlatform('MacIntel')).toBe(true);
    expect(isMacPlatform('Win32')).toBe(false);
  });

  it('Windows 与 macOS 展示对应的修饰键文案', () => {
    expect(formatShortcut('save', false)).toBe('Ctrl + S');
    expect(formatShortcut('save', true)).toBe('⌘S');
    expect(formatShortcut('replace', false)).toBe('Ctrl + H');
    expect(formatShortcut('replace', true)).toBe('⌘⌥F');
    expect(formatShortcut('focus', false)).toBe('F11');
    expect(formatShortcut('focus', true)).toBe('⌃⌘F / F11');
  });

  it('同时支持 F11 与 macOS Ctrl+Cmd+F 触发专注模式', () => {
    expect(
      isFocusModeShortcut({
        key: 'F11',
        ctrlKey: false,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(true);
    expect(
      isFocusModeShortcut({
        key: 'f',
        ctrlKey: true,
        metaKey: true,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(true);
  });

  it('同时支持 Ctrl/Cmd+H 与 macOS Cmd+Option+F 触发查找替换', () => {
    expect(
      isReplaceShortcut({
        key: 'h',
        ctrlKey: true,
        metaKey: false,
        altKey: false,
        shiftKey: false,
      }),
    ).toBe(true);
    expect(
      isReplaceShortcut({
        key: 'f',
        ctrlKey: false,
        metaKey: true,
        altKey: true,
        shiftKey: false,
      }),
    ).toBe(true);
  });
});
