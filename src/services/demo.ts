/**
 * 浏览器预览用的演示数据。
 *
 * 仅在 **非 Tauri 运行时**（`pnpm dev` 直接在浏览器打开）下启用，
 * 让界面与交互可以在浏览器里被检查；真实桌面端永远走 Rust IPC，绝不分叉业务逻辑。
 */
import type { AppConfig, BookSummary, BootstrapResult, WorkspaceSnapshot } from '@/types/ipc';

const now = Date.now();
const minute = 60 * 1000;
const hour = 60 * minute;
const day = 24 * hour;

export const DEMO_CONFIG: AppConfig = {
  schemaVersion: 1,
  deviceId: 'dev-preview1',
  deviceLabel: 'Preview',
  lastWorkspacePath: 'D:/Writing/MewseLibrary',
  recentWorkspaces: [
    { path: 'D:/Writing/MewseLibrary', lastOpenedAt: now - hour },
    { path: 'D:/Writing/Archive', lastOpenedAt: now - day * 9 },
  ],
  theme: 'paper',
  typography: {
    fontFamily: 'serif-noto',
    customFontName: null,
    fontSize: 19,
    lineHeight: 2,
    paragraphGap: 1.05,
    measureWidth: 680,
    autoIndent: true,
    dialogueHighlight: true,
    typewriterScroll: false,
  },
  publishPreset: {
    indentFullWidth: true,
    blankLineBetweenParagraphs: false,
    prependTitle: false,
    dividerStyle: '———',
  },
  window: { width: 1360, height: 860, maximized: false, splitRatio: 0.46 },
};

export const DEMO_BOOKS: BookSummary[] = [
  {
    bookId: 'book-demo01',
    title: '雾港来信',
    author: '林见夏',
    summary: '一座不存在的港口，一封迟到二十年的信。',
    status: 'serializing',
    coverPreset: 'tide',
    wordCount: 128460,
    docCount: 42,
    volumeCount: 3,
    createdAt: now - day * 210,
    updatedAt: now - minute * 12,
    folderPath: 'D:/Writing/MewseLibrary/雾港来信',
  },
  {
    bookId: 'book-demo02',
    title: '山间邮局',
    author: '林见夏',
    summary: '每一个无人认领的包裹，都装着一段人生。',
    status: 'serializing',
    coverPreset: 'mountain',
    wordCount: 36218,
    docCount: 15,
    volumeCount: 2,
    createdAt: now - day * 98,
    updatedAt: now - day,
    folderPath: 'D:/Writing/MewseLibrary/山间邮局',
  },
  {
    bookId: 'book-demo03',
    title: '夏日修补店',
    author: '林见夏',
    summary: '修得好旧物，却未必修得好遗憾。',
    status: 'completed',
    coverPreset: 'summer',
    wordCount: 82905,
    docCount: 28,
    volumeCount: 2,
    createdAt: now - day * 420,
    updatedAt: now - day * 130,
    folderPath: 'D:/Writing/MewseLibrary/夏日修补店',
  },
];

export function demoWorkspace(): WorkspaceSnapshot {
  return {
    workspacePath: 'D:/Writing/MewseLibrary',
    books: DEMO_BOOKS,
    totalWordCount: DEMO_BOOKS.reduce((sum, book) => sum + book.wordCount, 0),
    cleanedTempFiles: 0,
    staleRecentPaths: [],
  };
}

export function demoBootstrap(): BootstrapResult {
  return {
    config: DEMO_CONFIG,
    workspace: demoWorkspace(),
    workspaceState: {
      schemaVersion: 1,
      syncTarget: null,
      lastOpenedBookId: null,
      bookViewStates: {},
    },
    isFirstLaunch: false,
  };
}
