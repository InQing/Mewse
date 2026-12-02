//! 文件系统安全层：原子写入、编码嗅探、物理命名规范、回声抑制。

pub mod atomic;
pub mod echo_guard;
pub mod encoding;
pub mod naming;

pub use atomic::{
    atomic_write, cleanup_temp_artifacts, cleanup_temp_artifacts_with_guard, is_temp_artifact,
    rename_path_robust, tmp_path_for, TEMP_CLEANUP_GUARD, TMP_SUFFIX,
};
pub use echo_guard::{normalize_watch_path, EchoGuard, DEFAULT_ECHO_WINDOW};
pub use encoding::{
    decode_bytes, normalize_newlines, purify_paragraphs, read_plain_text, read_text_with_encoding,
    write_plain_text,
};
pub use naming::{
    chapter_prefix, existing_names, leading_number, sanitize_title, unique_name, volume_prefix,
};
