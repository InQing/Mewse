/**
 * LLM 模型档案与网络代理状态 Store（V3 阶段一）。
 *
 * - 仅持有来自 Rust `ai_config.json` 的脱敏视图 `LlmConfigView`（永不保存明文 API Key）；
 * - 供「AI 模型设置」弹窗、「设置」抽屉、「问问缪斯」面板与桌宠状态机共享。
 */

import { create } from 'zustand';

import {
  deleteLlmProfile as deleteLlmProfileIpc,
  getLlmConfig as getLlmConfigIpc,
  setDefaultLlmProfile as setDefaultLlmProfileIpc,
  testLlmConnection as testLlmConnectionIpc,
  updateLlmNetworkSettings as updateLlmNetworkSettingsIpc,
  upsertLlmProfile as upsertLlmProfileIpc,
} from '@/services/ipc';
import type {
  LlmConfigView,
  LlmNetworkSettingsInput,
  LlmProfileInput,
  LlmProfileView,
  LlmTestRequest,
  LlmTestResult,
} from '@/types/ipc';
import { describeError } from '@/types/ipc';

/** 稳定的空列表常量（禁止在 Zustand selector 内每次新建 `[]`）。 */
export const EMPTY_LLM_PROFILES: LlmProfileView[] = [];

interface LlmState {
  config: LlmConfigView | null;
  loaded: boolean;
  loading: boolean;
  saving: boolean;
  testing: boolean;
  lastTestResult: LlmTestResult | null;
  error: string | null;

  loadConfig: (force?: boolean) => Promise<LlmConfigView | null>;
  applyExternalConfig: (config: LlmConfigView) => void;
  upsertProfile: (input: LlmProfileInput) => Promise<LlmConfigView>;
  deleteProfile: (profileId: string) => Promise<LlmConfigView>;
  setDefaultProfile: (profileId: string) => Promise<LlmConfigView>;
  updateNetworkSettings: (input: LlmNetworkSettingsInput) => Promise<LlmConfigView>;
  testConnection: (request: LlmTestRequest) => Promise<LlmTestResult>;
  clearTestResult: () => void;
  clearError: () => void;
}

let loadInFlight: Promise<LlmConfigView | null> | null = null;

export const useLlmStore = create<LlmState>((set, get) => ({
  config: null,
  loaded: false,
  loading: false,
  saving: false,
  testing: false,
  lastTestResult: null,
  error: null,

  loadConfig: async (force = false) => {
    if (get().loaded && !force) return get().config;
    if (loadInFlight && !force) return loadInFlight;
    set({ loading: true, error: null });
    const promise = getLlmConfigIpc()
      .then((config) => {
        set({ config, loaded: true, loading: false, error: null });
        return config;
      })
      .catch((err) => {
        set({ loading: false, error: describeError(err) });
        return null;
      })
      .finally(() => {
        loadInFlight = null;
      });
    loadInFlight = promise;
    return promise;
  },

  applyExternalConfig: (config) => {
    set({ config, loaded: true, error: null });
  },

  upsertProfile: async (input) => {
    set({ saving: true, error: null });
    try {
      const config = await upsertLlmProfileIpc(input);
      set({ config, loaded: true, saving: false, error: null });
      return config;
    } catch (err) {
      const message = describeError(err);
      set({ saving: false, error: message });
      throw err;
    }
  },

  deleteProfile: async (profileId) => {
    set({ saving: true, error: null });
    try {
      const config = await deleteLlmProfileIpc(profileId);
      set({ config, loaded: true, saving: false, lastTestResult: null, error: null });
      return config;
    } catch (err) {
      const message = describeError(err);
      set({ saving: false, error: message });
      throw err;
    }
  },

  setDefaultProfile: async (profileId) => {
    set({ saving: true, error: null });
    try {
      const config = await setDefaultLlmProfileIpc(profileId);
      set({ config, loaded: true, saving: false, error: null });
      return config;
    } catch (err) {
      const message = describeError(err);
      set({ saving: false, error: message });
      throw err;
    }
  },

  updateNetworkSettings: async (input) => {
    set({ saving: true, error: null });
    try {
      const config = await updateLlmNetworkSettingsIpc(input);
      set({ config, loaded: true, saving: false, error: null });
      return config;
    } catch (err) {
      const message = describeError(err);
      set({ saving: false, error: message });
      throw err;
    }
  },

  testConnection: async (request) => {
    set({ testing: true, lastTestResult: null, error: null });
    try {
      const result = await testLlmConnectionIpc(request);
      set({ testing: false, lastTestResult: result });
      return result;
    } catch (err) {
      const message = describeError(err);
      const failed: LlmTestResult = {
        ok: false,
        latencyMs: 0,
        resolvedUrl: '',
        modelEcho: null,
        preview: null,
        errorKind: 'INVALID_CONFIG',
        errorMessage: message,
      };
      set({ testing: false, lastTestResult: failed, error: message });
      return failed;
    }
  },

  clearTestResult: () => set({ lastTestResult: null }),
  clearError: () => set({ error: null }),
}));
