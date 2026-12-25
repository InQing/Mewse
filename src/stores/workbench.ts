/**
 * 工作台 Store（M2 + M3）：三段式目录树、卷章草稿增删改移动、回收站与编辑器会话协同。
 *
 * 依赖方向：`useWorkbenchStore` → `services/ipc` & `useDocumentSessionStore`；不直接触碰文件系统。
 */

import { create } from 'zustand';

import {
  createDocNode,
  createVolume as createVolumeIpc,
  emptyTrash as emptyTrashIpc,
  getBookTree,
  getRestoreGuidance,
  getWorkspaceState,
  listTrash,
  maybeAutoSnapshot,
  previewTrashItem,
  purgeTrashItems as purgeTrashItemsIpc,
  renameNode,
  reorderOrMoveNodes,
  restoreTrashItem as restoreTrashItemIpc,
  saveBookViewState,
  setMainWindowDecorations,
  setWatcherOpenDocs,
  softDeleteNode,
  softDeleteVolume,
  stopBookWatcher,
} from '@/services/ipc';
import { toast, useAppStore, useUiStore } from '@/stores';
import { registerDocSavedListener, useDocumentSessionStore } from '@/stores/document-session';
import { useJournalStore } from '@/stores/journal';
import { useStudioStore } from '@/stores/studio';
import { useSyncStore } from '@/stores/sync';
import type {
  BookTree,
  DocumentBody,
  MoveNodeInput,
  NodeParentType,
  RestoreGuidance,
  RestoreInput,
  TrashItem,
  TrashListing,
  TrashPreview,
} from '@/types/ipc';
import { describeError } from '@/types/ipc';
import { clampSplitRatio } from '@/utils/writingSession';

/** 拖拽落点：文档可以落到草稿箱、某个卷的指定位置。 */
export interface DropTarget {
  parentType: NodeParentType;
  volumeId: string | null;
  /** 插入位置（从 0 开始）；`null` 表示末尾。 */
  index: number | null;
}

/** 专注模式进入前的布局快照（退出时精确还原）。 */
export interface LayoutSnapshot {
  sidebarCollapsed: boolean;
  splitOpen: boolean;
  referenceDocId: string | null;
  splitRatio: number;
}

interface WorkbenchState {
  bookId: string | null;
  tree: BookTree | null;
  loading: boolean;
  /** 左栏（主写区）当前选中并挂载到编辑器的文档 ID 与基础载荷。 */
  activeDocId: string | null;
  /** 右栏（对照区）文档 ID；`splitOpen` 为真时才有意义。 */
  referenceDocId: string | null;
  /** 是否开启左右双栏对照视图。 */
  splitOpen: boolean;
  /** 左栏宽度比例（0.2–0.8）。 */
  splitRatio: number;
  /** 专注模式状态与进入前的布局快照。 */
  /**
   * 最近获得文本光标（caret）的栏位 —— 目录点击据此决定「换哪一栏的文档」。
   *
   * 以编辑器真实获得焦点为准，而不是鼠标悬停位置：
   * 用户点进哪一栏的正文，方向键/光标就在那一栏，点目录章节理应替换该栏。
   */
  caretPane: 'main' | 'reference';
  focusMode: boolean;
  layoutSnapshot: LayoutSnapshot | null;
  document: DocumentBody | null;
  documentLoading: boolean;
  /** 折叠的卷 ID 集合（展开状态是默认）。 */
  collapsedVolumeIds: string[];
  draftsCollapsed: boolean;
  sidebarCollapsed: boolean;
  trashOpen: boolean;
  trash: TrashListing | null;
  trashLoading: boolean;
  /** 回收站只读预览。 */
  trashPreview: TrashPreview | null;
  restoreGuidance: RestoreGuidance | null;
  busy: boolean;

  openBook: (bookId: string) => Promise<void>;
  requestCloseBook: (force?: boolean) => Promise<boolean>;
  closeBook: () => void;
  refresh: () => Promise<void>;
  setActiveDoc: (docId: string | null, options?: { force?: boolean; pane?: 'main' | 'reference'; flushPrevious?: boolean }) => Promise<boolean>;
  openDocAtMatch: (
    docId: string,
    paragraphIndex: number,
    utf16Offset: number,
    utf16Len: number,
  ) => Promise<void>;
  syncDocWordCount: (docId: string, wordCount: number) => void;
  toggleVolume: (volumeId: string) => void;
  toggleDrafts: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;

  openSplit: () => Promise<void>;
  closeSplit: () => void;
  toggleSplit: () => Promise<void>;
  setReferenceDoc: (docId: string | null) => Promise<void>;
  setSplitRatio: (ratio: number) => void;
  /** 记录指针/焦点所在栏位（悬停或点击画布时更新）。 */
  setCaretPane: (pane: 'main' | 'reference') => void;
  /**
   * 目录点击的统一入口：把文档打开到**指针所在的栏位**。
   *
   * - 单栏：打开到主写栏；
   * - 双栏：指针在对照栏就换对照栏，在主写栏就换主写栏；指针不在任何栏内时回落到主写栏。
   * - 若目标栏已经是该文档则不做任何事（避免无谓的重复载入）。
   */
  openDocFromTree: (docId: string) => Promise<void>;
  enterFocusMode: () => void;
  exitFocusMode: () => void;
  toggleFocusMode: () => void;
  persistBookViewState: () => void;

  addVolume: (title: string) => Promise<void>;
  addDoc: (
    parentType: NodeParentType,
    volumeId: string | null,
    title: string,
  ) => Promise<string | null>;
  rename: (input: {
    nodeType: 'volume' | 'doc';
    nodeId: string;
    title: string;
    silentToast?: boolean;
  }) => Promise<void>;
  move: (input: MoveNodeInput) => Promise<void>;
  removeDoc: (docId: string) => Promise<void>;
  removeVolume: (volumeId: string) => Promise<void>;

  openTrash: () => Promise<void>;
  closeTrash: () => void;
  previewTrash: (trashId: string) => Promise<void>;
  closeTrashPreview: () => void;
  restoreTrash: (input: RestoreInput) => Promise<void>;
  requestRestoreGuidance: (trashId: string) => Promise<RestoreGuidance | null>;
  clearRestoreGuidance: () => void;
  purgeTrash: (trashIds: string[]) => Promise<number>;
  clearTrash: () => Promise<number>;
}

function workspacePath(): string {
  const workspace = useAppStore.getState().workspace;
  if (!workspace) throw new Error('尚未挂载书库');
  return workspace.workspacePath;
}

/** 同步当前单/双栏打开着的文档 ID 集合给后端 File Watcher。 */
function syncOpenDocsToWatcher(state: WorkbenchState): void {
  const ids = new Set<string>();
  if (state.activeDocId) ids.add(state.activeDocId);
  if (state.splitOpen && state.referenceDocId) ids.add(state.referenceDocId);
  void setWatcherOpenDocs([...ids]).catch(() => {});
}

/** 自动快照检查（切章/切作品/关闭前各调用一次；失败静默，绝不阻断写作）。 */
async function maybeAutoSnapshotForDoc(docId: string): Promise<void> {
  const bookId = useWorkbenchStore.getState().bookId;
  const workspace = useAppStore.getState().workspace;
  if (!bookId || !workspace) return;
  try {
    await maybeAutoSnapshot(workspace.workspacePath, bookId, docId);
  } catch {
    // 快照属于保护性增强，失败不得打断创作流程。
  }
}

/** 默认对照文档：优先上一章/上一篇，其次下一篇，再次第一篇非当前文档。 */
function pickReferenceCandidate(state: WorkbenchState): string | null {
  const tree = state.tree;
  if (!tree) return null;
  const flat = [
    ...tree.drafts.map((doc) => doc.docId),
    ...tree.volumes.flatMap((volume) => volume.chapters.map((chapter) => chapter.docId)),
  ];
  if (flat.length === 0) return null;
  const current = state.activeDocId;
  const index = current ? flat.indexOf(current) : -1;
  if (index > 0) return flat[index - 1] ?? null;
  if (index === 0 && flat.length > 1) return flat[1] ?? null;
  return flat.find((docId) => docId !== current) ?? flat[0] ?? null;
}

/** 递归查找文档标题（用于删除后选择相邻文档）。 */
function docTitle(tree: BookTree, docId: string): string {
  const draft = tree.drafts.find((doc) => doc.docId === docId);
  if (draft) return draft.title;
  for (const volume of tree.volumes) {
    const chapter = volume.chapters.find((doc) => doc.docId === docId);
    if (chapter) return chapter.title;
  }
  return '该章节';
}

/** 取删除当前文档后应打开的下一个文档。 */
function nextDocId(tree: BookTree, removedId: string): string | null {
  const flat = [
    ...tree.drafts.map((doc) => doc.docId),
    ...tree.volumes.flatMap((volume) => volume.chapters.map((doc) => doc.docId)),
  ];
  const index = flat.indexOf(removedId);
  if (index === -1) return flat[0] ?? null;
  return flat[index + 1] ?? flat[index - 1] ?? null;
}

export const useWorkbenchStore = create<WorkbenchState>((set, get) => ({
  bookId: null,
  tree: null,
  loading: false,
  activeDocId: null,
  referenceDocId: null,
  splitOpen: false,
  splitRatio: 0.46,
  caretPane: 'main',
  focusMode: false,
  layoutSnapshot: null,
  document: null,
  documentLoading: false,
  collapsedVolumeIds: [],
  draftsCollapsed: false,
  sidebarCollapsed: false,
  trashOpen: false,
  trash: null,
  trashLoading: false,
  trashPreview: null,
  restoreGuidance: null,
  busy: false,

  openBook: async (bookId) => {
    if (get().bookId === bookId && get().tree) return;
    useDocumentSessionStore.getState().clearBookSessions();
    set({ loading: true, bookId, tree: null, activeDocId: null, document: null });
    try {
      const tree = await getBookTree(workspacePath(), bookId);
      const viewState = await getWorkspaceState(workspacePath())
        .then((state) => state.bookViewStates?.[bookId] ?? null)
        .catch(() => null);
      const allDocIds = new Set([
        ...tree.drafts.map((doc) => doc.docId),
        ...tree.volumes.flatMap((volume) => volume.chapters.map((chapter) => chapter.docId)),
      ]);
      const restoredReference =
        viewState?.referenceDocId && allDocIds.has(viewState.referenceDocId)
          ? viewState.referenceDocId
          : null;
      set({
        tree,
        loading: false,
        splitOpen: Boolean(viewState?.isSplit && restoredReference),
        referenceDocId: restoredReference,
        splitRatio: clampSplitRatio(viewState?.splitRatio ?? 0.46),
        sidebarCollapsed: viewState?.sidebarCollapsed ?? get().sidebarCollapsed,
        collapsedVolumeIds: viewState?.collapsedVolumeIds ?? get().collapsedVolumeIds,
      });
      if (tree.repaired.length > 0) {
        toast(`目录已自愈 ${tree.repaired.length} 处，章节内容未受影响`, 'warning');
      }
      // 自动打开第一篇可用文档，便于立刻落笔。
      const first = tree.drafts[0]?.docId ?? tree.volumes[0]?.chapters[0]?.docId ?? null;
      if (first) await get().setActiveDoc(first);
      syncOpenDocsToWatcher(get());

      // 加载作品级设定台与手账数据（不阻塞正文打开）。
      void useStudioStore.getState().loadForBook(workspacePath(), bookId, tree.title);
      void useJournalStore.getState().loadForBook(workspacePath(), bookId, tree.title);

      // 若已关联云备份目录且开启打开检测，进入作品时自动做一次轻量一致检查。
      const sync = useSyncStore.getState();
      if (sync.overview.cloudPath && sync.overview.checkOnOpen) {
        void sync.refreshOverview(true, { promptUpdates: true });
      }
    } catch (error) {
      set({ loading: false });
      toast(`打开作品失败：${describeError(error)}`, 'danger');
    }
  },

  requestCloseBook: async (force = false) => {
    if (!force && useSyncStore.getState().hasBlockingConflicts()) {
      useUiStore.getState().openModal({
        type: useSyncStore.getState().externalDeleted.length > 0 ? 'external-deleted' : 'sync-conflict',
      });
      return false;
    }

    const currentId = get().activeDocId;
    const referenceId = get().splitOpen ? get().referenceDocId : null;
    const sessionStore = useDocumentSessionStore.getState();
    if (!force && currentId) {
      await sessionStore.commitPendingTitle(currentId, async (id, title) => {
        await get().rename({ nodeType: 'doc', nodeId: id, title, silentToast: true });
      });
      const flush = await sessionStore.flushBeforeSwitch(currentId);
      if (!flush.ok) {
        useUiStore.getState().openModal({
          type: 'unsaved-switch-guard',
          targetDocId: null,
          targetAction: 'back-library',
          errorMessage: flush.error ?? '当前章节未能成功保存',
        });
        return false;
      }
      // 关闭作品前按日滚动策略留存自动快照（净变动达阈值才真正写入）。
      await maybeAutoSnapshotForDoc(currentId);
      if (referenceId && referenceId !== currentId) await maybeAutoSnapshotForDoc(referenceId);
    }
    const result = force ? { allSaved: true, failed: [] } : await sessionStore.flushAllDirty();
    await useStudioStore.getState().flushAllPending();
    await useJournalStore.getState().flushAllPending();
    if (!result.allSaved) {
      const firstFail = result.failed[0];
      useUiStore.getState().openModal({
        type: 'unsaved-switch-guard',
        targetDocId: null,
        targetAction: 'back-library',
        errorMessage: firstFail ? describeError(firstFail.error) : '存在未能落盘的章节',
      });
      return false;
    }
    await useAppStore.getState().refreshWorkspace();
    get().closeBook();
    return true;
  },

  closeBook: () => {
    void stopBookWatcher().catch(() => {});
    void setWatcherOpenDocs([]).catch(() => {});
    useStudioStore.getState().clearBook();
    useJournalStore.getState().clearBook();
    useDocumentSessionStore.getState().clearBookSessions();
    useUiStore.getState().setDrawer('none');
    useUiStore.getState().closeFindPanel();
    useUiStore.getState().closeGlobalSearch();
    set({
      bookId: null,
      tree: null,
      activeDocId: null,
      document: null,
      trash: null,
      trashOpen: false,
      trashPreview: null,
      restoreGuidance: null,
      splitOpen: false,
      referenceDocId: null,
      caretPane: 'main',
      focusMode: false,
      layoutSnapshot: null,
    });
  },

  refresh: async () => {
    const bookId = get().bookId;
    if (!bookId) return;
    try {
      const tree = await getBookTree(workspacePath(), bookId);
      set({ tree });
    } catch (error) {
      toast(`刷新目录失败：${describeError(error)}`, 'danger');
    }
  },

  setActiveDoc: async (docId, options) => {
    const pane = options?.pane ?? 'main';
    const previousDocId = pane === 'reference' ? get().referenceDocId : get().activeDocId;
    const sessionStore = useDocumentSessionStore.getState();

    // `flushPrevious: false` 用于“已知原文档刚保存过”的场景（如删除后的相邻切换），跳过重复刷盘。
    const flushPrevious = options?.flushPrevious ?? true;
    if (previousDocId === docId && pane === 'main' && get().document?.docId === docId) {
      return true;
    }

    if (flushPrevious && previousDocId && previousDocId !== docId) {
      await sessionStore.commitPendingTitle(previousDocId, async (id, title) => {
        await get().rename({ nodeType: 'doc', nodeId: id, title, silentToast: true });
      });
      await useJournalStore.getState().flushAllPending();
      const flush = await sessionStore.flushBeforeSwitch(previousDocId);
      if (!flush.ok) {
        useUiStore.getState().openModal({
          type: 'unsaved-switch-guard',
          targetDocId: docId,
          targetAction: 'switch-doc',
          errorMessage: flush.error ?? '保存失败，请处理后再切换章节',
        });
        return false;
      }
      // 离开章节是「按日滚动自动快照」的核心触发时机之一（正文已落盘，快照口径才准确）。
      await maybeAutoSnapshotForDoc(previousDocId);
    }

    if (!docId) {
      if (pane === 'reference') {
        set({ referenceDocId: null, splitOpen: false });
      } else {
        sessionStore.setActiveDocId(null);
        set({ activeDocId: null, document: null });
      }
      syncOpenDocsToWatcher(get());
      return true;
    }
    const bookId = get().bookId;
    if (!bookId) return false;
    if (pane === 'reference') set({ referenceDocId: docId });
    else set({ activeDocId: docId, documentLoading: true });
    try {
      const document = await sessionStore.loadDocument(workspacePath(), bookId, docId);
      // 快速连点时只接受最后一次选择的结果。
      if (pane === 'reference' ? get().referenceDocId === docId : get().activeDocId === docId) {
        if (pane === 'main') set({ document, documentLoading: false });
        else set({ activeDocId: get().activeDocId });
        syncOpenDocsToWatcher(get());
        await maybeAutoSnapshotForDoc(docId);
        return true;
      }
      return false;
    } catch (error) {
      set({ documentLoading: false });
      toast(`读取章节失败：${describeError(error)}`, 'danger');
      return false;
    }
  },

  openSplit: async () => {
    if (get().splitOpen && get().referenceDocId) return;
    const candidate = get().referenceDocId ?? pickReferenceCandidate(get());
    if (!candidate) {
      toast('这部作品还没有可以对照的文档', 'info');
      return;
    }
    set({ splitOpen: true });
    await get().setReferenceDoc(candidate);
    syncOpenDocsToWatcher(get());
    get().persistBookViewState();
  },

  closeSplit: () => {
    set({ splitOpen: false });
    syncOpenDocsToWatcher(get());
    get().persistBookViewState();
  },

  toggleSplit: async () => {
    if (get().splitOpen) get().closeSplit();
    else await get().openSplit();
  },

  setReferenceDoc: async (docId) => {
    if (!docId) {
      set({ referenceDocId: null });
      get().persistBookViewState();
      return;
    }
    await get().setActiveDoc(docId, { pane: 'reference' });
    get().persistBookViewState();
  },

  setSplitRatio: (ratio) => {
    set({ splitRatio: clampSplitRatio(ratio) });
  },

  setCaretPane: (pane) => {
    if (get().caretPane === pane) return;
    set({ caretPane: pane });
  },

  openDocFromTree: async (docId) => {
    const { splitOpen, caretPane, activeDocId, referenceDocId } = get();
    // 单栏：只有一个落点。
    if (!splitOpen) {
      if (activeDocId === docId) return;
      await get().setActiveDoc(docId);
      return;
    }
    // 双栏：换掉「光标所在的那一栏」；目标栏已是该文档则跳过。
    if (caretPane === 'reference' && referenceDocId) {
      if (referenceDocId === docId) return;
      await get().setActiveDoc(docId, { pane: 'reference' });
      return;
    }
    if (activeDocId === docId) return;
    await get().setActiveDoc(docId);
  },

  persistBookViewState: () => {
    const { bookId, splitOpen, referenceDocId, splitRatio, sidebarCollapsed, collapsedVolumeIds } =
      get();
    const workspace = useAppStore.getState().workspace;
    if (!bookId || !workspace) return;
    const run = () =>
      saveBookViewState(workspace.workspacePath, bookId, {
        isSplit: splitOpen,
        referenceDocId,
        splitRatio,
        sidebarCollapsed,
        collapsedVolumeIds,
      }).catch(() => {
        // 视图记忆失败不打扰写作，下次打开回落到默认布局。
      });
    void run();
  },

  enterFocusMode: () => {
    if (get().focusMode) return;
    set({
      focusMode: true,
      layoutSnapshot: {
        sidebarCollapsed: get().sidebarCollapsed,
        splitOpen: get().splitOpen,
        referenceDocId: get().referenceDocId,
        splitRatio: get().splitRatio,
      },
    });
    useUiStore.getState().setDrawer('none');
    // 专注模式隐去系统标题栏，换取无干扰的纯净画布；失败不阻断沉浸写作。
    void setMainWindowDecorations(false).catch(() => {});
  },

  exitFocusMode: () => {
    const snapshot = get().layoutSnapshot;
    if (!get().focusMode) return;
    set({
      focusMode: false,
      layoutSnapshot: null,
      ...(snapshot
        ? {
            sidebarCollapsed: snapshot.sidebarCollapsed,
            splitOpen: snapshot.splitOpen,
            referenceDocId: snapshot.referenceDocId,
            splitRatio: snapshot.splitRatio,
          }
        : {}),
    });
    // 无论走哪条退出路径都必须恢复原生标题栏，否则窗口会失去系统关闭入口。
    void setMainWindowDecorations(true).catch(() => {});
  },

  toggleFocusMode: () => {
    if (get().focusMode) get().exitFocusMode();
    else get().enterFocusMode();
  },

  openDocAtMatch: async (docId, paragraphIndex, utf16Offset, utf16Len) => {
    const sessionStore = useDocumentSessionStore.getState();
    sessionStore.setPendingJump({ docId, paragraphIndex, utf16Offset, utf16Len });
    const switched = await get().setActiveDoc(docId);
    if (!switched) {
      sessionStore.setPendingJump(null);
    }
  },

  syncDocWordCount: (docId, wordCount) => {
    set((state) => {
      if (!state.tree) return state;
      return {
        tree: {
          ...state.tree,
          drafts: state.tree.drafts.map((d) =>
            d.docId === docId ? { ...d, wordCount, countedBaseline: wordCount } : d,
          ),
          volumes: state.tree.volumes.map((v) => ({
            ...v,
            chapters: v.chapters.map((c) =>
              c.docId === docId ? { ...c, wordCount, countedBaseline: wordCount } : c,
            ),
          })),
        },
      };
    });
  },

  toggleVolume: (volumeId) => {
    const collapsed = get().collapsedVolumeIds;
    set({
      collapsedVolumeIds: collapsed.includes(volumeId)
        ? collapsed.filter((id) => id !== volumeId)
        : [...collapsed, volumeId],
    });
    get().persistBookViewState();
  },

  toggleDrafts: () => set({ draftsCollapsed: !get().draftsCollapsed }),

  setSidebarCollapsed: (collapsed) => {
    set({ sidebarCollapsed: collapsed });
    get().persistBookViewState();
  },

  addVolume: async (title) => {
    const bookId = get().bookId;
    if (!bookId) return;
    set({ busy: true });
    try {
      const tree = await createVolumeIpc(workspacePath(), bookId, title);
      set({ tree });
      toast(`已新建卷《${title}》`, 'success');
    } catch (error) {
      toast(`新建卷失败：${describeError(error)}`, 'danger');
    } finally {
      set({ busy: false });
    }
  },

  addDoc: async (parentType, volumeId, title) => {
    const bookId = get().bookId;
    if (!bookId) return null;
    set({ busy: true });
    try {
      const tree = await createDocNode(workspacePath(), bookId, parentType, volumeId, title);
      set({ tree });
      // 新建即选中并自动聚焦独立标题栏，保证起笔连贯。
      const created =
        parentType === 'drafts'
          ? tree.drafts[tree.drafts.length - 1]
          : tree.volumes.find((volume) => volume.volumeId === volumeId)?.chapters.at(-1);
      if (parentType === 'volume' && volumeId) {
        set({
          collapsedVolumeIds: get().collapsedVolumeIds.filter((id) => id !== volumeId),
        });
      } else {
        set({ draftsCollapsed: false });
      }
      if (created) {
        await get().setActiveDoc(created.docId);
        useDocumentSessionStore.getState().requestFocusTitle();
      }
      return created?.docId ?? null;
    } catch (error) {
      toast(`新建失败：${describeError(error)}`, 'danger');
      return null;
    } finally {
      set({ busy: false });
    }
  },

  rename: async (input) => {
    const bookId = get().bookId;
    if (!bookId) return;
    set({ busy: true });
    try {
      const tree = await renameNode(workspacePath(), bookId, {
        nodeType: input.nodeType,
        nodeId: input.nodeId,
        title: input.title,
      });
      set({ tree });
      // 仅同步会话中的显示标题，绝不重载覆盖内存正在编辑的正文与撤销栈。
      if (input.nodeType === 'doc') {
        const updatedNode =
          tree.drafts.find((d) => d.docId === input.nodeId) ??
          tree.volumes.flatMap((v) => v.chapters).find((c) => c.docId === input.nodeId);
        if (updatedNode) {
          useDocumentSessionStore.getState().syncTitleFromTree(input.nodeId, updatedNode.title);
          if (get().document?.docId === input.nodeId) {
            set((state) => ({
              document: state.document ? { ...state.document, title: updatedNode.title } : null,
            }));
          }
        }
      }
      await useAppStore.getState().refreshWorkspace();
      if (!input.silentToast) {
        toast('已重命名', 'success');
      }
    } catch (error) {
      toast(`重命名失败：${describeError(error)}`, 'danger');
      throw error;
    } finally {
      set({ busy: false });
    }
  },

  move: async (input) => {
    const bookId = get().bookId;
    if (!bookId) return;
    // 移动前若目标文档正在编辑且 Dirty，先确保落盘。
    if (input.nodeType === 'doc') {
      const flush = await useDocumentSessionStore.getState().flushBeforeSwitch(input.nodeId);
      if (!flush.ok) {
        toast(`移动前保存失败：${flush.error ?? '未知错误'}`, 'danger');
        return;
      }
    }
    set({ busy: true });
    try {
      const tree = await reorderOrMoveNodes(workspacePath(), bookId, input);
      set({ tree });
    } catch (error) {
      toast(`移动失败：${describeError(error)}`, 'danger');
    } finally {
      set({ busy: false });
    }
  },

  removeDoc: async (docId) => {
    const bookId = get().bookId;
    const tree = get().tree;
    if (!bookId || !tree) return;
    const title = docTitle(tree, docId);
    const isActive = get().activeDocId === docId;
    if (isActive) {
      await useDocumentSessionStore.getState().flushBeforeSwitch(docId);
      // 删除属于“非手工码字批量事件”：先按日策略留存快照，避免作者后悔。
      await maybeAutoSnapshotForDoc(docId);
    }
    set({ busy: true });
    try {
      const nextTree = await softDeleteNode(workspacePath(), bookId, docId);
      useDocumentSessionStore.getState().evictDocs([docId]);
      set({
        tree: nextTree,
        ...(get().referenceDocId === docId ? { referenceDocId: null, splitOpen: false } : {}),
      });
      if (isActive) {
        const candidate = nextDocId(nextTree, docId);
        set({ activeDocId: null, document: null });
        if (candidate) await get().setActiveDoc(candidate, { flushPrevious: false });
      }
      await useAppStore.getState().refreshWorkspace();
      toast(`《${title}》已移入回收站，可在回收站恢复`, 'info');
    } catch (error) {
      toast(`删除失败：${describeError(error)}`, 'danger');
    } finally {
      set({ busy: false });
    }
  },

  removeVolume: async (volumeId) => {
    const bookId = get().bookId;
    const oldTree = get().tree;
    if (!bookId) return;
    const removedDocIds =
      oldTree?.volumes.find((v) => v.volumeId === volumeId)?.chapters.map((c) => c.docId) ?? [];
    const activeDocId = get().activeDocId;
    if (activeDocId && removedDocIds.includes(activeDocId)) {
      await useDocumentSessionStore.getState().flushBeforeSwitch(activeDocId);
    }
    set({ busy: true });
    try {
      const tree = await softDeleteVolume(workspacePath(), bookId, volumeId);
      useDocumentSessionStore.getState().evictDocs(removedDocIds);
      set({
        tree,
        ...(get().referenceDocId && removedDocIds.includes(get().referenceDocId ?? '')
          ? { referenceDocId: null, splitOpen: false }
          : {}),
      });
      const stillExists =
        activeDocId !== null &&
        (tree.drafts.some((doc) => doc.docId === activeDocId) ||
          tree.volumes.some((volume) => volume.chapters.some((doc) => doc.docId === activeDocId)));
      if (!stillExists) {
        const next = tree.drafts[0]?.docId ?? tree.volumes[0]?.chapters[0]?.docId ?? null;
        set({ activeDocId: null, document: null });
        if (next) await get().setActiveDoc(next, { flushPrevious: false });
      }
      await useAppStore.getState().refreshWorkspace();
      toast('整卷已移入回收站', 'info');
    } catch (error) {
      toast(`删除卷失败：${describeError(error)}`, 'danger');
    } finally {
      set({ busy: false });
    }
  },

  openTrash: async () => {
    const bookId = get().bookId;
    if (!bookId) return;
    useUiStore.getState().setDrawer('trash');
    set({ trashOpen: true, trashLoading: true });
    try {
      const listing = await listTrash(workspacePath(), bookId);
      set({ trash: listing, trashLoading: false });
      if (listing.autoPurged > 0) {
        toast(`已自动清理 ${listing.autoPurged} 条超过 180 天的条目`, 'info');
      }
    } catch (error) {
      set({ trashLoading: false });
      toast(`读取回收站失败：${describeError(error)}`, 'danger');
    }
  },

  closeTrash: () => {
    if (useUiStore.getState().drawer === 'trash') {
      useUiStore.getState().setDrawer('none');
    }
    set({ trashOpen: false, trashPreview: null, restoreGuidance: null });
  },

  previewTrash: async (trashId) => {
    const bookId = get().bookId;
    if (!bookId) return;
    try {
      const preview = await previewTrashItem(workspacePath(), bookId, trashId);
      set({ trashPreview: preview });
    } catch (error) {
      toast(`预览失败：${describeError(error)}`, 'danger');
    }
  },

  closeTrashPreview: () => set({ trashPreview: null, restoreGuidance: null }),

  restoreTrash: async (input) => {
    const bookId = get().bookId;
    if (!bookId) return;
    set({ busy: true });
    try {
      const result = await restoreTrashItemIpc(workspacePath(), bookId, input);
      set({ tree: result.tree, trashPreview: null, restoreGuidance: null });
      await get().openTrash();
      await useAppStore.getState().refreshWorkspace();
      if (result.docId) await get().setActiveDoc(result.docId);
      toast(result.message, 'success');
    } catch (error) {
      toast(`恢复失败：${describeError(error)}`, 'danger');
    } finally {
      set({ busy: false });
    }
  },

  requestRestoreGuidance: async (trashId) => {
    const bookId = get().bookId;
    if (!bookId) return null;
    try {
      const guidance = await getRestoreGuidance(workspacePath(), bookId, trashId);
      set({ restoreGuidance: guidance });
      return guidance;
    } catch (error) {
      toast(`读取恢复去向失败：${describeError(error)}`, 'danger');
      return null;
    }
  },

  clearRestoreGuidance: () => set({ restoreGuidance: null }),

  purgeTrash: async (trashIds) => {
    const bookId = get().bookId;
    if (!bookId) return 0;
    set({ busy: true });
    try {
      const result = await purgeTrashItemsIpc(workspacePath(), bookId, trashIds);
      set({ trashPreview: null });
      await get().openTrash();
      toast(`已彻底删除 ${result.removed} 条`, 'success');
      return result.removed;
    } catch (error) {
      toast(`彻底删除失败：${describeError(error)}`, 'danger');
      return 0;
    } finally {
      set({ busy: false });
    }
  },

  clearTrash: async () => {
    const bookId = get().bookId;
    if (!bookId) return 0;
    set({ busy: true });
    try {
      const result = await emptyTrashIpc(workspacePath(), bookId);
      set({ trashPreview: null });
      await get().openTrash();
      toast(`回收站已清空，共删除 ${result.removed} 条`, 'success');
      return result.removed;
    } catch (error) {
      toast(`清空失败：${describeError(error)}`, 'danger');
      return 0;
    } finally {
      set({ busy: false });
    }
  },
}));

/** 供组件判断某个文档是否为当前选中。 */
export function isActiveDoc(activeDocId: string | null, doc: { docId: string }): boolean {
  return activeDocId === doc.docId;
}

/** 回收站条目展示用：把后端 `TrashItem` 收敛成列表渲染需要的字段。 */
export function toTrashRow(item: TrashItem): {
  id: string;
  title: string;
  kindLabel: string;
  location: string;
  remainingDays: number;
} {
  return {
    id: item.trashId,
    title: item.title,
    kindLabel: item.kind === 'draft' ? '草稿' : item.kind === 'chapter' ? '章节' : '整卷',
    location: item.location,
    remainingDays: item.remainingDays,
  };
}

registerDocSavedListener((docId, wordCount) => {
  useWorkbenchStore.getState().syncDocWordCount(docId, wordCount);
});
