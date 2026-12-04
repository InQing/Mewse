// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { createAnchorFromPlainRange } from '@/editor/softAnchor';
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
    expect(useJournalStore.getState().getChapterPendingBlockingAnnotations('doc-1')).toHaveLength(1);
  });

  it('批注「解决」为不可逆终态：重复解决与编辑均不能回流为未解决', async () => {
    await useJournalStore.getState().loadForBook('D:/Writing/MewseLibrary', 'book-demo01');
    const text = '窗外起雾，旧钟敲响第三声。';
    const anchor = createAnchorFromPlainRange('doc-ch-1', text, 'range', 5, 8);
    const ann = await useJournalStore.getState().addAnnotation({
      docId: 'doc-ch-1',
      type: 'check',
      content: '待核对前文设定',
      anchor,
    });

    await useJournalStore.getState().resolveAnnotation(ann.id);
    const readAnn = () => useJournalStore.getState().data!.annotations.find((a) => a.id === ann.id)!;
    expect(readAnn().resolved).toBe(true);

    // 重复解决不再产生变更；编辑内容与类型也不得把已解决改回未解决
    await useJournalStore.getState().resolveAnnotation(ann.id);
    expect(readAnn().resolved).toBe(true);
    await useJournalStore.getState().updateAnnotation(ann.id, {
      content: '已核对完毕',
    });
    expect(readAnn().resolved).toBe(true);
    expect(
      useJournalStore.getState().getChapterPendingBlockingAnnotations('doc-ch-1'),
    ).toHaveLength(0);

    // 脂批不参与解决流程
    const note = await useJournalStore.getState().addAnnotation({
      docId: 'doc-ch-1',
      type: 'note',
      content: '这句真妙',
      anchor,
    });
    await useJournalStore.getState().resolveAnnotation(note.id);
    expect(
      useJournalStore.getState().data!.annotations.find((a) => a.id === note.id)!.resolved,
    ).toBe(false);
  });

  it('支持三类批注 CRUD、游离重锚定与伏笔回收闭环持久化', async () => {    await useJournalStore.getState().loadForBook('D:/Writing/MewseLibrary', 'book-demo01');
    const text = '窗外起雾，旧钟敲响第三声。';
    const anchor = createAnchorFromPlainRange('doc-ch-1', text, 'range', 5, 8);

    const createdAnn = await useJournalStore.getState().addAnnotation({
      docId: 'doc-ch-1',
      type: 'fix',
      content: '换一个更有画面感的动词',
      anchor,
    });
    expect(createdAnn.type).toBe('fix');
    expect(
      useJournalStore.getState().getChapterPendingBlockingAnnotations('doc-ch-1'),
    ).toHaveLength(1);

    // 切换为脂批后，解决状态自动归零且不进入防社死/全书待办
    await useJournalStore.getState().updateAnnotation(createdAnn.id, { type: 'note' });
    expect(
      useJournalStore.getState().getChapterPendingBlockingAnnotations('doc-ch-1'),
    ).toHaveLength(0);

    // 伏笔新建 -> 挂接回收并自动标为已回收
    const createdFs = await useJournalStore.getState().createForeshadow({
      title: '旧钟秘密',
      arcTag: '#钟楼',
      status: 'open',
      anchor: { role: 'plant', anchor },
    });
    expect(createdFs.arcTag).toBe('钟楼');
    expect(createdFs.anchors).toHaveLength(1);

    const payoffAnchor = createAnchorFromPlainRange('doc-ch-2', text, 'range', 0, 4);
    await useJournalStore.getState().attachForeshadowAnchor(createdFs.id, {
      role: 'payoff',
      anchor: payoffAnchor,
      markResolved: true,
    });
    const updatedFs = useJournalStore
      .getState()
      .data!.foreshadows.find((f) => f.id === createdFs.id)!;
    expect(updatedFs.status).toBe('resolved');
    expect(updatedFs.anchors).toHaveLength(2);
  });

  it('移除作者的话后，任何迟到的作话写入都不得把它写回（防重开作品复活）', async () => {
    await useJournalStore.getState().loadForBook('D:/Writing/MewseLibrary', 'book-demo01');
    const docId = 'doc-ch-1';

    // 1. 插入并编辑作话，排队一次防抖落盘。
    await useJournalStore.getState().insertAuthorNote(docId);
    useJournalStore.getState().updateAuthorNote(docId, '感谢追读~');
    expect(useJournalStore.getState().getAuthorNote(docId)).toBe('感谢追读~');

    // 2. 立即移除：内存态先归 null。
    await useJournalStore.getState().removeAuthorNote(docId);
    expect(useJournalStore.getState().getAuthorNote(docId)).toBeNull();

    // 3. 模拟失焦触发的 flushAllPending 或迟到的旧值定时器落到磁盘。
    //    内存中已无作话，过期写入必须被丢弃，不得重建 _journal/chapters/<docId>.json。
    const flushed = await useJournalStore.getState().flushAllPending();
    expect(flushed).toBe(true);
    expect(useJournalStore.getState().getAuthorNote(docId)).toBeNull();

    // 4. 重新加载（重开作品）后作话必须仍然为空。
    await useJournalStore.getState().loadForBook('D:/Writing/MewseLibrary', 'book-demo01');
    expect(useJournalStore.getState().getAuthorNote(docId)).toBeNull();
    expect(useJournalStore.getState().hasAuthorNote(docId)).toBe(false);
  });
});
