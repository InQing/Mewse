import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronRight,
  Eye,
  EyeOff,
  Globe,
  Loader2,
  Plus,
  Star,
  Trash2,
  Wifi,
  X,
} from 'lucide-react';
import { useEffect, useState } from 'react';

import { LlmModelPicker } from '@/components/modals/llm-model-picker';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { FieldLabel, Input } from '@/components/ui/input';
import {
  Modal,
  ModalContent,
  ModalFooter,
  ModalHeader,
  ModalTitle,
} from '@/components/ui/modal';
import { Switch } from '@/components/ui/segmented';
import { cn } from '@/lib/utils';
import { toast } from '@/stores';
import { EMPTY_LLM_PROFILES, useLlmStore } from '@/stores/llm';
import type {
  LlmHeader,
  LlmProfileInput,
  LlmProfileView,
  LlmProtocol,
  LlmProxyMode,
} from '@/types/ipc';
import { describeError } from '@/types/ipc';

type NavView = { kind: 'profile'; id: string | 'new' } | { kind: 'network' };

const PROTOCOL_LABELS: Record<LlmProtocol, string> = {
  openai_chat: 'OpenAI Chat',
  openai_responses: 'OpenAI Responses',
  anthropic_messages: 'Anthropic Messages',
};

const PROTOCOL_SHORT: Record<LlmProtocol, string> = {
  openai_chat: 'Chat',
  openai_responses: 'Resp',
  anthropic_messages: 'Claude',
};

const PROXY_LABELS: Record<LlmProxyMode, string> = {
  system: '跟随系统',
  direct: '直连',
  manual: '手动代理',
};

interface ProviderPreset {
  id: string;
  label: string;
  name: string;
  protocol: LlmProtocol;
  baseUrl: string;
  model: string;
}

const PROVIDER_PRESETS: ProviderPreset[] = [
  {
    id: 'openai',
    label: 'OpenAI',
    name: 'OpenAI',
    protocol: 'openai_chat',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-4o-mini',
  },
  {
    id: 'deepseek',
    label: 'DeepSeek',
    name: 'DeepSeek',
    protocol: 'openai_chat',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-chat',
  },
  {
    id: 'anthropic',
    label: 'Anthropic',
    name: 'Claude',
    protocol: 'anthropic_messages',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-20250514',
  },
  {
    id: 'ollama',
    label: 'Ollama',
    name: 'Ollama 本地',
    protocol: 'openai_chat',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
  },
  {
    id: 'custom',
    label: 'custom',
    name: 'custom',
    protocol: 'openai_chat',
    baseUrl: 'https://',
    model: '',
  },
];

interface DraftForm {
  name: string;
  protocol: LlmProtocol;
  baseUrl: string;
  useExactEndpoint: boolean;
  model: string;
  apiKey: string;
  clearApiKey: boolean;
  temperature: string;
  maxTokens: string;
  customHeaders: LlmHeader[];
}

function emptyDraft(): DraftForm {
  return {
    name: '',
    protocol: 'openai_chat',
    baseUrl: '',
    useExactEndpoint: false,
    model: '',
    apiKey: '',
    clearApiKey: false,
    temperature: '',
    maxTokens: '',
    customHeaders: [],
  };
}

function profileToDraft(p: LlmProfileView): DraftForm {
  return {
    name: p.name,
    protocol: p.protocol,
    baseUrl: p.baseUrl,
    useExactEndpoint: p.useExactEndpoint,
    model: p.model,
    apiKey: '',
    clearApiKey: false,
    temperature: p.temperature !== null ? String(p.temperature) : '',
    maxTokens: p.maxTokens !== null ? String(p.maxTokens) : '',
    customHeaders: p.customHeaders.map((h) => ({ ...h })),
  };
}

/**
 * 「AI 模型设置」双栏配置弹窗（V3 阶段一）。
 *
 * - 左栏：模型档案列表（选中项内含删除按钮）+ `+ 新建` + 「网络与代理」入口；
 * - 右栏：新建态展示供应商预设芯片，编辑态聚焦当前档案字段、折叠高级参数区、就地测试反馈与删除确认；
 * - 严格遵守简洁设计红线：无冗余解释性小字、全部下拉采用 Radix `DropdownMenu (z-[60])`、
 *   全色值引用 `tokens.css` 变量适配 6 套护眼主题。
 */
export function LlmSettingsModal({ onClose }: { onClose: () => void }) {
  const config = useLlmStore((s) => s.config);
  const profiles = useLlmStore((s) => s.config?.profiles ?? EMPTY_LLM_PROFILES);
  const loaded = useLlmStore((s) => s.loaded);
  const saving = useLlmStore((s) => s.saving);
  const testing = useLlmStore((s) => s.testing);
  const lastTestResult = useLlmStore((s) => s.lastTestResult);
  const loadConfig = useLlmStore((s) => s.loadConfig);
  const upsertProfile = useLlmStore((s) => s.upsertProfile);
  const deleteProfile = useLlmStore((s) => s.deleteProfile);
  const setDefaultProfile = useLlmStore((s) => s.setDefaultProfile);
  const updateNetworkSettings = useLlmStore((s) => s.updateNetworkSettings);
  const testConnection = useLlmStore((s) => s.testConnection);
  const clearTestResult = useLlmStore((s) => s.clearTestResult);

  const [nav, setNav] = useState<NavView>(() => {
    const def = config?.defaultProfileId ?? config?.profiles[0]?.id;
    return def ? { kind: 'profile', id: def } : { kind: 'profile', id: 'new' };
  });
  const [draft, setDraft] = useState<DraftForm>(() => {
    const defId = config?.defaultProfileId ?? config?.profiles[0]?.id;
    const found = config?.profiles.find((p) => p.id === defId);
    return found ? profileToDraft(found) : emptyDraft();
  });
  const [showKey, setShowKey] = useState(false);
  const [advancedOpen, setAdvancedOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [selectedPresetId, setSelectedPresetId] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const [proxyMode, setProxyMode] = useState<LlmProxyMode>(config?.proxyMode ?? 'system');
  const [proxyUrl, setProxyUrl] = useState<string>(config?.proxyUrl ?? '');
  const [timeoutSecs, setTimeoutSecs] = useState<string>(String(config?.timeoutSecs ?? 120));
  const [networkError, setNetworkError] = useState<string | null>(null);

  useEffect(() => {
    clearTestResult();
    if (!loaded) {
      void loadConfig().then((cfg) => {
        if (!cfg) return;
        setProxyMode(cfg.proxyMode);
        setProxyUrl(cfg.proxyUrl ?? '');
        setTimeoutSecs(String(cfg.timeoutSecs));
        const defId = cfg.defaultProfileId ?? cfg.profiles[0]?.id;
        const target = cfg.profiles.find((p) => p.id === defId);
        if (target) {
          setNav({ kind: 'profile', id: target.id });
          setDraft(profileToDraft(target));
        } else {
          setNav({ kind: 'profile', id: 'new' });
          setDraft(emptyDraft());
        }
      });
    }
  }, [clearTestResult, loadConfig, loaded]);

  const activeProfile =
    nav.kind === 'profile' && nav.id !== 'new'
      ? profiles.find((p) => p.id === nav.id) ?? null
      : null;

  const isDefault = Boolean(activeProfile && config?.defaultProfileId === activeProfile.id);

  const selectProfile = (id: string) => {
    const found = profiles.find((p) => p.id === id);
    if (!found) return;
    setNav({ kind: 'profile', id });
    setDraft(profileToDraft(found));
    setSelectedPresetId(null);
    setShowKey(false);
    setConfirmDelete(false);
    setFormError(null);
    clearTestResult();
  };

  const startNewProfile = () => {
    setNav({ kind: 'profile', id: 'new' });
    setDraft(emptyDraft());
    setSelectedPresetId(null);
    setShowKey(false);
    setConfirmDelete(false);
    setFormError(null);
    clearTestResult();
  };

  const openNetworkView = () => {
    setNav({ kind: 'network' });
    setProxyMode(config?.proxyMode ?? 'system');
    setProxyUrl(config?.proxyUrl ?? '');
    setTimeoutSecs(String(config?.timeoutSecs ?? 120));
    setNetworkError(null);
    clearTestResult();
  };

  const applyPreset = (preset: ProviderPreset) => {
    setSelectedPresetId(preset.id);
    setDraft((prev) => {
      const trimmedName = prev.name.trim();
      const isPresetName = PROVIDER_PRESETS.some((p) => p.name === trimmedName);
      return {
        ...prev,
        name: !trimmedName || isPresetName ? preset.name : prev.name,
        protocol: preset.protocol,
        baseUrl: preset.baseUrl,
        useExactEndpoint: false,
        model: preset.model || prev.model,
      };
    });
    setFormError(null);
    clearTestResult();
  };

  const buildPayload = (): LlmProfileInput | null => {
    const name = draft.name.trim();
    const baseUrl = draft.baseUrl.trim();
    const model = draft.model.trim();
    if (!name) {
      setFormError('请填写档案名称');
      return null;
    }
    if (!baseUrl) {
      setFormError('请填写接口地址（Base URL）');
      return null;
    }
    if (!model) {
      setFormError('请选择或输入模型 ID');
      return null;
    }

    let temperature: number | null = null;
    if (draft.temperature.trim()) {
      const parsed = Number(draft.temperature.trim());
      if (!Number.isFinite(parsed) || parsed < 0 || parsed > 2) {
        setFormError('Temperature 须在 0–2 之间');
        return null;
      }
      temperature = parsed;
    }

    let maxTokens: number | null = null;
    if (draft.maxTokens.trim()) {
      const parsed = Number(draft.maxTokens.trim());
      if (!Number.isFinite(parsed) || parsed < 1 || parsed > 200_000) {
        setFormError('最大输出 Token 须在 1–200000 之间');
        return null;
      }
      maxTokens = Math.round(parsed);
    }

    setFormError(null);
    return {
      id: activeProfile?.id ?? null,
      name,
      protocol: draft.protocol,
      baseUrl,
      useExactEndpoint: draft.useExactEndpoint,
      model,
      apiKey: draft.apiKey.trim() ? draft.apiKey.trim() : null,
      clearApiKey: draft.clearApiKey,
      customHeaders: draft.customHeaders
        .filter((h) => h.name.trim().length > 0)
        .map((h) => ({ name: h.name.trim(), value: h.value.trim() })),
      temperature,
      maxTokens,
    };
  };

  const handleSaveProfile = async () => {
    const payload = buildPayload();
    if (!payload) return;
    try {
      const nextCfg = await upsertProfile(payload);
      const targetId =
        activeProfile?.id ??
        nextCfg.profiles[nextCfg.profiles.length - 1]?.id ??
        nextCfg.defaultProfileId;
      const saved = nextCfg.profiles.find((p) => p.id === targetId);
      if (saved) {
        setNav({ kind: 'profile', id: saved.id });
        setDraft(profileToDraft(saved));
        setSelectedPresetId(null);
      }
      toast('已保存模型档案', 'success');
    } catch (err) {
      setFormError(describeError(err));
    }
  };

  const handleTestConnection = async () => {
    const payload = buildPayload();
    if (!payload) return;
    await testConnection({
      profileId: activeProfile?.id ?? null,
      draft: payload,
    });
  };

  const handleSetDefault = async () => {
    if (!activeProfile) return;
    try {
      await setDefaultProfile(activeProfile.id);
      toast(`已将「${activeProfile.name}」设为默认模型`, 'success');
    } catch (err) {
      setFormError(describeError(err));
    }
  };

  const handleDeleteProfile = async () => {
    if (!activeProfile) return;
    try {
      const deletedName = activeProfile.name;
      const nextCfg = await deleteProfile(activeProfile.id);
      setConfirmDelete(false);
      const nextTarget =
        nextCfg.profiles.find((p) => p.id === nextCfg.defaultProfileId) ??
        nextCfg.profiles[0];
      if (nextTarget) {
        setNav({ kind: 'profile', id: nextTarget.id });
        setDraft(profileToDraft(nextTarget));
      } else {
        setNav({ kind: 'profile', id: 'new' });
        setDraft(emptyDraft());
      }
      toast(`已删除模型档案「${deletedName}」`, 'success');
    } catch (err) {
      setConfirmDelete(false);
      setFormError(describeError(err));
    }
  };

  const handleSaveNetwork = async () => {
    const parsedTimeout = Number(timeoutSecs.trim());
    if (!Number.isFinite(parsedTimeout) || parsedTimeout < 15 || parsedTimeout > 300) {
      setNetworkError('超时时间须在 15–300 秒之间');
      return;
    }
    if (proxyMode === 'manual' && !proxyUrl.trim()) {
      setNetworkError('请输入代理地址');
      return;
    }
    setNetworkError(null);
    try {
      await updateNetworkSettings({
        proxyMode,
        proxyUrl: proxyUrl.trim() || null,
        timeoutSecs: Math.round(parsedTimeout),
      });
      toast('已保存网络与代理设置', 'success');
    } catch (err) {
      setNetworkError(describeError(err));
    }
  };

  const updateHeaderRow = (index: number, patch: Partial<LlmHeader>) => {
    setDraft((prev) => ({
      ...prev,
      customHeaders: prev.customHeaders.map((row, idx) =>
        idx === index ? { ...row, ...patch } : row,
      ),
    }));
  };

  const removeHeaderRow = (index: number) => {
    setDraft((prev) => ({
      ...prev,
      customHeaders: prev.customHeaders.filter((_, idx) => idx !== index),
    }));
  };

  return (
    <>
      <Modal open onOpenChange={(open) => !open && onClose()}>
      <ModalContent
        size="lg"
        onOpenAutoFocus={(e) => {
          e.preventDefault();
          document.getElementById('llm-name')?.focus();
        }}
        className="flex h-[min(640px,calc(100dvh-56px))] max-w-[820px] flex-col overflow-hidden bg-[var(--bg)] p-0"
      >
        <ModalHeader className="mewse-apple-topbar m-0 flex h-[52px] shrink-0 items-center justify-between px-5 pr-12">
          <ModalTitle className="text-[16.5px]">AI 模型设置</ModalTitle>
        </ModalHeader>

        <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
          {/* 左栏：档案列表 + 网络代理 */}
          <aside className="mewse-apple-sidebar flex shrink-0 flex-col border-b border-[var(--hairline)] sm:w-[224px] sm:border-b-0">
            <div className="flex items-center justify-between px-3.5 pb-2 pt-3">
              <span className="text-[11.5px] font-medium tracking-wide text-[var(--muted)]">
                模型档案
              </span>
              <button
                type="button"
                onClick={startNewProfile}
                className="flex items-center gap-1 rounded-[7px] px-2 py-1 text-[12px] font-medium text-[var(--p-action)] transition-colors hover:bg-[var(--surface-ctrl)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-action)]"
              >
                <Plus className="size-3.5" aria-hidden />
                新建
              </button>
            </div>

            <div className="flex min-h-0 flex-1 flex-row gap-1 overflow-x-auto px-2.5 pb-2.5 sm:flex-col sm:overflow-y-auto sm:overflow-x-hidden">
              {profiles.length === 0 ? (
                <button
                  type="button"
                  onClick={startNewProfile}
                  className={cn(
                    'flex w-full items-center gap-2 rounded-[8px] border border-dashed border-[var(--line-strong)] px-3 py-2 text-left text-[12.5px] text-[var(--muted)] transition-colors hover:bg-[var(--surface-ctrl)] hover:text-[var(--ink)]',
                    nav.kind === 'profile' && nav.id === 'new' && 'border-[var(--p-action)] bg-[var(--card)] text-[var(--ink)]',
                  )}
                >
                  <Plus className="size-3.5 shrink-0" aria-hidden />
                  <span>添加第一个模型</span>
                </button>
              ) : null}

              {profiles.map((p) => {
                const selected = nav.kind === 'profile' && nav.id === p.id;
                const def = config?.defaultProfileId === p.id;
                return (
                  <div
                    key={p.id}
                    data-active={selected}
                    className="mewse-apple-list-item flex w-auto shrink-0 items-center gap-1.5 px-2.5 py-2 sm:w-full"
                  >
                    <button
                      type="button"
                      onClick={() => selectProfile(p.id)}
                      className="flex min-w-0 flex-1 flex-col gap-0.5 text-left focus-visible:outline-none"
                    >
                      <span className="flex items-center gap-1.5 text-[13px] font-medium">
                        <span className="truncate">{p.name}</span>
                        {def ? (
                          <span className="shrink-0 rounded-[5px] bg-[var(--tag-bg)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--tag-ink)]">
                            默认
                          </span>
                        ) : null}
                      </span>
                      <span className="flex items-center gap-1.5 text-[11px] text-[var(--muted)]">
                        <span className="shrink-0 rounded-[4px] bg-[var(--surface-ctrl)] px-1 text-[10px]">
                          {PROTOCOL_SHORT[p.protocol]}
                        </span>
                        <span className="truncate font-mono">{p.model}</span>
                      </span>
                    </button>
                    {selected ? (
                      <button
                        type="button"
                        disabled={saving}
                        aria-label={`删除档案 ${p.name}`}
                        title="删除档案"
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDelete(true);
                        }}
                        className="flex size-7 shrink-0 items-center justify-center rounded-[6px] text-[var(--muted)] transition-colors hover:bg-[var(--hover)] hover:text-[var(--danger)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-action)] disabled:opacity-40"
                      >
                        <Trash2 className="size-3.5" aria-hidden />
                      </button>
                    ) : null}
                  </div>
                );
              })}

              {nav.kind === 'profile' && nav.id === 'new' && profiles.length > 0 ? (
                <div
                  data-active="true"
                  className="mewse-apple-list-item px-3 py-2 text-[12.5px] font-medium text-[var(--ink)]"
                >
                  新模型档案
                </div>
              ) : null}
            </div>

            <div className="border-t border-[var(--hairline)] p-2.5">
              <button
                type="button"
                data-active={nav.kind === 'network'}
                onClick={openNetworkView}
                className={cn(
                  'mewse-apple-list-item flex w-full items-center gap-2 px-3 py-2 text-[12.5px]',
                  nav.kind === 'network' ? 'font-medium text-[var(--ink)]' : 'text-[var(--muted)]',
                )}
              >
                <Globe className="size-3.5 shrink-0" aria-hidden />
                <span>网络与代理</span>
              </button>
            </div>
          </aside>

          {/* 右栏：档案表单 或 网络设置 */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-[var(--bg)]">
            {nav.kind === 'network' ? (
              <>
                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
                  <div className="mewse-apple-card space-y-4 p-4">
                    <div>
                      <FieldLabel>代理模式</FieldLabel>
                      <DropdownMenu>
                        <DropdownMenuTrigger asChild>
                          <button
                            type="button"
                            className="mewse-apple-search flex h-9 w-full items-center justify-between px-3 text-[13px] text-[var(--ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-action)]"
                          >
                            <span>{PROXY_LABELS[proxyMode]}</span>
                            <ChevronDown className="size-4 text-[var(--muted)]" aria-hidden />
                          </button>
                        </DropdownMenuTrigger>
                        <DropdownMenuContent className="z-[60] w-[220px]" align="start">
                          {(['system', 'direct', 'manual'] as LlmProxyMode[]).map((mode) => (
                            <DropdownMenuRadioItem
                              key={mode}
                              value={mode}
                              checked={proxyMode === mode}
                              onSelect={() => {
                                setProxyMode(mode);
                                setNetworkError(null);
                              }}
                            >
                              {PROXY_LABELS[mode]}
                            </DropdownMenuRadioItem>
                          ))}
                        </DropdownMenuContent>
                      </DropdownMenu>
                    </div>

                    {proxyMode === 'manual' ? (
                      <div>
                        <FieldLabel htmlFor="llm-proxy-url">代理地址</FieldLabel>
                        <Input
                          id="llm-proxy-url"
                          value={proxyUrl}
                          placeholder="http://127.0.0.1:7890"
                          className="font-mono text-[12.5px]"
                          onChange={(e) => {
                            setProxyUrl(e.target.value);
                            setNetworkError(null);
                          }}
                        />
                      </div>
                    ) : null}

                    <div>
                      <FieldLabel htmlFor="llm-timeout">超时时间（秒）</FieldLabel>
                      <Input
                        id="llm-timeout"
                        type="number"
                        min={15}
                        max={300}
                        value={timeoutSecs}
                        placeholder="120"
                        onChange={(e) => {
                          setTimeoutSecs(e.target.value);
                          setNetworkError(null);
                        }}
                      />
                    </div>
                  </div>

                  {networkError ? <InlineError message={networkError} /> : null}
                </div>

                <footer className="flex shrink-0 items-center justify-end gap-2 border-t border-[var(--hairline)] bg-[var(--topbar)] px-5 py-3">
                  <Button variant="secondary" size="sm" onClick={onClose}>
                    关闭
                  </Button>
                  <Button
                    variant="primary"
                    size="sm"
                    disabled={saving}
                    onClick={() => void handleSaveNetwork()}
                  >
                    {saving ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                    保存网络设置
                  </Button>
                </footer>
              </>
            ) : (
              <>
                <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-5">
                  {/* 仅在新建模型档案时展示常用供应商快捷预设 */}
                  {!activeProfile ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {PROVIDER_PRESETS.map((preset) => {
                        const presetActive = selectedPresetId === preset.id;
                        return (
                          <button
                            key={preset.id}
                            type="button"
                            aria-pressed={presetActive}
                            onClick={() => applyPreset(preset)}
                            className={cn(
                              'mewse-apple-chip px-2.5 py-1 text-[11.5px]',
                              presetActive
                                ? 'bg-[var(--active)] text-[var(--p-action)] shadow-[0_0_0_1px_var(--p-action)]'
                                : 'bg-[var(--card)] text-[var(--ink)] shadow-[0_0_0_0.5px_var(--card-ring)] hover:text-[var(--p-action)]',
                            )}
                          >
                            {preset.label}
                          </button>
                        );
                      })}
                    </div>
                  ) : null}

                  <div className="mewse-apple-card space-y-3.5 p-4">
                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                      <div>
                        <FieldLabel htmlFor="llm-name">显示名称</FieldLabel>
                        <Input
                          id="llm-name"
                          value={draft.name}
                          placeholder="如 DeepSeek"
                          onChange={(e) => {
                            setDraft((prev) => ({ ...prev, name: e.target.value }));
                            setFormError(null);
                          }}
                        />
                      </div>

                      <div>
                        <FieldLabel>接口协议</FieldLabel>
                        <DropdownMenu>
                          <DropdownMenuTrigger asChild>
                            <button
                              type="button"
                              className="mewse-apple-search flex h-9 w-full items-center justify-between px-3 text-[13px] text-[var(--ink)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--p-action)]"
                            >
                              <span>{PROTOCOL_LABELS[draft.protocol]}</span>
                              <ChevronDown className="size-4 text-[var(--muted)]" aria-hidden />
                            </button>
                          </DropdownMenuTrigger>
                          <DropdownMenuContent className="z-[60] w-[220px]" align="start">
                            {(
                              ['openai_chat', 'openai_responses', 'anthropic_messages'] as LlmProtocol[]
                            ).map((proto) => (
                              <DropdownMenuRadioItem
                                key={proto}
                                value={proto}
                                checked={draft.protocol === proto}
                                onSelect={() => {
                                  setDraft((prev) => ({ ...prev, protocol: proto }));
                                  clearTestResult();
                                }}
                              >
                                {PROTOCOL_LABELS[proto]}
                              </DropdownMenuRadioItem>
                            ))}
                          </DropdownMenuContent>
                        </DropdownMenu>
                      </div>
                    </div>

                    <div>
                      <FieldLabel htmlFor="llm-base-url">接口地址（Base URL）</FieldLabel>
                      <Input
                        id="llm-base-url"
                        value={draft.baseUrl}
                        placeholder="https://api.deepseek.com"
                        className="font-mono text-[12.5px]"
                        onChange={(e) => {
                          setDraft((prev) => ({ ...prev, baseUrl: e.target.value }));
                          setFormError(null);
                          clearTestResult();
                        }}
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-3.5 sm:grid-cols-2">
                      <div>
                        <FieldLabel htmlFor="llm-model">模型</FieldLabel>
                        <LlmModelPicker
                          id="llm-model"
                          profileId={activeProfile?.id ?? null}
                          protocol={draft.protocol}
                          baseUrl={draft.baseUrl}
                          useExactEndpoint={draft.useExactEndpoint}
                          apiKey={draft.apiKey}
                          clearApiKey={draft.clearApiKey}
                          customHeaders={draft.customHeaders}
                          value={draft.model}
                          onChange={(nextModel) => {
                            setDraft((prev) => ({ ...prev, model: nextModel }));
                            setFormError(null);
                            clearTestResult();
                          }}
                        />
                      </div>

                      <div>
                        <div className="mb-1 flex items-center justify-between">
                          <FieldLabel htmlFor="llm-api-key" className="mb-0">
                            API Key
                          </FieldLabel>
                          {activeProfile?.hasApiKey && !draft.clearApiKey ? (
                            <button
                              type="button"
                              onClick={() =>
                                setDraft((prev) => ({ ...prev, apiKey: '', clearApiKey: true }))
                              }
                              className="text-[11px] text-[var(--danger)] hover:underline"
                            >
                              清除密钥
                            </button>
                          ) : null}
                        </div>
                        <div className="relative">
                          <Input
                            id="llm-api-key"
                            type={showKey ? 'text' : 'password'}
                            value={draft.apiKey}
                            autoComplete="off"
                            placeholder={
                              activeProfile?.hasApiKey && !draft.clearApiKey
                                ? `已保存 ${activeProfile.apiKeyMasked}`
                                : draft.clearApiKey
                                  ? '已标记清除'
                                  : '本地免密可留空'
                            }
                            className="pr-9 font-mono text-[12.5px]"
                            onChange={(e) => {
                              setDraft((prev) => ({
                                ...prev,
                                apiKey: e.target.value,
                                clearApiKey: e.target.value.trim().length > 0 ? false : prev.clearApiKey,
                              }));
                              clearTestResult();
                            }}
                          />
                          <button
                            type="button"
                            onClick={() => setShowKey((v) => !v)}
                            aria-label={showKey ? '隐藏密钥' : '显示密钥'}
                            className="mewse-apple-icon-btn absolute right-1.5 top-1/2 -translate-y-1/2 p-1"
                          >
                            {showKey ? (
                              <EyeOff className="size-3.5" aria-hidden />
                            ) : (
                              <Eye className="size-3.5" aria-hidden />
                            )}
                          </button>
                        </div>
                      </div>
                    </div>
                  </div>

                  {/* 折叠高级参数区 */}
                  <div className="mewse-apple-card overflow-hidden">
                    <button
                      type="button"
                      onClick={() => setAdvancedOpen((v) => !v)}
                      className="flex w-full items-center justify-between px-4 py-3 text-[12.5px] font-medium text-[var(--ink)] transition-colors hover:bg-[var(--surface-ctrl)]"
                    >
                      <span>高级参数</span>
                      {advancedOpen ? (
                        <ChevronDown className="size-4 text-[var(--muted)]" aria-hidden />
                      ) : (
                        <ChevronRight className="size-4 text-[var(--muted)]" aria-hidden />
                      )}
                    </button>

                    {advancedOpen ? (
                      <div className="space-y-3.5 border-t border-[var(--hairline)] px-4 py-3.5">
                        <div className="flex items-center justify-between gap-3">
                          <span className="text-[12.5px] text-[var(--ink)]">
                            原样使用完整端点 URL（不自动补全路径）
                          </span>
                          <Switch
                            aria-label="原样使用完整端点 URL"
                            checked={draft.useExactEndpoint}
                            onCheckedChange={(checked) =>
                              setDraft((prev) => ({ ...prev, useExactEndpoint: checked }))
                            }
                          />
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <FieldLabel htmlFor="llm-temp">Temperature</FieldLabel>
                            <Input
                              id="llm-temp"
                              value={draft.temperature}
                              placeholder="默认（0–2）"
                              onChange={(e) =>
                                setDraft((prev) => ({ ...prev, temperature: e.target.value }))
                              }
                            />
                          </div>
                          <div>
                            <FieldLabel htmlFor="llm-max-tokens">最大输出 Token</FieldLabel>
                            <Input
                              id="llm-max-tokens"
                              value={draft.maxTokens}
                              placeholder="默认"
                              onChange={(e) =>
                                setDraft((prev) => ({ ...prev, maxTokens: e.target.value }))
                              }
                            />
                          </div>
                        </div>

                        <div className="space-y-2">
                          <div className="flex items-center justify-between">
                            <span className="text-[12px] text-[var(--ink)]">自定义请求头</span>
                            <button
                              type="button"
                              onClick={() =>
                                setDraft((prev) => ({
                                  ...prev,
                                  customHeaders: [
                                    ...prev.customHeaders,
                                    { name: '', value: '' },
                                  ],
                                }))
                              }
                              className="flex items-center gap-1 text-[11.5px] text-[var(--p-action)] hover:underline"
                            >
                              <Plus className="size-3" aria-hidden />
                              添加
                            </button>
                          </div>

                          {draft.customHeaders.map((row, index) => (
                            <div key={index} className="flex items-center gap-2">
                              <Input
                                value={row.name}
                                placeholder="Header 名称"
                                className="flex-1 font-mono text-[12px]"
                                onChange={(e) => updateHeaderRow(index, { name: e.target.value })}
                              />
                              <Input
                                value={row.value}
                                placeholder="取值"
                                className="flex-1 font-mono text-[12px]"
                                onChange={(e) => updateHeaderRow(index, { value: e.target.value })}
                              />
                              <button
                                type="button"
                                aria-label="移除请求头"
                                onClick={() => removeHeaderRow(index)}
                                className="mewse-apple-icon-btn flex size-8 shrink-0 items-center justify-center hover:text-[var(--danger)]"
                              >
                                <X className="size-3.5" aria-hidden />
                              </button>
                            </div>
                          ))}
                        </div>
                      </div>
                    ) : null}
                  </div>

                  {/* 测试连接反馈 */}
                  {lastTestResult ? (
                    <div
                      role="status"
                      className={cn(
                        'flex items-start gap-2 rounded-[10px] px-3.5 py-2.5 text-[12px] leading-relaxed',
                        lastTestResult.ok
                          ? 'mewse-apple-card text-[var(--ink)]'
                          : 'mewse-danger-box border text-[var(--danger)]',
                      )}
                    >
                      {lastTestResult.ok ? (
                        <Check className="mt-0.5 size-4 shrink-0 text-[var(--sync-ok)]" aria-hidden />
                      ) : (
                        <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
                      )}
                      <div className="min-w-0 flex-1 space-y-0.5">
                        <p className="m-0 font-medium">
                          {lastTestResult.ok
                            ? `已连通 · ${lastTestResult.latencyMs} ms`
                            : lastTestResult.errorMessage ?? '连接失败'}
                        </p>
                        {lastTestResult.resolvedUrl ? (
                          <p className="m-0 truncate font-mono text-[11px] text-[var(--muted)]">
                            {lastTestResult.resolvedUrl}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  ) : null}

                  {formError ? <InlineError message={formError} /> : null}
                </div>

                <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-[var(--hairline)] bg-[var(--topbar)] px-5 py-3">
                  <div className="flex items-center gap-2">
                    {activeProfile && !isDefault ? (
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={saving}
                        onClick={() => void handleSetDefault()}
                      >
                        <Star className="size-3.5" aria-hidden />
                        设为默认
                      </Button>
                    ) : null}
                  </div>

                  <div className="flex items-center gap-2">
                    <Button
                      variant="secondary"
                      size="sm"
                      disabled={testing || saving}
                      onClick={() => void handleTestConnection()}
                    >
                      {testing ? (
                        <Loader2 className="size-3.5 animate-spin" aria-hidden />
                      ) : (
                        <Wifi className="size-3.5" aria-hidden />
                      )}
                      测试连接
                    </Button>
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={saving || testing}
                      onClick={() => void handleSaveProfile()}
                    >
                      {saving ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                      保存
                    </Button>
                  </div>
                </footer>
              </>
            )}
          </div>
        </div>
      </ModalContent>
      </Modal>

      {confirmDelete && activeProfile ? (
        <Modal open onOpenChange={(open) => !open && setConfirmDelete(false)}>
          <ModalContent size="sm" aria-describedby={undefined} className="z-[60] max-w-[420px]">
            <ModalHeader>
              <ModalTitle>删除 {activeProfile.name}？</ModalTitle>
            </ModalHeader>

            <p className="m-0 text-[13.5px] leading-relaxed text-[var(--muted)]">
              删除 {activeProfile.name} 会移除其配置和存储的 API 密钥。
            </p>

            <ModalFooter>
              <Button
                variant="secondary"
                onClick={() => setConfirmDelete(false)}
                disabled={saving}
              >
                取消
              </Button>
              <Button
                variant="dangerOutline"
                onClick={() => void handleDeleteProfile()}
                disabled={saving}
              >
                {saving ? <Loader2 className="size-3.5 animate-spin" aria-hidden /> : null}
                确认删除
              </Button>
            </ModalFooter>
          </ModalContent>
        </Modal>
      ) : null}
    </>
  );
}

function InlineError({ message }: { message: string }) {
  return (
    <div
      role="alert"
      className="mewse-danger-box flex items-start gap-2 rounded-md border px-3 py-2 text-[12px] text-[var(--danger)]"
    >
      <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
      <span>{message}</span>
    </div>
  );
}
