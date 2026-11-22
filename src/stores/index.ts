/**
 * Zustand 领域 Store 群（M1 范围）：
 * - `useAppStore`：启动阶段、书库挂载、视图路由、全局错误；
 * - `useLibraryStore`：书架列表与作品 CRUD 动作；
 * - `useSettingsStore`：护眼主题与排版变量，立即作用于 `<html data-theme>`；
 * - `useUiStore`：弹窗/浮层互斥栈与 Toast。
 *
 * 依赖方向严格单向：Settings → App → Library，Ui 仅被页面消费。
 */

import { create } from 'zustand';

import {
  bootstrapApp,
  createBook as createBookIpc,
  deleteOrRemoveBook,
  listBooks,
  selectOrCreateWorkspace,
  switchWorkspace,
  updateBookMeta,
  updateTheme,
} from '@/services/ipc';
import type {
  AppConfig,
  BookStatus,
  BookSummary,
  BookUpdate,
  CoverPresetId,
  CreateBookInput,
  ThemeId,
  Typography,
  WorkspaceSnapshot,
} from '@/types/ipc';
import { describeError, THEME_IDS } from '@/types/ipc';

/* ============================== 设置 Store ============================== */

interface SettingsState {
  config: AppConfig | null;
  theme: ThemeId;
  typography: Typography | null;
  setInitialConfig: (config: AppConfig) => void;
  setTheme: (theme: ThemeId) => Promise<void>;
  applyThemeToDom: (theme: ThemeId) => void;
}

const DEFAULT_TYPOGRAPHY: Typography = {
  fontFamily: 'serif-noto',
  customFontName: null,
  fontSize: 19,
  lineHeight: 2,
  paragraphGap: 1.05,
  measureWidth: 680,
  autoIndent: true,
  dialogueHighlight: true,
  typewriterScroll: false,
};

function normalizeTheme(raw: string): ThemeId {
  return (THEME_IDS as readonly string[]).includes(raw) ? (raw as ThemeId) : 'paper';
}

/** 把排版设置写入 CSS 变量，供书架与后续工作台共用。 */
function applyTypographyToDom(typography: Typography): void {
  const root = document.documentElement;
  root.style.setProperty('--font-size', `${typography.fontSize}px`);
  root.style.setProperty('--line-height', String(typography.lineHeight));
  root.style.setProperty('--para-gap', `${typography.paragraphGap}em`);
  root.style.setProperty('--measure', `${typography.measureWidth}px`);
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  config: null,
  theme: 'paper',
  typography: null,

  applyThemeToDom: (theme) => {
    document.documentElement.dataset.theme = theme;
    const meta = document.querySelector('meta[name="theme-color"]');
    const colors: Record<ThemeId, string> = {
      paper: '#f7f7f3',
      white: '#f6f7f7',
      green: '#eff3eb',
      dark: '#232824',
    };
    if (meta) meta.setAttribute('content', colors[theme]);
  },

  setInitialConfig: (config) => {
    const theme = normalizeTheme(config.theme);
    get().applyThemeToDom(theme);
    applyTypographyToDom(config.typography);
    set({ config, theme, typography: config.typography });
  },

  setTheme: async (theme) => {
    const previous = get().theme;
    // 先行应用到 DOM，保证切换即时无闪烁；写盘失败再回滚。
    get().applyThemeToDom(theme);
    set({ theme });
    try {
      const config = await updateTheme(theme);
      set({ config });
    } catch (error) {
      get().applyThemeToDom(previous);
      set({ theme: previous });
      throw error;
    }
  },
}));

/* ================================ UI Store =============================== */

export type ToastTone = 'info' | 'success' | 'warning' | 'danger';

export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
}

export type ModalKind =
  | { type: 'none' }
  | { type: 'create-book' }
  | { type: 'edit-book'; book: BookSummary }
  | { type: 'remove-book'; book: BookSummary }
  | { type: 'delete-book'; book: BookSummary }
  | { type: 'switch-workspace' }
  /* ---- M2 工作台 ---- */
  | { type: 'new-volume' }
  | {
      type: 'new-doc';
      parentType: 'drafts' | 'volume';
      volumeId: string | null;
      volumeTitle: string;
    }
  | {
      type: 'confirm-delete-volume';
      volumeId: string;
      title: string;
      chapterCount: number;
    }
  | { type: 'import-preview'; sourcePath: string; mode: 'folder_as_book' | 'chapters';
      bookId?: string | null; targetVolumeId?: string | null }
  | { type: 'purge-trash'; trashIds: string[]; titles: string[] }
  | { type: 'empty-trash'; count: number };

interface UiState {
  modal: ModalKind;
  toasts: ToastItem[];
  openModal: (modal: Exclude<ModalKind, { type: 'none' }>) => void;
  closeModal: () => void;
  pushToast: (message: string, tone?: ToastTone) => void;
  dismissToast: (id: number) => void;
}

let toastSeq = 0;

export const useUiStore = create<UiState>((set, get) => ({
  modal: { type: 'none' },
  toasts: [],

  openModal: (modal) => set({ modal }),
  closeModal: () => set({ modal: { type: 'none' } }),

  pushToast: (message, tone = 'info') => {
    const id = ++toastSeq;
    set((state) => ({ toasts: [...state.toasts, { id, message, tone }].slice(-3) }));
    window.setTimeout(() => get().dismissToast(id), 3200);
  },

  dismissToast: (id) =>
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),
}));

/** 便捷函数：业务层无需关心 toast id。 */
export function toast(message: string, tone: ToastTone = 'info'): void {
  useUiStore.getState().pushToast(message, tone);
}

/* =============================== 应用 Store ============================== */

export type AppRoute = 'booting' | 'onboarding' | 'library' | 'workbench' | 'error';

interface AppState {
  route: AppRoute;
  bootError: string | null;
  workspace: WorkspaceSnapshot | null;
  busy: boolean;
  boot: () => Promise<void>;
  chooseWorkspace: (path: string) => Promise<void>;
  switchToWorkspace: (path: string) => Promise<void>;
  refreshWorkspace: () => Promise<void>;
  enterLibrary: () => void;
  enterWorkbench: () => void;
  goOnboarding: () => void;
}

export const useAppStore = create<AppState>((set, get) => ({
  route: 'booting',
  bootError: null,
  workspace: null,
  busy: false,

  boot: async () => {
    set({ route: 'booting', bootError: null });
    try {
      const result = await bootstrapApp();
      useSettingsStore.getState().setInitialConfig(result.config);
      if (result.workspace) {
        set({ workspace: result.workspace, route: 'library' });
      } else {
        set({ workspace: null, route: 'onboarding' });
      }
    } catch (error) {
      set({ route: 'error', bootError: describeError(error) });
    }
  },

  chooseWorkspace: async (path) => {
    set({ busy: true });
    try {
      const snapshot = await selectOrCreateWorkspace(path);
      set({ workspace: snapshot, route: 'library', bootError: null });
      toast(`已挂载书库：${snapshot.workspacePath}`, 'success');
    } finally {
      set({ busy: false });
    }
  },

  switchToWorkspace: async (path) => {
    const current = get().workspace?.workspacePath;
    if (current === path) return;
    set({ busy: true });
    try {
      const snapshot = await switchWorkspace(path);
      set({ workspace: snapshot, route: 'library' });
      toast(`已切换到书库：${snapshot.workspacePath}`, 'success');
    } finally {
      set({ busy: false });
    }
  },

  refreshWorkspace: async () => {
    const workspace = get().workspace;
    if (!workspace) return;
    const books = await listBooks(workspace.workspacePath);
    set({
      workspace: {
        ...workspace,
        books,
        totalWordCount: books.reduce((sum, book) => sum + book.wordCount, 0),
      },
    });
  },

  enterLibrary: () => set({ route: 'library' }),
  enterWorkbench: () => set({ route: 'workbench' }),
  goOnboarding: () => set({ route: 'onboarding' }),
}));

/* ============================== 书架 Store ============================== */

interface LibraryState {
  submitting: boolean;
  createBook: (input: CreateBookInput) => Promise<BookSummary>;
  updateBook: (bookId: string, patch: BookUpdate) => Promise<BookSummary>;
  removeBook: (bookId: string, deleteFiles: boolean) => Promise<void>;
}

export const useLibraryStore = create<LibraryState>((set) => ({
  submitting: false,

  createBook: async (input) => {
    const workspace = useAppStore.getState().workspace;
    if (!workspace) throw new Error('尚未挂载书库');
    set({ submitting: true });
    try {
      const created = await createBookIpc(workspace.workspacePath, input);
      await useAppStore.getState().refreshWorkspace();
      return created;
    } finally {
      set({ submitting: false });
    }
  },

  updateBook: async (bookId, patch) => {
    const workspace = useAppStore.getState().workspace;
    if (!workspace) throw new Error('尚未挂载书库');
    set({ submitting: true });
    try {
      const updated = await updateBookMeta(workspace.workspacePath, bookId, patch);
      await useAppStore.getState().refreshWorkspace();
      return updated;
    } finally {
      set({ submitting: false });
    }
  },

  removeBook: async (bookId, deleteFiles) => {
    const workspace = useAppStore.getState().workspace;
    if (!workspace) throw new Error('尚未挂载书库');
    set({ submitting: true });
    try {
      await deleteOrRemoveBook(workspace.workspacePath, bookId, deleteFiles);
      await useAppStore.getState().refreshWorkspace();
    } finally {
      set({ submitting: false });
    }
  },
}));

/** 新建作品弹窗的默认状态（供表单组件复用）。 */
export const DEFAULT_NEW_BOOK: {
  status: BookStatus;
  coverPreset: CoverPresetId;
} = {
  status: 'serializing',
  coverPreset: 'tide',
};

export { DEFAULT_TYPOGRAPHY };
