//! Mewse（喵织梦）平台无关纯 Rust 领域内核。
//!
//! 负责三级存储、原子写盘、作品书架、目录树、文档保存队列、检索、统计、导出等全部磁盘 I/O；
//! 前端不得直接触碰文件系统。

#![forbid(unsafe_code)]

pub mod app;
pub mod assistant;
pub mod book;
pub mod config;
pub mod doc;
pub mod error;
pub mod export;
pub mod fonts;
pub mod fs;
pub mod journal;
pub mod llm;
pub mod search;
pub mod semantic;
pub mod snapshot;
pub mod stats;
pub mod studio;
pub mod sync;
pub mod watcher;

pub use app::{bootstrap, mount_and_remember, BootstrapResult, WorkspaceSnapshot};
pub use error::{MewseError, Result};

#[cfg(test)]
mod test_support;
