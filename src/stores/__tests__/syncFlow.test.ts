import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getEffectiveSyncMeta } from '@/components/sync/sync-popover';
import { useAppStore, useUiStore } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useSyncStore } from '@/stores/sync';
import { useWorkbenchStore } from '@/stores/workbench';
import type { SyncOverview } from '@/types/ipc';

const ackCleanMock = vi.fn();
const diffTextsMock = vi.fn();
const readDocMock = vi.fn();
const saveDocMock = vi.fn();

vi.mock('@/services/ipc', async () => {
  const actual = await vi.importActual<typeof import('@/services/ipc')>('@/services/ipc');
  return {
    ...actual,
    ackExternalCleanReload: (...args: unknown[]) => ackCleanMock(...args),
    diffTexts: (...args: unknown[]) => diffTextsMock(...args),
    readDocument: (...args: unknown[]) => readDocMock(...args),
    saveDocument: (...args: unknown[]) => saveDocMock(...args),
  };
});

function baseOverview(patch: Partial<SyncOverview> = {}): SyncOverview {
  return {
    state: 'connected',
    cloudPath: 'C:/Cloud/Mewse',
    checkOnOpen: true,
    autoPullCleanUpdates: false,
    lastSyncedAt: Date.now(),
    pendingPushCount: 0,
    pendingPullCount: 0,
    conflictCount: 0,
    missingCount: 0,
    message: null,
    pendingUpdates: [],
    missingItems: [],
    conflicts: [],
    logs: [],
    autoAppliedUpdates: [],
    workspaceChanged: false,
    ...patch,
  };
}

describe('云同步状态展示与 Watcher 外部变更隔离', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useDocumentSessionStore.getState().clearBookSessions();
    useSyncStore.getState().resetForWorkspaceSwitch();
    useUiStore.getState().closeModal();
    useAppStore.setState({
      workspace: {
        workspacePath: 'D:/Writing/Mewse',
        books: [],
        totalWordCount: 0,
        cleanedTempFiles: 0,
        staleRecentPaths: [],
      },
    });
    useWorkbenchStore.setState({ bookId: 'book-1', activeDocId: 'doc-1' });
  });

  it('状态圆点与悬停说明正确区分已同步、未关联、离线待推送与冲突态', () => {
    const okMeta = getEffectiveSyncMeta(baseOverview());
    expect(okMeta.isOk).toBe(true);
    expect(okMeta.tipConnected).toContain('已连接到云端');

    const unlinkedMeta = getEffectiveSyncMeta(baseOverview({ cloudPath: null, state: 'unlinked' }));
    expect(unlinkedMeta.isOk).toBe(false);
    expect(unlinkedMeta.tipDetail).toContain('尚未关联');

    const offlineMeta = getEffectiveSyncMeta(
      baseOverview({ state: 'pending_offline', pendingPushCount: 2, message: null }),
    );
    expect(offlineMeta.isOk).toBe(false);
    expect(offlineMeta.tipDetail).toContain('2 处修改尚未备份');

    const conflictMeta = getEffectiveSyncMeta(baseOverview({ state: 'conflict', conflictCount: 1 }));
    expect(conflictMeta.isOk).toBe(false);
    expect(conflictMeta.badge).toContain('1 处冲突');
  });

  it('Clean 态收到外部修改会无感热刷新正文，Dirty 态则立刻冻结自动保存并弹出冲突窗', async () => {
    readDocMock.mockResolvedValue({
      docId: 'doc-1',
      title: '第一章',
      content: '初始正文',
      wordCount: 4,
      cjkCount: 4,
      contentHash: 'sha256:init',
      todayNetDelta: 0,
      bookTotalWords: 4,
      cursor: null,
      encoding: 'utf-8',
    });

    await useDocumentSessionStore.getState().loadDocument('D:/Writing/Mewse', 'book-1', 'doc-1');

    // 1. Clean 态热更新
    ackCleanMock.mockResolvedValueOnce({
      docId: 'doc-1',
      content: '外部编辑器改好的正文',
      contentHash: 'sha256:ext1',
      wordCount: 10,
      cjkCount: 10,
      bookTotalWords: 10,
    });
    await useSyncStore.getState().handleWatcherEvent({
      bookId: 'book-1',
      kind: 'modified',
      docId: 'doc-1',
      title: '第一章',
      relPath: '书/01_卷/001_第一章.txt',
      oldRelPath: null,
      newContent: '外部编辑器改好的正文',
      newHash: 'sha256:ext1',
      wordCount: 10,
      cjkCount: 10,
      isOpen: true,
      treeChanged: false,
    });
    const afterClean = useDocumentSessionStore.getState().sessions['doc-1'];
    expect(afterClean?.content).toBe('外部编辑器改好的正文');
    expect(afterClean?.saveState).toBe('clean');
    expect(useUiStore.getState().modal.type).toBe('none');

    // 2. Dirty 态遇到外部再改 → 冻结保存，禁止覆盖外部或本地，打开冲突对比弹窗
    useDocumentSessionStore.getState().onBodyEdited('doc-1', '本地还没保存的新句子');
    diffTextsMock.mockResolvedValueOnce({
      rows: [],
      summary: { addedLines: 1, removedLines: 1, addedChars: 4, removedChars: 4 },
      changed: true,
    });

    await useSyncStore.getState().handleWatcherEvent({
      bookId: 'book-1',
      kind: 'modified',
      docId: 'doc-1',
      title: '第一章',
      relPath: '书/01_卷/001_第一章.txt',
      oldRelPath: null,
      newContent: '外部又改写了一版',
      newHash: 'sha256:ext2',
      wordCount: 8,
      cjkCount: 8,
      isOpen: true,
      treeChanged: false,
    });

    const frozenSession = useDocumentSessionStore.getState().sessions['doc-1'];
    expect(frozenSession?.saveFrozen).toBe(true);
    expect(useUiStore.getState().modal.type).toBe('sync-conflict');

    // 冻结期间试图 saveNow 或切换章节都会被安全阻断，saveDocument 绝不会被调用！
    const saved = await useDocumentSessionStore.getState().saveNow('doc-1');
    expect(saved).toBe(false);
    expect(saveDocMock).not.toHaveBeenCalled();

    const flush = await useDocumentSessionStore.getState().flushBeforeSwitch('doc-1');
    expect(flush.ok).toBe(false);
  });
});
