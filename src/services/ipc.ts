/**
 * IPC 调用封装：所有磁盘操作都必须经过这里进入 Rust 内核。
 * 前端严禁直接使用 `@tauri-apps/plugin-fs` 或拼接物理路径。
 */

import { invoke } from '@tauri-apps/api/core';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { open, save } from '@tauri-apps/plugin-dialog';

import { countTextWords } from '@/editor/wordCount';
import type {
  AnnotationItem,
  AppConfig,
  ApplyCloudUpdatesResult,
  AssistantData,
  AssistantDataUpdatedEvent,
  AssistantPrefs,
  BookMeta,
  BookSummary,
  BookTree,
  BookUpdate,
  BookViewStatePatch,
  BootstrapResult,
  CharacterGraph,
  CharacterItem,
  CheckPrefs,
  CheckReport,
  CheckScope,
  CheckTextOverride,
  CloudWorkspaceImportResult,
  CloudWorkspaceInspect,
  CreateBookInput,
  DailyQuoteCache,
  DailyQuoteResult,
  DeleteCategoryStrategy,
  DeleteTechCategoryStrategy,
  DiffRow,
  DocCursor,
  DocNode,
  DocumentBody,
  ExecuteImportInput,
  ExportChapterInput,
  ExportChapterResult,
  ExternalConflictResolution,
  ExternalDeletedAction,
  ExternalDeletedResult,
  ExternalReloadAck,
  ExternalResolutionResult,
  FlushResult,
  FontInfo,
  ForeshadowItem,
  HeatmapResult,
  ImportPreview,
  ImportPreviewInput,
  ImportReport,
  JournalData,
  JournalDataUpdatedEvent,
  JournalPrefs,
  LlmConfigView,
  LlmHeader,
  LlmListModelsRequest,
  LlmListModelsResult,
  LlmModelInfo,
  LlmNetworkSettingsInput,
  LlmProfileInput,
  LlmProfileView,
  LlmProtocol,
  LlmProxyMode,
  LlmRequest,
  LlmStreamEnvelope,
  LlmStreamStartResult,
  LlmTestRequest,
  LlmTestResult,
  MascotPrefs,
  MissingItem,
  MissingResolutionAction,
  MoveNodeInput,
  MusePrefs,
  NoteItem,
  OccurrenceReport,
  PanelId,
  PanelMode,
  PanelModeRequestedEvent,
  PanelWindowBootstrap,
  PanelWindowClosedEvent,
  PanelWindowContext,
  PanelWorkbenchAction,
  PathProbeResult,
  PlotBeat,
  PlotTimelines,
  PocketEntry,
  PublishPreset,
  PurgeResult,
  RemoveBookResult,
  RenameApplyResult,
  RenameNodeInput,
  RenameSelection,
  RestoreGuidance,
  RestoreInput,
  RestorePresetsResult,
  RestoreResult,
  SaveDocumentInput,
  SaveDocumentResult,
  SearchDirtyOverride,
  SearchMatch,
  SemanticDownloadProgress,
  SemanticImportResult,
  SemanticPackStatus,
  SemanticSearchResult,
  SnapshotDiff,
  SnapshotMeta,
  SnapshotPayload,
  SnapshotRestoreResult,
  StudioData,
  StudioDataUpdatedEvent,
  StudioDockPreviewEvent,
  StudioDockStage,
  StudioDragEndResult,
  StudioPrefs,
  StudioResizeDirection,
  SyncConflictItem,
  SyncConflictResolution,
  SyncOverview,
  SyncResolutionResult,
  TechniqueCategory,
  TechniqueEntry,
  ThemeId,
  TrashListing,
  TrashPreview,
  Typography,
  WatcherFsEvent,
  WordStatsSummary,
  WorldCategory,
  WorldEntry,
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
  viewState: BookViewStatePatch;
}

/** 预览模式的极简 Diff：按行 LCS，行内替换整体标红，足以支撑界面自检。 */
function buildPreviewDiff(leftText: string, rightText: string): SnapshotDiff {
  const left = leftText.length > 0 ? leftText.split('\n') : [];
  const right = rightText.length > 0 ? rightText.split('\n') : [];
  const rows: DiffRow[] = [];
  const n = left.length;
  const m = right.length;
  const at = (list: string[], index: number): string => list[index] ?? '';
  const cell = (row: number, col: number): number => table[row]?.[col] ?? 0;

  const table: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    const row = table[i];
    if (!row) continue;
    for (let j = m - 1; j >= 0; j--) {
      const same = at(left, i) === at(right, j);
      row[j] = same ? cell(i + 1, j + 1) + 1 : Math.max(cell(i + 1, j), cell(i, j + 1));
    }
  }

  let added = 0;
  let removed = 0;
  let pendingDelete: { text: string; line: number } | null = null;
  let i = 0;
  let j = 0;
  const flushDelete = () => {
    if (!pendingDelete) return;
    removed += 1;
    rows.push({
      kind: 'delete',
      leftLine: pendingDelete.line,
      rightLine: 0,
      left: pendingDelete.text,
      right: '',
      leftSegments: [{ text: pendingDelete.text, changed: true }],
      rightSegments: [],
    });
    pendingDelete = null;
  };
  while (i < n || j < m) {
    if (i < n && j < m && at(left, i) === at(right, j)) {
      flushDelete();
      rows.push({
        kind: 'equal',
        leftLine: i + 1,
        rightLine: j + 1,
        left: at(left, i),
        right: at(right, j),
        leftSegments: [],
        rightSegments: [],
      });
      i++;
      j++;
      continue;
    }
    const canDelete = i < n && (j >= m || cell(i + 1, j) >= cell(i, j + 1));
    if (canDelete) {
      if (pendingDelete) flushDelete();
      pendingDelete = { text: at(left, i), line: i + 1 };
      i++;
      continue;
    }
    flushDelete();
    added += 1;
    rows.push({
      kind: 'insert',
      leftLine: 0,
      rightLine: j + 1,
      left: '',
      right: at(right, j),
      leftSegments: [],
      rightSegments: [{ text: at(right, j), changed: true }],
    });
    j++;
  }
  flushDelete();
  return {
    rows,
    summary: { addedLines: added, removedLines: removed, addedChars: 0, removedChars: 0 },
    changed: added + removed > 0,
  };
}

function findPreviewNode(
  tree: BookTree,
  docId: string,
): { node: DocNode; parentType: 'drafts' | 'volume'; volumeId: string | null; location: string } | null {
  const draft = tree.drafts.find((item) => item.docId === docId);
  if (draft) {
    return { node: draft, parentType: 'drafts', volumeId: null, location: '草稿箱' };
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
        viewState: {},
      };
    }
    return holder[globalKey];
  })();

  switch (command) {
    case 'bootstrap_app': {
      const base = demoBootstrap();
      let journalPrefs = base.config.journalPrefs;
      let assistantPrefs = base.config.assistantPrefs;
      try {
        const raw = localStorage.getItem('mewse:preview-journal-prefs');
        if (raw) journalPrefs = JSON.parse(raw) as JournalPrefs;
      } catch {
        // ignore
      }
      try {
        const raw = localStorage.getItem('mewse:preview-assistant-prefs');
        if (raw) assistantPrefs = JSON.parse(raw) as AssistantPrefs;
      } catch {
        // ignore
      }
      return {
        ...base,
        config: { ...base.config, journalPrefs, assistantPrefs },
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
          locationLabel: '草稿箱',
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
    case 'save_book_view_state_cmd': {
      const patch = args?.patch as BookViewStatePatch | undefined;
      if (patch) {
        previewState.viewState = {
          ...previewState.viewState,
          ...(patch.isSplit !== undefined ? { isSplit: patch.isSplit } : {}),
          ...(patch.referenceDocId !== undefined ? { referenceDocId: patch.referenceDocId } : {}),
          ...(patch.splitRatio !== undefined ? { splitRatio: patch.splitRatio } : {}),
          ...(patch.sidebarCollapsed !== undefined
            ? { sidebarCollapsed: patch.sidebarCollapsed }
            : {}),
          ...(patch.collapsedVolumeIds !== undefined
            ? { collapsedVolumeIds: patch.collapsedVolumeIds }
            : {}),
        };
      }
      return undefined as T;
    }
    case 'list_snapshots_cmd':
      return demo.demoSnapshots(String(args?.docId ?? '')) as T;
    case 'read_snapshot_cmd': {
      const docId = String(args?.docId ?? '');
      const snapId = String(args?.snapId ?? '');
      const meta = demo.demoSnapshots(docId).find((item) => item.snapId === snapId);
      if (!meta) throw new Error('快照不存在');
      return { meta, content: demo.demoSnapshotContent(docId, snapId) } as T;
    }
    case 'diff_snapshot_cmd': {
      const docId = String(args?.docId ?? '');
      const snapId = String(args?.snapId ?? '');
      const left = demo.demoSnapshotContent(docId, snapId);
      const right =
        (args?.currentContent as string | undefined) ?? (previewState.docs[docId] ?? demo.demoDocument(docId));
      return buildPreviewDiff(left, right) as T;
    }
    case 'create_snapshot_cmd': {
      const docId = String(args?.docId ?? '');
      const note = String(args?.note ?? '').trim() || '手动保存的版本';
      const content = previewState.docs[docId] ?? demo.demoDocument(docId);
      const stats = countTextWords(content);
      const created: SnapshotMeta = {
        snapId: `${Date.now()}`,
        docId,
        kind: 'manual',
        note,
        wordCount: stats.effective,
        cjkCount: stats.cjk,
        createdAt: Date.now(),
        autoRollDate: null,
        deviceId: 'dev-preview1',
        contentHash: `preview:${content.length}`,
      };
      return created as T;
    }
    case 'maybe_auto_snapshot_cmd':
      return null as T;
    case 'restore_snapshot_cmd': {
      const docId = String(args?.docId ?? '');
      const snapId = String(args?.snapId ?? '');
      const content = demo.demoSnapshotContent(docId, snapId);
      previewState.docs[docId] = content;
      const stats = countTextWords(content);
      const protection = demo.demoSnapshots(docId)[0];
      return {
        content,
        protection,
        savedHash: `preview:${content.length}:${Date.now()}`,
        wordCount: stats.effective,
        cjkCount: stats.cjk,
        todayDocDelta: Math.max(0, stats.effective - (previewState.baseline[docId] ?? 0)),
        bookTotalWords: previewState.tree.drafts.concat(
          ...previewState.tree.volumes.map((volume) => volume.chapters),
        ).length
          ? previewState.tree.drafts.reduce((sum, doc) => sum + doc.wordCount, 0) +
            previewState.tree.volumes.reduce(
              (sum, volume) =>
                sum + volume.chapters.reduce((inner, chapter) => inner + chapter.wordCount, 0),
              0,
            )
          : 0,
      } as T;
    }
    case 'get_heatmap_cmd': {
      const bookId = (args?.bookId as string | null) ?? null;
      const year = Number(args?.year ?? new Date().getFullYear());
      return demo.demoHeatmap(year, bookId ? 'book' : 'workspace') as T;
    }
    case 'inspect_cloud_workspace_cmd':
      return demo.demoCloudInspect(String(args?.cloudPath ?? '')) as T;
    case 'import_workspace_from_cloud_cmd': {
      const cloudPath = String(args?.cloudPath ?? 'OneDrive/MewseSync');
      const localPath = String(args?.localTargetPath ?? 'D:/Writing/MewseLibrary');
      const base = demoBootstrap();
      return {
        config: base.config,
        workspace: { ...demoWorkspace(), workspacePath: localPath },
        workspaceState: {
          schemaVersion: 1,
          syncTarget: {
            kind: 'cloud_folder',
            path: cloudPath,
            checkOnOpen: true,
            autoPullCleanUpdates: false,
          },
          lastOpenedBookId: null,
          bookViewStates: {},
        },
        importedBooks: 3,
        importedFiles: 42,
        syncOverview: demo.demoSyncOverview(cloudPath),
      } satisfies CloudWorkspaceImportResult as T;
    }
    case 'get_sync_overview_cmd': {
      const saved = sessionStorage.getItem('mewse:preview-cloud-path');
      return demo.demoSyncOverview(saved || null) as T;
    }
    case 'set_sync_target_cmd': {
      const cloudPath = String(args?.cloudPath ?? '');
      sessionStorage.setItem('mewse:preview-cloud-path', cloudPath);
      return demo.demoSyncOverview(cloudPath) as T;
    }
    case 'unlink_sync_target_cmd':
      sessionStorage.removeItem('mewse:preview-cloud-path');
      return demo.demoSyncOverview(null) as T;
    case 'update_sync_settings_cmd':
    case 'sync_now_cmd': {
      const saved = sessionStorage.getItem('mewse:preview-cloud-path');
      return demo.demoSyncOverview(saved || null) as T;
    }
    case 'apply_cloud_updates_cmd': {
      const saved = sessionStorage.getItem('mewse:preview-cloud-path');
      return { overview: demo.demoSyncOverview(saved || null), applied: [] } satisfies ApplyCloudUpdatesResult as T;
    }
    case 'resolve_sync_conflict_cmd': {
      const saved = sessionStorage.getItem('mewse:preview-cloud-path');
      return {
        overview: demo.demoSyncOverview(saved || null),
        bookId: 'book-demo01',
        docId: 'doc-ch-5',
        content: previewState.docs['doc-ch-5'] ?? '',
        contentHash: 'preview',
        wordCount: 357,
        cjkCount: 300,
        snapshot: null,
        copyDocId: null,
        tree: null,
      } satisfies SyncResolutionResult as T;
    }
    case 'resolve_missing_item_cmd': {
      const saved = sessionStorage.getItem('mewse:preview-cloud-path');
      return demo.demoSyncOverview(saved || null) as T;
    }
    case 'stop_book_watcher_cmd':
    case 'set_watcher_open_docs_cmd':
      return undefined as T;
    case 'diff_texts_cmd':
      return buildPreviewDiff(String(args?.left ?? ''), String(args?.right ?? '')) as T;
    case 'load_studio_data_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      return loadPreviewStudioData(bookId, demo.demoStudioData) as T;
    }
    case 'save_world_categories_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const data = loadPreviewStudioData(bookId, demo.demoStudioData);
      data.world.categories = structuredClone(args?.categories as WorldCategory[]);
      savePreviewStudioData(bookId, data);
      return structuredClone(data) as T;
    }
    case 'delete_world_category_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const categoryId = String(args?.categoryId ?? '');
      const strategy = args?.strategy as DeleteCategoryStrategy;
      const data = loadPreviewStudioData(bookId, demo.demoStudioData);
      if (strategy.mode === 'migrate') {
        for (const entry of data.world.entries) {
          if (entry.categoryId === categoryId) entry.categoryId = strategy.targetCategoryId;
        }
      } else {
        data.world.entries = data.world.entries.filter((e) => e.categoryId !== categoryId);
      }
      data.world.categories = data.world.categories.filter((c) => c.id !== categoryId);
      savePreviewStudioData(bookId, data);
      return structuredClone(data) as T;
    }
    case 'upsert_world_entry_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const entry = structuredClone(args?.entry as WorldEntry);
      entry.updatedAt = Date.now();
      const data = loadPreviewStudioData(bookId, demo.demoStudioData);
      const idx = data.world.entries.findIndex((e) => e.id === entry.id);
      if (idx >= 0) data.world.entries[idx] = entry;
      else data.world.entries.unshift(entry);
      savePreviewStudioData(bookId, data);
      return structuredClone(data) as T;
    }
    case 'delete_world_entry_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const entryId = String(args?.entryId ?? '');
      const data = loadPreviewStudioData(bookId, demo.demoStudioData);
      data.world.entries = data.world.entries.filter((e) => e.id !== entryId);
      savePreviewStudioData(bookId, data);
      return structuredClone(data) as T;
    }
    case 'upsert_character_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const item = structuredClone(args?.item as CharacterItem);
      item.updatedAt = Date.now();
      const data = loadPreviewStudioData(bookId, demo.demoStudioData);
      const idx = data.characters.items.findIndex((c) => c.id === item.id);
      if (idx >= 0) data.characters.items[idx] = item;
      else data.characters.items.unshift(item);
      if (!data.characters.graph.nodes[item.id]) {
        data.characters.graph.nodes[item.id] = { inGraph: false, x: 240, y: 200 };
      }
      savePreviewStudioData(bookId, data);
      return structuredClone(data) as T;
    }
    case 'delete_character_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const charId = String(args?.charId ?? '');
      const data = loadPreviewStudioData(bookId, demo.demoStudioData);
      data.characters.items = data.characters.items.filter((c) => c.id !== charId);
      delete data.characters.graph.nodes[charId];
      data.characters.graph.edges = data.characters.graph.edges.filter(
        (e) => e.from !== charId && e.to !== charId,
      );
      savePreviewStudioData(bookId, data);
      return structuredClone(data) as T;
    }
    case 'save_character_graph_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const data = loadPreviewStudioData(bookId, demo.demoStudioData);
      data.characters.graph = structuredClone(args?.graph as CharacterGraph);
      savePreviewStudioData(bookId, data);
      return structuredClone(data) as T;
    }
    case 'save_master_outline_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const data = loadPreviewStudioData(bookId, demo.demoStudioData);
      data.plot.masterOutline = String(args?.markdown ?? '');
      savePreviewStudioData(bookId, data);
      return structuredClone(data) as T;
    }
    case 'save_plot_beats_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const data = loadPreviewStudioData(bookId, demo.demoStudioData);
      data.plot.beats = structuredClone(args?.beats as PlotBeat[]);
      savePreviewStudioData(bookId, data);
      return structuredClone(data) as T;
    }
    case 'save_plot_timelines_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const data = loadPreviewStudioData(bookId, demo.demoStudioData);
      data.plot.timelines = structuredClone(args?.timelines as PlotTimelines);
      savePreviewStudioData(bookId, data);
      return structuredClone(data) as T;
    }
    case 'update_studio_prefs_cmd': {
      const prefs = structuredClone(args?.prefs as StudioPrefs);
      try {
        localStorage.setItem('mewse:preview-studio-prefs', JSON.stringify(prefs));
      } catch {
        // ignore
      }
      return { ...DEMO_CONFIG, studioPrefs: prefs } as T;
    }
    case 'open_panel_window_cmd':
    case 'close_panel_window_cmd':
    case 'confirm_panel_close_cmd':
    case 'request_panel_mode_cmd':
    case 'report_panel_dock_stage_cmd':
    case 'begin_panel_window_drag_cmd':
    case 'start_panel_resize_cmd':
    case 'sync_panel_workbench_context_cmd':
    case 'broadcast_panel_book_tree_cmd':
    case 'dispatch_panel_action_cmd':
      return undefined as T;
    case 'is_panel_window_open_cmd':
      return false as T;
    case 'update_panel_window_drag_cmd':
      return {
        zone: null,
        blocked: false,
        reason: null,
        autoCollapseSidebar: false,
      } satisfies StudioDockPreviewEvent as T;
    case 'end_panel_window_drag_cmd':
      return {
        action: args?.cancelled ? 'cancelled' : 'floating',
        mode: null,
        dockSide: null,
        collapseSidebar: false,
      } satisfies StudioDragEndResult as T;
    case 'toggle_panel_maximize_cmd':
      return false as T;
    case 'set_panel_window_pinned_cmd': {
      const pid = String(args?.panelId ?? 'studio');
      const pinned = Boolean(args?.pinned);
      if (pid === 'journal') {
        return {
          ...DEMO_CONFIG,
          journalPrefs: { ...(DEMO_CONFIG.journalPrefs ?? demo.DEFAULT_DEMO_JOURNAL_PREFS), pinned },
        } as T;
      }
      if (pid === 'assistant') {
        const presets = await import('@/services/assistant-presets');
        return {
          ...DEMO_CONFIG,
          assistantPrefs: {
            ...(DEMO_CONFIG.assistantPrefs ?? presets.DEFAULT_ASSISTANT_PREFS),
            pinned,
          },
        } as T;
      }
      if (pid === 'muse') {
        const musePrefs: MusePrefs = {
          ...(DEMO_CONFIG.musePrefs ?? DEFAULT_PREVIEW_MUSE_PREFS),
          pinned,
        };
        DEMO_CONFIG.musePrefs = musePrefs;
        return {
          ...DEMO_CONFIG,
          musePrefs,
        } as T;
      }
      return {
        ...DEMO_CONFIG,
        studioPrefs: { ...(DEMO_CONFIG.studioPrefs ?? demo.DEFAULT_DEMO_STUDIO_PREFS), pinned },
      } as T;
    }
    case 'get_panel_window_context_cmd': {
      const panelId = (String(args?.panelId ?? 'studio') as PanelId);
      const presets =
        panelId === 'assistant' ? await import('@/services/assistant-presets') : null;
      return {
        panelId,
        context: {
          workspacePath: DEMO_CONFIG.lastWorkspacePath ?? 'D:/Writing/MewseLibrary',
          bookId: 'book-demo01',
          bookTitle: '雾港来信',
          activeDocId: 'doc-c01',
        },
        config: DEMO_CONFIG,
        studioData: panelId === 'studio' ? loadPreviewStudioData('book-demo01', demo.demoStudioData) : null,
        journalData: panelId === 'journal' ? loadPreviewJournalData('book-demo01', demo.demoJournalData) : null,
        assistantData:
          panelId === 'assistant' && presets
            ? loadPreviewAssistantData(presets.defaultPreviewAssistantData)
            : null,
        bookTree: panelId === 'journal' ? structuredClone(demo.DEMO_TREE) : null,
        pendingNavigate: null,
      } satisfies PanelWindowBootstrap as T;
    }
    case 'get_llm_config_cmd':
      return toPreviewLlmConfigView(loadPreviewLlmConfig()) as T;
    case 'upsert_llm_profile_cmd': {
      const input = args?.input as LlmProfileInput;
      const view = upsertPreviewLlmProfile(input);
      emitPreviewLlmConfig(view);
      return view as T;
    }
    case 'delete_llm_profile_cmd': {
      const profileId = String(args?.profileId ?? '');
      const view = deletePreviewLlmProfile(profileId);
      emitPreviewLlmConfig(view);
      return view as T;
    }
    case 'set_default_llm_profile_cmd': {
      const profileId = String(args?.profileId ?? '');
      const view = setDefaultPreviewLlmProfile(profileId);
      emitPreviewLlmConfig(view);
      return view as T;
    }
    case 'update_llm_network_settings_cmd': {
      const input = args?.input as LlmNetworkSettingsInput;
      const view = updatePreviewLlmNetwork(input);
      emitPreviewLlmConfig(view);
      return view as T;
    }
    case 'test_llm_connection_cmd': {
      const req = (args?.request ?? {}) as LlmTestRequest;
      return runPreviewTestConnection(req) as T;
    }
    case 'list_llm_models_cmd': {
      const req = (args?.request ?? {}) as LlmListModelsRequest;
      return runPreviewListModels(req) as T;
    }
    case 'llm_start_stream_cmd': {
      const req = args?.request as LlmRequest;
      const reqId = typeof args?.requestId === 'string' ? args.requestId : undefined;
      return startPreviewLlmStream(req, reqId) as T;
    }
    case 'llm_cancel_stream_cmd': {
      const reqId = String(args?.requestId ?? '');
      return cancelPreviewLlmStream(reqId) as T;
    }
    case 'update_mascot_prefs_cmd': {
      const prefs = normalizePreviewMascotPrefs(args?.prefs as Partial<MascotPrefs>);
      DEMO_CONFIG.mascotPrefs = prefs;
      emitPreviewMascotPrefs(prefs);
      return structuredClone(DEMO_CONFIG) as T;
    }
    case 'update_muse_prefs_cmd': {
      const prefs = normalizePreviewMusePrefs(args?.prefs as Partial<MusePrefs>);
      DEMO_CONFIG.musePrefs = prefs;
      emitPreviewMusePrefs(prefs);
      return structuredClone(DEMO_CONFIG) as T;
    }
    case 'load_journal_data_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      return loadPreviewJournalData(bookId, demo.demoJournalData) as T;
    }
    case 'save_journal_annotations_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const data = loadPreviewJournalData(bookId, demo.demoJournalData);
      data.annotations = structuredClone(args?.annotations as AnnotationItem[]);
      savePreviewJournalData(bookId, data);
      return structuredClone(data) as T;
    }
    case 'save_journal_foreshadows_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const data = loadPreviewJournalData(bookId, demo.demoJournalData);
      data.foreshadows = structuredClone(args?.foreshadows as ForeshadowItem[]);
      savePreviewJournalData(bookId, data);
      return structuredClone(data) as T;
    }
    case 'save_journal_notes_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const data = loadPreviewJournalData(bookId, demo.demoJournalData);
      data.notes = structuredClone(args?.notes as NoteItem[]);
      savePreviewJournalData(bookId, data);
      return structuredClone(data) as T;
    }
    case 'save_chapter_journal_meta_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const docId = String(args?.docId ?? '');
      const authorNote = (args?.authorNote as string | null | undefined) ?? null;
      const data = loadPreviewJournalData(bookId, demo.demoJournalData);
      const existing = data.chapters[docId];
      const summary = existing?.chapterSummary ?? null;
      if (authorNote === null && summary === null) {
        delete data.chapters[docId];
      } else {
        data.chapters[docId] = {
          schemaVersion: 1,
          docId,
          authorNote,
          chapterSummary: summary,
          updatedAt: Date.now(),
        };
      }
      savePreviewJournalData(bookId, data);
      return structuredClone(data) as T;
    }
    case 'save_journal_check_prefs_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const data = loadPreviewJournalData(bookId, demo.demoJournalData);
      data.checkPrefs = structuredClone(args?.checkPrefs as CheckPrefs);
      savePreviewJournalData(bookId, data);
      return structuredClone(data) as T;
    }
    case 'update_journal_prefs_cmd': {
      const prefs = structuredClone(args?.prefs as JournalPrefs);
      DEMO_CONFIG.journalPrefs = prefs;
      try {
        localStorage.setItem('mewse:preview-journal-prefs', JSON.stringify(prefs));
      } catch {
        // ignore
      }
      return { ...DEMO_CONFIG, journalPrefs: prefs } as T;
    }
    case 'build_journal_check_report_cmd': {
      const bookId = String(args?.bookId ?? 'book-demo01');
      const data = loadPreviewJournalData(bookId, demo.demoJournalData);
      const studio = loadPreviewStudioData(bookId, demo.demoStudioData);
      return demo.demoCheckReport(
        (args?.scope as CheckScope) ?? 'chapter',
        (args?.activeDocId as string | null) ?? null,
        (args?.dirtyOverrides as CheckTextOverride[]) ?? [],
        studio,
        data.checkPrefs.ignoredWords,
      ) as T;
    }
    case 'locate_check_word_cmd': {
      const content = String(args?.contentOverride ?? '');
      return demo.demoLocateWord(content, String(args?.word ?? '')) as T;
    }
    case 'scan_studio_occurrences_cmd': {
      return demo.demoOccurrences(
        String(args?.name ?? ''),
        (args?.aliases as string[]) ?? [],
        (args?.dirtyOverrides as CheckTextOverride[]) ?? [],
      ) as T;
    }
    case 'apply_studio_rename_cmd': {
      return demo.demoApplyRename(
        String(args?.name ?? ''),
        (args?.aliases as string[]) ?? [],
        String(args?.newName ?? ''),
        (args?.selections as RenameSelection[] | null) ?? null,
      ) as T;
    }
    case 'load_assistant_data_cmd': {
      const presets = await import('@/services/assistant-presets');
      return loadPreviewAssistantData(presets.defaultPreviewAssistantData) as T;
    }
    case 'get_daily_quote_cmd': {
      const presets = await import('@/services/assistant-presets');
      const data = loadPreviewAssistantData(presets.defaultPreviewAssistantData);
      const date = String(args?.dateKey ?? '').trim() || localTodayKey();
      return rollPreviewDailyQuote(data, date) as T;
    }
    case 'upsert_pocket_entry_cmd': {
      const presets = await import('@/services/assistant-presets');
      const data = loadPreviewAssistantData(presets.defaultPreviewAssistantData);
      const incoming = structuredClone(args?.entry as PocketEntry);
      const idx = data.pocket.findIndex((p) => p.id === incoming.id);
      if (idx >= 0) {
        incoming.createdAt = data.pocket[idx]!.createdAt;
        data.pocket[idx] = incoming;
      } else {
        data.pocket.unshift(incoming);
      }
      savePreviewAssistantData(data);
      return structuredClone(data) as T;
    }
    case 'delete_pocket_entry_cmd': {
      const presets = await import('@/services/assistant-presets');
      const data = loadPreviewAssistantData(presets.defaultPreviewAssistantData);
      const id = String(args?.entryId ?? '');
      data.pocket = data.pocket.filter((p) => p.id !== id);
      savePreviewAssistantData(data);
      return structuredClone(data) as T;
    }
    case 'save_tech_categories_cmd': {
      const presets = await import('@/services/assistant-presets');
      const data = loadPreviewAssistantData(presets.defaultPreviewAssistantData);
      data.techCategories = structuredClone(args?.categories as TechniqueCategory[]);
      savePreviewAssistantData(data);
      return structuredClone(data) as T;
    }
    case 'delete_tech_category_cmd': {
      const presets = await import('@/services/assistant-presets');
      const data = loadPreviewAssistantData(presets.defaultPreviewAssistantData);
      const categoryId = String(args?.categoryId ?? '');
      const strategy = args?.strategy as DeleteTechCategoryStrategy | undefined;
      if (strategy?.mode === 'migrate') {
        data.techEntries = data.techEntries.map((entry) =>
          entry.categoryId === categoryId
            ? { ...entry, categoryId: strategy.targetCategoryId, updatedAt: Date.now() }
            : entry,
        );
      } else {
        data.techEntries = data.techEntries.filter((entry) => entry.categoryId !== categoryId);
      }
      data.techCategories = data.techCategories.filter((c) => c.id !== categoryId);
      savePreviewAssistantData(data);
      return structuredClone(data) as T;
    }
    case 'upsert_tech_entry_cmd': {
      const presets = await import('@/services/assistant-presets');
      const data = loadPreviewAssistantData(presets.defaultPreviewAssistantData);
      const incoming = structuredClone(args?.entry as TechniqueEntry);
      const idx = data.techEntries.findIndex((t) => t.id === incoming.id);
      if (idx >= 0) {
        incoming.createdAt = data.techEntries[idx]!.createdAt;
        incoming.isPreset = data.techEntries[idx]!.isPreset;
        data.techEntries[idx] = incoming;
      } else {
        data.techEntries.unshift(incoming);
      }
      savePreviewAssistantData(data);
      return structuredClone(data) as T;
    }
    case 'delete_tech_entry_cmd': {
      const presets = await import('@/services/assistant-presets');
      const data = loadPreviewAssistantData(presets.defaultPreviewAssistantData);
      const id = String(args?.entryId ?? '');
      data.techEntries = data.techEntries.filter((t) => t.id !== id);
      savePreviewAssistantData(data);
      return structuredClone(data) as T;
    }
    case 'restore_preset_techniques_cmd': {
      const presets = await import('@/services/assistant-presets');
      const data = loadPreviewAssistantData(presets.defaultPreviewAssistantData);
      const catIds = new Set(data.techCategories.map((c) => c.id));
      let restoredCategories = 0;
      for (const cat of presets.defaultPreviewTechCategories()) {
        if (!catIds.has(cat.id)) {
          data.techCategories.push(cat);
          catIds.add(cat.id);
          restoredCategories += 1;
        }
      }
      const entryIds = new Set(data.techEntries.map((t) => t.id));
      let restoredEntries = 0;
      for (const entry of presets.defaultPreviewTechEntries()) {
        if (!entryIds.has(entry.id)) {
          const fallbackCat = data.techCategories[0]?.id ?? entry.categoryId;
          data.techEntries.push({
            ...entry,
            categoryId: catIds.has(entry.categoryId) ? entry.categoryId : fallbackCat,
          });
          entryIds.add(entry.id);
          restoredEntries += 1;
        }
      }
      if (restoredCategories > 0 || restoredEntries > 0) {
        savePreviewAssistantData(data);
      }
      return {
        data: structuredClone(data),
        restoredCategories,
        restoredEntries,
        changedRelPaths: [],
      } satisfies RestorePresetsResult as T;
    }
    case 'update_assistant_prefs_cmd': {
      const prefs = structuredClone(args?.prefs as AssistantPrefs);
      DEMO_CONFIG.assistantPrefs = prefs;
      try {
        localStorage.setItem('mewse:preview-assistant-prefs', JSON.stringify(prefs));
      } catch {
        // ignore
      }
      return { ...DEMO_CONFIG, assistantPrefs: prefs } as T;
    }
    case 'get_semantic_pack_status_cmd':
      return demo.demoSemanticPackStatus() as T;
    case 'import_semantic_pack_cmd':
      return demo.demoImportSemanticPack() as T;
    case 'download_semantic_pack_cmd':
      return demo.demoImportSemanticPack() as T;
    case 'cancel_semantic_pack_download_cmd':
      return undefined as T;
    case 'search_semantic_words_cmd':
      return demo.demoSearchSemanticWords(
        String(args?.query ?? ''),
        typeof args?.perGroup === 'number' ? args.perGroup : 10,
      ) as T;
    default:
      throw new Error(`预览模式暂不支持命令：${command}`);
  }
}

function loadPreviewJournalData(
  bookId: string,
  fallbackFactory: (id: string) => JournalData,
): JournalData {
  try {
    const raw = localStorage.getItem(`mewse:preview-journal:${bookId}`);
    if (raw) return JSON.parse(raw) as JournalData;
  } catch {
    // ignore
  }
  return structuredClone(fallbackFactory(bookId));
}

function savePreviewJournalData(bookId: string, data: JournalData): void {
  try {
    localStorage.setItem(`mewse:preview-journal:${bookId}`, JSON.stringify(data));
  } catch {
    // ignore
  }
}

function loadPreviewStudioData(
  bookId: string,
  fallbackFactory: (id: string) => StudioData,
): StudioData {
  try {
    const raw = localStorage.getItem(`mewse:preview-studio:${bookId}`);
    if (raw) return JSON.parse(raw) as StudioData;
  } catch {
    // ignore
  }
  return structuredClone(fallbackFactory(bookId));
}

function savePreviewStudioData(bookId: string, data: StudioData): void {
  try {
    localStorage.setItem(`mewse:preview-studio:${bookId}`, JSON.stringify(data));
  } catch {
    // ignore
  }
}

function loadPreviewAssistantData(fallbackFactory: () => AssistantData): AssistantData {
  try {
    const raw = localStorage.getItem('mewse:preview-assistant-data');
    if (raw) return JSON.parse(raw) as AssistantData;
  } catch {
    // ignore
  }
  return structuredClone(fallbackFactory());
}

function savePreviewAssistantData(data: AssistantData): void {
  try {
    localStorage.setItem('mewse:preview-assistant-data', JSON.stringify(data));
  } catch {
    // ignore
  }
}

function localTodayKey(): string {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function rollPreviewDailyQuote(data: AssistantData, date: string): DailyQuoteResult {
  const sentences = data.pocket.filter((p) => p.category === 'sentence');
  if (sentences.length === 0) {
    try {
      localStorage.removeItem('mewse:preview-daily-quote');
    } catch {
      // ignore
    }
    return { date, entry: null };
  }
  let cache: DailyQuoteCache | null = null;
  try {
    const raw = localStorage.getItem('mewse:preview-daily-quote');
    if (raw) cache = JSON.parse(raw) as DailyQuoteCache;
  } catch {
    // ignore
  }
  if (cache && cache.date === date) {
    const matched = sentences.find((s) => s.id === cache?.entryId);
    if (matched) return { date, entry: matched };
  }
  const prevId = cache?.entryId ?? '';
  let idx = Math.floor(Math.random() * sentences.length);
  if (sentences.length > 1 && sentences[idx]?.id === prevId) {
    idx = (idx + 1) % sentences.length;
  }
  const chosen = sentences[idx] ?? sentences[0]!;
  try {
    localStorage.setItem(
      'mewse:preview-daily-quote',
      JSON.stringify({ date, entryId: chosen.id } satisfies DailyQuoteCache),
    );
  } catch {
    // ignore
  }
  return { date, entry: chosen };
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

/* ---------------------------- 章节历史快照（M4） ---------------------------- */

/** 列出某文档的全部历史快照（倒序）。 */
export const listSnapshots = (
  workspacePath: string,
  bookId: string,
  docId: string,
): Promise<SnapshotMeta[]> => call('list_snapshots_cmd', { workspacePath, bookId, docId });

/** 为当前正文手动创建快照（正文由后端从磁盘读取，避免信任前端缓存）。 */
export const createSnapshot = (
  workspacePath: string,
  bookId: string,
  docId: string,
  note: string,
): Promise<SnapshotMeta> => call('create_snapshot_cmd', { workspacePath, bookId, docId, note });

/** 读取快照元数据与正文。 */
export const readSnapshot = (
  workspacePath: string,
  bookId: string,
  docId: string,
  snapId: string,
): Promise<SnapshotPayload> =>
  call('read_snapshot_cmd', { workspacePath, bookId, docId, snapId });

/** 快照与当前正文的行/词级差异（左侧快照、右侧当前正文）。 */
export const diffSnapshot = (
  workspacePath: string,
  bookId: string,
  docId: string,
  snapId: string,
  currentContent: string | null,
): Promise<SnapshotDiff> =>
  call('diff_snapshot_cmd', { workspacePath, bookId, docId, snapId, currentContent });

/** 恢复快照；后端强制先留存 `pre_revert` 保护快照再落盘。 */
export const restoreSnapshot = (
  workspacePath: string,
  bookId: string,
  docId: string,
  snapId: string,
): Promise<SnapshotRestoreResult> =>
  call('restore_snapshot_cmd', { workspacePath, bookId, docId, snapId });

/** 按日滚动策略检查是否需要生成自动快照（切章/关闭/检查点时调用）。 */
export const maybeAutoSnapshot = (
  workspacePath: string,
  bookId: string,
  docId: string,
): Promise<SnapshotMeta | null> =>
  call('maybe_auto_snapshot_cmd', { workspacePath, bookId, docId });

/* ---------------------------- 码字热力图（M4） ---------------------------- */

/** 查询年度码字热力图（`bookId` 为空表示当前书库汇总）。 */
export const getHeatmap = (
  workspacePath: string,
  bookId: string | null,
  year: number,
): Promise<HeatmapResult> => call('get_heatmap_cmd', { workspacePath, bookId, year });

/** 持久化单部作品的视图状态（双栏开关、比例、折叠态等）。 */
export const saveBookViewState = (
  workspacePath: string,
  bookId: string,
  patch: BookViewStatePatch,
): Promise<void> => call('save_book_view_state_cmd', { workspacePath, bookId, patch });

export const getBookMeta = (workspacePath: string, bookId: string): Promise<BookMeta> =>
  call('get_book_meta', { workspacePath, bookId });

/* ---------------------------- 云备份与同步（M5） ---------------------------- */

/** 只读预检云端备份目录结构（用于整库导入弹窗）。 */
export const inspectCloudWorkspace = (cloudPath: string): Promise<CloudWorkspaceInspect> =>
  call('inspect_cloud_workspace_cmd', { cloudPath });

/** 从云端备份目录导入整座书库到本地，并自动关联云目录与初始基线。 */
export const importWorkspaceFromCloud = (
  cloudPath: string,
  localTargetPath: string,
): Promise<CloudWorkspaceImportResult> =>
  call('import_workspace_from_cloud_cmd', { cloudPath, localTargetPath });

/** 获取当前云同步状态概览（可选触发云目录低频预检）。 */
export const getSyncOverview = (
  workspacePath: string,
  checkCloud: boolean,
): Promise<SyncOverview> => call('get_sync_overview_cmd', { workspacePath, checkCloud });

/** 关联或更换云备份目录，并立即执行首轮基线检查。 */
export const setSyncTarget = (
  workspacePath: string,
  cloudPath: string,
): Promise<SyncOverview> => call('set_sync_target_cmd', { workspacePath, cloudPath });

/** 解除云备份目录关联（绝不删除任何文稿）。 */
export const unlinkSyncTarget = (workspacePath: string): Promise<SyncOverview> =>
  call('unlink_sync_target_cmd', { workspacePath });

/** 更新云同步偏好开关。 */
export const updateSyncSettings = (
  workspacePath: string,
  patch: { checkOnOpen?: boolean; autoPullCleanUpdates?: boolean },
): Promise<SyncOverview> =>
  call('update_sync_settings_cmd', {
    workspacePath,
    checkOnOpen: patch.checkOnOpen,
    autoPullCleanUpdates: patch.autoPullCleanUpdates,
  });

/** 手动「立即同步」或全库深度检查。 */
export const syncNow = (
  workspacePath: string,
  forceHashCheck = true,
): Promise<SyncOverview> => call('sync_now_cmd', { workspacePath, forceHashCheck });

/** 确认从云端拉取更新列表（覆盖前为本地旧版留存快照）。 */
export const applyCloudUpdates = (
  workspacePath: string,
  relPaths: string[],
): Promise<ApplyCloudUpdatesResult> =>
  call('apply_cloud_updates_cmd', { workspacePath, relPaths });

/** 仲裁云端双端分叉冲突。 */
export const resolveSyncConflict = (
  workspacePath: string,
  relPath: string,
  resolution: SyncConflictResolution,
  localContentOverride: string | null = null,
): Promise<SyncResolutionResult> =>
  call('resolve_sync_conflict_cmd', {
    workspacePath,
    relPath,
    resolution,
    localContentOverride,
  });

/** 解决单端缺失确认项。 */
export const resolveMissingItem = (
  workspacePath: string,
  relPath: string,
  action: MissingResolutionAction,
): Promise<SyncOverview> =>
  call('resolve_missing_item_cmd', { workspacePath, relPath, action });

/* ------------------------- File Watcher 外部感知（M5） ------------------------- */

export const stopBookWatcher = (): Promise<void> => call('stop_book_watcher_cmd');

export const setWatcherOpenDocs = (docIds: string[]): Promise<void> =>
  call('set_watcher_open_docs_cmd', { docIds });

export const ackExternalCleanReload = (
  workspacePath: string,
  bookId: string,
  docId: string,
): Promise<ExternalReloadAck> =>
  call('ack_external_clean_reload_cmd', { workspacePath, bookId, docId });

export const resolveExternalConflict = (
  workspacePath: string,
  bookId: string,
  docId: string,
  resolution: ExternalConflictResolution,
  localContent: string,
): Promise<ExternalResolutionResult> =>
  call('resolve_external_conflict_cmd', {
    workspacePath,
    bookId,
    docId,
    resolution,
    localContent,
  });

export const resolveExternalDeleted = (
  workspacePath: string,
  bookId: string,
  docId: string,
  action: ExternalDeletedAction,
  localContent: string,
): Promise<ExternalDeletedResult> =>
  call('resolve_external_deleted_cmd', {
    workspacePath,
    bookId,
    docId,
    action,
    localContent,
  });

export const diffTexts = (left: string, right: string): Promise<SnapshotDiff> =>
  call('diff_texts_cmd', { left, right });

/* ------------------------- M5 Tauri 事件监听桥接 ------------------------- */

export async function listenWatcherEvents(
  handler: (event: WatcherFsEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<WatcherFsEvent>('watcher:fs-event', (event) => {
    handler(event.payload);
  });
}

export async function listenSyncStatusChanged(
  handler: (overview: SyncOverview) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<SyncOverview>('sync:status-changed', (event) => {
    handler(event.payload);
  });
}

export async function listenCloudUpdatesDetected(
  handler: (payload: { updates: SyncOverview['pendingUpdates']; missingItems: MissingItem[] }) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<{ updates: SyncOverview['pendingUpdates']; missingItems: MissingItem[] }>(
    'sync:cloud-updates-detected',
    (event) => {
      handler(event.payload);
    },
  );
}

export async function listenSyncConflictDetected(
  handler: (payload: { conflicts: SyncConflictItem[] }) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<{ conflicts: SyncConflictItem[] }>('sync:conflict-detected', (event) => {
    handler(event.payload);
  });
}

export async function listenTrashAutoPurged(
  handler: (payload: { bookId: string; purgedCount: number }) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<{ bookId: string; purgedCount: number }>('trash:auto-purged', (event) => {
    handler(event.payload);
  });
}

/* ------------------------- V2 阶段一：设定台（Studio） ------------------------- */

export const loadStudioData = (workspacePath: string, bookId: string): Promise<StudioData> =>
  call('load_studio_data_cmd', { workspacePath, bookId });

export const saveWorldCategories = (
  workspacePath: string,
  bookId: string,
  categories: WorldCategory[],
): Promise<StudioData> => call('save_world_categories_cmd', { workspacePath, bookId, categories });

export const deleteWorldCategory = (
  workspacePath: string,
  bookId: string,
  categoryId: string,
  strategy: DeleteCategoryStrategy,
): Promise<StudioData> =>
  call('delete_world_category_cmd', { workspacePath, bookId, categoryId, strategy });

export const upsertWorldEntry = (
  workspacePath: string,
  bookId: string,
  entry: WorldEntry,
): Promise<StudioData> => call('upsert_world_entry_cmd', { workspacePath, bookId, entry });

export const deleteWorldEntry = (
  workspacePath: string,
  bookId: string,
  entryId: string,
): Promise<StudioData> => call('delete_world_entry_cmd', { workspacePath, bookId, entryId });

export const upsertCharacter = (
  workspacePath: string,
  bookId: string,
  item: CharacterItem,
): Promise<StudioData> => call('upsert_character_cmd', { workspacePath, bookId, item });

export const deleteCharacter = (
  workspacePath: string,
  bookId: string,
  charId: string,
): Promise<StudioData> => call('delete_character_cmd', { workspacePath, bookId, charId });

export const saveCharacterGraph = (
  workspacePath: string,
  bookId: string,
  graph: CharacterGraph,
): Promise<StudioData> => call('save_character_graph_cmd', { workspacePath, bookId, graph });

export const saveMasterOutline = (
  workspacePath: string,
  bookId: string,
  markdown: string,
): Promise<StudioData> => call('save_master_outline_cmd', { workspacePath, bookId, markdown });

export const savePlotBeats = (
  workspacePath: string,
  bookId: string,
  beats: PlotBeat[],
): Promise<StudioData> => call('save_plot_beats_cmd', { workspacePath, bookId, beats });

export const savePlotTimelines = (
  workspacePath: string,
  bookId: string,
  timelines: PlotTimelines,
): Promise<StudioData> => call('save_plot_timelines_cmd', { workspacePath, bookId, timelines });

export const updateStudioPrefs = (prefs: StudioPrefs): Promise<AppConfig> =>
  call('update_studio_prefs_cmd', { prefs });

/* -------------------- V2 统一面板多窗与跨窗拖拽（设定台 / 手账 / 锦囊） -------------------- */

export const getPanelWindowContext = (panelId: PanelId): Promise<PanelWindowBootstrap> =>
  call('get_panel_window_context_cmd', { panelId });

export const openPanelWindow = (
  panelId: PanelId,
  params: {
    workspacePath: string;
    bookId?: string | null;
    bookTitle?: string | null;
    activeDocId?: string | null;
    navigate?: Record<string, unknown> | null;
    anchorAtCursor?: boolean;
  },
): Promise<void> =>
  call('open_panel_window_cmd', {
    panelId,
    workspacePath: params.workspacePath,
    bookId: params.bookId ?? null,
    bookTitle: params.bookTitle ?? null,
    activeDocId: params.activeDocId ?? null,
    navigate: params.navigate ?? null,
    anchorAtCursor: params.anchorAtCursor ?? false,
  });

export const closePanelWindow = (panelId: PanelId): Promise<void> =>
  call('close_panel_window_cmd', { panelId });

export const confirmPanelClose = (panelId: PanelId): Promise<void> =>
  call('confirm_panel_close_cmd', { panelId });

export const setPanelWindowPinned = (panelId: PanelId, pinned: boolean): Promise<AppConfig> =>
  call('set_panel_window_pinned_cmd', { panelId, pinned });

export const requestPanelMode = (
  panelId: PanelId,
  mode: PanelMode,
  dockSide?: 'left' | 'right',
  options?: { collapseSidebar?: boolean; skipRectPersist?: boolean },
): Promise<void> =>
  call('request_panel_mode_cmd', {
    panelId,
    mode,
    dockSide: dockSide ?? null,
    collapseSidebar: options?.collapseSidebar ?? false,
    skipRectPersist: options?.skipRectPersist ?? false,
  });

export const reportPanelDockStage = (stage: StudioDockStage | null): Promise<void> =>
  call('report_panel_dock_stage_cmd', { stage });

export const beginPanelWindowDrag = (panelId: PanelId): Promise<void> =>
  call('begin_panel_window_drag_cmd', { panelId });

export const updatePanelWindowDrag = (panelId: PanelId): Promise<StudioDockPreviewEvent> =>
  call('update_panel_window_drag_cmd', { panelId });

export const endPanelWindowDrag = (
  panelId: PanelId,
  cancelled: boolean,
): Promise<StudioDragEndResult> =>
  call('end_panel_window_drag_cmd', { panelId, cancelled });

export const startPanelResize = (direction: StudioResizeDirection): Promise<void> =>
  call('start_panel_resize_cmd', { direction });

export const togglePanelMaximize = (): Promise<boolean> =>
  call('toggle_panel_maximize_cmd');

export const syncPanelWorkbenchContext = (params: {
  workspacePath: string;
  bookId?: string | null;
  bookTitle?: string | null;
  activeDocId?: string | null;
}): Promise<void> => {
  if (!isTauriRuntime()) return Promise.resolve();
  return call('sync_panel_workbench_context_cmd', {
    workspacePath: params.workspacePath,
    bookId: params.bookId ?? null,
    bookTitle: params.bookTitle ?? null,
    activeDocId: params.activeDocId ?? null,
  });
};

export const broadcastPanelBookTree = (tree: BookTree | null): Promise<void> => {
  if (!isTauriRuntime()) return Promise.resolve();
  return call('broadcast_panel_book_tree_cmd', { tree });
};

export const dispatchPanelAction = (
  action: PanelWorkbenchAction,
  focusMain = false,
): Promise<void> => {
  if (!isTauriRuntime()) return Promise.resolve();
  return call('dispatch_panel_action_cmd', { action, focusMain });
};

export const isPanelWindowOpen = (panelId: PanelId): Promise<boolean> => {
  if (!isTauriRuntime()) return Promise.resolve(false);
  return call('is_panel_window_open_cmd', { panelId });
};

export async function listenPanelDockPreview(
  handler: (payload: StudioDockPreviewEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<StudioDockPreviewEvent>('panel:dock-preview', (event) => {
    handler(event.payload);
  });
}

export async function listenPanelModeRequested(
  handler: (payload: PanelModeRequestedEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<PanelModeRequestedEvent>('panel:mode-requested', (event) => {
    handler(event.payload);
  });
}

export async function listenPanelWindowClosed(
  handler: (payload: PanelWindowClosedEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<PanelWindowClosedEvent>('panel:window-closed', (event) => {
    handler(event.payload);
  });
}

export async function listenPanelCloseRequested(handler: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen('panel:close-requested', () => {
    handler();
  });
}

export async function listenPanelContextChanged(
  handler: (ctx: PanelWindowContext) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<PanelWindowContext>('panel:context-changed', (event) => {
    handler(event.payload);
  });
}

export async function listenPanelNavigate(
  handler: (payload: Record<string, unknown>) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<Record<string, unknown>>('panel:navigate', (event) => {
    handler(event.payload);
  });
}

export async function listenPanelTreeUpdated(
  handler: (tree: BookTree | null) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<BookTree | null>('panel:tree-updated', (event) => {
    handler(event.payload);
  });
}

export async function listenPanelWorkbenchAction(
  handler: (action: PanelWorkbenchAction) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<PanelWorkbenchAction>('panel:workbench-action', (event) => {
    handler(event.payload);
  });
}

export async function listenStudioDataUpdated(
  handler: (payload: StudioDataUpdatedEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<StudioDataUpdatedEvent>('studio:data-updated', (event) => {
    handler(event.payload);
  });
}

export async function listenStudioPrefsUpdated(
  handler: (prefs: StudioPrefs) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<StudioPrefs>('studio:prefs-updated', (event) => {
    handler(event.payload);
  });
}

export async function listenStudioSyncReloaded(handler: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen('studio:sync-reloaded', () => {
    handler();
  });
}

export async function listenJournalDataUpdated(
  handler: (payload: JournalDataUpdatedEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<JournalDataUpdatedEvent>('journal:data-updated', (event) => {
    handler(event.payload);
  });
}

export async function listenJournalPrefsUpdated(
  handler: (prefs: JournalPrefs) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<JournalPrefs>('journal:prefs-updated', (event) => {
    handler(event.payload);
  });
}

export async function listenJournalSyncReloaded(handler: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen('journal:sync-reloaded', () => {
    handler();
  });
}

export async function listenAssistantDataUpdated(
  handler: (payload: AssistantDataUpdatedEvent) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<AssistantDataUpdatedEvent>('assistant:data-updated', (event) => {
    handler(event.payload);
  });
}

export async function listenAssistantPrefsUpdated(
  handler: (prefs: AssistantPrefs) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<AssistantPrefs>('assistant:prefs-updated', (event) => {
    handler(event.payload);
  });
}

export async function listenThemeChanged(
  handler: (theme: ThemeId) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<ThemeId>('app:theme-changed', (event) => {
    handler(event.payload);
  });
}

/* ------------------------- V2 阶段二：手账（Journal） ------------------------- */

export const loadJournalData = (workspacePath: string, bookId: string): Promise<JournalData> =>
  call('load_journal_data_cmd', { workspacePath, bookId });

export const saveJournalAnnotations = (
  workspacePath: string,
  bookId: string,
  annotations: AnnotationItem[],
): Promise<JournalData> =>
  call('save_journal_annotations_cmd', { workspacePath, bookId, annotations });

export const saveJournalForeshadows = (
  workspacePath: string,
  bookId: string,
  foreshadows: ForeshadowItem[],
): Promise<JournalData> =>
  call('save_journal_foreshadows_cmd', { workspacePath, bookId, foreshadows });

export const saveJournalNotes = (
  workspacePath: string,
  bookId: string,
  notes: NoteItem[],
): Promise<JournalData> =>
  call('save_journal_notes_cmd', { workspacePath, bookId, notes });

export const saveChapterJournalMeta = (
  workspacePath: string,
  bookId: string,
  docId: string,
  authorNote: string | null,
): Promise<JournalData> =>
  call('save_chapter_journal_meta_cmd', { workspacePath, bookId, docId, authorNote });

export const saveJournalCheckPrefs = (
  workspacePath: string,
  bookId: string,
  checkPrefs: CheckPrefs,
): Promise<JournalData> =>
  call('save_journal_check_prefs_cmd', { workspacePath, bookId, checkPrefs });

export const updateJournalPrefs = (prefs: JournalPrefs): Promise<AppConfig> =>
  call('update_journal_prefs_cmd', { prefs });

/* ------------------- V2 阶段二：写作体检与设定反查（S2-4） ------------------- */

export const buildJournalCheckReport = (
  workspacePath: string,
  bookId: string,
  scope: CheckScope,
  activeDocId: string | null,
  dirtyOverrides: CheckTextOverride[],
): Promise<CheckReport> =>
  call('build_journal_check_report_cmd', {
    workspacePath,
    bookId,
    scope,
    activeDocId,
    dirtyOverrides,
  });

export const locateCheckWord = (
  workspacePath: string,
  bookId: string,
  docId: string,
  word: string,
  contentOverride?: string | null,
): Promise<Array<[number, number, number]>> =>
  call('locate_check_word_cmd', {
    workspacePath,
    bookId,
    docId,
    word,
    contentOverride: contentOverride ?? null,
  });

export const scanStudioOccurrences = (
  workspacePath: string,
  bookId: string,
  name: string,
  aliases: string[],
  dirtyOverrides: CheckTextOverride[] = [],
): Promise<OccurrenceReport> =>
  call('scan_studio_occurrences_cmd', { workspacePath, bookId, name, aliases, dirtyOverrides });

export const applyStudioRename = (
  workspacePath: string,
  bookId: string,
  name: string,
  aliases: string[],
  newName: string,
  selections: RenameSelection[] | null,
): Promise<RenameApplyResult> =>
  call('apply_studio_rename_cmd', {
    workspacePath,
    bookId,
    name,
    aliases,
    newName,
    selections,
  });

/* ----------------------- V2 阶段三：锦囊（Assistant） ----------------------- */

export const loadAssistantData = (workspacePath: string): Promise<AssistantData> =>
  call('load_assistant_data_cmd', { workspacePath });

export const getDailyQuote = (
  workspacePath: string,
  dateKey?: string | null,
): Promise<DailyQuoteResult> =>
  call('get_daily_quote_cmd', { workspacePath, dateKey: dateKey ?? null });

export const upsertPocketEntry = (
  workspacePath: string,
  entry: PocketEntry,
): Promise<AssistantData> => call('upsert_pocket_entry_cmd', { workspacePath, entry });

export const deletePocketEntry = (
  workspacePath: string,
  entryId: string,
): Promise<AssistantData> => call('delete_pocket_entry_cmd', { workspacePath, entryId });

export const saveTechCategories = (
  workspacePath: string,
  categories: TechniqueCategory[],
): Promise<AssistantData> => call('save_tech_categories_cmd', { workspacePath, categories });

export const deleteTechCategory = (
  workspacePath: string,
  categoryId: string,
  strategy: DeleteTechCategoryStrategy,
): Promise<AssistantData> =>
  call('delete_tech_category_cmd', { workspacePath, categoryId, strategy });

export const upsertTechEntry = (
  workspacePath: string,
  entry: TechniqueEntry,
): Promise<AssistantData> => call('upsert_tech_entry_cmd', { workspacePath, entry });

export const deleteTechEntry = (
  workspacePath: string,
  entryId: string,
): Promise<AssistantData> => call('delete_tech_entry_cmd', { workspacePath, entryId });

export const restorePresetTechniques = (
  workspacePath: string,
): Promise<RestorePresetsResult> => call('restore_preset_techniques_cmd', { workspacePath });

export const updateAssistantPrefs = (prefs: AssistantPrefs): Promise<AppConfig> =>
  call('update_assistant_prefs_cmd', { prefs });

export async function listenAssistantSyncReloaded(handler: () => void): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen('assistant:sync-reloaded', () => {
    handler();
  });
}

/* -------------------------- 织意寻词（本地语义检词） -------------------------- */

export const getSemanticPackStatus = (): Promise<SemanticPackStatus> =>
  call('get_semantic_pack_status_cmd');

export const importSemanticPack = (sourceDir: string): Promise<SemanticImportResult> =>
  call('import_semantic_pack_cmd', { sourceDir });

export const downloadSemanticPack = (): Promise<SemanticImportResult> =>
  call('download_semantic_pack_cmd');

export const cancelSemanticPackDownload = (): Promise<void> =>
  call('cancel_semantic_pack_download_cmd');

export async function listenSemanticDownloadProgress(
  handler: (progress: SemanticDownloadProgress) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) return () => {};
  return listen<SemanticDownloadProgress>('semantic:download-progress', (event) => {
    handler(event.payload);
  });
}

export const searchSemanticWords = (
  query: string,
  perGroup = 10,
): Promise<SemanticSearchResult> => call('search_semantic_words_cmd', { query, perGroup });

/* ---------------- V3 阶段一：LLM 引擎与桌宠/缪斯偏好 ---------------- */

interface PreviewStoredLlmProfile {
  id: string;
  name: string;
  protocol: LlmProtocol;
  baseUrl: string;
  useExactEndpoint: boolean;
  model: string;
  apiKey: string;
  customHeaders: LlmHeader[];
  temperature: number | null;
  maxTokens: number | null;
  updatedAt: number;
}

interface PreviewStoredLlmConfig {
  schemaVersion: number;
  defaultProfileId: string | null;
  profiles: PreviewStoredLlmProfile[];
  proxyMode: LlmProxyMode;
  proxyUrl: string | null;
  timeoutSecs: number;
}

const PREVIEW_LLM_CONFIG_KEY = 'mewse:preview:llmConfig';

const DEFAULT_PREVIEW_MASCOT_PREFS: MascotPrefs = {
  visible: true,
  edge: 'right',
  offsetYRatio: 0.86,
};

const DEFAULT_PREVIEW_MUSE_PREFS: MusePrefs = {
  open: false,
  mode: 'docked',
  lastNonFullMode: 'docked',
  dockSide: 'right',
  dockWidthPct: 36,
  pinned: false,
  floatX: null,
  floatY: null,
  floatW: 440,
  floatH: 620,
};

const previewLlmConfigListeners = new Set<(view: LlmConfigView) => void>();
const previewLlmStreamListeners = new Set<(env: LlmStreamEnvelope) => void>();
const previewMascotPrefsListeners = new Set<(prefs: MascotPrefs) => void>();
const previewMusePrefsListeners = new Set<(prefs: MusePrefs) => void>();
const previewStreamTimers = new Map<
  string,
  { timers: number[]; profileId: string; settled: boolean }
>();

function previewMaskApiKey(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const chars = Array.from(trimmed);
  if (chars.length <= 8) return '****';
  return `${chars.slice(0, 3).join('')}****${chars.slice(-4).join('')}`;
}

function previewResolveEndpoint(
  protocol: LlmProtocol,
  baseUrl: string,
  useExactEndpoint: boolean,
): string {
  const trimmed = baseUrl.trim();
  if (!/^https?:\/\/.+/i.test(trimmed)) {
    throw {
      code: 'LLM',
      detail: {
        kind: 'INVALID_CONFIG',
        status: null,
        message: '仅支持 http:// 或 https:// 接口地址',
        retryable: false,
      },
    };
  }
  if (useExactEndpoint) return trimmed;
  const suffix =
    protocol === 'openai_responses'
      ? '/responses'
      : protocol === 'anthropic_messages'
        ? '/messages'
        : '/chat/completions';
  const stripped = trimmed.replace(/\/+$/, '');
  if (stripped.endsWith(suffix)) return stripped;
  if (/\/v\d+$/.test(stripped)) return `${stripped}${suffix}`;
  return `${stripped}/v1${suffix}`;
}

function loadPreviewLlmConfig(): PreviewStoredLlmConfig {
  const empty: PreviewStoredLlmConfig = {
    schemaVersion: 1,
    defaultProfileId: null,
    profiles: [],
    proxyMode: 'system',
    proxyUrl: null,
    timeoutSecs: 120,
  };
  if (typeof window === 'undefined') return empty;
  try {
    const raw = window.localStorage.getItem(PREVIEW_LLM_CONFIG_KEY);
    if (!raw) return empty;
    const parsed = JSON.parse(raw) as Partial<PreviewStoredLlmConfig>;
    return {
      schemaVersion: 1,
      defaultProfileId: typeof parsed.defaultProfileId === 'string' ? parsed.defaultProfileId : null,
      profiles: Array.isArray(parsed.profiles) ? parsed.profiles : [],
      proxyMode:
        parsed.proxyMode === 'direct' || parsed.proxyMode === 'manual' ? parsed.proxyMode : 'system',
      proxyUrl: typeof parsed.proxyUrl === 'string' ? parsed.proxyUrl : null,
      timeoutSecs:
        typeof parsed.timeoutSecs === 'number'
          ? Math.max(15, Math.min(300, Math.round(parsed.timeoutSecs)))
          : 120,
    };
  } catch {
    return empty;
  }
}

function savePreviewLlmConfig(cfg: PreviewStoredLlmConfig): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PREVIEW_LLM_CONFIG_KEY, JSON.stringify(cfg));
  } catch {
    // 隐私模式或配额限制时忽略
  }
}

function toPreviewLlmConfigView(cfg: PreviewStoredLlmConfig): LlmConfigView {
  const profiles: LlmProfileView[] = cfg.profiles.map((p) => {
    const trimmed = p.apiKey.trim();
    return {
      id: p.id,
      name: p.name,
      protocol: p.protocol,
      baseUrl: p.baseUrl,
      useExactEndpoint: p.useExactEndpoint,
      model: p.model,
      hasApiKey: trimmed.length > 0,
      apiKeyMasked: previewMaskApiKey(trimmed),
      customHeaders: p.customHeaders ?? [],
      temperature: p.temperature ?? null,
      maxTokens: p.maxTokens ?? null,
      updatedAt: p.updatedAt,
    };
  });
  return {
    schemaVersion: 1,
    defaultProfileId: cfg.defaultProfileId,
    profiles,
    proxyMode: cfg.proxyMode,
    proxyUrl: cfg.proxyUrl,
    timeoutSecs: cfg.timeoutSecs,
  };
}

function upsertPreviewLlmProfile(input: LlmProfileInput): LlmConfigView {
  const name = input.name.trim();
  const model = input.model.trim();
  const baseUrl = input.baseUrl.trim();
  if (!name) {
    throw {
      code: 'LLM',
      detail: { kind: 'INVALID_CONFIG', message: '模型档案名称不能为空', retryable: false },
    };
  }
  if (!model) {
    throw {
      code: 'LLM',
      detail: { kind: 'INVALID_CONFIG', message: '模型 ID 不能为空', retryable: false },
    };
  }
  previewResolveEndpoint(input.protocol, baseUrl, Boolean(input.useExactEndpoint));

  const cfg = loadPreviewLlmConfig();
  const existingIdx = input.id
    ? cfg.profiles.findIndex((p) => p.id === input.id)
    : -1;
  const fallbackKey = existingIdx >= 0 ? (cfg.profiles[existingIdx]?.apiKey ?? '') : '';
  const apiKey = input.clearApiKey
    ? ''
    : typeof input.apiKey === 'string' && input.apiKey.trim().length > 0
      ? input.apiKey.trim()
      : fallbackKey;
  const id =
    (input.id && input.id.trim()) ||
    `prof-${Math.random().toString(36).slice(2, 10)}`;
  const profile: PreviewStoredLlmProfile = {
    id,
    name,
    protocol: input.protocol,
    baseUrl,
    useExactEndpoint: Boolean(input.useExactEndpoint),
    model,
    apiKey,
    customHeaders: (input.customHeaders ?? [])
      .filter((h) => h.name.trim().length > 0)
      .map((h) => ({ name: h.name.trim(), value: h.value.trim() })),
    temperature:
      typeof input.temperature === 'number' && Number.isFinite(input.temperature)
        ? Math.max(0, Math.min(2, Math.round(input.temperature * 100) / 100))
        : null,
    maxTokens:
      typeof input.maxTokens === 'number' && input.maxTokens > 0
        ? Math.min(200_000, Math.round(input.maxTokens))
        : null,
    updatedAt: Date.now(),
  };

  if (existingIdx >= 0) {
    cfg.profiles[existingIdx] = profile;
  } else {
    cfg.profiles.push(profile);
  }
  if (!cfg.defaultProfileId || !cfg.profiles.some((p) => p.id === cfg.defaultProfileId)) {
    cfg.defaultProfileId = profile.id;
  }
  savePreviewLlmConfig(cfg);
  return toPreviewLlmConfigView(cfg);
}

function deletePreviewLlmProfile(profileId: string): LlmConfigView {
  const cfg = loadPreviewLlmConfig();
  cfg.profiles = cfg.profiles.filter((p) => p.id !== profileId);
  if (cfg.defaultProfileId === profileId) {
    cfg.defaultProfileId = cfg.profiles[0]?.id ?? null;
  }
  savePreviewLlmConfig(cfg);
  return toPreviewLlmConfigView(cfg);
}

function setDefaultPreviewLlmProfile(profileId: string): LlmConfigView {
  const cfg = loadPreviewLlmConfig();
  if (!cfg.profiles.some((p) => p.id === profileId)) {
    throw {
      code: 'LLM',
      detail: { kind: 'NOT_FOUND', message: '未找到模型档案', retryable: false },
    };
  }
  cfg.defaultProfileId = profileId;
  savePreviewLlmConfig(cfg);
  return toPreviewLlmConfigView(cfg);
}

function updatePreviewLlmNetwork(input: LlmNetworkSettingsInput): LlmConfigView {
  const cfg = loadPreviewLlmConfig();
  const proxyUrl = input.proxyUrl?.trim() || null;
  if (input.proxyMode === 'manual' && (!proxyUrl || !/^(https?|socks5h?|socks4a?):\/\//i.test(proxyUrl))) {
    throw {
      code: 'LLM',
      detail: { kind: 'INVALID_CONFIG', message: '请输入合法的手动代理地址', retryable: false },
    };
  }
  cfg.proxyMode = input.proxyMode;
  cfg.proxyUrl = proxyUrl;
  cfg.timeoutSecs = Math.max(15, Math.min(300, Math.round(input.timeoutSecs || 120)));
  savePreviewLlmConfig(cfg);
  return toPreviewLlmConfigView(cfg);
}

function runPreviewTestConnection(req: LlmTestRequest): LlmTestResult {
  const cfg = loadPreviewLlmConfig();
  const target = req.draft
    ? {
        protocol: req.draft.protocol,
        baseUrl: req.draft.baseUrl,
        useExactEndpoint: Boolean(req.draft.useExactEndpoint),
        model: req.draft.model.trim(),
      }
    : cfg.profiles.find((p) => p.id === (req.profileId || cfg.defaultProfileId));
  if (!target) {
    return {
      ok: false,
      latencyMs: 0,
      resolvedUrl: '',
      modelEcho: null,
      preview: null,
      errorKind: 'NOT_CONFIGURED',
      errorMessage: '尚未配置可用模型，请先在「模型设置」中添加',
    };
  }
  if (!target.model) {
    return {
      ok: false,
      latencyMs: 12,
      resolvedUrl: target.baseUrl,
      modelEcho: null,
      preview: null,
      errorKind: 'INVALID_CONFIG',
      errorMessage: '模型 ID 不能为空',
    };
  }
  try {
    const resolvedUrl = previewResolveEndpoint(
      target.protocol,
      target.baseUrl,
      target.useExactEndpoint,
    );
    return {
      ok: true,
      latencyMs: 138,
      resolvedUrl,
      modelEcho: target.model,
      preview: '已连通（预览模式）',
      errorKind: null,
      errorMessage: null,
    };
  } catch (err) {
    const msg =
      (err as { detail?: { message?: string } })?.detail?.message ?? '接口地址格式不合法';
    return {
      ok: false,
      latencyMs: 18,
      resolvedUrl: target.baseUrl,
      modelEcho: null,
      preview: null,
      errorKind: 'INVALID_CONFIG',
      errorMessage: msg,
    };
  }
}

function emitPreviewLlmConfig(view: LlmConfigView): void {
  for (const fn of previewLlmConfigListeners) fn(view);
}

function emitPreviewStreamEvent(env: LlmStreamEnvelope): void {
  for (const fn of previewLlmStreamListeners) fn(env);
}

function emitPreviewMascotPrefs(prefs: MascotPrefs): void {
  for (const fn of previewMascotPrefsListeners) fn(prefs);
}

function emitPreviewMusePrefs(prefs: MusePrefs): void {
  for (const fn of previewMusePrefsListeners) fn(prefs);
}

function normalizePreviewMascotPrefs(raw?: Partial<MascotPrefs>): MascotPrefs {
  const edge = raw?.edge === 'left' ? 'left' : 'right';
  const ratio =
    typeof raw?.offsetYRatio === 'number' && Number.isFinite(raw.offsetYRatio)
      ? Math.max(0.06, Math.min(0.94, Math.round(raw.offsetYRatio * 10000) / 10000))
      : DEFAULT_PREVIEW_MASCOT_PREFS.offsetYRatio;
  return {
    visible: raw?.visible ?? DEFAULT_PREVIEW_MASCOT_PREFS.visible,
    edge,
    offsetYRatio: ratio,
  };
}

function normalizePreviewMusePrefs(raw?: Partial<MusePrefs>): MusePrefs {
  const mode =
    raw?.mode === 'floating' || raw?.mode === 'fullscreen' || raw?.mode === 'docked'
      ? raw.mode
      : 'docked';
  return {
    ...DEFAULT_PREVIEW_MUSE_PREFS,
    ...raw,
    mode,
    lastNonFullMode: raw?.lastNonFullMode === 'floating' ? 'floating' : 'docked',
    dockSide: raw?.dockSide === 'left' ? 'left' : 'right',
    dockWidthPct: Math.max(28, Math.min(72, Math.round(raw?.dockWidthPct ?? 36))),
    floatW: Math.max(340, Math.round(raw?.floatW ?? 440)),
    floatH: Math.max(420, Math.round(raw?.floatH ?? 620)),
  };
}

function startPreviewLlmStream(req: LlmRequest, requestedId?: string): LlmStreamStartResult {
  const cfg = loadPreviewLlmConfig();
  const profileId = req.profileId || cfg.defaultProfileId;
  const profile = profileId ? cfg.profiles.find((p) => p.id === profileId) : null;
  if (!profile) {
    throw {
      code: 'LLM',
      detail: {
        kind: 'NOT_CONFIGURED',
        status: null,
        message: '尚未配置可用模型，请先在「模型设置」中添加',
        retryable: false,
      },
    };
  }
  const requestId = requestedId?.trim() || `req-preview-${Date.now().toString(36)}`;
  const lastUser = [...req.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const state = { timers: [] as number[], profileId: profile.id, settled: false };
  previewStreamTimers.set(requestId, state);

  const schedule = (delayMs: number, event: LlmStreamEnvelope['event']) => {
    const id = window.setTimeout(() => {
      const current = previewStreamTimers.get(requestId);
      if (!current || current.settled) return;
      if (event.type === 'done' || event.type === 'error' || event.type === 'cancelled') {
        current.settled = true;
        previewStreamTimers.delete(requestId);
      }
      emitPreviewStreamEvent({ requestId, profileId: profile.id, event });
    }, delayMs);
    state.timers.push(id);
  };

  if (typeof window !== 'undefined') {
    schedule(60, {
      type: 'thinkingDelta',
      text: `先梳理你的问题「${lastUser.slice(0, 24)}」……`,
    });
    schedule(260, {
      type: 'textDelta',
      text: '你好呀，主人喵~（当前为浏览器预览模拟流）\n\n',
    });
    schedule(480, {
      type: 'textDelta',
      text: `已使用模型 **${profile.model}**（\`${profile.protocol}\`）接通对话链路。`,
    });
    schedule(680, {
      type: 'textDelta',
      text: '\n\n在桌面端启动后，这里会由 Rust 内核直接向你的目标端点发起流式请求。',
    });
    schedule(820, {
      type: 'usage',
      usage: { promptTokens: 28, completionTokens: 46, totalTokens: 74, reasoningTokens: 12 },
    });
    schedule(900, { type: 'done', finishReason: 'stop' });
  }

  return { requestId, profileId: profile.id };
}

function cancelPreviewLlmStream(requestId: string): boolean {
  const entry = previewStreamTimers.get(requestId);
  if (!entry || entry.settled) return false;
  entry.settled = true;
  for (const timer of entry.timers) {
    if (typeof window !== 'undefined') window.clearTimeout(timer);
  }
  previewStreamTimers.delete(requestId);
  emitPreviewStreamEvent({
    requestId,
    profileId: entry.profileId,
    event: { type: 'cancelled' },
  });
  return true;
}

function previewResolveModelsUrl(baseUrl: string, useExactEndpoint: boolean): string {
  const trimmed = baseUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw {
      code: 'LLM',
      detail: {
        kind: 'INVALID_CONFIG',
        status: null,
        message: '接口地址格式不合法',
        retryable: false,
      },
    };
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw {
      code: 'LLM',
      detail: {
        kind: 'INVALID_CONFIG',
        status: null,
        message: '仅支持 http:// 或 https:// 接口地址',
        retryable: false,
      },
    };
  }
  const stripped = parsed.pathname.replace(/\/+$/, '');
  if (stripped.endsWith('/models')) {
    parsed.pathname = stripped;
    return parsed.toString();
  }
  for (const suffix of ['/chat/completions', '/responses', '/messages']) {
    if (stripped.endsWith(suffix)) {
      parsed.pathname = `${stripped.slice(0, -suffix.length)}/models`;
      return parsed.toString();
    }
  }
  if (/\/v\d+$/.test(stripped)) {
    parsed.pathname = `${stripped}/models`;
    return parsed.toString();
  }
  if (useExactEndpoint) {
    throw {
      code: 'LLM',
      detail: {
        kind: 'INVALID_CONFIG',
        status: null,
        message: '已启用原样完整端点，无法自动推断模型列表地址',
        retryable: false,
      },
    };
  }
  parsed.pathname = stripped ? `${stripped}/v1/models` : '/v1/models';
  return parsed.toString();
}

function runPreviewListModels(req: LlmListModelsRequest): LlmListModelsResult {
  let resolvedUrl = '';
  try {
    resolvedUrl = previewResolveModelsUrl(req.baseUrl, Boolean(req.useExactEndpoint));
  } catch (err) {
    const msg =
      (err as { detail?: { message?: string } })?.detail?.message ?? '接口地址格式不合法';
    return {
      ok: false,
      resolvedUrl: req.baseUrl.trim(),
      models: [],
      errorKind: 'INVALID_CONFIG',
      errorMessage: msg,
    };
  }

  const lower = resolvedUrl.toLowerCase();
  let models: LlmModelInfo[];
  if (lower.includes('deepseek')) {
    models = [
      { id: 'deepseek-chat', ownedBy: 'deepseek' },
      { id: 'deepseek-reasoner', ownedBy: 'deepseek' },
    ];
  } else if (lower.includes('anthropic') || req.protocol === 'anthropic_messages') {
    models = [
      { id: 'claude-3-5-haiku-20241022', displayName: 'Claude 3.5 Haiku' },
      { id: 'claude-opus-4-20250514', displayName: 'Claude Opus 4' },
      { id: 'claude-sonnet-4-20250514', displayName: 'Claude Sonnet 4' },
    ];
  } else if (lower.includes('11434') || lower.includes('localhost')) {
    models = [
      { id: 'deepseek-r1:8b', ownedBy: 'ollama' },
      { id: 'qwen2.5:7b', ownedBy: 'ollama' },
    ];
  } else if (lower.includes('openai.com')) {
    models = [
      { id: 'gpt-4.1-mini', ownedBy: 'openai' },
      { id: 'gpt-4o', ownedBy: 'openai' },
      { id: 'gpt-4o-mini', ownedBy: 'openai' },
      { id: 'o3-mini', ownedBy: 'openai' },
    ];
  } else {
    models = [
      { id: 'claude-sonnet-4-20250514', ownedBy: 'relay' },
      { id: 'deepseek-chat', ownedBy: 'relay' },
      { id: 'deepseek-reasoner', ownedBy: 'relay' },
      { id: 'gpt-4o-mini', ownedBy: 'relay' },
    ];
  }

  return {
    ok: true,
    resolvedUrl,
    models,
    errorKind: null,
    errorMessage: null,
  };
}

export const getLlmConfig = (): Promise<LlmConfigView> => call('get_llm_config_cmd');

export const upsertLlmProfile = (input: LlmProfileInput): Promise<LlmConfigView> =>
  call('upsert_llm_profile_cmd', { input });

export const deleteLlmProfile = (profileId: string): Promise<LlmConfigView> =>
  call('delete_llm_profile_cmd', { profileId });

export const setDefaultLlmProfile = (profileId: string): Promise<LlmConfigView> =>
  call('set_default_llm_profile_cmd', { profileId });

export const updateLlmNetworkSettings = (
  input: LlmNetworkSettingsInput,
): Promise<LlmConfigView> => call('update_llm_network_settings_cmd', { input });

export const testLlmConnection = (request: LlmTestRequest): Promise<LlmTestResult> =>
  call('test_llm_connection_cmd', { request });

export const listLlmModels = (request: LlmListModelsRequest): Promise<LlmListModelsResult> =>
  call('list_llm_models_cmd', { request });

export const llmStartStream = (
  request: LlmRequest,
  requestId?: string,
): Promise<LlmStreamStartResult> =>
  call('llm_start_stream_cmd', { request, requestId: requestId ?? null });

export const llmCancelStream = (requestId: string): Promise<boolean> =>
  call('llm_cancel_stream_cmd', { requestId });

export const updateMascotPrefs = (prefs: MascotPrefs): Promise<AppConfig> =>
  call('update_mascot_prefs_cmd', { prefs });

export const updateMusePrefs = (prefs: MusePrefs): Promise<AppConfig> =>
  call('update_muse_prefs_cmd', { prefs });

export async function listenLlmConfigUpdated(
  handler: (config: LlmConfigView) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    previewLlmConfigListeners.add(handler);
    return () => {
      previewLlmConfigListeners.delete(handler);
    };
  }
  return listen<LlmConfigView>('llm:config-updated', (event) => {
    handler(event.payload);
  });
}

export async function listenLlmStreamEvent(
  handler: (envelope: LlmStreamEnvelope) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    previewLlmStreamListeners.add(handler);
    return () => {
      previewLlmStreamListeners.delete(handler);
    };
  }
  return listen<LlmStreamEnvelope>('llm:stream-event', (event) => {
    handler(event.payload);
  });
}

export async function listenMascotPrefsUpdated(
  handler: (prefs: MascotPrefs) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    previewMascotPrefsListeners.add(handler);
    return () => {
      previewMascotPrefsListeners.delete(handler);
    };
  }
  return listen<MascotPrefs>('mascot:prefs-updated', (event) => {
    handler(event.payload);
  });
}

export async function listenMusePrefsUpdated(
  handler: (prefs: MusePrefs) => void,
): Promise<UnlistenFn> {
  if (!isTauriRuntime()) {
    previewMusePrefsListeners.add(handler);
    return () => {
      previewMusePrefsListeners.delete(handler);
    };
  }
  return listen<MusePrefs>('muse:prefs-updated', (event) => {
    handler(event.payload);
  });
}

/* --------------------- 主窗口原生标题栏（专注模式） --------------------- */

/**
 * 切换主窗口原生标题栏可见性。
 *
 * 参数为 `decorated`（是否保留系统标题栏）：专注模式传入 `false` 隐藏，
 * 退出专注模式必须传入 `true` 恢复，否则窗口将失去最小化/最大化/关闭三键。
 * 浏览器预览模式下无原生窗口，直接返回而不报错。
 */
export const setMainWindowDecorations = (decorated: boolean): Promise<boolean> => {
  if (!isTauriRuntime()) return Promise.resolve(false);
  return call('set_main_window_decorations', { decorated });
};

/** 最小化主窗口（专注模式隐藏原生标题栏后的补偿入口）。 */
export const minimizeMainWindow = (): Promise<boolean> => {
  if (!isTauriRuntime()) return Promise.resolve(false);
  return call('minimize_main_window');
};

/** 请求关闭主窗口，仍由后端 `CloseRequested` 守卫统一接管强刷盘。 */
export const closeMainWindow = (): Promise<boolean> => {
  if (!isTauriRuntime()) return Promise.resolve(false);
  return call('close_main_window');
};
