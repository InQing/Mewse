//! 三协议适配器共享构建结构、请求头合并与流式事件解析分发器。

pub mod anthropic_messages;
pub mod openai_chat;
pub mod openai_responses;

use serde_json::Value;

use crate::error::Result;
use crate::llm::sse::SseEvent;
use crate::llm::types::{
    LlmHeader, LlmProtocol, LlmProviderProfile, LlmRequest, LlmStreamEvent, LlmUsage,
};

/// 适配器组装后的标准 HTTP 请求描述。
#[derive(Debug, Clone)]
pub struct PreparedHttpRequest {
    pub url: String,
    pub headers: Vec<LlmHeader>,
    pub body: Value,
}

/// 统一协议流式解析器分发枚举。
#[derive(Debug)]
pub enum ProtocolStreamParser {
    OpenaiChat(openai_chat::OpenAiChatParser),
    OpenaiResponses(openai_responses::OpenAiResponsesParser),
    AnthropicMessages(anthropic_messages::AnthropicMessagesParser),
}

impl ProtocolStreamParser {
    pub fn new(protocol: LlmProtocol) -> Self {
        match protocol {
            LlmProtocol::OpenaiChat => Self::OpenaiChat(openai_chat::OpenAiChatParser::new()),
            LlmProtocol::OpenaiResponses => {
                Self::OpenaiResponses(openai_responses::OpenAiResponsesParser::new())
            }
            LlmProtocol::AnthropicMessages => {
                Self::AnthropicMessages(anthropic_messages::AnthropicMessagesParser::new())
            }
        }
    }

    pub fn handle_event(&mut self, sse: &SseEvent) -> Vec<LlmStreamEvent> {
        match self {
            Self::OpenaiChat(p) => p.handle_event(sse),
            Self::OpenaiResponses(p) => p.handle_event(sse),
            Self::AnthropicMessages(p) => p.handle_event(sse),
        }
    }

    pub fn finish(&mut self) -> Vec<LlmStreamEvent> {
        match self {
            Self::OpenaiChat(p) => p.finish(),
            Self::OpenaiResponses(p) => p.finish(),
            Self::AnthropicMessages(p) => p.finish(),
        }
    }
}

/// 根据协议构造 HTTP 请求体与请求头。
pub fn build_http_request(
    profile: &LlmProviderProfile,
    req: &LlmRequest,
    include_stream_options: bool,
) -> Result<PreparedHttpRequest> {
    match profile.protocol {
        LlmProtocol::OpenaiChat => openai_chat::build_request(profile, req, include_stream_options),
        LlmProtocol::OpenaiResponses => openai_responses::build_request(profile, req),
        LlmProtocol::AnthropicMessages => anthropic_messages::build_request(profile, req),
    }
}

/// 合并默认请求头与用户自定义请求头（键名大小写不敏感，自定义头优先级更高）。
pub(crate) fn merge_headers(
    defaults: Vec<LlmHeader>,
    custom_headers: &[LlmHeader],
) -> Vec<LlmHeader> {
    let mut merged = defaults;
    for custom in custom_headers {
        let name = custom.name.trim();
        let value = custom.value.trim();
        if name.is_empty() {
            continue;
        }
        if let Some(pos) = merged
            .iter()
            .position(|existing| existing.name.eq_ignore_ascii_case(name))
        {
            merged[pos] = LlmHeader {
                name: name.to_string(),
                value: value.to_string(),
            };
        } else {
            merged.push(LlmHeader {
                name: name.to_string(),
                value: value.to_string(),
            });
        }
    }
    merged
}

/// 若存在任意非空 Token 计数则构造 `LlmUsage`。
pub(crate) fn usage_from_parts(
    prompt_tokens: Option<u64>,
    completion_tokens: Option<u64>,
    total_tokens: Option<u64>,
    reasoning_tokens: Option<u64>,
) -> Option<LlmUsage> {
    if prompt_tokens.is_none()
        && completion_tokens.is_none()
        && total_tokens.is_none()
        && reasoning_tokens.is_none()
    {
        return None;
    }
    let resolved_total = total_tokens.or_else(|| match (prompt_tokens, completion_tokens) {
        (Some(p), Some(c)) => Some(p.saturating_add(c)),
        _ => None,
    });
    Some(LlmUsage {
        prompt_tokens,
        completion_tokens,
        total_tokens: resolved_total,
        reasoning_tokens,
    })
}

/// 汇总 `system_prompt` 与消息列表里的所有 `system` 内容。
pub(crate) fn collect_system_prompt(req: &LlmRequest) -> Option<String> {
    let mut parts = Vec::new();
    if let Some(ref sys) = req.system_prompt {
        let trimmed = sys.trim();
        if !trimmed.is_empty() {
            parts.push(trimmed.to_string());
        }
    }
    for msg in &req.messages {
        if msg.role == crate::llm::types::LlmMessageRole::System {
            let trimmed = msg.content.trim();
            if !trimmed.is_empty() {
                parts.push(trimmed.to_string());
            }
        }
    }
    if parts.is_empty() {
        None
    } else {
        Some(parts.join("\n\n"))
    }
}
