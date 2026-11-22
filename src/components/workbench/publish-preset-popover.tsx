import { SlidersHorizontal, X } from 'lucide-react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Segmented } from '@/components/ui/segmented';
import { useSettingsStore, useUiStore } from '@/stores';

const DIVIDER_OPTIONS = [
  { value: '———', label: '———' },
  { value: '***', label: '***' },
  { value: '空行', label: '空行' },
];

/**
 * 发布格式预设浮层（需求 FR-6.2、UI 设计 §5.6）。
 *
 * 独立管理 4 项全局配置，修改即自动持久化，同时控制【复制本章】与平台格式【导出本章】。
 */
export function PublishPresetPopover() {
  const popover = useUiStore((state) => state.popover);
  const setPopover = useUiStore((state) => state.setPopover);
  const publishPreset = useSettingsStore((state) => state.publishPreset);
  const updatePublishPreset = useSettingsStore((state) => state.updatePublishPreset);

  const open = popover === 'publish';

  return (
    <Popover
      open={open}
      onOpenChange={(next) => setPopover(next ? 'publish' : 'none')}
    >
      <PopoverTrigger asChild>
        <button
          type="button"
          title="发布格式预设"
          aria-label="发布格式预设"
          aria-expanded={open}
          className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)] data-[state=open]:bg-[var(--hover)] data-[state=open]:text-[var(--ink)]"
        >
          <SlidersHorizontal className="size-4" aria-hidden />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[310px] p-4">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="m-0 text-[15px] font-medium text-[var(--ink)]">发布预设</h2>
          <button
            type="button"
            onClick={() => setPopover('none')}
            aria-label="关闭发布预设"
            className="flex size-7 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>

        <div className="space-y-1.5">
          <label className="flex min-h-8 cursor-pointer items-center gap-2.5 text-[12.5px] text-[var(--ink)]">
            <input
              type="checkbox"
              checked={publishPreset.indentFullWidth}
              onChange={(event) =>
                updatePublishPreset({ indentFullWidth: event.target.checked })
              }
              className="size-3.5 accent-[var(--p-action)]"
            />
            <span>段首补齐两个全角空格</span>
          </label>

          <label className="flex min-h-8 cursor-pointer items-center gap-2.5 text-[12.5px] text-[var(--ink)]">
            <input
              type="checkbox"
              checked={publishPreset.blankLineBetweenParagraphs}
              onChange={(event) =>
                updatePublishPreset({ blankLineBetweenParagraphs: event.target.checked })
              }
              className="size-3.5 accent-[var(--p-action)]"
            />
            <span>段落之间保留一行空行</span>
          </label>

          <label className="flex min-h-8 cursor-pointer items-center gap-2.5 text-[12.5px] text-[var(--ink)]">
            <input
              type="checkbox"
              checked={publishPreset.prependTitle}
              onChange={(event) =>
                updatePublishPreset({ prependTitle: event.target.checked })
              }
              className="size-3.5 accent-[var(--p-action)]"
            />
            <span>首行附带章节标题</span>
          </label>
        </div>

        <div className="mt-4">
          <span className="mb-2 block text-[12px] text-[var(--muted)]">场景分割线样式</span>
          <Segmented
            aria-label="场景分割线样式"
            value={publishPreset.dividerStyle}
            options={DIVIDER_OPTIONS}
            onChange={(value) => updatePublishPreset({ dividerStyle: value })}
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}
