// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { parseNoteInput, useJournalStore } from '@/stores/journal';

describe('useJournalStore 手账领域逻辑', () => {
  beforeEach(() => {
    localStorage.clear();
    useJournalStore.getState().clearBook();
  });

  it('解析灵感输入中的 #标签 并去重清洗文本', () => {
    expect(parseNoteInput('   ')).toBeNull();
    expect(parseNoteInput('雨夜灯塔突然亮起 #悬疑 #氛围 #悬疑')).toEqual({
      text: '雨夜灯塔突然亮起',
      tags: ['悬疑', '氛围'],
    });
    expect(parseNoteInput('#仅标签')).toEqual({
      text: '#仅标签',
      tags: ['仅标签'],
    });
  });

  it('支持灵感增删改勾与置顶持久化，以及作话插入/编辑/移除闭环', async () => {
    const store = useJournalStore.getState();
    await store.loadForBook('D:/Writing/MewseLibrary', 'book-demo01');

    // 1. 灵感：追加 -> 置顶 -> 标记已使用 -> 删除
    const beforeCount = useJournalStore.getState().data?.notes.length ?? 0;
    const added = await useJournalStore.getState().addNoteFromInput('第四声船鸣其实是倒计时 #大纲');
    expect(added).toBe(true);
    const created = useJournalStore.getState().data!.notes[0]!;
    expect(created.text).toBe('第四声船鸣其实是倒计时');
    expect(created.tags).toEqual(['大纲']);
    expect(useJournalStore.getState().data?.notes.length).toBe(beforeCount + 1);

    await useJournalStore.getState().toggleNotePinned(created.id);
    expect(useJournalStore.getState().data!.notes[0]!.pinned).toBe(true);

    await useJournalStore.getState().toggleNoteUsed(created.id);
    expect(useJournalStore.getState().data!.notes[0]!.used).toBe(true);

    await useJournalStore.getState().deleteNote(created.id);
    expect(useJournalStore.getState().data?.notes.length).toBe(beforeCount);

    // 2. 作者的话：未插入章节返回 null，插入后可编辑并强刷盘，移除恢复 null
    expect(useJournalStore.getState().hasAuthorNote('doc-ch-1')).toBe(false);
    expect(useJournalStore.getState().getAuthorNote('doc-ch-1')).toBeNull();

    await useJournalStore.getState().insertAuthorNote('doc-ch-1');
    expect(useJournalStore.getState().hasAuthorNote('doc-ch-1')).toBe(true);
    expect(useJournalStore.getState().getAuthorNote('doc-ch-1')).toBe('');

    useJournalStore.getState().updateAuthorNote('doc-ch-1', '感谢大家的支持！');
    const flushed = await useJournalStore.getState().flushAllPending();
    expect(flushed).toBe(true);
    expect(useJournalStore.getState().getAuthorNote('doc-ch-1')).toBe('感谢大家的支持！');

    await useJournalStore.getState().removeAuthorNote('doc-ch-1');
    expect(useJournalStore.getState().hasAuthorNote('doc-ch-1')).toBe(false);
    expect(useJournalStore.getState().getAuthorNote('doc-ch-1')).toBeNull();
  });

  it('未解决待办批注计数严格排除已解决项与「脂批」', () => {
    useJournalStore.setState({
      data: {
        schemaVersion: 1,
        annotations: [
          {
            id: 'a1',
            docId: 'doc-1',
            type: 'fix',
            content: '待修',
            anchor: {
              docId: 'doc-1',
              kind: 'range',
              quote: 'q',
              prefix: '',
              suffix: '',
              start: 0,
              end: 1,
              orphaned: false,
            },
            resolved: false,
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'a2',
            docId: 'doc-1',
            type: 'check',
            content: '已查完',
            anchor: {
              docId: 'doc-1',
              kind: 'range',
              quote: 'q',
              prefix: '',
              suffix: '',
              start: 0,
              end: 1,
              orphaned: false,
            },
            resolved: true,
            createdAt: 1,
            updatedAt: 1,
          },
          {
            id: 'a3',
            docId: 'doc-1',
            type: 'note',
            content: '脂批吐槽不进待办',
            anchor: {
              docId: 'doc-1',
              kind: 'paragraph',
              quote: 'q',
              prefix: '',
              suffix: '',
              start: 0,
              end: 1,
              orphaned: false,
            },
            resolved: false,
            createdAt: 1,
            updatedAt: 1,
          },
        ],
        foreshadows: [],
        notes: [],
        chapters: {},
        checkPrefs: { schemaVersion: 1, ignoredWords: [] },
      },
    });
    expect(useJournalStore.getState().getPendingBlockingAnnotationCount()).toBe(1);
  });
});
