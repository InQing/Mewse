import { Check, Copy, Download, Loader2, Search, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';

import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import {
  cancelSemanticPackDownload,
  downloadSemanticPack,
  getSemanticPackStatus,
  importSemanticPack,
  listenSemanticDownloadProgress,
  pickDirectory,
  searchSemanticWords,
} from '@/services/ipc';
import { toast } from '@/stores';
import {
  describeError,
  type SemanticDownloadProgress,
  type SemanticPackStatus,
  type SemanticSearchResult,
  type SemanticWordEntry,
} from '@/types/ipc';

function copyWordText(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    return navigator.clipboard
      .writeText(text)
      .then(() => true)
      .catch(() => fallbackCopy(text));
  }
  return Promise.resolve(fallbackCopy(text));
}

function fallbackCopy(text: string): boolean {
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.cssText = 'position:fixed;opacity:0;pointer-events:none';
    document.body.appendChild(textarea);
    textarea.select();
    const ok = document.execCommand('copy');
    textarea.remove();
    return ok;
  } catch {
    return false;
  }
}

function CopyWordButton({
  word,
  copiedKey,
  itemKey,
  onCopy,
}: {
  word: string;
  copiedKey: string | null;
  itemKey: string;
  onCopy: (key: string, word: string) => void;
}) {
  const copied = copiedKey === itemKey;
  return (
    <button
      type="button"
      onClick={() => onCopy(itemKey, word)}
      aria-label={`复制 ${word}`}
      title="复制词语"
      className="inline-flex h-6 shrink-0 items-center gap-1 rounded px-2 text-[11.5px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
    >
      {copied ? (
        <>
          <Check className="size-3 text-[var(--sync-ok)]" aria-hidden />
          <span className="text-[var(--sync-ok)]">已复制</span>
        </>
      ) : (
        <>
          <Copy className="size-3" aria-hidden />
          <span>复制</span>
        </>
      )}
    </button>
  );
}

function WordGroupSection({
  title,
  items,
  copiedKey,
  onCopy,
}: {
  title: string;
  items: SemanticWordEntry[];
  copiedKey: string | null;
  onCopy: (key: string, word: string) => void;
}) {
  if (items.length === 0) return null;
  return (
    <section aria-label={title} className="space-y-2">
      <div className="flex items-center justify-between">
        <h4 className="m-0 text-[11.5px] font-medium tracking-wide text-[var(--muted)]">
          {title}
        </h4>
      </div>
      <div className="mewse-semantic-grid">
        {items.map((item) => {
          const itemKey = `${item.kind}:${item.word}`;
          return (
            <div
              key={itemKey}
              data-semantic-word={item.word}
              className="group flex flex-col justify-between gap-1.5 rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--card)] px-3 py-2.5 transition-colors hover:border-[var(--line-strong)]"
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-serif text-[14.5px] font-medium text-[var(--ink)]">
                  {item.word}
                </span>
                <CopyWordButton
                  word={item.word}
                  copiedKey={copiedKey}
                  itemKey={itemKey}
                  onCopy={onCopy}
                />
              </div>
              <p className="m-0 line-clamp-2 text-[12.5px] leading-relaxed text-[var(--muted)]">
                {item.explanation}
              </p>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/**
 * 「织意寻词」本地离线据意查词与精确释义页签：
 * - 外置离线包存于 Level 1 应用数据目录，冷启动零加载；
 * - 命中词库已有词汇时顶部置顶释义卡（含成语拼音与出处），下方自然衔接分组联想；
 * - 极简克制界面，不附加多余操作入口。
 */
export function SemanticTab() {
  const [packStatus, setPackStatus] = useState<SemanticPackStatus | null>(null);
  const [checkingPack, setCheckingPack] = useState(true);
  const [importing, setImporting] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadProgress, setDownloadProgress] = useState<SemanticDownloadProgress | null>(null);

  const [query, setQuery] = useState('');
  const [searching, setSearching] = useState(false);
  const [result, setResult] = useState<SemanticSearchResult | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  const copyTimerRef = useRef<number | null>(null);
  const searchSeqRef = useRef(0);

  const refreshStatus = useCallback(async () => {
    setCheckingPack(true);
    try {
      const status = await getSemanticPackStatus();
      setPackStatus(status);
    } catch (err) {
      setErrorMsg(describeError(err));
    } finally {
      setCheckingPack(false);
    }
  }, []);

  useEffect(() => {
    void refreshStatus();
    let disposed = false;
    let unlisten: (() => void) | null = null;
    void listenSemanticDownloadProgress((progress) => {
      if (!disposed) {
        setDownloadProgress(progress);
      }
    }).then((fn) => {
      if (disposed) fn();
      else unlisten = fn;
    });
    return () => {
      disposed = true;
      if (unlisten) unlisten();
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, [refreshStatus]);

  const handleDownloadPack = async () => {
    setErrorMsg(null);
    setDownloading(true);
    setDownloadProgress({
      stage: 'downloading',
      sourceLabel: 'GitHub Releases',
      downloadedBytes: 0,
      totalBytes: null,
      percent: 0,
      message: '正在连接下载源…',
    });
    try {
      const res = await downloadSemanticPack();
      setPackStatus(res.status);
      setDownloadProgress(null);
      toast('离线词库已就绪', 'success');
    } catch (err) {
      const msg = describeError(err);
      setDownloadProgress(null);
      if (msg.includes('已取消下载')) {
        toast('已取消下载', 'info');
      } else {
        setErrorMsg(msg);
        toast(msg, 'danger');
      }
    } finally {
      setDownloading(false);
    }
  };

  const handleCancelDownload = () => {
    void cancelSemanticPackDownload();
  };

  const handleImportPack = async () => {
    setErrorMsg(null);
    const dir = await pickDirectory({ title: '选择织意寻词离线资源目录' });
    if (!dir) return;

    setImporting(true);
    try {
      const res = await importSemanticPack(dir);
      setPackStatus(res.status);
      toast('离线词库已导入', 'success');
    } catch (err) {
      const msg = describeError(err);
      setErrorMsg(msg);
      toast(msg, 'danger');
    } finally {
      setImporting(false);
    }
  };

  const handleSearch = async () => {
    const trimmed = query.trim();
    if (!trimmed) {
      setResult(null);
      setErrorMsg(null);
      return;
    }

    const seq = ++searchSeqRef.current;
    setSearching(true);
    setErrorMsg(null);
    try {
      const res = await searchSemanticWords(trimmed, 10);
      if (seq !== searchSeqRef.current) return;
      setResult(res);
      setPackStatus((prev) => (prev ? { ...prev, loaded: true } : prev));
    } catch (err) {
      if (seq !== searchSeqRef.current) return;
      setErrorMsg(describeError(err));
    } finally {
      if (seq === searchSeqRef.current) {
        setSearching(false);
      }
    }
  };

  const handleCopy = (key: string, word: string) => {
    void copyWordText(word).then((ok) => {
      if (ok) {
        setCopiedKey(key);
        toast(`已复制「${word}」`, 'success');
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          setCopiedKey((cur) => (cur === key ? null : cur));
        }, 1500);
      } else {
        toast('复制失败，请手动选中复制', 'warning');
      }
    });
  };

  if (checkingPack) {
    return (
      <div className="flex flex-1 items-center justify-center bg-[var(--paper)] p-6">
        <div className="flex items-center gap-2 text-[13px] text-[var(--muted)]">
          <Loader2 className="size-4 animate-spin" aria-hidden />
          <span>正在检查本地词库…</span>
        </div>
      </div>
    );
  }

  if (!packStatus?.ready) {
    const canCancel = downloading && downloadProgress?.stage === 'downloading';
    const pct = Math.max(0, Math.min(100, downloadProgress?.percent ?? 0));
    return (
      <div className="mewse-assistant-pad flex flex-1 flex-col items-center justify-center bg-[var(--paper)] py-10">
        <div className="w-full max-w-[360px] rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--card)] p-6 text-center shadow-[var(--shadow-card)]">
          <h3 className="m-0 font-serif text-[16px] font-medium text-[var(--ink)]">
            {downloading ? '正在安装离线词库' : '离线词库未安装'}
          </h3>

          {downloading ? (
            <div className="mt-4 space-y-2.5">
              <div
                role="progressbar"
                aria-valuemin={0}
                aria-valuemax={100}
                aria-valuenow={pct}
                className="h-1.5 w-full overflow-hidden rounded-full bg-[var(--sidebar)]"
              >
                <div
                  className="h-full rounded-full bg-[var(--p-action)] transition-[width] duration-150"
                  style={{ width: `${Math.max(4, pct)}%` }}
                />
              </div>
              <p className="m-0 text-[12px] text-[var(--muted)]">
                {downloadProgress?.message ?? '正在连接下载源…'}
              </p>
              <div className="pt-1">
                <Button
                  variant="secondary"
                  size="sm"
                  data-semantic-cancel="true"
                  onClick={handleCancelDownload}
                  disabled={!canCancel}
                >
                  取消
                </Button>
              </div>
            </div>
          ) : (
            <>
              {packStatus?.error ? (
                <p role="alert" className="mt-3 mb-0 text-[12px] text-[var(--danger)]">
                  {packStatus.error}
                </p>
              ) : null}

              {errorMsg ? (
                <p role="alert" className="mt-3 mb-0 text-[12px] text-[var(--danger)]">
                  {errorMsg}
                </p>
              ) : null}

              <div className="mt-5 flex flex-col items-center gap-2.5">
                <Button
                  variant="primary"
                  size="sm"
                  data-semantic-download="true"
                  onClick={() => void handleDownloadPack()}
                  disabled={importing}
                  className="h-9 px-4 text-[13px]"
                >
                  <Download className="size-3.5" aria-hidden />
                  <span>下载离线词库（约 78 MB）</span>
                </Button>

                <button
                  type="button"
                  data-semantic-import="true"
                  onClick={() => void handleImportPack()}
                  disabled={importing}
                  className="border-0 bg-transparent px-2 py-1 text-[12px] text-[var(--muted)] transition-colors hover:text-[var(--ink)] disabled:opacity-50"
                >
                  {importing ? '正在校验并导入…' : '从本地目录导入'}
                </button>
              </div>
            </>
          )}
        </div>
      </div>
    );
  }

  const exact = result?.exactMatch ?? null;
  const idioms = result?.idioms ?? [];
  const words = result?.words ?? [];
  const hasAnyResult = Boolean(exact) || idioms.length > 0 || words.length > 0;

  return (
    <div className="flex min-h-0 flex-1 flex-col bg-[var(--paper)]">
      {/* 顶部单行检索区 */}
      <div className="mewse-assistant-pad shrink-0 border-b border-[var(--line)] bg-[var(--sidebar)]/55 py-3">
        <div className="flex items-center gap-2">
          <div className="flex h-9 min-w-0 flex-1 items-center gap-1.5 rounded-[var(--r-sm)] border border-[var(--line)] bg-[var(--card)] px-2.5 focus-within:border-[var(--p-action)]">
            <Search className="size-3.5 shrink-0 text-[var(--muted)]" aria-hidden />
            <input
              type="text"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.nativeEvent.isComposing || e.keyCode === 229) return;
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void handleSearch();
                }
              }}
              placeholder="输入想表达的意思，或查一个词…"
              aria-label="织意寻词检索框"
              autoComplete="off"
              className="min-w-0 flex-1 border-0 bg-transparent text-[13px] text-[var(--ink)] placeholder:text-[var(--muted)] focus:outline-none"
            />
            {query ? (
              <button
                type="button"
                onClick={() => {
                  setQuery('');
                  setResult(null);
                  setErrorMsg(null);
                }}
                aria-label="清空搜索"
                className="flex size-5 shrink-0 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            ) : null}
          </div>

          <Button
            variant="primary"
            size="sm"
            data-semantic-search="true"
            onClick={() => void handleSearch()}
            disabled={searching || !query.trim()}
            className="h-9 shrink-0 px-3 text-[12.5px]"
          >
            {searching ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : '寻词'}
          </Button>
        </div>
      </div>

      {/* 结果展示区 */}
      <div className="mewse-assistant-pad mewse-assistant-scroll min-h-0 flex-1 overflow-y-auto py-3.5">
        {errorMsg ? (
          <div
            role="alert"
            className="mb-3 rounded-[var(--r-md)] border border-[var(--line)] bg-[var(--card)] px-3.5 py-2.5 text-[12.5px] text-[var(--danger)]"
          >
            {errorMsg}
          </div>
        ) : null}

        {searching ? (
          <div className="flex flex-col items-center justify-center gap-2 py-12 text-[13px] text-[var(--muted)]">
            <Loader2 className="size-4 animate-spin text-[var(--p-action)]" aria-hidden />
            <span>{packStatus.loaded ? '正在检索…' : '正在加载本地模型与索引…'}</span>
          </div>
        ) : result ? (
          hasAnyResult ? (
            <div className="space-y-4">
              {/* 精确命中置顶释义卡 */}
              {exact ? (
                <section aria-label="释义" data-semantic-exact={exact.word}>
                  <div className="rounded-[var(--r-md)] border border-[var(--line-strong)] border-l-2 border-l-[var(--p-action)] bg-[var(--card)] px-3.5 py-3 shadow-[var(--shadow-card)]">
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex min-w-0 flex-wrap items-baseline gap-2">
                        <h3 className="m-0 font-serif text-[18px] font-medium text-[var(--ink)]">
                          {exact.word}
                        </h3>
                        <span className="rounded bg-[var(--tag-bg)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--tag-ink)]">
                          {exact.kind === 'idiom' ? '成语' : '词语'}
                        </span>
                        {exact.pinyin ? (
                          <span className="text-[12.5px] text-[var(--muted)]">{exact.pinyin}</span>
                        ) : null}
                      </div>

                      <CopyWordButton
                        word={exact.word}
                        copiedKey={copiedKey}
                        itemKey={`exact:${exact.word}`}
                        onCopy={handleCopy}
                      />
                    </div>

                    <p className="mt-2 mb-0 text-[13.5px] leading-relaxed text-[var(--editor-ink)]">
                      {exact.explanation}
                    </p>

                    {exact.derivation ? (
                      <p className="mt-2 mb-0 text-[12px] leading-relaxed text-[var(--muted)]">
                        出处：{exact.derivation}
                      </p>
                    ) : null}
                  </div>
                </section>
              ) : null}

              <WordGroupSection
                title="成语"
                items={idioms}
                copiedKey={copiedKey}
                onCopy={handleCopy}
              />

              <WordGroupSection
                title="词语"
                items={words}
                copiedKey={copiedKey}
                onCopy={handleCopy}
              />
            </div>
          ) : (
            <div className="flex flex-col items-center justify-center py-14 text-center">
              <p className="m-0 text-[13px] text-[var(--muted)]">
                未找到匹配词汇，换个说法试试
              </p>
            </div>
          )
        ) : (
          <div className={cn('flex flex-col items-center justify-center py-14 text-center')}>
            <p className="m-0 text-[13px] text-[var(--muted)]">
              描述想写的意境或输入词语，按下回车即可寻词与释义
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
