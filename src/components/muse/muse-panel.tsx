import {
  ChevronDown,
  GripVertical,
  Pin,
  Send,
  Settings,
  Sparkles,
  Square,
  SquarePen,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { MewseMascot } from '@/components/mascot/mewse-mascot';
import { MuseMessageItem } from '@/components/muse/muse-message-item';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { dispatchPanelAction, isTauriRuntime } from '@/services/ipc';
import { useUiStore } from '@/stores';
import { EMPTY_LLM_PROFILES, useLlmStore } from '@/stores/llm';
import { useMuseStore } from '@/stores/muse';

/**
 * 「问问缪斯」统一三态对话面板（与设定台 / 手账 / 锦囊共享单槽位互斥与独立悬浮窗体系）。
 *
 * - 顶栏：握把 + 标题 + 模型快切 DropdownMenu + 新对话 + 置顶（仅悬浮态） + 关闭；
 * - 未配置模型态：居中轻量小黑猫 + 「配置模型」主按钮，零冗余解释文字；
 * - 对话流：思考过程独立可折叠、安全轻 Markdown、智能贴底滚动；
 * - 底部输入：防中文 IME 组字回车误发送，生成中切换为「停止」按钮。
 */
export function MusePanel({
  standalone = false,
  dragging = false,
  onHeaderPointerDown,
  onHeaderDoubleClick,
  onClose,
}: {
  standalone?: boolean;
  dragging?: boolean;
  onHeaderPointerDown?: (event: React.PointerEvent<HTMLElement>) => void;
  onHeaderDoubleClick?: () => void;
  onClose?: () => void;
}) {
  const prefs = useMuseStore((s) => s.prefs);
  const messages = useMuseStore((s) => s.messages);
  const isStreaming = useMuseStore((s) => s.isStreaming);
  const selectedProfileId = useMuseStore((s) => s.selectedProfileId);
  const setSelectedProfileId = useMuseStore((s) => s.setSelectedProfileId);
  const sendMessage = useMuseStore((s) => s.sendMessage);
  const stopGeneration = useMuseStore((s) => s.stopGeneration);
  const retryLastMessage = useMuseStore((s) => s.retryLastMessage);
  const clearConversation = useMuseStore((s) => s.clearConversation);
  const toggleMaximize = useMuseStore((s) => s.toggleMaximize);
  const togglePin = useMuseStore((s) => s.togglePin);
  const setOpen = useMuseStore((s) => s.setOpen);

  const config = useLlmStore((s) => s.config);
  const profiles = useLlmStore((s) => s.config?.profiles ?? EMPTY_LLM_PROFILES);
  const llmLoaded = useLlmStore((s) => s.loaded);
  const loadConfig = useLlmStore((s) => s.loadConfig);

  const openModal = useUiStore((s) => s.openModal);

  const [input, setInput] = useState('');
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const stickBottomRef = useRef(true);

  const isFloating = standalone || prefs.mode === 'floating';

  useEffect(() => {
    if (!llmLoaded) {
      void loadConfig();
    }
  }, [llmLoaded, loadConfig]);

  // 智能贴底：仅当用户本来靠近底部时跟随流式输出滚动，上翻阅读历史不打扰。
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !stickBottomRef.current) return;
    el.scrollTop = el.scrollHeight;
  }, [messages]);

  const activeProfile =
    (selectedProfileId ? profiles.find((p) => p.id === selectedProfileId) : null) ??
    (config?.defaultProfileId
      ? profiles.find((p) => p.id === config.defaultProfileId)
      : null) ??
    profiles[0] ??
    null;

  const hasModel = profiles.length > 0 && activeProfile !== null;

  const handleOpenSettings = () => {
    if (standalone && isTauriRuntime()) {
      void dispatchPanelAction({ type: 'open-llm-settings' }, true);
    } else {
      openModal({ type: 'llm-settings' });
    }
  };

  const handleSend = () => {
    if (!hasModel || isStreaming) return;
    const text = input.trim();
    if (!text) return;
    setInput('');
    stickBottomRef.current = true;
    if (textareaRef.current) {
      textareaRef.current.style.height = 'auto';
    }
    void sendMessage(text, activeProfile.id);
  };

  const handleTextareaChange = (value: string) => {
    setInput(value);
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  };

  let lastAssistantId: string | null = null;
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'assistant') {
      lastAssistantId = messages[i]!.id;
      break;
    }
  }

  return (
    <section
      aria-label="问问缪斯"
      data-muse-panel="true"
      data-muse-mode={standalone ? 'floating' : prefs.mode}
      className={cn(
        'flex h-full min-h-0 flex-1 flex-col overflow-hidden bg-[var(--paper)] text-[var(--ink)] transition-opacity duration-150',
        dragging && 'opacity-45',
      )}
    >
      <header
        data-panel-drag-handle="muse"
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          if ((e.target as HTMLElement).closest('button, input, textarea, [role="menuitem"]')) {
            return;
          }
          onHeaderPointerDown?.(e);
        }}
        onDoubleClick={(e) => {
          if ((e.target as HTMLElement).closest('button, input, textarea, [role="menuitem"]')) {
            return;
          }
          if (onHeaderDoubleClick) {
            onHeaderDoubleClick();
          } else if (!standalone) {
            void toggleMaximize();
          }
        }}
        className="group/muse-header flex h-11 shrink-0 cursor-grab select-none items-center justify-between gap-2 border-b border-[var(--line)] bg-[var(--topbar)] px-3 active:cursor-grabbing"
      >
        <div className="flex min-w-0 items-center gap-1.5 text-[13px] font-medium text-[var(--ink)]">
          <GripVertical
            className="size-3.5 shrink-0 text-[var(--muted)]/55 transition-colors group-hover/muse-header:text-[var(--muted)]"
            aria-hidden
          />
          <Sparkles className="size-4 shrink-0 text-[var(--p-action)]" aria-hidden />
          <span className="truncate">问问缪斯</span>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="flex h-7 max-w-[140px] items-center gap-1 rounded-md px-2 text-[11.5px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
                title={activeProfile ? `${activeProfile.name}（${activeProfile.model}）` : '选择模型'}
              >
                <span className="truncate">
                  {activeProfile ? activeProfile.name : '未配置'}
                </span>
                <ChevronDown className="size-3 shrink-0" aria-hidden />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="z-[60] min-w-[200px]" align="end">
              {profiles.map((p) => (
                <DropdownMenuRadioItem
                  key={p.id}
                  value={p.id}
                  checked={activeProfile?.id === p.id}
                  onSelect={() => setSelectedProfileId(p.id)}
                >
                  <span className="flex min-w-0 flex-col">
                    <span className="truncate text-[12.5px]">{p.name}</span>
                    <span className="truncate font-mono text-[10.5px] text-[var(--muted)]">
                      {p.model}
                    </span>
                  </span>
                </DropdownMenuRadioItem>
              ))}
              {profiles.length > 0 ? <DropdownMenuSeparator /> : null}
              <DropdownMenuItem onSelect={handleOpenSettings}>
                <Settings className="size-3.5 text-[var(--muted)]" aria-hidden />
                管理模型…
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>

          {messages.length > 0 ? (
            <button
              type="button"
              onClick={clearConversation}
              title="新对话"
              aria-label="新对话"
              className="flex size-7 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <SquarePen className="size-3.5" aria-hidden />
            </button>
          ) : null}

          {isFloating ? (
            <button
              type="button"
              onClick={() => void togglePin()}
              title={prefs.pinned ? '取消置顶' : '窗口置顶'}
              aria-label={prefs.pinned ? '取消置顶' : '窗口置顶'}
              aria-pressed={prefs.pinned}
              className={cn(
                'flex size-7 items-center justify-center rounded-md transition-colors hover:bg-[var(--hover)]',
                prefs.pinned
                  ? 'bg-[var(--active)] text-[var(--p-action)]'
                  : 'text-[var(--muted)] hover:text-[var(--ink)]',
              )}
            >
              <Pin className="size-3.5" aria-hidden />
            </button>
          ) : null}

          <button
            type="button"
            onClick={() => {
              if (onClose) onClose();
              else void setOpen(false, true);
            }}
            title="关闭"
            aria-label="关闭问问缪斯"
            className="flex size-7 items-center justify-center rounded-md text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </div>
      </header>

      {!hasModel ? (
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-6 text-center">
          <MewseMascot state="awake" size={64} decorative />
          <p className="m-0 text-[14px] font-medium text-[var(--ink)]">尚未配置可用模型</p>
          <Button variant="primary" size="sm" onClick={handleOpenSettings}>
            <Settings className="size-3.5" aria-hidden />
            配置模型
          </Button>
        </div>
      ) : (
        <>
          <div
            ref={scrollRef}
            onScroll={(e) => {
              const el = e.currentTarget;
              const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
              stickBottomRef.current = dist < 48;
            }}
            className="min-h-0 flex-1 overflow-y-auto px-4 py-4"
          >
            {messages.length === 0 ? (
              <div className="flex h-full flex-col items-center justify-center gap-3 text-center">
                <MewseMascot state={isStreaming ? 'thinking' : 'awake'} size={56} decorative />
                <p className="m-0 text-[13.5px] text-[var(--muted)]">随时问问缪斯</p>
              </div>
            ) : (
              <div className="space-y-4">
                {messages.map((msg) => (
                  <MuseMessageItem
                    key={msg.id}
                    message={msg}
                    isLastAssistant={msg.id === lastAssistantId}
                    onRetry={() => void retryLastMessage()}
                  />
                ))}
              </div>
            )}
          </div>

          <div className="shrink-0 border-t border-[var(--line)] bg-[var(--topbar)] p-3">
            <div className="flex items-end gap-2 rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--paper)] px-3 py-2 focus-within:border-[var(--p-action)]">
              <textarea
                ref={textareaRef}
                value={input}
                rows={1}
                placeholder="问问缪斯…"
                onChange={(e) => handleTextareaChange(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Enter' || e.shiftKey) return;
                  if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                  e.preventDefault();
                  handleSend();
                }}
                className="max-h-[140px] min-h-[24px] flex-1 resize-none bg-transparent text-[13.5px] leading-relaxed text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none"
              />
              {isStreaming ? (
                <button
                  type="button"
                  onClick={() => void stopGeneration()}
                  title="停止生成"
                  aria-label="停止生成"
                  className="flex size-8 shrink-0 items-center justify-center rounded-md border border-[var(--line-strong)] bg-[var(--card)] text-[var(--danger)] transition-colors hover:bg-[var(--hover)]"
                >
                  <Square className="size-3.5 fill-current" aria-hidden />
                </button>
              ) : (
                <button
                  type="button"
                  disabled={!input.trim()}
                  onClick={handleSend}
                  title="发送（Enter）"
                  aria-label="发送消息"
                  className={cn(
                    'flex size-8 shrink-0 items-center justify-center rounded-md transition-colors',
                    input.trim()
                      ? 'bg-[var(--p-action)] text-[var(--paper)] hover:opacity-90'
                      : 'text-[var(--muted)] opacity-50',
                  )}
                >
                  <Send className="size-3.5" aria-hidden />
                </button>
              )}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
