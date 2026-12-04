import { beforeEach, describe, expect, it, vi } from 'vitest';

import { useWorkbenchStore } from '@/stores/workbench';

/**
 * 专注模式与原生窗口标题栏的联动契约。
 *
 * 专注模式要求隐藏系统标题栏（`--`、`□`、`×` 三键），退出时必须无条件恢复，
 * 否则窗口将永久失去系统级关闭入口。此处锁定该行为，防止后续重构漏掉恢复分支。
 */
const setMainWindowDecorationsMock = vi.fn().mockResolvedValue(true);

vi.mock('@/services/ipc', async () => {
  const actual = await vi.importActual<typeof import('@/services/ipc')>('@/services/ipc');
  return {
    ...actual,
    setMainWindowDecorations: (...args: unknown[]) => setMainWindowDecorationsMock(...args),
    saveBookViewState: vi.fn().mockResolvedValue(undefined),
  };
});

describe('专注模式原生标题栏切换', () => {
  beforeEach(() => {
    setMainWindowDecorationsMock.mockClear();
    useWorkbenchStore.setState({ focusMode: false, layoutSnapshot: null });
  });

  it('进入专注模式隐藏标题栏，退出时恢复', async () => {
    useWorkbenchStore.getState().enterFocusMode();
    await Promise.resolve();

    expect(useWorkbenchStore.getState().focusMode).toBe(true);
    expect(setMainWindowDecorationsMock).toHaveBeenLastCalledWith(false);

    useWorkbenchStore.getState().exitFocusMode();
    await Promise.resolve();

    expect(useWorkbenchStore.getState().focusMode).toBe(false);
    expect(setMainWindowDecorationsMock).toHaveBeenLastCalledWith(true);
  });

  it('重复进入不重复下发隐藏指令', async () => {
    useWorkbenchStore.getState().enterFocusMode();
    useWorkbenchStore.getState().enterFocusMode();
    await Promise.resolve();

    expect(setMainWindowDecorationsMock).toHaveBeenCalledTimes(1);
  });

  it('未处于专注模式时退出不下发恢复指令', async () => {
    useWorkbenchStore.getState().exitFocusMode();
    await Promise.resolve();

    expect(setMainWindowDecorationsMock).not.toHaveBeenCalled();
  });

  it('F11 切换同样成对隐藏与恢复标题栏', async () => {
    useWorkbenchStore.getState().toggleFocusMode();
    await Promise.resolve();
    expect(setMainWindowDecorationsMock).toHaveBeenLastCalledWith(false);

    useWorkbenchStore.getState().toggleFocusMode();
    await Promise.resolve();
    expect(setMainWindowDecorationsMock).toHaveBeenLastCalledWith(true);
  });
});
