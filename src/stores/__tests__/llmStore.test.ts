import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as ipc from '@/services/ipc';
import { useLlmStore } from '@/stores/llm';
import type { LlmConfigView, LlmTestResult } from '@/types/ipc';

vi.mock('@/services/ipc', async () => {
  const actual = await vi.importActual<typeof import('@/services/ipc')>('@/services/ipc');
  return {
    ...actual,
    getLlmConfig: vi.fn(),
    upsertLlmProfile: vi.fn(),
    deleteLlmProfile: vi.fn(),
    setDefaultLlmProfile: vi.fn(),
    updateLlmNetworkSettings: vi.fn(),
    testLlmConnection: vi.fn(),
  };
});

const SAMPLE_VIEW: LlmConfigView = {
  schemaVersion: 1,
  defaultProfileId: 'prof-1',
  profiles: [
    {
      id: 'prof-1',
      name: 'DeepSeek',
      protocol: 'openai_chat',
      baseUrl: 'https://api.deepseek.com',
      useExactEndpoint: false,
      model: 'deepseek-chat',
      hasApiKey: true,
      apiKeyMasked: 'sk-****9f3a',
      customHeaders: [],
      temperature: 0.7,
      maxTokens: 4096,
      updatedAt: 1000,
    },
  ],
  proxyMode: 'system',
  proxyUrl: null,
  timeoutSecs: 120,
};

describe('useLlmStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLlmStore.setState({
      config: null,
      loaded: false,
      loading: false,
      saving: false,
      testing: false,
      lastTestResult: null,
      error: null,
    });
  });

  it('loads masked config and supports upsert/delete/default transitions', async () => {
    vi.mocked(ipc.getLlmConfig).mockResolvedValueOnce(SAMPLE_VIEW);
    const loaded = await useLlmStore.getState().loadConfig();
    expect(loaded).toEqual(SAMPLE_VIEW);
    expect(useLlmStore.getState().loaded).toBe(true);

    const first = SAMPLE_VIEW.profiles[0]!;
    const updatedView: LlmConfigView = {
      ...SAMPLE_VIEW,
      defaultProfileId: 'prof-2',
      profiles: [
        ...SAMPLE_VIEW.profiles,
        {
          ...first,
          id: 'prof-2',
          name: 'Claude',
          protocol: 'anthropic_messages',
          model: 'claude-sonnet-4',
        },
      ],
    };
    vi.mocked(ipc.upsertLlmProfile).mockResolvedValueOnce(updatedView);
    await useLlmStore.getState().upsertProfile({
      name: 'Claude',
      protocol: 'anthropic_messages',
      baseUrl: 'https://api.anthropic.com',
      model: 'claude-sonnet-4',
      apiKey: 'sk-ant-1234567890',
    });
    expect(useLlmStore.getState().config?.profiles).toHaveLength(2);

    vi.mocked(ipc.setDefaultLlmProfile).mockResolvedValueOnce({
      ...updatedView,
      defaultProfileId: 'prof-1',
    });
    await useLlmStore.getState().setDefaultProfile('prof-1');
    expect(useLlmStore.getState().config?.defaultProfileId).toBe('prof-1');

    vi.mocked(ipc.deleteLlmProfile).mockResolvedValueOnce(SAMPLE_VIEW);
    await useLlmStore.getState().deleteProfile('prof-2');
    expect(useLlmStore.getState().config?.profiles).toHaveLength(1);
    expect(useLlmStore.getState().lastTestResult).toBeNull();
  });

  it('captures connection test result and network settings errors', async () => {
    const okResult: LlmTestResult = {
      ok: true,
      latencyMs: 145,
      resolvedUrl: 'https://api.deepseek.com/v1/chat/completions',
      modelEcho: 'deepseek-chat',
      preview: 'hi',
      errorKind: null,
      errorMessage: null,
    };
    vi.mocked(ipc.testLlmConnection).mockResolvedValueOnce(okResult);
    const res = await useLlmStore.getState().testConnection({ profileId: 'prof-1' });
    expect(res.ok).toBe(true);
    expect(useLlmStore.getState().lastTestResult?.latencyMs).toBe(145);

    vi.mocked(ipc.updateLlmNetworkSettings).mockRejectedValueOnce({
      code: 'LLM',
      detail: { message: '手动代理地址不能为空' },
    });
    await expect(
      useLlmStore.getState().updateNetworkSettings({
        proxyMode: 'manual',
        proxyUrl: '',
        timeoutSecs: 60,
      }),
    ).rejects.toBeTruthy();
    expect(useLlmStore.getState().error).toBe('手动代理地址不能为空');
  });
});
