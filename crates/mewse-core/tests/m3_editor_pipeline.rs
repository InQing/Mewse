//! M3 端到端集成测试：纯文本读写与三层分离、串行保存与强刷盘、全书检索、双模式导出。

use std::fs;
use std::path::PathBuf;

use mewse_core::book::library::{create_book, mount_workspace, CreateBookInput};
use mewse_core::book::trash::soft_delete_doc;
use mewse_core::book::tree::{BookTreeStore, NodeParent};
use mewse_core::config::app::PublishPreset;
use mewse_core::doc::{SaveCoordinator, SaveDocumentInput};
use mewse_core::export::{export_chapter_to_file, ExportChapterInput};
use mewse_core::search::{search_book, SearchDirtyOverride};

fn temp_dir(tag: &str) -> PathBuf {
    let mut base = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    base.pop();
    base.pop();
    let dir = base
        .join("target")
        .join("test-tmp")
        .join(format!("m3-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

#[test]
fn m3_three_layer_separation_search_and_export_lifecycle() {
    let root = temp_dir("lifecycle");
    let library = root.join("MewseLibrary");
    fs::create_dir_all(&library).unwrap();
    mount_workspace(&library).unwrap();

    let book = create_book(
        &library,
        CreateBookInput {
            title: "雾港来信".to_string(),
            author: "林见夏".to_string(),
            summary: String::new(),
            status: "serializing".to_string(),
            cover_preset: "tide".to_string(),
        },
        1_795_100_000_000,
    )
    .unwrap();

    let mut store = BookTreeStore::open(&library, &book.book_id).unwrap();
    let ch1 = store.meta.volumes[0].chapters[0].doc_id.clone();
    let vol_id = store.meta.volumes[0].volume_id.clone();
    let ch2 = store
        .create_doc(
            NodeParent::Volume,
            Some(&vol_id),
            "旧灯塔",
            1_795_100_001_000,
        )
        .unwrap()
        .doc_id;
    let draft = store
        .create_doc(NodeParent::Drafts, None, "伏笔备忘", 1_795_100_002_000)
        .unwrap()
        .doc_id;

    let coord = SaveCoordinator::new();

    // 1) 写入纯净正文（三层分离：不包含标题首行、无 BOM、无首行缩进全角空格）
    let body = "沈舟推开邮局木门。\n---\n「你还记得那盏灯塔吗？」";
    let saved = coord
        .save_document_with_date(
            &library,
            "dev-m3test",
            &SaveDocumentInput {
                book_id: book.book_id.clone(),
                doc_id: ch1.clone(),
                content: body.to_string(),
                expected_hash: None,
            },
            1_795_100_003_000,
            "2026-11-22",
        )
        .unwrap();
    assert_eq!(saved.word_count, 21);
    assert_eq!(saved.cjk_count, 17);
    assert_eq!(saved.today_doc_delta, 21);

    let store = BookTreeStore::open(&library, &book.book_id).unwrap();
    let (parent, v_id, node) = store.find_doc(&ch1).unwrap();
    let disk_path = store.doc_path(&node, parent, v_id.as_deref()).unwrap();
    let disk_bytes = fs::read(&disk_path).unwrap();
    assert!(!disk_bytes.starts_with(&[0xEF, 0xBB, 0xBF]));
    assert_eq!(String::from_utf8(disk_bytes.clone()).unwrap(), body);

    // 2) 全书检索：ch2 已软删不入检索；draft 有未落盘内存修改被优先纳入；ch1 命中磁盘
    coord
        .save_document_with_date(
            &library,
            "dev-m3test",
            &SaveDocumentInput {
                book_id: book.book_id.clone(),
                doc_id: ch2.clone(),
                content: "废弃的灯塔描写。".to_string(),
                expected_hash: None,
            },
            1_795_100_004_000,
            "2026-11-22",
        )
        .unwrap();
    soft_delete_doc(&library, &book.book_id, &ch2, 1_795_100_005_000).unwrap();

    let hits = search_book(
        &library,
        &book.book_id,
        "灯塔",
        &[SearchDirtyOverride {
            doc_id: draft.clone(),
            title: None,
            content: "关于老灯塔的真相还没揭晓。".to_string(),
        }],
    )
    .unwrap();
    assert_eq!(hits.len(), 2);
    assert!(hits.iter().any(|h| h.doc_id == ch1));
    assert!(hits.iter().any(|h| h.doc_id == draft));
    assert!(!hits.iter().any(|h| h.doc_id == ch2));

    // 3) 导出单章：纯净模式 & 发布模式均只写入独立副本，原稿纹丝不动
    let pure_path = root.join("导出_纯净.txt");
    export_chapter_to_file(&ExportChapterInput {
        title: node.title.clone(),
        content: body.to_string(),
        mode: "pure".to_string(),
        preset: PublishPreset::default(),
        include_title_in_pure: true,
        target_path: pure_path.display().to_string(),
        author_note: None,
        include_author_note: false,
    })
    .unwrap();
    assert_eq!(
        fs::read_to_string(&pure_path).unwrap(),
        format!("{}\n\n{}", node.title, body)
    );

    let publish_path = root.join("导出_发布.txt");
    export_chapter_to_file(&ExportChapterInput {
        title: node.title.clone(),
        content: body.to_string(),
        mode: "publish".to_string(),
        preset: PublishPreset {
            indent_full_width: true,
            blank_line_between_paragraphs: true,
            prepend_title: true,
            divider_style: "———".to_string(),
        },
        include_title_in_pure: true,
        target_path: publish_path.display().to_string(),
        author_note: None,
        include_author_note: false,
    })
    .unwrap();
    assert_eq!(
        fs::read_to_string(&publish_path).unwrap(),
        "第一章\n\n　　沈舟推开邮局木门。\n\n———\n\n　　「你还记得那盏灯塔吗？」"
    );

    // 验证原稿逐字节未受导出污染
    assert_eq!(fs::read(&disk_path).unwrap(), disk_bytes);

    let _ = fs::remove_dir_all(&root);
}
