/**
 * 浏览器预览用的演示数据。
 *
 * 仅在 **非 Tauri 运行时**（`pnpm dev` 直接在浏览器打开）下启用，
 * 让界面与交互可以在浏览器里被检查；真实桌面端永远走 Rust IPC，绝不分叉业务逻辑。
 */
import type {
  AppConfig,
  BookSummary,
  BookTree,
  BootstrapResult,
  ChapterOccurrenceCount,
  ChapterTrendPoint,
  CheckChapterMetrics,
  CheckReport,
  CheckScope,
  CheckTextOverride,
  CloudWorkspaceInspect,
  DocNode,
  FontInfo,
  HeatmapDay,
  HeatmapResult,
  ImportPreview,
  JournalData,
  JournalPrefs,
  LongParagraphItem,
  OccurrenceHit,
  OccurrenceReport,
  RenameApplyResult,
  RenameSelection,
  SemanticImportResult,
  SemanticPackStatus,
  SemanticSearchResult,
  SemanticWordEntry,
  SnapshotKind,
  SnapshotMeta,
  SyncOverview,
  TrashListing,
  WorkspaceSnapshot,
  StudioData,
  StudioPrefs,
} from '@/types/ipc';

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
  studioPrefs: {
    mode: 'docked',
    lastNonFullMode: 'docked',
    dockSide: 'right',
    dockWidthPct: 50,
    pinned: false,
    floatX: null,
    floatY: null,
    floatW: 880,
    floatH: 620,
    activeTab: 'world',
    charSub: 'profiles',
    plotSub: 'outline',
    entityHighlight: true,
  },
  journalPrefs: {
    open: false,
    mode: 'docked',
    lastNonFullMode: 'docked',
    dockSide: 'right',
    dockWidthPct: 36,
    pinned: false,
    floatX: null,
    floatY: null,
    floatW: 480,
    floatH: 640,
    activeTab: 'notes',
    showAnnotations: true,
    showForeshadows: true,
  },
  assistantPrefs: {
    open: false,
    mode: 'docked',
    lastNonFullMode: 'docked',
    dockSide: 'right',
    dockWidthPct: 40,
    pinned: false,
    floatX: null,
    floatY: null,
    floatW: 780,
    floatH: 600,
    activeTab: 'pocket',
    pocketCategory: 'all',
    dictCategory: 'all',
  },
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

/* ------------------------------------------------------------------ *
 * 工作台演示数据（M2）：三段式目录树、只读正文、回收站与导入预览
 * ------------------------------------------------------------------ */

const DEMO_TEXT = `沈舟是在第三声船鸣响起时醒来的。
那声音隔着浓雾传过来，低缓，悠长，像有人在无人的水下敲响一口古老的钟。
---
门外传来母亲的声音。沈舟没有立刻回答。他望着天花板，等第四声船鸣。
“你听见了吗？”
「听见过。」他说，「很多年前，母亲常说『灯亮着，船就回来』。」
门被推开了一条缝。母亲站在那里，手里握着那条他带回来的旧围巾。`;

/** 草稿箱演示正文。 */
const DEMO_DRAFT_TEXT = '这一章还只是零散的设想，先把人物关系记下来。';

/**
 * 各章差异化演示正文。
 *
 * 让「体检」「全书出场反查」「改名预览」在浏览器预览态也能呈现真实数据：
 * 每章正文均在 100 字以上，并重复出现若干与设定无关的个人口头禅，
 * 同时含「沈舟」「旧灯塔」「船鸣」等世界书/人物词条，用于演示专名自动排除。
 */
const DEMO_CHAPTER_TEXT: Record<string, string> = {
  'doc-ch-1': `沈舟是在第三声船鸣响起时醒来的。
那声音隔着浓雾传过来，低缓，悠长，像有人在无人的水下敲响一口古老的钟。
他坐起身，指尖还留着昨夜雨水的凉意。
---

门外传来母亲的声音。沈舟没有立刻回答。
“你听见了吗？”
「听见过。」他说，「很多年前，母亲常说，灯亮着，船就回来。」
低缓，悠长的船鸣又响了一次。沈舟望着天花板，等第四声船鸣。
他知道，低缓，悠长的船鸣从不会骗人，也不会等太久。`,
  'doc-ch-2': `旧灯塔立在礁石尽头，低缓，悠长的船鸣从那边传过来。
沈舟踏上台阶，鞋底沾着潮湿的苔痕。
---

风从破窗灌进来。低缓，悠长的船鸣在空塔里撞出回响，像有人在无人的水下敲响一口古老的钟。
他伸手扶住栏杆，等第四声船鸣。
「灯亮着，船就回来。」他低声念了一遍。
低缓，悠长的船鸣终于停了，塔下只剩浪声与雾。`,
  'doc-ch-3': `信封上没有地址，只有一枚模糊的邮戳。
沈舟把信翻过来，看到母亲的名字被雨水泡得发软。
---

他坐在桌前，把信纸展开。低缓，悠长的船鸣从远处传来。
信里说，很多年前有一艘船在雾里失踪，船上的人都姓沈。
沈舟读到一半就停下了。他想起母亲常说，灯亮着，船就回来。
低缓，悠长的船鸣又响起来，比上一声更近。`,
  'doc-ch-5': `沈舟是在第三声船鸣响起时醒来的。
那声音隔着浓雾传过来，低缓，悠长，像有人在无人的水下敲响一口古老的钟。
他坐起身，指尖还留着昨夜雨水的凉意。窗外的雾像一张湿透的纸，把所有轮廓都洇得柔和。
---

门外传来母亲的声音。沈舟没有立刻回答。他望着天花板，等第四声船鸣。
“你听见了吗？”
「听见过。」他说，「很多年前，母亲常说『灯亮着，船就回来』。」
门被推开了一条缝。母亲站在那里，手里握着那条他带回来的旧围巾。
她的头发又白了一些，动作却还是从前的样子，先把门推开一条缝，再侧过身让他看见屋里的灯。

沈舟把围巾接过来，指尖在粗羊毛上停了一会儿。
低缓，悠长的船鸣又响了一次。这一次比刚才更近，像是有人在雾里慢慢走近。
母亲也听见了。她没有说话，只是把手按在窗框上，看着那盏摇晃的灯塔。
「第四声。」沈舟轻声说。他知道，真正的等待才刚刚开始。`,
};

export const DEMO_FONTS: FontInfo[] = [
  {
    id: 'serif-noto',
    displayName: '思源宋体（衬线默认）',
    category: 'preset',
    cssFamily: "'Noto Serif CJK SC', 'Source Han Serif SC', 'Songti SC', SimSun, serif",
  },
  {
    id: 'sans',
    displayName: '系统黑体',
    category: 'preset',
    cssFamily: "'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', sans-serif",
  },
  {
    id: 'kai',
    displayName: '楷体',
    category: 'preset',
    cssFamily: "KaiTi, 'STKaiti', 'Kaiti SC', serif",
  },
  {
    id: 'fangsong',
    displayName: '仿宋',
    category: 'preset',
    cssFamily: "FangSong, 'STFangsong', 'Fangsong SC', serif",
  },
];

function demoDoc(docId: string, title: string, fileName: string, order: number, words: number): DocNode {
  return {
    docId,
    title,
    fileName,
    order,
    wordCount: words,
    countedBaseline: words,
    updatedAt: now - minute * 12,
  };
}

export const DEMO_TREE: BookTree = {
  bookId: 'book-demo01',
  title: '雾港来信',
  status: 'serializing',
  serverTime: now,
  repaired: [],
  drafts: [
    demoDoc('doc-draft-1', '第二卷分章大纲', '001_第二卷分章大纲.txt', 1, 860),
    demoDoc('doc-draft-2', '关于沈舟的过去', '002_关于沈舟的过去.txt', 2, 1420),
    demoDoc('doc-draft-3', '未命名的片段', '003_未命名的片段.txt', 3, 120),
  ],
  volumes: [
    {
      volumeId: 'vol-01',
      title: '第一卷·归港',
      folderName: '01_第一卷·归港',
      order: 1,
      updatedAt: now - hour,
      chapters: [
        demoDoc('doc-ch-1', '雨夜来客', '001_雨夜来客.txt', 1, 3102),
        demoDoc('doc-ch-2', '旧灯塔', '002_旧灯塔.txt', 2, 2680),
        demoDoc('doc-ch-3', '没有地址的信', '003_没有地址的信.txt', 3, 4180),
        demoDoc('doc-ch-4', '潮汐表', '004_潮汐表.txt', 4, 1990),
        demoDoc('doc-ch-5', '雾中的船鸣', '005_雾中的船鸣.txt', 5, 357),
      ],
    },
    {
      volumeId: 'vol-02',
      title: '第二卷·远海',
      folderName: '02_第二卷·远海',
      order: 2,
      updatedAt: now - day,
      chapters: [demoDoc('doc-ch-6', '离港之前', '001_离港之前.txt', 1, 5240)],
    },
  ],
};

/** 预览模式下的正文内容（真实运行时由 Rust 读取磁盘）。 */
export function demoDocument(docId: string): string {
  if (docId.startsWith('doc-draft')) return DEMO_DRAFT_TEXT;
  return DEMO_CHAPTER_TEXT[docId] ?? DEMO_TEXT;
}

export function demoTrash(): TrashListing {
  return {
    bookId: 'book-demo01',
    serverTime: now,
    autoPurged: 0,
    items: [
      {
        trashId: 'trash-demo1',
        kind: 'chapter',
        title: '候补的船票',
        originalParentId: 'vol-01',
        originalParentTitle: '第一卷·归港',
        deletedAt: now - day * 3,
        expireAt: now + day * 177,
        wordCount: 2140,
        fileName: '006_候补的船票.txt',
        chapters: [],
        folderName: null,
        remainingDays: 177,
        parentAvailable: true,
        parentInTrash: false,
        location: '第一卷·归港',
      },
      {
        trashId: 'trash-demo2',
        kind: 'draft',
        title: '废弃的开头',
        originalParentId: null,
        originalParentTitle: '草稿箱',
        deletedAt: now - day * 40,
        expireAt: now + day * 140,
        wordCount: 460,
        fileName: '004_废弃的开头.txt',
        chapters: [],
        folderName: null,
        remainingDays: 140,
        parentAvailable: false,
        parentInTrash: false,
        location: '草稿箱',
      },
    ],
  };
}

/** 预览模式下的历史快照（真实运行时由 Rust 读取 `_meta/snapshots/`）。 */
export function demoSnapshots(docId: string): SnapshotMeta[] {
  const kinds: SnapshotKind[] = ['manual', 'auto', 'pre_revert', 'auto', 'manual'];
  const notes = ['大改结局前', '自动快照', '回退前自动保护', '自动快照', '手动保存的版本'];
  return kinds.map((kind, index) => {
    const createdAt = now - hour * (index * 6 + 2);
    const words = 3560 - index * 120;
    return {
      snapId: `20261122-2130${45 - index}-demo${index}`,
      docId,
      kind,
      note: notes[index] ?? '手动保存的版本',
      wordCount: words,
      cjkCount: Math.round(words * 0.82),
      createdAt,
      autoRollDate: kind === 'auto' ? '2026-11-22' : null,
      deviceId: 'dev-preview1',
      contentHash: `preview:${words}`,
    };
  });
}

/** 预览模式下的快照正文（比当前正文略短，便于展示 Diff）。 */
export function demoSnapshotContent(docId: string, snapId: string): string {
  const index = demoSnapshots(docId).findIndex((item) => item.snapId === snapId);
  const lines = DEMO_TEXT.split('\n');
  const dropFrom = Math.max(1, lines.length - 1 - (index + 1) * 2);
  return lines
    .filter((_, lineIndex) => lineIndex !== dropFrom)
    .map((line, lineIndex) => (lineIndex === 2 ? `${line}（旧版措辞）` : line))
    .join('\n');
}

/** 预览模式下的码字热力图（模拟一年里有节律的写作）。 */
export function demoHeatmap(year: number, scope: 'workspace' | 'book'): HeatmapResult {
  const days: HeatmapDay[] = [];
  const start = new Date(year, 0, 1);
  for (let offset = 0; offset < 365; offset++) {
    const date = new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset);
    if (date.getFullYear() !== year) break;
    // 用确定性伪随机制造节律，保证每次截图一致。
    const seed = (offset * 2654435761) % 1000;
    const hasOutput = seed % 100 < 62;
    if (!hasOutput) continue;
    const words = 60 + (seed % 1400);
    const level = words >= 1000 ? 4 : words >= 500 ? 3 : words >= 200 ? 2 : 1;
    days.push({
      date: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`,
      words,
      level,
    });
  }
  const totalWords = days.reduce((sum, day) => sum + day.words, 0);
  const lastMonth = `${year}-12`;
  // 与真实后端一致：连续天数基于“当日展示净增 > 0 的活跃日期”自下而上计算。
  const active = new Set(days.map((day) => day.date));
  const pad = (value: number) => String(value).padStart(2, '0');
  const keyOf = (date: Date) =>
    `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  const today = new Date();
  const cursor = new Date(today.getFullYear(), today.getMonth(), today.getDate());
  if (!active.has(keyOf(cursor))) cursor.setDate(cursor.getDate() - 1);
  let currentStreak = 0;
  while (active.has(keyOf(cursor))) {
    currentStreak += 1;
    cursor.setDate(cursor.getDate() - 1);
  }
  let longestStreak = 0;
  let running = 0;
  const firstDay = new Date(year, 0, 1);
  for (let offset = 0; offset < 366; offset++) {
    const date = new Date(firstDay.getFullYear(), firstDay.getMonth(), firstDay.getDate() + offset);
    if (date.getFullYear() !== year) break;
    if (active.has(keyOf(date))) {
      running += 1;
      longestStreak = Math.max(longestStreak, running);
    } else {
      running = 0;
    }
  }
  return {
    year,
    scope,
    bookId: scope === 'book' ? 'book-demo01' : null,
    bookTitle: scope === 'book' ? '雾港来信' : null,
    days,
    totalWords,
    monthWords: days
      .filter((day) => day.date.startsWith(lastMonth))
      .reduce((sum, day) => sum + day.words, 0),
    currentStreak,
    longestStreak,
    bestDay: days.reduce(
      (best, day) => (best === null || day.words > best.words ? day : best),
      null as HeatmapDay | null,
    ),
    activeDays: days.length,
  };
}

export function demoImportPreview(): ImportPreview {
  return {
    mode: 'folder_as_book',
    autoSort: true,
    skippedNonTxt: 2,
    skippedFailed: 0,
    folders: ['番外'],
    suggestedBookTitle: '旧稿-雾港',
    readOnlyNotice: '原始文件全程只读，内容、编码与修改时间均不会被改动',
    items: [
      {
        sourcePath: 'D:/Old/旧稿-雾港/第1章-归港.txt',
        fileName: '第1章-归港.txt',
        title: '第1章-归港',
        leadingNumber: 1,
        encoding: 'gb18030',
        wordCount: 3120,
        paragraphCount: 42,
        folder: null,
      },
      {
        sourcePath: 'D:/Old/旧稿-雾港/第2章-旧灯塔.txt',
        fileName: '第2章-旧灯塔.txt',
        title: '第2章-旧灯塔',
        leadingNumber: 2,
        encoding: 'utf-8-bom',
        wordCount: 2860,
        paragraphCount: 38,
        folder: null,
      },
      {
        sourcePath: 'D:/Old/旧稿-雾港/番外/第3章-守夜人.txt',
        fileName: '第3章-守夜人.txt',
        title: '第3章-守夜人',
        leadingNumber: 3,
        encoding: 'utf-8',
        wordCount: 1520,
        paragraphCount: 19,
        folder: '番外',
      },
    ],
  };
}

/** 预览模式下的初始云同步概览（默认未关联，可在弹窗里关联演示目录）。 */
export function demoSyncOverview(cloudPath: string | null = null): SyncOverview {
  if (!cloudPath) {
    return {
      state: 'unlinked',
      cloudPath: null,
      checkOnOpen: true,
      autoPullCleanUpdates: false,
      lastSyncedAt: null,
      pendingPushCount: 0,
      pendingPullCount: 0,
      conflictCount: 0,
      missingCount: 0,
      message: '尚未关联云备份目录',
      pendingUpdates: [],
      missingItems: [],
      conflicts: [],
      logs: [
        { timestampMs: now - hour, level: 'info', message: '本地书库已准备就绪，可随时关联云盘备份目录' },
      ],
      autoAppliedUpdates: [],
      workspaceChanged: false,
    };
  }
  return {
    state: 'connected',
    cloudPath,
    checkOnOpen: true,
    autoPullCleanUpdates: false,
    lastSyncedAt: now - minute * 4,
    pendingPushCount: 0,
    pendingPullCount: 0,
    conflictCount: 0,
    missingCount: 0,
    message: '已连接到云端，本地修改将自动备份',
    pendingUpdates: [],
    missingItems: [],
    conflicts: [],
    logs: [
      { timestampMs: now - minute * 4, level: 'success', message: '已备份 005 雾中的船鸣.txt' },
      { timestampMs: now - hour * 2, level: 'info', message: '云端检查完成：本地与云目录一致' },
    ],
    autoAppliedUpdates: [],
    workspaceChanged: false,
  };
}

export function demoCloudInspect(cloudPath: string): CloudWorkspaceInspect {
  const valid = cloudPath.trim().length > 0;
  return {
    cloudPath,
    valid,
    totalWordCount: valid ? 247583 : 0,
    message: valid
      ? '发现 3 部作品（雾港来信 · 山间邮局 · 夏日修补店），包含草稿箱、历史快照、回收站与码字热力图记录。导入不会改动云目录原文件。'
      : '云端目录不存在或无法访问',
    books: valid
      ? DEMO_BOOKS.map((b) => ({
          bookId: b.bookId,
          title: b.title,
          author: b.author,
          docCount: b.docCount,
          volumeCount: b.volumeCount,
          wordCount: b.wordCount,
          snapshotCount: 5,
          trashCount: 2,
          hasDailyStats: true,
        }))
      : [],
  };
}

export const DEFAULT_DEMO_STUDIO_PREFS: StudioPrefs = {
  mode: 'docked',
  lastNonFullMode: 'docked',
  dockSide: 'right',
  dockWidthPct: 50,
  pinned: false,
  floatX: null,
  floatY: null,
  floatW: 880,
  floatH: 620,
  activeTab: 'world',
  charSub: 'profiles',
  plotSub: 'outline',
  entityHighlight: true,
};

export function demoStudioData(bookId: string): StudioData {
  if (bookId !== 'book-demo01') {
    return {
      schemaVersion: 1,
      world: {
        categories: [
          { id: 'cat-place', name: '地点' },
          { id: 'cat-rule', name: '设定与规则' },
          { id: 'cat-item', name: '物品' },
        ],
        entries: [],
      },
      characters: {
        items: [],
        graph: {
          schemaVersion: 1,
          view: { scale: 1, tx: 30, ty: 20 },
          nodes: {},
          edges: [],
        },
      },
      plot: {
        masterOutline: '',
        beats: [],
        timelines: {
          schemaVersion: 1,
          activeTrackId: 'tl-main',
          tracks: [{ id: 'tl-main', name: '主线时间轴', events: [] }],
        },
      },
    };
  }
  return {
    schemaVersion: 1,
    world: {
      categories: [
        { id: 'cat-place', name: '地点' },
        { id: 'cat-rule', name: '设定与规则' },
        { id: 'cat-item', name: '物品' },
      ],
      entries: [
        {
          id: 'w-lighthouse',
          categoryId: 'cat-place',
          name: '旧灯塔',
          aliases: ['灯塔', '北岬灯塔'],
          tags: ['核心场景', '禁区'],
          body: '矗立在雾港北岬尽头的石砌灯塔，二十年前大雾夜后正式废弃。\n\n> 当浓雾厚度超过防波堤灯标时，塔顶冷光会短暂自行亮起。',
          updatedAt: now - minute * 20,
        },
        {
          id: 'w-rule-horn',
          categoryId: 'cat-rule',
          name: '船鸣法则',
          aliases: ['三声船鸣', '第四声船鸣', '船鸣'],
          tags: ['核心悬疑'],
          body: '雾港流传的旧规：大雾封港时若远处只响起**三声船鸣**，说明有船滞留外海；唯有极少数人曾听见过第四声。',
          updatedAt: now - minute * 40,
        },
        {
          id: 'w-scarf',
          categoryId: 'cat-item',
          name: '旧围巾',
          aliases: ['围巾'],
          tags: ['信物'],
          body: '母亲林素二十年来始终带在身边的旧毛线围巾。',
          updatedAt: now - hour,
        },
      ],
    },
    characters: {
      items: [
        {
          id: 'c-shenzhou',
          name: '沈舟',
          aliases: ['阿舟'],
          roles: ['主角'],
          summary: '归乡调查失踪父亲下落的年轻气象员，对声音与气压变化极为敏感。',
          attrs: [
            { key: '年龄', value: '26' },
            { key: '执念', value: '第四声船鸣的真相' },
          ],
          notes: '幼年曾随父亲在北岬灯塔过夜，自父亲失踪后离开雾港十年。',
          updatedAt: now - minute * 15,
        },
        {
          id: 'c-mother',
          name: '林素',
          aliases: ['母亲'],
          roles: ['重要配角'],
          summary: '独居雾港二十年的守密人，极力阻止儿子靠近旧灯塔。',
          attrs: [{ key: '习惯', value: '紧张时摩挲旧围巾' }],
          notes: '掌握着父亲离港前一晚的最后去向。',
          updatedAt: now - minute * 30,
        },
        {
          id: 'c-father',
          name: '沈明远',
          aliases: ['父亲'],
          roles: ['核心线索'],
          summary: '二十年前乘雾离港的前任灯塔守望者，至今生死未卜。',
          attrs: [{ key: '身份', value: '北岬灯塔末任守塔人' }],
          notes: '失踪前最后一周曾连续记录四次异常船鸣。',
          updatedAt: now - hour,
        },
      ],
      graph: {
        schemaVersion: 1,
        view: { scale: 1, tx: 30, ty: 20 },
        nodes: {
          'c-shenzhou': { inGraph: true, x: 160, y: 160 },
          'c-mother': { inGraph: true, x: 440, y: 80 },
          'c-father': { inGraph: true, x: 440, y: 260 },
        },
        edges: [
          {
            id: 'e-1',
            from: 'c-shenzhou',
            to: 'c-mother',
            label: '母子 · 互相隐瞒',
            bidirectional: true,
            note: '各自藏着半段真相',
          },
          {
            id: 'e-2',
            from: 'c-shenzhou',
            to: 'c-father',
            label: '追寻下落',
            bidirectional: false,
            note: '主线动机',
          },
        ],
      },
    },
    plot: {
      masterOutline:
        '# 雾港来信 · 全书总纲\n\n**核心命题**：有些离开不是为了逃走，而是为了把某段被抹掉的航程带回岸上。\n\n## 第一阶段：归港与异响\n沈舟收到无址信件返回雾港，在大雾夜听见三声船鸣。',
      beats: [
        {
          id: 'b-1',
          title: '第一阶段 · 返乡与雨夜来客',
          body: '通过第三声船鸣与母亲的阻拦确立主线悬念。',
          done: true,
        },
        {
          id: 'b-2',
          title: '第二阶段 · 潜入北岬旧灯塔',
          body: '寻找父亲撕下的半页日志。',
          done: false,
        },
      ],
      timelines: {
        schemaVersion: 1,
        activeTrackId: 'tl-main',
        tracks: [
          {
            id: 'tl-main',
            name: '主线时间轴',
            events: [
              { id: 'ev-1', time: '9月1日 夜', title: '沈舟乘末班渡轮回到雾港', desc: '携带没有寄件地址的旧信。' },
              { id: 'ev-2', time: '9月2日 黎明', title: '第三声船鸣响起', desc: '母亲首次显露慌张。' },
            ],
          },
          {
            id: 'tl-past',
            name: '二十年前回忆轴',
            events: [
              { id: 'ev-p1', time: '二十年前 秋分夜', title: '百年罕见浓雾封港', desc: '北岬灯塔电源中断。' },
            ],
          },
        ],
      },
    },
  };
}

export const DEFAULT_DEMO_JOURNAL_PREFS: JournalPrefs = {
  open: false,
  mode: 'docked',
  lastNonFullMode: 'docked',
  dockSide: 'right',
  dockWidthPct: 36,
  pinned: false,
  floatX: null,
  floatY: null,
  floatW: 480,
  floatH: 640,
  activeTab: 'notes',
  showAnnotations: true,
  showForeshadows: true,
};

export function demoJournalData(bookId: string): JournalData {
  if (bookId !== 'book-demo01') {
    return {
      schemaVersion: 1,
      annotations: [],
      foreshadows: [],
      notes: [],
      chapters: {},
      checkPrefs: { schemaVersion: 1, ignoredWords: [] },
    };
  }

  const makeAnchor = (
    docId: string,
    quote: string,
    kind: 'range' | 'paragraph' = 'range',
  ) => {
    const idx = DEMO_TEXT.indexOf(quote);
    const start = idx >= 0 ? idx : 0;
    const end = idx >= 0 ? start + quote.length : 0;
    return {
      docId,
      kind,
      quote,
      prefix: DEMO_TEXT.slice(Math.max(0, start - 24), start),
      suffix: DEMO_TEXT.slice(end, Math.min(DEMO_TEXT.length, end + 24)),
      start,
      end,
      orphaned: false,
    };
  };

  return {
    schemaVersion: 1,
    annotations: [
      {
        id: 'ann-demo-1',
        docId: 'doc-ch-5',
        type: 'fix',
        content: '这一句的比喻节奏可以再收紧一点，突出清晨雾气的冷意。',
        anchor: makeAnchor('doc-ch-5', '像有人在无人的水下敲响一口古老的钟'),
        resolved: false,
        createdAt: now - minute * 45,
        updatedAt: now - minute * 45,
      },
      {
        id: 'ann-demo-2',
        docId: 'doc-ch-5',
        type: 'check',
        content: '核对第 2 章老灯塔值班记录里的船鸣次数，确认是否都是三声后停顿。',
        anchor: makeAnchor('doc-ch-5', '等第四声船鸣'),
        resolved: false,
        createdAt: now - hour * 2,
        updatedAt: now - hour * 2,
      },
      {
        id: 'ann-demo-3',
        docId: 'doc-ch-5',
        type: 'note',
        content: '这一段母子无声对峙的感觉真好！',
        anchor: makeAnchor(
          'doc-ch-5',
          '门被推开了一条缝。母亲站在那里，手里握着那条他带回来的旧围巾。',
          'paragraph',
        ),
        resolved: false,
        createdAt: now - minute * 18,
        updatedAt: now - minute * 18,
      },
    ],
    foreshadows: [
      {
        id: 'fs-demo-1',
        title: '第四声船鸣与灯塔暗号',
        truth: '第四声船鸣其实是二十年前港务台约定好的撤离警报。',
        status: 'open',
        arcTag: '船鸣真相',
        notes: '',
        anchors: [
          {
            id: 'fa-demo-1',
            role: 'plant',
            note: '初次听见三声船鸣',
            anchor: makeAnchor('doc-ch-2', '低缓，悠长，像有人在无人的水下敲响一口古老的钟'),
            createdAt: now - day * 2,
          },
          {
            id: 'fa-demo-2',
            role: 'hint',
            note: '暗自等待第四声',
            anchor: makeAnchor('doc-ch-5', '灯亮着，船就回来'),
            createdAt: now - hour * 3,
          },
        ],
        createdAt: now - day * 2,
        updatedAt: now - hour * 3,
      },
      {
        id: 'fs-demo-2',
        title: '旧围巾里的夹层车票',
        truth: '母亲一直保存着当年的单程船票。',
        status: 'setup',
        arcTag: '归港往事',
        notes: '',
        anchors: [
          {
            id: 'fa-demo-3',
            role: 'hint',
            note: '母亲手握旧围巾出场',
            anchor: makeAnchor('doc-ch-5', '手里握着那条他带回来的旧围巾'),
            createdAt: now - minute * 30,
          },
        ],
        createdAt: now - minute * 30,
        updatedAt: now - minute * 30,
      },
    ],
    notes: [
      {
        id: 'note-demo-1',
        text: '加一段雨棚滴水声压低情绪，比直接写沈舟紧张更自然',
        tags: ['细节', '氛围'],
        pinned: true,
        used: false,
        createdAt: now - minute * 25,
        updatedAt: now - minute * 25,
      },
      {
        id: 'note-demo-2',
        text: '林素当年撕掉的那页日记其实夹在旧船票里',
        tags: ['暗线'],
        pinned: false,
        used: false,
        createdAt: now - hour,
        updatedAt: now - hour,
      },
    ],
    chapters: {
      'doc-ch-5': {
        schemaVersion: 1,
        docId: 'doc-ch-5',
        authorNote: '这一章雾港的气压低得像要下雨，下一章船鸣的秘密就会露出一角。',
        chapterSummary: null,
        updatedAt: now - minute * 10,
      },
    },
    checkPrefs: {
      schemaVersion: 1,
      ignoredWords: [],
    },
  };
}

/* ------------------------------------------------------------------ *
 * 写作体检与设定反查（预览模式纯前端实现，口径与 Rust 内核 1:1）
 * ------------------------------------------------------------------ */

const CHECK_STOP_WORDS = new Set<string>([
  '的', '地', '得', '了', '着', '过', '是', '在', '有', '和', '与', '也', '就', '都', '又',
  '而', '却', '把', '被', '让', '给', '对', '向', '从', '往', '于', '并', '才', '还', '很',
  '一个', '一些', '一种', '一样', '一点', '一下', '一直', '一起', '只是', '如果', '因为',
  '所以', '可以', '已经', '没有', '什么', '怎么', '他们', '她们', '我们', '你们', '自己',
  '这个', '那个', '这些', '那些', '这样', '那样', '于是', '但是', '然后', '而且', '或者',
  '还是', '就是', '不是', '不过', '似乎', '仿佛', '好像', '时候', '现在', '当时', '此时',
  '起来', '出来', '下来', '上来', '过来', '进来', '回去', '知道', '觉得', '看着', '说着',
]);

const CHECK_EDGE_AUX = new Set<string>([
  '的', '地', '得', '了', '着', '过', '在', '和', '与', '是', '有', '被', '把', '将', '从',
  '向', '往', '让', '给', '对', '于', '并', '而', '也', '却', '就', '都', '才', '又', '些',
  '个', '这', '那', '之', '其', '以', '为', '会', '要', '能', '可', '很', '更', '最', '还',
  '不', '没', '他', '她', '它', '我', '你', '们',
]);

const HAN_RE = /[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF\u{20000}-\u{2FA1F}]/u;

/** 判定字符串是否全部由汉字构成（用于高频词候选合法性校验）。 */
export function isHanWord(word: string): boolean {
  return Array.from(word).every((ch) => HAN_RE.test(ch));
}

/** 统计单段文本中闭合对话引号包裹的字符数（与 Rust 内核口径一致）。 */
export function countDemoDialogueChars(line: string): number {
  if (!line.includes('“') && !line.includes('「')) return 0;
  const chars = Array.from(line);
  let total = 0;
  let activeStart = -1;
  let expectedClose: string | null = null;
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i]!;
    if (expectedClose === null) {
      if (ch === '“') {
        activeStart = i;
        expectedClose = '”';
      } else if (ch === '「') {
        activeStart = i;
        expectedClose = '」';
      }
    } else if (ch === expectedClose) {
      total += chars
        .slice(activeStart, i + 1)
        .filter((c) => !/\s/.test(c)).length;
      activeStart = -1;
      expectedClose = null;
    }
  }
  return total;
}

interface DemoTrendDoc {
  docId: string;
  title: string;
  shortLabel: string;
  locationLabel: string;
  content: string;
}

/** 按卷章顺序列出演示作品的全部活动文档。 */
function demoActiveDocs(): DemoTrendDoc[] {
  const out: DemoTrendDoc[] = [];
  for (const draft of DEMO_TREE.drafts) {
    out.push({
      docId: draft.docId,
      title: draft.title,
      shortLabel: '草稿',
      locationLabel: '草稿箱',
      content: demoDocument(draft.docId),
    });
  }
  for (const volume of DEMO_TREE.volumes) {
    volume.chapters.forEach((chapter, index) => {
      out.push({
        docId: chapter.docId,
        title: chapter.title,
        shortLabel: `${String(index + 1).padStart(3, '0')}/${String(volume.chapters.length).padStart(3, '0')}`,
        locationLabel: volume.title,
        content: demoDocument(chapter.docId),
      });
    });
  }
  return out;
}

/** 演示模式下的体检报告（口径与 Rust `build_check_report` 保持一致）。 */
export function demoCheckReport(
  scope: CheckScope,
  activeDocId: string | null,
  overrides: CheckTextOverride[],
  studio: StudioData | null,
  ignoredWords: string[],
): CheckReport {
  const overrideMap = new Map(overrides.map((o) => [o.docId, o.content]));
  const docs = demoActiveDocs().map((d) => ({
    ...d,
    content: overrideMap.get(d.docId) ?? d.content,
  }));
  const active = docs.find((d) => d.docId === activeDocId)?.docId ?? docs[0]?.docId ?? '';

  const metricsOf = (doc: DemoTrendDoc): CheckChapterMetrics => {
    const lines = doc.content.split('\n');
    let total = 0;
    let dialogue = 0;
    let paragraphs = 0;
    let maxLen = 0;
    const longParas: LongParagraphItem[] = [];
    lines.forEach((line, index) => {
      if (line === '---') return;
      const compact = Array.from(line).filter((c) => !/\s/.test(c)).length;
      if (compact === 0) return;
      paragraphs += 1;
      total += compact;
      if (compact > maxLen) maxLen = compact;
      if (compact >= 100) {
        longParas.push({
          paragraphIndex: index,
          length: compact,
          preview: line.trim().slice(0, 28),
        });
      }
      dialogue += countDemoDialogueChars(line);
    });
    return {
      docId: doc.docId,
      title: doc.title,
      locationLabel: doc.locationLabel,
      wordCount: total,
      paragraphCount: paragraphs,
      dialoguePercent: total === 0 ? 0 : Math.round((dialogue / total) * 100),
      averageParagraphLength: paragraphs === 0 ? 0 : Math.round(total / paragraphs),
      maxParagraphLength: maxLen,
      longParagraphs: longParas,
    };
  };

  const allMetrics = docs.map(metricsOf);
  const scopedDocs =
    scope === 'chapter' ? docs.filter((d) => d.docId === active) : docs;
  const scopedMetrics =
    scope === 'chapter'
      ? allMetrics.filter((m) => m.docId === active)
      : allMetrics;

  const totalWords = scopedMetrics.reduce((sum, m) => sum + m.wordCount, 0);
  const totalParas = scopedMetrics.reduce((sum, m) => sum + m.paragraphCount, 0);
  const weightedDialogue = scopedMetrics.reduce(
    (sum, m) => sum + (m.wordCount * m.dialoguePercent) / 100,
    0,
  );
  const aggregate: CheckChapterMetrics = {
    docId: scope === 'chapter' ? active : '',
    title: scope === 'chapter' ? (scopedMetrics[0]?.title ?? '') : '全书',
    locationLabel: scope === 'chapter' ? (scopedMetrics[0]?.locationLabel ?? '') : '全书',
    wordCount: totalWords,
    paragraphCount: totalParas,
    dialoguePercent:
      totalWords === 0 ? 0 : Math.round((weightedDialogue / totalWords) * 100),
    averageParagraphLength: totalParas === 0 ? 0 : Math.round(totalWords / totalParas),
    maxParagraphLength: Math.max(0, ...scopedMetrics.map((m) => m.maxParagraphLength)),
    longParagraphs: scopedMetrics.flatMap((m) => m.longParagraphs),
  };

  const trend: ChapterTrendPoint[] = docs.map((doc, index) => ({
    docId: doc.docId,
    title: doc.title,
    shortLabel: doc.shortLabel,
    wordCount: allMetrics[index]?.wordCount ?? 0,
    active: doc.docId === active,
  }));

  const ignored = new Set(ignoredWords.map((w) => w.trim()).filter(Boolean));
  const domainTerms = new Set<string>();
  for (const entry of studio?.world.entries ?? []) {
    for (const term of [entry.name, ...entry.aliases]) {
      const trimmed = term.trim();
      if (Array.from(trimmed).length >= 2) domainTerms.add(trimmed);
    }
  }
  for (const character of studio?.characters.items ?? []) {
    for (const term of [character.name, ...character.aliases]) {
      const trimmed = term.trim();
      if (Array.from(trimmed).length >= 2) domainTerms.add(trimmed);
    }
  }

  const scopedText = scopedDocs.map((d) => d.content).join('\n');
  const counts = new Map<string, number>();
  for (const run of scopedText.match(/[\u3400-\u4DBF\u4E00-\u9FFF\uF900-\uFAFF]+/gu) ?? []) {
    const chars = Array.from(run);
    for (let len = 2; len <= 4; len += 1) {
      for (let i = 0; i + len <= chars.length; i += 1) {
        const gram = chars.slice(i, i + len).join('');
        counts.set(gram, (counts.get(gram) ?? 0) + 1);
      }
    }
  }

  const domainList = [...domainTerms];
  const candidates = [...counts.entries()].filter(([word, count]) => {
    if (count < 3) return false;
    const chars = Array.from(word);
    if (chars.length < 2 || chars.length > 4) return false;
    if (!isHanWord(word)) return false;
    if (CHECK_STOP_WORDS.has(word) || ignored.has(word)) return false;
    if (CHECK_EDGE_AUX.has(chars[0]!) || CHECK_EDGE_AUX.has(chars[chars.length - 1]!)) {
      return false;
    }
    if (domainList.some((term) => word.includes(term))) return false;
    return true;
  });
  const filtered = candidates.filter(([word, count]) =>
    !candidates.some(
      ([longer, longerCount]) =>
        Array.from(longer).length > Array.from(word).length &&
        longer.includes(word) &&
        longerCount * 4 >= count * 3,
    ),
  );
  filtered.sort((a, b) => {
    if (b[1] !== a[1]) return b[1] - a[1];
    const lenDiff = Array.from(b[0]).length - Array.from(a[0]).length;
    return lenDiff !== 0 ? lenDiff : a[0].localeCompare(b[0]);
  });

  return {
    scope,
    docCount: scopedMetrics.length,
    metrics: aggregate,
    chapters: scopedMetrics,
    trend,
    phrases: filtered.slice(0, 12).map(([word, count]) => ({ word, count })),
    ignoredWords,
    excludedDomainTerms: domainTerms.size,
  };
}

/** 演示模式下的高频词定位（返回 `[段落序号, UTF-16 偏移, UTF-16 长度]`）。 */
export function demoLocateWord(
  content: string,
  word: string,
): Array<[number, number, number]> {
  const needle = word.trim();
  if (!needle) return [];
  const out: Array<[number, number, number]> = [];
  content.split('\n').forEach((line, paragraphIndex) => {
    if (line === '---') return;
    let from = 0;
    while (from <= line.length - needle.length) {
      const idx = line.indexOf(needle, from);
      if (idx === -1) break;
      out.push([paragraphIndex, idx, needle.length]);
      from = idx + needle.length;
    }
  });
  return out;
}

/** 演示模式下的全书设定出场反查。 */
export function demoOccurrences(
  name: string,
  aliases: string[],
  overrides: CheckTextOverride[],
  limit = 300,
): OccurrenceReport {
  const overrideMap = new Map(overrides.map((o) => [o.docId, o.content]));
  const terms = Array.from(new Set([name.trim(), ...aliases.map((a) => a.trim())].filter(Boolean)))
    .sort((a, b) => Array.from(b).length - Array.from(a).length);
  const docs = demoActiveDocs();
  const hits: OccurrenceHit[] = [];
  const chapters: ChapterOccurrenceCount[] = [];
  let total = 0;

  docs.forEach((doc, docIndex) => {
    const content = overrideMap.get(doc.docId) ?? doc.content;
    let docHits = 0;
    content.split('\n').forEach((line, paragraphIndex) => {
      if (line === '---') return;
      const chars = Array.from(line);
      let cursor = 0;
      while (cursor < chars.length) {
        const matched = terms.find((term) => {
          const termChars = Array.from(term);
          return chars.slice(cursor, cursor + termChars.length).join('') === term;
        });
        if (!matched) {
          cursor += 1;
          continue;
        }
        const len = Array.from(matched).length;
        const utf16Offset = chars.slice(0, cursor).join('').length;
        docHits += 1;
        total += 1;
        if (hits.length < limit) {
          hits.push({
            hitId: `${doc.docId}:${cursor}`,
            docId: doc.docId,
            docTitle: doc.title,
            locationLabel: doc.locationLabel,
            docIndex,
            term: matched,
            ordinal: docHits,
            paragraphIndex,
            charOffset: cursor,
            utf16Offset,
            utf16Len: matched.length,
            snippet: {
              before:
                (cursor > 0 ? '…' : '') + chars.slice(Math.max(0, cursor - 16), cursor).join(''),
              matched,
              after:
                chars.slice(cursor + len, cursor + len + 24).join('') +
                (cursor + len < chars.length ? '…' : ''),
            },
          });
        }
        cursor += len;
      }
    });
    if (docHits > 0) {
      chapters.push({
        docId: doc.docId,
        docTitle: doc.title,
        locationLabel: doc.locationLabel,
        count: docHits,
      });
    }
  });

  return {
    name: name.trim(),
    terms,
    totalCount: total,
    chapterCount: chapters.length,
    chapters,
    hits,
    truncated: Math.max(0, total - hits.length),
  };
}

/** 演示模式下的改名结果（仅内存生效，供 UI 自检走通弹窗流程）。 */
export function demoApplyRename(
  name: string,
  aliases: string[],
  newName: string,
  selections: RenameSelection[] | null,
): RenameApplyResult {
  // 预览模式下不落盘，仅按勾选统计受影响范围；`newName` 用于回显新名占位。
  const trimmedNewName = newName.trim();
  const report = demoOccurrences(name, aliases, []);
  const selected = selections
    ? new Set(selections.map((s) => `${s.docId}:${s.paragraphIndex}:${s.charOffset}`))
    : null;
  const perChapter = new Map<string, { title: string; count: number }>();
  let replaced = 0;
  for (const hit of report.hits) {
    if (!trimmedNewName) break;
    const key = `${hit.docId}:${hit.paragraphIndex}:${hit.charOffset}`;
    if (selected && !selected.has(key)) continue;
    replaced += 1;
    const entry = perChapter.get(hit.docId) ?? { title: hit.docTitle, count: 0 };
    entry.count += 1;
    perChapter.set(hit.docId, entry);
  }
  return {
    replacedCount: replaced,
    affectedChapters: perChapter.size,
    perChapter: [...perChapter.entries()].map(([docId, info]) => ({
      docId,
      docTitle: info.title,
      count: info.count,
      snapshotId: `snap-demo-${docId}`,
    })),
    updatedDocs: [],
  };
}

const DEMO_SEMANTIC_DICT: SemanticWordEntry[] = [
  {
    word: '尽态极妍',
    kind: 'idiom',
    pinyin: 'jìn tài jí yán',
    explanation: '尽：极好；态：仪态；妍：美丽。容貌姿态美丽娇艳到极点。',
    derivation: '唐·杜牧《阿房宫赋》：“一肌一容，尽态极妍。”',
  },
  {
    word: '丰姿冶丽',
    kind: 'idiom',
    pinyin: 'fēng zī yě lì',
    explanation: '容貌姿态艳丽迷人。',
    derivation: '',
  },
  {
    word: '百媚千娇',
    kind: 'idiom',
    pinyin: 'bǎi mèi qiān jiāo',
    explanation: '形容女子姿态极其娇媚动人。',
    derivation: '宋·张先《玉树后庭花》词：“一枝花好，百媚千娇。”',
  },
  {
    word: '风姿绰约',
    kind: 'idiom',
    pinyin: 'fēng zī chuò yuē',
    explanation: '风姿：风度姿态；绰约：女子姿态柔美。形容女子风韵姿态柔美动人。',
    derivation: '',
  },
  {
    word: '仪态万方',
    kind: 'idiom',
    pinyin: 'yí tài wàn fāng',
    explanation: '形容容貌、姿态各方面都很美。',
    derivation: '汉·张衡《同声歌》：“素女为我师，仪态盈万方。”',
  },
  {
    word: '鲜艳夺目',
    kind: 'idiom',
    pinyin: 'xiān yàn duó mù',
    explanation: '色彩鲜明艳丽，十分耀眼。',
    derivation: '',
  },
  {
    word: '漂亮',
    kind: 'word',
    pinyin: '',
    explanation: '1. 鲜明；美丽；好看。 2. 精彩，出色。',
    derivation: '',
  },
  {
    word: '娇艳',
    kind: 'word',
    pinyin: '',
    explanation: '娇媚艳丽，多形容花朵或女子容颜。',
    derivation: '',
  },
  {
    word: '清丽',
    kind: 'word',
    pinyin: '',
    explanation: '清秀美丽；清新鲜明。',
    derivation: '',
  },
  {
    word: '萧瑟',
    kind: 'word',
    pinyin: '',
    explanation: '形容风吹树木的声音，也形容秋景或心境冷清凄凉。',
    derivation: '',
  },
  {
    word: '清辉',
    kind: 'word',
    pinyin: '',
    explanation: '清朗的光辉，多指月光。',
    derivation: '',
  },
  {
    word: '万籁俱寂',
    kind: 'idiom',
    pinyin: 'wàn lài jù jì',
    explanation: '形容周围环境非常安静，一点儿声响都没有。',
    derivation: '唐·常建《题破山寺后禅院》诗：“万籁此俱寂，但余钟磬音。”',
  },
];

export function demoSemanticPackStatus(): SemanticPackStatus {
  return {
    ready: true,
    loaded: true,
    packDir: 'demo://assets/reverse-dict',
    entryCount: 54909,
    idiomCount: 26012,
    wordCount: 28897,
    missingFiles: [],
    error: null,
  };
}

export function demoImportSemanticPack(): SemanticImportResult {
  return {
    status: demoSemanticPackStatus(),
    importedFiles: ['mewse-rdict.bin', 'model.safetensors', 'config.json', 'tokenizer.json'],
  };
}

export function demoSearchSemanticWords(query: string, perGroup = 10): SemanticSearchResult {
  const trimmed = query.trim();
  if (!trimmed) {
    return { query: '', exactMatch: null, idioms: [], words: [], elapsedMs: 0 };
  }

  const exactMatch = DEMO_SEMANTIC_DICT.find((item) => item.word === trimmed) ?? null;
  const excludeWord = exactMatch?.word;

  const isAutumnOrWind = /秋|风|凉|凄|萧/.test(trimmed);
  const isQuiet = /静|声|夜|悄/.test(trimmed);
  const pool = DEMO_SEMANTIC_DICT.filter((item) => {
    if (item.word === excludeWord) return false;
    if (isAutumnOrWind) return item.word === '萧瑟' || item.word === '清辉';
    if (isQuiet) return item.word === '万籁俱寂' || item.word === '清辉' || item.word === '萧瑟';
    return item.word !== '万籁俱寂';
  });

  const idioms = pool.filter((i) => i.kind === 'idiom').slice(0, perGroup);
  const words = pool.filter((i) => i.kind === 'word').slice(0, perGroup);

  return {
    query: trimmed,
    exactMatch,
    idioms,
    words,
    elapsedMs: 18,
  };
}
