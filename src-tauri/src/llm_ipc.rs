//! V3 阶段一 LLM 引擎与桌宠/缪斯偏好 IPC 命令层。
//!
//! 职责边界：
//! - 所有 HTTP / SSE 请求均通过 [`LlmCoordinator`] 下沉至 `mewse-core`，前端零网络权限；
//! - `llm_start_stream_cmd` 立即返回 `requestId`，后台异步任务经 [`DeltaCoalescer`]
//!   （`24ms` / `64 bytes` 窗口）向全部窗口广播 `llm:stream-event`，保证主窗桌宠与
//!   独立悬浮窗「问问缪斯」实时同步且不打满 WebView IPC；
//! - 脱敏配置视图 `LlmConfigView` 永不含明文 API Key。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use mewse_core::book::library::current_time_ms;
use mewse_core::config::app::{AppConfig, MascotPrefs, MusePrefs};
use mewse_core::error::MewseError;
use mewse_core::llm::{
    LlmConfigView, LlmCoordinator, LlmListModelsRequest, LlmListModelsResult,
    LlmNetworkSettingsInput, LlmProfileInput, LlmRequest, LlmStreamEvent, LlmTestRequest,
    LlmTestResult,
};
use serde::Serialize;
use tauri::Emitter;

use crate::ipc::IpcResult;
use crate::AppState;

static REQUEST_SEQ: AtomicU64 = AtomicU64::new(1);

fn next_request_id() -> String {
    let seq = REQUEST_SEQ.fetch_add(1, Ordering::Relaxed);
    format!("req-{}-{seq}", current_time_ms())
}

const FLUSH_INTERVAL: Duration = Duration::from_millis(24);
const FLUSH_BYTES: usize = 64;

fn join_err(err: tauri::Error) -> MewseError {
    MewseError::internal_io(format!("后台任务执行失败：{err}"))
}

/// 跨窗广播的流式事件信封。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmStreamEnvelope {
    pub request_id: String,
    pub profile_id: String,
    pub event: LlmStreamEvent,
}

/// `llm_start_stream_cmd` 启动回执。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LlmStreamStartResult {
    pub request_id: String,
    pub profile_id: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum PendingKind {
    Thinking,
    Text,
}

/// 连续同类型增量合并节流器（`24ms` 或累计 `>= 64 bytes` 立即刷新）。
#[derive(Debug)]
struct DeltaCoalescer {
    pending_kind: Option<PendingKind>,
    pending_text: String,
    last_emit: Instant,
}

impl DeltaCoalescer {
    fn new(now: Instant) -> Self {
        Self {
            pending_kind: None,
            pending_text: String::new(),
            last_emit: now,
        }
    }

    /// 推入一个事件，返回本轮应立即发送的事件序列（0–2 项）。
    fn push(&mut self, ev: LlmStreamEvent, now: Instant) -> Vec<LlmStreamEvent> {
        match ev {
            LlmStreamEvent::ThinkingDelta { text } => {
                self.push_delta(PendingKind::Thinking, text, now)
            }
            LlmStreamEvent::TextDelta { text } => self.push_delta(PendingKind::Text, text, now),
            other => {
                let mut out = self.flush(now);
                out.push(other);
                self.last_emit = now;
                out
            }
        }
    }

    fn push_delta(&mut self, kind: PendingKind, text: String, now: Instant) -> Vec<LlmStreamEvent> {
        if text.is_empty() {
            return Vec::new();
        }
        let mut out = Vec::new();
        if self.pending_kind.is_some() && self.pending_kind != Some(kind) {
            out.extend(self.flush(now));
        }
        self.pending_kind = Some(kind);
        self.pending_text.push_str(&text);

        if self.pending_text.len() >= FLUSH_BYTES
            || now.saturating_duration_since(self.last_emit) >= FLUSH_INTERVAL
        {
            out.extend(self.flush(now));
        }
        out
    }

    fn flush(&mut self, now: Instant) -> Vec<LlmStreamEvent> {
        let Some(kind) = self.pending_kind.take() else {
            return Vec::new();
        };
        if self.pending_text.is_empty() {
            return Vec::new();
        }
        let text = std::mem::take(&mut self.pending_text);
        self.last_emit = now;
        match kind {
            PendingKind::Thinking => vec![LlmStreamEvent::ThinkingDelta { text }],
            PendingKind::Text => vec![LlmStreamEvent::TextDelta { text }],
        }
    }
}

fn emit_stream_event(
    app: &tauri::AppHandle,
    request_id: &str,
    profile_id: &str,
    ev: LlmStreamEvent,
) {
    let _ = app.emit(
        "llm:stream-event",
        LlmStreamEnvelope {
            request_id: request_id.to_string(),
            profile_id: profile_id.to_string(),
            event: ev,
        },
    );
}

fn persist_and_emit_config(
    app: &tauri::AppHandle,
    state: &AppState,
    cfg: AppConfig,
) -> IpcResult<AppConfig> {
    cfg.save(&state.config_path())?;
    state.set_config(cfg.clone());
    let _ = app;
    Ok(cfg)
}

/// 读取脱敏后的 LLM 配置视图。
#[tauri::command]
pub async fn get_llm_config_cmd(state: tauri::State<'_, AppState>) -> IpcResult<LlmConfigView> {
    let coord = state.llm_coordinator();
    tauri::async_runtime::spawn_blocking(move || coord.get_config_view())
        .await
        .map_err(join_err)?
}

/// 新建或更新模型档案并向全部窗口广播脱敏配置更新。
#[tauri::command]
pub async fn upsert_llm_profile_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    input: LlmProfileInput,
) -> IpcResult<LlmConfigView> {
    let coord = state.llm_coordinator();
    let view = tauri::async_runtime::spawn_blocking(move || coord.upsert_profile(input))
        .await
        .map_err(join_err)??;
    let _ = app.emit("llm:config-updated", &view);
    Ok(view)
}

/// 删除模型档案并广播最新脱敏配置。
#[tauri::command]
pub async fn delete_llm_profile_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    profile_id: String,
) -> IpcResult<LlmConfigView> {
    let coord = state.llm_coordinator();
    let view = tauri::async_runtime::spawn_blocking(move || coord.delete_profile(&profile_id))
        .await
        .map_err(join_err)??;
    let _ = app.emit("llm:config-updated", &view);
    Ok(view)
}

/// 切换默认模型档案并广播最新脱敏配置。
#[tauri::command]
pub async fn set_default_llm_profile_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    profile_id: String,
) -> IpcResult<LlmConfigView> {
    let coord = state.llm_coordinator();
    let view = tauri::async_runtime::spawn_blocking(move || coord.set_default_profile(&profile_id))
        .await
        .map_err(join_err)??;
    let _ = app.emit("llm:config-updated", &view);
    Ok(view)
}

/// 更新代理与超时设置并广播最新脱敏配置。
#[tauri::command]
pub async fn update_llm_network_settings_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    input: LlmNetworkSettingsInput,
) -> IpcResult<LlmConfigView> {
    let coord = state.llm_coordinator();
    let view = tauri::async_runtime::spawn_blocking(move || coord.update_network_settings(input))
        .await
        .map_err(join_err)??;
    let _ = app.emit("llm:config-updated", &view);
    Ok(view)
}

/// 一键「测试连接」（支持已存档案与未保存草稿）。
#[tauri::command]
pub async fn test_llm_connection_cmd(
    state: tauri::State<'_, AppState>,
    request: LlmTestRequest,
) -> IpcResult<LlmTestResult> {
    let coord = state.llm_coordinator();
    coord.test_connection(request).await
}

/// 获取远端 `/models` 接口返回的可用模型列表（无需先填档案名或模型 ID）。
#[tauri::command]
pub async fn list_llm_models_cmd(
    state: tauri::State<'_, AppState>,
    request: LlmListModelsRequest,
) -> IpcResult<LlmListModelsResult> {
    let coord = state.llm_coordinator();
    coord.list_models(request).await
}

/// 启动流式 LLM 请求：立即返回 `requestId`，后台异步推送 `llm:stream-event`。
#[tauri::command]
pub async fn llm_start_stream_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    request: LlmRequest,
    request_id: Option<String>,
) -> IpcResult<LlmStreamStartResult> {
    let coord: Arc<LlmCoordinator> = state.llm_coordinator();
    let ctx = coord.resolve_execution_context(request.profile_id.as_deref())?;
    let profile_id = ctx.profile.id.clone();

    let resolved_req_id = request_id
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(next_request_id);

    let cancel = coord.register_stream(&resolved_req_id)?;
    let task_req_id = resolved_req_id.clone();
    let task_profile_id = profile_id.clone();
    let task_app = app.clone();

    tauri::async_runtime::spawn(async move {
        let coalescer = Mutex::new(DeltaCoalescer::new(Instant::now()));
        coord
            .run_registered_stream(&task_req_id, &ctx, &request, cancel, |ev| {
                let to_emit = match coalescer.lock() {
                    Ok(mut guard) => guard.push(ev, Instant::now()),
                    Err(_) => vec![ev],
                };
                for item in to_emit {
                    emit_stream_event(&task_app, &task_req_id, &task_profile_id, item);
                }
            })
            .await;

        let tail = match coalescer.lock() {
            Ok(mut guard) => guard.flush(Instant::now()),
            Err(_) => Vec::new(),
        };
        for item in tail {
            emit_stream_event(&task_app, &task_req_id, &task_profile_id, item);
        }
    });

    Ok(LlmStreamStartResult {
        request_id: resolved_req_id,
        profile_id,
    })
}

/// 取消指定在途流式请求（0ms 断开连接并释放句柄）。
#[tauri::command]
pub async fn llm_cancel_stream_cmd(
    state: tauri::State<'_, AppState>,
    request_id: String,
) -> IpcResult<bool> {
    Ok(state.llm_coordinator().cancel_stream(&request_id))
}

/// 持久化桌宠显隐与停靠位置偏好并广播 `mascot:prefs-updated`。
#[tauri::command]
pub async fn update_mascot_prefs_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    prefs: MascotPrefs,
) -> IpcResult<AppConfig> {
    let mut cfg = state.config();
    cfg.set_mascot_prefs(prefs);
    let saved = persist_and_emit_config(&app, state.inner(), cfg)?;
    let _ = app.emit("mascot:prefs-updated", &saved.mascot_prefs);
    Ok(saved)
}

/// 持久化「问问缪斯」三态窗口偏好并广播 `muse:prefs-updated`。
#[tauri::command]
pub async fn update_muse_prefs_cmd(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    prefs: MusePrefs,
) -> IpcResult<AppConfig> {
    let mut cfg = state.config();
    cfg.set_muse_prefs(prefs);
    let saved = persist_and_emit_config(&app, state.inner(), cfg)?;
    let _ = app.emit("muse:prefs-updated", &saved.muse_prefs);
    Ok(saved)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn coalescer_merges_small_deltas_and_flushes_on_switch_bytes_time_and_terminal() {
        let base = Instant::now();
        let mut c = DeltaCoalescer::new(base);

        // 连续小增量在 24ms / 64B 内先缓冲
        assert!(c
            .push(
                LlmStreamEvent::TextDelta {
                    text: "你好".into()
                },
                base + Duration::from_millis(5),
            )
            .is_empty());
        assert!(c
            .push(
                LlmStreamEvent::TextDelta {
                    text: "世界".into()
                },
                base + Duration::from_millis(10),
            )
            .is_empty());

        // 超过 24ms 合并发射
        let out = c.push(
            LlmStreamEvent::TextDelta { text: "喵".into() },
            base + Duration::from_millis(30),
        );
        assert_eq!(
            out,
            vec![LlmStreamEvent::TextDelta {
                text: "你好世界喵".into()
            }]
        );

        // 类型切换先 flush 前一段
        assert!(c
            .push(
                LlmStreamEvent::ThinkingDelta { text: "想".into() },
                base + Duration::from_millis(31),
            )
            .is_empty());
        let switched = c.push(
            LlmStreamEvent::TextDelta { text: "答".into() },
            base + Duration::from_millis(32),
        );
        assert_eq!(
            switched,
            vec![LlmStreamEvent::ThinkingDelta { text: "想".into() }]
        );

        // 终态先 flush 缓冲再发射终态
        let end = c.push(
            LlmStreamEvent::Done {
                finish_reason: Some("stop".into()),
            },
            base + Duration::from_millis(33),
        );
        assert_eq!(
            end,
            vec![
                LlmStreamEvent::TextDelta { text: "答".into() },
                LlmStreamEvent::Done {
                    finish_reason: Some("stop".into()),
                },
            ]
        );

        // 累计 >= 64 bytes 立即刷新
        let big = "a".repeat(64);
        let flushed = c.push(
            LlmStreamEvent::TextDelta { text: big.clone() },
            base + Duration::from_millis(34),
        );
        assert_eq!(flushed, vec![LlmStreamEvent::TextDelta { text: big }]);
    }
}
