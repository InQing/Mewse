import {
  AlertTriangle,
  Cloud,
  CloudOff,
  Folder,
  RefreshCw,
  X,
} from 'lucide-react';
import { useState } from 'react';

import { Button } from '@/components/ui/button';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { cn } from '@/lib/utils';
import { pickDirectory } from '@/services/ipc';
import { useUiStore } from '@/stores';
import { useSyncStore } from '@/stores/sync';
import type { SyncOverview } from '@/types/ipc';

interface EffectiveSyncMeta {
  isOk: boolean;
  isSyncing: boolean;
  badge: string;
  libraryText: string;
  tipConnected: string;
  tipTitle: string;
  tipDetail: string;
}

export function getEffectiveSyncMeta(overview: SyncOverview): EffectiveSyncMeta {
  if (!overview.cloudPath || overview.state === 'unlinked') {
    return {
      isOk: false,
      isSyncing: false,
      badge: '未关联',
      libraryText: '未关联云备份',
      tipConnected: '',
      tipTitle: '未连接云端',
      tipDetail: '尚未关联云备份目录，点击设置',
    };
  }
  if (overview.conflictCount > 0 || overview.state === 'conflict') {
    return {
      isOk: false,
      isSyncing: false,
      badge: `${overview.conflictCount || 1} 处冲突`,
      libraryText: `${overview.conflictCount || 1} 处版本冲突`,
      tipConnected: '',
      tipTitle: '检测到版本冲突',
      tipDetail: `有 ${overview.conflictCount || 1} 处双端改动待处理，点击仲裁`,
    };
  }
  if (overview.state === 'pending_offline' || overview.state === 'error') {
    return {
      isOk: false,
      isSyncing: false,
      badge: '云目录不可用',
      libraryText: '云目录不可写入',
      tipConnected: '',
      tipTitle: '未连接云端',
      tipDetail:
        overview.message ??
        (overview.pendingPushCount > 0
          ? `本地有 ${overview.pendingPushCount} 处修改尚未备份，云目录当前不可写入`
          : '当前关联的云备份目录不可访问'),
    };
  }
  if (overview.state === 'syncing') {
    return {
      isOk: true,
      isSyncing: true,
      badge: '同步中…',
      libraryText: '正在同步…',
      tipConnected: '正在将本地变更增量同步至云目录…',
      tipTitle: '正在同步',
      tipDetail: '正在校验云端备份目录',
    };
  }
  if (overview.pendingPullCount > 0 || overview.missingCount > 0) {
    const count = overview.pendingPullCount + overview.missingCount;
    return {
      isOk: false,
      isSyncing: false,
      badge: `待确认 ${count}`,
      libraryText: `云端有 ${count} 项待确认`,
      tipConnected: '',
      tipTitle: '发现云端变动',
      tipDetail: `云备份目录有 ${count} 项待确认更新，点击查看`,
    };
  }
  if (overview.pendingPushCount > 0 || overview.state === 'pending_push') {
    return {
      isOk: false,
      isSyncing: false,
      badge: `待推送 ${overview.pendingPushCount}`,
      libraryText: '待备份至云端',
      tipConnected: '',
      tipTitle: '等待备份推送',
      tipDetail: `有 ${overview.pendingPushCount} 个本地修改等待写入云目录`,
    };
  }
  return {
    isOk: true,
    isSyncing: false,
    badge: '已同步',
    libraryText: '云备份已同步',
    tipConnected: '已连接到云端，本地修改将自动备份',
    tipTitle: '已连接到云端',
    tipDetail: '本地修改将自动增量备份',
  };
}

function formatSyncTime(ts: number | null): string {
  if (!ts) return '—';
  const d = new Date(ts);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

/**
 * 云朵图标按同步健康度切换（UI 设计 §5.4.2「云图标 + 状态圆点」的语义强化）：
 * - 正常/同步中：实心云 `Cloud`，表示云端可用；
 * - 任一异常（未关联、冲突、云目录不可写、待确认）：`CloudOff`「断开的云」，
 *   与暖橙色圆点共同提示「此刻不可依赖云端」，同时避开 13–14px 下会糊成一团的
 *   `cloud-exclamation-point` / `cloud-sync` 等细线变体。
 */
function SyncCloudIcon({ isOk, className }: { isOk: boolean; className?: string }) {
  const Icon = isOk ? Cloud : CloudOff;
  return <Icon className={className} aria-hidden />;
}

/** 底部状态栏极简云朵状态按钮（仅云图标 + 圆点，悬停显示说明，点击唤起「云备份与同步」浮层）。 */
export function WorkbenchSyncIndicator() {
  const overview = useSyncStore((state) => state.overview);
  const externalConflicts = useSyncStore((state) => state.externalConflicts);
  const popover = useUiStore((state) => state.popover);
  const setPopover = useUiStore((state) => state.setPopover);
  const open = popover === 'sync';

  const meta = getEffectiveSyncMeta({
    ...overview,
    conflictCount: overview.conflictCount + externalConflicts.length,
    state: externalConflicts.length > 0 ? 'conflict' : overview.state,
  });

  const ariaLabel = meta.tipConnected || `${meta.tipTitle}：${meta.tipDetail}`;

  return (
    <Popover open={open} onOpenChange={(next) => setPopover(next ? 'sync' : 'none')}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="workbench-sync-trigger"
          data-sync-state={meta.isOk ? 'ok' : 'warn'}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={ariaLabel}
          className={cn(
            'group relative flex h-6 items-center gap-1.5 rounded px-1.5 text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]',
            open && 'bg-[var(--hover)] text-[var(--ink)]',
          )}
        >
          <SyncCloudIcon isOk={meta.isOk} className="size-3.5" />
          <span
            aria-hidden
            className={cn(
              'size-1.5 rounded-full transition-colors',
              meta.isOk ? 'bg-[var(--sync-ok)]' : 'bg-[var(--sync-warn)]',
              meta.isSyncing && 'animate-pulse',
            )}
          />

          {/* 悬停轻量提示（UI 设计 §5.4.2） */}
          {!open ? (
            <span
              role="tooltip"
              className="pointer-events-none absolute bottom-full left-0 z-40 mb-2 hidden w-max max-w-[260px] flex-col gap-0.5 rounded-lg border border-[var(--line)] bg-[var(--card)] px-3 py-2 text-left shadow-[var(--shadow-card)] group-hover:flex group-focus-visible:flex"
            >
              {meta.isOk ? (
                <span className="text-[12px] text-[var(--ink)]">{meta.tipConnected}</span>
              ) : (
                <>
                  <strong className="text-[12px] font-medium text-[var(--ink)]">
                    {meta.tipTitle}
                  </strong>
                  <small className="text-[11px] leading-snug text-[var(--muted)]">
                    {meta.tipDetail}
                  </small>
                </>
              )}
            </span>
          ) : null}
        </button>
      </PopoverTrigger>
      <SyncPopoverContent align="start" side="top" />
    </Popover>
  );
}

/** 书架首页右上工作区状态胶囊（匹配原型 `cloud-import.png`）。 */
export function LibrarySyncPill() {
  const overview = useSyncStore((state) => state.overview);
  const popover = useUiStore((state) => state.popover);
  const setPopover = useUiStore((state) => state.setPopover);
  const open = popover === 'sync';
  const meta = getEffectiveSyncMeta(overview);

  return (
    <Popover open={open} onOpenChange={(next) => setPopover(next ? 'sync' : 'none')}>
      <PopoverTrigger asChild>
        <button
          type="button"
          data-testid="library-sync-trigger"
          data-sync-state={meta.isOk ? 'ok' : 'warn'}
          aria-expanded={open}
          aria-haspopup="dialog"
          title="查看云备份路径、同步记录与设置"
          className={cn(
            'inline-flex h-8 items-center gap-2 rounded-full border border-[var(--line)] bg-[var(--card)] px-3 text-[12px] text-[var(--ink)] transition-colors hover:border-[var(--line-strong)] hover:bg-[var(--hover)]',
            open && 'border-[var(--p-action)] bg-[var(--hover)]',
          )}
        >
          <SyncCloudIcon isOk={meta.isOk} className="size-3.5 text-[var(--muted)]" />
          <span
            aria-hidden
            className={cn(
              'size-1.5 rounded-full',
              meta.isOk ? 'bg-[var(--sync-ok)]' : 'bg-[var(--sync-warn)]',
              meta.isSyncing && 'animate-pulse',
            )}
          />
          <span>{meta.libraryText}</span>
        </button>
      </PopoverTrigger>
      <SyncPopoverContent align="end" side="bottom" />
    </Popover>
  );
}

function SyncPopoverContent({
  align,
  side,
}: {
  align: 'start' | 'end';
  side: 'top' | 'bottom';
}) {
  const overview = useSyncStore((state) => state.overview);
  const externalConflicts = useSyncStore((state) => state.externalConflicts);
  const busy = useSyncStore((state) => state.busy);
  const bindCloudFolder = useSyncStore((state) => state.bindCloudFolder);
  const triggerSyncNow = useSyncStore((state) => state.triggerSyncNow);
  const setCheckOnOpen = useSyncStore((state) => state.setCheckOnOpen);
  const setAutoPullCleanUpdates = useSyncStore((state) => state.setAutoPullCleanUpdates);
  const setPopover = useUiStore((state) => state.setPopover);
  const openModal = useUiStore((state) => state.openModal);
  const [showLogs, setShowLogs] = useState(false);

  const meta = getEffectiveSyncMeta({
    ...overview,
    conflictCount: overview.conflictCount + externalConflicts.length,
    state: externalConflicts.length > 0 ? 'conflict' : overview.state,
  });

  const handleChooseCloudDir = async () => {
    const selected = await pickDirectory({ title: '选择云盘同步文件夹作为备份目录' });
    if (!selected) return;
    await bindCloudFolder(selected);
  };

  return (
    <PopoverContent
      align={align}
      side={side}
      className="w-[348px] max-w-[calc(100vw-24px)] p-4"
    >
      <div className="mb-3 flex items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <h2 className="m-0 text-[15px] font-medium text-[var(--ink)]">云备份与同步</h2>
          <span
            className={cn(
              'inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-[11px]',
              meta.isOk
                ? 'bg-[var(--tag-bg)] text-[var(--tag-ink)]'
                : 'bg-[color-mix(in_srgb,var(--sync-warn)_14%,transparent)] text-[var(--sync-warn)]',
            )}
          >
            <span
              aria-hidden
              className={cn(
                'size-1.5 rounded-full',
                meta.isOk ? 'bg-[var(--sync-ok)]' : 'bg-[var(--sync-warn)]',
              )}
            />
            {meta.badge}
          </span>
        </div>
        <button
          type="button"
          onClick={() => setPopover('none')}
          aria-label="关闭云备份与同步"
          className="flex size-7 items-center justify-center rounded text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--ink)]"
        >
          <X className="size-3.5" aria-hidden />
        </button>
      </div>

      {/* 关联云备份目录卡片 */}
      <div className="mb-3 rounded-lg border border-[var(--line)] bg-[var(--sidebar)] p-3">
        {overview.cloudPath ? (
          <div className="flex items-start gap-2.5">
            <Folder className="mt-0.5 size-4 shrink-0 text-[var(--muted)]" aria-hidden />
            <div className="min-w-0 flex-1">
              <div className="text-[11.5px] text-[var(--muted)]">关联的云备份目录</div>
              <div
                className="mt-0.5 break-all font-mono text-[12px] text-[var(--ink)]"
                title={overview.cloudPath}
              >
                {overview.cloudPath}
              </div>
              <div className="mt-2 flex items-center gap-3 text-[12px]">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void handleChooseCloudDir()}
                  className="text-[var(--p-action)] underline-offset-2 hover:underline"
                >
                  更换目录
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => openModal({ type: 'unlink-cloud' })}
                  className="text-[var(--muted)] underline-offset-2 hover:text-[var(--ink)] hover:underline"
                >
                  解除关联
                </button>
              </div>
            </div>
          </div>
        ) : (
          <div>
            <div className="text-[12.5px] font-medium text-[var(--ink)]">尚未关联云备份目录</div>
            <p className="mb-2.5 mt-1 text-[11.5px] leading-relaxed text-[var(--muted)]">
              云盘客户端负责系统层上云，Mewse 仅将本地书库增量备份到你指定的云盘映射目录。
            </p>
            <Button
              variant="secondary"
              size="sm"
              disabled={busy}
              onClick={() => void handleChooseCloudDir()}
            >
              选择云盘同步文件夹
            </Button>
          </div>
        )}
      </div>

      {/* 三项概览指标 */}
      <div className="mb-3 grid grid-cols-3 gap-2 rounded-lg border border-[var(--line)] bg-[var(--paper)] px-3 py-2.5 text-center">
        <div>
          <span className="block text-[11px] text-[var(--muted)]">上次同步</span>
          <strong className="mt-0.5 block text-[12.5px] font-medium tabular-nums text-[var(--ink)]">
            {overview.cloudPath ? formatSyncTime(overview.lastSyncedAt) : '—'}
          </strong>
        </div>
        <div className="border-x border-[var(--line)]">
          <span className="block text-[11px] text-[var(--muted)]">待推送</span>
          <strong className="mt-0.5 block text-[12.5px] font-medium tabular-nums text-[var(--ink)]">
            {overview.pendingPushCount} 个文件
          </strong>
        </div>
        <div>
          <span className="block text-[11px] text-[var(--muted)]">待拉取</span>
          <strong className="mt-0.5 block text-[12.5px] font-medium tabular-nums text-[var(--ink)]">
            {overview.pendingPullCount + overview.missingCount} 个文件
          </strong>
        </div>
      </div>

      {/* 异常/冲突/待拉取提醒条 */}
      {overview.conflictCount + externalConflicts.length > 0 ? (
        <div className="mb-3 flex items-center justify-between gap-2 rounded-md border border-[color-mix(in_srgb,var(--sync-warn)_40%,var(--line))] bg-[color-mix(in_srgb,var(--sync-warn)_10%,transparent)] px-3 py-2 text-[12px] text-[var(--ink)]">
          <span className="flex items-center gap-1.5">
            <AlertTriangle className="size-3.5 shrink-0 text-[var(--sync-warn)]" aria-hidden />
            检测到 {overview.conflictCount + externalConflicts.length} 处版本冲突
          </span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => openModal({ type: 'sync-conflict' })}
          >
            处理冲突
          </Button>
        </div>
      ) : overview.pendingPullCount + overview.missingCount > 0 ? (
        <div className="mb-3 flex items-center justify-between gap-2 rounded-md border border-[var(--line)] bg-[var(--tag-bg)] px-3 py-2 text-[12px] text-[var(--ink)]">
          <span>云端有 {overview.pendingPullCount + overview.missingCount} 项改动待确认</span>
          <Button
            variant="secondary"
            size="sm"
            onClick={() => openModal({ type: 'cloud-updates' })}
          >
            查看更新
          </Button>
        </div>
      ) : overview.state === 'pending_offline' || overview.state === 'error' ? (
        <div className="mb-3 rounded-md border border-[color-mix(in_srgb,var(--sync-warn)_40%,var(--line))] bg-[color-mix(in_srgb,var(--sync-warn)_10%,transparent)] px-3 py-2 text-[11.5px] text-[var(--ink)]">
          云目录当前不可写，本地创作可照常保存。
        </div>
      ) : null}

      {/* 操作按钮行 */}
      <div className="mb-3 flex items-center gap-2">
        <Button
          variant="primary"
          size="sm"
          className="flex-1"
          disabled={busy || meta.isSyncing}
          onClick={() =>
            overview.cloudPath ? void triggerSyncNow() : void handleChooseCloudDir()
          }
        >
          <RefreshCw className={cn('size-3.5', meta.isSyncing && 'animate-spin')} aria-hidden />
          {meta.isSyncing ? '正在同步…' : overview.cloudPath ? '立即同步' : '关联云目录'}
        </Button>
        <Button
          variant="secondary"
          size="sm"
          onClick={() => setShowLogs((prev) => !prev)}
        >
          {showLogs ? '收起记录' : '同步记录'}
        </Button>
      </div>

      {/* 近期同步记录 */}
      {showLogs ? (
        <div className="mb-3 max-h-[150px] space-y-1 overflow-y-auto rounded-md border border-[var(--line)] bg-[var(--sidebar)] p-2">
          {overview.logs.length === 0 ? (
            <p className="m-0 py-3 text-center text-[11.5px] text-[var(--muted)]">
              暂无同步记录
            </p>
          ) : (
            overview.logs.slice(0, 15).map((entry, idx) => (
              <div
                key={`${entry.timestampMs}-${idx}`}
                className="flex items-start justify-between gap-2 rounded px-1.5 py-1 text-[11.5px]"
              >
                <span className="min-w-0 flex-1 text-[var(--ink)]">{entry.message}</span>
                <span className="shrink-0 tabular-nums text-[var(--muted)]">
                  {formatSyncTime(entry.timestampMs)}
                </span>
              </div>
            ))
          )}
        </div>
      ) : null}

      {/* 打开检测偏好 */}
      <div className="space-y-2 border-t border-[var(--line)] pt-2.5 text-[12px] text-[var(--ink)]">
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            checked={overview.checkOnOpen}
            disabled={!overview.cloudPath || busy}
            onChange={(event) => void setCheckOnOpen(event.target.checked)}
            className="size-3.5 accent-[var(--p-action)]"
          />
          <span>打开书库时检查云端更新</span>
        </label>
        <label className="flex cursor-pointer items-center gap-2">
          <input
            type="checkbox"
            checked={overview.autoPullCleanUpdates}
            disabled={!overview.cloudPath || busy}
            onChange={(event) => void setAutoPullCleanUpdates(event.target.checked)}
            className="size-3.5 accent-[var(--p-action)]"
          />
          <span>仅云端有更新时自动拉取</span>
        </label>
      </div>
    </PopoverContent>
  );
}
