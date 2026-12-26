import { beforeEach, describe, expect, it, vi } from 'vitest';

import * as ipc from '@/services/ipc';
import { useAssistantStore } from '@/stores/assistant';
import { useLlmStore } from '@/stores/llm';
import { DEFAULT_MUSE_PREFS, useMuseStore } from '@/stores/muse';

vi.mock('@/services/ipc', async () => {
  const actual = await vi.importActual<typeof import('@/services/ipc')>('@/services/ipc');
  return {
    ...actual,
    llmStartStream: vi.fn(),
    llmCancelStream: vi.fn(),
    updateMusePrefs: vi.fn().mockResolvedValue({}),
    updateAssistantPrefs: vi.fn().mockResolvedValue({}),
  };
});

describe('useMuseStore', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useLlmStore.setState({
      config: {
        schemaVersion: 1,
        defaultProfileId: 'prof-ds',
        profiles: [
          {
            id: 'prof-ds',
            name: 'DeepSeek',
            protocol: 'openai_chat',
            baseUrl: 'https://api.deepseek.com',
            useExactEndpoint: false,
            model: 'deepseek-chat',
            hasApiKey: true,
            apiKeyMasked: 'sk-****1234',
            customHeaders: [],
            temperature: 0.7,
            maxTokens: null,
            updatedAt: 1,
          },
        ],
        proxyMode: 'system',
        proxyUrl: null,
        timeoutSecs: 120,
      },
      loaded: true,
    });
    useMuseStore.setState({
      isStandaloneWindow: false,
      prefs: { ...DEFAULT_MUSE_PREFS },
      messages: [],
      activeRequestId: null,
      activeProfileId: null,
      isStreaming: false,
      lastOutcome: null,
      selectedProfileId: null,
    });
  });

  it('claims the single main docked slot exclusively against assistant panel', async () => {
    useAssistantStore.setState((s) => ({
      prefs: { ...s.prefs, open: true, mode: 'docked' },
    }));
    await useMuseStore.getState().setOpen(true, false);
    expect(useMuseStore.getState().prefs.open).toBe(true);
    expect(useAssistantStore.getState().prefs.open).toBe(false);
  });

  it('aggregates thinking, text, usage and done events during streaming', async () => {
    vi.mocked(ipc.llmStartStream).mockResolvedValueOnce({
      requestId: 'req-001',
      profileId: 'prof-ds',
    });

    await useMuseStore.getState().sendMessage('帮我起一个雨夜书店标题');
    expect(useMuseStore.getState().isStreaming).toBe(true);
    expect(useMuseStore.getState().messages).toHaveLength(2);

    const store = useMuseStore.getState();
    store.handleStreamEnvelope({
      requestId: 'req-001',
      profileId: 'prof-ds',
      event: { type: 'thinkingDelta', text: '结合雨夜与书店意象' },
    });
    store.handleStreamEnvelope({
      requestId: 'req-001',
      profileId: 'prof-ds',
      event: { type: 'textDelta', text: '《雨声落满旧书脊》' },
    });
    store.handleStreamEnvelope({
      requestId: 'req-001',
      profileId: 'prof-ds',
      event: {
        type: 'usage',
        usage: { promptTokens: 12, completionTokens: 8, totalTokens: 20, reasoningTokens: 4 },
      },
    });
    store.handleStreamEnvelope({
      requestId: 'req-001',
      profileId: 'prof-ds',
      event: { type: 'done', finishReason: 'stop' },
    });

    const after = useMuseStore.getState();
    expect(after.isStreaming).toBe(false);
    expect(after.activeRequestId).toBeNull();
    expect(after.lastOutcome?.kind).toBe('done');
    expect(after.messages[1]?.thinking).toBe('结合雨夜与书店意象');
    expect(after.messages[1]?.content).toBe('《雨声落满旧书脊》');
    expect(after.messages[1]?.usage?.totalTokens).toBe(20);
    expect(after.messages[1]?.status).toBe('done');
  });

  it('cancels active stream, supports retry, and mirrors remote streams', async () => {
    vi.mocked(ipc.llmStartStream).mockResolvedValueOnce({
      requestId: 'req-stop',
      profileId: 'prof-ds',
    });
    vi.mocked(ipc.llmCancelStream).mockResolvedValueOnce(true);

    await useMuseStore.getState().sendMessage('写一段开场');
    await useMuseStore.getState().stopGeneration();

    expect(ipc.llmCancelStream).toHaveBeenCalledWith('req-stop');
    expect(useMuseStore.getState().isStreaming).toBe(false);
    expect(useMuseStore.getState().messages[1]?.status).toBe('cancelled');
    expect(useMuseStore.getState().lastOutcome?.kind).toBe('cancelled');

    // 重试自动替换上一轮提问与回复
    vi.mocked(ipc.llmStartStream).mockResolvedValueOnce({
      requestId: 'req-retry',
      profileId: 'prof-ds',
    });
    await useMuseStore.getState().retryLastMessage();
    expect(useMuseStore.getState().messages).toHaveLength(2);
    expect(useMuseStore.getState().activeRequestId).toBe('req-retry');

    useMuseStore.getState().handleStreamEnvelope({
      requestId: 'req-retry',
      profileId: 'prof-ds',
      event: { type: 'error', kind: 'RATE_LIMITED', status: 429, message: '限流', retryable: true },
    });
    expect(useMuseStore.getState().messages[1]?.status).toBe('error');
    expect(useMuseStore.getState().lastOutcome?.kind).toBe('error');

    // 跨窗远端流也同步驱动 isStreaming 与 lastOutcome
    useMuseStore.getState().handleStreamEnvelope({
      requestId: 'req-remote-window',
      profileId: 'prof-ds',
      event: { type: 'textDelta', text: 'Hi' },
    });
    expect(useMuseStore.getState().isStreaming).toBe(true);
    useMuseStore.getState().handleStreamEnvelope({
      requestId: 'req-remote-window',
      profileId: 'prof-ds',
      event: { type: 'done', finishReason: 'stop' },
    });
    expect(useMuseStore.getState().isStreaming).toBe(false);
    expect(useMuseStore.getState().lastOutcome?.kind).toBe('done');
  });
});
