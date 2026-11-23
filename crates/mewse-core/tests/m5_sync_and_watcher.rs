//! M5 真实磁盘集成测试：
//! 1. 实时 `ActiveBookWatcher`（`notify-debouncer-full` 350ms 防抖 + `EchoGuard` 自写入过滤）；
//! 2. 云目录离线时保留 `PendingSet`，恢复可写后自动增量续传；
//! 3. 仅云端更新列表确认拉取并强制留存 `pre_cloud_update` 保护快照。

use std::fs;
use std::sync::{mpsc, Arc};
use std::time::Duration;

use mewse_core::book::library::{create_book, mount_workspace, CreateBookInput};
use mewse_core::book::tree::BookTreeStore;
use mewse_core::doc::{SaveCoordinator, SaveDocumentInput};
use mewse_core::snapshot::{list_snapshots, SnapshotKind};
use mewse_core::sync::{import_workspace_from_cloud, SyncCoordinator, SyncStatusKind};
use mewse_core::watcher::{ActiveBookWatcher, WatcherFsEventKind};

const T0: i64 = 1_795_000_000_000;

fn make_temp_dir(tag: &str) -> tempfile::TempDir {
    let mut base = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    base.pop();
    base.pop();
    let root = base.join("target").join("test-tmp");
    let _ = fs::create_dir_all(&root);
    tempfile::Builder::new()
        .prefix(&format!("m5-{tag}-"))
        .tempdir_in(root)
        .unwrap()
}

fn workspace() -> tempfile::TempDir {
    let dir = make_temp_dir("ws");
    mount_workspace(dir.path()).unwrap();
    dir
}

#[test]
fn m5_live_notify_watcher_ignores_self_save_and_catches_external_edit() {
    let ws = workspace();
    let book = create_book(
        ws.path(),
        CreateBookInput {
            title: "实时监听测试".to_string(),
            author: String::new(),
            summary: String::new(),
            status: "serializing".to_string(),
            cover_preset: "tide".to_string(),
        },
        T0,
    )
    .unwrap();
    let store = BookTreeStore::open(ws.path(), &book.book_id).unwrap();
    let doc_id = store.meta.volumes[0].chapters[0].doc_id.clone();
    let chapter_path = store.root.join("01_第一卷/001_第一章.txt");

    let coord = Arc::new(SaveCoordinator::new());
    let (tx, rx) = mpsc::channel();
    let _watcher = ActiveBookWatcher::start(ws.path(), &book.book_id, coord.clone(), move |evs| {
        let _ = tx.send(evs);
    })
    .unwrap();

    // 1. 软件自身保存落盘 → EchoGuard 过滤，不应产生事件。
    coord
        .save_document_with_date(
            ws.path(),
            "dev-1",
            &SaveDocumentInput {
                book_id: book.book_id.clone(),
                doc_id: doc_id.clone(),
                content: "软件写的内容".to_string(),
                expected_hash: None,
            },
            T0 + 100,
            "2026-11-22",
        )
        .unwrap();
    assert!(
        rx.recv_timeout(Duration::from_millis(650)).is_err(),
        "自身保存不得触发外部变更事件"
    );

    // 2. 模拟记事本外部写入 → 必须触发 Modified 并携带新内容。
    fs::write(&chapter_path, "记事本外部改写的新正文".as_bytes()).unwrap();
    let mut got_modified = false;
    for _ in 0..8 {
        if let Ok(events) = rx.recv_timeout(Duration::from_millis(700)) {
            if events.iter().any(|e| {
                e.kind == WatcherFsEventKind::Modified
                    && e.doc_id.as_deref() == Some(doc_id.as_str())
                    && e.new_content.as_deref() == Some("记事本外部改写的新正文")
            }) {
                got_modified = true;
                break;
            }
        }
    }
    assert!(got_modified, "真实外部改写必须被 notify 监听感知");
}

#[test]
fn m5_offline_pending_set_recovers_when_cloud_folder_returns() {
    let local_ws = workspace();
    let cloud_parent = make_temp_dir("cloud");
    let cloud_dir = cloud_parent.path().join("cloud-sync");
    fs::create_dir_all(&cloud_dir).unwrap();

    let book = create_book(
        local_ws.path(),
        CreateBookInput {
            title: "离线队列恢复".to_string(),
            author: String::new(),
            summary: String::new(),
            status: "serializing".to_string(),
            cover_preset: "tide".to_string(),
        },
        T0,
    )
    .unwrap();
    let doc_id = BookTreeStore::open(local_ws.path(), &book.book_id)
        .unwrap()
        .meta
        .volumes[0]
        .chapters[0]
        .doc_id
        .clone();

    let save_coord = SaveCoordinator::new();
    let sync_coord = SyncCoordinator::new();
    sync_coord
        .set_sync_target(&save_coord, local_ws.path(), &cloud_dir, "dev-A", T0 + 100)
        .unwrap();

    // 模拟云盘目录暂时被卸载/不可访问：用同名文件或删除模拟离线。
    let cloud_backup = cloud_parent.path().join("cloud-sync-hidden");
    fs::rename(&cloud_dir, &cloud_backup).unwrap();

    save_coord
        .save_document_with_date(
            local_ws.path(),
            "dev-A",
            &SaveDocumentInput {
                book_id: book.book_id.clone(),
                doc_id: doc_id.clone(),
                content: "离线期间保存的新内容".to_string(),
                expected_hash: None,
            },
            T0 + 200,
            "2026-11-22",
        )
        .unwrap();
    sync_coord.record_doc_saved(local_ws.path(), &book.book_id, &doc_id);

    let ov_offline = sync_coord
        .push_pending(&save_coord, local_ws.path(), "dev-A", T0 + 300)
        .unwrap();
    assert_eq!(ov_offline.state, SyncStatusKind::PendingOffline);
    assert!(ov_offline.pending_push_count > 0);

    // 恢复云盘目录后自动增量续传。
    fs::rename(&cloud_backup, &cloud_dir).unwrap();
    let ov_online = sync_coord
        .push_pending(&save_coord, local_ws.path(), "dev-A", T0 + 400)
        .unwrap();
    assert_eq!(ov_online.state, SyncStatusKind::Connected);
    assert_eq!(ov_online.pending_push_count, 0);
    assert_eq!(
        fs::read_to_string(cloud_dir.join("离线队列恢复/01_第一卷/001_第一章.txt")).unwrap(),
        "离线期间保存的新内容"
    );
}

#[test]
fn m5_cloud_update_confirmation_creates_pre_cloud_update_snapshot() {
    let app_b = make_temp_dir("appb");
    let local_a = workspace();
    let cloud = make_temp_dir("cloud2");

    let book = create_book(
        local_a.path(),
        CreateBookInput {
            title: "云更新确认".to_string(),
            author: String::new(),
            summary: String::new(),
            status: "serializing".to_string(),
            cover_preset: "tide".to_string(),
        },
        T0,
    )
    .unwrap();
    let doc_id = BookTreeStore::open(local_a.path(), &book.book_id)
        .unwrap()
        .meta
        .volumes[0]
        .chapters[0]
        .doc_id
        .clone();

    let save_a = SaveCoordinator::new();
    let sync_a = SyncCoordinator::new();
    save_a
        .save_document_with_date(
            local_a.path(),
            "dev-A",
            &SaveDocumentInput {
                book_id: book.book_id.clone(),
                doc_id: doc_id.clone(),
                content: "本地旧版正文".to_string(),
                expected_hash: None,
            },
            T0 + 100,
            "2026-11-22",
        )
        .unwrap();
    sync_a
        .set_sync_target(&save_a, local_a.path(), cloud.path(), "dev-A", T0 + 200)
        .unwrap();

    // 设备 B 导入并写新版推上云。
    let local_b = make_temp_dir("localb");
    import_workspace_from_cloud(app_b.path(), cloud.path(), local_b.path(), T0 + 300).unwrap();
    let save_b = SaveCoordinator::new();
    let sync_b = SyncCoordinator::new();
    save_b
        .save_document_with_date(
            local_b.path(),
            "dev-B",
            &SaveDocumentInput {
                book_id: book.book_id.clone(),
                doc_id: doc_id.clone(),
                content: "云端设备B写入的新版正文".to_string(),
                expected_hash: None,
            },
            T0 + 400,
            "2026-11-22",
        )
        .unwrap();
    sync_b.record_doc_saved(local_b.path(), &book.book_id, &doc_id);
    sync_b
        .sync_now(&save_b, local_b.path(), "dev-B", true, T0 + 500)
        .unwrap();

    // 设备 A 检查更新（不静默覆盖）。
    let ov = sync_a
        .sync_now(&save_a, local_a.path(), "dev-A", true, T0 + 600)
        .unwrap();
    assert_eq!(ov.state, SyncStatusKind::PendingPull);
    assert_eq!(ov.pending_updates.len(), 1);
    assert_eq!(
        fs::read_to_string(local_a.path().join("云更新确认/01_第一卷/001_第一章.txt")).unwrap(),
        "本地旧版正文"
    );

    // 确认拉取：强制为本地旧版创建 PreCloudUpdate 快照后再替换。
    let rels: Vec<String> = ov
        .pending_updates
        .iter()
        .map(|u| u.rel_path.clone())
        .collect();
    let applied = sync_a
        .apply_cloud_updates(&save_a, local_a.path(), &rels, "dev-A", T0 + 700)
        .unwrap();
    assert_eq!(applied.overview.state, SyncStatusKind::Connected);
    assert_eq!(applied.applied.len(), 1);
    assert_eq!(
        fs::read_to_string(local_a.path().join("云更新确认/01_第一卷/001_第一章.txt")).unwrap(),
        "云端设备B写入的新版正文"
    );
    let snaps = list_snapshots(local_a.path(), &book.book_id, &doc_id).unwrap();
    assert_eq!(snaps.len(), 1);
    assert_eq!(snaps[0].kind, SnapshotKind::PreCloudUpdate);
}
