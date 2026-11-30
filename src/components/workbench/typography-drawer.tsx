import { Check, ChevronDown, RotateCcw, X } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { DEFAULT_TYPOGRAPHY, useSettingsStore, useUiStore } from '@/stores';

/**
 * 正文排版抽屉（需求 FR-5.1 ~ FR-5.2、UI 设计 §5.6）。
 *
 * - 支持调用 Rust 枚举的本地系统已安装字体与预设文学字体；
 * - 实时调节字号（14–24px）、行高（1.6–2.2）、段距（0.3–1.8em）、版心（520–820px）；
 * - 段首自动缩进、对话高亮与打字机居中滚动开关，纯视觉作用于画布，绝不污染底层 `.txt`；
 * - 打字机滚动在输入法组字（IME composition）期间自动让行，避免候选框闪烁。
 */
export function TypographyDrawer() {
  const drawer = useUiStore((state) => state.drawer);
  const setDrawer = useUiStore((state) => state.setDrawer);
  const typography = useSettingsStore((state) => state.typography);
  const systemFonts = useSettingsStore((state) => state.systemFonts);
  const loadSystemFonts = useSettingsStore((state) => state.loadSystemFonts);
  const updateTypography = useSettingsStore((state) => state.updateTypography);

  const [fontPickerOpen, setFontPickerOpen] = useState(false);
  const [fontFilter, setFontFilter] = useState('');

  const open = drawer === 'typography';

  useEffect(() => {
    if (open) {
      void loadSystemFonts();
    } else {
      setFontPickerOpen(false);
      setFontFilter('');
    }
  }, [open, loadSystemFonts]);

  const currentFontLabel = useMemo(() => {
    const matched = systemFonts.find((f) => f.id === typography.fontFamily);
    if (matched) return matched.displayName;
    if (typography.customFontName) return typography.customFontName;
    const labels: Record<string, string> = {
      'serif-noto': '思源宋体（衬线默认）',
      sans: '系统黑体',
      kai: '楷体',
      fangsong: '仿宋',
    };
    return labels[typography.fontFamily] ?? typography.fontFamily;
  }, [systemFonts, typography.fontFamily, typography.customFontName]);

  const filteredFonts = useMemo(() => {
    const q = fontFilter.trim().toLowerCase();
    if (!q) return systemFonts;
    return systemFonts.filter(
      (f) =>
        f.displayName.toLowerCase().includes(q) || f.id.toLowerCase().includes(q),
    );
  }, [systemFonts, fontFilter]);

  if (!open) return null;

  return (
    <>
      <div
        className="mewse-drawer-backdrop fixed inset-0 z-40"
        role="presentation"
        onClick={() => setDrawer('none')}
      />
      <aside
        aria-label="正文排版"
        className="mewse-drawer-enter fixed inset-y-0 right-0 z-50 flex w-[min(380px,calc(100vw-48px))] flex-col border-l border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow)]"
      >
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--line)] px-6">
          <h2 className="m-0 font-serif text-[18px] font-medium text-[var(--ink)]">正文排版</h2>
          <button
            type="button"
            onClick={() => setDrawer('none')}
            aria-label="关闭正文排版"
            className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <X className="size-4" aria-hidden />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-6">
          <section className="border-b border-[var(--line)] py-5">
            <h3 className="mb-4 text-[13px] font-medium text-[var(--ink)]">画布与字体</h3>

            <div className="relative">
              <span className="mb-2 block text-[12px] text-[var(--muted)]">正文字体</span>
              <button
                type="button"
                aria-expanded={fontPickerOpen}
                aria-label="选择正文字体"
                onClick={() => setFontPickerOpen((prev) => !prev)}
                className="flex h-10 w-full items-center justify-between gap-2 rounded-md border border-[var(--line-strong)] bg-[var(--card)] px-3 text-left text-[13px] text-[var(--ink)] transition-colors hover:bg-[var(--hover)]"
              >
                <span className="truncate">{currentFontLabel}</span>
                <ChevronDown
                  className={cn(
                    'size-4 shrink-0 text-[var(--muted)] transition-transform',
                    fontPickerOpen && 'rotate-180',
                  )}
                  aria-hidden
                />
              </button>

              {fontPickerOpen && (
                <div className="mt-1.5 rounded-lg border border-[var(--line)] bg-[var(--card)] p-2 shadow-[var(--shadow)]">
                  <input
                    value={fontFilter}
                    onChange={(event) => setFontFilter(event.target.value)}
                    placeholder="筛选系统字体…"
                    aria-label="筛选系统字体"
                    autoComplete="off"
                    className="mb-2 h-8 w-full rounded border border-[var(--line)] bg-[var(--sidebar)] px-2.5 text-[12px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:border-[var(--p-action)] focus:outline-none"
                  />
                  <div className="max-h-52 overflow-y-auto pr-0.5">
                    {filteredFonts.length === 0 ? (
                      <p className="py-4 text-center text-[12px] text-[var(--muted)]">
                        未找到匹配字体
                      </p>
                    ) : (
                      filteredFonts.map((font) => {
                        const selected = font.id === typography.fontFamily;
                        return (
                          <button
                            key={font.id}
                            type="button"
                            onClick={() => {
                              updateTypography({
                                fontFamily: font.id,
                                customFontName:
                                  font.category === 'system' ? font.displayName : null,
                              });
                              setFontPickerOpen(false);
                            }}
                            className={cn(
                              'flex w-full items-center justify-between gap-2 rounded px-2.5 py-1.5 text-left text-[12.5px] transition-colors',
                              selected
                                ? 'bg-[var(--active)] font-medium text-[var(--ink)]'
                                : 'text-[var(--ink)] hover:bg-[var(--hover)]',
                            )}
                          >
                            <span
                              className="truncate"
                              style={{ fontFamily: font.cssFamily }}
                            >
                              {font.displayName}
                            </span>
                            {selected && (
                              <Check className="size-3.5 shrink-0 text-[var(--p-action)]" aria-hidden />
                            )}
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>

            <RangeRow
              id="typo-font-size"
              label="正文字号"
              valueText={`${typography.fontSize} px`}
              min={14}
              max={24}
              step={1}
              value={typography.fontSize}
              onChange={(val) => updateTypography({ fontSize: Math.round(val) })}
            />

            <RangeRow
              id="typo-line-height"
              label="正文行高"
              valueText={typography.lineHeight.toFixed(1)}
              min={1.6}
              max={2.2}
              step={0.1}
              value={typography.lineHeight}
              onChange={(val) =>
                updateTypography({ lineHeight: Math.round(val * 10) / 10 })
              }
            />

            <RangeRow
              id="typo-para-gap"
              label="段落间距"
              valueText={`${typography.paragraphGap.toFixed(2)} em`}
              min={0.3}
              max={1.8}
              step={0.05}
              value={typography.paragraphGap}
              onChange={(val) =>
                updateTypography({ paragraphGap: Math.round(val * 100) / 100 })
              }
            />

            <RangeRow
              id="typo-measure"
              label="版心宽度"
              valueText={`${typography.measureWidth} px`}
              min={520}
              max={820}
              step={20}
              value={typography.measureWidth}
              onChange={(val) => updateTypography({ measureWidth: Math.round(val) })}
            />
          </section>

          <SwitchRow
            label="段首自动缩进"
            checked={typography.autoIndent}
            onToggle={() => updateTypography({ autoIndent: !typography.autoIndent })}
          />

          <SwitchRow
            label="对话文本高亮"
            checked={typography.dialogueHighlight}
            onToggle={() =>
              updateTypography({ dialogueHighlight: !typography.dialogueHighlight })
            }
          />

          <SwitchRow
            label="打字机居中滚动"
            checked={typography.typewriterScroll}
            onToggle={() =>
              updateTypography({ typewriterScroll: !typography.typewriterScroll })
            }
          />
        </div>

        <footer className="flex shrink-0 items-center justify-between border-t border-[var(--line)] px-6 py-4">
          <Button
            variant="ghost"
            size="sm"
            onClick={() => updateTypography({ ...DEFAULT_TYPOGRAPHY })}
          >
            <RotateCcw className="size-3.5" aria-hidden />
            恢复默认
          </Button>
          <Button variant="primary" size="sm" onClick={() => setDrawer('none')}>
            完成
          </Button>
        </footer>
      </aside>
    </>
  );
}

function RangeRow({
  id,
  label,
  valueText,
  min,
  max,
  step,
  value,
  onChange,
}: {
  id: string;
  label: string;
  valueText: string;
  min: number;
  max: number;
  step: number;
  value: number;
  onChange: (value: number) => void;
}) {
  const percent = max > min ? Math.max(0, Math.min(100, ((value - min) / (max - min)) * 100)) : 0;
  return (
    <div className="mt-5">
      <div className="mb-2 flex items-center justify-between text-[12px]">
        <label htmlFor={id} className="text-[var(--ink)]">
          {label}
        </label>
        <output htmlFor={id} className="font-mono text-[11px] text-[var(--muted)]">
          {valueText}
        </output>
      </div>
      <input
        id={id}
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        onChange={(event) => onChange(Number(event.target.value))}
        style={{ '--range-progress': `${percent}%` } as React.CSSProperties}
        className="mewse-range"
      />
    </div>
  );
}

function SwitchRow({
  label,
  checked,
  onToggle,
}: {
  label: string;
  checked: boolean;
  onToggle: () => void;
}) {
  return (
    <section className="flex items-center justify-between border-b border-[var(--line)] py-5">
      <span className="text-[13px] font-medium text-[var(--ink)]">{label}</span>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={onToggle}
        className={cn(
          'relative inline-flex h-6 w-10 shrink-0 items-center rounded-full p-0.5 transition-colors',
          checked ? 'bg-[var(--p-action)]' : 'bg-[var(--line-strong)]',
        )}
      >
        <span
          className={cn(
            'block size-5 rounded-full bg-[var(--card)] shadow-sm transition-transform',
            checked ? 'translate-x-4' : 'translate-x-0',
          )}
        />
      </button>
    </section>
  );
}
