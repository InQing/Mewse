//! `sync` 模块端到端集成单测（覆盖 M5 验收标准 #1 / #2 核心场景）。

use std::fs;
use std::path::Path;

use crate::book::library::{create_book, list_books, mount_workspace, CreateBookInput};
use crate::book::trash::{list_trash, soft_delete_doc};
use crate::book::tree::{BookTreeStore, NodeParent};
use crate::doc::{SaveCoordinator, SaveDocumentInput};
use crate::snapshot::{create_snapshot, list_snapshots, SnapshotKind};
use crate::stats::heatmap::{build_heatmap, validate_year};
use crate::sync::{
    import_workspace_from_cloud, inspect_cloud_workspace, MissingKind, MissingResolutionAction,
    SyncConflictResolution, SyncCoordinator, SyncStatusKind,
};

const T0: i64 = 1_795_000_000_000;

fn setup_local_and_cloud() -> (
    tempfile::TempDir,
    tempfile::TempDir,
    tempfile::TempDir,
    SaveCoordinator,
    SyncCoordinator,
) {
    let app_data = crate::test_support::tempdir();
    let local_ws = crate::test_support::tempdir();
    let cloud_dir = crate::test_support::tempdir();
    mount_workspace(local_ws.path()).unwrap();
    let save_coord = SaveCoordinator::new();
    let sync_coord = SyncCoordinator::new();
    (app_data, local_ws, cloud_dir, save_coord, sync_coord)
}

fn create_sample_book(ws: &Path, title: &str) -> (String, String) {
    let summary = create_book(
        ws,
        CreateBookInput {
            title: title.to_string(),
            author: "林见夏".to_string(),
            summary: "测试作品".to_string(),
            status: "serializing".to_string(),
            cover_preset: "tide".to_string(),
        },
        T0,
    )
    .unwrap();
    let store = BookTreeStore::open(ws, &summary.book_id).unwrap();
    let doc_id = store.meta.volumes[0].chapters[0].doc_id.clone();
    (summary.book_id, doc_id)
}

#[test]
fn hundred_chapter_reorder_syncs_via_move_detection_with_zero_false_missing() {
    let (_app, local_ws, cloud_dir, save_coord, sync_coord) = setup_local_and_cloud();
    let (book_id, first_doc_id) = create_sample_book(local_ws.path(), "百章长篇");

    // 补齐到 100 章并写上不同内容。
    let vol_id = {
        let mut store = BookTreeStore::open(local_ws.path(), &book_id).unwrap();
        let vol_id = store.meta.volumes[0].volume_id.clone();
        for i in 2..=100 {
            let doc = store
                .create_doc(
                    NodeParent::Volume,
                    Some(&vol_id),
                    &format!("第{i}章"),
                    T0 + i as i64,
                )
                .unwrap();
            let _ = doc;
        }
        vol_id
    };

    let all_docs: Vec<String> = BookTreeStore::open(local_ws.path(), &book_id)
        .unwrap()
        .meta
        .volumes[0]
        .chapters
        .iter()
        .map(|c| c.doc_id.clone())
        .collect();
    assert_eq!(all_docs.len(), 100);

    for (idx, doc_id) in all_docs.iter().enumerate() {
        save_coord
            .save_document_with_date(
                local_ws.path(),
                "dev-win",
                &SaveDocumentInput {
                    book_id: book_id.clone(),
                    doc_id: doc_id.clone(),
                    content: format!("这是第 {} 章的独特正文内容。", idx + 1),
                    expected_hash: None,
                },
                T0 + 1000,
                "2026-11-22",
            )
            .unwrap();
    }

    // 关联云目录并首轮全量同步上云。
    let ov1 = sync_coord
        .set_sync_target(
            &save_coord,
            local_ws.path(),
            cloud_dir.path(),
            "dev-win",
            T0 + 2000,
        )
        .unwrap();
    assert_eq!(ov1.state, SyncStatusKind::Connected);
    assert_eq!(ov1.missing_count, 0);
    assert_eq!(ov1.conflict_count, 0);

    // 把第 100 章拖拽移动到第 1 位：触发全部 100 个文件序号顺延改名！
    let last_doc_id = all_docs[99].clone();
    {
        let mut store = BookTreeStore::open(local_ws.path(), &book_id).unwrap();
        store
            .move_doc(
                &last_doc_id,
                NodeParent::Volume,
                Some(&vol_id),
                Some(0),
                T0 + 3000,
            )
            .unwrap();
    }
    sync_coord.record_book_activity(local_ws.path(), &book_id);

    let ov2 = sync_coord
        .sync_now(&save_coord, local_ws.path(), "dev-win", true, T0 + 4000)
        .unwrap();
    assert_eq!(ov2.state, SyncStatusKind::Connected);
    assert_eq!(ov2.missing_count, 0, "百章重排绝不能产生任何单端缺失误报");
    assert_eq!(ov2.conflict_count, 0);

    // 检验云目录物理文件确实已跟随移位：001 变成第100章的内容，002 变成原第一章内容。
    let c1 =
        fs::read_to_string(cloud_dir.path().join("百章长篇/01_第一卷/001_第100章.txt")).unwrap();
    let c2 =
        fs::read_to_string(cloud_dir.path().join("百章长篇/01_第一卷/002_第一章.txt")).unwrap();
    assert_eq!(c1, "这是第 100 章的独特正文内容。");
    assert_eq!(c2, "这是第 1 章的独特正文内容。");
    let _ = first_doc_id;
}

#[test]
fn multi_device_same_day_daily_stats_merge_without_loss() {
    let (app_b, local_a, cloud_dir, save_a, sync_a) = setup_local_and_cloud();
    let (book_id, doc1) = create_sample_book(local_a.path(), "双端合写");
    let doc2 = BookTreeStore::open(local_a.path(), &book_id)
        .unwrap()
        .create_doc(NodeParent::Drafts, None, "大纲", T0)
        .unwrap()
        .doc_id;

    // 设备 A 今天写 500 字（本地先写并推上云）。
    let words_500 = "甲".repeat(500);
    save_a
        .save_document_with_date(
            local_a.path(),
            "dev-A",
            &SaveDocumentInput {
                book_id: book_id.clone(),
                doc_id: doc1.clone(),
                content: words_500,
                expected_hash: None,
            },
            T0 + 100,
            "2026-11-22",
        )
        .unwrap();
    sync_a
        .set_sync_target(&save_a, local_a.path(), cloud_dir.path(), "dev-A", T0 + 200)
        .unwrap();

    // 设备 B 从云端导入整库，在同一天写另一篇草稿增加 300 字并推上云。
    let local_b = crate::test_support::tempdir();
    let imported =
        import_workspace_from_cloud(app_b.path(), cloud_dir.path(), local_b.path(), T0 + 300)
            .unwrap();
    assert_eq!(imported.imported_books, 1);

    let save_b = SaveCoordinator::new();
    let sync_b = SyncCoordinator::new();
    let words_300 = "乙".repeat(300);
    save_b
        .save_document_with_date(
            local_b.path(),
            "dev-B",
            &SaveDocumentInput {
                book_id: book_id.clone(),
                doc_id: doc2.clone(),
                content: words_300,
                expected_hash: None,
            },
            T0 + 400,
            "2026-11-22",
        )
        .unwrap();
    sync_b.record_doc_saved(local_b.path(), &book_id, &doc2);
    sync_b
        .sync_now(&save_b, local_b.path(), "dev-B", true, T0 + 500)
        .unwrap();

    // 回到设备 A 同步：A 的当天热力图必须无损叠加成 500 + 300 = 800 字！
    // 同时让设备 A 也在今天再写 100 字，确保 A 没被 B 覆盖掉。
    save_a
        .save_document_with_date(
            local_a.path(),
            "dev-A",
            &SaveDocumentInput {
                book_id: book_id.clone(),
                doc_id: doc1.clone(),
                content: "甲".repeat(600),
                expected_hash: None,
            },
            T0 + 600,
            "2026-11-22",
        )
        .unwrap();
    sync_a.record_doc_saved(local_a.path(), &book_id, &doc1);
    sync_a
        .sync_now(&save_a, local_a.path(), "dev-A", true, T0 + 700)
        .unwrap();

    let year = validate_year(2026).unwrap();
    let hm_a = build_heatmap(local_a.path(), Some(&book_id), year, "2026-11-22").unwrap();
    let day_a = hm_a.days.iter().find(|d| d.date == "2026-11-22").unwrap();
    assert_eq!(day_a.words, 900, "A(600) + B(300) 必须无损合并为 900");
}

#[test]
fn dual_branch_conflict_always_retains_discarded_side_in_snapshots() {
    let (app_b, local_a, cloud_dir, save_a, sync_a) = setup_local_and_cloud();
    let (book_id, doc1) = create_sample_book(local_a.path(), "冲突测试");
    save_a
        .save_document_with_date(
            local_a.path(),
            "dev-A",
            &SaveDocumentInput {
                book_id: book_id.clone(),
                doc_id: doc1.clone(),
                content: "共同基础正文".to_string(),
                expected_hash: None,
            },
            T0 + 100,
            "2026-11-22",
        )
        .unwrap();
    sync_a
        .set_sync_target(&save_a, local_a.path(), cloud_dir.path(), "dev-A", T0 + 200)
        .unwrap();

    // 设备 B 导入后修改并上云。
    let local_b = crate::test_support::tempdir();
    import_workspace_from_cloud(app_b.path(), cloud_dir.path(), local_b.path(), T0 + 300).unwrap();
    let save_b = SaveCoordinator::new();
    let sync_b = SyncCoordinator::new();
    save_b
        .save_document_with_date(
            local_b.path(),
            "dev-B",
            &SaveDocumentInput {
                book_id: book_id.clone(),
                doc_id: doc1.clone(),
                content: "云端设备B改写的新结局".to_string(),
                expected_hash: None,
            },
            T0 + 400,
            "2026-11-22",
        )
        .unwrap();
    sync_b.record_doc_saved(local_b.path(), &book_id, &doc1);
    sync_b
        .sync_now(&save_b, local_b.path(), "dev-B", true, T0 + 500)
        .unwrap();

    // 设备 A 离线时也改了同一章。
    save_a
        .save_document_with_date(
            local_a.path(),
            "dev-A",
            &SaveDocumentInput {
                book_id: book_id.clone(),
                doc_id: doc1.clone(),
                content: "本地设备A改写的另一版结局".to_string(),
                expected_hash: None,
            },
            T0 + 600,
            "2026-11-22",
        )
        .unwrap();
    sync_a.record_doc_saved(local_a.path(), &book_id, &doc1);

    let ov = sync_a
        .sync_now(&save_a, local_a.path(), "dev-A", true, T0 + 700)
        .unwrap();
    assert_eq!(ov.state, SyncStatusKind::Conflict);
    assert_eq!(ov.conflicts.len(), 1);
    let conflict_rel = ov.conflicts[0].rel_path.clone();

    // 仲裁选择「保留本地版本」：本地覆盖云端，云端版自动存成 ConflictCloud 快照。
    let res = sync_a
        .resolve_conflict(
            &save_a,
            local_a.path(),
            &conflict_rel,
            SyncConflictResolution::KeepLocal,
            None,
            "dev-A",
            T0 + 800,
        )
        .unwrap();
    assert_eq!(res.overview.state, SyncStatusKind::Connected);
    assert_eq!(res.content, "本地设备A改写的另一版结局");
    let snaps = list_snapshots(local_a.path(), &book_id, &doc1).unwrap();
    assert_eq!(snaps.len(), 1);
    assert_eq!(snaps[0].kind, SnapshotKind::ConflictCloud);
}

#[test]
fn single_side_missing_never_silently_deletes_and_supports_explicit_recovery() {
    let (_app, local_ws, cloud_dir, save_coord, sync_coord) = setup_local_and_cloud();
    let (book_id, doc1) = create_sample_book(local_ws.path(), "防误删");
    save_coord
        .save_document_with_date(
            local_ws.path(),
            "dev-A",
            &SaveDocumentInput {
                book_id: book_id.clone(),
                doc_id: doc1.clone(),
                content: "重要正文绝对不能丢".to_string(),
                expected_hash: None,
            },
            T0 + 100,
            "2026-11-22",
        )
        .unwrap();
    sync_coord
        .set_sync_target(
            &save_coord,
            local_ws.path(),
            cloud_dir.path(),
            "dev-A",
            T0 + 200,
        )
        .unwrap();

    // 人为从云端删掉该章节文件（模拟网盘未同步/云端意外丢失）。
    let cloud_file = cloud_dir.path().join("防误删/01_第一卷/001_第一章.txt");
    fs::remove_file(&cloud_file).unwrap();

    let ov = sync_coord
        .sync_now(&save_coord, local_ws.path(), "dev-A", true, T0 + 300)
        .unwrap();
    assert_eq!(ov.missing_items.len(), 1);
    assert_eq!(ov.missing_items[0].kind, MissingKind::CloudMissing);
    // 本地原稿必须依然完好无损。
    assert!(local_ws
        .path()
        .join("防误删/01_第一卷/001_第一章.txt")
        .is_file());

    // 确认「重新备份到云端」后恢复一致。
    let rel = ov.missing_items[0].rel_path.clone();
    let ov2 = sync_coord
        .resolve_missing(
            &save_coord,
            local_ws.path(),
            &rel,
            MissingResolutionAction::RebackupToCloud,
            "dev-A",
            T0 + 400,
        )
        .unwrap();
    assert_eq!(ov2.state, SyncStatusKind::Connected);
    assert_eq!(
        fs::read_to_string(&cloud_file).unwrap(),
        "重要正文绝对不能丢"
    );
}

#[test]
fn soft_delete_propagates_via_trash_without_missing_prompt() {
    let (app_b, local_a, cloud_dir, save_a, sync_a) = setup_local_and_cloud();
    let (book_id, doc1) = create_sample_book(local_a.path(), "回收站传播");
    let doc2 = BookTreeStore::open(local_a.path(), &book_id)
        .unwrap()
        .create_doc(NodeParent::Drafts, None, "待删草稿", T0)
        .unwrap()
        .doc_id;
    save_a
        .save_document_with_date(
            local_a.path(),
            "dev-A",
            &SaveDocumentInput {
                book_id: book_id.clone(),
                doc_id: doc2.clone(),
                content: "草稿正文".to_string(),
                expected_hash: None,
            },
            T0 + 100,
            "2026-11-22",
        )
        .unwrap();
    sync_a
        .set_sync_target(&save_a, local_a.path(), cloud_dir.path(), "dev-A", T0 + 200)
        .unwrap();

    // 设备 B 先导入。
    let local_b = crate::test_support::tempdir();
    import_workspace_from_cloud(app_b.path(), cloud_dir.path(), local_b.path(), T0 + 300).unwrap();
    let save_b = SaveCoordinator::new();
    let sync_b = SyncCoordinator::new();

    // 设备 A 在软件内软删除草稿 doc2 → 同步上云。
    soft_delete_doc(local_a.path(), &book_id, &doc2, T0 + 400).unwrap();
    sync_a.record_intentional_delete(
        local_a.path(),
        "回收站传播/00_灵感与草稿箱/001_待删草稿.txt",
        Some(&doc2),
    );
    sync_a.record_book_activity(local_a.path(), &book_id);
    let ov_a = sync_a
        .sync_now(&save_a, local_a.path(), "dev-A", true, T0 + 500)
        .unwrap();
    assert_eq!(ov_a.state, SyncStatusKind::Connected);
    assert_eq!(ov_a.missing_count, 0);

    // 设备 B 同步：不会弹缺失警告，而是平滑把 doc2 从活动目录摘除并看到同一个回收站条目。
    let ov_b = sync_b
        .sync_now(&save_b, local_b.path(), "dev-B", true, T0 + 600)
        .unwrap();
    assert_eq!(ov_b.state, SyncStatusKind::Connected);
    assert_eq!(ov_b.missing_count, 0);
    let tree_b = BookTreeStore::open(local_b.path(), &book_id).unwrap();
    assert!(tree_b.meta.drafts.is_empty());
    let trash_b = list_trash(local_b.path(), &book_id, T0 + 700).unwrap();
    assert_eq!(trash_b.items.len(), 1);
    assert_eq!(trash_b.items[0].entry.title, "待删草稿");
    let _ = doc1;
}

#[test]
fn cloud_workspace_import_restores_books_snapshots_trash_and_heatmap_intact() {
    let (app_b, local_a, cloud_dir, save_a, sync_a) = setup_local_and_cloud();
    let (book_id, doc1) = create_sample_book(local_a.path(), "完整迁移作品");
    let draft_id = BookTreeStore::open(local_a.path(), &book_id)
        .unwrap()
        .create_doc(NodeParent::Drafts, None, "废案", T0)
        .unwrap()
        .doc_id;

    save_a
        .save_document_with_date(
            local_a.path(),
            "dev-A",
            &SaveDocumentInput {
                book_id: book_id.clone(),
                doc_id: doc1.clone(),
                content: "长篇正文第一段。".repeat(20),
                expected_hash: None,
            },
            T0 + 100,
            "2026-11-22",
        )
        .unwrap();
    create_snapshot(
        local_a.path(),
        &book_id,
        &doc1,
        "快照备份文本",
        SnapshotKind::Manual,
        "初稿节点",
        "dev-A",
        T0 + 150,
    )
    .unwrap();
    soft_delete_doc(local_a.path(), &book_id, &draft_id, T0 + 180).unwrap();

    sync_a
        .set_sync_target(&save_a, local_a.path(), cloud_dir.path(), "dev-A", T0 + 200)
        .unwrap();

    // 预检只读，不修改云目录。
    let inspect = inspect_cloud_workspace(cloud_dir.path()).unwrap();
    assert!(inspect.valid);
    assert_eq!(inspect.books.len(), 1);
    assert_eq!(inspect.books[0].snapshot_count, 1);
    assert_eq!(inspect.books[0].trash_count, 1);
    assert!(inspect.books[0].has_daily_stats);

    // 全新空白环境导入整库。
    let fresh_local = crate::test_support::tempdir();
    let imported =
        import_workspace_from_cloud(app_b.path(), cloud_dir.path(), fresh_local.path(), T0 + 300)
            .unwrap();
    assert_eq!(imported.imported_books, 1);
    assert_eq!(list_books(fresh_local.path()).unwrap().len(), 1);
    assert_eq!(
        list_snapshots(fresh_local.path(), &book_id, &doc1)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        list_trash(fresh_local.path(), &book_id, T0 + 400)
            .unwrap()
            .items
            .len(),
        1
    );
    let hm = build_heatmap(fresh_local.path(), None, 2026, "2026-11-22").unwrap();
    assert_eq!(hm.total_words, 160);
}
