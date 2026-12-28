//! URL 规范化、三协议智能路径补齐、自定义请求头与代理地址校验。

use regex::Regex;
use reqwest::header::{HeaderName, HeaderValue};
use reqwest::Url;
use std::sync::OnceLock;

use crate::error::{MewseError, Result};
use crate::llm::types::{LlmErrorKind, LlmHeader, LlmProtocol, LlmProxyMode};

fn version_suffix_regex() -> &'static Regex {
    static RE: OnceLock<Regex> = OnceLock::new();
    RE.get_or_init(|| match Regex::new(r"/v[0-9]+$") {
        Ok(re) => re,
        Err(_) => unreachable!("静态版本号正则必须合法"),
    })
}

fn invalid_config(message: impl Into<String>) -> MewseError {
    MewseError::llm(LlmErrorKind::InvalidConfig, None, message, false)
}

const KNOWN_INFERENCE_SUFFIXES: [&str; 3] = ["/chat/completions", "/responses", "/messages"];

fn parse_http_url(base_url: &str) -> Result<(String, Url)> {
    let trimmed = base_url.trim();
    if trimmed.is_empty() {
        return Err(invalid_config("接口地址不能为空"));
    }

    let parsed =
        Url::parse(trimmed).map_err(|e| invalid_config(format!("接口地址格式不合法：{e}")))?;

    if !matches!(parsed.scheme(), "http" | "https") {
        return Err(invalid_config(format!(
            "仅支持 http:// 或 https:// 接口地址，当前协议为 {}://",
            parsed.scheme()
        )));
    }

    if parsed.host_str().map_or(true, str::is_empty) {
        return Err(invalid_config("接口地址缺少有效主机名"));
    }

    Ok((trimmed.to_string(), parsed))
}

/// 判断两个接口地址是否同源（协议 + 主机名 + 端口一致）。
///
/// 用于自动拉取模型列表时守卫已保存密钥，避免切换至其他域名时误发原密钥。
pub fn is_same_origin(a: &str, b: &str) -> bool {
    let (Ok(url_a), Ok(url_b)) = (Url::parse(a.trim()), Url::parse(b.trim())) else {
        return false;
    };
    let Some(host_a) = url_a.host_str() else {
        return false;
    };
    let Some(host_b) = url_b.host_str() else {
        return false;
    };
    url_a.scheme().eq_ignore_ascii_case(url_b.scheme())
        && host_a.eq_ignore_ascii_case(host_b)
        && url_a.port_or_known_default() == url_b.port_or_known_default()
}

/// 校验并解析最终请求的完整端点 URL。
///
/// - 仅允许 `http://`（兼容本地 Ollama / LM Studio）与 `https://`；
/// - `use_exact_endpoint == true`：去首尾空白后原样返回；
/// - 默认智能补齐（剥离尾部 `/` 后判断）：
///   - 已以目标后缀结尾（`/chat/completions` / `/responses` / `/messages`）→ 保持不变；
///   - 路径末尾匹配 `/v[0-9]+$`（兼容 `/v1`、`/api/paas/v4`、`/compatible-mode/v1`）→ 拼接目标后缀；
///   - 其他路径 → 拼接 `/v1` + 目标后缀。
pub fn resolve_endpoint_url(
    protocol: LlmProtocol,
    base_url: &str,
    use_exact_endpoint: bool,
) -> Result<String> {
    let (trimmed, mut url) = parse_http_url(base_url)?;

    if use_exact_endpoint {
        return Ok(trimmed);
    }

    let suffix = protocol.endpoint_suffix();
    let path_trimmed = url.path().trim_end_matches('/').to_string();

    if path_trimmed.ends_with(suffix) {
        url.set_path(&path_trimmed);
    } else if version_suffix_regex().is_match(&path_trimmed) {
        url.set_path(&format!("{path_trimmed}{suffix}"));
    } else if path_trimmed.is_empty() {
        url.set_path(&format!("/v1{suffix}"));
    } else {
        url.set_path(&format!("{path_trimmed}/v1{suffix}"));
    }

    Ok(url.to_string())
}

/// 校验并推断 `/models` 可用模型列表端点 URL。
///
/// - 剥离尾部 `/` 后判断：
///   - 已以 `/models` 结尾 → 保持不变；
///   - 以已知推理后缀（`/chat/completions` / `/responses` / `/messages`）结尾 → 替换为 `/models`；
///   - 路径末尾匹配 `/v[0-9]+$`（如 `/v1`、`/api/paas/v4`）→ 拼接 `/models`；
///   - `use_exact_endpoint == true` 且不匹配上述规则 → 返回 `InvalidConfig`，避免向未知路径发起探测；
///   - 其他路径 → 拼接 `/v1/models`。
pub fn resolve_models_url(base_url: &str, use_exact_endpoint: bool) -> Result<String> {
    let (_trimmed, mut url) = parse_http_url(base_url)?;
    let path_trimmed = url.path().trim_end_matches('/').to_string();

    if path_trimmed.ends_with("/models") {
        url.set_path(&path_trimmed);
        return Ok(url.to_string());
    }

    if let Some(prefix) = KNOWN_INFERENCE_SUFFIXES
        .iter()
        .find_map(|suffix| path_trimmed.strip_suffix(suffix))
    {
        url.set_path(&format!("{prefix}/models"));
        return Ok(url.to_string());
    }

    if version_suffix_regex().is_match(&path_trimmed) {
        url.set_path(&format!("{path_trimmed}/models"));
        return Ok(url.to_string());
    }

    if use_exact_endpoint {
        return Err(invalid_config(
            "已启用原样完整端点，无法自动推断模型列表地址",
        ));
    }

    if path_trimmed.is_empty() {
        url.set_path("/v1/models");
    } else {
        url.set_path(&format!("{path_trimmed}/v1/models"));
    }

    Ok(url.to_string())
}

/// 过滤空白并校验自定义 HTTP 请求头名称与取值合法性。
pub fn validate_custom_headers(headers: &[LlmHeader]) -> Result<Vec<LlmHeader>> {
    let mut result = Vec::with_capacity(headers.len());
    for header in headers {
        let name = header.name.trim();
        let value = header.value.trim();
        if name.is_empty() && value.is_empty() {
            continue;
        }
        if name.is_empty() {
            return Err(invalid_config("自定义请求头名称不能为空"));
        }
        HeaderName::from_bytes(name.as_bytes())
            .map_err(|_| invalid_config(format!("自定义请求头名称不合法：{name}")))?;
        HeaderValue::from_str(value)
            .map_err(|_| invalid_config(format!("自定义请求头「{name}」取值包含非法字符")))?;
        result.push(LlmHeader {
            name: name.to_string(),
            value: value.to_string(),
        });
    }
    Ok(result)
}

/// 校验网络代理配置；在 `Manual` 模式下要求代理 URL 非空且可被 `reqwest::Proxy::all` 解析。
pub fn validate_proxy_url(
    proxy_mode: LlmProxyMode,
    proxy_url: Option<&str>,
) -> Result<Option<String>> {
    let cleaned = proxy_url
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned);

    if proxy_mode == LlmProxyMode::Manual {
        let Some(ref raw) = cleaned else {
            return Err(invalid_config("手动代理模式下代理地址不能为空"));
        };
        let parsed =
            Url::parse(raw).map_err(|e| invalid_config(format!("代理地址格式不合法：{e}")))?;
        if !matches!(
            parsed.scheme(),
            "http" | "https" | "socks5" | "socks5h" | "socks4" | "socks4a"
        ) {
            return Err(invalid_config(format!(
                "不支持的代理协议：{}://",
                parsed.scheme()
            )));
        }
        reqwest::Proxy::all(raw).map_err(|e| invalid_config(format!("代理地址不可用：{e}")))?;
    }

    Ok(cleaned)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn resolves_openai_chat_endpoints_across_common_forms() {
        let p = LlmProtocol::OpenaiChat;
        assert_eq!(
            resolve_endpoint_url(p, "https://api.openai.com", false).unwrap(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            resolve_endpoint_url(p, "https://api.openai.com/", false).unwrap(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            resolve_endpoint_url(p, "https://api.openai.com/v1", false).unwrap(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            resolve_endpoint_url(p, "https://api.openai.com/v1/", false).unwrap(),
            "https://api.openai.com/v1/chat/completions"
        );
        assert_eq!(
            resolve_endpoint_url(p, "https://open.bigmodel.cn/api/paas/v4", false).unwrap(),
            "https://open.bigmodel.cn/api/paas/v4/chat/completions"
        );
        assert_eq!(
            resolve_endpoint_url(
                p,
                "https://dashscope.aliyuncs.com/compatible-mode/v1/",
                false
            )
            .unwrap(),
            "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"
        );
        assert_eq!(
            resolve_endpoint_url(
                p,
                "https://relay.example.com/custom/chat/completions/",
                false
            )
            .unwrap(),
            "https://relay.example.com/custom/chat/completions"
        );
        assert_eq!(
            resolve_endpoint_url(p, "http://127.0.0.1:11434", false).unwrap(),
            "http://127.0.0.1:11434/v1/chat/completions"
        );
        assert_eq!(
            resolve_endpoint_url(p, "https://proxy.local/my-endpoint?api-version=2025", true)
                .unwrap(),
            "https://proxy.local/my-endpoint?api-version=2025"
        );
    }

    #[test]
    fn resolves_responses_and_anthropic_endpoints() {
        assert_eq!(
            resolve_endpoint_url(
                LlmProtocol::OpenaiResponses,
                "https://api.openai.com",
                false
            )
            .unwrap(),
            "https://api.openai.com/v1/responses"
        );
        assert_eq!(
            resolve_endpoint_url(
                LlmProtocol::OpenaiResponses,
                "https://api.openai.com/v1",
                false
            )
            .unwrap(),
            "https://api.openai.com/v1/responses"
        );
        assert_eq!(
            resolve_endpoint_url(
                LlmProtocol::OpenaiResponses,
                "https://relay.example.com/responses",
                false
            )
            .unwrap(),
            "https://relay.example.com/responses"
        );
        assert_eq!(
            resolve_endpoint_url(
                LlmProtocol::AnthropicMessages,
                "https://api.anthropic.com",
                false
            )
            .unwrap(),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            resolve_endpoint_url(
                LlmProtocol::AnthropicMessages,
                "https://api.anthropic.com/v1/",
                false
            )
            .unwrap(),
            "https://api.anthropic.com/v1/messages"
        );
        assert_eq!(
            resolve_endpoint_url(
                LlmProtocol::AnthropicMessages,
                "https://relay.example.com/v2/messages",
                false
            )
            .unwrap(),
            "https://relay.example.com/v2/messages"
        );
    }

    #[test]
    fn rejects_invalid_schemes_and_empty_urls() {
        for bad in [
            "",
            "   ",
            "file:///etc/passwd",
            "ftp://example.com",
            "not-a-url",
        ] {
            assert!(resolve_endpoint_url(LlmProtocol::OpenaiChat, bad, false).is_err());
        }
        assert!(resolve_endpoint_url(LlmProtocol::OpenaiChat, "file:///tmp/x", true).is_err());
    }

    #[test]
    fn validates_custom_headers_and_skips_blank_rows() {
        let cleaned = validate_custom_headers(&[
            LlmHeader {
                name: "  ".into(),
                value: "".into(),
            },
            LlmHeader {
                name: " X-Custom-Key ".into(),
                value: " abc123 ".into(),
            },
        ])
        .unwrap();
        assert_eq!(cleaned.len(), 1);
        assert_eq!(cleaned[0].name, "X-Custom-Key");
        assert_eq!(cleaned[0].value, "abc123");

        assert!(validate_custom_headers(&[LlmHeader {
            name: "".into(),
            value: "val".into(),
        }])
        .is_err());
        assert!(validate_custom_headers(&[LlmHeader {
            name: "Bad Header Name".into(),
            value: "val".into(),
        }])
        .is_err());
    }

    #[test]
    fn validates_manual_proxy_url() {
        assert_eq!(
            validate_proxy_url(LlmProxyMode::System, None).unwrap(),
            None
        );
        assert_eq!(
            validate_proxy_url(LlmProxyMode::Direct, Some("http://127.0.0.1:7890")).unwrap(),
            Some("http://127.0.0.1:7890".to_string())
        );
        assert!(validate_proxy_url(LlmProxyMode::Manual, Some("  ")).is_err());
        assert!(validate_proxy_url(LlmProxyMode::Manual, Some("ftp://127.0.0.1:21")).is_err());
        assert_eq!(
            validate_proxy_url(LlmProxyMode::Manual, Some("http://127.0.0.1:7890")).unwrap(),
            Some("http://127.0.0.1:7890".to_string())
        );
    }

    #[test]
    fn resolves_models_endpoints_and_checks_same_origin() {
        assert_eq!(
            resolve_models_url("https://cn.sidrune.ai", false).unwrap(),
            "https://cn.sidrune.ai/v1/models"
        );
        assert_eq!(
            resolve_models_url("https://api.openai.com/v1/", false).unwrap(),
            "https://api.openai.com/v1/models"
        );
        assert_eq!(
            resolve_models_url("https://open.bigmodel.cn/api/paas/v4", false).unwrap(),
            "https://open.bigmodel.cn/api/paas/v4/models"
        );
        assert_eq!(
            resolve_models_url("https://dashscope.aliyuncs.com/compatible-mode", false).unwrap(),
            "https://dashscope.aliyuncs.com/compatible-mode/v1/models"
        );
        assert_eq!(
            resolve_models_url("https://relay.example.com/custom/chat/completions/", false)
                .unwrap(),
            "https://relay.example.com/custom/models"
        );
        assert_eq!(
            resolve_models_url("https://relay.example.com/custom/responses", true).unwrap(),
            "https://relay.example.com/custom/models"
        );
        assert_eq!(
            resolve_models_url("https://api.anthropic.com/v1/messages", true).unwrap(),
            "https://api.anthropic.com/v1/models"
        );
        assert_eq!(
            resolve_models_url("https://relay.example.com/v1/models/", false).unwrap(),
            "https://relay.example.com/v1/models"
        );
        assert_eq!(
            resolve_models_url("http://127.0.0.1:11434", false).unwrap(),
            "http://127.0.0.1:11434/v1/models"
        );
        assert!(resolve_models_url("https://", false).is_err());
        assert!(resolve_models_url("https://proxy.local/custom-rpc", true).is_err());

        assert!(is_same_origin(
            "https://cn.sidrune.ai",
            "https://cn.sidrune.ai/v1"
        ));
        assert!(is_same_origin(
            "https://API.OpenAI.com:443/v1",
            "https://api.openai.com"
        ));
        assert!(!is_same_origin(
            "http://api.openai.com",
            "https://api.openai.com"
        ));
        assert!(!is_same_origin(
            "https://api.openai.com",
            "https://other.example.com"
        ));
        assert!(!is_same_origin(
            "http://127.0.0.1:11434",
            "http://127.0.0.1:1234"
        ));
    }
}
