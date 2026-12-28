//! 异步 HTTP/SSE 执行客户端与一键「测试连接」。
//!
//! 关键设计：
//! - 使用异步 `reqwest::Client` 与 `tokio::select! { biased; }` 实现等待首字和流式期间
//!   **0ms 断开连接并释放 socket**；
//! - 仅对建连、等待响应头与每次 `resp.chunk().await` 空闲间隔应用超时，避免长文输出被总时长截断；
//! - `openai_chat` 遇 HTTP 400 且响应体提及 `stream_options` 时自动剥离重试一次；
//! - 保证每次流式调用严格且仅发出 1 个终态事件（`Done` / `Error` / `Cancelled`）。

use std::collections::HashSet;
use std::sync::Arc;
use std::time::{Duration, Instant};

use reqwest::header::{HeaderMap, HeaderName, HeaderValue};
use serde_json::Value;
use tokio::sync::Notify;

use crate::error::{MewseError, Result};
use crate::llm::adapters::openai_chat::should_retry_without_stream_options;
use crate::llm::adapters::{
    build_http_request, merge_headers, PreparedHttpRequest, ProtocolStreamParser,
};
use crate::llm::endpoint::{resolve_models_url, validate_custom_headers};
use crate::llm::error_map::{extract_error_summary, map_http_status, map_reqwest_error};
use crate::llm::sse::SseDecoder;
use crate::llm::types::{
    LlmErrorKind, LlmHeader, LlmListModelsResult, LlmMessage, LlmMessageRole, LlmModelInfo,
    LlmProtocol, LlmProviderProfile, LlmProxyMode, LlmRequest, LlmStreamEvent, LlmTestResult,
    DEFAULT_ANTHROPIC_VERSION, MAX_MODELS_RESPONSE_BYTES, MAX_TIMEOUT_SECS, MIN_TIMEOUT_SECS,
    MODELS_FETCH_TIMEOUT_CAP_SECS, TEST_CONNECTION_TIMEOUT_CAP_SECS,
};

fn build_http_client(
    proxy_mode: LlmProxyMode,
    proxy_url: Option<&str>,
    timeout_secs: u32,
) -> Result<reqwest::Client> {
    let clamped = timeout_secs.clamp(MIN_TIMEOUT_SECS, MAX_TIMEOUT_SECS);
    let connect_timeout = Duration::from_secs(u64::from(clamped.min(20)));

    let mut builder = reqwest::Client::builder()
        .connect_timeout(connect_timeout)
        .user_agent("Mewse-Desktop/0.1");

    match proxy_mode {
        LlmProxyMode::System => {}
        LlmProxyMode::Direct => {
            builder = builder.no_proxy();
        }
        LlmProxyMode::Manual => {
            let raw = proxy_url
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .ok_or_else(|| {
                    MewseError::llm(
                        LlmErrorKind::InvalidConfig,
                        None,
                        "手动代理模式下代理地址不能为空",
                        false,
                    )
                })?;
            let proxy = reqwest::Proxy::all(raw).map_err(|e| {
                MewseError::llm(
                    LlmErrorKind::InvalidConfig,
                    None,
                    format!("代理地址不可用：{e}"),
                    false,
                )
            })?;
            builder = builder.proxy(proxy);
        }
    }

    builder.build().map_err(|e| {
        MewseError::llm(
            LlmErrorKind::InvalidConfig,
            None,
            format!("初始化 HTTP 客户端失败：{e}"),
            false,
        )
    })
}

fn to_header_map(headers: &[crate::llm::types::LlmHeader]) -> Result<HeaderMap> {
    let mut map = HeaderMap::new();
    for h in headers {
        let name = HeaderName::from_bytes(h.name.as_bytes()).map_err(|_| {
            MewseError::llm(
                LlmErrorKind::InvalidConfig,
                None,
                format!("自定义请求头名称不合法：{}", h.name),
                false,
            )
        })?;
        let value = HeaderValue::from_str(&h.value).map_err(|_| {
            MewseError::llm(
                LlmErrorKind::InvalidConfig,
                None,
                format!("自定义请求头「{}」取值不合法", h.name),
                false,
            )
        })?;
        map.insert(name, value);
    }
    Ok(map)
}

async fn send_with_cancel(
    client: &reqwest::Client,
    prepared: &PreparedHttpRequest,
    idle_timeout: Duration,
    cancel: &Notify,
) -> std::result::Result<reqwest::Response, LlmStreamEvent> {
    let header_map = match to_header_map(&prepared.headers) {
        Ok(m) => m,
        Err(MewseError::Llm {
            kind,
            status,
            message,
            retryable,
        }) => {
            return Err(LlmStreamEvent::Error {
                kind,
                status,
                message,
                retryable,
            });
        }
        Err(err) => {
            return Err(LlmStreamEvent::Error {
                kind: LlmErrorKind::InvalidConfig,
                status: None,
                message: err.to_string(),
                retryable: false,
            });
        }
    };

    let body_bytes = match serde_json::to_vec(&prepared.body) {
        Ok(b) => b,
        Err(err) => {
            return Err(LlmStreamEvent::Error {
                kind: LlmErrorKind::InvalidConfig,
                status: None,
                message: format!("序列化请求体失败：{err}"),
                retryable: false,
            });
        }
    };

    let send_fut = client
        .post(&prepared.url)
        .headers(header_map)
        .body(body_bytes)
        .send();

    tokio::select! {
        biased;
        _ = cancel.notified() => Err(LlmStreamEvent::Cancelled),
        res = tokio::time::timeout(idle_timeout, send_fut) => match res {
            Ok(Ok(resp)) => Ok(resp),
            Ok(Err(err)) => {
                let (kind, message, retryable) = map_reqwest_error(&err);
                Err(LlmStreamEvent::Error {
                    kind,
                    status: err.status().map(|s| s.as_u16()),
                    message,
                    retryable,
                })
            }
            Err(_) => Err(LlmStreamEvent::Error {
                kind: LlmErrorKind::Timeout,
                status: None,
                message: "请求超时，请检查网络或适当调大超时时间".to_string(),
                retryable: true,
            }),
        }
    }
}

async fn read_error_body_with_cancel(resp: reqwest::Response, cancel: &Notify) -> Option<String> {
    let read_fut = tokio::time::timeout(Duration::from_secs(5), resp.bytes());
    tokio::select! {
        biased;
        _ = cancel.notified() => None,
        res = read_fut => match res {
            Ok(Ok(bytes)) => Some(String::from_utf8_lossy(&bytes).into_owned()),
            _ => None,
        }
    }
}

/// 执行流式 LLM 请求并通过回调逐帧推送统一事件（保证严格且仅输出 1 个终态事件）。
pub async fn execute_stream<F>(
    profile: &LlmProviderProfile,
    proxy_mode: LlmProxyMode,
    proxy_url: Option<&str>,
    timeout_secs: u32,
    req: &LlmRequest,
    cancel: Arc<Notify>,
    mut on_event: F,
) where
    F: FnMut(LlmStreamEvent),
{
    let mut terminal_sent = false;
    let mut emit = |ev: LlmStreamEvent| -> bool {
        if terminal_sent {
            return true;
        }
        if ev.is_terminal() {
            terminal_sent = true;
        }
        on_event(ev);
        terminal_sent
    };

    let client = match build_http_client(proxy_mode, proxy_url, timeout_secs) {
        Ok(c) => c,
        Err(MewseError::Llm {
            kind,
            status,
            message,
            retryable,
        }) => {
            emit(LlmStreamEvent::Error {
                kind,
                status,
                message,
                retryable,
            });
            return;
        }
        Err(err) => {
            emit(LlmStreamEvent::Error {
                kind: LlmErrorKind::InvalidConfig,
                status: None,
                message: err.to_string(),
                retryable: false,
            });
            return;
        }
    };

    let idle_timeout = Duration::from_secs(u64::from(
        timeout_secs.clamp(MIN_TIMEOUT_SECS, MAX_TIMEOUT_SECS),
    ));

    let mut include_stream_options = profile.protocol == LlmProtocol::OpenaiChat;
    let mut retried_without_stream_options = false;

    let mut response = loop {
        let prepared = match build_http_request(profile, req, include_stream_options) {
            Ok(p) => p,
            Err(MewseError::Llm {
                kind,
                status,
                message,
                retryable,
            }) => {
                emit(LlmStreamEvent::Error {
                    kind,
                    status,
                    message,
                    retryable,
                });
                return;
            }
            Err(err) => {
                emit(LlmStreamEvent::Error {
                    kind: LlmErrorKind::InvalidConfig,
                    status: None,
                    message: err.to_string(),
                    retryable: false,
                });
                return;
            }
        };

        let resp = match send_with_cancel(&client, &prepared, idle_timeout, &cancel).await {
            Ok(r) => r,
            Err(term_ev) => {
                emit(term_ev);
                return;
            }
        };

        let status = resp.status();
        if status.is_success() {
            break resp;
        }

        let status_code = status.as_u16();
        let Some(body_text) = read_error_body_with_cancel(resp, &cancel).await else {
            emit(LlmStreamEvent::Cancelled);
            return;
        };

        if profile.protocol == LlmProtocol::OpenaiChat
            && include_stream_options
            && !retried_without_stream_options
            && should_retry_without_stream_options(status_code, &body_text)
        {
            include_stream_options = false;
            retried_without_stream_options = true;
            continue;
        }

        let (kind, message, retryable) = map_http_status(status_code, &body_text);
        emit(LlmStreamEvent::Error {
            kind,
            status: Some(status_code),
            message,
            retryable,
        });
        return;
    };

    let mut decoder = SseDecoder::new();
    let mut parser = ProtocolStreamParser::new(profile.protocol);

    loop {
        let next_chunk = tokio::select! {
            biased;
            _ = cancel.notified() => {
                emit(LlmStreamEvent::Cancelled);
                return;
            }
            res = tokio::time::timeout(idle_timeout, response.chunk()) => match res {
                Ok(Ok(Some(chunk))) => chunk,
                Ok(Ok(None)) => break,
                Ok(Err(err)) => {
                    let (kind, message, retryable) = map_reqwest_error(&err);
                    emit(LlmStreamEvent::Error {
                        kind,
                        status: err.status().map(|s| s.as_u16()),
                        message,
                        retryable,
                    });
                    return;
                }
                Err(_) => {
                    emit(LlmStreamEvent::Error {
                        kind: LlmErrorKind::Timeout,
                        status: None,
                        message: "请求超时，请检查网络或适当调大超时时间".to_string(),
                        retryable: true,
                    });
                    return;
                }
            }
        };

        for sse_ev in decoder.push(&next_chunk) {
            for ev in parser.handle_event(&sse_ev) {
                if emit(ev) {
                    return;
                }
            }
        }
    }

    for sse_ev in decoder.finish() {
        for ev in parser.handle_event(&sse_ev) {
            if emit(ev) {
                return;
            }
        }
    }

    for ev in parser.finish() {
        if emit(ev) {
            return;
        }
    }

    emit(LlmStreamEvent::Done {
        finish_reason: None,
    });
}

/// 一键「测试连接」：发送最小成本真实流式探针（收到首个有效帧即断流省 Token）。
pub async fn test_connection(
    profile: &LlmProviderProfile,
    proxy_mode: LlmProxyMode,
    proxy_url: Option<&str>,
    timeout_secs: u32,
    cancel: Arc<Notify>,
) -> LlmTestResult {
    let start = Instant::now();
    let resolved_url = match crate::llm::endpoint::resolve_endpoint_url(
        profile.protocol,
        &profile.base_url,
        profile.use_exact_endpoint,
    ) {
        Ok(url) => url,
        Err(MewseError::Llm { kind, message, .. }) => {
            return LlmTestResult {
                ok: false,
                latency_ms: start.elapsed().as_millis() as u64,
                resolved_url: profile.base_url.clone(),
                model_echo: None,
                preview: None,
                error_kind: Some(kind),
                error_message: Some(message),
            };
        }
        Err(err) => {
            return LlmTestResult {
                ok: false,
                latency_ms: start.elapsed().as_millis() as u64,
                resolved_url: profile.base_url.clone(),
                model_echo: None,
                preview: None,
                error_kind: Some(LlmErrorKind::InvalidConfig),
                error_message: Some(err.to_string()),
            };
        }
    };

    let probe_timeout = timeout_secs.clamp(MIN_TIMEOUT_SECS, TEST_CONNECTION_TIMEOUT_CAP_SECS);
    let probe_req = LlmRequest {
        profile_id: Some(profile.id.clone()),
        system_prompt: None,
        messages: vec![LlmMessage {
            role: LlmMessageRole::User,
            content: "hi".to_string(),
        }],
        temperature: Some(0.0),
        max_tokens: Some(16),
    };

    let mut ok = false;
    let mut preview = String::new();
    let mut error_kind = None;
    let mut error_message = None;
    let cancel_trigger = cancel.clone();

    execute_stream(
        profile,
        proxy_mode,
        proxy_url,
        probe_timeout,
        &probe_req,
        cancel,
        |ev| match ev {
            LlmStreamEvent::TextDelta { text } => {
                ok = true;
                if preview.chars().count() < 60 {
                    preview.push_str(&text);
                }
                cancel_trigger.notify_waiters();
            }
            LlmStreamEvent::ThinkingDelta { text } => {
                ok = true;
                if preview.is_empty() && !text.is_empty() {
                    preview.push_str(&text.chars().take(40).collect::<String>());
                }
                cancel_trigger.notify_waiters();
            }
            LlmStreamEvent::Done { .. } => {
                ok = true;
            }
            LlmStreamEvent::Error { kind, message, .. } => {
                if !ok {
                    error_kind = Some(kind);
                    error_message = Some(message);
                }
            }
            LlmStreamEvent::Cancelled => {
                if !ok {
                    error_kind = Some(LlmErrorKind::Cancelled);
                    error_message = Some("已取消测试连接".to_string());
                }
            }
            LlmStreamEvent::Usage { .. } => {}
        },
    )
    .await;

    let preview_trimmed = preview.trim();
    LlmTestResult {
        ok,
        latency_ms: start.elapsed().as_millis() as u64,
        resolved_url,
        model_echo: Some(profile.model.clone()),
        preview: if preview_trimmed.is_empty() {
            None
        } else {
            Some(preview_trimmed.chars().take(60).collect())
        },
        error_kind: if ok { None } else { error_kind },
        error_message: if ok { None } else { error_message },
    }
}

fn models_error(
    resolved_url: String,
    kind: LlmErrorKind,
    message: impl Into<String>,
) -> LlmListModelsResult {
    LlmListModelsResult {
        ok: false,
        resolved_url,
        models: Vec::new(),
        error_kind: Some(kind),
        error_message: Some(message.into()),
    }
}

/// 解析常见 `/models` 响应体（兼容 OpenAI / DeepSeek / Anthropic / OneAPI / Ollama 格式）。
pub(crate) fn parse_models_response(body: &str) -> std::result::Result<Vec<LlmModelInfo>, String> {
    let json = serde_json::from_str::<Value>(body.trim())
        .map_err(|_| "无法解析模型列表响应，请检查接口地址或手动输入模型 ID".to_string())?;

    let items = json
        .get("data")
        .and_then(Value::as_array)
        .or_else(|| json.get("models").and_then(Value::as_array))
        .or_else(|| json.as_array());

    let Some(items) = items else {
        if json.get("error").is_some() {
            let detail =
                extract_error_summary(body).unwrap_or_else(|| "模型列表接口返回错误".to_string());
            return Err(detail);
        }
        return Err("模型列表响应格式不受支持，可手动输入模型 ID".to_string());
    };

    let mut seen = HashSet::new();
    let mut models = Vec::with_capacity(items.len());
    for item in items {
        let info = match item {
            Value::String(raw) => {
                let id = raw.trim();
                if id.is_empty() {
                    continue;
                }
                LlmModelInfo {
                    id: id.to_string(),
                    display_name: None,
                    owned_by: None,
                }
            }
            Value::Object(map) => {
                let Some(id) = map
                    .get("id")
                    .and_then(Value::as_str)
                    .or_else(|| map.get("name").and_then(Value::as_str))
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                else {
                    continue;
                };
                let display_name = map
                    .get("display_name")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty() && *s != id)
                    .map(ToOwned::to_owned);
                let owned_by = map
                    .get("owned_by")
                    .and_then(Value::as_str)
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                    .map(ToOwned::to_owned);
                LlmModelInfo {
                    id: id.to_string(),
                    display_name,
                    owned_by,
                }
            }
            _ => continue,
        };
        if seen.insert(info.id.clone()) {
            models.push(info);
        }
    }

    models.sort_by(|a, b| {
        a.id.to_ascii_lowercase()
            .cmp(&b.id.to_ascii_lowercase())
            .then_with(|| a.id.cmp(&b.id))
    });
    Ok(models)
}

fn build_models_headers(
    protocol: LlmProtocol,
    api_key: &str,
    custom_headers: &[LlmHeader],
) -> Result<HeaderMap> {
    let mut defaults = vec![LlmHeader {
        name: "Accept".to_string(),
        value: "application/json".to_string(),
    }];
    let key = api_key.trim();
    match protocol {
        LlmProtocol::OpenaiChat | LlmProtocol::OpenaiResponses => {
            if !key.is_empty() {
                defaults.push(LlmHeader {
                    name: "Authorization".to_string(),
                    value: format!("Bearer {key}"),
                });
            }
        }
        LlmProtocol::AnthropicMessages => {
            defaults.push(LlmHeader {
                name: "anthropic-version".to_string(),
                value: DEFAULT_ANTHROPIC_VERSION.to_string(),
            });
            if !key.is_empty() {
                defaults.push(LlmHeader {
                    name: "x-api-key".to_string(),
                    value: key.to_string(),
                });
            }
        }
    }
    let validated = validate_custom_headers(custom_headers)?;
    let merged = merge_headers(defaults, &validated);
    to_header_map(&merged)
}

async fn read_body_bounded(
    mut resp: reqwest::Response,
    max_bytes: usize,
) -> std::result::Result<String, (LlmErrorKind, String)> {
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|err| {
        let (kind, message, _) = map_reqwest_error(&err);
        (kind, message)
    })? {
        if buf.len().saturating_add(chunk.len()) > max_bytes {
            return Err((
                LlmErrorKind::ProtocolError,
                "模型列表响应体积过大，请检查接口地址或手动输入模型 ID".to_string(),
            ));
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(String::from_utf8_lossy(&buf).into_owned())
}

/// 从远端 `/models` 接口拉取可用模型列表。
#[allow(clippy::too_many_arguments)]
pub async fn list_models(
    protocol: LlmProtocol,
    base_url: &str,
    use_exact_endpoint: bool,
    api_key: &str,
    custom_headers: &[LlmHeader],
    proxy_mode: LlmProxyMode,
    proxy_url: Option<&str>,
    timeout_secs: u32,
) -> LlmListModelsResult {
    let resolved_url = match resolve_models_url(base_url, use_exact_endpoint) {
        Ok(url) => url,
        Err(MewseError::Llm { kind, message, .. }) => {
            return models_error(base_url.trim().to_string(), kind, message);
        }
        Err(err) => {
            return models_error(
                base_url.trim().to_string(),
                LlmErrorKind::InvalidConfig,
                err.to_string(),
            );
        }
    };

    let header_map = match build_models_headers(protocol, api_key, custom_headers) {
        Ok(map) => map,
        Err(MewseError::Llm { kind, message, .. }) => {
            return models_error(resolved_url, kind, message);
        }
        Err(err) => {
            return models_error(resolved_url, LlmErrorKind::InvalidConfig, err.to_string());
        }
    };

    let fetch_timeout_secs = timeout_secs.clamp(MIN_TIMEOUT_SECS, MODELS_FETCH_TIMEOUT_CAP_SECS);
    let client = match build_http_client(proxy_mode, proxy_url, fetch_timeout_secs) {
        Ok(c) => c,
        Err(MewseError::Llm { kind, message, .. }) => {
            return models_error(resolved_url, kind, message);
        }
        Err(err) => {
            return models_error(resolved_url, LlmErrorKind::InvalidConfig, err.to_string());
        }
    };

    let fetch_timeout = Duration::from_secs(u64::from(fetch_timeout_secs));
    let response = match tokio::time::timeout(
        fetch_timeout,
        client.get(&resolved_url).headers(header_map).send(),
    )
    .await
    {
        Ok(Ok(resp)) => resp,
        Ok(Err(err)) => {
            let (kind, message, _) = map_reqwest_error(&err);
            return models_error(resolved_url, kind, message);
        }
        Err(_) => {
            return models_error(
                resolved_url,
                LlmErrorKind::Timeout,
                "获取模型列表超时，请检查网络或手动输入模型 ID",
            );
        }
    };

    let status = response.status();
    if !status.is_success() {
        let code = status.as_u16();
        let body = tokio::time::timeout(Duration::from_secs(5), response.bytes())
            .await
            .ok()
            .and_then(|res| res.ok())
            .map(|b| String::from_utf8_lossy(&b).into_owned())
            .unwrap_or_default();
        if code == 404 {
            return models_error(
                resolved_url,
                LlmErrorKind::NotFound,
                "当前接口未提供模型列表（404），可手动输入模型 ID",
            );
        }
        let (kind, message, _) = map_http_status(code, &body);
        return models_error(resolved_url, kind, message);
    }

    let body = match tokio::time::timeout(
        fetch_timeout,
        read_body_bounded(response, MAX_MODELS_RESPONSE_BYTES),
    )
    .await
    {
        Ok(Ok(text)) => text,
        Ok(Err((kind, message))) => return models_error(resolved_url, kind, message),
        Err(_) => {
            return models_error(
                resolved_url,
                LlmErrorKind::Timeout,
                "读取模型列表超时，请稍后重试或手动输入模型 ID",
            );
        }
    };

    match parse_models_response(&body) {
        Ok(models) => LlmListModelsResult {
            ok: true,
            resolved_url,
            models,
            error_kind: None,
            error_message: None,
        },
        Err(message) => models_error(resolved_url, LlmErrorKind::ProtocolError, message),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_openai_anthropic_ollama_and_bare_model_lists() {
        let openai = r#"{"object":"list","data":[{"id":"gpt-4o-mini","owned_by":"openai"},{"id":"claude-3-5-sonnet"},{"id":"gpt-4o-mini"}]}"#;
        let parsed = parse_models_response(openai).unwrap();
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].id, "claude-3-5-sonnet");
        assert_eq!(parsed[1].id, "gpt-4o-mini");
        assert_eq!(parsed[1].owned_by.as_deref(), Some("openai"));

        let anthropic = r#"{"data":[{"id":"claude-sonnet-4-20250514","display_name":"Claude Sonnet 4"},{"id":"claude-3-haiku","display_name":"claude-3-haiku"}]}"#;
        let parsed_ant = parse_models_response(anthropic).unwrap();
        assert_eq!(parsed_ant[0].display_name, None);
        assert_eq!(
            parsed_ant[1].display_name.as_deref(),
            Some("Claude Sonnet 4")
        );

        let ollama = r#"{"models":[{"name":"qwen2.5:7b"},{"name":"deepseek-r1:8b"}]}"#;
        let parsed_ol = parse_models_response(ollama).unwrap();
        assert_eq!(parsed_ol[0].id, "deepseek-r1:8b");
        assert_eq!(parsed_ol[1].id, "qwen2.5:7b");

        let bare = r#"["b-model","a-model","  "]"#;
        let parsed_bare = parse_models_response(bare).unwrap();
        assert_eq!(parsed_bare.len(), 2);
        assert_eq!(parsed_bare[0].id, "a-model");

        let err_200 = r#"{"error":{"message":"invalid token"}}"#;
        assert_eq!(parse_models_response(err_200).unwrap_err(), "invalid token");
    }
}
