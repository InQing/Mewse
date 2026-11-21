//! Mewse（喵织梦）平台无关纯 Rust 领域内核。
//!
//! 负责三级存储、原子写盘、作品书架与目录树等全部磁盘 I/O；前端不得直接触碰文件系统。

#![forbid(unsafe_code)]

pub mod app;
pub mod book;
pub mod config;
pub mod error;
pub mod fs;

pub use app::{bootstrap, mount_and_remember, BootstrapResult, WorkspaceSnapshot};
pub use error::{MewseError, Result};

#[cfg(test)]
mod test_support;
