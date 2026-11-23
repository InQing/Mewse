//! M5 百万字（550 章）性能压测与真实 WPS 云盘（Cloud Files ReparsePoint）联调测试。

use std::fs;
use std::path::{Path, PathBuf};
use std::time::Instant;

use mewse_core::book::library::{create_book, list_books, mount_workspace, CreateBookInput};
use mewse_core::book::trash::{list_trash, soft_delete_doc};
use mewse_core::book::tree::{BookTreeStore, NodeParent};
use mewse_core::doc::{SaveCoordinator, SaveDocumentInput};
use mewse_core::search::search_book;
use mewse_core::snapshot::{create_snapshot, list_snapshots, SnapshotKind};
use mewse_core::stats::heatmap::build_heatmap;
use mewse_core::sync::{
    import_workspace_from_cloud, inspect_cloud_workspace, SyncCoordinator, SyncStatusKind,
};

const T0: i64 = 1_795_000_000_000;

fn make_temp_dir(tag: &str) -> tempfile::TempDir {
    let mut base = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    base.pop();
    base.pop();
    let root = base.join("target").join("test-tmp");
    let _ = fs::create_dir_all(&root);
    tempfile::Builder::new()
        .prefix(&format!("m5-stress-{tag}-"))
        .tempdir_in(root)
        .unwrap()
}

#[test]
fn m5_million_word_library_benchmark_meets_latency_budgets() {
    let local_ws = make_temp_dir("million-local");
    let cloud_dir = make_temp_dir("million-cloud");
    mount_workspace(local_ws.path()).unwrap();

    let save_coord = SaveCoordinator::new();
    let sync_coord = SyncCoordinator::new();

    // 构建 5 部作品 × 110 章 = 550 章，每章约 2050 字（总计约 112.7 万字）。
    let base_para = "雨夜的灯塔在浓雾尽头明灭不定，潮水拍打着生锈的铁锚与旧木栈道。".repeat(32);
    let chapter_body = format!("{base_para}\n{base_para}");

    let mut target_book_id = String::new();
    for b in 0..5 {
        let book = create_book(
            local_ws.path(),
            CreateBookInput {
                title: format!("百万字测试书_{}", b + 1),
                author: "压力测试".to_string(),
                summary: String::new(),
                status: "serializing".to_string(),
                cover_preset: "tide".to_string(),
            },
            T0 + b as i64,
        )
        .unwrap();
        if b == 0 {
            target_book_id = book.book_id.clone();
        }
        let mut store = BookTreeStore::open(local_ws.path(), &book.book_id).unwrap();
        let vol1 = store.meta.volumes[0].volume_id.clone();
        let vol2 = store
            .create_volume("第二卷·远海", T0 + 10)
            .unwrap()
            .volume_id;
        for idx in 2..=55 {
            store
                .create_doc(
                    NodeParent::Volume,
                    Some(&vol1),
                    &format!("第{idx}章"),
                    T0 + idx,
                )
                .unwrap();
        }
        for idx in 1..=55 {
            store
                .create_doc(
                    NodeParent::Volume,
                    Some(&vol2),
                    &format!("远海第{idx}章"),
                    T0 + 100 + idx,
                )
                .unwrap();
        }
        let doc_ids: Vec<String> = store
            .meta
            .volumes
            .iter()
            .flat_map(|v| v.chapters.iter().map(|c| c.doc_id.clone()))
            .collect();
        for (i, did) in doc_ids.into_iter().enumerate() {
            let content = if b == 0 && i == 77 {
                format!("{chapter_body}\n关键伏笔：黑猫叼走了黄铜钥匙。")
            } else {
                chapter_body.clone()
            };
            save_coord
                .save_document_with_date(
                    local_ws.path(),
                    "dev-bench",
                    &SaveDocumentInput {
                        book_id: book.book_id.clone(),
                        doc_id: did,
                        content,
                        expected_hash: None,
                    },
                    T0 + 1000,
                    "2026-11-22",
                )
                .unwrap();
        }
    }

    // 1. 书架打开汇总耗时（只读 5 个 book.json）。
    let t_list = Instant::now();
    let books = list_books(local_ws.path()).unwrap();
    let list_ms = t_list.elapsed().as_millis();
    assert_eq!(books.len(), 5);
    let total_words: u64 = books.iter().map(|b| b.word_count).sum();
    assert!(
        total_words > 1_000_000,
        "总字数应超百万，实际 {total_words}"
    );
    assert!(list_ms < 250, "书架打开耗时过高：{list_ms}ms");

    // 2. 打开 110 章作品目录树耗时。
    let t_tree = Instant::now();
    let mut store = BookTreeStore::open(local_ws.path(), &target_book_id).unwrap();
    let tree = store.load_tree(T0 + 2000, true).unwrap();
    let tree_ms = t_tree.elapsed().as_millis();
    assert_eq!(
        tree.volumes.iter().map(|v| v.chapters.len()).sum::<usize>(),
        110
    );
    assert!(tree_ms < 250, "目录树加载耗时过高：{tree_ms}ms");

    // 3. 全书检索耗时。
    let t_search = Instant::now();
    let hits = search_book(local_ws.path(), &target_book_id, "黄铜钥匙", &[]).unwrap();
    let search_ms = t_search.elapsed().as_millis();
    assert_eq!(hits.len(), 1);
    assert!(search_ms < 400, "全书检索耗时过高：{search_ms}ms");

    // 4. 首次全量备份 + 二次空检 `(size, mtime)` 预筛耗时。
    sync_coord
        .set_sync_target(
            &save_coord,
            local_ws.path(),
            cloud_dir.path(),
            "dev-bench",
            T0 + 3000,
        )
        .unwrap();

    let t_idle = Instant::now();
    let idle_ov = sync_coord
        .overview(&save_coord, local_ws.path(), "dev-bench", true, T0 + 4000)
        .unwrap();
    let idle_ms = t_idle.elapsed().as_millis();
    assert_eq!(idle_ov.state, SyncStatusKind::Connected);
    assert!(idle_ms < 800, "550 章云同步预筛空检耗时过高：{idle_ms}ms");

    println!(
        "[benchmark] words={total_words}, list_books={list_ms}ms, load_tree={tree_ms}ms, search={search_ms}ms, sync_prescreen={idle_ms}ms"
    );
}

struct CleanDirGuard {
    targets: Vec<PathBuf>,
}

impl Drop for CleanDirGuard {
    fn drop(&mut self) {
        for path in &self.targets {
            if path.is_dir() {
                let _ = fs::remove_dir_all(path);
            } else if path.is_file() {
                let _ = fs::remove_file(path);
            }
        }
    }
}

#[test]
fn m5_real_wps_cloud_drive_sync_and_import_roundtrip() {
    let wps_test_dir = Path::new(r"C:\Users\30402\WPSDrive\284523848_1\WPS云盘\test");
    if !wps_test_dir.is_dir() {
        eprintln!("[skip] WPS 云盘测试目录不存在，跳过真盘联调");
        return;
    }

    let book_title = format!("猫织梦WPS联调_{}", std::process::id());
    let mut guard = CleanDirGuard {
        targets: vec![wps_test_dir.join(&book_title)],
    };

    let local_a = make_temp_dir("wps-local-a");
    let app_b = make_temp_dir("wps-app-b");
    let local_b = make_temp_dir("wps-local-b");
    mount_workspace(local_a.path()).unwrap();

    let book = create_book(
        local_a.path(),
        CreateBookInput {
            title: book_title.clone(),
            author: "小黑猫".to_string(),
            summary: "WPS Cloud Files API 联调".to_string(),
            status: "serializing".to_string(),
            cover_preset: "tide".to_string(),
        },
        T0,
    )
    .unwrap();
    let mut store = BookTreeStore::open(local_a.path(), &book.book_id).unwrap();
    let vol_id = store.meta.volumes[0].volume_id.clone();
    let doc1 = store.meta.volumes[0].chapters[0].doc_id.clone();
    let doc2 = store
        .create_doc(
            NodeParent::Volume,
            Some(&vol_id),
            "第二章·云盘初试",
            T0 + 10,
        )
        .unwrap()
        .doc_id;
    let draft_id = store
        .create_doc(NodeParent::Drafts, None, "待删废稿", T0 + 20)
        .unwrap()
        .doc_id;

    let save_a = SaveCoordinator::new();
    let sync_a = SyncCoordinator::new();
    save_a
        .save_document_with_date(
            local_a.path(),
            "dev-wps-a",
            &SaveDocumentInput {
                book_id: book.book_id.clone(),
                doc_id: doc1.clone(),
                content: "本地主书库写下的第一章。".to_string(),
                expected_hash: None,
            },
            T0 + 100,
            "2026-11-23",
        )
        .unwrap();
    save_a
        .save_document_with_date(
            local_a.path(),
            "dev-wps-a",
            &SaveDocumentInput {
                book_id: book.book_id.clone(),
                doc_id: doc2.clone(),
                content: "本地主书库写下的第二章。".to_string(),
                expected_hash: None,
            },
            T0 + 120,
            "2026-11-23",
        )
        .unwrap();
    create_snapshot(
        local_a.path(),
        &book.book_id,
        &doc1,
        "WPS联调前快照",
        SnapshotKind::Manual,
        "手动节点",
        "dev-wps-a",
        T0 + 140,
    )
    .unwrap();
    soft_delete_doc(local_a.path(), &book.book_id, &draft_id, T0 + 160).unwrap();

    // 1. 关联 WPS 云盘目录并推上云。
    let ov1 = sync_a
        .set_sync_target(&save_a, local_a.path(), wps_test_dir, "dev-wps-a", T0 + 200)
        .unwrap();
    assert_eq!(ov1.state, SyncStatusKind::Connected);
    assert!(wps_test_dir
        .join(&book_title)
        .join("_meta/book.json")
        .is_file());

    // 2. 重排章节顺序（第2章移到第1位），验证在 WPSDrive 上两段式移动零假缺失。
    {
        let mut s = BookTreeStore::open(local_a.path(), &book.book_id).unwrap();
        s.move_doc(&doc2, NodeParent::Volume, Some(&vol_id), Some(0), T0 + 300)
            .unwrap();
    }
    sync_a.record_book_activity(local_a.path(), &book.book_id);
    let ov2 = sync_a
        .sync_now(&save_a, local_a.path(), "dev-wps-a", true, T0 + 400)
        .unwrap();
    assert_eq!(ov2.state, SyncStatusKind::Connected);
    assert_eq!(ov2.missing_count, 0);
    assert!(wps_test_dir
        .join(&book_title)
        .join("01_第一卷/001_第二章·云盘初试.txt")
        .is_file());

    // 3. 模拟第二台电脑直接从 WPS 云盘导入整座书库。
    let inspect = inspect_cloud_workspace(wps_test_dir).unwrap();
    assert!(inspect.valid);
    assert!(inspect.books.iter().any(|b| b.book_id == book.book_id));

    let imported =
        import_workspace_from_cloud(app_b.path(), wps_test_dir, local_b.path(), T0 + 500).unwrap();
    assert!(imported.imported_books >= 1);
    assert_eq!(
        list_snapshots(local_b.path(), &book.book_id, &doc1)
            .unwrap()
            .len(),
        1
    );
    assert_eq!(
        list_trash(local_b.path(), &book.book_id, T0 + 600)
            .unwrap()
            .items
            .len(),
        1
    );
    let hm_b = build_heatmap(local_b.path(), Some(&book.book_id), 2026, "2026-11-23").unwrap();
    assert_eq!(hm_b.total_words, 24);

    // 4. 在设备 B 改写并通过 WPS 云盘同步，回到设备 A 检查更新。
    let save_b = SaveCoordinator::new();
    let sync_b = SyncCoordinator::new();
    save_b
        .save_document_with_date(
            local_b.path(),
            "dev-wps-b",
            &SaveDocumentInput {
                book_id: book.book_id.clone(),
                doc_id: doc2.clone(),
                content: "设备B通过WPS云盘发回的新内容。".to_string(),
                expected_hash: None,
            },
            T0 + 700,
            "2026-11-23",
        )
        .unwrap();
    sync_b.record_doc_saved(local_b.path(), &book.book_id, &doc2);
    sync_b
        .sync_now(&save_b, local_b.path(), "dev-wps-b", true, T0 + 800)
        .unwrap();

    let ov_a_pull = sync_a
        .sync_now(&save_a, local_a.path(), "dev-wps-a", true, T0 + 900)
        .unwrap();
    assert_eq!(ov_a_pull.state, SyncStatusKind::PendingPull);
    assert_eq!(ov_a_pull.pending_updates.len(), 1);

    let rels: Vec<String> = ov_a_pull
        .pending_updates
        .iter()
        .map(|u| u.rel_path.clone())
        .collect();
    let applied = sync_a
        .apply_cloud_updates(&save_a, local_a.path(), &rels, "dev-wps-a", T0 + 1000)
        .unwrap();
    assert_eq!(applied.overview.state, SyncStatusKind::Connected);
    assert_eq!(
        fs::read_to_string(
            local_a
                .path()
                .join(&book_title)
                .join("01_第一卷/001_第二章·云盘初试.txt")
        )
        .unwrap(),
        "设备B通过WPS云盘发回的新内容。"
    );

    // 确认清理测试作品，保持用户 WPS云盘\test 干净。
    drop(guard.targets.pop());
    let _ = fs::remove_dir_all(wps_test_dir.join(&book_title));
}
