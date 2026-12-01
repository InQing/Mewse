// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';

import { useStudioStore } from '@/stores/studio';

describe('useStudioStore 设定台领域逻辑', () => {
  beforeEach(() => {
    localStorage.clear();
    useStudioStore.getState().clearBook();
  });

  it('支持非空分类迁移删除、人物删除联动清理连线及强刷盘', async () => {
    const store = useStudioStore.getState();
    await store.loadForBook('D:/Writing/MewseLibrary', 'book-demo01', '雾港来信');

    const beforeCats = useStudioStore.getState().data?.world.categories.length ?? 0;
    expect(beforeCats).toBe(3);

    // 迁移 cat-place 下词条到 cat-rule 后删除 cat-place
    await useStudioStore.getState().confirmDeleteWorldCategory('cat-place', {
      mode: 'migrate',
      targetCategoryId: 'cat-rule',
    });
    const afterCatDel = useStudioStore.getState().data!;
    expect(afterCatDel.world.categories.some((c) => c.id === 'cat-place')).toBe(false);
    expect(afterCatDel.world.entries.some((e) => e.id === 'w-lighthouse' && e.categoryId === 'cat-rule')).toBe(
      true,
    );

    // 删除人物 c-mother 应同步清理关联关系线
    const beforeEdges = afterCatDel.characters.graph.edges.length;
    expect(beforeEdges).toBe(2);
    await useStudioStore.getState().confirmDeleteCharacter('c-mother');
    const afterCharDel = useStudioStore.getState().data!;
    expect(afterCharDel.characters.items.some((c) => c.id === 'c-mother')).toBe(false);
    expect(
      afterCharDel.characters.graph.edges.some(
        (e) => e.from === 'c-mother' || e.to === 'c-mother',
      ),
    ).toBe(false);
    expect(afterCharDel.characters.graph.edges.length).toBe(1);

    // 编辑总纲触发防抖保存，再调用 flushAllPending 强刷盘落定
    useStudioStore.getState().updateMasterOutline('# 新总纲');
    expect(useStudioStore.getState().saveState).toBe('saving');
    const ok = await useStudioStore.getState().flushAllPending();
    expect(ok).toBe(true);
    expect(useStudioStore.getState().saveState).toBe('saved');
  });
});
