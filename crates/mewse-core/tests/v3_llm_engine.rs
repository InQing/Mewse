//! V3 阶段一 S1-1：基于本地回环 Mock HTTP/SSE Server 的三协议 LLM 引擎集成测试。

use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use mewse_core::llm::{
    LlmCoordinator, LlmErrorKind, LlmHeader, LlmListModelsRequest, LlmMessage, LlmMessageRole,
    LlmNetworkSettingsInput, LlmProfileInput, LlmProtocol, LlmProxyMode, LlmRequest,
    LlmStreamEvent, LlmTestRequest, LlmUsage,
};
use serde_json::Value;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};

#[derive(Debug, Clone)]
struct RecordedHttpRequest {
    path: String,
    headers: Vec<(String, String)>,
    body: String,
}

impl RecordedHttpRequest {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    fn json_body(&self) -> Value {
        serde_json::from_str(&self.body).expect("请求体应为合法 JSON")
    }
}

async fn read_http_request(stream: &mut TcpStream) -> Option<RecordedHttpRequest> {
    let mut buf = Vec::new();
    let mut temp = [0u8; 4096];
    let header_end = loop {
        let n = stream.read(&mut temp).await.ok()?;
        if n == 0 {
            return None;
        }
        buf.extend_from_slice(&temp[..n]);
        if let Some(pos) = buf.windows(4).position(|w| w == b"\r\n\r\n") {
            break pos + 4;
        }
    };

    let head = String::from_utf8_lossy(&buf[..header_end - 4]);
    let mut lines = head.lines();
    let request_line = lines.next()?;
    let path = request_line.split_whitespace().nth(1)?.to_string();

    let mut headers = Vec::new();
    let mut content_length = 0usize;
    for line in lines {
        if let Some((k, v)) = line.split_once(':') {
            let key = k.trim().to_string();
            let val = v.trim().to_string();
            if key.eq_ignore_ascii_case("content-length") {
                content_length = val.parse::<usize>().unwrap_or(0);
            }
            headers.push((key, val));
        }
    }

    let mut body_bytes = buf[header_end..].to_vec();
    while body_bytes.len() < content_length {
        let n = stream.read(&mut temp).await.ok()?;
        if n == 0 {
            break;
        }
        body_bytes.extend_from_slice(&temp[..n]);
    }
    body_bytes.truncate(content_length);

    Some(RecordedHttpRequest {
        path,
        headers,
        body: String::from_utf8_lossy(&body_bytes).into_owned(),
    })
}

async fn spawn_mock_server<F, Fut>(handler: F) -> (String, Arc<Mutex<Vec<RecordedHttpRequest>>>)
where
    F: Fn(TcpStream, RecordedHttpRequest, usize) -> Fut + Send + Sync + 'static,
    Fut: std::future::Future<Output = ()> + Send + 'static,
{
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let recorded = Arc::new(Mutex::new(Vec::new()));
    let recorded_clone = recorded.clone();
    let handler = Arc::new(handler);

    tokio::spawn(async move {
        let mut idx = 0usize;
        while let Ok((mut stream, _)) = listener.accept().await {
            let handler = handler.clone();
            let recorded_clone = recorded_clone.clone();
            let my_idx = idx;
            idx += 1;
            tokio::spawn(async move {
                if let Some(req) = read_http_request(&mut stream).await {
                    if let Ok(mut guard) = recorded_clone.lock() {
                        guard.push(req.clone());
                    }
                    handler(stream, req, my_idx).await;
                }
            });
        }
    });

    (format!("http://{addr}"), recorded)
}

async fn send_sse_headers(stream: &mut TcpStream) {
    let head = "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\nCache-Control: no-cache\r\nConnection: close\r\n\r\n";
    let _ = stream.write_all(head.as_bytes()).await;
}

async fn send_json_error(stream: &mut TcpStream, status: u16, reason: &str, body: &str) {
    let resp = format!(
        "HTTP/1.1 {status} {reason}\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(resp.as_bytes()).await;
}

fn direct_coordinator(dir: &tempfile::TempDir) -> Arc<LlmCoordinator> {
    let coord = Arc::new(LlmCoordinator::new(dir.path()));
    coord
        .update_network_settings(LlmNetworkSettingsInput {
            proxy_mode: LlmProxyMode::Direct,
            proxy_url: None,
            timeout_secs: 30,
        })
        .unwrap();
    coord
}

fn simple_user_req(content: &str) -> LlmRequest {
    LlmRequest {
        profile_id: None,
        system_prompt: Some("你是写作助手缪斯".into()),
        messages: vec![LlmMessage {
            role: LlmMessageRole::User,
            content: content.into(),
        }],
        temperature: Some(0.5),
        max_tokens: None,
    }
}

#[tokio::test]
async fn openai_chat_streams_reasoning_utf8_single_bytes_and_delayed_usage() {
    let (base_url, recorded) = spawn_mock_server(|mut stream, _req, _idx| async move {
        send_sse_headers(&mut stream).await;
        let payload = concat!(
            "data: {\"choices\":[{\"delta\":{\"reasoning_content\":\"先构思\"}}]}\n\n",
            "data: {\"choices\":[{\"delta\":{\"content\":\"你好喵\"},\"finish_reason\":\"stop\"}]}\n\n",
            "data: {\"choices\":[],\"usage\":{\"prompt_tokens\":11,\"completion_tokens\":7,\"total_tokens\":18,\"completion_tokens_details\":{\"reasoning_tokens\":3}}}\n\n",
            "data: [DONE]\n\n"
        );
        // 按单字节切分推送，验证 UTF-8 多字节字符在跨 TCP 分片时不乱码。
        for b in payload.as_bytes() {
            let _ = stream.write_all(&[*b]).await;
        }
        let _ = stream.flush().await;
    })
    .await;

    let dir = tempfile::tempdir().unwrap();
    let coord = direct_coordinator(&dir);
    let view = coord
        .upsert_profile(LlmProfileInput {
            id: None,
            name: "Chat测试".into(),
            protocol: LlmProtocol::OpenaiChat,
            base_url,
            use_exact_endpoint: false,
            model: "deepseek-reasoner".into(),
            api_key: Some("sk-secret-openai-9988".into()),
            clear_api_key: false,
            custom_headers: vec![LlmHeader {
                name: "X-Test".into(),
                value: "ok".into(),
            }],
            temperature: None,
            max_tokens: None,
        })
        .unwrap();

    // Level 1 物理隔离与脱敏校验。
    assert!(coord.config_path().exists());
    assert!(!dir.path().join("app_config.json").exists());
    let view_json = serde_json::to_string(&view).unwrap();
    assert!(!view_json.contains("secret-openai-9988"));
    assert!(view_json.contains("sk-****9988"));

    let ctx = coord.resolve_execution_context(None).unwrap();
    let cancel = coord.register_stream("req-chat").unwrap();
    let mut events = Vec::new();
    coord
        .run_registered_stream(
            "req-chat",
            &ctx,
            &simple_user_req("打个招呼"),
            cancel,
            |ev| events.push(ev),
        )
        .await;

    assert_eq!(coord.active_stream_count(), 0);
    assert_eq!(
        events,
        vec![
            LlmStreamEvent::ThinkingDelta {
                text: "先构思".into()
            },
            LlmStreamEvent::TextDelta {
                text: "你好喵".into()
            },
            LlmStreamEvent::Usage {
                usage: LlmUsage {
                    prompt_tokens: Some(11),
                    completion_tokens: Some(7),
                    total_tokens: Some(18),
                    reasoning_tokens: Some(3),
                }
            },
            LlmStreamEvent::Done {
                finish_reason: Some("stop".into())
            },
        ]
    );

    let reqs = recorded.lock().unwrap();
    assert_eq!(reqs.len(), 1);
    assert_eq!(reqs[0].path, "/v1/chat/completions");
    assert_eq!(
        reqs[0].header("authorization"),
        Some("Bearer sk-secret-openai-9988")
    );
    assert_eq!(reqs[0].header("x-test"), Some("ok"));
    assert_eq!(reqs[0].json_body()["stream_options"]["include_usage"], true);
}

#[tokio::test]
async fn openai_chat_retries_once_without_stream_options_on_400() {
    let (base_url, recorded) = spawn_mock_server(|mut stream, req, _idx| async move {
        let body = req.json_body();
        if body.get("stream_options").is_some() {
            send_json_error(
                &mut stream,
                400,
                "Bad Request",
                r#"{"error":{"message":"Unsupported parameter: stream_options"}}"#,
            )
            .await;
            return;
        }
        send_sse_headers(&mut stream).await;
        let _ = stream
            .write_all(
                b"data: {\"choices\":[{\"delta\":{\"content\":\"\xe5\x9b\x9e\xe9\x80\x80\xe6\x88\x90\xe5\x8a\x9f\"},\"finish_reason\":\"stop\"}]}\n\ndata: [DONE]\n\n",
            )
            .await;
    })
    .await;

    let dir = tempfile::tempdir().unwrap();
    let coord = direct_coordinator(&dir);
    coord
        .upsert_profile(LlmProfileInput {
            id: None,
            name: "兼容旧中转".into(),
            protocol: LlmProtocol::OpenaiChat,
            base_url,
            use_exact_endpoint: false,
            model: "local-qwen".into(),
            api_key: None,
            clear_api_key: false,
            custom_headers: Vec::new(),
            temperature: None,
            max_tokens: None,
        })
        .unwrap();

    let ctx = coord.resolve_execution_context(None).unwrap();
    let cancel = coord.register_stream("req-retry").unwrap();
    let mut events = Vec::new();
    coord
        .run_registered_stream(
            "req-retry",
            &ctx,
            &simple_user_req("测试回退"),
            cancel,
            |ev| events.push(ev),
        )
        .await;

    assert_eq!(
        events,
        vec![
            LlmStreamEvent::TextDelta {
                text: "回退成功".into()
            },
            LlmStreamEvent::Done {
                finish_reason: Some("stop".into())
            },
        ]
    );
    let reqs = recorded.lock().unwrap();
    assert_eq!(reqs.len(), 2);
    assert!(reqs[0].header("authorization").is_none());
    assert!(reqs[0].json_body().get("stream_options").is_some());
    assert!(reqs[1].json_body().get("stream_options").is_none());
}

#[tokio::test]
async fn openai_chat_splits_think_tags_across_sse_chunks() {
    let (base_url, _) = spawn_mock_server(|mut stream, _req, _idx| async move {
        send_sse_headers(&mut stream).await;
        for chunk in ["<th", "ink>推理", "中</thi", "nk>\n正文", "到达"] {
            let line = format!(
                "data: {}\n\n",
                serde_json::json!({ "choices": [{ "delta": { "content": chunk } }] })
            );
            let _ = stream.write_all(line.as_bytes()).await;
        }
        let _ = stream.write_all(b"data: [DONE]\n\n").await;
    })
    .await;

    let dir = tempfile::tempdir().unwrap();
    let coord = direct_coordinator(&dir);
    coord
        .upsert_profile(LlmProfileInput {
            id: None,
            name: "Think标签".into(),
            protocol: LlmProtocol::OpenaiChat,
            base_url,
            use_exact_endpoint: false,
            model: "r1".into(),
            api_key: None,
            clear_api_key: false,
            custom_headers: Vec::new(),
            temperature: None,
            max_tokens: None,
        })
        .unwrap();

    let ctx = coord.resolve_execution_context(None).unwrap();
    let cancel = coord.register_stream("req-think").unwrap();
    let mut thinking = String::new();
    let mut text = String::new();
    coord
        .run_registered_stream(
            "req-think",
            &ctx,
            &simple_user_req("推理一下"),
            cancel,
            |ev| match ev {
                LlmStreamEvent::ThinkingDelta { text: t } => thinking.push_str(&t),
                LlmStreamEvent::TextDelta { text: t } => text.push_str(&t),
                _ => {}
            },
        )
        .await;

    assert_eq!(thinking, "推理中");
    assert_eq!(text, "正文到达");
}

#[tokio::test]
async fn openai_responses_and_anthropic_messages_end_to_end() {
    let (resp_url, resp_recorded) = spawn_mock_server(|mut stream, _req, _idx| async move {
        send_sse_headers(&mut stream).await;
        let payload = concat!(
            "event: response.reasoning_summary_text.delta\n",
            "data: {\"type\":\"response.reasoning_summary_text.delta\",\"delta\":\"思索\"}\n\n",
            "event: response.output_text.delta\n",
            "data: {\"type\":\"response.output_text.delta\",\"delta\":\"雪落无声。\"}\n\n",
            "event: response.completed\n",
            "data: {\"type\":\"response.completed\",\"response\":{\"status\":\"completed\",\"usage\":{\"input_tokens\":8,\"output_tokens\":4,\"total_tokens\":12,\"output_tokens_details\":{\"reasoning_tokens\":1}}}}\n\n"
        );
        let _ = stream.write_all(payload.as_bytes()).await;
    })
    .await;

    let (ant_url, ant_recorded) = spawn_mock_server(|mut stream, _req, _idx| async move {
        send_sse_headers(&mut stream).await;
        let payload = concat!(
            "event: message_start\n",
            "data: {\"type\":\"message_start\",\"message\":{\"usage\":{\"input_tokens\":20}}}\n\n",
            "event: ping\n",
            "data: {\"type\":\"ping\"}\n\n",
            "event: content_block_delta\n",
            "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"thinking_delta\",\"thinking\":\"推敲\"}}\n\n",
            "event: content_block_delta\n",
            "data: {\"type\":\"content_block_delta\",\"delta\":{\"type\":\"text_delta\",\"text\":\"风起长街。\"}}\n\n",
            "event: message_delta\n",
            "data: {\"type\":\"message_delta\",\"delta\":{\"stop_reason\":\"end_turn\"},\"usage\":{\"output_tokens\":6}}\n\n",
            "event: message_stop\n",
            "data: {\"type\":\"message_stop\"}\n\n"
        );
        let _ = stream.write_all(payload.as_bytes()).await;
    })
    .await;

    let dir = tempfile::tempdir().unwrap();
    let coord = direct_coordinator(&dir);
    let resp_cfg = coord
        .upsert_profile(LlmProfileInput {
            id: None,
            name: "Resp".into(),
            protocol: LlmProtocol::OpenaiResponses,
            base_url: resp_url,
            use_exact_endpoint: false,
            model: "o3-mini".into(),
            api_key: Some("sk-resp-key".into()),
            clear_api_key: false,
            custom_headers: Vec::new(),
            temperature: None,
            max_tokens: Some(300),
        })
        .unwrap();
    let resp_id = resp_cfg.default_profile_id.unwrap();

    let r_ctx = coord.resolve_execution_context(Some(&resp_id)).unwrap();
    let cancel = coord.register_stream("req-resp").unwrap();
    let mut r_events = Vec::new();
    coord
        .run_registered_stream(
            "req-resp",
            &r_ctx,
            &simple_user_req("写雪"),
            cancel,
            |ev| r_events.push(ev),
        )
        .await;

    assert_eq!(
        r_events,
        vec![
            LlmStreamEvent::ThinkingDelta {
                text: "思索".into()
            },
            LlmStreamEvent::TextDelta {
                text: "雪落无声。".into()
            },
            LlmStreamEvent::Usage {
                usage: LlmUsage {
                    prompt_tokens: Some(8),
                    completion_tokens: Some(4),
                    total_tokens: Some(12),
                    reasoning_tokens: Some(1),
                }
            },
            LlmStreamEvent::Done {
                finish_reason: Some("completed".into())
            },
        ]
    );
    {
        let reqs = resp_recorded.lock().unwrap();
        assert_eq!(reqs[0].path, "/v1/responses");
        let body = reqs[0].json_body();
        assert_eq!(body["instructions"], "你是写作助手缪斯");
        assert_eq!(body["input"][0]["content"][0]["type"], "input_text");
        assert_eq!(body["max_output_tokens"], 300);
    }

    let ant_cfg = coord
        .upsert_profile(LlmProfileInput {
            id: None,
            name: "Claude".into(),
            protocol: LlmProtocol::AnthropicMessages,
            base_url: ant_url,
            use_exact_endpoint: false,
            model: "claude-sonnet-4".into(),
            api_key: Some("sk-ant-key".into()),
            clear_api_key: false,
            custom_headers: Vec::new(),
            temperature: None,
            max_tokens: None,
        })
        .unwrap();
    let ant_id = ant_cfg.profiles[1].id.clone();

    let a_ctx = coord.resolve_execution_context(Some(&ant_id)).unwrap();
    let cancel = coord.register_stream("req-ant").unwrap();
    let mut a_events = Vec::new();
    let merged_req = LlmRequest {
        profile_id: Some(ant_id),
        system_prompt: Some("全局规则".into()),
        messages: vec![
            LlmMessage {
                role: LlmMessageRole::User,
                content: "第一句".into(),
            },
            LlmMessage {
                role: LlmMessageRole::User,
                content: "第二句".into(),
            },
        ],
        temperature: None,
        max_tokens: None,
    };
    coord
        .run_registered_stream("req-ant", &a_ctx, &merged_req, cancel, |ev| {
            a_events.push(ev)
        })
        .await;

    assert_eq!(
        a_events,
        vec![
            LlmStreamEvent::ThinkingDelta {
                text: "推敲".into()
            },
            LlmStreamEvent::TextDelta {
                text: "风起长街。".into()
            },
            LlmStreamEvent::Usage {
                usage: LlmUsage {
                    prompt_tokens: Some(20),
                    completion_tokens: Some(6),
                    total_tokens: Some(26),
                    reasoning_tokens: None,
                }
            },
            LlmStreamEvent::Done {
                finish_reason: Some("end_turn".into())
            },
        ]
    );
    let reqs = ant_recorded.lock().unwrap();
    assert_eq!(reqs[0].path, "/v1/messages");
    assert_eq!(reqs[0].header("x-api-key"), Some("sk-ant-key"));
    assert_eq!(reqs[0].header("anthropic-version"), Some("2023-06-01"));
    let body = reqs[0].json_body();
    assert_eq!(body["system"], "全局规则");
    assert_eq!(body["max_tokens"], 4096);
    assert_eq!(body["messages"].as_array().unwrap().len(), 1);
    assert_eq!(body["messages"][0]["content"], "第一句\n\n第二句");
}

#[tokio::test]
async fn cancel_stream_aborts_immediately_without_leaking_handle() {
    let (base_url, _) = spawn_mock_server(|mut stream, _req, _idx| async move {
        send_sse_headers(&mut stream).await;
        tokio::time::sleep(Duration::from_secs(10)).await;
    })
    .await;

    let dir = tempfile::tempdir().unwrap();
    let coord = direct_coordinator(&dir);
    coord
        .upsert_profile(LlmProfileInput {
            id: None,
            name: "慢响应".into(),
            protocol: LlmProtocol::OpenaiChat,
            base_url,
            use_exact_endpoint: false,
            model: "slow-model".into(),
            api_key: None,
            clear_api_key: false,
            custom_headers: Vec::new(),
            temperature: None,
            max_tokens: None,
        })
        .unwrap();

    let ctx = coord.resolve_execution_context(None).unwrap();
    let cancel = coord.register_stream("req-cancel").unwrap();
    assert_eq!(coord.active_stream_count(), 1);

    let coord_canceller = coord.clone();
    tokio::spawn(async move {
        tokio::time::sleep(Duration::from_millis(60)).await;
        assert!(coord_canceller.cancel_stream("req-cancel"));
    });

    let start = Instant::now();
    let mut events = Vec::new();
    coord
        .run_registered_stream(
            "req-cancel",
            &ctx,
            &simple_user_req("挂起"),
            cancel,
            |ev| events.push(ev),
        )
        .await;

    assert!(start.elapsed() < Duration::from_millis(310));
    assert_eq!(events, vec![LlmStreamEvent::Cancelled]);
    assert_eq!(coord.active_stream_count(), 0);
}

#[tokio::test]
async fn normalizes_http_error_statuses_and_supports_draft_connection_test() {
    let (base_url, recorded) = spawn_mock_server(|mut stream, req, _idx| async move {
        let model = req.json_body()["model"].as_str().unwrap_or("").to_string();
        match model.as_str() {
            "m-401" => send_json_error(&mut stream, 401, "Unauthorized", "{}").await,
            "m-402" => send_json_error(&mut stream, 402, "Payment Required", "{}").await,
            "m-429" => send_json_error(&mut stream, 429, "Too Many Requests", "{}").await,
            "m-404" => send_json_error(&mut stream, 404, "Not Found", "{}").await,
            "m-500" => send_json_error(&mut stream, 500, "Internal Server Error", "{}").await,
            _ => {
                send_sse_headers(&mut stream).await;
                let _ = stream
                    .write_all(
                        b"data: {\"choices\":[{\"delta\":{\"content\":\"pong\"}}]}\n\ndata: [DONE]\n\n",
                    )
                    .await;
            }
        }
    })
    .await;

    let dir = tempfile::tempdir().unwrap();
    let coord = direct_coordinator(&dir);

    for (model, expected_kind, expected_retry) in [
        ("m-401", LlmErrorKind::Unauthorized, false),
        ("m-402", LlmErrorKind::PaymentRequired, false),
        ("m-429", LlmErrorKind::RateLimited, true),
        ("m-404", LlmErrorKind::NotFound, false),
        ("m-500", LlmErrorKind::ServerError, true),
    ] {
        let cfg = coord
            .upsert_profile(LlmProfileInput {
                id: None,
                name: model.into(),
                protocol: LlmProtocol::OpenaiChat,
                base_url: base_url.clone(),
                use_exact_endpoint: false,
                model: model.into(),
                api_key: None,
                clear_api_key: false,
                custom_headers: Vec::new(),
                temperature: None,
                max_tokens: None,
            })
            .unwrap();
        let pid = cfg.profiles.last().unwrap().id.clone();
        let ctx = coord.resolve_execution_context(Some(&pid)).unwrap();
        let cancel = coord.register_stream(&format!("err-{model}")).unwrap();
        let mut events = Vec::new();
        coord
            .run_registered_stream(
                &format!("err-{model}"),
                &ctx,
                &simple_user_req("err"),
                cancel,
                |ev| events.push(ev),
            )
            .await;

        assert_eq!(events.len(), 1);
        match &events[0] {
            LlmStreamEvent::Error {
                kind, retryable, ..
            } => {
                assert_eq!(*kind, expected_kind);
                assert_eq!(*retryable, expected_retry);
            }
            other => panic!("期望错误事件，实际为 {other:?}"),
        }
    }

    // 测试已存档案测通 + 草稿态不重填密钥继承已存密钥测通。
    let saved_cfg = coord
        .upsert_profile(LlmProfileInput {
            id: None,
            name: "测通档案".into(),
            protocol: LlmProtocol::OpenaiChat,
            base_url: base_url.clone(),
            use_exact_endpoint: false,
            model: "ok-model".into(),
            api_key: Some("sk-keep-me-for-draft".into()),
            clear_api_key: false,
            custom_headers: Vec::new(),
            temperature: None,
            max_tokens: None,
        })
        .unwrap();
    let saved_id = saved_cfg.profiles.last().unwrap().id.clone();

    let saved_res = coord
        .test_connection(LlmTestRequest {
            profile_id: Some(saved_id.clone()),
            draft: None,
        })
        .await
        .unwrap();
    assert!(saved_res.ok);
    assert_eq!(saved_res.preview.as_deref(), Some("pong"));

    let draft_res = coord
        .test_connection(LlmTestRequest {
            profile_id: Some(saved_id),
            draft: Some(LlmProfileInput {
                id: None,
                name: "草稿修改".into(),
                protocol: LlmProtocol::OpenaiChat,
                base_url,
                use_exact_endpoint: false,
                model: "ok-model-v2".into(),
                api_key: None,
                clear_api_key: false,
                custom_headers: Vec::new(),
                temperature: None,
                max_tokens: None,
            }),
        })
        .await
        .unwrap();
    assert!(draft_res.ok);

    let reqs = recorded.lock().unwrap();
    let last = reqs.last().unwrap();
    assert_eq!(
        last.header("authorization"),
        Some("Bearer sk-keep-me-for-draft")
    );
    assert_eq!(last.json_body()["model"], "ok-model-v2");
}

#[tokio::test]
async fn list_models_supports_protocols_same_origin_guard_and_errors() {
    let (primary_url, primary_reqs) = spawn_mock_server(|mut stream, req, _idx| async move {
        if req.path == "/v1/models" && req.header("x-api-key").is_some() {
            let body = r#"{"data":[{"id":"claude-sonnet-4","display_name":"Claude Sonnet 4"},{"id":"claude-haiku"}]}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes()).await;
        } else if req.path == "/v1/models" {
            let body = r#"{"object":"list","data":[{"id":"gpt-4o-mini"},{"id":"deepseek-chat"},{"id":"gpt-4o-mini"}]}"#;
            let resp = format!(
                "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
                body.len()
            );
            let _ = stream.write_all(resp.as_bytes()).await;
        } else {
            send_json_error(&mut stream, 404, "Not Found", r#"{"error":{"message":"missing"}}"#).await;
        }
    })
    .await;

    let (other_origin_url, other_reqs) = spawn_mock_server(|mut stream, _req, _idx| async move {
        let body = r#"{"data":[{"id":"local-model"}]}"#;
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{body}",
            body.len()
        );
        let _ = stream.write_all(resp.as_bytes()).await;
    })
    .await;

    let dir = tempfile::tempdir().unwrap();
    let coord = direct_coordinator(&dir);

    let saved = coord
        .upsert_profile(LlmProfileInput {
            id: None,
            name: "主力".into(),
            protocol: LlmProtocol::OpenaiChat,
            base_url: primary_url.clone(),
            use_exact_endpoint: false,
            model: "deepseek-chat".into(),
            api_key: Some("sk-saved-origin-key".into()),
            clear_api_key: false,
            custom_headers: Vec::new(),
            temperature: None,
            max_tokens: None,
        })
        .unwrap();
    let saved_id = saved.profiles[0].id.clone();

    // 同源（追加 /v1）复用已保存密钥，结果排序去重。
    let openai_res = coord
        .list_models(LlmListModelsRequest {
            profile_id: Some(saved_id.clone()),
            protocol: LlmProtocol::OpenaiChat,
            base_url: format!("{primary_url}/v1"),
            use_exact_endpoint: false,
            api_key: None,
            clear_api_key: false,
            custom_headers: Vec::new(),
        })
        .await
        .unwrap();
    assert!(openai_res.ok);
    assert_eq!(openai_res.resolved_url, format!("{primary_url}/v1/models"));
    let ids: Vec<&str> = openai_res.models.iter().map(|m| m.id.as_str()).collect();
    assert_eq!(ids, vec!["deepseek-chat", "gpt-4o-mini"]);

    // 跨源（不同端口）不得携带原档案已保存密钥。
    let cross_res = coord
        .list_models(LlmListModelsRequest {
            profile_id: Some(saved_id.clone()),
            protocol: LlmProtocol::OpenaiChat,
            base_url: other_origin_url,
            use_exact_endpoint: false,
            api_key: None,
            clear_api_key: false,
            custom_headers: Vec::new(),
        })
        .await
        .unwrap();
    assert!(cross_res.ok);
    assert_eq!(cross_res.models[0].id, "local-model");
    assert_eq!(
        other_reqs.lock().unwrap()[0].header("authorization"),
        None,
        "跨源自动拉取模型列表严禁携带其他域名的已保存密钥"
    );

    // Anthropic 协议携带 x-api-key 与自定义版本头覆盖。
    let ant_res = coord
        .list_models(LlmListModelsRequest {
            profile_id: None,
            protocol: LlmProtocol::AnthropicMessages,
            base_url: primary_url.clone(),
            use_exact_endpoint: false,
            api_key: Some("sk-ant-test".into()),
            clear_api_key: false,
            custom_headers: vec![LlmHeader {
                name: "Anthropic-Version".into(),
                value: "2024-06-01".into(),
            }],
        })
        .await
        .unwrap();
    assert!(ant_res.ok);
    assert_eq!(
        ant_res
            .models
            .iter()
            .find(|m| m.id == "claude-sonnet-4")
            .and_then(|m| m.display_name.as_deref()),
        Some("Claude Sonnet 4")
    );

    // 404 错误映射为清晰中文提示。
    let err_res = coord
        .list_models(LlmListModelsRequest {
            profile_id: Some(saved_id),
            protocol: LlmProtocol::OpenaiChat,
            base_url: format!("{primary_url}/missing/v1"),
            use_exact_endpoint: false,
            api_key: None,
            clear_api_key: false,
            custom_headers: Vec::new(),
        })
        .await
        .unwrap();
    assert!(!err_res.ok);
    assert_eq!(err_res.error_kind, Some(LlmErrorKind::NotFound));
    assert!(err_res.error_message.unwrap_or_default().contains("404"));

    let reqs = primary_reqs.lock().unwrap();
    assert_eq!(
        reqs[0].header("authorization"),
        Some("Bearer sk-saved-origin-key")
    );
    assert_eq!(reqs[1].header("x-api-key"), Some("sk-ant-test"));
    assert_eq!(reqs[1].header("anthropic-version"), Some("2024-06-01"));
}
