//! V2 阶段二封版集成测试（真实磁盘端到端）：
//!
//! 1. `_journal/**` 全部结构化文件 CRUD 往返与旧作品零污染惰性读取；
//! 2. 纯本地写作体检：节奏指标、高频词提取（过滤虚词/专名）与忽略词持久化；
//! 3. 设定全书出场反查与快照护航批量改名（含逐条勾选排除与快照回退能力）；
//! 4. Phase B5 `_journal/**` 云双向同步：新增推送、云端改动拉取、直删传播与双端分叉冲突备份。

use std::fs;
use std::path::PathBuf;

use mewse_core::book::library::{create_book, mount_workspace, CreateBookInput};
use mewse_core::book::tree::{BookTreeStore, NodeParent};
use mewse_core::doc::SaveCoordinator;
use mewse_core::journal::{
    build_check_report, load_journal_data, locate_word_occurrences, save_annotations,
    save_chapter_meta, save_check_prefs, save_foreshadows, save_notes, AnnotationItem, CheckPrefs,
    ForeshadowAnchor, ForeshadowItem, NoteItem, TextAnchor, CHECK_SCOPE_BOOK, CHECK_SCOPE_CHAPTER,
};
use mewse_core::snapshot::{list_snapshots, read_snapshot, SnapshotKind};
use mewse_core::studio::{
    apply_book_rename, load_studio_data, scan_occurrences, upsert_character, upsert_world_entry,
    CharacterItem, RenameSelection, WorldEntry,
};
use mewse_core::sync::{import_workspace_from_cloud, SyncCoordinator, SyncStatusKind};

const T0: i64 = 1_795_000_000_000;
const DEVICE: &str = "dev-v2s24";

fn make_temp_dir(tag: &str) -> tempfile::TempDir {
    let mut base = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    base.pop();
    base.pop();
    let root = base.join("target").join("test-tmp");
    let _ = fs::create_dir_all(&root);
    tempfile::Builder::new()
        .prefix(&format!("v2s24-{tag}-"))
        .tempdir_in(root)
        .unwrap()
}

fn workspace() -> tempfile::TempDir {
    let dir = make_temp_dir("ws");
    mount_workspace(dir.path()).unwrap();
    dir
}

struct BookFixture {
    workspace: tempfile::TempDir,
    book_id: String,
    first_doc: String,
    second_doc: String,
}

/// 建立一部含两章正文的真实作品，正文写入磁盘。
fn make_book(title: &str) -> BookFixture {
    let ws = workspace();
    let book = create_book(
        ws.path(),
        CreateBookInput {
            title: title.to_string(),
            author: "林见夏".to_string(),
            summary: String::new(),
            status: "serializing".to_string(),
            cover_preset: "tide".to_string(),
        },
        T0,
    )
    .unwrap();
    let mut store = BookTreeStore::open(ws.path(), &book.book_id).unwrap();
    let vol_id = store.meta.volumes[0].volume_id.clone();
    let folder = store.meta.volumes[0].folder_name.clone();
    let first = store.meta.volumes[0].chapters[0].doc_id.clone();
    let first_file = store.meta.volumes[0].chapters[0].file_name.clone();
    let second = store
        .create_doc(NodeParent::Volume, Some(&vol_id), "第二章 旧灯塔", T0 + 100)
        .unwrap();

    let first_path = store.root.join(&folder).join(&first_file);
    fs::write(
        &first_path,
        "沈舟是在第三声船鸣响起时醒来的。\n「你听见了吗？」母亲问。\n「听见了。」他说。".as_bytes(),
    )
    .unwrap();
    let second_path = store.root.join(&folder).join(&second.file_name);
    fs::write(
        &second_path,
        "沈舟微微一笑。\n---\n低缓，悠长的船鸣。低缓，悠长的船鸣。低缓，悠长的船鸣。".as_bytes(),
    )
    .unwrap();

    BookFixture {
        workspace: ws,
        book_id: book.book_id,
        first_doc: first,
        second_doc: second.doc_id,
    }
}

fn book_folder(fixture: &BookFixture) -> String {
    let store = BookTreeStore::open(fixture.workspace.path(), &fixture.book_id).unwrap();
    store
        .root
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap()
}

fn chapter_path(fixture: &BookFixture, doc_id: &str) -> PathBuf {
    let store = BookTreeStore::open(fixture.workspace.path(), &fixture.book_id).unwrap();
    let (parent, volume_id, node) = store.find_doc(doc_id).unwrap();
    store.doc_path(&node, parent, volume_id.as_deref()).unwrap()
}

fn journal_dir(fixture: &BookFixture) -> PathBuf {
    let store = BookTreeStore::open(fixture.workspace.path(), &fixture.book_id).unwrap();
    store.root.join("_journal")
}

#[test]
fn v2s24_journal_full_roundtrip_and_lazy_old_book() {
    let fixture = make_book("雾港来信");
    let ws = fixture.workspace.path();
    let book_id = &fixture.book_id;

    // 旧作品尚未产生 `_journal/`：惰性读取返回空结构且不污染磁盘。
    let journal = journal_dir(&fixture);
    assert!(!journal.exists());
    let empty = load_journal_data(ws, book_id).unwrap();
    assert!(empty.annotations.is_empty() && empty.foreshadows.is_empty() && empty.notes.is_empty());
    assert!(!journal.exists());

    // 写入批注 / 伏笔 / 灵感 / 作话 / 忽略词，全部可往返。
    let txt_before = fs::read(chapter_path(&fixture, &fixture.first_doc)).unwrap();
    save_annotations(
        ws,
        book_id,
        vec![AnnotationItem {
            id: "ann-v2".to_string(),
            doc_id: fixture.first_doc.clone(),
            ann_type: "fix".to_string(),
            content: "船鸣的层次可以再厚一点".to_string(),
            anchor: TextAnchor {
                doc_id: fixture.first_doc.clone(),
                kind: "range".to_string(),
                quote: "第三声船鸣".to_string(),
                prefix: String::new(),
                suffix: String::new(),
                start: 5,
                end: 10,
                orphaned: false,
            },
            resolved: false,
            created_at: T0,
            updated_at: T0,
        }],
        None,
    )
    .unwrap();
    save_foreshadows(
        ws,
        book_id,
        vec![ForeshadowItem {
            id: "fs-v2".to_string(),
            title: "第四声船鸣".to_string(),
            truth: "撤离警报".to_string(),
            status: "open".to_string(),
            arc_tag: "船鸣真相".to_string(),
            notes: String::new(),
            anchors: vec![ForeshadowAnchor {
                id: "fa-v2".to_string(),
                role: "plant".to_string(),
                note: String::new(),
                anchor: TextAnchor {
                    doc_id: fixture.first_doc.clone(),
                    kind: "range".to_string(),
                    quote: "第三声船鸣".to_string(),
                    prefix: String::new(),
                    suffix: String::new(),
                    start: 5,
                    end: 10,
                    orphaned: false,
                },
                created_at: T0,
            }],
            created_at: T0,
            updated_at: T0,
        }],
        None,
    )
    .unwrap();
    save_notes(
        ws,
        book_id,
        vec![NoteItem {
            id: "note-v2".to_string(),
            text: "雨棚滴水声压低情绪".to_string(),
            tags: vec!["氛围".to_string()],
            pinned: true,
            used: false,
            created_at: T0,
            updated_at: T0,
        }],
        None,
    )
    .unwrap();
    save_chapter_meta(
        ws,
        book_id,
        &fixture.first_doc,
        Some("下一章揭晓船鸣真相".to_string()),
        None,
        T0,
        None,
    )
    .unwrap();
    save_check_prefs(
        ws,
        book_id,
        CheckPrefs {
            schema_version: 1,
            ignored_words: vec!["微微一笑".to_string()],
        },
        None,
    )
    .unwrap();

    let reloaded = load_journal_data(ws, book_id).unwrap();
    assert_eq!(reloaded.annotations.len(), 1);
    assert_eq!(reloaded.foreshadows.len(), 1);
    assert_eq!(reloaded.notes.len(), 1);
    assert_eq!(
        reloaded.chapters[&fixture.first_doc].author_note.as_deref(),
        Some("下一章揭晓船鸣真相")
    );
    assert_eq!(
        reloaded.check_prefs.ignored_words,
        vec!["微微一笑".to_string()]
    );
    // 手账写入绝不触碰章节正文
    assert_eq!(
        fs::read(chapter_path(&fixture, &fixture.first_doc)).unwrap(),
        txt_before
    );
}

#[test]
fn v2s24_check_report_extracts_rhythm_and_filters_phrases() {
    let fixture = make_book("雾港来信");
    let ws = fixture.workspace.path();
    let book_id = &fixture.book_id;

    // 设定一台世界书词条与人物卡，验证专名自动排除。
    upsert_world_entry(
        ws,
        book_id,
        WorldEntry {
            id: "w-1".to_string(),
            category_id: "cat-place".to_string(),
            name: "旧灯塔".to_string(),
            aliases: vec![],
            tags: vec![],
            body: String::new(),
            updated_at: T0,
        },
        T0,
        None,
    )
    .unwrap();
    upsert_character(
        ws,
        book_id,
        CharacterItem {
            id: "c-1".to_string(),
            name: "沈舟".to_string(),
            aliases: vec!["阿舟".to_string()],
            roles: vec![],
            summary: String::new(),
            attrs: vec![],
            notes: String::new(),
            updated_at: T0,
        },
        T0,
        None,
    )
    .unwrap();
    let studio = load_studio_data(ws, book_id).unwrap();

    save_check_prefs(
        ws,
        book_id,
        CheckPrefs {
            schema_version: 1,
            ignored_words: vec!["微微一笑".to_string()],
        },
        None,
    )
    .unwrap();

    // 单章范围：对话占比应大于 0，且分割线不计入段落数。
    let chapter = build_check_report(
        ws,
        book_id,
        CHECK_SCOPE_CHAPTER,
        Some(&fixture.first_doc),
        &[],
        Some(&studio),
        &["微微一笑".to_string()],
    )
    .unwrap();
    assert_eq!(chapter.doc_count, 1);
    assert!(chapter.metrics.dialogue_percent > 0);
    assert_eq!(chapter.metrics.paragraph_count, 3);
    // 首段「沈舟是在第三声船鸣响起时醒来的。」共 16 字（含句号）
    assert_eq!(chapter.metrics.max_paragraph_length, 16);

    // 全书范围：高频词不得包含专名或已忽略词，且应含「低缓」「悠长」类个人口癖。
    let book_report = build_check_report(
        ws,
        book_id,
        CHECK_SCOPE_BOOK,
        Some(&fixture.second_doc),
        &[],
        Some(&studio),
        &["微微一笑".to_string()],
    )
    .unwrap();
    assert_eq!(book_report.doc_count, 2);
    assert!(book_report.metrics.word_count > 0);
    assert!(book_report.trend.iter().any(|p| p.active));
    let words: Vec<&str> = book_report
        .phrases
        .iter()
        .map(|p| p.word.as_str())
        .collect();
    assert!(
        words
            .iter()
            .any(|w| w.contains("低缓") || w.contains("悠长")),
        "应提取出真正的个人高频词：{words:?}"
    );
    assert!(!words
        .iter()
        .any(|w| w.contains("沈舟") || w.contains("旧灯塔")));
    assert!(!words.contains(&"微微一笑"));

    // 高频词定位：跳过 `---` 分割线段落。
    let second_text = "沈舟微微一笑。\n---\n低缓，悠长的船鸣。低缓，悠长的船鸣。";
    let hits = locate_word_occurrences(second_text, "低缓");
    assert_eq!(hits.len(), 2);
    assert!(hits.iter().all(|(p, _, _)| *p == 2));
}

#[test]
fn v2s24_occurrence_scan_and_snapshot_guarded_rename() {
    let fixture = make_book("雾港来信");
    let ws = fixture.workspace.path();
    let book_id = &fixture.book_id;
    let first_path = chapter_path(&fixture, &fixture.first_doc);
    let second_path = chapter_path(&fixture, &fixture.second_doc);
    let original_first = fs::read_to_string(&first_path).unwrap();
    let original_second = fs::read_to_string(&second_path).unwrap();

    // 反查：主名称 + 别名，按卷章顺序统计。
    let report = scan_occurrences(ws, book_id, "沈舟", &["阿舟".to_string()], &[], 300).unwrap();
    assert_eq!(report.total_count, 2);
    assert_eq!(report.chapter_count, 2);
    assert!(report.hits.iter().any(|h| h.snippet.matched == "沈舟"));

    // 逐条勾选：仅替换第一章的那一处。
    let hit = report
        .hits
        .iter()
        .find(|h| h.doc_id == fixture.first_doc)
        .unwrap();
    let selections = vec![RenameSelection {
        doc_id: hit.doc_id.clone(),
        paragraph_index: hit.paragraph_index,
        char_offset: hit.char_offset,
        char_len: 2,
    }];
    let result = apply_book_rename(
        ws,
        book_id,
        "沈舟",
        &["阿舟".to_string()],
        "沈砚",
        Some(&selections),
        DEVICE,
        T0 + 500,
        None,
    )
    .unwrap();
    assert_eq!(result.replaced_count, 1);
    assert_eq!(result.affected_chapters, 1);
    let after_first = fs::read_to_string(&first_path).unwrap();
    assert!(after_first.contains("沈砚"));
    // 第二章未被勾选，必须保持原样
    assert_eq!(fs::read_to_string(&second_path).unwrap(), original_second);

    // 受影响章节已留存 `pre_revert` 历史快照，且可读取到替换前原文
    let snaps = list_snapshots(ws, book_id, &fixture.first_doc).unwrap();
    assert!(!snaps.is_empty(), "改名必须为受影响章节创建历史快照");
    assert_eq!(snaps[0].kind, SnapshotKind::PreRevert);
    let payload = read_snapshot(ws, book_id, &fixture.first_doc, &snaps[0].snap_id).unwrap();
    assert_eq!(payload.content, original_first);

    // 全书替换：别名同样被替换。
    let full = apply_book_rename(
        ws,
        book_id,
        "沈砚",
        &["阿舟".to_string(), "沈舟".to_string()],
        "沈砚之",
        None,
        DEVICE,
        T0 + 600,
        None,
    )
    .unwrap();
    assert!(full.replaced_count >= 1);
    assert!(fs::read_to_string(&first_path).unwrap().contains("沈砚之"));
}

#[test]
fn v2s24_journal_sync_push_pull_delete_and_conflict() {
    let fixture = make_book("雾港来信");
    let ws = fixture.workspace.path();
    let book_id = &fixture.book_id;
    let cloud_dir = make_temp_dir("cloud");
    let coord = SyncCoordinator::new();
    let save_coord = SaveCoordinator::new();
    let root_folder = book_folder(&fixture);

    // 初始关联云目录并完成首次同步（此时尚无 `_journal/`）。
    coord
        .set_sync_target(&save_coord, ws, cloud_dir.path(), DEVICE, T0)
        .unwrap();

    // 本地写入手账数据后同步 → `_journal/**` 推送上云。
    save_check_prefs(
        ws,
        book_id,
        CheckPrefs {
            schema_version: 1,
            ignored_words: vec!["微微一笑".to_string()],
        },
        None,
    )
    .unwrap();
    save_notes(
        ws,
        book_id,
        vec![NoteItem {
            id: "note-sync".to_string(),
            text: "云端往返验证".to_string(),
            tags: vec![],
            pinned: false,
            used: false,
            created_at: T0,
            updated_at: T0,
        }],
        None,
    )
    .unwrap();

    let cloud_note = cloud_dir
        .path()
        .join(&root_folder)
        .join("_journal")
        .join("notes.json");
    // 模拟 IPC 层的登记动作：手账写盘后把相对路径入队（真实运行时由 `journal_ipc` 完成）。
    coord.record_local_changes(
        ws,
        [
            format!("{}/_journal/notes.json", root_folder),
            format!("{}/_journal/check_prefs.json", root_folder),
        ],
    );
    coord
        .push_pending(&save_coord, ws, DEVICE, T0 + 100)
        .unwrap();
    // 慢路径只推送 PendingSet：为稳妥再执行一次全量同步。
    coord
        .sync_now(&save_coord, ws, DEVICE, false, T0 + 200)
        .unwrap();
    assert!(
        cloud_note.is_file(),
        "手账元数据应已推送到云备份目录：{}",
        cloud_note.display()
    );

    // 云端改动 → 本地拉取。
    let mut cloud_data: serde_json::Value =
        serde_json::from_slice(&fs::read(&cloud_note).unwrap()).unwrap();
    cloud_data["notes"][0]["text"] = serde_json::Value::String("云端改写后的灵感".to_string());
    fs::write(&cloud_note, serde_json::to_vec_pretty(&cloud_data).unwrap()).unwrap();

    let overview = coord
        .sync_now(&save_coord, ws, DEVICE, true, T0 + 300)
        .unwrap();
    assert!(overview.conflict_count == 0, "单端改动不应产生冲突");
    let local = load_journal_data(ws, book_id).unwrap();
    assert_eq!(local.notes[0].text, "云端改写后的灵感");

    // 本地直删 → 云端传播直删。
    let local_notes = ws.join(&root_folder).join("_journal").join("notes.json");
    fs::remove_file(&local_notes).unwrap();
    coord.record_intentional_delete(ws, &format!("{}/_journal/notes.json", root_folder), None);
    coord
        .sync_now(&save_coord, ws, DEVICE, false, T0 + 400)
        .unwrap();
    assert!(!cloud_note.is_file(), "本地直删应传播到云端");

    // 双端分叉：本地与云端同时改写同一份 check_prefs.json。
    let local_prefs = ws
        .join(&root_folder)
        .join("_journal")
        .join("check_prefs.json");
    let cloud_prefs = cloud_dir
        .path()
        .join(&root_folder)
        .join("_journal")
        .join("check_prefs.json");
    assert!(local_prefs.is_file() && cloud_prefs.is_file());
    fs::write(
        &local_prefs,
        serde_json::to_vec_pretty(&serde_json::json!({
            "schemaVersion": 1,
            "ignoredWords": ["本地词"],
        }))
        .unwrap(),
    )
    .unwrap();
    fs::write(
        &cloud_prefs,
        serde_json::to_vec_pretty(&serde_json::json!({
            "schemaVersion": 1,
            "ignoredWords": ["云端词"],
        }))
        .unwrap(),
    )
    .unwrap();

    let conflicted = coord
        .sync_now(&save_coord, ws, DEVICE, true, T0 + 500)
        .unwrap();
    assert_eq!(conflicted.state, SyncStatusKind::Conflict);
    let journal_conflict = conflicted
        .conflicts
        .iter()
        .find(|c| c.rel_path.ends_with("_journal/check_prefs.json"))
        .expect("手账文件双端分叉必须生成冲突项");
    assert_eq!(journal_conflict.location_label, "手账");
    assert!(journal_conflict.doc_id.starts_with("journal:"));

    // 冲突仲裁：保留本地 → 云端版本备份至 `_meta/journal_conflicts/`。
    coord
        .resolve_conflict(
            &save_coord,
            ws,
            &journal_conflict.rel_path,
            mewse_core::sync::SyncConflictResolution::KeepLocal,
            None,
            DEVICE,
            T0 + 600,
        )
        .unwrap();
    let backup_dir = ws
        .join(&root_folder)
        .join("_meta")
        .join("journal_conflicts");
    assert!(
        backup_dir.is_dir(),
        "未采纳一方必须备份至 journal_conflicts：{}",
        backup_dir.display()
    );
    let backups: Vec<_> = fs::read_dir(&backup_dir).unwrap().flatten().collect();
    assert!(!backups.is_empty());

    // 冲突后再次同步应恢复稳定，本地保留本地版本。
    let stable = coord
        .sync_now(&save_coord, ws, DEVICE, true, T0 + 700)
        .unwrap();
    assert_eq!(stable.conflict_count, 0);
    let final_prefs = load_journal_data(ws, book_id).unwrap().check_prefs;
    assert!(final_prefs.ignored_words.iter().any(|w| w == "本地词"));
}

#[test]
fn v2s24_cloud_import_restores_journal_data() {
    let fixture = make_book("雾港来信");
    let ws = fixture.workspace.path();
    let book_id = &fixture.book_id;
    let cloud_dir = make_temp_dir("cloud-import");
    let coord = SyncCoordinator::new();
    let save_coord = SaveCoordinator::new();
    let root_folder = book_folder(&fixture);

    coord
        .set_sync_target(&save_coord, ws, cloud_dir.path(), DEVICE, T0)
        .unwrap();
    save_annotations(
        ws,
        book_id,
        vec![AnnotationItem {
            id: "ann-import".to_string(),
            doc_id: fixture.first_doc.clone(),
            ann_type: "check".to_string(),
            content: "核对船鸣次数".to_string(),
            anchor: TextAnchor {
                doc_id: fixture.first_doc.clone(),
                kind: "range".to_string(),
                quote: "第三声船鸣".to_string(),
                prefix: String::new(),
                suffix: String::new(),
                start: 5,
                end: 10,
                orphaned: false,
            },
            resolved: false,
            created_at: T0,
            updated_at: T0,
        }],
        None,
    )
    .unwrap();
    coord.record_local_changes(ws, [format!("{}/_journal/annotations.json", root_folder)]);
    coord
        .sync_now(&save_coord, ws, DEVICE, false, T0 + 100)
        .unwrap();

    let cloud_annotations = cloud_dir
        .path()
        .join(&root_folder)
        .join("_journal")
        .join("annotations.json");
    assert!(cloud_annotations.is_file());

    // 全新本地目录整库导入，手账数据必须一并恢复。
    let target_dir = make_temp_dir("import-target");
    let app_data_dir = make_temp_dir("app-data");
    let imported = import_workspace_from_cloud(
        app_data_dir.path(),
        cloud_dir.path(),
        target_dir.path(),
        T0 + 200,
    )
    .unwrap();
    assert!(imported.imported_files > 0);
    let installed = load_journal_data(target_dir.path(), book_id).unwrap();
    assert_eq!(installed.annotations.len(), 1);
    assert_eq!(installed.annotations[0].content, "核对船鸣次数");
}

/// 回归：移除「作者的话」后再次同步，作话文件不得被云端旧版本拉回。
///
/// 缺陷成因：核心层移除作话会直删 `_journal/chapters/<docId>.json`，若宿主进程未把该
/// 路径登记进 `SyncQueue.intentional_deletes`，下一次同步会走「本地缺失 + 云端存在」
/// 分支把它当作云端独有文件重新拉回，表现为返回书库后重开作品时作话复活。
#[test]
fn v2s24_removed_author_note_is_not_restored_by_sync() {
    let fixture = make_book("雾港来信");
    let ws = fixture.workspace.path();
    let book_id = &fixture.book_id;
    let cloud_dir = make_temp_dir("cloud-author-note");
    let coord = SyncCoordinator::new();
    let save_coord = SaveCoordinator::new();
    let root_folder = book_folder(&fixture);

    coord
        .set_sync_target(&save_coord, ws, cloud_dir.path(), DEVICE, T0)
        .unwrap();

    let rel = format!(
        "{}/_journal/chapters/{}.json",
        root_folder, fixture.first_doc
    );
    let local_file = ws
        .join(&root_folder)
        .join("_journal")
        .join("chapters")
        .join(format!("{}.json", fixture.first_doc));
    let cloud_file = cloud_dir.path().join(&rel);

    // 1. 插入并写作者的话 → 推送上云。
    save_chapter_meta(
        ws,
        book_id,
        &fixture.first_doc,
        Some("感谢追读，下一章见~".to_string()),
        None,
        T0 + 10,
        None,
    )
    .unwrap();
    coord.record_local_changes(ws, [rel.clone()]);
    coord
        .sync_now(&save_coord, ws, DEVICE, false, T0 + 100)
        .unwrap();
    assert!(cloud_file.is_file(), "作话文件应已备份到云端");

    // 2. 移除作者的话：核心层直删本地文件（此时云端仍保留旧版本）。
    let removed =
        save_chapter_meta(ws, book_id, &fixture.first_doc, None, None, T0 + 200, None).unwrap();
    assert!(!local_file.exists(), "移除作话必须直删本地章节元数据文件");
    assert_eq!(removed.deleted_rel_paths, vec![rel.clone()]);

    // 3. 按修复后的宿主层行为登记主动删除，再执行同步。
    coord.record_intentional_delete(ws, &rel, None);
    coord
        .sync_now(&save_coord, ws, DEVICE, false, T0 + 300)
        .unwrap();

    assert!(
        !local_file.exists(),
        "同步不得把已移除的作者的话重新拉回本地（症状：重开作品后作话复活）"
    );
    assert!(!cloud_file.is_file(), "本地主动删除应传播为云端直删");
    assert!(
        !load_journal_data(ws, book_id)
            .unwrap()
            .chapters
            .contains_key(&fixture.first_doc),
        "作话移除后章节元数据不得残留"
    );

    // 4. 再次同步（模拟重新打开作品时的检查）不得复活。
    coord
        .sync_now(&save_coord, ws, DEVICE, true, T0 + 400)
        .unwrap();
    assert!(!local_file.exists(), "重复同步同样不得复活已移除的作话");
    assert_eq!(
        load_journal_data(ws, book_id)
            .unwrap()
            .chapters
            .get(&fixture.first_doc)
            .and_then(|m| m.author_note.clone()),
        None
    );
}
