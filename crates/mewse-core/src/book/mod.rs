//! 书库层：挂载校验、书架扫描、作品 CRUD、三段式目录树、回收站与导入。

pub mod import;
pub mod library;
pub mod meta;
pub mod trash;
pub mod tree;

pub use import::{
    count_words, execute_import, preview_import, ExecuteImportInput, ImportMode, ImportPreview,
    ImportPreviewInput, ImportPreviewItem, ImportReport,
};
pub use library::{
    create_book, delete_book, list_books, mount_workspace, remove_book, update_book, BookSummary,
    BookUpdate, CreateBookInput, MountResult, RemoveBookResult,
};
pub use meta::{
    create_chapter_file, is_reserved_entry, BookLayout, BookMeta, BookStatus, Cover, DocNode,
    VolumeNode, BOOK_FILE_NAME, BOOK_SCHEMA_VERSION, CHAPTER_SUFFIX, DAILY_STATS_FILE_NAME,
    DRAFTS_DIR_NAME, JOURNAL_DIR_NAME, META_DIR_NAME, SNAPSHOTS_DIR_NAME, TRASH_DIR_NAME,
    TRASH_RETENTION_DAYS, WORLDBOOK_DIR_NAME,
};
pub use trash::{
    empty_trash, list_trash, open_book_tree, preview_trash_item, purge_trash_items,
    restore_guidance, restore_trash_item, restore_trash_item_with_echo, soft_delete_doc,
    soft_delete_doc_with_echo, soft_delete_volume, soft_delete_volume_with_echo, PurgeResult,
    RestoreGuidance, RestoreResult, RestoreTarget, TrashEntry, TrashItem, TrashKind, TrashListing,
    VolumeOption,
};
pub use tree::{
    find_book, new_id, split_order_prefix, BookTree, BookTreeStore, NodeParent, TreeVolume,
};
