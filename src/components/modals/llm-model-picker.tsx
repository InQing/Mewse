import { AlertTriangle, Check, ChevronDown, Loader2, RefreshCw, Search } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { listLlmModels } from '@/services/ipc';
import type { LlmHeader, LlmModelInfo, LlmProtocol } from '@/types/ipc';
import { describeError } from '@/types/ipc';

const AUTO_FETCH_DEBOUNCE_MS = 600;

/** 判断当前 Base URL 是否已具备可自动拉取 `/models` 的完整 `http(s)://` 主机名。 */
export function canAutoFetchModels(baseUrl: string): boolean {
  const trimmed = baseUrl.trim();
  if (!/^https?:\/\//i.test(trimmed)) return false;
  try {
    const parsed = new URL(trimmed);
    const host = parsed.hostname;
    return host.length >= 2 && !host.startsWith('.') && !host.endsWith('.');
  } catch {
    return false;
  }
}

interface LlmModelPickerProps {
  id?: string;
  profileId: string | null;
  protocol: LlmProtocol;
  baseUrl: string;
  useExactEndpoint: boolean;
  apiKey: string;
  clearApiKey: boolean;
  customHeaders: LlmHeader[];
  value: string;
  onChange: (nextModel: string) => void;
}

type OptionRow =
  | { kind: 'model'; model: LlmModelInfo }
  | { kind: 'custom'; id: string };

/**
 * 可搜索的模型下拉选择器：
 * - 接口地址有效后自动防抖拉取远端 `/models` 列表（含并发乱序保护）；
 * - 支持关键词筛选、键盘上下选择与手动刷新；
 * - 若接口未提供 `/models` 或缺少目标模型，可直接在搜索框输入 ID 并回车/点击使用。
 */
export function LlmModelPicker({
  id = 'llm-model',
  profileId,
  protocol,
  baseUrl,
  useExactEndpoint,
  apiKey,
  clearApiKey,
  customHeaders,
  value,
  onChange,
}: LlmModelPickerProps) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [models, setModels] = useState<LlmModelInfo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [activeIndex, setActiveIndex] = useState(0);

  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);
  const fetchSeqRef = useRef(0);
  const lastFetchedSigRef = useRef<string | null>(null);
  const lastEndpointKeyRef = useRef<string | null>(null);

  const normalizedHeaders = useMemo(
    () =>
      customHeaders
        .filter((h) => h.name.trim().length > 0)
        .map((h) => ({ name: h.name.trim(), value: h.value.trim() })),
    [customHeaders],
  );
  const headersJson = useMemo(() => JSON.stringify(normalizedHeaders), [normalizedHeaders]);
  const trimmedBaseUrl = baseUrl.trim();
  const canFetch = canAutoFetchModels(trimmedBaseUrl);

  const endpointKey = useMemo(
    () => JSON.stringify([protocol, trimmedBaseUrl, useExactEndpoint]),
    [protocol, trimmedBaseUrl, useExactEndpoint],
  );

  const fetchSignature = useMemo(
    () =>
      JSON.stringify([
        protocol,
        trimmedBaseUrl,
        useExactEndpoint,
        clearApiKey ? '__clear__' : apiKey.trim() || `saved:${profileId ?? ''}`,
        headersJson,
      ]),
    [protocol, trimmedBaseUrl, useExactEndpoint, clearApiKey, apiKey, profileId, headersJson],
  );

  const runFetch = useCallback(
    async (force: boolean) => {
      if (!canFetch) {
        fetchSeqRef.current += 1;
        lastFetchedSigRef.current = null;
        lastEndpointKeyRef.current = null;
        setModels([]);
        setError(null);
        setLoading(false);
        return;
      }

      if (!force && lastFetchedSigRef.current === fetchSignature) {
        return;
      }

      const seq = ++fetchSeqRef.current;
      const endpointChanged =
        lastEndpointKeyRef.current !== null && lastEndpointKeyRef.current !== endpointKey;
      lastEndpointKeyRef.current = endpointKey;
      lastFetchedSigRef.current = fetchSignature;

      if (endpointChanged) {
        setModels([]);
      }
      setLoading(true);
      setError(null);

      try {
        const res = await listLlmModels({
          profileId,
          protocol,
          baseUrl: trimmedBaseUrl,
          useExactEndpoint,
          apiKey: apiKey.trim() ? apiKey.trim() : null,
          clearApiKey,
          customHeaders: normalizedHeaders,
        });
        if (seq !== fetchSeqRef.current) return;
        if (res.ok) {
          setModels(res.models);
          setError(null);
        } else {
          setModels([]);
          setError(res.errorMessage ?? '获取模型列表失败');
        }
      } catch (err) {
        if (seq !== fetchSeqRef.current) return;
        setModels([]);
        setError(describeError(err));
      } finally {
        if (seq === fetchSeqRef.current) {
          setLoading(false);
        }
      }
    },
    [
      canFetch,
      fetchSignature,
      endpointKey,
      profileId,
      protocol,
      trimmedBaseUrl,
      useExactEndpoint,
      apiKey,
      clearApiKey,
      normalizedHeaders,
    ],
  );

  // 接口地址或鉴权条件变化后防抖自动拉取模型列表；端点本身变更时立即清掉旧列表防串台。
  useEffect(() => {
    if (!canFetch) {
      fetchSeqRef.current += 1;
      lastFetchedSigRef.current = null;
      lastEndpointKeyRef.current = null;
      setModels([]);
      setError(null);
      setLoading(false);
      return;
    }

    if (lastEndpointKeyRef.current !== null && lastEndpointKeyRef.current !== endpointKey) {
      fetchSeqRef.current += 1;
      lastEndpointKeyRef.current = endpointKey;
      lastFetchedSigRef.current = null;
      setModels([]);
      setError(null);
      setLoading(false);
    }

    if (lastFetchedSigRef.current === fetchSignature) {
      return;
    }

    const timer = window.setTimeout(() => {
      void runFetch(false);
    }, AUTO_FETCH_DEBOUNCE_MS);
    return () => window.clearTimeout(timer);
  }, [canFetch, endpointKey, fetchSignature, runFetch]);

  const trimmedQuery = query.trim();

  const optionRows = useMemo<OptionRow[]>(() => {
    const lower = trimmedQuery.toLowerCase();
    const filtered = lower
      ? models.filter(
          (m) =>
            m.id.toLowerCase().includes(lower) ||
            (m.displayName?.toLowerCase().includes(lower) ?? false),
        )
      : models;

    const rows: OptionRow[] = filtered.map((model) => ({ kind: 'model', model }));
    const hasExact =
      trimmedQuery.length > 0 && models.some((m) => m.id === trimmedQuery);
    if (trimmedQuery.length > 0 && !hasExact) {
      rows.push({ kind: 'custom', id: trimmedQuery });
    }
    return rows;
  }, [models, trimmedQuery]);

  const safeActiveIndex =
    optionRows.length > 0 ? Math.min(activeIndex, optionRows.length - 1) : 0;

  useEffect(() => {
    setActiveIndex(0);
  }, [trimmedQuery, open]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const node = listRef.current.querySelector<HTMLElement>(
      `[data-model-option-index="${safeActiveIndex}"]`,
    );
    node?.scrollIntoView({ block: 'nearest' });
  }, [safeActiveIndex, open]);

  const handleOpenChange = (nextOpen: boolean) => {
    setOpen(nextOpen);
    if (nextOpen) {
      setQuery('');
      if (canFetch && lastFetchedSigRef.current !== fetchSignature && !loading) {
        void runFetch(false);
      }
    }
  };

  const selectValue = (nextModel: string) => {
    onChange(nextModel);
    setOpen(false);
    setQuery('');
  };

  const handleSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (optionRows.length > 0) {
        setActiveIndex((prev) => (prev + 1) % optionRows.length);
      }
      return;
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (optionRows.length > 0) {
        setActiveIndex((prev) => (prev - 1 + optionRows.length) % optionRows.length);
      }
      return;
    }
    if (e.key === 'Enter') {
      e.preventDefault();
      const target = optionRows[safeActiveIndex];
      if (target) {
        selectValue(target.kind === 'model' ? target.model.id : target.id);
      } else if (trimmedQuery) {
        selectValue(trimmedQuery);
      }
    }
  };

  const placeholderText =
    models.length > 0 ? `选择模型（${models.length} 个可用）` : '选择模型';

  return (
    <Popover modal open={open} onOpenChange={handleOpenChange}>
      <PopoverTrigger asChild>
        <button
          id={id}
          type="button"
          role="combobox"
          aria-expanded={open}
          aria-haspopup="listbox"
          className={cn(
            'mewse-input-field flex h-[42px] w-full items-center justify-between gap-2 rounded-md border border-[var(--line-strong)] bg-[var(--card)] px-3 text-left text-[12.5px] transition-[border-color,box-shadow] duration-150 focus:outline-none',
          )}
        >
          <span
            className={cn(
              'min-w-0 flex-1 truncate font-mono',
              value ? 'text-[var(--ink)]' : 'font-sans text-[13px] text-[var(--muted)]',
            )}
          >
            {value || placeholderText}
          </span>
          <span className="flex shrink-0 items-center gap-1.5 text-[var(--muted)]">
            {loading ? (
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
            ) : null}
            <ChevronDown
              className={cn('size-4 transition-transform duration-150', open && 'rotate-180')}
              aria-hidden
            />
          </span>
        </button>
      </PopoverTrigger>

      <PopoverContent
        align="start"
        sideOffset={6}
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          searchInputRef.current?.focus();
        }}
        className="z-[60] w-[var(--radix-popover-trigger-width)] min-w-[260px] max-w-[380px] overflow-hidden p-0"
      >
        <div className="flex items-center gap-2 border-b border-[var(--line)] px-2.5 py-2">
          <Search className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
          <input
            ref={searchInputRef}
            type="text"
            value={query}
            autoComplete="off"
            spellCheck={false}
            placeholder="搜索或输入模型 ID"
            aria-label="搜索或输入模型 ID"
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={handleSearchKeyDown}
            className="min-w-0 flex-1 bg-transparent font-mono text-[12.5px] text-[var(--ink)] placeholder:font-sans placeholder:text-[var(--muted)] focus:outline-none"
          />
          <button
            type="button"
            disabled={!canFetch || loading}
            aria-label="刷新模型列表"
            title="刷新模型列表"
            onClick={() => void runFetch(true)}
            className="flex size-6 shrink-0 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)] disabled:pointer-events-none disabled:opacity-40"
          >
            <RefreshCw className={cn('size-3.5', loading && 'animate-spin')} aria-hidden />
          </button>
        </div>

        {error ? (
          <div
            role="alert"
            className="mewse-danger-box flex items-start gap-2 border-b border-[var(--line)] px-3 py-2 text-[11.5px] leading-snug text-[var(--danger)]"
          >
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1 break-words">{error}</span>
          </div>
        ) : null}

        <div
          ref={listRef}
          role="listbox"
          onWheel={(e) => e.stopPropagation()}
          className="max-h-[240px] overflow-y-auto p-1.5"
        >
          {loading && models.length === 0 && !trimmedQuery ? (
            <div className="flex items-center justify-center gap-2 py-6 text-[12px] text-[var(--muted)]">
              <Loader2 className="size-3.5 animate-spin" aria-hidden />
              <span>正在获取模型列表…</span>
            </div>
          ) : optionRows.length > 0 ? (
            optionRows.map((row, index) => {
              const highlighted = index === safeActiveIndex;
              if (row.kind === 'custom') {
                return (
                  <button
                    key={`custom:${row.id}`}
                    type="button"
                    role="option"
                    aria-selected={value === row.id}
                    data-model-option-index={index}
                    onMouseEnter={() => setActiveIndex(index)}
                    onClick={() => selectValue(row.id)}
                    className={cn(
                      'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-2 text-left text-[12.5px] text-[var(--p-action)] transition-colors',
                      highlighted ? 'bg-[var(--hover)]' : '',
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate">
                      使用「<span className="font-mono">{row.id}</span>」
                    </span>
                    {value === row.id ? <Check className="size-3.5 shrink-0" aria-hidden /> : null}
                  </button>
                );
              }

              const selected = value === row.model.id;
              return (
                <button
                  key={row.model.id}
                  type="button"
                  role="option"
                  aria-selected={selected}
                  data-model-option-index={index}
                  onMouseEnter={() => setActiveIndex(index)}
                  onClick={() => selectValue(row.model.id)}
                  className={cn(
                    'flex w-full items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-left transition-colors',
                    selected
                      ? 'bg-[var(--active)] text-[var(--ink)]'
                      : highlighted
                        ? 'bg-[var(--hover)] text-[var(--ink)]'
                        : 'text-[var(--ink)]',
                  )}
                >
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-mono text-[12.5px]">
                      {row.model.id}
                    </span>
                    {row.model.displayName ? (
                      <span className="block truncate text-[11px] text-[var(--muted)]">
                        {row.model.displayName}
                      </span>
                    ) : null}
                  </span>
                  {selected ? (
                    <Check className="size-3.5 shrink-0 text-[var(--p-action)]" aria-hidden />
                  ) : null}
                </button>
              );
            })
          ) : (
            <div className="py-5 text-center text-[12px] text-[var(--muted)]">
              {canFetch ? '未获取到可用模型' : '请先填写接口地址'}
            </div>
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
