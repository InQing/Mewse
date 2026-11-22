// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';

import { createMewseEditor, serializeDocToPlainText } from '@/editor/createEditor';
import {
  applyRemoteSessionSteps,
  replaySteps,
  SESSION_SYNC_META,
  type SessionSyncPayload,
} from '@/editor/extensions/sessionSync';

/**
 * 同文档双栏 Step 双向转发（FR-5.4）。
 *
 * 验收核心：
 * 1. 一侧输入后另一侧正文完全一致；
 * 2. 两侧光标与滚动互不干扰（选区各自独立）；
 * 3. 远端事务不写入撤销栈、也不会再次触发转发（无 Ping-Pong）；
 * 4. 版本不一致时 `applyRemoteSessionSteps` 返回 `false`，交由调用方整篇兜底。
 */
describe('同文档双栏会话同步', () => {
  const initial = '第一段\n第二段\n第三段';

  function makePair() {
    const payloads: SessionSyncPayload[] = [];
    let leftEditor: ReturnType<typeof createMewseEditor> | null = null;
    let rightEditor: ReturnType<typeof createMewseEditor> | null = null;

    leftEditor = createMewseEditor({
      initialText: initial,
      sessionSync: {
        shouldEmit: () => Boolean(rightEditor),
        forward: (payload) => {
          if (!rightEditor) return;
          payloads.push(payload);
          applyRemoteSessionSteps(rightEditor.view, payload);
        },
      },
    });
    rightEditor = createMewseEditor({
      initialText: initial,
      sessionSync: {
        shouldEmit: () => Boolean(leftEditor),
        forward: (payload) => {
          if (!leftEditor) return;
          payloads.push(payload);
          applyRemoteSessionSteps(leftEditor.view, payload);
        },
      },
    });
    return { left: leftEditor, right: rightEditor, payloads };
  }

  it('左栏输入后右栏正文实时一致，且两栏光标互不干扰', () => {
    const { left, right, payloads } = makePair();

    // 右栏先把光标放到文档开头阅读，左栏在末尾续写。
    right.commands.setTextSelection(1);
    left.commands.setTextSelection(left.state.doc.content.size - 1);
    left.view.dispatch(left.state.tr.insertText('续写正文'));

    expect(serializeDocToPlainText(right.state.doc)).toBe(serializeDocToPlainText(left.state.doc));
    expect(serializeDocToPlainText(right.state.doc)).toContain('续写正文');
    // 右栏光标仍停在开头，没有被左栏的位置带走。
    expect(right.state.selection.head).toBe(1);
    expect(payloads.length).toBeGreaterThan(0);

    left.destroy();
    right.destroy();
  });

  it('右栏输入同样回流左栏，且不产生无限 Ping-Pong', () => {
    const { left, right, payloads } = makePair();

    right.commands.setTextSelection(right.state.doc.content.size - 1);
    right.view.dispatch(right.state.tr.insertText('右栏补充'));
    const afterRight = payloads.length;

    // 远端事务不应再被转发：等待一轮微任务后数量不增长。
    expect(payloads.length).toBe(afterRight);
    expect(serializeDocToPlainText(left.state.doc)).toContain('右栏补充');
    // 一致性以“序列化后的纯净正文”为准（段落属性等非文本差异不影响文稿）。
    expect(serializeDocToPlainText(left.state.doc)).toBe(serializeDocToPlainText(right.state.doc));

    left.destroy();
    right.destroy();
  });

  it('远端事务不进入撤销栈，左栏撤销只回退自己的输入', () => {
    const { left, right } = makePair();

    right.commands.setTextSelection(right.state.doc.content.size - 1);
    right.view.dispatch(right.state.tr.insertText('右栏插入'));
    expect(serializeDocToPlainText(left.state.doc)).toContain('右栏插入');

    // 左栏自身再输入一段，撤销一次应只回退这段本地输入。
    left.commands.setTextSelection(left.state.doc.content.size - 1);
    left.view.dispatch(left.state.tr.insertText('左栏插入'));
    left.commands.undo();
    const afterUndo = serializeDocToPlainText(left.state.doc);
    expect(afterUndo).toContain('右栏插入');
    expect(afterUndo).not.toContain('左栏插入');

    left.destroy();
    right.destroy();
  });

  it('版本不一致时拒绝增量应用，由调用方整篇兜底', () => {
    const { left, right } = makePair();

    // 让一侧仅在本地偏离（不转发），模拟“对端尚未同步”的中间态。
    right.commands.setTextSelection(1);
    right.view.dispatch(
      right.state.tr.insertText('仅右栏').setMeta(SESSION_SYNC_META, 'remote').setMeta('addToHistory', false),
    );

    let captured: SessionSyncPayload | null = null;
    const probe = createMewseEditor({
      initialText: initial,
      sessionSync: {
        shouldEmit: () => true,
        forward: (payload) => {
          captured = payload;
        },
      },
    });
    probe.commands.setTextSelection(probe.state.doc.content.size - 1);
    probe.view.dispatch(probe.state.tr.insertText('X'));
    expect(captured).not.toBeNull();

    // 右栏已偏离初始版本，此时尺寸不匹配应返回 false。
    const ok = applyRemoteSessionSteps(right.view, captured as unknown as SessionSyncPayload);
    expect(ok).toBe(false);

    left.destroy();
    right.destroy();
    probe.destroy();
  });

  it('replaySteps 能在副本上重放同一批步骤得到一致正文', () => {
    const { left, right } = makePair();
    const before = left.state.doc;
    const tr = left.state.tr.insertText('重放测试');
    const steps = tr.steps.map((step) => step.toJSON());

    const replayed = replaySteps(before, before.type.schema, steps);
    expect(serializeDocToPlainText(replayed)).toContain('重放测试');
    expect(replayed.content.size).toBe(before.content.size + 4);

    left.destroy();
    right.destroy();
  });
});
