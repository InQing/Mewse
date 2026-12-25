import { anchorToJumpMatch, reconcileTextAnchor } from '@/editor/softAnchor';
import { dispatchPanelAction } from '@/services/ipc';
import { toast } from '@/stores';
import { useDocumentSessionStore } from '@/stores/document-session';
import { useJournalStore } from '@/stores/journal';
import { useWorkbenchStore } from '@/stores/workbench';
import type { TextAnchor } from '@/types/ipc';

/**
 * 跨章或同章跳转至给定 `TextAnchor` 并高亮定位目标正文。
 *
 * - 若当前处于独立悬浮窗，自动通过跨窗指令派发给主窗口执行并聚焦；
 * - 若锚点处于 `orphaned` 游离态，先尝试针对目标章最新内容重吸附一次；
 *   若仍无法吸附则先跳转至该章并给出温和引导提示，绝不静默失效。
 */
export async function jumpToTextAnchor(anchor: TextAnchor): Promise<void> {
  if (useJournalStore.getState().isStandaloneWindow) {
    await dispatchPanelAction({ type: 'jump-anchor', anchor }, true);
    return;
  }
  const wb = useWorkbenchStore.getState();
  const docExists =
    wb.tree?.drafts.some((d) => d.docId === anchor.docId) ||
    wb.tree?.volumes.some((v) => v.chapters.some((c) => c.docId === anchor.docId));

  if (!docExists) {
    toast('该条目关联的章节已被移除或放入回收站', 'warning');
    return;
  }

  const sessionStore = useDocumentSessionStore.getState();
  const existing = sessionStore.sessions[anchor.docId];

  if (existing) {
    const reconciled = reconcileTextAnchor(existing.content, anchor);
    if (!reconciled.orphaned) {
      const match = anchorToJumpMatch(existing.content, reconciled);
      if (match) {
        await wb.openDocAtMatch(
          anchor.docId,
          match.paragraphIndex,
          match.utf16Offset,
          match.utf16Len,
        );
        return;
      }
    }
    await wb.setActiveDoc(anchor.docId);
    toast('该条目的原文已变更（游离），可在正文重新划词后点击「重锚定」', 'info');
    return;
  }

  // 未打开过的章节：先切换激活以加载正文，再按最新文本计算跳转区间
  const switched = await wb.setActiveDoc(anchor.docId);
  if (!switched) return;

  const loaded = useDocumentSessionStore.getState().sessions[anchor.docId];
  if (!loaded) return;

  useJournalStore.getState().reconcileAnchorsForDoc(anchor.docId, loaded.content);
  const reconciled = reconcileTextAnchor(loaded.content, anchor);
  if (reconciled.orphaned) {
    toast('该条目的原文已变更（游离），可在正文重新划词后点击「重锚定」', 'info');
    return;
  }
  const match = anchorToJumpMatch(loaded.content, reconciled);
  if (match) {
    useDocumentSessionStore.getState().setPendingJump({
      docId: anchor.docId,
      ...match,
    });
  }
}
