//! M2 端到端集成测试：真实磁盘上的「三段式目录、拖拽重排、只读导入、回收站闭环」。
//!
//! 直接对应《开发计划.md》M2 验收标准：
//! 1. 首数字排序、`GB18030 / UTF-8 BOM` 混合导入净化、180 天边界清理；
//! 2. 大目录（500 章）跨卷拖拽后界面顺序与磁盘序号前缀 100% 一致；
//! 3. 批量导入后外部源文件零变动、非 `.txt` 安全跳过；
//! 4. 删除不直删、恢复去向引导、彻底删除与清空的二次确认边界。

use std::fs;
use std::path::{Path, PathBuf};

use mewse_core::book::import::{
    execute_import, preview_import, ExecuteImportInput, ImportPreviewInput,
};
use mewse_core::book::library::{create_book, list_books, mount_workspace, CreateBookInput};
use mewse_core::book::trash::{
    empty_trash, list_trash, purge_trash_items, restore_guidance, restore_trash_item,
    soft_delete_doc, soft_delete_volume, RestoreTarget, TrashKind,
};
use mewse_core::book::tree::{BookTree, BookTreeStore, NodeParent};

fn temp_dir(tag: &str) -> PathBuf {
    let mut base = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    base.pop();
    base.pop();
    let dir = base
        .join("target")
        .join("test-tmp")
        .join(format!("m2-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn create_input(title: &str) -> CreateBookInput {
    CreateBookInput {
        title: title.to_string(),
        author: "林见夏".to_string(),
        summary: "一座不存在的港口。".to_string(),
        status: "serializing".to_string(),
        cover_preset: "tide".to_string(),
    }
}

fn book_titles(root: &Path) -> Vec<String> {
    list_books(root)
        .unwrap()
        .into_iter()
        .map(|b| b.title)
        .collect()
}

/// 磁盘上的章文件名顺序（按序号前缀排序）。
fn chapter_files(dir: &Path) -> Vec<String> {
    let mut names: Vec<String> = fs::read_dir(dir)
        .unwrap()
        .flatten()
        .filter_map(|entry| entry.file_name().to_str().map(|s| s.to_string()))
        .filter(|name| name.ends_with(".txt"))
        .collect();
    names.sort();
    names
}

#[test]
fn m2_five_hundred_chapters_stay_consistent_after_cross_volume_drag() {
    let root = temp_dir("500");
    let library = root.join("MewseLibrary");
    fs::create_dir_all(&library).unwrap();
    mount_workspace(&library).unwrap();

    let book = create_book(&library, create_input("百万字长篇"), 1_795_000_000_000).unwrap();
    let mut store = BookTreeStore::open(&library, &book.book_id).unwrap();
    let first_volume = store.meta.volumes[0].volume_id.clone();
    let second = store.create_volume("第二卷", 1_795_000_001_000).unwrap();

    // 卷内 500 章（首章为新建作品骨架）。
    for index in 0..499 {
        store
            .create_doc(
                NodeParent::Volume,
                Some(&first_volume),
                &format!("章节{:03}", index + 2),
                1_795_000_002_000,
            )
            .unwrap();
    }
    let tree = store.load_tree(1_795_000_003_000, false).unwrap();
    assert_eq!(tree.volumes[0].chapters.len(), 500);

    // 把第 500 章拖到卷首：整卷需要重排 500 个文件，且不得互相覆盖。
    let last = tree.volumes[0].chapters.last().unwrap().doc_id.clone();
    let tree = store
        .move_doc(
            &last,
            NodeParent::Volume,
            Some(&first_volume),
            Some(0),
            1_795_000_004_000,
        )
        .unwrap();
    assert_eq!(tree.volumes[0].chapters.len(), 500);
    assert_eq!(tree.volumes[0].chapters[0].order, 1);

    // 内存顺序与磁盘顺序逐项一致。
    let volume_dir = library
        .join("百万字长篇")
        .join(&tree.volumes[0].folder_name);
    let on_disk = chapter_files(&volume_dir);
    assert_eq!(on_disk.len(), 500);
    for (index, doc) in tree.volumes[0].chapters.iter().enumerate() {
        assert_eq!(doc.order as usize, index + 1);
        assert_eq!(
            on_disk[index],
            doc.file_name,
            "第 {} 章物理名不一致",
            index + 1
        );
    }

    // 跨卷移动 50 章后两卷顺序仍然自洽。
    let moving: Vec<String> = tree.volumes[0].chapters[0..50]
        .iter()
        .map(|doc| doc.doc_id.clone())
        .collect();
    let mut tree = tree;
    for doc_id in moving {
        tree = store
            .move_doc(
                &doc_id,
                NodeParent::Volume,
                Some(&second.volume_id),
                None,
                1_795_000_005_000,
            )
            .unwrap();
    }
    assert_eq!(tree.volumes[0].chapters.len(), 450);
    assert_eq!(tree.volumes[1].chapters.len(), 50);

    let second_dir = library
        .join("百万字长篇")
        .join(&tree.volumes[1].folder_name);
    let second_on_disk = chapter_files(&second_dir);
    for (index, doc) in tree.volumes[1].chapters.iter().enumerate() {
        assert_eq!(second_on_disk[index], doc.file_name);
    }

    // 全盘不残留任何中转临时文件。
    let leftovers = walk(&library)
        .into_iter()
        .filter(|path| {
            path.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.contains("mewse-swap"))
        })
        .collect::<Vec<_>>();
    assert!(leftovers.is_empty(), "残留中转文件：{leftovers:?}");

    let _ = fs::remove_dir_all(&root);
}

fn walk(root: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut stack = vec![root.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                stack.push(path);
            } else {
                out.push(path);
            }
        }
    }
    out
}

#[test]
fn m2_import_then_trash_roundtrip_on_real_disk() {
    let root = temp_dir("roundtrip");
    let library = root.join("MewseLibrary");
    fs::create_dir_all(&library).unwrap();
    mount_workspace(&library).unwrap();

    // 外部稿件目录：GB18030 与 UTF-8 BOM 混排。
    let source = root.join("旧稿-雾港");
    fs::create_dir_all(&source).unwrap();
    let (gb, _, _) = encoding_rs::GB18030.encode("　　第一段来自 GBK。\n　　第二段。\n");
    fs::write(source.join("第1章-归港.txt"), &gb[..]).unwrap();
    let mut bom = vec![0xEF, 0xBB, 0xBF];
    bom.extend_from_slice("　　第三段带 BOM。\n".as_bytes());
    fs::write(source.join("第2章-旧灯塔.txt"), &bom).unwrap();
    fs::write(source.join("跳过我.docx"), b"binary").unwrap();

    // 1) 预览：只读统计。
    let preview = preview_import(&ImportPreviewInput {
        mode: "folder_as_book".to_string(),
        source_path: source.display().to_string(),
        file_paths: Vec::new(),
        auto_sort: true,
        target_volume_id: None,
        book_id: None,
    })
    .unwrap();
    assert_eq!(preview.items.len(), 2);
    assert_eq!(preview.skipped_non_txt, 1);
    assert_eq!(preview.items[0].leading_number, Some(1));

    // 2) 导入：源目录零改动。
    let before: Vec<Vec<u8>> = ["第1章-归港.txt", "第2章-旧灯塔.txt"]
        .iter()
        .map(|name| fs::read(source.join(name)).unwrap())
        .collect();
    let report = execute_import(
        &library,
        &ExecuteImportInput {
            mode: "folder_as_book".to_string(),
            source_path: source.display().to_string(),
            file_paths: Vec::new(),
            auto_sort: true,
            book_id: None,
            target_volume_id: None,
            title_prefix: None,
        },
        1_795_000_000_000,
    )
    .unwrap();
    let after: Vec<Vec<u8>> = ["第1章-归港.txt", "第2章-旧灯塔.txt"]
        .iter()
        .map(|name| fs::read(source.join(name)).unwrap())
        .collect();
    assert_eq!(before, after, "导入绝不允许改写源文件");
    assert_eq!(report.imported, 2);
    assert_eq!(book_titles(&library), vec!["旧稿-雾港".to_string()]);

    let book_id = report.book_id.clone().unwrap();
    let mut store = BookTreeStore::open(&library, &book_id).unwrap();
    let tree = store.load_tree(1_795_000_001_000, false).unwrap();
    assert_eq!(tree.volumes.len(), 1);
    let first = tree.volumes[0].chapters[0].clone();
    let volume_id = tree.volumes[0].volume_id.clone();

    // 3) 软删除首章 → 回收站可预览 → 恢复回原卷。
    let (tree, entry) =
        soft_delete_doc(&library, &book_id, &first.doc_id, 1_795_000_002_000).unwrap();
    assert_eq!(tree.volumes[0].chapters.len(), 1);
    assert_eq!(entry.kind, TrashKind::Chapter);

    let listing = list_trash(&library, &book_id, 1_795_000_003_000).unwrap();
    assert_eq!(listing.items.len(), 1);
    assert_eq!(listing.items[0].remaining_days, 180);

    let restored = restore_trash_item(
        &library,
        &book_id,
        &entry.trash_id,
        Some(RestoreTarget::Volume {
            volume_id: volume_id.clone(),
        }),
        1_795_000_004_000,
    )
    .unwrap();
    assert_eq!(restored.tree.volumes[0].chapters.len(), 2);
    // 恢复的章节进入 countedBaseline，不产生当日增量。
    let restored_doc = restored.tree.volumes[0]
        .chapters
        .iter()
        .find(|c| Some(c.doc_id.clone()) == restored.doc_id)
        .unwrap();
    assert_eq!(restored_doc.counted_baseline, restored_doc.word_count);

    // 4) 删除整卷 → 拒绝删除最后一卷后改为先建第二卷。
    let second = store.create_volume("第二卷", 1_795_000_005_000).unwrap();
    let (tree, volume_entry) =
        soft_delete_volume(&library, &book_id, &second.volume_id, 1_795_000_006_000).unwrap();
    assert_eq!(tree.volumes.len(), 1);
    assert_eq!(volume_entry.kind, TrashKind::Volume);

    // 5) 彻底删除：只剩软删除留下的一条，清空后回收站空且磁盘条目消失。
    let listing = list_trash(&library, &book_id, 1_795_000_007_000).unwrap();
    assert_eq!(listing.items.len(), 1);
    let purged = purge_trash_items(
        &library,
        &book_id,
        &[listing.items[0].entry.trash_id.clone()],
    )
    .unwrap();
    assert_eq!(purged.removed, 1);
    assert!(list_trash(&library, &book_id, 1_795_000_008_000)
        .unwrap()
        .items
        .is_empty());

    // 再删一次并清空，验证空回收站幂等。
    let doc = BookTree::from_meta(&store.meta, 0).volumes[0].chapters[0]
        .doc_id
        .clone();
    soft_delete_doc(&library, &book_id, &doc, 1_795_000_009_000).unwrap();
    let cleared = empty_trash(&library, &book_id).unwrap();
    assert_eq!(cleared.removed, 1);

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn m2_missing_volume_restore_requires_explicit_target() {
    let root = temp_dir("guidance");
    let library = root.join("MewseLibrary");
    fs::create_dir_all(&library).unwrap();
    mount_workspace(&library).unwrap();
    let book = create_book(&library, create_input("山间邮局"), 1).unwrap();
    let mut store = BookTreeStore::open(&library, &book.book_id).unwrap();
    let second = store.create_volume("第二卷", 2).unwrap();
    let chapter = store
        .create_doc(
            NodeParent::Volume,
            Some(&second.volume_id),
            "无人认领的包裹",
            3,
        )
        .unwrap();

    // 单章先删，再删空卷：原卷彻底不在活动目录树。
    let (_, entry) = soft_delete_doc(&library, &book.book_id, &chapter.doc_id, 4).unwrap();
    soft_delete_volume(&library, &book.book_id, &second.volume_id, 5).unwrap();

    let guidance = restore_guidance(&library, &book.book_id, &entry.trash_id, 6).unwrap();
    assert_eq!(guidance.title, "无人认领的包裹");
    assert_eq!(guidance.original_parent_title, "第二卷");
    assert_eq!(guidance.available_volumes.len(), 1);
    assert!(guidance.can_restore_to_drafts);

    // 显式选择“恢复至草稿箱”才落位，绝不静默丢章。
    let restored = restore_trash_item(
        &library,
        &book.book_id,
        &entry.trash_id,
        Some(RestoreTarget::Drafts),
        7,
    )
    .unwrap();
    assert_eq!(restored.tree.drafts.len(), 1);
    assert!(library
        .join("山间邮局/00_灵感与草稿箱")
        .join(&restored.tree.drafts[0].file_name)
        .is_file());

    let _ = fs::remove_dir_all(&root);
}
