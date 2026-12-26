/**
 * Zustand 领域 Store 群：
 * - `useAppStore`：启动阶段、书库挂载、视图路由、全局错误；
 * - `useLibraryStore`：书架列表与作品 CRUD 动作；
 * - `useSettingsStore`：护眼主题、阅读排版变量、发布预设与系统字体列表；
 * - `useUiStore`：弹窗/抽屉/浮层互斥栈与 Toast。
 *
 * 依赖方向严格单向：Settings → App → Library，Ui 仅被页面消费。
 */

import { create } from 'zustand';

import {
  bootstrapApp,
  createBook as createBookIpc,
  deleteOrRemoveBook,
  importWorkspaceFromCloud as importWorkspaceFromCloudIpc,
  listBooks,
  listSystemFonts,
  selectOrCreateWorkspace,
  switchWorkspace,
  updateBookMeta,
  updateMascotPrefs as updateMascotPrefsIpc,
  updatePublishPreset as updatePublishPresetIpc,
  updateTheme,
  updateTypography as updateTypographyIpc,
} from '@/services/ipc';
import { useAssistantStore } from '@/stores/assistant';
import { useJournalStore } from '@/stores/journal';
import { useMuseStore } from '@/stores/muse';
import { useStudioStore } from '@/stores/studio';
import { useSyncStore } from '@/stores/sync';
import type {
  AppConfig,
  BookStatus,
  BookSummary,
  BookUpdate,
  CloudWorkspaceImportResult,
  CoverPresetId,
  CreateBookInput,
  FontInfo,
  MascotPrefs,
  PublishPreset,
  ThemeId,
  Typography,
  WorkspaceSnapshot,
} from '@/types/ipc';
import { describeError, THEME_IDS } from '@/types/ipc';

/* ============================== 设置 Store ============================== */

export const DEFAULT_TYPOGRAPHY: Typography = {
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

export const DEFAULT_PUBLISH_PRESET: PublishPreset = {
  indentFullWidth: true,
  blankLineBetweenParagraphs: false,
  prependTitle: false,
  dividerStyle: '———',
};

export const DEFAULT_MASCOT_PREFS: MascotPrefs = {
  visible: true,
  edge: 'right',
  offsetYRatio: 0.86,
};

function normalizeMascotPrefs(raw?: Partial<MascotPrefs> | null): MascotPrefs {
  const edge = raw?.edge === 'left' ? 'left' : 'right';
  const ratio =
    typeof raw?.offsetYRatio === 'number' && Number.isFinite(raw.offsetYRatio)
      ? Math.max(0.06, Math.min(0.94, Math.round(raw.offsetYRatio * 10_000) / 10_000))
      : DEFAULT_MASCOT_PREFS.offsetYRatio;
  return {
    visible: raw?.visible ?? DEFAULT_MASCOT_PREFS.visible,
    edge,
    offsetYRatio: ratio,
  };
}

const DEFAULT_FONT_CSS = "'Noto Serif CJK SC', 'Source Han Serif SC', 'Songti SC', SimSun, serif";

const PRESET_FONT_CSS: Record<string, string> = {
  'serif-noto': DEFAULT_FONT_CSS,
  sans: "'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', sans-serif",
  kai: "KaiTi, 'STKaiti', 'Kaiti SC', serif",
  fangsong: "FangSong, 'STFangsong', 'Fangsong SC', serif",
};

interface SettingsState {
  config: AppConfig | null;
  theme: ThemeId;
  typography: Typography;
  publishPreset: PublishPreset;
  mascotPrefs: MascotPrefs;
  systemFonts: FontInfo[];
  fontsLoaded: boolean;
  setInitialConfig: (config: AppConfig) => void;
  setTheme: (theme: ThemeId) => Promise<void>;
  applyThemeToDom: (theme: ThemeId, options?: { animate?: boolean }) => void;
  loadSystemFonts: () => Promise<FontInfo[]>;
  updateTypography: (patch: Partial<Typography>) => void;
  updatePublishPreset: (patch: Partial<PublishPreset>) => void;
  applyMascotPrefsFromConfig: (raw?: Partial<MascotPrefs> | null) => void;
  updateMascotPrefs: (patch: Partial<MascotPrefs>, immediate?: boolean) => void;
}

function normalizeTheme(raw: string): ThemeId {
  return (THEME_IDS as readonly string[]).includes(raw) ? (raw as ThemeId) : 'paper';
}

function resolveEditorFontCss(typography: Typography, systemFonts: FontInfo[]): string {
  if (typography.customFontName && typography.customFontName.trim().length > 0) {
    const matched = systemFonts.find(
      (f) => f.id === typography.fontFamily || f.displayName === typography.customFontName,
    );
    if (matched) return matched.cssFamily;
    const escaped = typography.customFontName.trim().replace(/'/g, "\\'");
    return `'${escaped}', serif`;
  }
  const byId = systemFonts.find((f) => f.id === typography.fontFamily);
  if (byId) return byId.cssFamily;
  const presetCss = PRESET_FONT_CSS[typography.fontFamily];
  if (presetCss) {
    return presetCss;
  }
  if (typography.fontFamily.startsWith('system:')) {
    const raw = typography.fontFamily.slice('system:'.length).replace(/'/g, "\\'");
    return `'${raw}', serif`;
  }
  return DEFAULT_FONT_CSS;
}

/** 把排版设置即时写入 CSS 变量与文档级类名，绝不污染底层文稿。 */
export function applyTypographyToDom(typography: Typography, systemFonts: FontInfo[] = []): void {
  if (typeof document === 'undefined') return;
  const root = document.documentElement;
  root.style.setProperty('--editor-font', resolveEditorFontCss(typography, systemFonts));
  root.style.setProperty('--font-size', `${typography.fontSize}px`);
  root.style.setProperty('--line-height', String(typography.lineHeight));
  root.style.setProperty('--para-gap', `${typography.paragraphGap}em`);
  root.style.setProperty('--measure', `${typography.measureWidth}px`);
  root.classList.toggle('no-indent', !typography.autoIndent);
  root.classList.toggle('no-dialogue', !typography.dialogueHighlight);
}

let typographySaveTimer: number | null = null;
let presetSaveTimer: number | null = null;
let mascotSaveTimer: number | null = null;
let themeTransitionTimer: number | null = null;

const THEME_META_COLORS: Record<ThemeId, string> = {
  paper: '#f6f1e7',
  white: '#f4f6f9',
  green: '#ecf2ea',
  dark: '#151b23',
  rain: '#1d1a16',
  theater: '#1b1822',
};

/**
 * 首帧主题缓存键：`index.html` 的 `<head>` 内联脚本会同步读取它，
 * 在样式表与 JS 加载之前把 `data-theme` 设成上次使用的主题，避免深色主题闪白。
 * 键名与 `index.html` 中的读取逻辑必须保持一致。
 */
const THEME_CACHE_KEY = 'mewse:theme';

function cacheTheme(theme: ThemeId): void {
  try {
    window.localStorage.setItem(THEME_CACHE_KEY, theme);
  } catch {
    // localStorage 不可用（隐私模式 / 配额不足）时静默跳过，仅影响首帧观感。
  }
}

export const useSettingsStore = create<SettingsState>((set, get) => ({
  config: null,
  theme: 'paper',
  typography: DEFAULT_TYPOGRAPHY,
  publishPreset: DEFAULT_PUBLISH_PRESET,
  mascotPrefs: DEFAULT_MASCOT_PREFS,
  systemFonts: [],
  fontsLoaded: false,

  applyThemeToDom: (theme, options) => {
    if (typeof document === 'undefined') return;
    const root = document.documentElement;
    if (options?.animate && typeof window !== 'undefined') {
      root.classList.add('theme-transitioning');
      if (themeTransitionTimer !== null) {
        window.clearTimeout(themeTransitionTimer);
      }
      themeTransitionTimer = window.setTimeout(() => {
        themeTransitionTimer = null;
        root.classList.remove('theme-transitioning');
      }, 240);
    }
    root.dataset.theme = theme;
    cacheTheme(theme);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', THEME_META_COLORS[theme]);
  },

  setInitialConfig: (config) => {
    const theme = normalizeTheme(config.theme);
    const typography = { ...DEFAULT_TYPOGRAPHY, ...config.typography };
    const publishPreset = { ...DEFAULT_PUBLISH_PRESET, ...config.publishPreset };
    get().applyThemeToDom(theme);
    applyTypographyToDom(typography, get().systemFonts);
    useStudioStore.getState().applyPrefsFromConfig(config.studioPrefs);
    useJournalStore.getState().applyPrefsFromConfig(config.journalPrefs);
    const journalDockedOpen =
      Boolean(config.journalPrefs?.open) && (config.journalPrefs?.mode ?? 'docked') !== 'floating';
    const assistantDockedOpen =
      Boolean(config.assistantPrefs?.open) &&
      (config.assistantPrefs?.mode ?? 'docked') !== 'floating';
    const assistantPrefs =
      journalDockedOpen && assistantDockedOpen && config.assistantPrefs
        ? { ...config.assistantPrefs, open: false }
        : config.assistantPrefs;
    useAssistantStore.getState().applyPrefsFromConfig(assistantPrefs);
    const anyMainDockedOpen =
      Boolean(config.studioPrefs?.mode !== 'floating') ||
      journalDockedOpen ||
      (Boolean(assistantPrefs?.open) && (assistantPrefs?.mode ?? 'docked') !== 'floating');
    const museDockedOpen =
      Boolean(config.musePrefs?.open) && (config.musePrefs?.mode ?? 'docked') !== 'floating';
    const musePrefs =
      anyMainDockedOpen && museDockedOpen && config.musePrefs
        ? { ...config.musePrefs, open: false }
        : config.musePrefs;
    useMuseStore.getState().applyPrefsFromConfig(musePrefs);
    const mascotPrefs = normalizeMascotPrefs(config.mascotPrefs);
    set({ config, theme, typography, publishPreset, mascotPrefs });
  },

  setTheme: async (theme) => {
    const previous = get().theme;
    // 先行应用到 DOM 并开启短时柔和过渡，写盘失败再回滚。
    get().applyThemeToDom(theme, { animate: true });
    set({ theme });
    try {
      const config = await updateTheme(theme);
      set({ config });
    } catch (error) {
      get().applyThemeToDom(previous, { animate: true });
      set({ theme: previous });
      throw error;
    }
  },

  loadSystemFonts: async () => {
    if (get().fontsLoaded && get().systemFonts.length > 0) {
      return get().systemFonts;
    }
    try {
      const fonts = await listSystemFonts();
      set({ systemFonts: fonts, fontsLoaded: true });
      applyTypographyToDom(get().typography, fonts);
      return fonts;
    } catch {
      return get().systemFonts;
    }
  },

  updateTypography: (patch) => {
    const next: Typography = { ...get().typography, ...patch };
    applyTypographyToDom(next, get().systemFonts);
    set({ typography: next });
    if (typeof window === 'undefined') return;
    if (typographySaveTimer !== null) {
      window.clearTimeout(typographySaveTimer);
    }
    typographySaveTimer = window.setTimeout(() => {
      typographySaveTimer = null;
      void updateTypographyIpc(get().typography)
        .then((config) => set({ config }))
        .catch(() => {
          // 忽略偶发写盘异常，界面状态保持在内存
        });
    }, 450);
  },

  updatePublishPreset: (patch) => {
    const next: PublishPreset = { ...get().publishPreset, ...patch };
    set({ publishPreset: next });
    if (typeof window === 'undefined') return;
    if (presetSaveTimer !== null) {
      window.clearTimeout(presetSaveTimer);
    }
    presetSaveTimer = window.setTimeout(() => {
      presetSaveTimer = null;
      void updatePublishPresetIpc(get().publishPreset)
        .then((config) => set({ config }))
        .catch(() => {
          // ignore
        });
    }, 250);
  },

  applyMascotPrefsFromConfig: (raw) => {
    if (!raw) return;
    set({ mascotPrefs: normalizeMascotPrefs(raw) });
  },

  updateMascotPrefs: (patch, immediate = false) => {
    const next = normalizeMascotPrefs({ ...get().mascotPrefs, ...patch });
    set({ mascotPrefs: next });
    if (mascotSaveTimer !== null && typeof window !== 'undefined') {
      window.clearTimeout(mascotSaveTimer);
      mascotSaveTimer = null;
    }
    const persist = () => {
      mascotSaveTimer = null;
      void updateMascotPrefsIpc(get().mascotPrefs)
        .then((config) => set({ config }))
        .catch(() => {
          // 忽略偶发写盘异常，界面状态保持在内存
        });
    };
    if (immediate || typeof window === 'undefined') {
      persist();
    } else {
      mascotSaveTimer = window.setTimeout(persist, 300);
    }
  },
}));

/* ================================ UI Store =============================== */

export type ToastTone = 'info' | 'success' | 'warning' | 'danger';

export interface ToastAction {
  label: string;
  onClick: () => void;
}

export interface ToastItem {
  id: number;
  message: string;
  tone: ToastTone;
  action?: ToastAction;
}

export type DrawerKind = 'none' | 'typography' | 'settings' | 'trash' | 'history';
export type PopoverKind = 'none' | 'theme' | 'word-stats' | 'sync';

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
  | {
      type: 'import-preview';
      sourcePath: string;
      mode: 'folder_as_book' | 'chapters';
      bookId?: string | null;
      targetVolumeId?: string | null;
    }
  | { type: 'purge-trash'; trashIds: string[]; titles: string[] }
  | { type: 'empty-trash'; count: number }
  /* ---- M3 编辑器与单章交付 ---- */
  | { type: 'export-chapter'; docId: string; title: string; content: string }
  | {
      type: 'unsaved-switch-guard';
      targetDocId: string | null;
      targetAction: 'switch-doc' | 'back-library';
      errorMessage: string;
    }
  | {
      type: 'close-flush-error';
      failures: Array<{ docId: string; title: string; message: string }>;
    }
  /* ---- M4 快照与码字日历 ---- */
  | {
      type: 'snapshot-diff';
      docId: string;
      snapId: string;
      /** 打开对比时正在编辑的实时正文（可能尚未落盘）。 */
      currentContent: string;
      title: string;
    }
  | { type: 'heatmap'; bookId: string | null; bookTitle: string }
  /* ---- M5 云同步与外部冲突 ---- */
  | { type: 'import-cloud-workspace' }
  | { type: 'cloud-updates' }
  | { type: 'sync-conflict' }
  | { type: 'unlink-cloud' }
  | { type: 'external-deleted' }
  /* ---- V3 阶段一：AI 模型设置 ---- */
  | { type: 'llm-settings' };

interface UiState {
  modal: ModalKind;
  drawer: DrawerKind;
  popover: PopoverKind;
  globalSearchOpen: boolean;
  findPanelOpen: boolean;
  findShowReplace: boolean;
  /** 历史快照抽屉的失效计数器：回退/新建后自增以触发重新拉取。 */
  historyRefreshToken: number;
  toasts: ToastItem[];
  openModal: (modal: Exclude<ModalKind, { type: 'none' }>) => void;
  closeModal: () => void;
  setDrawer: (drawer: DrawerKind) => void;
  setPopover: (popover: PopoverKind) => void;
  openGlobalSearch: () => void;
  closeGlobalSearch: () => void;
  openFindPanel: (withReplace?: boolean) => void;
  closeFindPanel: () => void;
  closeTopOverlay: () => boolean;
  setHistoryRefreshToken: () => void;
  pushToast: (message: string, tone?: ToastTone, action?: ToastAction) => void;
  dismissToast: (id: number) => void;
}

let toastSeq = 0;

export const useUiStore = create<UiState>((set, get) => ({
  modal: { type: 'none' },
  drawer: 'none',
  popover: 'none',
  globalSearchOpen: false,
  findPanelOpen: false,
  findShowReplace: false,
  historyRefreshToken: 0,
  toasts: [],

  openModal: (modal) =>
    set({
      modal,
      popover: 'none',
      globalSearchOpen: false,
    }),
  closeModal: () => set({ modal: { type: 'none' } }),

  setDrawer: (drawer) =>
    set({
      drawer,
      popover: 'none',
      globalSearchOpen: false,
    }),

  setPopover: (popover) =>
    set((state) => ({
      popover: state.popover === popover ? 'none' : popover,
    })),

  openGlobalSearch: () =>
    set({
      globalSearchOpen: true,
      popover: 'none',
      drawer: 'none',
    }),
  closeGlobalSearch: () => set({ globalSearchOpen: false }),

  openFindPanel: (withReplace = false) =>
    set({
      findPanelOpen: true,
      findShowReplace: withReplace,
      popover: 'none',
      globalSearchOpen: false,
    }),
  closeFindPanel: () => set({ findPanelOpen: false, findShowReplace: false }),

  /** 按优先级关闭最顶层浮层，若消费了关闭则返回 `true`。 */
  closeTopOverlay: () => {
    const state = get();
    if (state.modal.type !== 'none') {
      set({ modal: { type: 'none' } });
      return true;
    }
    if (state.globalSearchOpen) {
      set({ globalSearchOpen: false });
      return true;
    }
    if (state.popover !== 'none') {
      set({ popover: 'none' });
      return true;
    }
    if (state.findPanelOpen) {
      set({ findPanelOpen: false, findShowReplace: false });
      return true;
    }
    if (state.drawer !== 'none') {
      set({ drawer: 'none' });
      return true;
    }
    return false;
  },

  setHistoryRefreshToken: () => set((state) => ({ historyRefreshToken: state.historyRefreshToken + 1 })),

  pushToast: (message, tone = 'info', action) => {
    const id = ++toastSeq;
    set((state) => ({ toasts: [...state.toasts, { id, message, tone, action }].slice(-3) }));
    if (typeof window !== 'undefined') {
      const ttl = action ? 5200 : 3200;
      window.setTimeout(() => get().dismissToast(id), ttl);
    }
  },

  dismissToast: (id) =>
    set((state) => ({ toasts: state.toasts.filter((toast) => toast.id !== id) })),
}));

/** 便捷函数：业务层无需关心 toast id。 */
export function toast(message: string, tone: ToastTone = 'info', action?: ToastAction): void {
  useUiStore.getState().pushToast(message, tone, action);
}

/* =============================== 应用 Store ============================== */

export type AppRoute = 'booting' | 'onboarding' | 'library' | 'workbench' | 'error';

/**
 * 启动引导的单次执行句柄。
 *
 * React 严格模式会重复触发挂载 effect，若不加保护会并发执行两次 `bootstrap`：
 * 两个线程同时挂载同一书库，清理残留临时文件（`cleanup_temp_artifacts`）时会误删
 * 另一线程刚写好、尚未 `rename` 的 `.mewse.tmp`，导致 `rename` 报 os error 2。
 * 因此这里复用同一个在途 Promise，保证引导只执行一次。
 */
let bootInFlight: Promise<void> | null = null;

interface AppState {
  route: AppRoute;
  bootError: string | null;
  workspace: WorkspaceSnapshot | null;
  busy: boolean;
  boot: () => Promise<void>;
  chooseWorkspace: (path: string) => Promise<void>;
  switchToWorkspace: (path: string) => Promise<void>;
  importFromCloud: (cloudPath: string, localTargetPath: string) => Promise<CloudWorkspaceImportResult>;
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
    if (bootInFlight) return bootInFlight;
    set({ route: 'booting', bootError: null });
    bootInFlight = (async () => {
      try {
        const result = await bootstrapApp();
        useSettingsStore.getState().setInitialConfig(result.config);
        void useSettingsStore.getState().loadSystemFonts();
        if (result.workspace) {
          set({ workspace: result.workspace, route: 'library' });
          void useAssistantStore.getState().loadForWorkspace(result.workspace.workspacePath);
          const checkOnOpen = result.workspaceState?.syncTarget?.checkOnOpen ?? true;
          void useSyncStore
            .getState()
            .onWorkspaceMounted(result.workspace.workspacePath, checkOnOpen);
        } else {
          useAssistantStore.getState().clearWorkspace();
          set({ workspace: null, route: 'onboarding' });
        }
      } catch (error) {
        set({ route: 'error', bootError: describeError(error) });
      } finally {
        bootInFlight = null;
      }
    })();
    return bootInFlight;
  },

  chooseWorkspace: async (path) => {
    set({ busy: true });
    try {
      const snapshot = await selectOrCreateWorkspace(path);
      set({ workspace: snapshot, route: 'library', bootError: null });
      void useAssistantStore.getState().loadForWorkspace(snapshot.workspacePath);
      toast(`已挂载书库：${snapshot.workspacePath}`, 'success');
      const sync = useSyncStore.getState();
      sync.resetForWorkspaceSwitch();
      void sync.onWorkspaceMounted(snapshot.workspacePath, false);
    } finally {
      set({ busy: false });
    }
  },

  switchToWorkspace: async (path) => {
    const current = get().workspace?.workspacePath;
    if (current === path) return;
    if (useSyncStore.getState().hasBlockingConflicts()) {
      useUiStore.getState().openModal({
        type: useSyncStore.getState().externalDeleted.length > 0 ? 'external-deleted' : 'sync-conflict',
      });
      throw { code: 'UNRESOLVED_CONFLICT_BLOCKING' };
    }
    set({ busy: true });
    try {
      await useAssistantStore.getState().flushAllPending();
      const snapshot = await switchWorkspace(path);
      useAssistantStore.getState().clearWorkspace();
      void useAssistantStore.getState().loadForWorkspace(snapshot.workspacePath);
      set({ workspace: snapshot, route: 'library' });
      useSyncStore.getState().resetForWorkspaceSwitch();
      void useSyncStore.getState().onWorkspaceMounted(snapshot.workspacePath, true);
      toast(`已切换到书库：${snapshot.workspacePath}`, 'success');
    } finally {
      set({ busy: false });
    }
  },

  importFromCloud: async (cloudPath, localTargetPath) => {
    set({ busy: true });
    try {
      const res = await importWorkspaceFromCloudIpc(cloudPath, localTargetPath);
      useSettingsStore.getState().setInitialConfig(res.config);
      set({ workspace: res.workspace, route: 'library', bootError: null });
      void useAssistantStore.getState().loadForWorkspace(res.workspace.workspacePath);
      await useSyncStore.getState().applyOverview(res.syncOverview);
      toast(`已从云端导入 ${res.importedBooks} 部作品至 ${res.workspace.workspacePath}，并自动关联云备份目录`, 'success');
      return res;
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
