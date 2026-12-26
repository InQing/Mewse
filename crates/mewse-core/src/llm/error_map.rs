//! HTTP 状态码与网络异常归一化映射为可读中文错误与重试标记。

use serde_json::Value;

use crate::llm::types::LlmErrorKind;

const MAX_ERROR_SUMMARY_CHARS: usize = 240;

fn truncate_chars(raw: &str, max_chars: usize) -> String {
    let normalized = raw.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut chars = normalized.chars();
    let head: String = chars.by_ref().take(max_chars).collect();
    if chars.next().is_some() {
        format!("{head}…")
    } else {
        head
    }
}

/// 从错误响应体中提取简洁摘要（避免把整页 HTML 网关错误直接暴露给 UI）。
pub fn extract_error_summary(body: &str) -> Option<String> {
    let trimmed = body.trim();
    if trimmed.is_empty() {
        return None;
    }

    if let Ok(json) = serde_json::from_str::<Value>(trimmed) {
        let extracted = json
            .pointer("/error/message")
            .and_then(Value::as_str)
            .or_else(|| json.get("error").and_then(Value::as_str))
            .or_else(|| json.get("message").and_then(Value::as_str))
            .or_else(|| json.get("detail").and_then(Value::as_str));
        if let Some(msg) = extracted {
            let cleaned = truncate_chars(msg, MAX_ERROR_SUMMARY_CHARS);
            if !cleaned.is_empty() {
                return Some(cleaned);
            }
        }
    }

    // 过滤明显 HTML 网页错误响应，只保留简洁回落说明。
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("<!doctype") || lower.starts_with("<html") {
        return None;
    }

    let cleaned = truncate_chars(trimmed, MAX_ERROR_SUMMARY_CHARS);
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// 将 HTTP 状态码与响应体映射为 `(LlmErrorKind, 中文提示, retryable)`。
pub fn map_http_status(status: u16, body: &str) -> (LlmErrorKind, String, bool) {
    let summary = extract_error_summary(body);
    match status {
        401 | 403 => (
            LlmErrorKind::Unauthorized,
            format!("API Key 无效或无权访问该模型（{status}）"),
            false,
        ),
        402 => (
            LlmErrorKind::PaymentRequired,
            "账户余额不足或配额已用尽（402）".to_string(),
            false,
        ),
        429 => (
            LlmErrorKind::RateLimited,
            "请求过于频繁或触发限流，请稍后再试（429）".to_string(),
            true,
        ),
        404 => (
            LlmErrorKind::NotFound,
            "接口地址或模型名称不存在（404），请检查 Base URL 与模型 ID".to_string(),
            false,
        ),
        400 | 422 => {
            let msg = match summary {
                Some(detail) => format!("请求参数被服务拒绝（{status}）：{detail}"),
                None => format!("请求参数被服务拒绝（{status}）"),
            };
            (LlmErrorKind::BadRequest, msg, false)
        }
        500..=599 => (
            LlmErrorKind::ServerError,
            format!("模型服务暂时不可用（{status}）"),
            true,
        ),
        _ => {
            let msg = match summary {
                Some(detail) => format!("请求失败（{status}）：{detail}"),
                None => format!("请求失败（{status}）"),
            };
            (LlmErrorKind::ServerError, msg, status >= 500)
        }
    }
}

/// 将 `reqwest::Error` 映射为 `(LlmErrorKind, 中文提示, retryable)`。
pub fn map_reqwest_error(err: &reqwest::Error) -> (LlmErrorKind, String, bool) {
    if err.is_timeout() {
        return (
            LlmErrorKind::Timeout,
            "请求超时，请检查网络或适当调大超时时间".to_string(),
            true,
        );
    }
    (
        LlmErrorKind::NetworkError,
        "无法连接模型服务，请检查网络或代理设置".to_string(),
        true,
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn extracts_json_and_plain_error_summaries() {
        let openai_err =
            r#"{"error":{"message":"Incorrect API key provided","type":"invalid_request_error"}}"#;
        assert_eq!(
            extract_error_summary(openai_err).as_deref(),
            Some("Incorrect API key provided")
        );
        let msg_err = r#"{"message":"model not found"}"#;
        assert_eq!(
            extract_error_summary(msg_err).as_deref(),
            Some("model not found")
        );
        let html_err = "<!DOCTYPE html><html><body>502 Bad Gateway</body></html>";
        assert_eq!(extract_error_summary(html_err), None);

        let long_text = "错".repeat(300);
        let truncated = extract_error_summary(&long_text).unwrap();
        assert!(truncated.ends_with('…'));
        assert_eq!(truncated.chars().count(), MAX_ERROR_SUMMARY_CHARS + 1);
    }

    #[test]
    fn maps_common_http_status_codes() {
        let (k401, m401, r401) = map_http_status(401, "");
        assert_eq!(k401, LlmErrorKind::Unauthorized);
        assert!(m401.contains("401"));
        assert!(!r401);

        let (k402, _, r402) = map_http_status(402, "");
        assert_eq!(k402, LlmErrorKind::PaymentRequired);
        assert!(!r402);

        let (k429, _, r429) = map_http_status(429, "");
        assert_eq!(k429, LlmErrorKind::RateLimited);
        assert!(r429);

        let (k404, _, r404) = map_http_status(404, "");
        assert_eq!(k404, LlmErrorKind::NotFound);
        assert!(!r404);

        let (k400, m400, r400) = map_http_status(400, r#"{"error":{"message":"bad param"}}"#);
        assert_eq!(k400, LlmErrorKind::BadRequest);
        assert!(m400.contains("bad param"));
        assert!(!r400);

        let (k503, _, r503) = map_http_status(503, "<html></html>");
        assert_eq!(k503, LlmErrorKind::ServerError);
        assert!(r503);
    }
}
