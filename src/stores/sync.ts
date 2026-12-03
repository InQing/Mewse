/**
 * 双向云备份同步与 File Watcher 外部变更协调 Store（M5）。
 *
 * 职责边界：
 * - 维护云同步状态概览、待拉取列表、单端缺失列表与双端/外部冲突队列；
 * - 响应后端 `watcher:fs-event` / `sync:status-changed` / `sync:cloud-updates-detected` /
 *   `sync:conflict-detected` 事件；
 * - Clean 态外部改写自动热刷新；Dirty 态外部改写立刻冻结保存并弹出三选一冲突对比窗。
 */

import { create } from 'zustand';

import {
  ackExternalCleanReload,
  applyCloudUpdates,
  diffTexts,
  getSyncOverview,
  resolveExternalConflict,
  resolveExternalDeleted,
  resolveMissingItem,
  resolveSyncConflict,
  setSyncTarget,
  syncNow,
  unlinkSyncTarget,
  updateSyncSettings,
} from '@/services/ipc';
import { toast, useAppStore, useUiStore } from '@/stores';
import { useAssistantStore } from '@/stores/assistant';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useWorkbenchStore } from '@/stores/workbench';
import type {
  ExternalConflictResolution,
  ExternalDeletedAction,
  MissingResolutionAction,
  SnapshotDiff,
  SyncConflictResolution,
  SyncOverview,
  WatcherFsEvent,
} from '@/types/ipc';
import { describeError } from '@/types/ipc';

export interface ExternalConflictItem {
  bookId: string;
  docId: string;
  title: string;
  relPath: string;
  localContent: string;
  externalContent: string;
  externalHash: string;
  detectedAt: number;
  diff: SnapshotDiff;
}

export interface ExternalDeletedItem {
  bookId: string;
  docId: string;
  title: string;
  relPath: string;
  detectedAt: number;
}

const INITIAL_OVERVIEW: SyncOverview = {
  state: 'unlinked',
  cloudPath: null,
  checkOnOpen: true,
  autoPullCleanUpdates: false,
  lastSyncedAt: null,
  pendingPushCount: 0,
  pendingPullCount: 0,
  conflictCount: 0,
  missingCount: 0,
  message: '尚未关联云备份目录',
  pendingUpdates: [],
  missingItems: [],
  conflicts: [],
  logs: [],
  autoAppliedUpdates: [],
  workspaceChanged: false,
};

interface SyncState {
  overview: SyncOverview;
  externalConflicts: ExternalConflictItem[];
  externalDeleted: ExternalDeletedItem[];
  busy: boolean;
  lastCheckedAt: number;

  resetForWorkspaceSwitch: () => void;
  hasBlockingConflicts: () => boolean;
  applyOverview: (overview: SyncOverview, options?: { promptUpdates?: boolean }) => Promise<void>;
  onWorkspaceMounted: (workspacePath: string, checkCloud: boolean) => Promise<void>;
  refreshOverview: (checkCloud: boolean, options?: { promptUpdates?: boolean }) => Promise<SyncOverview | null>;
  bindCloudFolder: (cloudPath: string) => Promise<void>;
  unlinkCloudFolder: () => Promise<void>;
  setCheckOnOpen: (value: boolean) => Promise<void>;
  setAutoPullCleanUpdates: (value: boolean) => Promise<void>;
  triggerSyncNow: () => Promise<void>;
  confirmApplyUpdates: (relPaths: string[]) => Promise<void>;
  resolveCloudConflict: (relPath: string, resolution: SyncConflictResolution) => Promise<void>;
  resolveMissing: (relPath: string, action: MissingResolutionAction) => Promise<void>;

  handleWatcherEvent: (event: WatcherFsEvent) => Promise<void>;
  resolveExternalConflictAction: (
    bookId: string,
    docId: string,
    resolution: ExternalConflictResolution,
  ) => Promise<void>;
  resolveExternalDeletedAction: (
    bookId: string,
    docId: string,
    action: ExternalDeletedAction,
  ) => Promise<void>;
}

function activeWorkspacePath(): string | null {
  return useAppStore.getState().workspace?.workspacePath ?? null;
}

export const useSyncStore = create<SyncState>((set, get) => ({
  overview: INITIAL_OVERVIEW,
  externalConflicts: [],
  externalDeleted: [],
  busy: false,
  lastCheckedAt: 0,

  resetForWorkspaceSwitch: () => {
    set({
      overview: INITIAL_OVERVIEW,
      externalConflicts: [],
      externalDeleted: [],
      busy: false,
      lastCheckedAt: 0,
    });
  },

  hasBlockingConflicts: () => {
    const s = get();
    return (
      s.overview.conflicts.length > 0 ||
      s.externalConflicts.length > 0 ||
      s.externalDeleted.length > 0
    );
  },

  applyOverview: async (overview, options) => {
    set({ overview });

    // 自动拉取已覆盖的干净文档：若当前正在编辑器内打开，立即热刷新画布。
    if (overview.autoAppliedUpdates.length > 0) {
      const sessionStore = useDocumentSessionStore.getState();
      const workbenchStore = useWorkbenchStore.getState();
      for (const doc of overview.autoAppliedUpdates) {
        const session = sessionStore.sessions[doc.docId];
        if (session && session.saveState === 'clean') {
          sessionStore.applyCleanExternalReload(doc.docId, {
            content: doc.content,
            contentHash: doc.contentHash,
            wordCount: doc.wordCount,
            cjkCount: doc.cjkCount,
          });
        }
        workbenchStore.syncDocWordCount(doc.docId, doc.wordCount);
      }
      if (overview.autoAppliedUpdates.length > 0) {
        toast(`已从云端自动更新 ${overview.autoAppliedUpdates.length} 个文件，本地旧版已留存快照`, 'info');
      }
    }

    if (overview.workspaceChanged) {
      await useAppStore.getState().refreshWorkspace();
      void useAssistantStore.getState().reloadFromDisk();
      const wb = useWorkbenchStore.getState();
      if (wb.bookId) {
        await wb.refresh();
      }
    }

    const ui = useUiStore.getState();
    if (overview.conflicts.length > 0) {
      const sessionStore = useDocumentSessionStore.getState();
      for (const c of overview.conflicts) {
        if (sessionStore.sessions[c.docId]) {
          sessionStore.freezeForConflict(c.docId);
        }
      }
      if (ui.modal.type === 'none') {
        ui.openModal({ type: 'sync-conflict' });
      }
      return;
    }

    if (
      options?.promptUpdates &&
      (overview.pendingUpdates.length > 0 || overview.missingItems.length > 0) &&
      ui.modal.type === 'none'
    ) {
      ui.openModal({ type: 'cloud-updates' });
    }
  },

  onWorkspaceMounted: async (workspacePath, checkCloud) => {
    try {
      const ov = await getSyncOverview(workspacePath, checkCloud);
      set({ lastCheckedAt: Date.now() });
      await get().applyOverview(ov, { promptUpdates: checkCloud });
    } catch {
      // 同步预检失败不得阻断本地书库启动
    }
  },

  refreshOverview: async (checkCloud, options) => {
    const wsPath = activeWorkspacePath();
    if (!wsPath) return null;
    try {
      const ov = await getSyncOverview(wsPath, checkCloud);
      if (checkCloud) set({ lastCheckedAt: Date.now() });
      await get().applyOverview(ov, options);
      return ov;
    } catch {
      return null;
    }
  },

  bindCloudFolder: async (cloudPath) => {
    const wsPath = activeWorkspacePath();
    if (!wsPath) return;
    set({ busy: true });
    try {
      const ov = await setSyncTarget(wsPath, cloudPath);
      set({ lastCheckedAt: Date.now() });
      await get().applyOverview(ov, { promptUpdates: true });
      toast(`已关联云备份目录：${cloudPath}`, 'success');
    } catch (error) {
      toast(`关联云目录失败：${describeError(error)}`, 'danger');
      throw error;
    } finally {
      set({ busy: false });
    }
  },

  unlinkCloudFolder: async () => {
    const wsPath = activeWorkspacePath();
    if (!wsPath) return;
    set({ busy: true });
    try {
      const ov = await unlinkSyncTarget(wsPath);
      await get().applyOverview(ov);
      toast('已解除云备份目录关联，本地文件不受影响', 'info');
    } catch (error) {
      toast(`解除关联失败：${describeError(error)}`, 'danger');
    } finally {
      set({ busy: false });
    }
  },

  setCheckOnOpen: async (value) => {
    const wsPath = activeWorkspacePath();
    if (!wsPath) return;
    const ov = await updateSyncSettings(wsPath, { checkOnOpen: value });
    set({ overview: ov });
    toast(value ? '已开启：打开书库时检查云端更新' : '已关闭打开书库自动检测', 'info');
  },

  setAutoPullCleanUpdates: async (value) => {
    const wsPath = activeWorkspacePath();
    if (!wsPath) return;
    const ov = await updateSyncSettings(wsPath, { autoPullCleanUpdates: value });
    set({ overview: ov });
    toast(
      value ? '已开启：仅云端有更新时自动拉取（覆盖前留存快照）' : '已切换为更新前提示确认',
      'info',
    );
  },

  triggerSyncNow: async () => {
    const wsPath = activeWorkspacePath();
    if (!wsPath) return;
    if (get().hasBlockingConflicts()) {
      toast('存在未处理的版本冲突，请先完成仲裁', 'warning');
      useUiStore.getState().openModal({ type: 'sync-conflict' });
      return;
    }
    set((state) => ({
      busy: true,
      overview: { ...state.overview, state: 'syncing' },
    }));
    try {
      const ov = await syncNow(wsPath, true);
      set({ lastCheckedAt: Date.now() });
      await get().applyOverview(ov, { promptUpdates: true });
      if (ov.state === 'pending_offline') {
        toast(ov.message ?? '云目录当前不可写入，本地修改已保留在待推送队列', 'warning');
      } else if (ov.conflicts.length === 0 && ov.pendingUpdates.length === 0 && ov.missingItems.length === 0) {
        toast('云端备份已是最新状态', 'success');
      }
    } catch (error) {
      toast(`同步失败：${describeError(error)}`, 'danger');
    } finally {
      set({ busy: false });
    }
  },

  confirmApplyUpdates: async (relPaths) => {
    const wsPath = activeWorkspacePath();
    if (!wsPath || relPaths.length === 0) return;
    set({ busy: true });
    try {
      const res = await applyCloudUpdates(wsPath, relPaths);
      const sessionStore = useDocumentSessionStore.getState();
      const workbenchStore = useWorkbenchStore.getState();
      for (const doc of res.applied) {
        if (sessionStore.sessions[doc.docId]) {
          sessionStore.applyCleanExternalReload(doc.docId, {
            content: doc.content,
            contentHash: doc.contentHash,
            wordCount: doc.wordCount,
            cjkCount: doc.cjkCount,
          });
        }
        workbenchStore.syncDocWordCount(doc.docId, doc.wordCount);
      }
      await get().applyOverview(res.overview);
      useUiStore.getState().setHistoryRefreshToken();
      toast(`已从云端更新 ${res.applied.length} 个文件，本地旧版已留存历史快照`, 'success');
    } catch (error) {
      toast(`拉取更新失败：${describeError(error)}`, 'danger');
    } finally {
      set({ busy: false });
    }
  },

  resolveCloudConflict: async (relPath, resolution) => {
    const wsPath = activeWorkspacePath();
    if (!wsPath) return;
    const conflict = get().overview.conflicts.find((c) => c.relPath === relPath);
    const session = conflict ? useDocumentSessionStore.getState().sessions[conflict.docId] : undefined;
    const localOverride = session && session.saveState !== 'clean' ? session.content : null;

    set({ busy: true });
    try {
      const res = await resolveSyncConflict(wsPath, relPath, resolution, localOverride);
      const sessionStore = useDocumentSessionStore.getState();
      if (sessionStore.sessions[res.docId]) {
        sessionStore.applyCleanExternalReload(res.docId, {
          content: res.content,
          contentHash: res.contentHash,
          wordCount: res.wordCount,
          cjkCount: res.cjkCount,
        });
      }
      if (res.tree && useWorkbenchStore.getState().bookId === res.bookId) {
        useWorkbenchStore.setState({ tree: res.tree });
      }
      useWorkbenchStore.getState().syncDocWordCount(res.docId, res.wordCount);
      useUiStore.getState().setHistoryRefreshToken();
      await get().applyOverview(res.overview);

      const messages: Record<SyncConflictResolution, string> = {
        keep_local: '已保留本地版本，云端版本已自动存为历史快照',
        use_cloud: '已采用云端版本，本地版本已自动存为历史快照',
        save_copy: '冲突副本已另存至草稿箱，双份内容均已留存',
      };
      toast(messages[resolution], 'success');
    } catch (error) {
      toast(`冲突处理失败：${describeError(error)}`, 'danger');
    } finally {
      set({ busy: false });
    }
  },

  resolveMissing: async (relPath, action) => {
    const wsPath = activeWorkspacePath();
    if (!wsPath) return;
    set({ busy: true });
    try {
      const ov = await resolveMissingItem(wsPath, relPath, action);
      await get().applyOverview(ov);
      const labels: Record<MissingResolutionAction, string> = {
        rebackup_to_cloud: '已重新备份至云端',
        move_to_local_trash: '已移入本地回收站',
        restore_from_cloud: '已从云端恢复到本地',
        delete_cloud_copy: '已确认删除云端副本',
      };
      toast(labels[action], 'success');
    } catch (error) {
      toast(`处理失败：${describeError(error)}`, 'danger');
    } finally {
      set({ busy: false });
    }
  },

  handleWatcherEvent: async (event) => {
    const wb = useWorkbenchStore.getState();
    const wsPath = activeWorkspacePath();
    if (!wsPath || wb.bookId !== event.bookId) return;

    if (event.kind === 'added') {
      await wb.refresh();
      await useAppStore.getState().refreshWorkspace();
      toast(`已纳入外部新增文稿：${event.title ?? event.relPath}`, 'info');
      return;
    }

    if (event.kind === 'renamed') {
      await wb.refresh();
      await useAppStore.getState().refreshWorkspace();
      if (event.docId && event.title) {
        useDocumentSessionStore.getState().syncTitleFromTree(event.docId, event.title);
      }
      toast(`检测到外部重命名：${event.title ?? event.relPath}`, 'info');
      return;
    }

    if (event.kind === 'deleted') {
      if (event.isOpen && event.docId) {
        useDocumentSessionStore.getState().freezeForConflict(event.docId);
        const item: ExternalDeletedItem = {
          bookId: event.bookId,
          docId: event.docId,
          title: event.title ?? '当前章节',
          relPath: event.relPath,
          detectedAt: Date.now(),
        };
        set((state) => ({
          externalDeleted: [
            ...state.externalDeleted.filter((d) => d.docId !== item.docId),
            item,
          ],
        }));
        useUiStore.getState().openModal({ type: 'external-deleted' });
      } else {
        await wb.refresh();
        await useAppStore.getState().refreshWorkspace();
      }
      return;
    }

    if (event.kind === 'modified') {
      if (!event.isOpen || !event.docId) {
        await wb.refresh();
        await useAppStore.getState().refreshWorkspace();
        return;
      }

      const sessionStore = useDocumentSessionStore.getState();
      const session = sessionStore.sessions[event.docId];
      if (!session || session.saveState === 'clean') {
        try {
          const ack = await ackExternalCleanReload(wsPath, event.bookId, event.docId);
          sessionStore.applyCleanExternalReload(event.docId, {
            content: ack.content,
            contentHash: ack.contentHash,
            wordCount: ack.wordCount,
            cjkCount: ack.cjkCount,
            bookTotalWords: ack.bookTotalWords,
          });
          wb.syncDocWordCount(event.docId, ack.wordCount);
          toast(`已同步外部更改（${event.title ?? session?.title ?? '当前章节'}）`, 'info');
        } catch {
          // 忽略偶发重读异常
        }
        return;
      }

      // 本地处于 Dirty / Saving / Error 态：立刻冻结自动保存，计算差异并弹三选一对比窗！
      sessionStore.freezeForConflict(event.docId);
      const externalText = event.newContent ?? '';
      const diff = await diffTexts(session.content, externalText);
      const conflictItem: ExternalConflictItem = {
        bookId: event.bookId,
        docId: event.docId,
        title: event.title ?? session.title,
        relPath: event.relPath,
        localContent: session.content,
        externalContent: externalText,
        externalHash: event.newHash ?? '',
        detectedAt: Date.now(),
        diff,
      };
      set((state) => ({
        externalConflicts: [
          ...state.externalConflicts.filter((c) => c.docId !== conflictItem.docId),
          conflictItem,
        ],
      }));
      useUiStore.getState().openModal({ type: 'sync-conflict' });
    }
  },

  resolveExternalConflictAction: async (bookId, docId, resolution) => {
    const wsPath = activeWorkspacePath();
    if (!wsPath) return;
    const conflict = get().externalConflicts.find((c) => c.docId === docId);
    const session = useDocumentSessionStore.getState().sessions[docId];
    const localContent = session?.content ?? conflict?.localContent ?? '';

    set({ busy: true });
    try {
      const res = await resolveExternalConflict(wsPath, bookId, docId, resolution, localContent);
      useDocumentSessionStore.getState().applyCleanExternalReload(docId, {
        content: res.content,
        contentHash: res.contentHash,
        wordCount: res.wordCount,
        cjkCount: res.cjkCount,
        todayDocDelta: res.todayDocDelta,
        bookTotalWords: res.bookTotalWords,
      });
      if (res.tree && useWorkbenchStore.getState().bookId === bookId) {
        useWorkbenchStore.setState({ tree: res.tree });
      }
      useWorkbenchStore.getState().syncDocWordCount(docId, res.wordCount);
      useUiStore.getState().setHistoryRefreshToken();
      await useAppStore.getState().refreshWorkspace();

      set((state) => ({
        externalConflicts: state.externalConflicts.filter((c) => c.docId !== docId),
      }));

      const messages: Record<ExternalConflictResolution, string> = {
        keep_local: '已保留本地版本，外部版本已自动存为历史快照',
        use_external: '已采用外部版本，本地版本已自动存为历史快照',
        save_copy: '冲突副本已另存至草稿箱，主文档已刷新为外部最新版本',
      };
      toast(messages[resolution], 'success');
    } catch (error) {
      toast(`外部冲突处理失败：${describeError(error)}`, 'danger');
    } finally {
      set({ busy: false });
    }
  },

  resolveExternalDeletedAction: async (bookId, docId, action) => {
    const wsPath = activeWorkspacePath();
    if (!wsPath) return;
    const session = useDocumentSessionStore.getState().sessions[docId];
    const localContent = session?.content ?? '';

    set({ busy: true });
    try {
      const res = await resolveExternalDeleted(wsPath, bookId, docId, action, localContent);
      const wb = useWorkbenchStore.getState();
      if (wb.bookId === bookId) {
        useWorkbenchStore.setState({ tree: res.tree });
      }
      const sessionStore = useDocumentSessionStore.getState();
      if (action === 'resave_original') {
        if (session) {
          sessionStore.applyCleanExternalReload(docId, {
            content: localContent,
            contentHash: res.contentHash ?? session.savedHash,
            wordCount: session.wordCount,
            cjkCount: session.cjkCount,
          });
        }
        toast('已重新保存至原路径', 'success');
      } else if (action === 'save_to_drafts') {
        sessionStore.evictDocs([docId]);
        if (res.newDocId) {
          await wb.setActiveDoc(res.newDocId, { flushPrevious: false });
        }
        toast('已将正文另存至草稿箱', 'success');
      } else {
        sessionStore.evictDocs([docId]);
        const next = res.tree.drafts[0]?.docId ?? res.tree.volumes[0]?.chapters[0]?.docId ?? null;
        if (wb.activeDocId === docId) {
          await wb.setActiveDoc(next, { flushPrevious: false });
        }
        toast('已确认移除该文档记录', 'info');
      }
      await useAppStore.getState().refreshWorkspace();
      set((state) => ({
        externalDeleted: state.externalDeleted.filter((d) => d.docId !== docId),
      }));
    } catch (error) {
      toast(`处理失败：${describeError(error)}`, 'danger');
    } finally {
      set({ busy: false });
    }
  },
}));
