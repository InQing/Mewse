//! Anthropic Messages（`/v1/messages`）协议适配器。
//!
//! - 使用 `x-api-key` 与默认 `anthropic-version: 2023-06-01`（可被自定义头覆盖）；
//! - 必填 `max_tokens`，缺省回落 `4096`；
//! - 将 `system_prompt` 与消息列中的 `system` 抽离至顶层 `system` 字段；
//! - 规范化相邻同角色消息（内容以 `\n\n` 合并），满足 Anthropic 角色交替约束；
//! - 完整映射 `message_start`、`content_block_delta`（`thinking_delta` / `text_delta`）、
//!   `message_delta`、`message_stop`、`ping` 与 `error`。

use serde_json::{json, Map, Value};

use crate::error::Result;
use crate::llm::adapters::{
    collect_system_prompt, merge_headers, usage_from_parts, PreparedHttpRequest,
};
use crate::llm::endpoint::resolve_endpoint_url;
use crate::llm::sse::SseEvent;
use crate::llm::types::{
    LlmErrorKind, LlmHeader, LlmMessageRole, LlmProtocol, LlmProviderProfile, LlmRequest,
    LlmStreamEvent, DEFAULT_ANTHROPIC_MAX_TOKENS, DEFAULT_ANTHROPIC_VERSION,
};

/// 构建 Anthropic Messages 流式请求。
pub fn build_request(
    profile: &LlmProviderProfile,
    req: &LlmRequest,
) -> Result<PreparedHttpRequest> {
    let url = resolve_endpoint_url(
        LlmProtocol::AnthropicMessages,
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
        LlmHeader {
            name: "anthropic-version".to_string(),
            value: DEFAULT_ANTHROPIC_VERSION.to_string(),
        },
    ];
    let api_key = profile.api_key.trim();
    if !api_key.is_empty() {
        defaults.push(LlmHeader {
            name: "x-api-key".to_string(),
            value: api_key.to_string(),
        });
    }
    let headers = merge_headers(defaults, &profile.custom_headers);

    let system = collect_system_prompt(req);
    let mut merged_messages: Vec<(&'static str, String)> = Vec::new();
    for msg in &req.messages {
        let role = match msg.role {
            LlmMessageRole::System => continue,
            LlmMessageRole::User => "user",
            LlmMessageRole::Assistant => "assistant",
        };
        if let Some((last_role, last_content)) = merged_messages.last_mut() {
            if *last_role == role {
                if !last_content.is_empty() && !msg.content.is_empty() {
                    last_content.push_str("\n\n");
                }
                last_content.push_str(&msg.content);
                continue;
            }
        }
        merged_messages.push((role, msg.content.clone()));
    }

    let messages: Vec<Value> = merged_messages
        .into_iter()
        .map(|(role, content)| json!({ "role": role, "content": content }))
        .collect();

    let max_tokens = req
        .max_tokens
        .or(profile.max_tokens)
        .unwrap_or(DEFAULT_ANTHROPIC_MAX_TOKENS);

    let mut body = Map::new();
    body.insert("model".to_string(), Value::String(profile.model.clone()));
    body.insert("messages".to_string(), Value::Array(messages));
    body.insert("stream".to_string(), Value::Bool(true));
    body.insert("max_tokens".to_string(), json!(max_tokens));

    if let Some(sys) = system {
        body.insert("system".to_string(), Value::String(sys));
    }
    if let Some(temp) = req.temperature.or(profile.temperature) {
        if temp.is_finite() {
            body.insert("temperature".to_string(), json!(temp));
        }
    }

    Ok(PreparedHttpRequest {
        url,
        headers,
        body: Value::Object(body),
    })
}

/// Anthropic Messages SSE 解析器。
#[derive(Debug, Default)]
pub struct AnthropicMessagesParser {
    input_tokens: Option<u64>,
    output_tokens: Option<u64>,
    stop_reason: Option<String>,
    done_emitted: bool,
}

impl AnthropicMessagesParser {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn handle_event(&mut self, sse: &SseEvent) -> Vec<LlmStreamEvent> {
        if self.done_emitted {
            return Vec::new();
        }
        let trimmed = sse.data.trim();
        if trimmed.is_empty() {
            return Vec::new();
        }

        let Ok(json) = serde_json::from_str::<Value>(trimmed) else {
            return vec![LlmStreamEvent::Error {
                kind: LlmErrorKind::ProtocolError,
                status: None,
                message: "无法解析 Anthropic 流式 JSON 数据".to_string(),
                retryable: false,
            }];
        };

        let event_type = json
            .get("type")
            .and_then(Value::as_str)
            .or(sse.event.as_deref())
            .unwrap_or("");

        match event_type {
            "ping" => Vec::new(),
            "message_start" => {
                if let Some(in_tok) = json
                    .pointer("/message/usage/input_tokens")
                    .and_then(Value::as_u64)
                {
                    self.input_tokens = Some(in_tok);
                }
                Vec::new()
            }
            "content_block_delta" => {
                let delta_type = json
                    .pointer("/delta/type")
                    .and_then(Value::as_str)
                    .unwrap_or("");
                match delta_type {
                    "thinking_delta" => json
                        .pointer("/delta/thinking")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(|s| {
                            vec![LlmStreamEvent::ThinkingDelta {
                                text: s.to_string(),
                            }]
                        })
                        .unwrap_or_default(),
                    "text_delta" => json
                        .pointer("/delta/text")
                        .and_then(Value::as_str)
                        .filter(|s| !s.is_empty())
                        .map(|s| {
                            vec![LlmStreamEvent::TextDelta {
                                text: s.to_string(),
                            }]
                        })
                        .unwrap_or_default(),
                    _ => Vec::new(),
                }
            }
            "message_delta" => {
                if let Some(reason) = json.pointer("/delta/stop_reason").and_then(Value::as_str) {
                    if !reason.is_empty() {
                        self.stop_reason = Some(reason.to_string());
                    }
                }
                if let Some(out_tok) = json.pointer("/usage/output_tokens").and_then(Value::as_u64)
                {
                    self.output_tokens = Some(out_tok);
                }
                Vec::new()
            }
            "message_stop" => self.finish(),
            "error" => {
                let msg = json
                    .pointer("/error/message")
                    .or_else(|| json.get("message"))
                    .and_then(Value::as_str)
                    .unwrap_or("Anthropic 接口返回错误");
                self.done_emitted = true;
                vec![LlmStreamEvent::Error {
                    kind: LlmErrorKind::ServerError,
                    status: None,
                    message: msg.to_string(),
                    retryable: false,
                }]
            }
            _ => Vec::new(),
        }
    }

    pub fn finish(&mut self) -> Vec<LlmStreamEvent> {
        if self.done_emitted {
            return Vec::new();
        }
        self.done_emitted = true;
        let mut events = Vec::new();
        if let Some(usage) = usage_from_parts(self.input_tokens, self.output_tokens, None, None) {
            events.push(LlmStreamEvent::Usage { usage });
        }
        events.push(LlmStreamEvent::Done {
            finish_reason: self.stop_reason.take(),
        });
        events
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::types::{LlmMessage, LlmUsage};

    #[test]
    fn merges_adjacent_roles_and_allows_custom_version_header_override() {
        let profile = LlmProviderProfile {
            id: "prof-a".into(),
            name: "claude".into(),
            protocol: LlmProtocol::AnthropicMessages,
            base_url: "https://api.anthropic.com".into(),
            use_exact_endpoint: false,
            model: "claude-sonnet-4-20250514".into(),
            api_key: "sk-ant-123".into(),
            custom_headers: vec![LlmHeader {
                name: "Anthropic-Version".into(),
                value: "2024-01-01".into(),
            }],
            temperature: None,
            max_tokens: None,
            updated_at: 0,
        };
        let req = LlmRequest {
            profile_id: None,
            system_prompt: Some("设定".into()),
            messages: vec![
                LlmMessage {
                    role: LlmMessageRole::System,
                    content: "规则".into(),
                },
                LlmMessage {
                    role: LlmMessageRole::User,
                    content: "第一段".into(),
                },
                LlmMessage {
                    role: LlmMessageRole::User,
                    content: "第二段".into(),
                },
                LlmMessage {
                    role: LlmMessageRole::Assistant,
                    content: "收到".into(),
                },
            ],
            temperature: None,
            max_tokens: None,
        };

        let prepared = build_request(&profile, &req).unwrap();
        assert_eq!(prepared.url, "https://api.anthropic.com/v1/messages");
        assert_eq!(prepared.body["system"], "设定\n\n规则");
        assert_eq!(prepared.body["max_tokens"], DEFAULT_ANTHROPIC_MAX_TOKENS);
        assert_eq!(prepared.body["messages"].as_array().unwrap().len(), 2);
        assert_eq!(prepared.body["messages"][0]["content"], "第一段\n\n第二段");
        let version_headers: Vec<_> = prepared
            .headers
            .iter()
            .filter(|h| h.name.eq_ignore_ascii_case("anthropic-version"))
            .collect();
        assert_eq!(version_headers.len(), 1);
        assert_eq!(version_headers[0].value, "2024-01-01");
    }

    #[test]
    fn aggregates_usage_and_splits_thinking_and_text_deltas() {
        let mut parser = AnthropicMessagesParser::new();
        assert!(parser
            .handle_event(&SseEvent {
                event: Some("message_start".into()),
                data: r#"{"type":"message_start","message":{"usage":{"input_tokens":15}}}"#.into(),
            })
            .is_empty());
        assert_eq!(
            parser.handle_event(&SseEvent {
                event: Some("content_block_delta".into()),
                data: r#"{"type":"content_block_delta","delta":{"type":"thinking_delta","thinking":"构思"}}"#.into(),
            }),
            vec![LlmStreamEvent::ThinkingDelta {
                text: "构思".into()
            }]
        );
        assert_eq!(
            parser.handle_event(&SseEvent {
                event: Some("content_block_delta".into()),
                data:
                    r#"{"type":"content_block_delta","delta":{"type":"text_delta","text":"答复"}}"#
                        .into(),
            }),
            vec![LlmStreamEvent::TextDelta {
                text: "答复".into()
            }]
        );
        assert!(parser
            .handle_event(&SseEvent {
                event: Some("message_delta".into()),
                data: r#"{"type":"message_delta","delta":{"stop_reason":"end_turn"},"usage":{"output_tokens":9}}"#.into(),
            })
            .is_empty());
        assert_eq!(
            parser.handle_event(&SseEvent {
                event: Some("message_stop".into()),
                data: r#"{"type":"message_stop"}"#.into(),
            }),
            vec![
                LlmStreamEvent::Usage {
                    usage: LlmUsage {
                        prompt_tokens: Some(15),
                        completion_tokens: Some(9),
                        total_tokens: Some(24),
                        reasoning_tokens: None,
                    },
                },
                LlmStreamEvent::Done {
                    finish_reason: Some("end_turn".into()),
                },
            ]
        );
    }
}
