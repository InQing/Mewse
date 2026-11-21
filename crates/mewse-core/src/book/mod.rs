//! 书库层：挂载校验、书架扫描与作品 CRUD。

pub mod library;
pub mod meta;

pub use library::{
    create_book, delete_book, list_books, mount_workspace, remove_book, update_book, BookSummary,
    BookUpdate, CreateBookInput, MountResult, RemoveBookResult,
};
pub use meta::{
    create_chapter_file, is_reserved_entry, BookLayout, BookMeta, BookStatus, Cover, DocNode,
    VolumeNode, BOOK_FILE_NAME, BOOK_SCHEMA_VERSION, DRAFTS_DIR_NAME, META_DIR_NAME,
    TRASH_DIR_NAME, WORLDBOOK_DIR_NAME,
};
