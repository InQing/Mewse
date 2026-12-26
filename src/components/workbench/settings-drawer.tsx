import { ChevronRight, RotateCcw, X } from 'lucide-react';
import { useEffect } from 'react';

import { Button } from '@/components/ui/button';
import { Segmented } from '@/components/ui/segmented';
import { DrawerSection, DrawerSwitchRow } from '@/components/workbench/drawer-section';
import {
  DEFAULT_PUBLISH_PRESET,
  DEFAULT_TYPOGRAPHY,
  useSettingsStore,
  useUiStore,
} from '@/stores';
import { useJournalStore } from '@/stores/journal';
import { useLlmStore } from '@/stores/llm';
import { useStudioStore } from '@/stores/studio';

const DIVIDER_OPTIONS = [
  { value: '———', label: '———' },
  { value: '***', label: '***' },
  { value: '空行', label: '空行' },
];

/**
 * 工作台全局设置抽屉（右侧滑出）。
 *
 * 归类收纳：
 * - 锦囊：打字机居中滚动、词条识别；
 * - 发布预设：段首缩进、段落空行、章节标题与场景分割线样式。
 */
export function SettingsDrawer() {
  const drawer = useUiStore((state) => state.drawer);
  const setDrawer = useUiStore((state) => state.setDrawer);
  const openModal = useUiStore((state) => state.openModal);
  const typewriterScroll = useSettingsStore((state) => state.typography.typewriterScroll);
  const updateTypography = useSettingsStore((state) => state.updateTypography);
  const publishPreset = useSettingsStore((state) => state.publishPreset);
  const updatePublishPreset = useSettingsStore((state) => state.updatePublishPreset);
  const mascotVisible = useSettingsStore((state) => state.mascotPrefs.visible);
  const updateMascotPrefs = useSettingsStore((state) => state.updateMascotPrefs);
  const entityHighlight = useStudioStore((state) => state.prefs.entityHighlight);
  const toggleEntityHighlight = useStudioStore((state) => state.toggleEntityHighlight);
  const showAnnotations = useJournalStore((state) => state.prefs.showAnnotations);
  const setShowAnnotations = useJournalStore((state) => state.setShowAnnotations);
  const showForeshadows = useJournalStore((state) => state.prefs.showForeshadows);
  const setShowForeshadows = useJournalStore((state) => state.setShowForeshadows);
  const llmLoaded = useLlmStore((state) => state.loaded);
  const llmConfig = useLlmStore((state) => state.config);
  const loadLlmConfig = useLlmStore((state) => state.loadConfig);

  const open = drawer === 'settings';

  useEffect(() => {
    if (open && !llmLoaded) {
      void loadLlmConfig();
    }
  }, [open, llmLoaded, loadLlmConfig]);

  if (!open) return null;

  const defaultModelName = llmConfig?.defaultProfileId
    ? llmConfig.profiles.find((p) => p.id === llmConfig.defaultProfileId)?.name ?? '已配置'
    : '未配置';

  const handleReset = () => {
    updateTypography({ typewriterScroll: DEFAULT_TYPOGRAPHY.typewriterScroll });
    if (!mascotVisible) {
      updateMascotPrefs({ visible: true }, true);
    }
    if (!entityHighlight) {
      toggleEntityHighlight();
    }
    if (!showAnnotations) {
      setShowAnnotations(true);
    }
    if (!showForeshadows) {
      setShowForeshadows(true);
    }
    updatePublishPreset({ ...DEFAULT_PUBLISH_PRESET });
  };

  return (
    <>
      <div
        className="mewse-drawer-backdrop fixed inset-0 z-40"
        role="presentation"
        onClick={() => setDrawer('none')}
      />
      <aside
        aria-label="设置"
        className="mewse-drawer-enter fixed inset-y-0 right-0 z-50 flex w-[min(380px,calc(100vw-48px))] flex-col border-l border-[var(--line)] bg-[var(--card)] shadow-[var(--shadow)]"
      >
        <header className="flex h-14 shrink-0 items-center justify-between border-b border-[var(--line)] px-6">
          <h2 className="m-0 font-serif text-[18px] font-medium text-[var(--ink)]">设置</h2>
          <button
            type="button"
            onClick={() => setDrawer('none')}
            aria-label="关闭设置"
            className="flex size-8 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <X className="size-4" aria-hidden />
          </button>
        </header>

        <div className="min-h-0 flex-1 space-y-5 overflow-y-auto px-5 py-5">
          <DrawerSection title="锦囊" contentClassName="divide-y divide-[var(--line)] py-0.5">
            <DrawerSwitchRow
              label="打字机居中滚动"
              checked={typewriterScroll}
              onToggle={() => updateTypography({ typewriterScroll: !typewriterScroll })}
            />

            <DrawerSwitchRow
              label="词条识别"
              checked={entityHighlight}
              onToggle={toggleEntityHighlight}
            />

            <DrawerSwitchRow
              label="正文显示批注标记"
              checked={showAnnotations}
              onToggle={() => setShowAnnotations(!showAnnotations)}
            />

            <DrawerSwitchRow
              label="正文显示伏笔标记"
              checked={showForeshadows}
              onToggle={() => setShowForeshadows(!showForeshadows)}
            />
          </DrawerSection>

          <DrawerSection title="AI 助手" contentClassName="divide-y divide-[var(--line)] py-0.5">
            <DrawerSwitchRow
              label="显示魔法小黑猫 Mewse"
              checked={mascotVisible}
              onToggle={() => updateMascotPrefs({ visible: !mascotVisible }, true)}
            />

            <button
              type="button"
              onClick={() => {
                setDrawer('none');
                openModal({ type: 'llm-settings' });
              }}
              className="flex min-h-10 w-full items-center justify-between gap-2 text-left text-[13px] text-[var(--ink)] transition-colors hover:text-[var(--p-action)]"
            >
              <span>AI 模型设置</span>
              <span className="flex items-center gap-1 text-[12px] text-[var(--muted)]">
                <span className="max-w-[140px] truncate">{defaultModelName}</span>
                <ChevronRight className="size-3.5 shrink-0" aria-hidden />
              </span>
            </button>
          </DrawerSection>

          <DrawerSection title="发布预设">
            <div className="space-y-1">
              <label className="flex min-h-8 cursor-pointer items-center gap-2.5 text-[13px] text-[var(--ink)]">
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

              <label className="flex min-h-8 cursor-pointer items-center gap-2.5 text-[13px] text-[var(--ink)]">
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

              <label className="flex min-h-8 cursor-pointer items-center gap-2.5 text-[13px] text-[var(--ink)]">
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

            <div className="mt-3.5 border-t border-[var(--line)] pt-3.5">
              <span className="mb-2 block text-[12.5px] text-[var(--ink)]">场景分割线样式</span>
              <Segmented
                aria-label="场景分割线样式"
                value={publishPreset.dividerStyle}
                options={DIVIDER_OPTIONS}
                onChange={(value) => updatePublishPreset({ dividerStyle: value })}
              />
            </div>
          </DrawerSection>
        </div>

        <footer className="flex shrink-0 items-center justify-between border-t border-[var(--line)] px-6 py-4">
          <Button variant="ghost" size="sm" onClick={handleReset}>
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
