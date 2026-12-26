//! OpenAI Responses（`/responses`）协议适配器。
//!
//! 负责将统一消息列表转换为 `instructions` + `input`（`input_text`/`output_text`），
//! 并映射推理摘要增量、正文增量、`response.completed` Token 统计与 `response.failed` 错误。

use serde_json::{json, Map, Value};

use crate::error::Result;
use crate::llm::adapters::{
    collect_system_prompt, merge_headers, usage_from_parts, PreparedHttpRequest,
};
use crate::llm::endpoint::resolve_endpoint_url;
use crate::llm::sse::SseEvent;
use crate::llm::types::{
    LlmErrorKind, LlmHeader, LlmMessageRole, LlmProtocol, LlmProviderProfile, LlmRequest,
    LlmStreamEvent,
};

/// 构建 OpenAI Responses 流式请求。
pub fn build_request(
    profile: &LlmProviderProfile,
    req: &LlmRequest,
) -> Result<PreparedHttpRequest> {
    let url = resolve_endpoint_url(
        LlmProtocol::OpenaiResponses,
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

    let instructions = collect_system_prompt(req);
    let mut input_items = Vec::new();
    for msg in &req.messages {
        match msg.role {
            LlmMessageRole::System => {}
            LlmMessageRole::User => {
                input_items.push(json!({
                    "role": "user",
                    "content": [{ "type": "input_text", "text": msg.content }],
                }));
            }
            LlmMessageRole::Assistant => {
                input_items.push(json!({
                    "role": "assistant",
                    "content": [{ "type": "output_text", "text": msg.content }],
                }));
            }
        }
    }

    let mut body = Map::new();
    body.insert("model".to_string(), Value::String(profile.model.clone()));
    body.insert("input".to_string(), Value::Array(input_items));
    body.insert("stream".to_string(), Value::Bool(true));

    if let Some(inst) = instructions {
        body.insert("instructions".to_string(), Value::String(inst));
    }
    if let Some(temp) = req.temperature.or(profile.temperature) {
        if temp.is_finite() {
            body.insert("temperature".to_string(), json!(temp));
        }
    }
    if let Some(max_tokens) = req.max_tokens.or(profile.max_tokens) {
        body.insert("max_output_tokens".to_string(), json!(max_tokens));
    }

    Ok(PreparedHttpRequest {
        url,
        headers,
        body: Value::Object(body),
    })
}

/// OpenAI Responses SSE 解析器。
#[derive(Debug, Default)]
pub struct OpenAiResponsesParser {
    done_emitted: bool,
}

impl OpenAiResponsesParser {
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
        if trimmed == "[DONE]" {
            return self.finish();
        }

        let Ok(json) = serde_json::from_str::<Value>(trimmed) else {
            return vec![LlmStreamEvent::Error {
                kind: LlmErrorKind::ProtocolError,
                status: None,
                message: "无法解析 Responses 流式 JSON 数据".to_string(),
                retryable: false,
            }];
        };

        let event_type = json
            .get("type")
            .and_then(Value::as_str)
            .or(sse.event.as_deref())
            .unwrap_or("");

        match event_type {
            "response.reasoning_summary_text.delta" | "response.reasoning_text.delta" => {
                if let Some(delta) = json.get("delta").and_then(Value::as_str) {
                    if !delta.is_empty() {
                        return vec![LlmStreamEvent::ThinkingDelta {
                            text: delta.to_string(),
                        }];
                    }
                }
                Vec::new()
            }
            "response.output_text.delta" => {
                if let Some(delta) = json.get("delta").and_then(Value::as_str) {
                    if !delta.is_empty() {
                        return vec![LlmStreamEvent::TextDelta {
                            text: delta.to_string(),
                        }];
                    }
                }
                Vec::new()
            }
            "response.completed" => {
                let mut events = Vec::new();
                if let Some(usage_obj) = json.pointer("/response/usage").and_then(Value::as_object)
                {
                    let prompt_tokens = usage_obj.get("input_tokens").and_then(Value::as_u64);
                    let completion_tokens = usage_obj.get("output_tokens").and_then(Value::as_u64);
                    let total_tokens = usage_obj.get("total_tokens").and_then(Value::as_u64);
                    let reasoning_tokens = usage_obj
                        .get("output_tokens_details")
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
                let finish_reason = json
                    .pointer("/response/status")
                    .and_then(Value::as_str)
                    .map(ToOwned::to_owned);
                self.done_emitted = true;
                events.push(LlmStreamEvent::Done { finish_reason });
                events
            }
            "response.failed" | "error" => {
                let msg = json
                    .pointer("/response/error/message")
                    .or_else(|| json.pointer("/error/message"))
                    .or_else(|| json.get("message"))
                    .and_then(Value::as_str)
                    .unwrap_or("Responses 接口返回错误");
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
        vec![LlmStreamEvent::Done {
            finish_reason: None,
        }]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::llm::types::{LlmMessage, LlmUsage};

    #[test]
    fn builds_responses_payload_and_parses_events() {
        let profile = LlmProviderProfile {
            id: "prof-r".into(),
            name: "resp".into(),
            protocol: LlmProtocol::OpenaiResponses,
            base_url: "https://api.openai.com/v1".into(),
            use_exact_endpoint: false,
            model: "o3-mini".into(),
            api_key: "sk-resp".into(),
            custom_headers: Vec::new(),
            temperature: None,
            max_tokens: Some(512),
            updated_at: 0,
        };
        let req = LlmRequest {
            profile_id: None,
            system_prompt: Some("全局指令".into()),
            messages: vec![
                LlmMessage {
                    role: LlmMessageRole::System,
                    content: "补充指令".into(),
                },
                LlmMessage {
                    role: LlmMessageRole::User,
                    content: "写一句雨夜".into(),
                },
                LlmMessage {
                    role: LlmMessageRole::Assistant,
                    content: "细雨敲窗。".into(),
                },
            ],
            temperature: None,
            max_tokens: None,
        };
        let prepared = build_request(&profile, &req).unwrap();
        assert_eq!(prepared.url, "https://api.openai.com/v1/responses");
        assert_eq!(prepared.body["instructions"], "全局指令\n\n补充指令");
        assert_eq!(prepared.body["max_output_tokens"], 512);
        assert_eq!(
            prepared.body["input"][0]["content"][0]["type"],
            "input_text"
        );
        assert_eq!(
            prepared.body["input"][1]["content"][0]["type"],
            "output_text"
        );

        let mut parser = OpenAiResponsesParser::new();
        assert_eq!(
            parser.handle_event(&SseEvent {
                event: Some("response.reasoning_summary_text.delta".into()),
                data: r#"{"type":"response.reasoning_summary_text.delta","delta":"想一下"}"#.into(),
            }),
            vec![LlmStreamEvent::ThinkingDelta {
                text: "想一下".into()
            }]
        );
        assert_eq!(
            parser.handle_event(&SseEvent {
                event: Some("response.output_text.delta".into()),
                data: r#"{"type":"response.output_text.delta","delta":"雨落灯昏。"}"#.into(),
            }),
            vec![LlmStreamEvent::TextDelta {
                text: "雨落灯昏。".into()
            }]
        );
        assert_eq!(
            parser.handle_event(&SseEvent {
                event: Some("response.completed".into()),
                data: r#"{"type":"response.completed","response":{"status":"completed","usage":{"input_tokens":12,"output_tokens":8,"total_tokens":20,"output_tokens_details":{"reasoning_tokens":3}}}}"#.into(),
            }),
            vec![
                LlmStreamEvent::Usage {
                    usage: LlmUsage {
                        prompt_tokens: Some(12),
                        completion_tokens: Some(8),
                        total_tokens: Some(20),
                        reasoning_tokens: Some(3),
                    },
                },
                LlmStreamEvent::Done {
                    finish_reason: Some("completed".into()),
                },
            ]
        );
    }
}
