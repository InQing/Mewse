//! OpenAI Chat Completions（`/chat/completions`）协议适配器。
//!
//! 兼容 OpenAI、DeepSeek、智谱、通义、OneAPI/NewAPI 及本地 Ollama / LM Studio：
//! - 支持空 API Key（本地免密服务）；
//! - 默认附带 `stream_options: { include_usage: true }`，若遇 HTTP 400 且响应体提及
//!   `stream_options` 可经 [`should_retry_without_stream_options`] 透明回退重试一次；
//! - 支持 `delta.reasoning_content` / `delta.reasoning`，并内置首部 `<think>...</think>`
//!   跨 chunk 拆分状态机兜底，防止推理思考混入正文；
//! - 延迟至 `[DONE]` 或流结束再发射 `Done`，避免丢弃后置独立 `usage` 分片。

use serde_json::{json, Map, Value};

use crate::error::Result;
use crate::llm::adapters::{merge_headers, usage_from_parts, PreparedHttpRequest};
use crate::llm::endpoint::resolve_endpoint_url;
use crate::llm::sse::SseEvent;
use crate::llm::types::{
    LlmErrorKind, LlmHeader, LlmMessageRole, LlmProtocol, LlmProviderProfile, LlmRequest,
    LlmStreamEvent,
};

const OPEN_THINK_TAG: &str = "<think>";
const CLOSE_THINK_TAG: &str = "</think>";

/// 构建 OpenAI Chat Completions 流式请求。
pub fn build_request(
    profile: &LlmProviderProfile,
    req: &LlmRequest,
    include_stream_options: bool,
) -> Result<PreparedHttpRequest> {
    let url = resolve_endpoint_url(
        LlmProtocol::OpenaiChat,
        &profile.base_url,
        profile.use_exact_endpoint,
    )?;

    let mut defaults = vec![
        LlmHeader {
            name: "Content-Type".to_string(),
            value: "application/json".to_string(),
        },
        LlmHeader {
            name: "Accept".to_string(),
            value: "text/event-stream".to_string(),
        },
    ];
    let api_key = profile.api_key.trim();
    if !api_key.is_empty() {
        defaults.push(LlmHeader {
            name: "Authorization".to_string(),
            value: format!("Bearer {api_key}"),
        });
    }
    let headers = merge_headers(defaults, &profile.custom_headers);

    let mut messages = Vec::new();
    if let Some(ref sys) = req.system_prompt {
        let trimmed = sys.trim();
        if !trimmed.is_empty() {
            messages.push(json!({ "role": "system", "content": trimmed }));
        }
    }
    for msg in &req.messages {
        let role = match msg.role {
            LlmMessageRole::System => "system",
            LlmMessageRole::User => "user",
            LlmMessageRole::Assistant => "assistant",
        };
        messages.push(json!({ "role": role, "content": msg.content }));
    }

    let mut body = Map::new();
    body.insert("model".to_string(), Value::String(profile.model.clone()));
    body.insert("messages".to_string(), Value::Array(messages));
    body.insert("stream".to_string(), Value::Bool(true));

    if include_stream_options {
        body.insert(
            "stream_options".to_string(),
            json!({ "include_usage": true }),
        );
    }

    if let Some(temp) = req.temperature.or(profile.temperature) {
        if temp.is_finite() {
            body.insert("temperature".to_string(), json!(temp));
        }
    }
    if let Some(max_tokens) = req.max_tokens.or(profile.max_tokens) {
        body.insert("max_tokens".to_string(), json!(max_tokens));
    }

    Ok(PreparedHttpRequest {
        url,
        headers,
        body: Value::Object(body),
    })
}

/// 判断是否应剥离 `stream_options` 透明重试一次。
pub fn should_retry_without_stream_options(status: u16, body: &str) -> bool {
    status == 400 && body.to_ascii_lowercase().contains("stream_options")
}

/// 计算 `text` 末尾与 `tag` 前缀的最长重叠长度（用于安全跨 chunk 标签匹配）。
fn longest_tag_prefix_overlap(text: &str, tag: &str) -> usize {
    let max_len = text.len().min(tag.len().saturating_sub(1));
    for len in (1..=max_len).rev() {
        let start = text.len() - len;
        if text.is_char_boundary(start) && tag.starts_with(&text[start..]) {
            return len;
        }
    }
    0
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum ThinkState {
    Undecided,
    Inside,
    AfterClose,
    Bypass,
}

/// 首部 `<think>...</think>` 轻量跨分片拆分器。
///
/// 仅在尚未收到结构化推理字段且首个非空白文本以 `<think>` 起始时激活。
#[derive(Debug)]
struct ThinkTagSplitter {
    state: ThinkState,
    buf: String,
}

impl ThinkTagSplitter {
    fn new() -> Self {
        Self {
            state: ThinkState::Undecided,
            buf: String::new(),
        }
    }

    fn disable(&mut self) {
        self.state = ThinkState::Bypass;
    }

    fn push(&mut self, delta: &str, out: &mut Vec<LlmStreamEvent>) {
        if delta.is_empty() {
            return;
        }
        match self.state {
            ThinkState::Bypass | ThinkState::AfterClose => {
                out.push(LlmStreamEvent::TextDelta {
                    text: delta.to_string(),
                });
            }
            ThinkState::Undecided => {
                self.buf.push_str(delta);
                let trimmed_len = self.buf.len() - self.buf.trim_start().len();
                let candidate = &self.buf[trimmed_len..];
                if candidate.is_empty() {
                    return;
                }
                if let Some(stripped) = candidate.strip_prefix(OPEN_THINK_TAG) {
                    let rest = stripped.to_string();
                    self.buf.clear();
                    self.state = ThinkState::Inside;
                    if !rest.is_empty() {
                        self.push_inside(&rest, out);
                    }
                } else if OPEN_THINK_TAG.starts_with(candidate) {
                    // 可能是跨 chunk 截断的 `<think>` 开头，暂缓输出等待下一片。
                } else {
                    let text = std::mem::take(&mut self.buf);
                    self.state = ThinkState::Bypass;
                    out.push(LlmStreamEvent::TextDelta { text });
                }
            }
            ThinkState::Inside => {
                self.push_inside(delta, out);
            }
        }
    }

    fn push_inside(&mut self, chunk: &str, out: &mut Vec<LlmStreamEvent>) {
        self.buf.push_str(chunk);
        if let Some(close_idx) = self.buf.find(CLOSE_THINK_TAG) {
            let thinking = self.buf[..close_idx].to_string();
            let after_raw = &self.buf[close_idx + CLOSE_THINK_TAG.len()..];
            let after = after_raw.trim_start_matches(['\r', '\n']).to_string();
            self.buf.clear();
            self.state = ThinkState::AfterClose;
            if !thinking.is_empty() {
                out.push(LlmStreamEvent::ThinkingDelta { text: thinking });
            }
            if !after.is_empty() {
                out.push(LlmStreamEvent::TextDelta { text: after });
            }
            return;
        }

        let keep = longest_tag_prefix_overlap(&self.buf, CLOSE_THINK_TAG);
        let emit_len = self.buf.len() - keep;
        if emit_len > 0 && self.buf.is_char_boundary(emit_len) {
            let thinking: String = self.buf.drain(..emit_len).collect();
            out.push(LlmStreamEvent::ThinkingDelta { text: thinking });
        }
    }

    fn finish(&mut self, out: &mut Vec<LlmStreamEvent>) {
        if self.buf.is_empty() {
            return;
        }
        let leftover = std::mem::take(&mut self.buf);
        match self.state {
            ThinkState::Inside => out.push(LlmStreamEvent::ThinkingDelta { text: leftover }),
            _ => out.push(LlmStreamEvent::TextDelta { text: leftover }),
        }
    }
}

/// OpenAI Chat Completions SSE 解析器。
#[derive(Debug)]
pub struct OpenAiChatParser {
    finish_reason: Option<String>,
    done_emitted: bool,
    seen_structured_reasoning: bool,
    think_splitter: ThinkTagSplitter,
}

impl Default for OpenAiChatParser {
    fn default() -> Self {
        Self::new()
    }
}

impl OpenAiChatParser {
    pub fn new() -> Self {
        Self {
            finish_reason: None,
            done_emitted: false,
            seen_structured_reasoning: false,
            think_splitter: ThinkTagSplitter::new(),
        }
    }

    pub fn handle_event(&mut self, sse: &SseEvent) -> Vec<LlmStreamEvent> {
        if self.done_emitted {
            return Vec::new();
        }
        let trimmed = sse.data.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }
        if trimmed == "[DONE]" {
            return self.finish();
        }

        let Ok(json) = serde_json::from_str::<Value>(trimmed) else {
            return vec![LlmStreamEvent::Error {
                kind: LlmErrorKind::ProtocolError,
                status: None,
                message: "无法解析服务返回的流式 JSON 数据".to_string(),
                retryable: false,
            }];
        };

        if let Some(err_obj) = json.get("error") {
            let message = err_obj
                .get("message")
                .and_then(Value::as_str)
                .or_else(|| err_obj.as_str())
                .unwrap_or("模型服务返回流式错误");
            self.done_emitted = true;
            return vec![LlmStreamEvent::Error {
                kind: LlmErrorKind::ServerError,
                status: None,
                message: message.to_string(),
                retryable: false,
            }];
        }

        let mut events = Vec::new();

        if let Some(choice) = json
            .get("choices")
            .and_then(Value::as_array)
            .and_then(|arr| arr.first())
        {
            if let Some(delta) = choice.get("delta") {
                if let Some(reasoning) = delta
                    .get("reasoning_content")
                    .and_then(Value::as_str)
                    .or_else(|| delta.get("reasoning").and_then(Value::as_str))
                {
                    if !reasoning.is_empty() {
                        if !self.seen_structured_reasoning {
                            self.seen_structured_reasoning = true;
                            self.think_splitter.disable();
                        }
                        events.push(LlmStreamEvent::ThinkingDelta {
                            text: reasoning.to_string(),
                        });
                    }
                }
                if let Some(content) = delta.get("content").and_then(Value::as_str) {
                    self.think_splitter.push(content, &mut events);
                }
            }
            if let Some(reason) = choice.get("finish_reason").and_then(Value::as_str) {
                if !reason.is_empty() {
                    self.finish_reason = Some(reason.to_string());
                }
            }
        }

        if let Some(usage_obj) = json.get("usage").and_then(Value::as_object) {
            let prompt_tokens = usage_obj.get("prompt_tokens").and_then(Value::as_u64);
            let completion_tokens = usage_obj.get("completion_tokens").and_then(Value::as_u64);
            let total_tokens = usage_obj.get("total_tokens").and_then(Value::as_u64);
            let reasoning_tokens = usage_obj
                .get("completion_tokens_details")
                .and_then(|d| d.get("reasoning_tokens"))
                .and_then(Value::as_u64);
            if let Some(usage) = usage_from_parts(
                prompt_tokens,
                completion_tokens,
                total_tokens,
                reasoning_tokens,
            ) {
                events.push(LlmStreamEvent::Usage { usage });
            }
        }

        events
    }

    pub fn finish(&mut self) -> Vec<LlmStreamEvent> {
        if self.done_emitted {
            return Vec::new();
        }
        self.done_emitted = true;
        let mut events = Vec::new();
        self.think_splitter.finish(&mut events);
        events.push(LlmStreamEvent::Done {
            finish_reason: self.finish_reason.take(),
        });
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::types::{LlmMessage, LlmUsage};

    fn dummy_profile(api_key: &str) -> LlmProviderProfile {
        LlmProviderProfile {
            id: "prof-1".into(),
            name: "test".into(),
            protocol: LlmProtocol::OpenaiChat,
            base_url: "https://api.openai.com/v1".into(),
            use_exact_endpoint: false,
            model: "gpt-4o-mini".into(),
            api_key: api_key.into(),
            custom_headers: Vec::new(),
            temperature: Some(0.7),
            max_tokens: None,
            updated_at: 0,
        }
    }

    #[test]
    fn omits_authorization_when_api_key_is_empty() {
        let req = LlmRequest {
            profile_id: None,
            system_prompt: Some("你是写作助手".into()),
            messages: vec![LlmMessage {
                role: LlmMessageRole::User,
                content: "你好".into(),
            }],
            temperature: None,
            max_tokens: Some(64),
        };
        let prepared = build_request(&dummy_profile(""), &req, true).unwrap();
        assert!(!prepared
            .headers
            .iter()
            .any(|h| h.name.eq_ignore_ascii_case("authorization")));
        assert_eq!(prepared.body["stream_options"]["include_usage"], true);
        assert_eq!(prepared.body["messages"][0]["role"], "system");
        assert_eq!(prepared.body["max_tokens"], 64);

        let without_opts = build_request(&dummy_profile("sk-123"), &req, false).unwrap();
        assert!(without_opts
            .headers
            .iter()
            .any(|h| h.name == "Authorization" && h.value == "Bearer sk-123"));
        assert!(without_opts.body.get("stream_options").is_none());
    }

    #[test]
    fn parses_reasoning_content_delayed_usage_and_done() {
        let mut parser = OpenAiChatParser::new();
        let evs1 = parser.handle_event(&SseEvent {
            event: None,
            data: r#"{"choices":[{"delta":{"reasoning_content":"先构思"}}]}"#.into(),
        });
        assert_eq!(
            evs1,
            vec![LlmStreamEvent::ThinkingDelta {
                text: "先构思".into()
            }]
        );

        let evs2 = parser.handle_event(&SseEvent {
            event: None,
            data: r#"{"choices":[{"delta":{"content":"你好喵"},"finish_reason":"stop"}]}"#.into(),
        });
        assert_eq!(
            evs2,
            vec![LlmStreamEvent::TextDelta {
                text: "你好喵".into()
            }]
        );

        let evs3 = parser.handle_event(&SseEvent {
            event: None,
            data: r#"{"choices":[],"usage":{"prompt_tokens":10,"completion_tokens":5,"total_tokens":15,"completion_tokens_details":{"reasoning_tokens":2}}}"#.into(),
        });
        assert_eq!(
            evs3,
            vec![LlmStreamEvent::Usage {
                usage: LlmUsage {
                    prompt_tokens: Some(10),
                    completion_tokens: Some(5),
                    total_tokens: Some(15),
                    reasoning_tokens: Some(2),
                }
            }]
        );

        let evs4 = parser.handle_event(&SseEvent {
            event: None,
            data: "[DONE]".into(),
        });
        assert_eq!(
            evs4,
            vec![LlmStreamEvent::Done {
                finish_reason: Some("stop".into())
            }]
        );
    }

    #[test]
    fn splits_leading_think_tags_across_arbitrary_chunks() {
        let chunks = ["<th", "ink>思考", "第一段</th", "ink>\n\n正文", "内容"];
        let mut parser = OpenAiChatParser::new();
        let mut thinking = String::new();
        let mut text = String::new();

        for chunk in chunks {
            let data = json!({ "choices": [{ "delta": { "content": chunk } }] }).to_string();
            for ev in parser.handle_event(&SseEvent { event: None, data }) {
                match ev {
                    LlmStreamEvent::ThinkingDelta { text: t } => thinking.push_str(&t),
                    LlmStreamEvent::TextDelta { text: t } => text.push_str(&t),
                    _ => {}
                }
            }
        }
        let _ = parser.finish();
        assert_eq!(thinking, "思考第一段");
        assert_eq!(text, "正文内容");
    }
}
