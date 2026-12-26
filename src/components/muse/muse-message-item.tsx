import { AlertTriangle, Check, ChevronDown, ChevronRight, Copy, RotateCcw } from 'lucide-react';
import { useState } from 'react';

import { MuseMarkdown } from '@/components/muse/muse-markdown';
import { cn } from '@/lib/utils';
import type { MuseChatMessage } from '@/stores/muse';

function formatUsageLabel(usage: MuseChatMessage['usage']): string | null {
  if (!usage) return null;
  if (usage.promptTokens !== null && usage.completionTokens !== null) {
    return `↑${usage.promptTokens} · ↓${usage.completionTokens}`;
  }
  if (usage.totalTokens !== null) {
    return `${usage.totalTokens} tokens`;
  }
  return null;
}

/**
 * 「问问缪斯」单条对话消息呈现。
 *
 * - 用户消息靠右轻底卡片；
 * - 缪斯回复靠左阅读排版：思考过程独立可折叠块（绝不混入正文）、
 *   安全轻 Markdown 正文、底部轻操作栏（复制 / Token 用量 / 重试）。
 */
export function MuseMessageItem({
  message,
  isLastAssistant,
  onRetry,
}: {
  message: MuseChatMessage;
  isLastAssistant: boolean;
  onRetry: () => void;
}) {
  const [thinkingOpen, setThinkingOpen] = useState(false);
  const [copied, setCopied] = useState(false);

  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--card)] px-3.5 py-2 text-[13.5px] leading-relaxed text-[var(--ink)]">
          {message.content}
        </div>
      </div>
    );
  }

  const isStreaming = message.status === 'streaming';
  const showThinkingExpanded = thinkingOpen || (isStreaming && !message.content);
  const usageLabel = formatUsageLabel(message.usage);

  const handleCopy = () => {
    if (!message.content) return;
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      void navigator.clipboard.writeText(message.content).catch(() => {});
    }
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1500);
  };

  return (
    <div className="group/muse-msg flex flex-col gap-1.5">
      {message.thinking ? (
        <div className="rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--sidebar)]">
          <button
            type="button"
            onClick={() => setThinkingOpen((v) => !v)}
            className="flex w-full items-center gap-1.5 px-2.5 py-1.5 text-left text-[11.5px] text-[var(--muted)] transition-colors hover:text-[var(--ink)]"
          >
            {showThinkingExpanded ? (
              <ChevronDown className="size-3.5 shrink-0" aria-hidden />
            ) : (
              <ChevronRight className="size-3.5 shrink-0" aria-hidden />
            )}
            <span>{isStreaming && !message.content ? '思考中…' : '思考过程'}</span>
          </button>
          {showThinkingExpanded ? (
            <div className="max-h-48 overflow-y-auto whitespace-pre-wrap break-words border-t border-[var(--line)] px-3 py-2 text-[12px] leading-relaxed text-[var(--muted)]">
              {message.thinking}
            </div>
          ) : null}
        </div>
      ) : null}

      {message.content ? (
        <div className="min-w-0">
          <MuseMarkdown content={message.content} />
          {isStreaming ? (
            <span
              aria-hidden
              className="ml-0.5 inline-block h-3.5 w-1.5 animate-pulse rounded-[1px] bg-[var(--p-action)] align-middle"
            />
          ) : null}
        </div>
      ) : isStreaming && !message.thinking ? (
        <div className="flex items-center gap-1.5 py-1 text-[12.5px] text-[var(--muted)]">
          <span className="inline-block size-1.5 animate-pulse rounded-full bg-[var(--p-action)]" />
          <span>思考中…</span>
        </div>
      ) : null}

      {message.status === 'error' ? (
        <div
          role="alert"
          className="mewse-danger-box flex items-start gap-2 rounded-md border px-3 py-2 text-[12px] text-[var(--danger)]"
        >
          <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          <span className="min-w-0 break-words">{message.errorMessage ?? '生成失败'}</span>
        </div>
      ) : null}

      {message.status === 'cancelled' && !message.content ? (
        <span className="text-[12px] text-[var(--muted)]">已停止生成</span>
      ) : null}

      {!isStreaming ? (
        <div
          className={cn(
            'flex items-center gap-2 pt-0.5 text-[11px] text-[var(--muted)] transition-opacity duration-150',
            isLastAssistant || message.status !== 'done'
              ? 'opacity-100'
              : 'opacity-0 group-hover/muse-msg:opacity-100 focus-within:opacity-100',
          )}
        >
          {message.content ? (
            <button
              type="button"
              onClick={handleCopy}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              {copied ? (
                <>
                  <Check className="size-3" aria-hidden />
                  已复制
                </>
              ) : (
                <>
                  <Copy className="size-3" aria-hidden />
                  复制
                </>
              )}
            </button>
          ) : null}

          {(isLastAssistant || message.status === 'error' || message.status === 'cancelled') ? (
            <button
              type="button"
              onClick={onRetry}
              className="flex items-center gap-1 rounded px-1.5 py-0.5 transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
            >
              <RotateCcw className="size-3" aria-hidden />
              重试
            </button>
          ) : null}

          {message.status === 'cancelled' && message.content ? (
            <span>已停止</span>
          ) : null}

          {usageLabel ? <span className="ml-auto font-mono">{usageLabel}</span> : null}
        </div>
      ) : null}
    </div>
  );
}
