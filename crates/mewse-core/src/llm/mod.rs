//! V3 阶段一平台无关 LLM 引擎门面：
//! - 独立管理 Level 1 `<app_data_dir>/ai_config.json`（与 `app_config.json` 和书库同步彻底隔离）；
//! - 提供三协议异步流式执行、草稿态一键「测试连接」以及毫秒级在途请求取消表。

pub mod adapters;
pub mod client;
pub mod config;
pub mod endpoint;
pub mod error_map;
pub mod sse;
pub mod types;

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};

use tokio::sync::Notify;

use crate::book::library::current_time_ms;
use crate::error::{MewseError, Result};
use crate::llm::config::{build_profile_from_input, llm_config_path};
use crate::llm::endpoint::is_same_origin;
pub use crate::llm::types::{
    LlmConfig, LlmConfigView, LlmErrorKind, LlmHeader, LlmListModelsRequest, LlmListModelsResult,
    LlmMessage, LlmMessageRole, LlmModelInfo, LlmNetworkSettingsInput, LlmProfileInput,
    LlmProfileView, LlmProtocol, LlmProviderProfile, LlmProxyMode, LlmRequest, LlmStreamEvent,
    LlmTestRequest, LlmTestResult, LlmUsage,
};

struct ActiveStreamGuard<'a> {
    active_streams: &'a Mutex<HashMap<String, Arc<Notify>>>,
    request_id: String,
}

impl Drop for ActiveStreamGuard<'_> {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.active_streams.lock() {
            guard.remove(&self.request_id);
        }
    }
}

/// 单次 LLM 执行上下文（聚合档案与当前网络设置，避免跨层传递长参数列表）。
#[derive(Debug, Clone)]
pub struct LlmExecutionContext {
    pub profile: LlmProviderProfile,
    pub proxy_mode: LlmProxyMode,
    pub proxy_url: Option<String>,
    pub timeout_secs: u32,
}

/// LLM 配置与在途流式请求协调器。
pub struct LlmCoordinator {
    config_path: PathBuf,
    config_lock: Mutex<()>,
    active_streams: Mutex<HashMap<String, Arc<Notify>>>,
}

impl LlmCoordinator {
    /// 基于 `app_data_dir` 创建协调器（实际配置文件位于 `<app_data_dir>/ai_config.json`）。
    pub fn new(app_data_dir: &Path) -> Self {
        Self {
            config_path: llm_config_path(app_data_dir),
            config_lock: Mutex::new(()),
            active_streams: Mutex::new(HashMap::new()),
        }
    }

    pub fn config_path(&self) -> &Path {
        &self.config_path
    }

    fn load_unlocked(&self) -> Result<LlmConfig> {
        LlmConfig::load_or_default(&self.config_path)
    }

    /// 读取完整配置（仅限 Rust 内核内部使用，严禁直接下发前端）。
    pub fn load_config(&self) -> Result<LlmConfig> {
        let _guard = self
            .config_lock
            .lock()
            .map_err(|_| MewseError::internal_io("AI 配置锁已损坏"))?;
        self.load_unlocked()
    }

    /// 读取面向前端的脱敏配置视图。
    pub fn get_config_view(&self) -> Result<LlmConfigView> {
        Ok(self.load_config()?.to_view())
    }

    /// 新建或更新模型档案并返回最新脱敏配置。
    pub fn upsert_profile(&self, input: LlmProfileInput) -> Result<LlmConfigView> {
        let _guard = self
            .config_lock
            .lock()
            .map_err(|_| MewseError::internal_io("AI 配置锁已损坏"))?;
        let mut cfg = self.load_unlocked()?;
        let _ = cfg.upsert_profile(input, current_time_ms())?;
        cfg.save(&self.config_path)?;
        Ok(cfg.to_view())
    }

    /// 删除模型档案并返回最新脱敏配置。
    pub fn delete_profile(&self, profile_id: &str) -> Result<LlmConfigView> {
        let _guard = self
            .config_lock
            .lock()
            .map_err(|_| MewseError::internal_io("AI 配置锁已损坏"))?;
        let mut cfg = self.load_unlocked()?;
        cfg.delete_profile(profile_id)?;
        cfg.save(&self.config_path)?;
        Ok(cfg.to_view())
    }

    /// 切换默认模型档案并返回最新脱敏配置。
    pub fn set_default_profile(&self, profile_id: &str) -> Result<LlmConfigView> {
        let _guard = self
            .config_lock
            .lock()
            .map_err(|_| MewseError::internal_io("AI 配置锁已损坏"))?;
        let mut cfg = self.load_unlocked()?;
        cfg.set_default_profile(profile_id)?;
        cfg.save(&self.config_path)?;
        Ok(cfg.to_view())
    }

    /// 更新网络代理与超时配置并返回最新脱敏配置。
    pub fn update_network_settings(&self, input: LlmNetworkSettingsInput) -> Result<LlmConfigView> {
        let _guard = self
            .config_lock
            .lock()
            .map_err(|_| MewseError::internal_io("AI 配置锁已损坏"))?;
        let mut cfg = self.load_unlocked()?;
        cfg.update_network_settings(input)?;
        cfg.save(&self.config_path)?;
        Ok(cfg.to_view())
    }

    /// 解析用于发起流式请求的档案与网络设置。
    pub fn resolve_execution_context(
        &self,
        profile_id: Option<&str>,
    ) -> Result<LlmExecutionContext> {
        let cfg = self.load_config()?;
        let profile = cfg.resolve_profile(profile_id)?.clone();
        Ok(LlmExecutionContext {
            profile,
            proxy_mode: cfg.proxy_mode,
            proxy_url: cfg.proxy_url,
            timeout_secs: cfg.timeout_secs,
        })
    }

    /// 解析一键「测试连接」使用的档案与网络设置。
    ///
    /// 若传入未保存草稿 `draft` 且未重填密钥，同时指定了 `profile_id`，会自动复用该已存档案的密钥。
    pub fn resolve_profile_for_test(&self, req: LlmTestRequest) -> Result<LlmExecutionContext> {
        let cfg = self.load_config()?;
        let profile = if let Some(draft) = req.draft {
            let fallback_key = req
                .profile_id
                .as_deref()
                .or(draft.id.as_deref())
                .and_then(|id| cfg.profiles.iter().find(|p| p.id == id))
                .map(|p| p.api_key.clone())
                .unwrap_or_default();
            build_profile_from_input(draft, fallback_key, current_time_ms())?
        } else {
            cfg.resolve_profile(req.profile_id.as_deref())?.clone()
        };
        Ok(LlmExecutionContext {
            profile,
            proxy_mode: cfg.proxy_mode,
            proxy_url: cfg.proxy_url,
            timeout_secs: cfg.timeout_secs,
        })
    }

    /// 执行一键「测试连接」。
    pub async fn test_connection(&self, req: LlmTestRequest) -> Result<LlmTestResult> {
        let ctx = self.resolve_profile_for_test(req)?;
        let cancel = Arc::new(Notify::new());
        Ok(client::test_connection(
            &ctx.profile,
            ctx.proxy_mode,
            ctx.proxy_url.as_deref(),
            ctx.timeout_secs,
            cancel,
        )
        .await)
    }

    /// 获取远端 `/models` 可用模型列表。
    ///
    /// 当未传入新密钥且未显式清空时，仅在目标地址与已存档案**同源**的情况下复用原密钥，
    /// 防止自动拉取期间因用户修改域名而误将已保存密钥发往新主机。
    pub async fn list_models(&self, req: LlmListModelsRequest) -> Result<LlmListModelsResult> {
        let cfg = self.load_config()?;
        let api_key = if req.clear_api_key {
            String::new()
        } else if let Some(raw) = req.api_key.as_deref().map(str::trim) {
            if !raw.is_empty() {
                raw.to_string()
            } else {
                same_origin_fallback_key(&cfg, req.profile_id.as_deref(), &req.base_url)
            }
        } else {
            same_origin_fallback_key(&cfg, req.profile_id.as_deref(), &req.base_url)
        };

        Ok(client::list_models(
            req.protocol,
            &req.base_url,
            req.use_exact_endpoint,
            &api_key,
            &req.custom_headers,
            cfg.proxy_mode,
            cfg.proxy_url.as_deref(),
            cfg.timeout_secs,
        )
        .await)
    }

    /// 注册一个在途流式请求的取消句柄。
    pub fn register_stream(&self, request_id: &str) -> Result<Arc<Notify>> {
        let cancel = Arc::new(Notify::new());
        let mut guard = self
            .active_streams
            .lock()
            .map_err(|_| MewseError::internal_io("在途请求表锁已损坏"))?;
        guard.insert(request_id.to_string(), cancel.clone());
        Ok(cancel)
    }

    /// 使用已注册的取消句柄执行流式请求；无论成功/报错/取消均在退出时自动移除表项。
    pub async fn run_registered_stream<F>(
        &self,
        request_id: &str,
        ctx: &LlmExecutionContext,
        req: &LlmRequest,
        cancel: Arc<Notify>,
        on_event: F,
    ) where
        F: FnMut(LlmStreamEvent),
    {
        let _guard = ActiveStreamGuard {
            active_streams: &self.active_streams,
            request_id: request_id.to_string(),
        };
        client::execute_stream(
            &ctx.profile,
            ctx.proxy_mode,
            ctx.proxy_url.as_deref(),
            ctx.timeout_secs,
            req,
            cancel,
            on_event,
        )
        .await;
    }

    /// 主动取消指定在途请求（若已结束则返回 `false`）。
    pub fn cancel_stream(&self, request_id: &str) -> bool {
        let handle = self
            .active_streams
            .lock()
            .ok()
            .and_then(|mut guard| guard.remove(request_id));
        if let Some(cancel) = handle {
            cancel.notify_waiters();
            true
        } else {
            false
        }
    }

    /// 取消全部在途请求（用于主窗口退出清理）。
    pub fn cancel_all(&self) {
        let handles: Vec<Arc<Notify>> = self
            .active_streams
            .lock()
            .ok()
            .map(|mut guard| guard.drain().map(|(_, v)| v).collect())
            .unwrap_or_default();
        for cancel in handles {
            cancel.notify_waiters();
        }
    }

    /// 当前在途流式请求数量（用于测试断言无泄漏）。
    pub fn active_stream_count(&self) -> usize {
        self.active_streams.lock().map(|g| g.len()).unwrap_or(0)
    }
}

fn same_origin_fallback_key(cfg: &LlmConfig, profile_id: Option<&str>, base_url: &str) -> String {
    profile_id
        .and_then(|id| cfg.profiles.iter().find(|p| p.id == id))
        .filter(|saved| is_same_origin(&saved.base_url, base_url))
        .map(|saved| saved.api_key.clone())
        .unwrap_or_default()
}
