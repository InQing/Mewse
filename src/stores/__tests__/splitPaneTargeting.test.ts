import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAppStore } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useWorkbenchStore } from '@/stores/workbench';

/**
 * 双栏「目录点击落点」规则（FR-5.4 交互细化）。
 *
 * 用户语义：**光标在哪一栏，点目录章节就换哪一栏**。
 * - 单栏：永远换主写栏；
 * - 双栏：光标在对照栏 → 换对照栏；光标在主写栏 → 换主写栏；
 * - 目标栏已经是该章节 → 什么都不做（不重复载入、不打断滚动）。
 */
const readDocumentMock = vi.fn();
const saveDocumentMock = vi.fn();

vi.mock('@/services/ipc', async () => {
  const actual = await vi.importActual<typeof import('@/services/ipc')>('@/services/ipc');
  return {
    ...actual,
    readDocument: (...args: unknown[]) => readDocumentMock(...args),
    saveDocument: (...args: unknown[]) => saveDocumentMock(...args),
    maybeAutoSnapshot: vi.fn().mockResolvedValue(null),
    saveBookViewState: vi.fn().mockResolvedValue(undefined),
  };
});

function docBody(docId: string, title: string) {
  return {
    docId,
    title,
    content: `${title}正文`,
    wordCount: 4,
    cjkCount: 4,
    contentHash: `sha256:${docId}`,
    todayNetDelta: 0,
    bookTotalWords: 8,
    cursor: null,
    encoding: 'utf-8',
  };
}

describe('双栏目录点击落点：以光标所在栏为准', () => {
  beforeEach(async () => {
    vi.clearAllMocks();
    readDocumentMock.mockImplementation(async (_ws: string, _book: string, docId: string) =>
      docBody(docId, `标题-${docId}`),
    );
    useDocumentSessionStore.getState().clearBookSessions();
    useAppStore.setState({
      workspace: {
        workspacePath: 'D:/MockLibrary',
        books: [],
        totalWordCount: 0,
        cleanedTempFiles: 0,
        staleRecentPaths: [],
      },
    });
    useWorkbenchStore.setState({
      bookId: 'book-1',
      tree: {
        bookId: 'book-1',
        title: '雾港来信',
        status: 'serializing',
        drafts: [],
        volumes: [
          {
            volumeId: 'vol-1',
            title: '第一卷',
            folderName: '01_第一卷',
            order: 1,
            updatedAt: 0,
            chapters: [
              {
                docId: 'doc-a',
                title: 'A',
                fileName: '001_A.txt',
                order: 1,
                wordCount: 0,
                countedBaseline: 0,
                updatedAt: 0,
              },
              {
                docId: 'doc-b',
                title: 'B',
                fileName: '002_B.txt',
                order: 2,
                wordCount: 0,
                countedBaseline: 0,
                updatedAt: 0,
              },
              {
                docId: 'doc-c',
                title: 'C',
                fileName: '003_C.txt',
                order: 3,
                wordCount: 0,
                countedBaseline: 0,
                updatedAt: 0,
              },
            ],
          },
        ],
        repaired: [],
        serverTime: 0,
      },
      activeDocId: 'doc-a',
      referenceDocId: 'doc-b',
      splitOpen: true,
      caretPane: 'main',
      document: null,
    });
  });

  it('光标在对照栏时，点目录换掉对照栏，主写栏不动', async () => {
    useWorkbenchStore.getState().setCaretPane('reference');
    await useWorkbenchStore.getState().openDocFromTree('doc-c');

    expect(useWorkbenchStore.getState().referenceDocId).toBe('doc-c');
    expect(useWorkbenchStore.getState().activeDocId).toBe('doc-a');
  });

  it('光标在主写栏时，点目录换掉主写栏，对照栏不动', async () => {
    useWorkbenchStore.getState().setCaretPane('main');
    await useWorkbenchStore.getState().openDocFromTree('doc-c');

    expect(useWorkbenchStore.getState().activeDocId).toBe('doc-c');
    expect(useWorkbenchStore.getState().referenceDocId).toBe('doc-b');
  });

  it('目标栏已经是该章节时不做任何载入', async () => {
    useWorkbenchStore.getState().setCaretPane('reference');
    const before = readDocumentMock.mock.calls.length;
    await useWorkbenchStore.getState().openDocFromTree('doc-b');

    expect(readDocumentMock.mock.calls.length).toBe(before);
    expect(useWorkbenchStore.getState().referenceDocId).toBe('doc-b');
    expect(useWorkbenchStore.getState().activeDocId).toBe('doc-a');
  });

  it('双栏但对照栏为空时，即使光标在主写栏也不会把主写栏换掉', async () => {
    useWorkbenchStore.setState({ referenceDocId: null, caretPane: 'main' });
    await useWorkbenchStore.getState().openDocFromTree('doc-c');

    // 对照栏为空时，落点仍是光标所在栏（主写栏），不凭空塞入对照栏。
    expect(useWorkbenchStore.getState().activeDocId).toBe('doc-c');
    expect(useWorkbenchStore.getState().referenceDocId).toBeNull();
  });

  it('单栏状态下永远换主写栏', async () => {
    useWorkbenchStore.setState({ splitOpen: false, caretPane: 'reference' });
    await useWorkbenchStore.getState().openDocFromTree('doc-c');

    expect(useWorkbenchStore.getState().activeDocId).toBe('doc-c');
  });
});
