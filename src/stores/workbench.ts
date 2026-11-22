/**
 * 工作台 Store（M2）：三段式目录树、卷章草稿增删改移动、导入与回收站。
 *
 * 依赖方向：`useWorkbenchStore` → `services/ipc`；不直接触碰文件系统。
 * 所有写操作都以 Rust 返回的最新 `BookTree` 覆盖本地状态，保证界面顺序与磁盘一致。
 */

import { create } from 'zustand';

import {
  createDocNode,
  createVolume as createVolumeIpc,
  emptyTrash as emptyTrashIpc,
  getBookTree,
  getRestoreGuidance,
  listTrash,
  previewTrashItem,
  purgeTrashItems as purgeTrashItemsIpc,
  readDocument,
  renameNode,
  reorderOrMoveNodes,
  restoreTrashItem as restoreTrashItemIpc,
  softDeleteNode,
  softDeleteVolume,
} from '@/services/ipc';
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
import { useAppStore, toast } from '@/stores';

/** 拖拽落点：文档可以落到草稿箱、某个卷的指定位置。 */
export interface DropTarget {
  parentType: NodeParentType;
  volumeId: string | null;
  /** 插入位置（从 0 开始）；`null` 表示末尾。 */
  index: number | null;
}

interface WorkbenchState {
  bookId: string | null;
  tree: BookTree | null;
  loading: boolean;
  /** 正在打开的文档与正文（M2 为只读预览）。 */
  activeDocId: string | null;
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
  closeBook: () => void;
  refresh: () => Promise<void>;
  setActiveDoc: (docId: string | null) => Promise<void>;
  toggleVolume: (volumeId: string) => void;
  toggleDrafts: () => void;
  setSidebarCollapsed: (collapsed: boolean) => void;

  addVolume: (title: string) => Promise<void>;
  addDoc: (parentType: NodeParentType, volumeId: string | null, title: string) => Promise<string | null>;
  rename: (input: { nodeType: 'volume' | 'doc'; nodeId: string; title: string }) => Promise<void>;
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
    set({ loading: true, bookId, tree: null, activeDocId: null, document: null });
    try {
      const tree = await getBookTree(workspacePath(), bookId);
      set({ tree, loading: false });
      if (tree.repaired.length > 0) {
        toast(`目录已自愈 ${tree.repaired.length} 处，章节内容未受影响`, 'warning');
      }
      // 自动打开第一篇可用文档，便于立刻看到内容。
      const first = tree.drafts[0]?.docId ?? tree.volumes[0]?.chapters[0]?.docId ?? null;
      if (first) await get().setActiveDoc(first);
    } catch (error) {
      set({ loading: false });
      toast(`打开作品失败：${describeError(error)}`, 'danger');
    }
  },

  closeBook: () => {
    set({
      bookId: null,
      tree: null,
      activeDocId: null,
      document: null,
      trash: null,
      trashOpen: false,
      trashPreview: null,
      restoreGuidance: null,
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

  setActiveDoc: async (docId) => {
    if (!docId) {
      set({ activeDocId: null, document: null });
      return;
    }
    const bookId = get().bookId;
    if (!bookId) return;
    set({ activeDocId: docId, documentLoading: true });
    try {
      const document = await readDocument(workspacePath(), bookId, docId);
      // 快速连点时只接受最后一次选择的结果。
      if (get().activeDocId === docId) {
        set({ document, documentLoading: false });
      }
    } catch (error) {
      set({ documentLoading: false });
      toast(`读取章节失败：${describeError(error)}`, 'danger');
    }
  },

  toggleVolume: (volumeId) => {
    const collapsed = get().collapsedVolumeIds;
    set({
      collapsedVolumeIds: collapsed.includes(volumeId)
        ? collapsed.filter((id) => id !== volumeId)
        : [...collapsed, volumeId],
    });
  },

  toggleDrafts: () => set({ draftsCollapsed: !get().draftsCollapsed }),

  setSidebarCollapsed: (collapsed) => set({ sidebarCollapsed: collapsed }),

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
      // 新建即选中，符合“新建后自动聚焦”的约定。
      const created =
        parentType === 'drafts'
          ? tree.drafts[tree.drafts.length - 1]
          : tree.volumes.find((volume) => volume.volumeId === volumeId)?.chapters.at(-1);
      if (created) await get().setActiveDoc(created.docId);
      if (parentType === 'volume' && volumeId) {
        set({
          collapsedVolumeIds: get().collapsedVolumeIds.filter((id) => id !== volumeId),
        });
      } else {
        set({ draftsCollapsed: false });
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
      const tree = await renameNode(workspacePath(), bookId, input);
      set({ tree });
      // 标题联动：当前文档标题也要同步刷新。
      const activeDocId = get().activeDocId;
      if (activeDocId && input.nodeType === 'doc' && activeDocId === input.nodeId) {
        await get().setActiveDoc(activeDocId);
      } else {
        await useAppStore.getState().refreshWorkspace();
      }
      toast('已重命名', 'success');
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
    set({ busy: true });
    try {
      const nextTree = await softDeleteNode(workspacePath(), bookId, docId);
      set({ tree: nextTree });
      if (isActive) {
        const candidate = nextDocId(nextTree, docId);
        set({ activeDocId: null, document: null });
        if (candidate) await get().setActiveDoc(candidate);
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
    if (!bookId) return;
    set({ busy: true });
    try {
      const tree = await softDeleteVolume(workspacePath(), bookId, volumeId);
      set({ tree });
      // 当前打开的文档若属于被删卷，切换到首篇可用文档。
      const activeDocId = get().activeDocId;
      const stillExists =
        activeDocId !== null &&
        tree.volumes.some((volume) => volume.chapters.some((doc) => doc.docId === activeDocId));
      if (!stillExists) {
        const next = tree.drafts[0]?.docId ?? tree.volumes[0]?.chapters[0]?.docId ?? null;
        set({ activeDocId: null, document: null });
        if (next) await get().setActiveDoc(next);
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

  closeTrash: () => set({ trashOpen: false, trashPreview: null, restoreGuidance: null }),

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
