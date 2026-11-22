/**
 * IPC 调用封装：所有磁盘操作都必须经过这里进入 Rust 内核。
 * 前端严禁直接使用 `@tauri-apps/plugin-fs` 或拼接物理路径。
 */

import { invoke } from '@tauri-apps/api/core';
import { open } from '@tauri-apps/plugin-dialog';

import type {
  AppConfig,
  BookMeta,
  BookSummary,
  BookTree,
  BookUpdate,
  BootstrapResult,
  CreateBookInput,
  DocumentBody,
  ExecuteImportInput,
  ImportPreview,
  ImportPreviewInput,
  ImportReport,
  MoveNodeInput,
  PathProbeResult,
  PurgeResult,
  RemoveBookResult,
  RenameNodeInput,
  RestoreGuidance,
  RestoreInput,
  RestoreResult,
  ThemeId,
  TrashListing,
  TrashPreview,
  WorkspaceSnapshot,
  WorkspaceState,
} from '@/types/ipc';

/** 判断是否运行在 Tauri 容器内（浏览器直开 Vite 时为 false）。 */
export function isTauriRuntime(): boolean {
  return typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
}

/**
 * 浏览器预览模式下允许走演示数据的开关。
 *
 * 目的：`pnpm dev` 直接在浏览器里打开时可以检查界面与交互。
 * 生产构建与真实桌面端永远走 Rust IPC，不存在演示分支。
 */
const PREVIEW_MODE = import.meta.env.DEV && !isTauriRuntime();

const PREVIEW_KEY = 'mewse:preview-workspace';
const PREVIEW_KEY_INIT = 'mewse:preview-first-launch';

async function previewCall<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const demo = await import('@/services/demo');
  const { DEMO_CONFIG, demoBootstrap, demoWorkspace } = demo;
  // 预览模式下用 session 标记模拟“首次启动”，便于截图校验引导页。
  const firstLaunch =
    PREVIEW_KEY_INIT in sessionStorage ? sessionStorage.getItem(PREVIEW_KEY_INIT) === '1' : false;

  /** 预览模式的工作台状态：内存中维护，足以检查界面与交互。 */
  const previewState = (() => {
    const globalKey = '__mewsePreviewWorkbench';
    const holder = window as unknown as Record<string, PreviewWorkbench | undefined>;
    if (!holder[globalKey]) {
      holder[globalKey] = { tree: structuredClone(demo.DEMO_TREE), trash: demo.demoTrash() };
    }
    return holder[globalKey];
  })();

  switch (command) {
    case 'bootstrap_app': {
      const base = demoBootstrap();
      return {
        ...base,
        workspace: firstLaunch ? null : base.workspace,
        isFirstLaunch: firstLaunch,
      } as T;
    }
    case 'get_app_config':
      return DEMO_CONFIG as T;
    case 'update_theme': {
      const theme = String(args?.theme ?? 'paper');
      DEMO_CONFIG.theme = theme;
      return { ...DEMO_CONFIG, theme } as T;
    }
    case 'select_or_create_workspace':
    case 'switch_workspace': {
      const path = String(args?.path ?? '');
      sessionStorage.setItem(PREVIEW_KEY, path);
      return { ...demoWorkspace(), workspacePath: path } as T;
    }
    case 'list_books_cmd':
      return demoWorkspace().books as T;
    case 'probe_workspace_path':
      return { exists: false, isDir: false, writable: false } as T;
    case 'remember_opened_book_cmd':
    case 'get_workspace_state':
      return demoBootstrap().workspaceState as T;
    case 'get_book_tree':
      return structuredClone(previewState.tree) as T;
    case 'read_document_cmd':
      return {
        docId: String(args?.docId ?? ''),
        title: previewState.tree.volumes[0]?.chapters[0]?.title ?? '',
        wordCount: 357,
        content: demo.demoDocument(String(args?.docId ?? '')),
      } as T;
    case 'list_trash_cmd':
      return structuredClone(previewState.trash) as T;
    case 'preview_trash_cmd': {
      const item = previewState.trash.items.find((row) => row.trashId === args?.trashId);
      return {
        item,
        content: '这条内容已经被移入回收站，恢复后即可继续编辑。',
      } as T;
    }
    case 'preview_import_cmd':
      return demo.demoImportPreview() as T;
    default:
      throw new Error(`预览模式暂不支持命令：${command}`);
  }
}

interface PreviewWorkbench {
  tree: import('@/types/ipc').BookTree;
  trash: import('@/types/ipc').TrashListing;
}

async function call<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  if (PREVIEW_MODE) return previewCall<T>(command, args);
  if (!isTauriRuntime()) {
    throw new Error('当前环境不在 Mewse 桌面端内，无法访问本地书库');
  }
  return invoke<T>(command, args);
}

/* ------------------------------ 应用与书库 ------------------------------ */

export const bootstrapApp = (): Promise<BootstrapResult> => call('bootstrap_app');

export const selectOrCreateWorkspace = (path: string): Promise<WorkspaceSnapshot> =>
  call('select_or_create_workspace', { path });

export const switchWorkspace = (path: string): Promise<WorkspaceSnapshot> =>
  call('switch_workspace', { path });

export const probeWorkspacePath = (path: string): Promise<PathProbeResult> =>
  call('probe_workspace_path', { path });

export const getWorkspaceState = (workspacePath: string): Promise<WorkspaceState> =>
  call('get_workspace_state', { workspacePath });

export const rememberOpenedBook = (
  workspacePath: string,
  bookId: string | null,
): Promise<WorkspaceState> =>
  call('remember_opened_book_cmd', { workspacePath, bookId });

/* -------------------------------- 书架 -------------------------------- */

export const listBooks = (workspacePath: string): Promise<BookSummary[]> =>
  call('list_books_cmd', { workspacePath });

export const createBook = (
  workspacePath: string,
  input: CreateBookInput,
): Promise<BookSummary> => call('create_book_cmd', { workspacePath, input });

export const updateBookMeta = (
  workspacePath: string,
  bookId: string,
  patch: BookUpdate,
): Promise<BookSummary> => call('update_book_meta', { workspacePath, bookId, patch });

export const deleteOrRemoveBook = (
  workspacePath: string,
  bookId: string,
  deleteLocalFiles: boolean,
): Promise<RemoveBookResult> =>
  call('delete_or_remove_book', { workspacePath, bookId, deleteLocalFiles });

export const getBookDetail = (workspacePath: string, bookId: string): Promise<BookMeta> =>
  call('get_book_detail', { workspacePath, bookId });

/* ------------------------------ 全局设置 ------------------------------ */

export const getAppConfig = (): Promise<AppConfig> => call('get_app_config');

export const updateTheme = (theme: ThemeId): Promise<AppConfig> =>
  call('update_theme', { theme });

/* ------------------------------ 系统对话框 ------------------------------ */

/** 打开目录选择器；用户取消时返回 `null`。 */
export async function pickDirectory(options?: {
  title?: string;
  defaultPath?: string;
}): Promise<string | null> {
  if (!isTauriRuntime()) return null;
  const selected = await open({
    directory: true,
    multiple: false,
    title: options?.title ?? '选择书库目录',
    defaultPath: options?.defaultPath,
  });
  return typeof selected === 'string' ? selected : null;
}

/** 打开多选文件选择器（仅 `.txt`）；用户取消时返回空数组。 */
export async function pickTextFiles(options?: {
  title?: string;
  defaultPath?: string;
}): Promise<string[]> {
  if (!isTauriRuntime()) return [];
  const selected = await open({
    multiple: true,
    directory: false,
    filters: [{ name: '纯文本', extensions: ['txt'] }],
    title: options?.title ?? '选择要导入的 .txt 文件',
    defaultPath: options?.defaultPath,
  });
  if (Array.isArray(selected)) return selected.filter((item): item is string => typeof item === 'string');
  return typeof selected === 'string' ? [selected] : [];
}

/* ------------------------------ 工作台目录树 ------------------------------ */

export const getBookTree = (workspacePath: string, bookId: string): Promise<BookTree> =>
  call('get_book_tree', { workspacePath, bookId });

export const createVolume = (
  workspacePath: string,
  bookId: string,
  title: string,
): Promise<BookTree> => call('create_volume_cmd', { workspacePath, bookId, title });

export const createDocNode = (
  workspacePath: string,
  bookId: string,
  parentType: 'drafts' | 'volume',
  volumeId: string | null,
  title: string,
): Promise<BookTree> =>
  call('create_doc_node', { workspacePath, bookId, parentType, volumeId, title });

export const renameNode = (
  workspacePath: string,
  bookId: string,
  input: RenameNodeInput,
): Promise<BookTree> => call('rename_node', { workspacePath, bookId, input });

export const reorderOrMoveNodes = (
  workspacePath: string,
  bookId: string,
  input: MoveNodeInput,
): Promise<BookTree> => call('reorder_or_move_nodes', { workspacePath, bookId, input });

export const readDocument = (
  workspacePath: string,
  bookId: string,
  docId: string,
): Promise<DocumentBody> => call('read_document_cmd', { workspacePath, bookId, docId });

export const softDeleteNode = (
  workspacePath: string,
  bookId: string,
  docId: string,
): Promise<BookTree> => call('soft_delete_node', { workspacePath, bookId, docId });

export const softDeleteVolume = (
  workspacePath: string,
  bookId: string,
  volumeId: string,
): Promise<BookTree> =>
  call('soft_delete_volume_cmd', { workspacePath, bookId, volumeId });

/* -------------------------------- 回收站 -------------------------------- */

export const listTrash = (workspacePath: string, bookId: string): Promise<TrashListing> =>
  call('list_trash_cmd', { workspacePath, bookId });

export const previewTrashItem = (
  workspacePath: string,
  bookId: string,
  trashId: string,
): Promise<TrashPreview> => call('preview_trash_cmd', { workspacePath, bookId, trashId });

export const getRestoreGuidance = (
  workspacePath: string,
  bookId: string,
  trashId: string,
): Promise<RestoreGuidance> =>
  call('get_restore_guidance', { workspacePath, bookId, trashId });

export const restoreTrashItem = (
  workspacePath: string,
  bookId: string,
  input: RestoreInput,
): Promise<RestoreResult> =>
  call('restore_trash_item_cmd', { workspacePath, bookId, input });

export const purgeTrashItems = (
  workspacePath: string,
  bookId: string,
  trashIds: string[],
): Promise<PurgeResult> =>
  call('purge_trash_items_cmd', { workspacePath, bookId, trashIds });

export const emptyTrash = (workspacePath: string, bookId: string): Promise<PurgeResult> =>
  call('empty_trash_cmd', { workspacePath, bookId });

/* --------------------------------- 导入 --------------------------------- */

export const previewImport = (input: ImportPreviewInput): Promise<ImportPreview> =>
  call('preview_import_cmd', { input });

export const executeImport = (
  workspacePath: string,
  input: ExecuteImportInput,
): Promise<ImportReport> => call('execute_import_cmd', { workspacePath, input });

export const getBookMeta = (workspacePath: string, bookId: string): Promise<BookMeta> =>
  call('get_book_meta', { workspacePath, bookId });
