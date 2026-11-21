//! M1 端到端集成测试：在真实磁盘上跑通
//! 「首次启动引导 → 建库 → 新建作品 → 编辑作品（含改名联动重命名）→ 移除 → 冷启动恢复」。
//!
//! 这些断言直接对应《开发计划.md》M1 验收标准 2、3 条。

use std::fs;

use mewse_core::app::{bootstrap, mount_and_remember, remember_opened_book};
use mewse_core::book::library::{
    create_book, list_books, remove_book, update_book, BookUpdate, CreateBookInput,
};
use mewse_core::book::meta::{BookMeta, BookStatus};
use mewse_core::config::app::{config_path, AppConfig};
use mewse_core::config::workspace::{workspace_state_path, WorkspaceState};
use mewse_core::MewseError;

/// 在工作区内创建隔离的临时目录（避免受限环境下的系统 TEMP）。
fn temp_dir(tag: &str) -> std::path::PathBuf {
    let mut base = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    base.pop();
    base.pop();
    let dir = base
        .join("target")
        .join("test-tmp")
        .join(format!("e2e-{tag}-{}", std::process::id()));
    let _ = fs::remove_dir_all(&dir);
    fs::create_dir_all(&dir).unwrap();
    dir
}

fn create_input(title: &str, status: &str, cover: &str) -> CreateBookInput {
    CreateBookInput {
        title: title.to_string(),
        author: "林见夏".to_string(),
        summary: "一座不存在的港口，一封迟到二十年的信。".to_string(),
        status: status.to_string(),
        cover_preset: cover.to_string(),
    }
}

#[test]
fn m1_full_lifecycle_on_real_disk() {
    let root = temp_dir("lifecycle");
    let app_data = root.join("appdata");
    let library = root.join("MewseLibrary");
    fs::create_dir_all(&app_data).unwrap();

    /* ---------------- 1. 首次启动：无配置、无书库 ---------------- */
    let first = bootstrap(&app_data).unwrap();
    assert!(first.is_first_launch, "首次启动应进入引导页");
    assert!(first.workspace.is_none());
    assert!(config_path(&app_data).is_file(), "应落盘 app_config.json");
    let device_id = first.config.device_id.clone();
    assert!(device_id.starts_with("dev-"));

    /* ---------------- 2. 建库挂载 ---------------- */
    let (config, snapshot, _state) = mount_and_remember(&app_data, &library).unwrap();
    assert!(snapshot.books.is_empty());
    assert_eq!(
        config.last_workspace_path.as_deref(),
        Some(library.display().to_string().as_str())
    );
    assert!(library.join(".mewse/workspace_state.json").is_file());
    assert_eq!(
        AppConfig::load(&config_path(&app_data))
            .unwrap()
            .unwrap()
            .device_id,
        device_id,
        "deviceId 必须在多次启动之间保持稳定"
    );

    /* ---------------- 3. 新建作品：磁盘结构精确初始化 ---------------- */
    let book = create_book(
        &library,
        create_input("雾港来信", "serializing", "tide"),
        1_794_000_000_000,
    )
    .unwrap();
    let book_root = library.join("雾港来信");
    for dir in [
        "_meta",
        "_meta/snapshots",
        "_trash",
        "_worldbook",
        "00_灵感与草稿箱",
        "01_第一卷",
    ] {
        assert!(book_root.join(dir).is_dir(), "缺少目录：{dir}");
    }
    assert!(book_root.join("01_第一卷/001_第一章.txt").is_file());

    let meta = BookMeta::load(&book_root.join("_meta/book.json")).unwrap();
    assert_eq!(meta.title, "雾港来信");
    assert_eq!(meta.status, BookStatus::Serializing);
    assert_eq!(meta.volumes.len(), 1);
    assert_eq!(meta.volumes[0].folder_name, "01_第一卷");
    assert_eq!(meta.volumes[0].chapters[0].title, "第一章");
    assert_eq!(meta.book_id, book.book_id);

    /* ---------------- 4. 编辑作品：改名联动文件夹重命名 ---------------- */
    let renamed = update_book(
        &library,
        &book.book_id,
        BookUpdate {
            title: Some("雾港来信：终章".to_string()),
            status: Some("completed".to_string()),
            summary: Some("修订后的简介".to_string()),
            ..Default::default()
        },
        1_795_000_000_000,
    )
    .unwrap();
    assert_eq!(renamed.title, "雾港来信：终章");
    assert_eq!(renamed.status, BookStatus::Completed);
    assert!(!library.join("雾港来信").exists(), "旧文件夹应已改名");
    assert!(library
        .join("雾港来信：终章/01_第一卷/001_第一章.txt")
        .is_file());
    assert_eq!(list_books(&library).unwrap().len(), 1);

    /* ---------------- 5. 记录打开的文档 ---------------- */
    let doc_id = meta.volumes[0].chapters[0].doc_id.clone();
    let mut state = remember_opened_book(&library, Some(&book.book_id)).unwrap();
    state
        .book_view_states
        .get_mut(&book.book_id)
        .unwrap()
        .last_opened_doc_id = Some(doc_id.clone());
    state.save(&workspace_state_path(&library)).unwrap();
    let reloaded = WorkspaceState::load(&workspace_state_path(&library))
        .unwrap()
        .unwrap();
    assert_eq!(
        reloaded.last_opened_book_id.as_deref(),
        Some(book.book_id.as_str())
    );
    assert_eq!(
        reloaded.book_view_states[&book.book_id]
            .last_opened_doc_id
            .as_deref(),
        Some(doc_id.as_str())
    );

    /* ---------------- 6. 关闭再启动：恢复书库、最近列表与主题 ---------------- */
    let mut cfg = AppConfig::load(&config_path(&app_data)).unwrap().unwrap();
    cfg.set_theme("green").unwrap();
    cfg.save(&config_path(&app_data)).unwrap();

    let restored = bootstrap(&app_data).unwrap();
    assert!(!restored.is_first_launch);
    let ws = restored.workspace.as_ref().expect("应自动恢复上次书库");
    assert_eq!(ws.workspace_path, library.display().to_string());
    assert_eq!(ws.books.len(), 1);
    assert_eq!(ws.books[0].title, "雾港来信：终章");
    assert_eq!(restored.config.theme, "green", "护眼主题必须跨重启保持");
    assert_eq!(restored.config.device_id, device_id);
    assert_eq!(
        restored
            .workspace_state
            .as_ref()
            .unwrap()
            .last_opened_book_id
            .as_deref(),
        Some(book.book_id.as_str())
    );

    /* ---------------- 7. 从书架移除：文稿完整保留 ---------------- */
    let removal = remove_book(&library, &book.book_id, false).unwrap();
    assert!(!removal.deleted_files);
    assert!(list_books(&library).unwrap().is_empty());
    let archived = library
        .join(".mewse/removed")
        .join(removal.archived_folder.as_ref().unwrap());
    assert!(
        archived.join("_meta/book.json").is_file(),
        "移除后文稿必须保留"
    );
    assert!(archived.join("01_第一卷/001_第一章.txt").is_file());

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn m1_book_isolation_between_libraries() {
    let root = temp_dir("isolation");
    let app_data = root.join("appdata");
    let lib_a = root.join("LibraryA");
    let lib_b = root.join("LibraryB");
    fs::create_dir_all(&app_data).unwrap();

    mount_and_remember(&app_data, &lib_a).unwrap();
    create_book(&lib_a, create_input("A书", "serializing", "tide"), 10).unwrap();

    mount_and_remember(&app_data, &lib_b).unwrap();
    assert!(list_books(&lib_b).unwrap().is_empty(), "切换书库不得串库");
    create_book(&lib_b, create_input("B书", "serializing", "mountain"), 20).unwrap();

    assert_eq!(list_books(&lib_a).unwrap()[0].title, "A书");
    assert_eq!(list_books(&lib_b).unwrap()[0].title, "B书");

    // 切换回 A 后，引导应恢复到 A（最近一次挂载）。
    mount_and_remember(&app_data, &lib_a).unwrap();
    let restored = bootstrap(&app_data).unwrap();
    let ws = restored.workspace.unwrap();
    assert_eq!(ws.workspace_path, lib_a.display().to_string());
    assert_eq!(ws.books[0].title, "A书");

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn m1_rename_conflict_never_damages_files() {
    let root = temp_dir("conflict");
    let library = root.join("MewseLibrary");
    fs::create_dir_all(&library).unwrap();
    mount_and_remember(&root.join("appdata"), &library).unwrap();

    let first = create_book(&library, create_input("甲书", "serializing", "tide"), 1).unwrap();
    create_book(&library, create_input("乙书", "serializing", "summer"), 2).unwrap();

    let err = update_book(
        &library,
        &first.book_id,
        BookUpdate {
            title: Some("乙书".to_string()),
            ..Default::default()
        },
        3,
    )
    .unwrap_err();
    assert!(matches!(err, MewseError::NameConflict { .. }));

    // 冲突后：原目录、元数据与另一部作品都完好无损。
    assert!(library.join("甲书/_meta/book.json").is_file());
    assert!(library.join("乙书/_meta/book.json").is_file());
    let books = list_books(&library).unwrap();
    assert_eq!(books.len(), 2);
    let titles: Vec<_> = books.iter().map(|b| b.title.as_str()).collect();
    assert!(titles.contains(&"甲书") && titles.contains(&"乙书"));

    let _ = fs::remove_dir_all(&root);
}

#[test]
fn m1_atomic_write_survives_repeated_updates() {
    let dir = temp_dir("atomic");
    let path = dir.join("_meta/book.json");
    for i in 0..50 {
        let payload = format!("{{\"round\":{i}}}");
        mewse_core::fs::atomic_write(&path, payload.as_bytes()).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), payload);
    }
    // 无残留临时文件
    let stray_temp: Vec<_> = fs::read_dir(&dir)
        .unwrap()
        .flatten()
        .filter(|e| mewse_core::fs::is_temp_artifact(&e.path()))
        .collect();
    assert!(stray_temp.is_empty());
    let _ = fs::remove_dir_all(&dir);
}
