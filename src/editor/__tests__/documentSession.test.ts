import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useAppStore } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';

const saveDocumentMock = vi.fn();
const readDocumentMock = vi.fn();

vi.mock('@/services/ipc', async () => {
  const actual = await vi.importActual<typeof import('@/services/ipc')>('@/services/ipc');
  return {
    ...actual,
    saveDocument: (...args: unknown[]) => saveDocumentMock(...args),
    readDocument: (...args: unknown[]) => readDocumentMock(...args),
  };
});

describe('DocumentSession 自动保存状态机与串行防丢稿', () => {
  beforeEach(() => {
    vi.clearAllMocks();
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
  });

  it('写盘期间发生新编辑会自动续写最新快照且不丢稿', async () => {
    readDocumentMock.mockResolvedValue({
      docId: 'doc-1',
      title: '第一章',
      content: '初始',
      wordCount: 2,
      cjkCount: 2,
      contentHash: 'sha256:init',
      todayNetDelta: 0,
      bookTotalWords: 2,
      cursor: null,
      encoding: 'utf-8',
    });

    await useDocumentSessionStore.getState().loadDocument('D:/MockLibrary', 'book-1', 'doc-1');

    let resolveFirstSave!: (value: unknown) => void;
    saveDocumentMock
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            resolveFirstSave = resolve;
          }),
      )
      .mockResolvedValueOnce({
        docId: 'doc-1',
        savedHash: 'sha256:second',
        savedAt: 200,
        wordCount: 6,
        cjkCount: 6,
        todayDocDelta: 4,
        bookTotalWords: 6,
      });

    useDocumentSessionStore.getState().onBodyEdited('doc-1', '第一版改动');
    const firstSavePromise = useDocumentSessionStore.getState().saveNow('doc-1');
    expect(useDocumentSessionStore.getState().sessions['doc-1']?.saveState).toBe('saving');

    // 在第一轮落盘途中继续打字
    useDocumentSessionStore.getState().onBodyEdited('doc-1', '第二版最终稿');

    resolveFirstSave({
      docId: 'doc-1',
      savedHash: 'sha256:first',
      savedAt: 100,
      wordCount: 5,
      cjkCount: 5,
      todayDocDelta: 3,
      bookTotalWords: 5,
    });

    const ok = await firstSavePromise;
    expect(ok).toBe(true);
    expect(saveDocumentMock).toHaveBeenCalledTimes(2);
    expect(saveDocumentMock.mock.calls[1]?.[1]).toMatchObject({ content: '第二版最终稿' });
    expect(useDocumentSessionStore.getState().sessions['doc-1']?.saveState).toBe('clean');
  });

  it('文件被占用保存异常时进入 error 状态并完整保留内存正文', async () => {
    readDocumentMock.mockResolvedValue({
      docId: 'doc-2',
      title: '第二章',
      content: '原稿',
      wordCount: 2,
      cjkCount: 2,
      contentHash: 'sha256:orig',
      todayNetDelta: 0,
      bookTotalWords: 2,
      cursor: null,
      encoding: 'utf-8',
    });

    await useDocumentSessionStore.getState().loadDocument('D:/MockLibrary', 'book-1', 'doc-2');
    useDocumentSessionStore.getState().onBodyEdited('doc-2', '未落盘的珍贵段落');

    saveDocumentMock.mockRejectedValueOnce({
      code: 'FILE_LOCKED',
      detail: { path: 'D:/MockLibrary/002.txt' },
    });

    const ok = await useDocumentSessionStore.getState().saveNow('doc-2');
    expect(ok).toBe(false);
    const session = useDocumentSessionStore.getState().sessions['doc-2'];
    expect(session?.saveState).toBe('error');
    expect(session?.saveError).toContain('被其他程序占用');
    expect(session?.content).toBe('未落盘的珍贵段落');
  });
});
