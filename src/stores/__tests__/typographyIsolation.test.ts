// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { applyTypographyToDom, DEFAULT_TYPOGRAPHY } from '@/stores';

describe('界面字体与正文字体分离', () => {
  it('切换正文字体只更新 --editor-font，绝不污染界面衬线变量 --font-serif', () => {
    document.documentElement.style.setProperty(
      '--font-serif',
      "'Noto Serif CJK SC', serif",
    );

    applyTypographyToDom({
      ...DEFAULT_TYPOGRAPHY,
      fontFamily: 'system:DemoArtFont',
      customFontName: 'DemoArtFont',
      paragraphGap: 0.3,
    });

    expect(document.documentElement.style.getPropertyValue('--editor-font')).toBe(
      "'DemoArtFont', serif",
    );
    expect(document.documentElement.style.getPropertyValue('--font-serif')).toBe(
      "'Noto Serif CJK SC', serif",
    );
    expect(document.documentElement.style.getPropertyValue('--para-gap')).toBe('0.3em');
  });
});
