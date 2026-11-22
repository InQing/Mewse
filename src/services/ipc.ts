/**
 * IPC 调用封装：所有磁盘操作都必须经过这里进入 Rust 内核。
 * 前端严禁直接使用 `@tauri-apps/plugin-fs` 或拼接物理路径。
 */

import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';

import { countTextWords } from '@/editor/wordCount';
import type {
  AppConfig,
  BookMeta,
  BookSummary,
  BookTree,
  BookUpdate,
  BootstrapResult,
  CreateBookInput,
  DocCursor,
  DocNode,
  DocumentBody,
  ExecuteImportInput,
  ExportChapterInput,
  ExportChapterResult,
  FlushResult,
  FontInfo,
  ImportPreview,
  ImportPreviewInput,
  ImportReport,
  MoveNodeInput,
  PathProbeResult,
  PublishPreset,
  PurgeResult,
  RemoveBookResult,
  RenameNodeInput,
  RestoreGuidance,
  RestoreInput,
  RestoreResult,
  SaveDocumentInput,
  SaveDocumentResult,
  SearchDirtyOverride,
  SearchMatch,
  ThemeId,
  TrashListing,
  TrashPreview,
  Typography,
  WordStatsSummary,
  WorkspaceSnapshot,
  WorkspaceState,
} from '@/types/ipc';
import { formatForPublish, formatForPure } from '@/utils/publishFormat';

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

interface PreviewWorkbench {
  tree: BookTree;
  trash: TrashListing;
  docs: Record<string, string>;
  cursors: Record<string, DocCursor>;
  todayDeltas: Record<string, number>;
  baseline: Record<string, number>;
}

function findPreviewNode(
  tree: BookTree,
  docId: string,
): { node: DocNode; parentType: 'drafts' | 'volume'; volumeId: string | null; location: string } | null {
  const draft = tree.drafts.find((item) => item.docId === docId);
  if (draft) {
    return { node: draft, parentType: 'drafts', volumeId: null, location: '灵感与草稿箱' };
  }
  for (const volume of tree.volumes) {
    const chapter = volume.chapters.find((item) => item.docId === docId);
    if (chapter) {
      return {
        node: chapter,
        parentType: 'volume',
        volumeId: volume.volumeId,
        location: volume.title,
      };
    }
  }
  return null;
}

async function previewCall<T>(command: string, args?: Record<string, unknown>): Promise<T> {
  const demo = await import('@/services/demo');
  const { DEMO_CONFIG, DEMO_FONTS, demoBootstrap, demoWorkspace } = demo;
  // 预览模式下用 session 标记模拟“首次启动”，便于截图校验引导页。
  const firstLaunch =
    PREVIEW_KEY_INIT in sessionStorage ? sessionStorage.getItem(PREVIEW_KEY_INIT) === '1' : false;

  const previewState = (() => {
    const globalKey = '__mewsePreviewWorkbench';
    const holder = window as unknown as Record<string, PreviewWorkbench | undefined>;
    if (!holder[globalKey]) {
      const tree = structuredClone(demo.DEMO_TREE);
      const docs: Record<string, string> = {};
      const baseline: Record<string, number> = {};
      for (const d of tree.drafts) {
        const text = demo.demoDocument(d.docId);
        docs[d.docId] = text;
        const w = countTextWords(text).effective;
        d.wordCount = w;
        d.countedBaseline = w;
        baseline[d.docId] = w;
      }
      for (const vol of tree.volumes) {
        for (const c of vol.chapters) {
          const text = demo.demoDocument(c.docId);
          docs[c.docId] = text;
          const w = countTextWords(text).effective;
          c.wordCount = w;
          c.countedBaseline = w;
          baseline[c.docId] = w;
        }
      }
      holder[globalKey] = {
        tree,
        trash: demo.demoTrash(),
        docs,
        cursors: {},
        todayDeltas: { 'doc-ch-5': 1284 },
        baseline,
      };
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
    case 'update_typography_cmd': {
      const typography = args?.typography as Typography;
      DEMO_CONFIG.typography = typography;
      return { ...DEMO_CONFIG, typography } as T;
    }
    case 'update_publish_preset_cmd': {
      const preset = args?.preset as PublishPreset;
      DEMO_CONFIG.publishPreset = preset;
      return { ...DEMO_CONFIG, publishPreset: preset } as T;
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
    case 'create_volume_cmd': {
      const title = String(args?.title ?? '新卷');
      const order = previewState.tree.volumes.length + 1;
      previewState.tree.volumes.push({
        volumeId: `vol-preview-${Date.now()}`,
        title,
        folderName: `${String(order).padStart(2, '0')}_${title}`,
        order,
        updatedAt: Date.now(),
        chapters: [],
      });
      return structuredClone(previewState.tree) as T;
    }
    case 'create_doc_node': {
      const parentType = String(args?.parentType ?? 'volume');
      const volumeId = (args?.volumeId as string | null) ?? null;
      const title = String(args?.title ?? '新章节');
      const docId = `doc-preview-${Date.now()}`;
      const list =
        parentType === 'drafts'
          ? previewState.tree.drafts
          : (previewState.tree.volumes.find((v) => v.volumeId === volumeId)?.chapters ?? []);
      const order = list.length + 1;
      const node: DocNode = {
        docId,
        title,
        fileName: `${String(order).padStart(3, '0')}_${title}.txt`,
        order,
        wordCount: 0,
        countedBaseline: 0,
        updatedAt: Date.now(),
      };
      list.push(node);
      previewState.docs[docId] = '';
      previewState.baseline[docId] = 0;
      return structuredClone(previewState.tree) as T;
    }
    case 'rename_node': {
      const input = args?.input as RenameNodeInput;
      if (input.nodeType === 'volume') {
        const vol = previewState.tree.volumes.find((v) => v.volumeId === input.nodeId);
        if (vol) vol.title = input.title;
      } else {
        const found = findPreviewNode(previewState.tree, input.nodeId);
        if (found) found.node.title = input.title;
      }
      return structuredClone(previewState.tree) as T;
    }
    case 'read_document_cmd': {
      const docId = String(args?.docId ?? '');
      const found = findPreviewNode(previewState.tree, docId);
      const content = previewState.docs[docId] ?? demo.demoDocument(docId);
      const stats = countTextWords(content);
      const bookTotal =
        previewState.tree.drafts.reduce((s, d) => s + d.wordCount, 0) +
        previewState.tree.volumes.reduce(
          (s, v) => s + v.chapters.reduce((inner, c) => inner + c.wordCount, 0),
          0,
        );
      return {
        docId,
        title: found?.node.title ?? '未命名章节',
        content,
        wordCount: stats.effective,
        cjkCount: stats.cjk,
        contentHash: `preview:${content.length}`,
        todayNetDelta: Math.max(0, previewState.todayDeltas[docId] ?? 0),
        bookTotalWords: bookTotal,
        cursor: previewState.cursors[docId] ?? null,
        encoding: 'utf-8',
      } satisfies DocumentBody as T;
    }
    case 'save_document_cmd': {
      const input = args?.input as SaveDocumentInput;
      const found = findPreviewNode(previewState.tree, input.docId);
      const stats = countTextWords(input.content);
      previewState.docs[input.docId] = input.content;
      const oldBase = previewState.baseline[input.docId] ?? stats.effective;
      const delta = stats.effective - oldBase;
      previewState.baseline[input.docId] = stats.effective;
      previewState.todayDeltas[input.docId] = (previewState.todayDeltas[input.docId] ?? 0) + delta;
      if (found) {
        found.node.wordCount = stats.effective;
        found.node.countedBaseline = stats.effective;
        found.node.updatedAt = Date.now();
      }
      const bookTotal =
        previewState.tree.drafts.reduce((s, d) => s + d.wordCount, 0) +
        previewState.tree.volumes.reduce(
          (s, v) => s + v.chapters.reduce((inner, c) => inner + c.wordCount, 0),
          0,
        );
      return {
        docId: input.docId,
        savedHash: `preview:${input.content.length}:${Date.now()}`,
        savedAt: Date.now(),
        wordCount: stats.effective,
        cjkCount: stats.cjk,
        todayDocDelta: Math.max(0, previewState.todayDeltas[input.docId] ?? 0),
        bookTotalWords: bookTotal,
      } satisfies SaveDocumentResult as T;
    }
    case 'flush_all_dirty_documents': {
      const items = (args?.items as SaveDocumentInput[] | undefined) ?? [];
      const succeeded: SaveDocumentResult[] = [];
      for (const item of items) {
        succeeded.push(await previewCall<SaveDocumentResult>('save_document_cmd', { input: item }));
      }
      return { succeeded, failed: [], allSaved: true } satisfies FlushResult as T;
    }
    case 'save_doc_cursor_cmd': {
      const docId = String(args?.docId ?? '');
      const cursor = args?.cursor as DocCursor;
      previewState.cursors[docId] = cursor;
      return undefined as T;
    }
    case 'get_word_stats_summary_cmd': {
      const docId = String(args?.docId ?? '');
      const liveContent = (args?.liveContent as string | null) ?? previewState.docs[docId] ?? '';
      const stats = countTextWords(liveContent);
      const found = findPreviewNode(previewState.tree, docId);
      const oldBase = found?.node.countedBaseline ?? stats.effective;
      const liveDelta = stats.effective - oldBase;
      const todayDocDelta = Math.max(0, (previewState.todayDeltas[docId] ?? 0) + liveDelta);
      const bookTotalWords =
        previewState.tree.drafts.reduce((s, d) => s + d.wordCount, 0) +
        previewState.tree.volumes.reduce(
          (s, v) => s + v.chapters.reduce((inner, c) => inner + c.wordCount, 0),
          0,
        ) -
        (found?.node.wordCount ?? 0) +
        stats.effective;
      return {
        docId,
        effectiveWords: stats.effective,
        cjkWords: stats.cjk,
        todayDocDelta,
        bookTotalWords,
      } satisfies WordStatsSummary as T;
    }
    case 'search_book_cmd': {
      const query = String(args?.query ?? '').trim();
      if (!query) return [] as T;
      const overrides = new Map<string, SearchDirtyOverride>(
        ((args?.dirtyOverrides as SearchDirtyOverride[] | undefined) ?? []).map((o) => [
          o.docId,
          o,
        ]),
      );
      const lowerNeedle = query.toLowerCase();
      const allNodes: Array<{
        node: DocNode;
        parentType: 'drafts' | 'volume';
        volumeId: string | null;
        locationLabel: string;
      }> = [
        ...previewState.tree.drafts.map((node) => ({
          node,
          parentType: 'drafts' as const,
          volumeId: null,
          locationLabel: '灵感与草稿箱',
        })),
        ...previewState.tree.volumes.flatMap((v) =>
          v.chapters.map((node) => ({
            node,
            parentType: 'volume' as const,
            volumeId: v.volumeId,
            locationLabel: v.title,
          })),
        ),
      ];
      const out: SearchMatch[] = [];
      for (const item of allNodes) {
        const ov = overrides.get(item.node.docId);
        const title = ov?.title?.trim() || item.node.title;
        const body = ov ? ov.content : (previewState.docs[item.node.docId] ?? '');
        const titleMatched = title.toLowerCase().includes(lowerNeedle);
        const lines = body.split('\n');
        let bodyCount = 0;
        let firstHit:
          | { paraIdx: number; utf16Offset: number; snippet: { before: string; matched: string; after: string } }
          | null = null;
        lines.forEach((line, paraIdx) => {
          if (line === '---') return;
          const lowerLine = line.toLowerCase();
          let pos = 0;
          while (true) {
            const idx = lowerLine.indexOf(lowerNeedle, pos);
            if (idx === -1) break;
            bodyCount += 1;
            if (!firstHit) {
              const start = Math.max(0, idx - 18);
              const end = Math.min(line.length, idx + query.length + 28);
              firstHit = {
                paraIdx,
                utf16Offset: idx,
                snippet: {
                  before: (start > 0 ? '…' : '') + line.slice(start, idx),
                  matched: line.slice(idx, idx + query.length),
                  after: line.slice(idx + query.length, end) + (end < line.length ? '…' : ''),
                },
              };
            }
            pos = idx + query.length;
          }
        });
        if (!titleMatched && bodyCount === 0) continue;
        const resolvedHit = firstHit ?? {
          paraIdx: 0,
          utf16Offset: 0,
          snippet: { before: lines[0]?.slice(0, 48) ?? '', matched: '', after: '' },
        };
        out.push({
          docId: item.node.docId,
          title,
          parentType: item.parentType,
          volumeId: item.volumeId,
          locationLabel: item.locationLabel,
          updatedAt: item.node.updatedAt,
          matchCount: bodyCount + (titleMatched ? 1 : 0),
          titleMatched,
          snippet: resolvedHit.snippet,
          firstParagraphIndex: resolvedHit.paraIdx,
          firstUtf16Offset: resolvedHit.utf16Offset,
          matchUtf16Len: query.length,
        });
      }
      return out as T;
    }
    case 'export_chapter_to_file_cmd': {
      const input = args?.input as ExportChapterInput;
      const formatted =
        input.mode === 'pure'
          ? formatForPure(input.title, input.content, input.includeTitleInPure)
          : formatForPublish(input.title, input.content, input.preset);
      const wordCount = countTextWords(formatted).effective;
      const notice =
        input.mode === 'pure'
          ? '已导出纯净原稿，书库中的原始文件未改动'
          : '已按发布格式导出 .txt，书库中的原始文件未改动';
      return {
        targetPath: input.targetPath,
        mode: input.mode,
        wordCount,
        notice,
      } satisfies ExportChapterResult as T;
    }
    case 'list_system_fonts_cmd':
      return DEMO_FONTS as T;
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

export const updateTypography = (typography: Typography): Promise<AppConfig> =>
  call('update_typography_cmd', { typography });

export const updatePublishPreset = (preset: PublishPreset): Promise<AppConfig> =>
  call('update_publish_preset_cmd', { preset });

export const listSystemFonts = (): Promise<FontInfo[]> => call('list_system_fonts_cmd');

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

/** 打开单章 `.txt` 副本保存对话框；浏览器预览模式回退为虚拟路径以支持界面校验。 */
export async function pickSaveTextFile(options: {
  title?: string;
  defaultFileName: string;
}): Promise<string | null> {
  if (PREVIEW_MODE) {
    return options.defaultFileName;
  }
  if (!isTauriRuntime()) return null;
  const selected = await save({
    title: options.title ?? '导出章节为纯文本',
    defaultPath: options.defaultFileName,
    filters: [{ name: '纯文本', extensions: ['txt'] }],
  });
  return typeof selected === 'string' ? selected : null;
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

/* ------------------------- 编辑器保存、检索与交付 ------------------------- */

export const saveDocument = (
  workspacePath: string,
  input: SaveDocumentInput,
): Promise<SaveDocumentResult> => call('save_document_cmd', { workspacePath, input });

export const flushAllDirtyDocuments = (
  workspacePath: string,
  items: SaveDocumentInput[],
): Promise<FlushResult> => call('flush_all_dirty_documents', { workspacePath, items });

export const confirmAppClose = (): Promise<void> => {
  if (!isTauriRuntime()) return Promise.resolve();
  return invoke<void>('confirm_app_close');
};

export const saveDocCursor = (
  workspacePath: string,
  bookId: string,
  docId: string,
  cursor: DocCursor,
): Promise<void> => call('save_doc_cursor_cmd', { workspacePath, bookId, docId, cursor });

export const getWordStatsSummary = (
  workspacePath: string,
  bookId: string,
  docId: string,
  liveContent: string | null,
): Promise<WordStatsSummary> =>
  call('get_word_stats_summary_cmd', { workspacePath, bookId, docId, liveContent });

export const searchBook = (
  workspacePath: string,
  bookId: string,
  query: string,
  dirtyOverrides: SearchDirtyOverride[],
): Promise<SearchMatch[]> =>
  call('search_book_cmd', { workspacePath, bookId, query, dirtyOverrides });

export const exportChapterToFile = (input: ExportChapterInput): Promise<ExportChapterResult> =>
  call('export_chapter_to_file_cmd', { input });

/** 监听后端窗口关闭拦截事件（`app:close-requested`）。 */
export async function listenCloseRequested(handler: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    return () => {};
  }
  return listen('app:close-requested', () => {
    handler();
  });
}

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
