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
  BookUpdate,
  BootstrapResult,
  CreateBookInput,
  PathProbeResult,
  RemoveBookResult,
  ThemeId,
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
  const { DEMO_CONFIG, demoBootstrap, demoWorkspace } = await import('@/services/demo');
  // 预览模式下用 session 标记模拟“首次启动”，便于截图校验引导页。
  const firstLaunch =
    PREVIEW_KEY_INIT in sessionStorage ? sessionStorage.getItem(PREVIEW_KEY_INIT) === '1' : false;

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
    default:
      throw new Error(`预览模式暂不支持命令：${command}`);
  }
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
