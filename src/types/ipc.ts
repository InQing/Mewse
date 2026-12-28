/**
 * 与 `mewse-core` / `src-tauri` 1:1 对应的 TypeScript 类型契约。
 * 后端字段一律 `camelCase`，此处不得改名，仅可加注释。
 */

/* ------------------------------------------------------------------ *
 * 统一错误模型（与 mewse_core::MewseError 的序列化形态一致）
 * ------------------------------------------------------------------ */

export type MewseErrorCode =
  | 'WORKSPACE_NOT_FOUND'
  | 'PERMISSION_DENIED'
  | 'FILE_LOCKED'
  | 'ENCODING_DECODE_FAILED'
  | 'NAME_CONFLICT'
  | 'INVALID_FILE_NAME'
  | 'SYNC_TARGET_UNAVAILABLE'
  | 'UNRESOLVED_CONFLICT_BLOCKING'
  | 'CORRUPTION_RECOVERED'
  | 'INTERNAL_IO'
  | 'LLM';

export interface MewseErrorPayload {
  code: MewseErrorCode;
  detail?: Record<string, unknown>;
}

/** 把后端错误载荷转成可读中文，供 Toast 与内联提示展示。 */
export function describeError(err: unknown): string {
  if (typeof err === 'string') return err;
  if (!err || typeof err !== 'object') return '发生未知错误';
  const payload = err as Partial<MewseErrorPayload> & { message?: string };
  if (typeof payload.message === 'string' && payload.message.length > 0) {
    return payload.message;
  }
  const detail = (payload.detail ?? {}) as Record<string, unknown>;
  const pick = (key: string): string | undefined => {
    const value = detail[key];
    return typeof value === 'string' ? value : undefined;
  };
  switch (payload.code) {
    case 'WORKSPACE_NOT_FOUND':
      return `找不到书库或作品：${pick('path') ?? '路径无效'}`;
    case 'PERMISSION_DENIED':
      return `没有访问权限：${pick('path') ?? ''}（${pick('reason') ?? '系统拒绝'}）`;
    case 'FILE_LOCKED':
      return `文件被其他程序占用：${pick('path') ?? ''}`;
    case 'ENCODING_DECODE_FAILED':
      return `无法识别文件编码：${pick('path') ?? ''}`;
    case 'NAME_CONFLICT':
      return `名称已存在：${pick('target') ?? ''}`;
    case 'INVALID_FILE_NAME':
      return `名称不合法：${pick('reason') ?? ''}`;
    case 'SYNC_TARGET_UNAVAILABLE':
      return `云备份目录不可用：${pick('path') ?? ''}`;
    case 'UNRESOLVED_CONFLICT_BLOCKING':
      return '存在未解决的版本冲突，请先完成仲裁';
    case 'CORRUPTION_RECOVERED':
      return `数据已自动修复：${pick('message') ?? ''}`;
    case 'INTERNAL_IO':
      return `读写失败：${pick('message') ?? ''}`;
    case 'LLM':
      return pick('message') ?? 'AI 请求失败';
    default:
      return '发生未知错误';
  }
}

/* ------------------------------------------------------------------ *
 * Level 1：app_config.json
 * ------------------------------------------------------------------ */

export const THEME_IDS = ['paper', 'white', 'green', 'dark', 'rain', 'theater'] as const;
export type ThemeId = (typeof THEME_IDS)[number];

export const THEME_LABELS: Record<ThemeId, string> = {
  paper: '旧日书店',
  white: '晴日明窗',
  green: '林荫小道',
  dark: '冷月海港',
  rain: '琥珀书房',
  theater: '午夜剧场',
};

export const THEME_GROUPS: { id: 'light' | 'dark'; label: string; themes: ThemeId[] }[] = [
  { id: 'light', label: '日间', themes: ['paper', 'white', 'green'] },
  { id: 'dark', label: '夜间', themes: ['dark', 'rain', 'theater'] },
];

export const DARK_THEME_IDS: readonly ThemeId[] = ['dark', 'rain', 'theater'];

export interface RecentWorkspace {
  path: string;
  lastOpenedAt: number;
}

export interface Typography {
  fontFamily: string;
  customFontName: string | null;
  fontSize: number;
  lineHeight: number;
  paragraphGap: number;
  measureWidth: number;
  autoIndent: boolean;
  dialogueHighlight: boolean;
  typewriterScroll: boolean;
}

export interface PublishPreset {
  indentFullWidth: boolean;
  blankLineBetweenParagraphs: boolean;
  prependTitle: boolean;
  dividerStyle: string;
}

export interface WindowState {
  width: number;
  height: number;
  maximized: boolean;
  splitRatio: number;
}

export type PanelId = 'studio' | 'journal' | 'assistant' | 'muse';
export type PanelMode = 'floating' | 'docked' | 'fullscreen';
export type StudioMode = PanelMode;
export type StudioTab = 'world' | 'character' | 'plot';
export type CharSubView = 'profiles' | 'graph';
export type PlotSubView = 'outline' | 'timeline';

/** 设定台 / 手账 / 锦囊三模块共享的窗口形态与几何记忆偏好。 */
export interface PanelWindowPrefs {
  mode: PanelMode;
  lastNonFullMode: 'floating' | 'docked';
  dockSide: 'left' | 'right';
  dockWidthPct: number;
  pinned: boolean;
  floatX: number | null;
  floatY: number | null;
  floatW: number;
  floatH: number;
}

export interface StudioPrefs extends PanelWindowPrefs {
  activeTab: StudioTab;
  charSub: CharSubView;
  plotSub: PlotSubView;
  entityHighlight: boolean;
}

export type JournalTab = 'annotations' | 'foreshadows' | 'notes' | 'check';

export interface JournalPrefs extends PanelWindowPrefs {
  open: boolean;
  activeTab: JournalTab;
  showAnnotations: boolean;
  showForeshadows: boolean;
}

export type MascotEdge = 'left' | 'right';

export interface MascotPrefs {
  visible: boolean;
  edge: MascotEdge;
  offsetYRatio: number;
}

export interface MusePrefs extends PanelWindowPrefs {
  open: boolean;
}

export interface AppConfig {
  schemaVersion: number;
  deviceId: string;
  deviceLabel: string;
  lastWorkspacePath: string | null;
  recentWorkspaces: RecentWorkspace[];
  theme: string;
  typography: Typography;
  publishPreset: PublishPreset;
  window: WindowState;
  studioPrefs?: StudioPrefs;
  journalPrefs?: JournalPrefs;
  assistantPrefs?: AssistantPrefs;
  mascotPrefs?: MascotPrefs;
  musePrefs?: MusePrefs;
}

/* ------------------------------------------------------------------ *
 * Level 2：.mewse/workspace_state.json
 * ------------------------------------------------------------------ */

export interface SyncTargetConfig {
  kind: string;
  path: string;
  checkOnOpen: boolean;
  autoPullCleanUpdates: boolean;
}

export interface DocCursor {
  scrollTop: number;
  cursorOffset: number;
}

export interface BookViewState {
  lastOpenedDocId: string | null;
  isSplit: boolean;
  referenceDocId: string | null;
  sidebarCollapsed: boolean;
  collapsedVolumeIds: string[];
  /** 双栏宽度比例（左栏占比，后端钳制在 0.2–0.8）。 */
  splitRatio?: number;
  docCursors: Record<string, DocCursor>;
}

/** 局部更新单部作品的视图状态（M4 双栏比例与分屏态记忆）。 */
export interface BookViewStatePatch {
  isSplit?: boolean;
  referenceDocId?: string | null;
  splitRatio?: number;
  sidebarCollapsed?: boolean;
  collapsedVolumeIds?: string[];
}

export interface DailyQuoteCache {
  date: string;
  entryId: string;
}

export interface WorkspaceState {
  schemaVersion: number;
  syncTarget: SyncTargetConfig | null;
  lastOpenedBookId: string | null;
  bookViewStates: Record<string, BookViewState>;
  dailyQuote?: DailyQuoteCache | null;
}

/* ------------------------------------------------------------------ *
 * Level 3：_meta/book.json
 * ------------------------------------------------------------------ */

export type BookStatus = 'serializing' | 'completed' | 'paused';

export const BOOK_STATUS_LABELS: Record<BookStatus, string> = {
  serializing: '连载中',
  completed: '已完结',
  paused: '暂停',
};

export type CoverPresetId =
  | 'tide'
  | 'mountain'
  | 'summer'
  | 'terracotta'
  | 'moonlight'
  | 'twilight';

export const COVER_PRESETS: { id: CoverPresetId; label: string }[] = [
  { id: 'tide', label: '雾港' },
  { id: 'mountain', label: '山间' },
  { id: 'summer', label: '夏日' },
  { id: 'terracotta', label: '旧巷' },
  { id: 'moonlight', label: '月窗' },
  { id: 'twilight', label: '夜幕' },
];

export interface Cover {
  kind: string;
  presetId: string;
  customImageRelPath: string | null;
}

export interface DocNode {
  docId: string;
  title: string;
  fileName: string;
  order: number;
  wordCount: number;
  countedBaseline: number;
  updatedAt: number;
}

export interface VolumeNode {
  volumeId: string;
  title: string;
  folderName: string;
  order: number;
  updatedAt: number;
  chapters: DocNode[];
}

export interface BookMeta {
  schemaVersion: number;
  bookId: string;
  title: string;
  author: string;
  summary: string;
  status: BookStatus;
  cover: Cover;
  createdAt: number;
  updatedAt: number;
  drafts: DocNode[];
  volumes: VolumeNode[];
}

/* ------------------------------------------------------------------ *
 * 书架与书库快照
 * ------------------------------------------------------------------ */

export interface BookSummary {
  bookId: string;
  title: string;
  author: string;
  summary: string;
  status: BookStatus;
  coverPreset: string;
  wordCount: number;
  docCount: number;
  volumeCount: number;
  createdAt: number;
  updatedAt: number;
  folderPath: string;
}

export interface WorkspaceSnapshot {
  workspacePath: string;
  books: BookSummary[];
  totalWordCount: number;
  cleanedTempFiles: number;
  staleRecentPaths: string[];
}

export interface BootstrapResult {
  config: AppConfig;
  workspace: WorkspaceSnapshot | null;
  workspaceState: WorkspaceState | null;
  isFirstLaunch: boolean;
}

export interface RemoveBookResult {
  bookId: string;
  deletedFiles: boolean;
  archivedFolder: string | null;
}

/* ------------------------------------------------------------------ *
 * IPC 入参
 * ------------------------------------------------------------------ */

export interface CreateBookInput {
  title: string;
  author?: string;
  summary?: string;
  status?: BookStatus;
  coverPreset?: CoverPresetId;
}

export interface BookUpdate {
  title?: string;
  author?: string;
  summary?: string;
  status?: BookStatus;
  coverPreset?: CoverPresetId;
}

export interface PathProbeResult {
  exists: boolean;
  isDir: boolean;
  writable: boolean;
}

/* ------------------------------------------------------------------ *
 * Level 3 扩展：工作台三段式目录树（M2）
 * ------------------------------------------------------------------ */

/** 目录树容器类型。 */
export type NodeParentType = 'drafts' | 'volume';

/** 工作台目录树中的卷节点（含章节）。 */
export interface TreeVolume {
  volumeId: string;
  title: string;
  folderName: string;
  order: number;
  updatedAt: number;
  chapters: DocNode[];
}

/** 三段式目录树：草稿箱 + 卷章 + 自愈记录。 */
export interface BookTree {
  bookId: string;
  title: string;
  status: BookStatus;
  drafts: DocNode[];
  volumes: TreeVolume[];
  /** 打开时自愈修复的条目描述，用于轻提示。 */
  repaired: string[];
  /** 后端时间戳，回收站剩余天数与相对时间以此为准。 */
  serverTime: number;
}

/* ------------------------------------------------------------------ *
 * 回收站（M2）
 * ------------------------------------------------------------------ */

export type TrashKind = 'draft' | 'chapter' | 'volume';

export const TRASH_KIND_LABELS: Record<TrashKind, string> = {
  draft: '草稿',
  chapter: '章节',
  volume: '整卷',
};

export interface TrashEntry {
  trashId: string;
  kind: TrashKind;
  title: string;
  originalParentId: string | null;
  originalParentTitle: string;
  deletedAt: number;
  expireAt: number;
  wordCount: number;
  fileName: string | null;
  chapters: DocNode[];
  folderName: string | null;
}

export interface TrashItem extends TrashEntry {
  /** 距自动清理的剩余天数：`max(0, ceil((expireAt - now) / 1 天))`。 */
  remainingDays: number;
  /** 原所属卷是否仍在活动目录树中。 */
  parentAvailable: boolean;
  /** 原卷是否仍在回收站中（可“连同原卷一并恢复”）。 */
  parentInTrash: boolean;
  /** 删除时的原位置描述。 */
  location: string;
}

export interface TrashListing {
  bookId: string;
  items: TrashItem[];
  /** 本次读取时因超期被自动清理的数量。 */
  autoPurged: number;
  serverTime: number;
}

export interface TrashPreview {
  item: TrashItem;
  content: string;
}

export interface VolumeOption {
  volumeId: string;
  title: string;
  order: number;
}

/** 单章/草稿原卷不可用时的恢复去处引导。 */
export interface RestoreGuidance {
  trashId: string;
  title: string;
  originalParentTitle: string;
  availableVolumes: VolumeOption[];
  parentInTrash: boolean;
  canRestoreToDrafts: boolean;
}

export type RestoreTargetType = 'drafts' | 'volume' | 'original_volume';

export interface RestoreInput {
  trashId: string;
  targetType?: RestoreTargetType;
  targetVolumeId?: string;
}

export interface RestoreResult {
  tree: BookTree;
  docId: string | null;
  volumeId: string | null;
  message: string;
}

export interface PurgeResult {
  removed: number;
  failed: string[];
}

/* ------------------------------------------------------------------ *
 * 导入（M2）
 * ------------------------------------------------------------------ */

export type ImportMode = 'folder_as_book' | 'chapters';

export interface ImportPreviewItem {
  sourcePath: string;
  fileName: string;
  title: string;
  leadingNumber: number | null;
  encoding: string;
  wordCount: number;
  paragraphCount: number;
  folder: string | null;
}

export interface ImportPreview {
  mode: ImportMode;
  items: ImportPreviewItem[];
  skippedNonTxt: number;
  skippedFailed: number;
  folders: string[];
  autoSort: boolean;
  suggestedBookTitle: string;
  readOnlyNotice: string;
}

export interface ImportPreviewInput {
  mode: ImportMode;
  sourcePath: string;
  filePaths?: string[];
  autoSort?: boolean;
  targetVolumeId?: string | null;
  bookId?: string | null;
}

export interface ExecuteImportInput {
  mode: ImportMode;
  sourcePath: string;
  filePaths?: string[];
  autoSort?: boolean;
  bookId?: string | null;
  targetVolumeId?: string | null;
  titlePrefix?: string | null;
}

export interface ImportReport {
  imported: number;
  skippedNonTxt: number;
  skippedFailed: number;
  bookId: string | null;
  bookTitle: string | null;
  tree: BookTree | null;
  readOnlyNotice: string;
}

/* ------------------------------------------------------------------ *
 * 工作台动作入参（M2）
 * ------------------------------------------------------------------ */

export interface RenameNodeInput {
  nodeType: 'volume' | 'doc';
  nodeId: string;
  title: string;
}

export interface MoveNodeInput {
  nodeType: 'volume' | 'doc';
  nodeId: string;
  targetParentType?: NodeParentType;
  targetVolumeId?: string | null;
  targetIndex?: number | null;
}

export interface DocumentBody {
  docId: string;
  title: string;
  content: string;
  wordCount: number;
  cjkCount: number;
  contentHash: string;
  todayNetDelta: number;
  bookTotalWords: number;
  cursor: DocCursor | null;
  encoding: string;
}

/* ------------------------------------------------------------------ *
 * 写作编辑器、自动保存、全书检索与单章交付（M3）
 * ------------------------------------------------------------------ */

export interface SaveDocumentInput {
  bookId: string;
  docId: string;
  content: string;
  expectedHash?: string | null;
}

export interface SaveDocumentResult {
  docId: string;
  savedHash: string;
  savedAt: number;
  wordCount: number;
  cjkCount: number;
  todayDocDelta: number;
  bookTotalWords: number;
}

export interface FlushFailure {
  bookId: string;
  docId: string;
  error: MewseErrorPayload;
}

export interface FlushResult {
  succeeded: SaveDocumentResult[];
  failed: FlushFailure[];
  allSaved: boolean;
}

export interface WordStatsSummary {
  docId: string;
  effectiveWords: number;
  cjkWords: number;
  todayDocDelta: number;
  bookTotalWords: number;
}

export interface SearchDirtyOverride {
  docId: string;
  title?: string | null;
  content: string;
}

export interface SnippetParts {
  before: string;
  matched: string;
  after: string;
}

export interface SearchMatch {
  docId: string;
  title: string;
  parentType: NodeParentType;
  volumeId: string | null;
  locationLabel: string;
  updatedAt: number;
  matchCount: number;
  titleMatched: boolean;
  snippet: SnippetParts;
  firstParagraphIndex: number;
  firstUtf16Offset: number;
  matchUtf16Len: number;
}

export type ExportMode = 'pure' | 'publish';

export interface ExportChapterInput {
  title: string;
  content: string;
  mode: ExportMode;
  preset: PublishPreset;
  includeTitleInPure: boolean;
  targetPath: string;
  authorNote?: string | null;
  includeAuthorNote?: boolean;
}

export interface ExportChapterResult {
  targetPath: string;
  mode: ExportMode;
  wordCount: number;
  notice: string;
}

export interface FontInfo {
  id: string;
  displayName: string;
  category: 'preset' | 'system' | string;
  cssFamily: string;
}

/* ------------------------------------------------------------------ *
 * 章节历史快照（M4）
 * ------------------------------------------------------------------ */

export type SnapshotKind =
  | 'manual'
  | 'auto'
  | 'conflict_local'
  | 'conflict_cloud'
  | 'pre_revert'
  | 'pre_cloud_update';

export const SNAPSHOT_KIND_LABELS: Record<SnapshotKind, string> = {
  manual: '手动快照',
  auto: '自动快照',
  conflict_local: '本地冲突备份',
  conflict_cloud: '云端冲突备份',
  pre_revert: '回退前保护',
  pre_cloud_update: '云端更新前保护',
};

export interface SnapshotMeta {
  snapId: string;
  docId: string;
  kind: SnapshotKind;
  note: string;
  wordCount: number;
  cjkCount: number;
  createdAt: number;
  autoRollDate: string | null;
  deviceId: string;
  contentHash: string;
}

export interface SnapshotPayload {
  meta: SnapshotMeta;
  content: string;
}

export type DiffRowKind = 'equal' | 'insert' | 'delete' | 'replace';

export interface DiffSegment {
  text: string;
  changed: boolean;
}

export interface DiffRow {
  kind: DiffRowKind;
  /** 1 基行号；空侧为 0。 */
  leftLine: number;
  rightLine: number;
  left: string;
  right: string;
  leftSegments: DiffSegment[];
  rightSegments: DiffSegment[];
}

export interface DiffSummary {
  addedLines: number;
  removedLines: number;
  addedChars: number;
  removedChars: number;
}

export interface SnapshotDiff {
  rows: DiffRow[];
  summary: DiffSummary;
  changed: boolean;
}

export interface SnapshotRestoreResult {
  content: string;
  protection: SnapshotMeta;
  savedHash: string;
  wordCount: number;
  cjkCount: number;
  todayDocDelta: number;
  bookTotalWords: number;
}

/* ------------------------------------------------------------------ *
 * 每日码字热力图（M4）
 * ------------------------------------------------------------------ */

export interface HeatmapDay {
  date: string;
  words: number;
  /** 0–4 五档色阶（0 表示当日无产出）。 */
  level: number;
}

export interface HeatmapResult {
  year: number;
  scope: 'workspace' | 'book';
  bookId: string | null;
  bookTitle: string | null;
  days: HeatmapDay[];
  totalWords: number;
  monthWords: number;
  currentStreak: number;
  longestStreak: number;
  bestDay: HeatmapDay | null;
  activeDays: number;
}

/* ------------------------------------------------------------------ *
 * 双向云备份同步与外部变更感知（M5）
 * ------------------------------------------------------------------ */

export type SyncStatusKind =
  | 'unlinked'
  | 'connected'
  | 'syncing'
  | 'pending_push'
  | 'pending_pull'
  | 'pending_offline'
  | 'conflict'
  | 'error';

export type SyncLogLevel = 'info' | 'success' | 'warning' | 'error';

export interface SyncLogEntry {
  timestampMs: number;
  level: SyncLogLevel;
  message: string;
}

export interface CloudUpdateItem {
  relPath: string;
  bookId: string;
  bookTitle: string;
  docId: string | null;
  title: string;
  locationLabel: string;
  cloudMtimeMs: number;
  wordCount: number | null;
  contentHash: string;
}

export type MissingKind = 'cloud_missing' | 'local_missing';

export interface MissingItem {
  kind: MissingKind;
  relPath: string;
  bookId: string;
  bookTitle: string;
  docId: string | null;
  title: string;
  locationLabel: string;
}

export interface SyncConflictItem {
  conflictId: string;
  relPath: string;
  bookId: string;
  bookTitle: string;
  docId: string;
  title: string;
  locationLabel: string;
  localContent: string;
  cloudContent: string;
  localUpdatedAt: number;
  cloudUpdatedAt: number;
  diff: SnapshotDiff;
}

export interface AppliedCloudDoc {
  bookId: string;
  docId: string;
  relPath: string;
  content: string;
  contentHash: string;
  wordCount: number;
  cjkCount: number;
}

export interface SyncOverview {
  state: SyncStatusKind;
  cloudPath: string | null;
  checkOnOpen: boolean;
  autoPullCleanUpdates: boolean;
  lastSyncedAt: number | null;
  pendingPushCount: number;
  pendingPullCount: number;
  conflictCount: number;
  missingCount: number;
  message: string | null;
  pendingUpdates: CloudUpdateItem[];
  missingItems: MissingItem[];
  conflicts: SyncConflictItem[];
  logs: SyncLogEntry[];
  autoAppliedUpdates: AppliedCloudDoc[];
  workspaceChanged: boolean;
}

export type SyncConflictResolution = 'keep_local' | 'use_cloud' | 'save_copy';

export interface SyncResolutionResult {
  overview: SyncOverview;
  bookId: string;
  docId: string;
  content: string;
  contentHash: string;
  wordCount: number;
  cjkCount: number;
  snapshot: SnapshotMeta | null;
  copyDocId: string | null;
  tree: BookTree | null;
}

export type MissingResolutionAction =
  | 'rebackup_to_cloud'
  | 'move_to_local_trash'
  | 'restore_from_cloud'
  | 'delete_cloud_copy';

export interface ApplyCloudUpdatesResult {
  overview: SyncOverview;
  applied: AppliedCloudDoc[];
}

export interface CloudBookPreview {
  bookId: string;
  title: string;
  author: string;
  docCount: number;
  volumeCount: number;
  wordCount: number;
  snapshotCount: number;
  trashCount: number;
  hasDailyStats: boolean;
}

export interface CloudWorkspaceInspect {
  cloudPath: string;
  valid: boolean;
  books: CloudBookPreview[];
  totalWordCount: number;
  message: string;
}

export interface CloudWorkspaceImportResult {
  config: AppConfig;
  workspace: WorkspaceSnapshot;
  workspaceState: WorkspaceState;
  importedBooks: number;
  importedFiles: number;
  syncOverview: SyncOverview;
}

export type WatcherFsEventKind = 'added' | 'renamed' | 'deleted' | 'modified';

export interface WatcherFsEvent {
  bookId: string;
  kind: WatcherFsEventKind;
  docId: string | null;
  title: string | null;
  relPath: string;
  oldRelPath: string | null;
  newContent: string | null;
  newHash: string | null;
  wordCount: number | null;
  cjkCount: number | null;
  isOpen: boolean;
  treeChanged: boolean;
}

export type ExternalConflictResolution = 'keep_local' | 'use_external' | 'save_copy';

export interface ExternalResolutionResult {
  docId: string;
  resolution: ExternalConflictResolution;
  content: string;
  contentHash: string;
  wordCount: number;
  cjkCount: number;
  todayDocDelta: number;
  bookTotalWords: number;
  snapshot: SnapshotMeta | null;
  copyDocId: string | null;
  tree: BookTree | null;
}

export type ExternalDeletedAction = 'resave_original' | 'save_to_drafts' | 'discard';

export interface ExternalDeletedResult {
  docId: string;
  action: ExternalDeletedAction;
  newDocId: string | null;
  contentHash: string | null;
  tree: BookTree;
}

export interface ExternalReloadAck {
  docId: string;
  content: string;
  contentHash: string;
  wordCount: number;
  cjkCount: number;
  bookTotalWords: number;
}

/* ------------------------------------------------------------------ *
 * V2 阶段一：设定台（世界书 / 人物卡与关系网 / 大纲与多时间轴）
 * ------------------------------------------------------------------ */

export interface WorldCategory {
  id: string;
  name: string;
}

export interface WorldEntry {
  id: string;
  categoryId: string;
  name: string;
  aliases: string[];
  tags: string[];
  body: string;
  updatedAt: number;
}

export type DeleteCategoryStrategy =
  | { mode: 'migrate'; targetCategoryId: string }
  | { mode: 'purge_entries' };

export interface CharacterAttr {
  key: string;
  value: string;
}

export interface CharacterItem {
  id: string;
  name: string;
  aliases: string[];
  roles: string[];
  summary: string;
  attrs: CharacterAttr[];
  notes: string;
  updatedAt: number;
}

export interface GraphNodeState {
  inGraph: boolean;
  x: number;
  y: number;
}

export interface CharacterEdge {
  id: string;
  from: string;
  to: string;
  label: string;
  bidirectional: boolean;
  note: string;
}

export interface GraphViewState {
  scale: number;
  tx: number;
  ty: number;
}

export interface CharacterGraph {
  schemaVersion: number;
  view: GraphViewState;
  nodes: Record<string, GraphNodeState>;
  edges: CharacterEdge[];
}

export interface PlotBeat {
  id: string;
  title: string;
  body: string;
  done: boolean;
}

export interface TimelineEvent {
  id: string;
  time: string;
  title: string;
  desc: string;
}

export interface TimelineTrack {
  id: string;
  name: string;
  events: TimelineEvent[];
}

export interface PlotTimelines {
  schemaVersion: number;
  activeTrackId: string;
  tracks: TimelineTrack[];
}

export interface StudioWorld {
  categories: WorldCategory[];
  entries: WorldEntry[];
}

export interface StudioCharacters {
  items: CharacterItem[];
  graph: CharacterGraph;
}

export interface StudioPlot {
  masterOutline: string;
  beats: PlotBeat[];
  timelines: PlotTimelines;
}

export interface StudioData {
  schemaVersion: number;
  world: StudioWorld;
  characters: StudioCharacters;
  plot: StudioPlot;
}

export interface StudioNavigatePayload {
  tab: StudioTab;
  charSub?: CharSubView | null;
  plotSub?: PlotSubView | null;
  entryId?: string | null;
  charId?: string | null;
}

export interface PanelWindowContext {
  workspacePath: string;
  bookId: string | null;
  bookTitle: string | null;
  activeDocId: string | null;
}

export interface PanelWindowBootstrap {
  panelId: PanelId;
  context: PanelWindowContext | null;
  config: AppConfig;
  studioData: StudioData | null;
  journalData: JournalData | null;
  assistantData: AssistantData | null;
  bookTree: BookTree | null;
  pendingNavigate: Record<string, unknown> | null;
}

export interface StudioDataUpdatedEvent {
  bookId: string;
  sourceWindow: string;
  data: StudioData;
}

export interface JournalDataUpdatedEvent {
  bookId: string;
  sourceWindow: string;
  data: JournalData;
}

export interface AssistantDataUpdatedEvent {
  workspacePath: string;
  sourceWindow: string;
  data: AssistantData;
}

export interface PanelModeRequestedEvent {
  panelId: PanelId;
  mode: PanelMode;
  dockSide: 'left' | 'right' | null;
  collapseSidebar?: boolean;
}

export interface PanelWindowClosedEvent {
  panelId: PanelId;
}

export interface StudioDockStage {
  x: number;
  y: number;
  width: number;
  height: number;
  sidebarCollapsed: boolean;
}

export type StudioDockZone = 'left' | 'right' | 'top';

export interface StudioDockPreviewEvent {
  panelId?: PanelId;
  zone: StudioDockZone | null;
  blocked: boolean;
  reason: string | null;
  autoCollapseSidebar: boolean;
}

export interface StudioDragEndResult {
  action: 'dock' | 'floating' | 'cancelled';
  mode: PanelMode | null;
  dockSide: 'left' | 'right' | null;
  collapseSidebar: boolean;
}

export type StudioResizeDirection = 'n' | 's' | 'e' | 'w' | 'ne' | 'nw' | 'se' | 'sw';

/** 独立悬浮窗派发给主窗口的工作台联动指令。 */
export type PanelWorkbenchAction =
  | { type: 'jump-anchor'; anchor: TextAnchor }
  | { type: 'open-doc'; docId: string }
  | {
      type: 'open-doc-match';
      docId: string;
      paragraphIndex: number;
      utf16Offset: number;
      utf16Len: number;
    }
  | { type: 'set-check-word'; word: string | null }
  | { type: 'rebind-annotation'; id: string }
  | { type: 'rebind-foreshadow'; foreshadowId: string; anchorId: string }
  | {
      type: 'studio-renamed';
      updates: Array<{ docId: string; content: string; wordCount: number }>;
    }
  | { type: 'open-llm-settings' };

/* ------------------------------------------------------------------ *
 * V2 阶段二：手账与修稿辅助（批注 / 伏笔 / 灵感 / 作话 / 体检忽略词）
 * ------------------------------------------------------------------ */

export interface TextAnchor {
  docId: string;
  kind: 'range' | 'paragraph';
  quote: string;
  prefix: string;
  suffix: string;
  start: number;
  end: number;
  orphaned: boolean;
}

export type AnnotationType = 'fix' | 'check' | 'note';

export interface AnnotationItem {
  id: string;
  docId: string;
  type: AnnotationType;
  content: string;
  anchor: TextAnchor;
  resolved: boolean;
  createdAt: number;
  updatedAt: number;
}

export type ForeshadowStatus = 'open' | 'resolved' | 'setup';
export type ForeshadowAnchorRole = 'plant' | 'hint' | 'payoff';

export interface ForeshadowAnchor {
  id: string;
  role: ForeshadowAnchorRole;
  note: string;
  anchor: TextAnchor;
  createdAt: number;
}

export interface ForeshadowItem {
  id: string;
  title: string;
  truth: string;
  status: ForeshadowStatus;
  arcTag: string;
  notes: string;
  anchors: ForeshadowAnchor[];
  createdAt: number;
  updatedAt: number;
}

export interface NoteItem {
  id: string;
  text: string;
  tags: string[];
  pinned: boolean;
  used: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface ChapterJournalMeta {
  schemaVersion: number;
  docId: string;
  authorNote: string | null;
  chapterSummary: string | null;
  updatedAt: number;
}

export interface CheckPrefs {
  schemaVersion: number;
  ignoredWords: string[];
}

export interface JournalData {
  schemaVersion: number;
  annotations: AnnotationItem[];
  foreshadows: ForeshadowItem[];
  notes: NoteItem[];
  chapters: Record<string, ChapterJournalMeta>;
  checkPrefs: CheckPrefs;
}

/* ------------------------- V2 阶段二：写作体检（Check） ------------------------- */

/** 体检统计范围：`chapter` 当前单章 / `book` 全书活动正文。 */
export type CheckScope = 'chapter' | 'book';

/** 前端尚未落盘的内存正文覆盖项。 */
export interface CheckTextOverride {
  docId: string;
  content: string;
}

/** 超长段落定位条目（`paragraphIndex` 为文档内段落序号，含空行与分割线）。 */
export interface LongParagraphItem {
  paragraphIndex: number;
  length: number;
  preview: string;
}

/** 单章纯本地节奏指标。 */
export interface CheckChapterMetrics {
  docId: string;
  title: string;
  locationLabel: string;
  wordCount: number;
  paragraphCount: number;
  dialoguePercent: number;
  averageParagraphLength: number;
  maxParagraphLength: number;
  longParagraphs: LongParagraphItem[];
}

/** 近期章节字数波动序列中的单点。 */
export interface ChapterTrendPoint {
  docId: string;
  title: string;
  shortLabel: string;
  wordCount: number;
  active: boolean;
}

/** 高频词条目。 */
export interface FrequentPhrase {
  word: string;
  count: number;
}

/** 完整体检报告。 */
export interface CheckReport {
  scope: CheckScope;
  docCount: number;
  metrics: CheckChapterMetrics;
  chapters: CheckChapterMetrics[];
  trend: ChapterTrendPoint[];
  phrases: FrequentPhrase[];
  ignoredWords: string[];
  /** 因命中设定台专名而被剔除的词条数量。 */
  excludedDomainTerms: number;
}

/* ---------------------- V2 阶段二：设定出场反查与改名 ---------------------- */

/** 命中上下文三段切片。 */
export interface OccurrenceSnippet {
  before: string;
  matched: string;
  after: string;
}

/** 全书命中的单条记录。 */
export interface OccurrenceHit {
  hitId: string;
  docId: string;
  docTitle: string;
  locationLabel: string;
  docIndex: number;
  term: string;
  ordinal: number;
  paragraphIndex: number;
  charOffset: number;
  utf16Offset: number;
  utf16Len: number;
  snippet: OccurrenceSnippet;
}

/** 单章命中统计。 */
export interface ChapterOccurrenceCount {
  docId: string;
  docTitle: string;
  locationLabel: string;
  count: number;
}

/** 全书出场反查结果。 */
export interface OccurrenceReport {
  name: string;
  terms: string[];
  totalCount: number;
  chapterCount: number;
  chapters: ChapterOccurrenceCount[];
  hits: OccurrenceHit[];
  /** 因展示上限被省略的命中条数。 */
  truncated: number;
}

/** 改名预览与执行共用的单条命中选择项。 */
export interface RenameSelection {
  docId: string;
  paragraphIndex: number;
  charOffset: number;
  charLen: number;
}

/** 单章改名明细。 */
export interface ChapterRenameDetail {
  docId: string;
  docTitle: string;
  count: number;
  snapshotId: string;
}

/** 改名后热刷新载荷。 */
export interface RenameUpdatedDoc {
  docId: string;
  content: string;
  contentHash: string;
  wordCount: number;
}

/** 改名替换执行结果。 */
export interface RenameApplyResult {
  replacedCount: number;
  affectedChapters: number;
  perChapter: ChapterRenameDetail[];
  updatedDocs: RenameUpdatedDoc[];
}

/* --------------------- V2 阶段三：锦囊（Assistant） --------------------- */

/** 锦囊功能页签：`pocket`（锦囊妙计）| `dictionary`（描法词典）| `semantic`（织意寻词）。 */
export type AssistantTab = 'pocket' | 'dictionary' | 'semantic';

export type PocketCategory = 'word' | 'sentence' | 'paragraph' | 'idea';
export type PocketCategoryFilter = 'all' | PocketCategory;

export const POCKET_CATEGORY_LABELS: Record<PocketCategory, string> = {
  word: '词语',
  sentence: '句子',
  paragraph: '段落',
  idea: '灵感',
};

export interface AssistantPrefs extends PanelWindowPrefs {
  open: boolean;
  activeTab: AssistantTab;
  pocketCategory: PocketCategoryFilter;
  dictCategory: string;
}

export interface PocketEntry {
  id: string;
  category: PocketCategory;
  content: string;
  source: string;
  tags: string[];
  createdAt: number;
  updatedAt: number;
}

export interface TechniqueCategory {
  id: string;
  name: string;
}

export interface TechniqueEntry {
  id: string;
  categoryId: string;
  name: string;
  coreIdea: string;
  examples: string;
  tips: string;
  notes: string;
  isPreset: boolean;
  createdAt: number;
  updatedAt: number;
}

export type DeleteTechCategoryStrategy =
  | { mode: 'migrate'; targetCategoryId: string }
  | { mode: 'purge_entries' };

export interface AssistantData {
  schemaVersion: number;
  pocket: PocketEntry[];
  techCategories: TechniqueCategory[];
  techEntries: TechniqueEntry[];
}

export interface DailyQuoteResult {
  date: string;
  entry: PocketEntry | null;
}

export interface RestorePresetsResult {
  data: AssistantData;
  restoredCategories: number;
  restoredEntries: number;
  changedRelPaths: string[];
}

export interface SemanticPackStatus {
  ready: boolean;
  loaded: boolean;
  packDir: string;
  entryCount: number | null;
  idiomCount: number | null;
  wordCount: number | null;
  missingFiles: string[];
  error: string | null;
}

export interface SemanticWordEntry {
  word: string;
  kind: 'idiom' | 'word' | string;
  pinyin: string;
  explanation: string;
  derivation: string;
}

export interface SemanticSearchResult {
  query: string;
  exactMatch: SemanticWordEntry | null;
  idioms: SemanticWordEntry[];
  words: SemanticWordEntry[];
  elapsedMs: number;
}

export interface SemanticImportResult {
  status: SemanticPackStatus;
  importedFiles: string[];
}

export interface SemanticDownloadProgress {
  stage: 'downloading' | 'verifying' | 'extracting' | 'done' | 'cancelled' | string;
  sourceLabel: string;
  downloadedBytes: number;
  totalBytes: number | null;
  percent: number;
  message: string;
}

/* ------------------------------------------------------------------ *
 * V3 阶段一：Rust 多协议 LLM 引擎（Level 1 ai_config.json 脱敏契约）
 * ------------------------------------------------------------------ */

export type LlmProtocol = 'openai_chat' | 'openai_responses' | 'anthropic_messages';

export type LlmProxyMode = 'system' | 'direct' | 'manual';

export interface LlmHeader {
  name: string;
  value: string;
}

export interface LlmProfileView {
  id: string;
  name: string;
  protocol: LlmProtocol;
  baseUrl: string;
  useExactEndpoint: boolean;
  model: string;
  hasApiKey: boolean;
  apiKeyMasked: string;
  customHeaders: LlmHeader[];
  temperature: number | null;
  maxTokens: number | null;
  updatedAt: number;
}

export interface LlmProfileInput {
  id?: string | null;
  name: string;
  protocol: LlmProtocol;
  baseUrl: string;
  useExactEndpoint?: boolean;
  model: string;
  apiKey?: string | null;
  clearApiKey?: boolean;
  customHeaders?: LlmHeader[];
  temperature?: number | null;
  maxTokens?: number | null;
}

export interface LlmNetworkSettingsInput {
  proxyMode: LlmProxyMode;
  proxyUrl?: string | null;
  timeoutSecs: number;
}

export interface LlmConfigView {
  schemaVersion: number;
  defaultProfileId: string | null;
  profiles: LlmProfileView[];
  proxyMode: LlmProxyMode;
  proxyUrl: string | null;
  timeoutSecs: number;
}

export type LlmMessageRole = 'system' | 'user' | 'assistant';

export interface LlmMessage {
  role: LlmMessageRole;
  content: string;
}

export interface LlmRequest {
  profileId?: string | null;
  systemPrompt?: string | null;
  messages: LlmMessage[];
  temperature?: number | null;
  maxTokens?: number | null;
}

export interface LlmUsage {
  promptTokens: number | null;
  completionTokens: number | null;
  totalTokens: number | null;
  reasoningTokens: number | null;
}

export type LlmErrorKind =
  | 'NOT_CONFIGURED'
  | 'INVALID_CONFIG'
  | 'UNAUTHORIZED'
  | 'PAYMENT_REQUIRED'
  | 'RATE_LIMITED'
  | 'NOT_FOUND'
  | 'BAD_REQUEST'
  | 'SERVER_ERROR'
  | 'NETWORK_ERROR'
  | 'TIMEOUT'
  | 'PROTOCOL_ERROR'
  | 'CANCELLED';

export type LlmStreamEvent =
  | { type: 'thinkingDelta'; text: string }
  | { type: 'textDelta'; text: string }
  | { type: 'usage'; usage: LlmUsage }
  | { type: 'done'; finishReason: string | null }
  | {
      type: 'error';
      kind: LlmErrorKind;
      status: number | null;
      message: string;
      retryable: boolean;
    }
  | { type: 'cancelled' };

export interface LlmStreamEnvelope {
  requestId: string;
  profileId: string;
  event: LlmStreamEvent;
}

export interface LlmStreamStartResult {
  requestId: string;
  profileId: string;
}

export interface LlmTestRequest {
  profileId?: string | null;
  draft?: LlmProfileInput | null;
}

export interface LlmTestResult {
  ok: boolean;
  latencyMs: number;
  resolvedUrl: string;
  modelEcho: string | null;
  preview: string | null;
  errorKind: LlmErrorKind | null;
  errorMessage: string | null;
}

export interface LlmModelInfo {
  id: string;
  displayName?: string | null;
  ownedBy?: string | null;
}

export interface LlmListModelsRequest {
  profileId?: string | null;
  protocol: LlmProtocol;
  baseUrl: string;
  useExactEndpoint?: boolean;
  apiKey?: string | null;
  clearApiKey?: boolean;
  customHeaders?: LlmHeader[];
}

export interface LlmListModelsResult {
  ok: boolean;
  resolvedUrl: string;
  models: LlmModelInfo[];
  errorKind: LlmErrorKind | null;
  errorMessage: string | null;
}
