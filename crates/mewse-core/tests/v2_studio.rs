//! V2 阶段一「设定台（Studio）」端到端真实磁盘集成测试：
//!
//! 1. 设定台全量 CRUD（世界书分类与词条、人物卡与关系网画布、大纲与多时间轴）及联动清理；
//! 2. 严格三层分离：设定台任何操作绝不修改章节 `.txt` 字节内容；
//! 3. 双向云同步闭环：增量推送、直删传播不复生、双端分叉冲突拦截与仲裁、云端整库导入完整还原 `_worldbook/**`。

use std::fs;
use std::sync::Arc;

use mewse_core::book::library::{create_book, CreateBookInput};
use mewse_core::book::tree::{BookTreeStore, NodeParent};
use mewse_core::doc::{SaveCoordinator, SaveDocumentInput};
use mewse_core::studio::{
    CharacterAttr, CharacterEdge, CharacterGraph, CharacterItem, DeleteCategoryStrategy,
    GraphNodeState, PlotBeat, PlotTimelines, StudioCoordinator, TimelineEvent, TimelineTrack,
    WorldEntry, STUDIO_SCHEMA_VERSION,
};
use mewse_core::sync::{
    import_workspace_from_cloud, SyncConflictResolution, SyncCoordinator, SyncStatusKind,
};

fn init_ws() -> (tempfile::TempDir, tempfile::TempDir) {
    (tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap())
}

#[test]
fn studio_crud_preserves_chapter_txt_and_syncs_with_delete_and_conflict_protection() {
    let (local_dir, cloud_dir) = init_ws();
    let local_root = local_dir.path();
    let cloud_root = cloud_dir.path();
    let now = 1_796_100_000_000;

    let save_coord = SaveCoordinator::new();
    let sync_coord = SyncCoordinator::new();
    let studio_coord = StudioCoordinator::new();
    let echo = Arc::new(save_coord.echo_guard());

    // 1. 创建作品并写入一章纯净正文，后续校验其字节纹丝不动。
    let book = create_book(
        local_root,
        CreateBookInput {
            title: "雾港来信".into(),
            author: "林见夏".into(),
            summary: "".into(),
            status: "serializing".into(),
            cover_preset: "tide".into(),
        },
        now,
    )
    .unwrap();
    let store = BookTreeStore::open(local_root, &book.book_id).unwrap();
    let first_doc_id = store.meta.volumes[0].chapters[0].doc_id.clone();
    let chapter_text = "沈舟推开旧灯塔的铜门，潮声扑面而来。";
    save_coord
        .save_document_with_date(
            local_root,
            "dev-a",
            &SaveDocumentInput {
                book_id: book.book_id.clone(),
                doc_id: first_doc_id.clone(),
                content: chapter_text.to_string(),
                expected_hash: None,
            },
            now,
            "2026-12-01",
        )
        .unwrap();
    let (_, _, ch_node) = store.find_doc(&first_doc_id).unwrap();
    let chapter_abs = store
        .doc_path(
            &ch_node,
            NodeParent::Volume,
            Some(&store.meta.volumes[0].volume_id),
        )
        .unwrap();
    let chapter_bytes_before = fs::read(&chapter_abs).unwrap();

    // 2. 设定台写入世界书、人物、关系网、大纲、时间轴。
    let out_w1 = studio_coord
        .upsert_world_entry(
            local_root,
            &book.book_id,
            WorldEntry {
                id: "w-lighthouse".into(),
                category_id: "cat-place".into(),
                name: "旧灯塔".into(),
                aliases: vec!["灯塔".into()],
                tags: vec!["禁区".into()],
                body: "北岬尽头的废弃石塔。".into(),
                updated_at: 0,
            },
            now,
            Some(&echo),
        )
        .unwrap();
    assert_eq!(out_w1.changed_rel_paths.len(), 1);

    studio_coord
        .upsert_world_entry(
            local_root,
            &book.book_id,
            WorldEntry {
                id: "w-temp".into(),
                category_id: "cat-item".into(),
                name: "旧罗盘".into(),
                aliases: vec![],
                tags: vec![],
                body: "测试删除的道具。".into(),
                updated_at: 0,
            },
            now,
            Some(&echo),
        )
        .unwrap();

    for (id, name) in [("c-shen", "沈舟"), ("c-lin", "林素")] {
        studio_coord
            .upsert_character(
                local_root,
                &book.book_id,
                CharacterItem {
                    id: id.into(),
                    name: name.into(),
                    aliases: vec![],
                    roles: vec!["主角".into()],
                    summary: "人物简介".into(),
                    attrs: vec![CharacterAttr {
                        key: "身份".into(),
                        value: "气象员".into(),
                    }],
                    notes: "详情笔记".into(),
                    updated_at: 0,
                },
                now,
                Some(&echo),
            )
            .unwrap();
    }

    let mut graph = CharacterGraph::default();
    graph.nodes.insert(
        "c-shen".into(),
        GraphNodeState {
            in_graph: true,
            x: 120.0,
            y: 120.0,
        },
    );
    graph.nodes.insert(
        "c-lin".into(),
        GraphNodeState {
            in_graph: true,
            x: 380.0,
            y: 120.0,
        },
    );
    graph.edges.push(CharacterEdge {
        id: "e-1".into(),
        from: "c-shen".into(),
        to: "c-lin".into(),
        label: "母子".into(),
        bidirectional: true,
        note: "".into(),
    });
    studio_coord
        .save_character_graph(local_root, &book.book_id, graph, Some(&echo))
        .unwrap();

    studio_coord
        .save_master_outline(local_root, &book.book_id, "# 全书总纲".into(), Some(&echo))
        .unwrap();
    studio_coord
        .save_plot_beats(
            local_root,
            &book.book_id,
            vec![PlotBeat {
                id: "b-1".into(),
                title: "第一阶段".into(),
                body: "返乡".into(),
                done: true,
            }],
            Some(&echo),
        )
        .unwrap();
    studio_coord
        .save_plot_timelines(
            local_root,
            &book.book_id,
            PlotTimelines {
                schema_version: STUDIO_SCHEMA_VERSION,
                active_track_id: "tl-main".into(),
                tracks: vec![TimelineTrack {
                    id: "tl-main".into(),
                    name: "主线时间轴".into(),
                    events: vec![TimelineEvent {
                        id: "ev-1".into(),
                        time: "9月1日".into(),
                        title: "归港".into(),
                        desc: "".into(),
                    }],
                }],
            },
            Some(&echo),
        )
        .unwrap();

    // 校验章节 .txt 字节零变动！
    assert_eq!(fs::read(&chapter_abs).unwrap(), chapter_bytes_before);

    // 3. 关联云备份并全量同步上云。
    let overview = sync_coord
        .set_sync_target(&save_coord, local_root, cloud_root, "dev-a", now + 1000)
        .unwrap();
    assert_eq!(overview.state, SyncStatusKind::Connected);
    let cloud_entry = cloud_root.join("雾港来信/_worldbook/world/entries/w-lighthouse.md");
    assert!(cloud_entry.is_file());
    assert!(cloud_root
        .join("雾港来信/_worldbook/world/entries/w-temp.md")
        .is_file());

    // 4. 本地直接删除 w-temp 并登记 intentional_delete → 同步后云端也删除，不会复活！
    let del_out = studio_coord
        .delete_world_entry(local_root, &book.book_id, "w-temp", Some(&echo))
        .unwrap();
    for rel in &del_out.deleted_rel_paths {
        sync_coord.record_intentional_delete(local_root, rel, None);
    }
    let after_del_sync = sync_coord
        .sync_now(&save_coord, local_root, "dev-a", true, now + 2000)
        .unwrap();
    assert_eq!(after_del_sync.state, SyncStatusKind::Connected);
    assert!(!cloud_root
        .join("雾港来信/_worldbook/world/entries/w-temp.md")
        .exists());
    let reloaded = studio_coord.load(local_root, &book.book_id).unwrap();
    assert_eq!(reloaded.world.entries.len(), 1);

    // 5. 双端同时修改 w-lighthouse.md → 必须触发冲突保护而不静默覆盖！
    studio_coord
        .upsert_world_entry(
            local_root,
            &book.book_id,
            WorldEntry {
                id: "w-lighthouse".into(),
                category_id: "cat-place".into(),
                name: "旧灯塔".into(),
                aliases: vec!["灯塔".into()],
                tags: vec!["禁区".into()],
                body: "本地修改的新描述。".into(),
                updated_at: 0,
            },
            now + 3000,
            Some(&echo),
        )
        .unwrap();
    let cloud_modified = fs::read_to_string(&cloud_entry)
        .unwrap()
        .replace("北岬尽头的废弃石塔。", "云端另一台设备改写的描述。");
    fs::write(&cloud_entry, cloud_modified.as_bytes()).unwrap();

    let conflict_ov = sync_coord
        .sync_now(&save_coord, local_root, "dev-a", true, now + 4000)
        .unwrap();
    assert_eq!(conflict_ov.state, SyncStatusKind::Conflict);
    assert_eq!(conflict_ov.conflicts.len(), 1);
    assert_eq!(conflict_ov.conflicts[0].location_label, "设定台");

    // 6. 冲突仲裁选择采用云端，本地版本应备份到 _meta/worldbook_conflicts/。
    let resolved = sync_coord
        .resolve_conflict(
            &save_coord,
            local_root,
            &conflict_ov.conflicts[0].rel_path,
            SyncConflictResolution::UseCloud,
            None,
            "dev-a",
            now + 5000,
        )
        .unwrap();
    assert_eq!(resolved.overview.state, SyncStatusKind::Connected);
    assert!(resolved.content.contains("云端另一台设备改写的描述"));
    let conflict_backups: Vec<_> =
        fs::read_dir(local_root.join("雾港来信/_meta/worldbook_conflicts"))
            .unwrap()
            .flatten()
            .collect();
    assert_eq!(conflict_backups.len(), 1);

    // 7. 分类删除策略（迁移后删除）。
    studio_coord
        .delete_world_category(
            local_root,
            &book.book_id,
            "cat-place",
            DeleteCategoryStrategy::Migrate {
                target_category_id: "cat-rule".into(),
            },
            now + 6000,
            Some(&echo),
        )
        .unwrap();
    let after_migrate = studio_coord.load(local_root, &book.book_id).unwrap();
    assert_eq!(after_migrate.world.entries[0].category_id, "cat-rule");

    // 8. 空白新环境从云目录导入整库，完整还原 _worldbook/**！
    let restored_app_data = tempfile::tempdir().unwrap();
    let restored_dir = tempfile::tempdir().unwrap();
    let imported = import_workspace_from_cloud(
        restored_app_data.path(),
        cloud_root,
        restored_dir.path(),
        now + 7000,
    )
    .unwrap();
    assert_eq!(imported.imported_books, 1);
    let imported_studio = studio_coord
        .load(restored_dir.path(), &book.book_id)
        .unwrap();
    assert_eq!(imported_studio.world.entries.len(), 1);
    assert_eq!(imported_studio.characters.items.len(), 2);
    assert_eq!(imported_studio.characters.graph.edges.len(), 1);
    assert_eq!(imported_studio.plot.master_outline, "# 全书总纲");
    assert_eq!(imported_studio.plot.beats.len(), 1);
    assert_eq!(imported_studio.plot.timelines.tracks[0].events.len(), 1);
}
