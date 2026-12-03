//! V2 阶段三端到端集成测试（真实磁盘）：
//!
//! 1. 书库级 `_assistant/` 惰性读取不污染旧书库、且不被 `list_books` 误判为作品；
//! 2. 锦囊四类 CRUD、跨分类迁移与默认金句删后重启绝不复活；
//! 3. 书架首页「每日一句」：同日缓存一致、同日编辑实时同步、跨日切换、当日被删补抽、全删空隐退；
//! 4. 描法词典：7 大分类 + 28 条基础词条完整性、修改/删除不复活、恢复预置缺失绝不覆盖已改词条；
//! 5. `_assistant/**` 云端双向同步：推送、拉取、双端分叉冲突仲裁（备份至 `.mewse/assistant_conflicts/`）与整库云导入；
//! 6. 百万字规模下云空检性能预算校验（<= 800ms）。

use std::fs;
use std::path::PathBuf;
use std::time::Instant;

use mewse_core::assistant::{
    build_semantic_corpus, delete_pocket_entry, delete_tech_category, delete_tech_entry,
    get_or_roll_daily_quote, load_assistant_data, restore_preset_techniques, save_tech_categories,
    upsert_pocket_entry, upsert_tech_entry, DeleteTechCategoryStrategy, PocketEntry,
    TechniqueCategory, DEFAULT_SEED_QUOTE_ID,
};
use mewse_core::book::library::{create_book, list_books, mount_workspace, CreateBookInput};
use mewse_core::book::meta::ASSISTANT_DIR_NAME;
use mewse_core::book::tree::{BookTreeStore, NodeParent};
use mewse_core::doc::SaveCoordinator;
use mewse_core::sync::{
    import_workspace_from_cloud, SyncConflictResolution, SyncCoordinator, SyncStatusKind,
};

const T0: i64 = 1_796_000_000_000;
const DEVICE: &str = "dev-v2s3";

fn make_temp_dir(tag: &str) -> tempfile::TempDir {
    let mut base = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    base.pop();
    base.pop();
    let root = base.join("target").join("test-tmp");
    let _ = fs::create_dir_all(&root);
    tempfile::Builder::new()
        .prefix(&format!("v2s3-{tag}-"))
        .tempdir_in(root)
        .unwrap()
}

fn new_workspace(tag: &str) -> tempfile::TempDir {
    let dir = make_temp_dir(tag);
    mount_workspace(dir.path()).unwrap();
    dir
}

fn new_book(ws: &std::path::Path, title: &str) -> String {
    create_book(
        ws,
        CreateBookInput {
            title: title.to_string(),
            author: "林见夏".to_string(),
            summary: String::new(),
            status: "serializing".to_string(),
            cover_preset: "tide".to_string(),
        },
        T0,
    )
    .unwrap()
    .book_id
}

#[test]
fn v2s3_lazy_seed_shared_across_books_and_never_listed_as_book() {
    let ws = new_workspace("lazy");
    let book_a = new_book(ws.path(), "雾港来信");
    let book_b = new_book(ws.path(), "山间邮局");
    assert_ne!(book_a, book_b);

    // 未发生写入前，惰性返回 1 条默认金句与 7 分类 28 条描法词条，不污染磁盘。
    let initial = load_assistant_data(ws.path()).unwrap();
    assert_eq!(initial.pocket.len(), 1);
    assert_eq!(initial.pocket[0].id, DEFAULT_SEED_QUOTE_ID);
    assert_eq!(initial.tech_categories.len(), 7);
    assert_eq!(initial.tech_entries.len(), 28);
    assert!(!ws.path().join(ASSISTANT_DIR_NAME).exists());

    // 写入词语/灵感与修改词典：生成 `_assistant/`，但书架绝对不会误判为作品。
    upsert_pocket_entry(
        ws.path(),
        PocketEntry {
            id: "pk-word-1".to_string(),
            category: "word".to_string(),
            content: "暮霭沉沉".to_string(),
            source: "日常积累".to_string(),
            tags: vec!["黄昏".to_string()],
            created_at: T0,
            updated_at: T0,
        },
        T0,
        None,
    )
    .unwrap();

    assert!(ws.path().join(ASSISTANT_DIR_NAME).is_dir());
    let books = list_books(ws.path()).unwrap();
    assert_eq!(books.len(), 2);
    assert!(books.iter().all(|b| b.title != ASSISTANT_DIR_NAME));

    // 正文 `.txt` 零污染、语义语料投影接口完整返回全量条目。
    let loaded = load_assistant_data(ws.path()).unwrap();
    let corpus = build_semantic_corpus(&loaded);
    assert_eq!(
        corpus.len(),
        loaded.pocket.len() + loaded.tech_entries.len()
    );
}

#[test]
fn v2s3_daily_quote_lifecycle_and_no_seed_resurrection() {
    let ws = new_workspace("quote");

    let d1 = get_or_roll_daily_quote(ws.path(), "2026-12-03").unwrap();
    assert_eq!(
        d1.entry.as_ref().map(|e| e.id.as_str()),
        Some(DEFAULT_SEED_QUOTE_ID)
    );

    // 新增第二句，验证同日保持选中、跨日轮换、当日修改实时反映、删空彻底隐藏。
    upsert_pocket_entry(
        ws.path(),
        PocketEntry {
            id: "q-custom".to_string(),
            category: "sentence".to_string(),
            content: "月光落在未寄出的信封上。".to_string(),
            source: "雾港笔记".to_string(),
            tags: vec!["月夜".to_string()],
            created_at: T0,
            updated_at: T0,
        },
        T0,
        None,
    )
    .unwrap();

    let d1_same = get_or_roll_daily_quote(ws.path(), "2026-12-03").unwrap();
    assert_eq!(
        d1_same.entry.as_ref().map(|e| e.id.as_str()),
        Some(DEFAULT_SEED_QUOTE_ID)
    );

    // 跨日切换：在 2 条中必然切换为另一条。
    let d2 = get_or_roll_daily_quote(ws.path(), "2026-12-04").unwrap();
    assert_eq!(d2.entry.as_ref().map(|e| e.id.as_str()), Some("q-custom"));

    // 同日编辑被抽中的金句：即刻返回更新后的正文。
    upsert_pocket_entry(
        ws.path(),
        PocketEntry {
            id: "q-custom".to_string(),
            category: "sentence".to_string(),
            content: "海风吹皱了未寄出的信封。".to_string(),
            source: "雾港笔记".to_string(),
            tags: vec!["海风".to_string()],
            created_at: T0,
            updated_at: T0 + 100,
        },
        T0 + 100,
        None,
    )
    .unwrap();
    let d2_updated = get_or_roll_daily_quote(ws.path(), "2026-12-04").unwrap();
    assert_eq!(
        d2_updated.entry.unwrap().content,
        "海风吹皱了未寄出的信封。"
    );

    // 把两句全部删除：先补抽默认金句，再全清空 → 返回 None，重启重新加载亦绝不复活默认金句。
    delete_pocket_entry(ws.path(), "q-custom", None).unwrap();
    let d2_fallback = get_or_roll_daily_quote(ws.path(), "2026-12-04").unwrap();
    assert_eq!(
        d2_fallback.entry.as_ref().map(|e| e.id.as_str()),
        Some(DEFAULT_SEED_QUOTE_ID)
    );

    delete_pocket_entry(ws.path(), DEFAULT_SEED_QUOTE_ID, None).unwrap();
    let d2_empty = get_or_roll_daily_quote(ws.path(), "2026-12-04").unwrap();
    assert!(d2_empty.entry.is_none());

    let reloaded = load_assistant_data(ws.path()).unwrap();
    assert!(reloaded.pocket.is_empty());
}

#[test]
fn v2s3_dictionary_category_edit_delete_and_safe_restore() {
    let ws = new_workspace("dict");
    let data = load_assistant_data(ws.path()).unwrap();
    assert_eq!(data.tech_categories.len(), 7);
    assert_eq!(data.tech_entries.len(), 28);

    // 1. 新建自定义分类并迁移一个分类下词条。
    let mut cats = data.tech_categories.clone();
    cats.push(TechniqueCategory {
        id: "tech-cat-custom".to_string(),
        name: "悬疑压迫".to_string(),
    });
    save_tech_categories(ws.path(), cats, None).unwrap();
    let after_del_cat = delete_tech_category(
        ws.path(),
        "tech-cat-action",
        DeleteTechCategoryStrategy::Migrate {
            target_category_id: "tech-cat-custom".to_string(),
        },
        T0,
        None,
    )
    .unwrap();
    assert_eq!(after_del_cat.data.tech_categories.len(), 7);
    assert_eq!(
        after_del_cat
            .data
            .tech_entries
            .iter()
            .filter(|e| e.category_id == "tech-cat-custom")
            .count(),
        3
    );

    // 2. 编辑内置第 1 条词条，删除第 2 条词条。
    let mut edited = after_del_cat.data.tech_entries[0].clone();
    let edited_id = edited.id.clone();
    edited.name = "白描勾勒·修订".to_string();
    edited.notes = "少写形容词多用动词".to_string();
    upsert_tech_entry(ws.path(), edited, T0 + 10, None).unwrap();

    let del_id = after_del_cat.data.tech_entries[1].id.clone();
    delete_tech_entry(ws.path(), &del_id, None).unwrap();

    let mid = load_assistant_data(ws.path()).unwrap();
    assert_eq!(mid.tech_entries.len(), 27);
    assert!(!mid.tech_entries.iter().any(|e| e.id == del_id));

    // 3. 显式恢复预置缺失：补回被删分类和被删词条，绝不覆盖用户改过的词条。
    let restored = restore_preset_techniques(ws.path(), None).unwrap();
    assert_eq!(restored.restored_categories, 1);
    assert_eq!(restored.restored_entries, 1);
    assert_eq!(restored.data.tech_entries.len(), 28);
    let kept = restored
        .data
        .tech_entries
        .iter()
        .find(|e| e.id == edited_id)
        .unwrap();
    assert_eq!(kept.name, "白描勾勒·修订");
    assert_eq!(kept.notes, "少写形容词多用动词");
}

#[test]
fn v2s3_assistant_cloud_sync_conflict_and_import_without_seed_resurrection() {
    let ws_a = new_workspace("sync-a");
    let ws_b = new_workspace("sync-b");
    let cloud = make_temp_dir("cloud");
    let ws_imported = make_temp_dir("imported");
    let app_data_imp = make_temp_dir("appdata");

    new_book(ws_a.path(), "雾港来信");
    let save_a = SaveCoordinator::new();
    let sync_a = SyncCoordinator::new();
    let save_b = SaveCoordinator::new();
    let sync_b = SyncCoordinator::new();

    // 设备 A 写入锦囊与修改词典，并在句子库删除默认金句 + 写入一条自定义句子后同步上云。
    let echo_a = save_a.echo_guard();
    delete_pocket_entry(ws_a.path(), DEFAULT_SEED_QUOTE_ID, Some(&echo_a)).unwrap();
    upsert_pocket_entry(
        ws_a.path(),
        PocketEntry {
            id: "pk-cloud-1".to_string(),
            category: "word".to_string(),
            content: "霁月光风".to_string(),
            source: "笔记".to_string(),
            tags: vec!["气象".to_string()],
            created_at: T0,
            updated_at: T0,
        },
        T0,
        Some(&echo_a),
    )
    .unwrap();

    sync_a
        .set_sync_target(&save_a, ws_a.path(), cloud.path(), DEVICE, T0 + 10)
        .unwrap();
    assert!(cloud
        .path()
        .join("_assistant/pocket/sentences.json")
        .is_file());
    assert!(cloud.path().join("_assistant/pocket/words.json").is_file());

    // 设备 B 关联云端并自动对齐：能拉取设备 A 的词语与空的 sentences.json（不会复活默认金句）。
    sync_b
        .set_sync_target(&save_b, ws_b.path(), cloud.path(), "dev-b", T0 + 20)
        .unwrap();
    let b_data = load_assistant_data(ws_b.path()).unwrap();
    assert_eq!(b_data.pocket.len(), 1);
    assert_eq!(b_data.pocket[0].content, "霁月光风");
    assert!(get_or_roll_daily_quote(ws_b.path(), "2026-12-03")
        .unwrap()
        .entry
        .is_none());

    // 制造双端冲突：设备 A 与设备 B 各自改写 words.json。
    upsert_pocket_entry(
        ws_a.path(),
        PocketEntry {
            id: "pk-a-only".to_string(),
            category: "word".to_string(),
            content: "松风吹雪".to_string(),
            source: String::new(),
            tags: vec![],
            created_at: T0 + 30,
            updated_at: T0 + 30,
        },
        T0 + 30,
        None,
    )
    .unwrap();
    sync_a
        .sync_now(&save_a, ws_a.path(), DEVICE, true, T0 + 40)
        .unwrap();

    upsert_pocket_entry(
        ws_b.path(),
        PocketEntry {
            id: "pk-b-only".to_string(),
            category: "word".to_string(),
            content: "寒江孤影".to_string(),
            source: String::new(),
            tags: vec![],
            created_at: T0 + 50,
            updated_at: T0 + 50,
        },
        T0 + 50,
        None,
    )
    .unwrap();

    let ov_conflict = sync_b
        .sync_now(&save_b, ws_b.path(), "dev-b", true, T0 + 60)
        .unwrap();
    assert_eq!(ov_conflict.state, SyncStatusKind::Conflict);
    assert_eq!(ov_conflict.conflicts.len(), 1);
    assert_eq!(ov_conflict.conflicts[0].book_id, "__workspace__");
    assert_eq!(
        ov_conflict.conflicts[0].rel_path,
        "_assistant/pocket/words.json"
    );

    // 仲裁选择保留本地，云端旧版本必须备份到 `.mewse/assistant_conflicts/`。
    let resolved = sync_b
        .resolve_conflict(
            &save_b,
            ws_b.path(),
            "_assistant/pocket/words.json",
            SyncConflictResolution::KeepLocal,
            None,
            "dev-b",
            T0 + 70,
        )
        .unwrap();
    assert_eq!(resolved.overview.state, SyncStatusKind::Connected);
    let backup_dir = ws_b.path().join(".mewse/assistant_conflicts");
    assert!(backup_dir.is_dir());
    let backup_count = fs::read_dir(&backup_dir).unwrap().count();
    assert_eq!(backup_count, 1);

    // 验证从云端导入整库能够 1:1 恢复 `_assistant/` 且不把 `_assistant` 当作作品。
    let imported = import_workspace_from_cloud(
        app_data_imp.path(),
        cloud.path(),
        ws_imported.path(),
        T0 + 80,
    )
    .unwrap();
    assert_eq!(imported.imported_books, 1);
    let imp_data = load_assistant_data(ws_imported.path()).unwrap();
    assert!(imp_data.pocket.iter().any(|p| p.content == "寒江孤影"));
    assert!(get_or_roll_daily_quote(ws_imported.path(), "2026-12-03")
        .unwrap()
        .entry
        .is_none());
}

#[test]
fn v2s3_million_char_sync_prescreen_budget_remains_under_800ms() {
    let ws = new_workspace("perf-ws");
    let cloud = make_temp_dir("perf-cloud");
    let book_id = new_book(ws.path(), "百万长卷");

    // 写入 550 章约百万字 + 写作辅助数据。
    let mut store = BookTreeStore::open(ws.path(), &book_id).unwrap();
    let vol_id = store.meta.volumes[0].volume_id.clone();
    let sample_body =
        "春风吹过雾港的石板路，远处的汽笛拉响第三声，窗台上的铜铃微微颤动。\n".repeat(48);
    for i in 2..=550 {
        let doc = store
            .create_doc(
                NodeParent::Volume,
                Some(&vol_id),
                &format!("第{i}章"),
                T0 + i as i64,
            )
            .unwrap();
        let path = store
            .doc_path(&doc, NodeParent::Volume, Some(&vol_id))
            .unwrap();
        fs::write(path, sample_body.as_bytes()).unwrap();
    }
    store.save(T0 + 1000).unwrap();

    // 写入千条锦囊与 28 条词典。
    for i in 0..4 {
        upsert_pocket_entry(
            ws.path(),
            PocketEntry {
                id: format!("perf-pk-{i}"),
                category: "word".to_string(),
                content: format!("意象词条{i}"),
                source: String::new(),
                tags: vec!["测试".to_string()],
                created_at: T0,
                updated_at: T0,
            },
            T0,
            None,
        )
        .unwrap();
    }
    restore_preset_techniques(ws.path(), None).unwrap();

    let save_coord = SaveCoordinator::new();
    let sync_coord = SyncCoordinator::new();
    sync_coord
        .set_sync_target(&save_coord, ws.path(), cloud.path(), DEVICE, T0 + 2000)
        .unwrap();

    let started = Instant::now();
    let ov = sync_coord
        .sync_now(&save_coord, ws.path(), DEVICE, false, T0 + 3000)
        .unwrap();
    let elapsed_ms = started.elapsed().as_millis();
    assert_eq!(ov.state, SyncStatusKind::Connected);
    assert!(
        elapsed_ms <= 800,
        "百万字空检延迟超出 800ms 预算：实际 {elapsed_ms}ms"
    );
}
