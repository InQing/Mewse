//! 统一错误模型。[`MewseError`] 同时是核心层错误类型与 IPC 错误载荷：
//! 序列化为 `{ "code": "...", "detail": { ... } }`，与前端 `MewseErrorPayload` 1:1 对应。

use std::path::Path;
use std::result::Result as StdResult;

use serde::Serialize;

pub type Result<T> = StdResult<T, MewseError>;

/// 剩余可读的 `Debug` 错误载荷。前端按 `code` 分支处理，`detail` 供展示 `message`。
#[derive(Debug, Clone, Serialize, thiserror::Error)]
#[serde(tag = "code", content = "detail", rename_all = "SCREAMING_SNAKE_CASE")]
pub enum MewseError {
    #[error("书库不存在或不可访问：{path}")]
    WorkspaceNotFound { path: String },

    #[error("没有访问权限：{path}（{reason}）")]
    PermissionDenied { path: String, reason: String },

    #[error("文件正被其他程序占用：{path}")]
    FileLocked { path: String, message: String },

    #[error("无法识别文件编码：{path}")]
    EncodingDecodeFailed { path: String },

    #[error("名称冲突：{target}")]
    NameConflict { target: String },

    #[error("文件名不合法：{reason}")]
    InvalidFileName { reason: String },

    #[error("配置或作品数据损坏：{message}")]
    CorruptionRecovered { message: String },

    #[error("云备份目录不可用：{path}（{reason}）")]
    SyncTargetUnavailable { path: String, reason: String },

    #[error("存在未解决的版本冲突，操作已被阻断")]
    UnresolvedConflictBlocking,

    #[error("内部读写错误：{message}")]
    InternalIo { message: String },

    #[error("AI 请求失败：{message}")]
    Llm {
        kind: crate::llm::LlmErrorKind,
        status: Option<u16>,
        message: String,
        retryable: bool,
    },
}

impl MewseError {
    pub fn workspace_not_found(path: impl AsRef<Path>) -> Self {
        Self::WorkspaceNotFound {
            path: path.as_ref().display().to_string(),
        }
    }

    pub fn permission_denied(path: impl AsRef<Path>, reason: impl Into<String>) -> Self {
        Self::PermissionDenied {
            path: path.as_ref().display().to_string(),
            reason: reason.into(),
        }
    }

    pub fn file_locked(path: impl AsRef<Path>, message: impl Into<String>) -> Self {
        Self::FileLocked {
            path: path.as_ref().display().to_string(),
            message: message.into(),
        }
    }

    pub fn encoding_decode_failed(path: impl AsRef<Path>) -> Self {
        Self::EncodingDecodeFailed {
            path: path.as_ref().display().to_string(),
        }
    }

    pub fn internal_io(message: impl Into<String>) -> Self {
        Self::InternalIo {
            message: message.into(),
        }
    }

    pub fn invalid_file_name(reason: impl Into<String>) -> Self {
        Self::InvalidFileName {
            reason: reason.into(),
        }
    }

    pub fn name_conflict(target: impl Into<String>) -> Self {
        Self::NameConflict {
            target: target.into(),
        }
    }

    pub fn llm(
        kind: crate::llm::LlmErrorKind,
        status: Option<u16>,
        message: impl Into<String>,
        retryable: bool,
    ) -> Self {
        Self::Llm {
            kind,
            status,
            message: message.into(),
            retryable,
        }
    }
}

pub(crate) fn io_err(context: &str, err: &std::io::Error) -> MewseError {
    MewseError::InternalIo {
        message: format!("{context}：{err}"),
    }
}

pub(crate) fn is_lock_contention(err: &std::io::Error) -> bool {
    use std::io::ErrorKind;
    matches!(
        err.kind(),
        ErrorKind::PermissionDenied
            | ErrorKind::WouldBlock
            | ErrorKind::Other
            | ErrorKind::TimedOut
    )
}
