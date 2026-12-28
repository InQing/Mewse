//! V3 阶段一 LLM 引擎核心数据模型、脱敏视图与错误枚举。
//!
//! 所有对外序列化字段统一采用 `camelCase`（协议/代理枚举采用 `snake_case`，
//! 错误分类枚举采用 `SCREAMING_SNAKE_CASE`），与前端 `src/types/ipc.ts` 保持 1:1 契约。

use serde::{Deserialize, Serialize};

/// Level 1 `ai_config.json` Schema 版本。
pub const LLM_CONFIG_SCHEMA_VERSION: u32 = 1;

/// Level 1 独立敏感配置文件名（严格隔离于 `app_config.json`、书库及云同步）。
pub const LLM_CONFIG_FILE_NAME: &str = "ai_config.json";

/// 请求空闲/首响默认超时时间（秒）。
pub const DEFAULT_TIMEOUT_SECS: u32 = 120;

/// 超时时间安全下限（秒）。
pub const MIN_TIMEOUT_SECS: u32 = 15;

/// 超时时间安全上限（秒）。
pub const MAX_TIMEOUT_SECS: u32 = 300;

/// Anthropic Messages 默认协议版本头。
pub const DEFAULT_ANTHROPIC_VERSION: &str = "2023-06-01";

/// Anthropic Messages 必填 `max_tokens` 缺省回落值。
pub const DEFAULT_ANTHROPIC_MAX_TOKENS: u32 = 4096;

/// 一键「测试连接」探针单次超时上限（秒）。
pub const TEST_CONNECTION_TIMEOUT_CAP_SECS: u32 = 20;

/// 拉取可用模型列表单次超时上限（秒）。
pub const MODELS_FETCH_TIMEOUT_CAP_SECS: u32 = 15;

/// 模型列表响应体最大允许字节数（5 MiB，防止误填下载直链耗尽内存）。
pub const MAX_MODELS_RESPONSE_BYTES: usize = 5 * 1024 * 1024;

pub(crate) fn default_llm_schema_version() -> u32 {
    LLM_CONFIG_SCHEMA_VERSION
}

pub(crate) fn default_timeout_secs() -> u32 {
    DEFAULT_TIMEOUT_SECS
}

/// 支持的三大 LLM 通信协议。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LlmProtocol {
    OpenaiChat,
    OpenaiResponses,
    AnthropicMessages,
}

impl LlmProtocol {
    /// 默认路径后缀（不含 `/v1` 前缀）。
    pub fn endpoint_suffix(self) -> &'static str {
        match self {
            Self::OpenaiChat => "/chat/completions",
            Self::OpenaiResponses => "/responses",
            Self::AnthropicMessages => "/messages",
        }
    }
}

/// 网络代理策略。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "snake_case")]
pub enum LlmProxyMode {
    #[default]
    System,
    Direct,
    Manual,
}

/// 自定义 HTTP 请求头键值对。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LlmHeader {
    pub name: String,
    pub value: String,
}

/// Level 1 `ai_config.json` 落盘的完整供应商档案（包含明文 `apiKey`，严禁直接下发前端）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LlmProviderProfile {
    pub id: String,
    pub name: String,
    pub protocol: LlmProtocol,
    pub base_url: String,
    #[serde(default)]
    pub use_exact_endpoint: bool,
    pub model: String,
    #[serde(default)]
    pub api_key: String,
    #[serde(default)]
    pub custom_headers: Vec<LlmHeader>,
    #[serde(default)]
    pub temperature: Option<f32>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
    #[serde(default)]
    pub updated_at: i64,
}

impl LlmProviderProfile {
    /// 转换为下发前端的脱敏档案视图（永不携带明文 API Key）。
    pub fn to_view(&self) -> LlmProfileView {
        let trimmed = self.api_key.trim();
        LlmProfileView {
            id: self.id.clone(),
            name: self.name.clone(),
            protocol: self.protocol,
            base_url: self.base_url.clone(),
            use_exact_endpoint: self.use_exact_endpoint,
            model: self.model.clone(),
            has_api_key: !trimmed.is_empty(),
            api_key_masked: mask_api_key(trimmed),
            custom_headers: self.custom_headers.clone(),
            temperature: self.temperature,
            max_tokens: self.max_tokens,
            updated_at: self.updated_at,
        }
    }
}

/// 下发前端的安全脱敏档案视图。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LlmProfileView {
    pub id: String,
    pub name: String,
    pub protocol: LlmProtocol,
    pub base_url: String,
    pub use_exact_endpoint: bool,
    pub model: String,
    pub has_api_key: bool,
    pub api_key_masked: String,
    pub custom_headers: Vec<LlmHeader>,
    pub temperature: Option<f32>,
    pub max_tokens: Option<u32>,
    pub updated_at: i64,
}

/// 新建或更新供应商档案入参。
///
/// - `api_key == None` 且 `clear_api_key == false`：编辑已有档案时保留原密钥；
/// - `clear_api_key == true`：显式清空原密钥（优先级高于 `api_key`）。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmProfileInput {
    #[serde(default)]
    pub id: Option<String>,
    pub name: String,
    pub protocol: LlmProtocol,
    pub base_url: String,
    #[serde(default)]
    pub use_exact_endpoint: bool,
    pub model: String,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
    #[serde(default)]
    pub custom_headers: Vec<LlmHeader>,
    #[serde(default)]
    pub temperature: Option<f32>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
}

/// 更新网络与代理设置入参。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmNetworkSettingsInput {
    pub proxy_mode: LlmProxyMode,
    #[serde(default)]
    pub proxy_url: Option<String>,
    #[serde(default = "default_timeout_secs")]
    pub timeout_secs: u32,
}

/// Level 1 `ai_config.json` 根配置。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LlmConfig {
    #[serde(default = "default_llm_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub default_profile_id: Option<String>,
    #[serde(default)]
    pub profiles: Vec<LlmProviderProfile>,
    #[serde(default)]
    pub proxy_mode: LlmProxyMode,
    #[serde(default)]
    pub proxy_url: Option<String>,
    #[serde(default = "default_timeout_secs")]
    pub timeout_secs: u32,
}

impl Default for LlmConfig {
    fn default() -> Self {
        Self {
            schema_version: LLM_CONFIG_SCHEMA_VERSION,
            default_profile_id: None,
            profiles: Vec::new(),
            proxy_mode: LlmProxyMode::System,
            proxy_url: None,
            timeout_secs: DEFAULT_TIMEOUT_SECS,
        }
    }
}

impl LlmConfig {
    /// 转换为下发前端的脱敏总配置。
    pub fn to_view(&self) -> LlmConfigView {
        LlmConfigView {
            schema_version: self.schema_version,
            default_profile_id: self.default_profile_id.clone(),
            profiles: self
                .profiles
                .iter()
                .map(LlmProviderProfile::to_view)
                .collect(),
            proxy_mode: self.proxy_mode,
            proxy_url: self.proxy_url.clone(),
            timeout_secs: self.timeout_secs,
        }
    }
}

/// 下发前端的脱敏总配置。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct LlmConfigView {
    pub schema_version: u32,
    pub default_profile_id: Option<String>,
    pub profiles: Vec<LlmProfileView>,
    pub proxy_mode: LlmProxyMode,
    pub proxy_url: Option<String>,
    pub timeout_secs: u32,
}

/// 对话消息角色。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum LlmMessageRole {
    System,
    User,
    Assistant,
}

/// 单条对话消息。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LlmMessage {
    pub role: LlmMessageRole,
    pub content: String,
}

/// 统一内部 LLM 请求模型（与底层协议解耦）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmRequest {
    #[serde(default)]
    pub profile_id: Option<String>,
    #[serde(default)]
    pub system_prompt: Option<String>,
    pub messages: Vec<LlmMessage>,
    #[serde(default)]
    pub temperature: Option<f32>,
    #[serde(default)]
    pub max_tokens: Option<u32>,
}

/// Token 消耗统计。
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LlmUsage {
    pub prompt_tokens: Option<u64>,
    pub completion_tokens: Option<u64>,
    pub total_tokens: Option<u64>,
    pub reasoning_tokens: Option<u64>,
}

/// 归一化错误分类。
#[derive(Debug, Clone, Copy, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "SCREAMING_SNAKE_CASE")]
pub enum LlmErrorKind {
    NotConfigured,
    InvalidConfig,
    Unauthorized,
    PaymentRequired,
    RateLimited,
    NotFound,
    BadRequest,
    ServerError,
    NetworkError,
    Timeout,
    ProtocolError,
    Cancelled,
}

/// 三协议统一流式事件模型。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum LlmStreamEvent {
    ThinkingDelta {
        text: String,
    },
    TextDelta {
        text: String,
    },
    Usage {
        usage: LlmUsage,
    },
    Done {
        #[serde(rename = "finishReason")]
        finish_reason: Option<String>,
    },
    Error {
        kind: LlmErrorKind,
        status: Option<u16>,
        message: String,
        retryable: bool,
    },
    Cancelled,
}

impl LlmStreamEvent {
    /// 是否属于流终态事件（每次流式执行严格且仅发射 1 个终态）。
    pub fn is_terminal(&self) -> bool {
        matches!(
            self,
            Self::Done { .. } | Self::Error { .. } | Self::Cancelled
        )
    }
}

/// 一键「测试连接」请求参数（支持已存档案或未保存表单草稿）。
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmTestRequest {
    #[serde(default)]
    pub profile_id: Option<String>,
    #[serde(default)]
    pub draft: Option<LlmProfileInput>,
}

/// 一键「测试连接」结果。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LlmTestResult {
    pub ok: bool,
    pub latency_ms: u64,
    pub resolved_url: String,
    pub model_echo: Option<String>,
    pub preview: Option<String>,
    pub error_kind: Option<LlmErrorKind>,
    pub error_message: Option<String>,
}

/// 远端 `/models` 接口返回的单个可用模型信息。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LlmModelInfo {
    pub id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub owned_by: Option<String>,
}

/// 获取可用模型列表请求参数（无需档案名称或模型 ID，填好接口地址即可发起）。
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmListModelsRequest {
    #[serde(default)]
    pub profile_id: Option<String>,
    pub protocol: LlmProtocol,
    pub base_url: String,
    #[serde(default)]
    pub use_exact_endpoint: bool,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub clear_api_key: bool,
    #[serde(default)]
    pub custom_headers: Vec<LlmHeader>,
}

/// 获取可用模型列表结果。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LlmListModelsResult {
    pub ok: bool,
    pub resolved_url: String,
    pub models: Vec<LlmModelInfo>,
    pub error_kind: Option<LlmErrorKind>,
    pub error_message: Option<String>,
}

/// API Key 安全脱敏（按 Unicode 字符计数，防止多字节截断 panic）。
///
/// - 空串 → `""`
/// - `1..=8` 字符 → `"****"`
/// - `>= 9` 字符 → 前 3 字符 + `"****"` + 后 4 字符
pub fn mask_api_key(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return String::new();
    }
    let chars: Vec<char> = trimmed.chars().collect();
    if chars.len() <= 8 {
        return "****".to_string();
    }
    let prefix: String = chars[..3].iter().collect();
    let suffix: String = chars[chars.len() - 4..].iter().collect();
    format!("{prefix}****{suffix}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn mask_api_key_handles_empty_short_and_long_keys() {
        assert_eq!(mask_api_key(""), "");
        assert_eq!(mask_api_key("   "), "");
        assert_eq!(mask_api_key("abcd"), "****");
        assert_eq!(mask_api_key("12345678"), "****");
        assert_eq!(mask_api_key("sk-12345678903a9f"), "sk-****3a9f");
        assert_eq!(mask_api_key("  sk-abcdefghij  "), "sk-****ghij");
        assert_eq!(mask_api_key("密钥甲乙丙丁戊己庚辛"), "密钥甲****戊己庚辛");
    }

    #[test]
    fn stream_event_serializes_with_camel_case_tag() {
        let ev = LlmStreamEvent::Done {
            finish_reason: Some("stop".to_string()),
        };
        let json = serde_json::to_value(&ev).unwrap();
        assert_eq!(json["type"], "done");
        assert_eq!(json["finishReason"], "stop");

        let think = LlmStreamEvent::ThinkingDelta {
            text: "思考".to_string(),
        };
        let json = serde_json::to_value(&think).unwrap();
        assert_eq!(json["type"], "thinkingDelta");
        assert_eq!(json["text"], "思考");
    }

    #[test]
    fn profile_to_view_hides_plaintext_key() {
        let profile = LlmProviderProfile {
            id: "prof-1".into(),
            name: "测试".into(),
            protocol: LlmProtocol::OpenaiChat,
            base_url: "https://api.openai.com".into(),
            use_exact_endpoint: false,
            model: "gpt-4o-mini".into(),
            api_key: "sk-secret1234567890".into(),
            custom_headers: Vec::new(),
            temperature: Some(0.7),
            max_tokens: Some(2048),
            updated_at: 100,
        };
        let view = profile.to_view();
        assert!(view.has_api_key);
        assert_eq!(view.api_key_masked, "sk-****7890");
        let raw_json = serde_json::to_string(&view).unwrap();
        assert!(!raw_json.contains("secret1234567890"));
    }
}
