//! 设定台本地磁盘读写与联动清理实现（统一走原子写盘与 `EchoGuard`）。

use std::collections::BTreeMap;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::book::meta::{BookLayout, WORLDBOOK_DIR_NAME};
use crate::book::tree::BookTreeStore;
use crate::doc::content_sha256;
use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::atomic_write;
use crate::fs::echo_guard::EchoGuard;
use crate::fs::encoding::{decode_bytes, normalize_newlines};
use crate::studio::frontmatter::{
    deserialize_character, deserialize_world_entry, serialize_character, serialize_world_entry,
};
use crate::studio::types::{
    default_timeline_tracks, default_world_categories, CharacterGraph, CharacterItem,
    DeleteCategoryStrategy, GraphNodeState, PlotBeat, PlotTimelines, StudioCharacters, StudioData,
    StudioMutationOutcome, StudioPlot, StudioWorld, WorldCategory, WorldEntry,
    STUDIO_SCHEMA_VERSION,
};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct CategoriesFile {
    #[serde(default = "default_version")]
    schema_version: u32,
    #[serde(default)]
    categories: Vec<WorldCategory>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct BeatsFile {
    #[serde(default = "default_version")]
    schema_version: u32,
    #[serde(default)]
    beats: Vec<PlotBeat>,
}

fn default_version() -> u32 {
    STUDIO_SCHEMA_VERSION
}

/// 校验设定实体 ID：仅允许字母、数字、`-` 与 `_`，杜绝任何路径穿越。
pub fn validate_studio_id(id: &str) -> Result<()> {
    let trimmed = id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 80
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(MewseError::invalid_file_name(format!(
            "非法的设定实体标识：{id}"
        )));
    }
    Ok(())
}

struct BookPaths {
    book_folder: String,
    wb_root: PathBuf,
}

impl BookPaths {
    fn open(workspace_root: &Path, book_id: &str) -> Result<Self> {
        let store = BookTreeStore::open(workspace_root, book_id)?;
        let book_folder = store
            .root
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .ok_or_else(|| MewseError::workspace_not_found("无法解析作品目录名称"))?;
        let wb_root = BookLayout::new(&store.root).worldbook_dir();
        Ok(Self {
            book_folder,
            wb_root,
        })
    }

    fn world_categories_file(&self) -> PathBuf {
        self.wb_root.join("world").join("categories.json")
    }

    fn world_entries_dir(&self) -> PathBuf {
        self.wb_root.join("world").join("entries")
    }

    fn world_entry_file(&self, id: &str) -> PathBuf {
        self.world_entries_dir().join(format!("{id}.md"))
    }

    fn characters_graph_file(&self) -> PathBuf {
        self.wb_root.join("characters").join("graph.json")
    }

    fn characters_items_dir(&self) -> PathBuf {
        self.wb_root.join("characters").join("items")
    }

    fn character_file(&self, id: &str) -> PathBuf {
        self.characters_items_dir().join(format!("{id}.md"))
    }

    fn master_outline_file(&self) -> PathBuf {
        self.wb_root.join("plot").join("master_outline.md")
    }

    fn beats_file(&self) -> PathBuf {
        self.wb_root.join("plot").join("beats.json")
    }

    fn timelines_file(&self) -> PathBuf {
        self.wb_root.join("plot").join("timelines.json")
    }

    fn rel_path(&self, suffix: &str) -> String {
        format!("{}/{WORLDBOOK_DIR_NAME}/{suffix}", self.book_folder)
    }
}

fn atomic_write_bytes(abs: &Path, bytes: &[u8], echo: Option<&EchoGuard>) -> Result<()> {
    if let Some(guard) = echo {
        guard.record_write(abs, content_sha256(bytes));
    }
    atomic_write(abs, bytes)
}

fn atomic_write_json<T: Serialize>(abs: &Path, value: &T, echo: Option<&EchoGuard>) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|e| MewseError::internal_io(format!("序列化设定数据失败：{e}")))?;
    atomic_write_bytes(abs, &bytes, echo)
}

fn remove_file_if_exists(abs: &Path, echo: Option<&EchoGuard>) -> Result<bool> {
    if !abs.exists() {
        return Ok(false);
    }
    if let Some(guard) = echo {
        guard.record_path_op(abs);
    }
    fs::remove_file(abs).map_err(|e| io_err("删除设定文件失败", &e))?;
    Ok(true)
}

fn read_utf8_lossy(path: &Path) -> Result<String> {
    let bytes = fs::read(path).map_err(|e| io_err("读取设定文件失败", &e))?;
    let (decoded, _) = decode_bytes(&bytes);
    Ok(normalize_newlines(&decoded))
}

fn read_json_or_default<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    if !path.is_file() {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice::<T>(&bytes).ok()
}

/// 读取作品级设定台全部数据（旧作品无 `_worldbook/` 时按需返回默认结构，不主动写盘）。
pub fn load_studio_data(workspace_root: &Path, book_id: &str) -> Result<StudioData> {
    let paths = BookPaths::open(workspace_root, book_id)?;
    load_studio_data_from_paths(&paths)
}

fn load_studio_data_from_paths(paths: &BookPaths) -> Result<StudioData> {
    // 1. 世界书分类与词条
    let categories = read_json_or_default::<CategoriesFile>(&paths.world_categories_file())
        .map(|f| f.categories)
        .filter(|cats| !cats.is_empty())
        .unwrap_or_else(default_world_categories);

    let mut entries = Vec::new();
    let entries_dir = paths.world_entries_dir();
    if entries_dir.is_dir() {
        for entry in fs::read_dir(&entries_dir).map_err(|e| io_err("读取世界书目录失败", &e))?
        {
            let Ok(entry) = entry else { continue };
            let path = entry.path();
            if !path.is_file() || path.extension().and_then(|s| s.to_str()) != Some("md") {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if validate_studio_id(stem).is_err() {
                continue;
            }
            if let Ok(raw) = read_utf8_lossy(&path) {
                entries.push(deserialize_world_entry(stem, &raw));
            }
        }
    }
    entries.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| a.id.cmp(&b.id))
    });

    // 2. 人物档案与关系网（自动校准悬空连线并补齐节点默认入口）
    let mut items = Vec::new();
    let chars_dir = paths.characters_items_dir();
    if chars_dir.is_dir() {
        for entry in fs::read_dir(&chars_dir).map_err(|e| io_err("读取人物卡目录失败", &e))?
        {
            let Ok(entry) = entry else { continue };
            let path = entry.path();
            if !path.is_file() || path.extension().and_then(|s| s.to_str()) != Some("md") {
                continue;
            }
            let Some(stem) = path.file_stem().and_then(|s| s.to_str()) else {
                continue;
            };
            if validate_studio_id(stem).is_err() {
                continue;
            }
            if let Ok(raw) = read_utf8_lossy(&path) {
                items.push(deserialize_character(stem, &raw));
            }
        }
    }
    items.sort_by(|a, b| {
        b.updated_at
            .cmp(&a.updated_at)
            .then_with(|| a.id.cmp(&b.id))
    });

    let mut graph =
        read_json_or_default::<CharacterGraph>(&paths.characters_graph_file()).unwrap_or_default();
    let valid_ids: std::collections::HashSet<&str> = items.iter().map(|c| c.id.as_str()).collect();
    graph.nodes.retain(|id, _| valid_ids.contains(id.as_str()));
    for item in &items {
        graph
            .nodes
            .entry(item.id.clone())
            .or_insert(GraphNodeState {
                in_graph: false,
                x: 240.0,
                y: 200.0,
            });
    }
    graph
        .edges
        .retain(|e| valid_ids.contains(e.from.as_str()) && valid_ids.contains(e.to.as_str()));

    // 3. 大纲与多时间轴
    let master_outline = if paths.master_outline_file().is_file() {
        read_utf8_lossy(&paths.master_outline_file())?
    } else {
        String::new()
    };

    let beats = read_json_or_default::<BeatsFile>(&paths.beats_file())
        .map(|f| f.beats)
        .unwrap_or_default();

    let mut timelines =
        read_json_or_default::<PlotTimelines>(&paths.timelines_file()).unwrap_or_default();
    if timelines.tracks.is_empty() {
        timelines.tracks = default_timeline_tracks();
    }
    if !timelines
        .tracks
        .iter()
        .any(|t| t.id == timelines.active_track_id)
    {
        timelines.active_track_id = timelines.tracks[0].id.clone();
    }

    Ok(StudioData {
        schema_version: STUDIO_SCHEMA_VERSION,
        world: StudioWorld {
            categories,
            entries,
        },
        characters: StudioCharacters { items, graph },
        plot: StudioPlot {
            master_outline,
            beats,
            timelines,
        },
    })
}

/// 保存世界书分类列表（新建、重命名、调序）。
pub fn save_world_categories(
    workspace_root: &Path,
    book_id: &str,
    categories: Vec<WorldCategory>,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<StudioMutationOutcome> {
    if categories.is_empty() {
        return Err(MewseError::invalid_file_name("至少需要保留一个世界书分类"));
    }
    for cat in &categories {
        validate_studio_id(&cat.id)?;
    }
    let paths = BookPaths::open(workspace_root, book_id)?;
    let file = CategoriesFile {
        schema_version: STUDIO_SCHEMA_VERSION,
        categories,
    };
    atomic_write_json(
        &paths.world_categories_file(),
        &file,
        echo.map(|e| e.as_ref()),
    )?;
    let data = load_studio_data_from_paths(&paths)?;
    Ok(StudioMutationOutcome {
        changed_rel_paths: vec![paths.rel_path("world/categories.json")],
        deleted_rel_paths: Vec::new(),
        data,
    })
}

/// 删除世界书分类（支持将非空词条迁移至另一分类，或连同其下词条一并直接删除）。
pub fn delete_world_category(
    workspace_root: &Path,
    book_id: &str,
    category_id: &str,
    strategy: DeleteCategoryStrategy,
    now_ms: i64,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<StudioMutationOutcome> {
    validate_studio_id(category_id)?;
    let paths = BookPaths::open(workspace_root, book_id)?;
    let current = load_studio_data_from_paths(&paths)?;
    let remaining: Vec<WorldCategory> = current
        .world
        .categories
        .iter()
        .filter(|c| c.id != category_id)
        .cloned()
        .collect();

    let affected: Vec<WorldEntry> = current
        .world
        .entries
        .iter()
        .filter(|e| e.category_id == category_id)
        .cloned()
        .collect();

    if remaining.is_empty() && !affected.is_empty() {
        return Err(MewseError::invalid_file_name(
            "该分类是最后一个分类，请先删除或迁移词条",
        ));
    }

    let mut changed_rel_paths = Vec::new();
    let mut deleted_rel_paths = Vec::new();
    let echo_ref = echo.map(|e| e.as_ref());

    match strategy {
        DeleteCategoryStrategy::Migrate { target_category_id } => {
            if !remaining.iter().any(|c| c.id == target_category_id) {
                return Err(MewseError::invalid_file_name("迁移目标分类不存在"));
            }
            for mut entry in affected {
                entry.category_id = target_category_id.clone();
                entry.updated_at = now_ms;
                let md = serialize_world_entry(&entry)?;
                atomic_write_bytes(&paths.world_entry_file(&entry.id), md.as_bytes(), echo_ref)?;
                changed_rel_paths.push(paths.rel_path(&format!("world/entries/{}.md", entry.id)));
            }
        }
        DeleteCategoryStrategy::PurgeEntries => {
            for entry in affected {
                if remove_file_if_exists(&paths.world_entry_file(&entry.id), echo_ref)? {
                    deleted_rel_paths
                        .push(paths.rel_path(&format!("world/entries/{}.md", entry.id)));
                }
            }
        }
    }

    let next_categories = if remaining.is_empty() {
        default_world_categories()
    } else {
        remaining
    };
    let cat_file = CategoriesFile {
        schema_version: STUDIO_SCHEMA_VERSION,
        categories: next_categories,
    };
    atomic_write_json(&paths.world_categories_file(), &cat_file, echo_ref)?;
    changed_rel_paths.push(paths.rel_path("world/categories.json"));

    let data = load_studio_data_from_paths(&paths)?;
    Ok(StudioMutationOutcome {
        changed_rel_paths,
        deleted_rel_paths,
        data,
    })
}

/// 新建或更新单条世界书词条。
pub fn upsert_world_entry(
    workspace_root: &Path,
    book_id: &str,
    mut entry: WorldEntry,
    now_ms: i64,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<StudioMutationOutcome> {
    validate_studio_id(&entry.id)?;
    validate_studio_id(&entry.category_id)?;
    entry.updated_at = now_ms;
    let paths = BookPaths::open(workspace_root, book_id)?;
    let md = serialize_world_entry(&entry)?;
    atomic_write_bytes(
        &paths.world_entry_file(&entry.id),
        md.as_bytes(),
        echo.map(|e| e.as_ref()),
    )?;
    let data = load_studio_data_from_paths(&paths)?;
    Ok(StudioMutationOutcome {
        changed_rel_paths: vec![paths.rel_path(&format!("world/entries/{}.md", entry.id))],
        deleted_rel_paths: Vec::new(),
        data,
    })
}

/// 直接物理删除单条世界书词条（不进入 180 天回收站）。
pub fn delete_world_entry(
    workspace_root: &Path,
    book_id: &str,
    entry_id: &str,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<StudioMutationOutcome> {
    validate_studio_id(entry_id)?;
    let paths = BookPaths::open(workspace_root, book_id)?;
    let mut deleted_rel_paths = Vec::new();
    if remove_file_if_exists(&paths.world_entry_file(entry_id), echo.map(|e| e.as_ref()))? {
        deleted_rel_paths.push(paths.rel_path(&format!("world/entries/{entry_id}.md")));
    }
    let data = load_studio_data_from_paths(&paths)?;
    Ok(StudioMutationOutcome {
        changed_rel_paths: Vec::new(),
        deleted_rel_paths,
        data,
    })
}

/// 新建或更新单张人物卡。
pub fn upsert_character(
    workspace_root: &Path,
    book_id: &str,
    mut item: CharacterItem,
    now_ms: i64,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<StudioMutationOutcome> {
    validate_studio_id(&item.id)?;
    item.updated_at = now_ms;
    let paths = BookPaths::open(workspace_root, book_id)?;
    let md = serialize_character(&item)?;
    atomic_write_bytes(
        &paths.character_file(&item.id),
        md.as_bytes(),
        echo.map(|e| e.as_ref()),
    )?;
    let data = load_studio_data_from_paths(&paths)?;
    Ok(StudioMutationOutcome {
        changed_rel_paths: vec![paths.rel_path(&format!("characters/items/{}.md", item.id))],
        deleted_rel_paths: Vec::new(),
        data,
    })
}

/// 直接删除单张人物卡，并联动清理关系网中对应节点与相连关系线。
pub fn delete_character(
    workspace_root: &Path,
    book_id: &str,
    char_id: &str,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<StudioMutationOutcome> {
    validate_studio_id(char_id)?;
    let paths = BookPaths::open(workspace_root, book_id)?;
    let echo_ref = echo.map(|e| e.as_ref());

    let mut deleted_rel_paths = Vec::new();
    let mut changed_rel_paths = Vec::new();

    if remove_file_if_exists(&paths.character_file(char_id), echo_ref)? {
        deleted_rel_paths.push(paths.rel_path(&format!("characters/items/{char_id}.md")));
    }

    // 同步清理 graph.json 节点与关联连线，避免悬空孤立连线。
    if let Some(mut graph) = read_json_or_default::<CharacterGraph>(&paths.characters_graph_file())
    {
        let prev_nodes_len = graph.nodes.len();
        let prev_edges_len = graph.edges.len();
        graph.nodes.remove(char_id);
        graph.edges.retain(|e| e.from != char_id && e.to != char_id);
        if graph.nodes.len() != prev_nodes_len || graph.edges.len() != prev_edges_len {
            atomic_write_json(&paths.characters_graph_file(), &graph, echo_ref)?;
            changed_rel_paths.push(paths.rel_path("characters/graph.json"));
        }
    }

    let data = load_studio_data_from_paths(&paths)?;
    Ok(StudioMutationOutcome {
        changed_rel_paths,
        deleted_rel_paths,
        data,
    })
}

/// 保存人物关系网画布状态（视图变换、节点坐标及连线）。
pub fn save_character_graph(
    workspace_root: &Path,
    book_id: &str,
    mut graph: CharacterGraph,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<StudioMutationOutcome> {
    graph.schema_version = STUDIO_SCHEMA_VERSION;
    if !graph.view.scale.is_finite() {
        graph.view.scale = 1.0;
    }
    graph.view.scale = graph.view.scale.clamp(0.45, 1.8);
    let paths = BookPaths::open(workspace_root, book_id)?;
    let valid_ids: BTreeMap<String, ()> = load_studio_data_from_paths(&paths)?
        .characters
        .items
        .into_iter()
        .map(|c| (c.id, ()))
        .collect();
    graph.nodes.retain(|id, _| valid_ids.contains_key(id));
    graph
        .edges
        .retain(|e| valid_ids.contains_key(&e.from) && valid_ids.contains_key(&e.to));

    atomic_write_json(
        &paths.characters_graph_file(),
        &graph,
        echo.map(|e| e.as_ref()),
    )?;
    let data = load_studio_data_from_paths(&paths)?;
    Ok(StudioMutationOutcome {
        changed_rel_paths: vec![paths.rel_path("characters/graph.json")],
        deleted_rel_paths: Vec::new(),
        data,
    })
}

/// 保存全书总纲 Markdown。
pub fn save_master_outline(
    workspace_root: &Path,
    book_id: &str,
    markdown: String,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<StudioMutationOutcome> {
    let paths = BookPaths::open(workspace_root, book_id)?;
    let normalized = normalize_newlines(&markdown);
    atomic_write_bytes(
        &paths.master_outline_file(),
        normalized.as_bytes(),
        echo.map(|e| e.as_ref()),
    )?;
    let data = load_studio_data_from_paths(&paths)?;
    Ok(StudioMutationOutcome {
        changed_rel_paths: vec![paths.rel_path("plot/master_outline.md")],
        deleted_rel_paths: Vec::new(),
        data,
    })
}

/// 保存自由剧情节点列表。
pub fn save_plot_beats(
    workspace_root: &Path,
    book_id: &str,
    beats: Vec<PlotBeat>,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<StudioMutationOutcome> {
    for beat in &beats {
        validate_studio_id(&beat.id)?;
    }
    let paths = BookPaths::open(workspace_root, book_id)?;
    let file = BeatsFile {
        schema_version: STUDIO_SCHEMA_VERSION,
        beats,
    };
    atomic_write_json(&paths.beats_file(), &file, echo.map(|e| e.as_ref()))?;
    let data = load_studio_data_from_paths(&paths)?;
    Ok(StudioMutationOutcome {
        changed_rel_paths: vec![paths.rel_path("plot/beats.json")],
        deleted_rel_paths: Vec::new(),
        data,
    })
}

/// 保存多时间轴集合。
pub fn save_plot_timelines(
    workspace_root: &Path,
    book_id: &str,
    mut timelines: PlotTimelines,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<StudioMutationOutcome> {
    if timelines.tracks.is_empty() {
        return Err(MewseError::invalid_file_name("至少需要保留一条时间轴"));
    }
    for track in &timelines.tracks {
        validate_studio_id(&track.id)?;
        for ev in &track.events {
            validate_studio_id(&ev.id)?;
        }
    }
    timelines.schema_version = STUDIO_SCHEMA_VERSION;
    if !timelines
        .tracks
        .iter()
        .any(|t| t.id == timelines.active_track_id)
    {
        timelines.active_track_id = timelines.tracks[0].id.clone();
    }
    let paths = BookPaths::open(workspace_root, book_id)?;
    atomic_write_json(
        &paths.timelines_file(),
        &timelines,
        echo.map(|e| e.as_ref()),
    )?;
    let data = load_studio_data_from_paths(&paths)?;
    Ok(StudioMutationOutcome {
        changed_rel_paths: vec![paths.rel_path("plot/timelines.json")],
        deleted_rel_paths: Vec::new(),
        data,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::library::{create_book, CreateBookInput};
    use crate::studio::types::{CharacterAttr, CharacterEdge, TimelineEvent, TimelineTrack};

    fn setup_book() -> (tempfile::TempDir, String) {
        let dir = crate::test_support::tempdir();
        let created = create_book(
            dir.path(),
            CreateBookInput {
                title: "雾港来信".into(),
                author: "林见夏".into(),
                summary: "".into(),
                status: "serializing".into(),
                cover_preset: "tide".into(),
            },
            1_796_000_000_000,
        )
        .unwrap();
        (dir, created.book_id)
    }

    #[test]
    fn lazy_load_old_book_without_worldbook_does_not_write_disk() {
        let (dir, book_id) = setup_book();
        let store = BookTreeStore::open(dir.path(), &book_id).unwrap();
        let wb = BookLayout::new(&store.root).worldbook_dir();

        let data = load_studio_data(dir.path(), &book_id).unwrap();
        assert_eq!(data.world.categories.len(), 3);
        assert!(data.world.entries.is_empty());
        assert_eq!(data.plot.timelines.tracks.len(), 1);
        assert!(!wb.join("world/categories.json").exists());
    }

    #[test]
    fn world_category_delete_migrate_and_purge_behave_accurately() {
        let (dir, book_id) = setup_book();
        let now = 1_796_100_000_000;

        upsert_world_entry(
            dir.path(),
            &book_id,
            WorldEntry {
                id: "w-1".into(),
                category_id: "cat-place".into(),
                name: "旧灯塔".into(),
                aliases: vec!["灯塔".into()],
                tags: vec!["禁区".into()],
                body: "北海角石塔。".into(),
                updated_at: 0,
            },
            now,
            None,
        )
        .unwrap();

        // 1. 迁移至 cat-rule 后删除 cat-place
        let migrated = delete_world_category(
            dir.path(),
            &book_id,
            "cat-place",
            DeleteCategoryStrategy::Migrate {
                target_category_id: "cat-rule".into(),
            },
            now + 10,
            None,
        )
        .unwrap();
        assert_eq!(migrated.data.world.categories.len(), 2);
        assert_eq!(migrated.data.world.entries[0].category_id, "cat-rule");

        // 2. 连带删除 cat-rule 下词条
        let purged = delete_world_category(
            dir.path(),
            &book_id,
            "cat-rule",
            DeleteCategoryStrategy::PurgeEntries,
            now + 20,
            None,
        )
        .unwrap();
        assert!(purged.data.world.entries.is_empty());
        assert_eq!(purged.deleted_rel_paths.len(), 1);
    }

    #[test]
    fn deleting_character_cascades_graph_nodes_and_edges() {
        let (dir, book_id) = setup_book();
        let now = 1_796_100_000_000;

        for (id, name) in [("c-a", "沈舟"), ("c-b", "林素")] {
            upsert_character(
                dir.path(),
                &book_id,
                CharacterItem {
                    id: id.into(),
                    name: name.into(),
                    aliases: vec![],
                    roles: vec!["主角".into()],
                    summary: "测试角色".into(),
                    attrs: vec![CharacterAttr {
                        key: "年龄".into(),
                        value: "26".into(),
                    }],
                    notes: "详情".into(),
                    updated_at: 0,
                },
                now,
                None,
            )
            .unwrap();
        }

        let mut graph = CharacterGraph::default();
        graph.nodes.insert(
            "c-a".into(),
            GraphNodeState {
                in_graph: true,
                x: 100.0,
                y: 120.0,
            },
        );
        graph.nodes.insert(
            "c-b".into(),
            GraphNodeState {
                in_graph: true,
                x: 360.0,
                y: 120.0,
            },
        );
        graph.edges.push(CharacterEdge {
            id: "e-1".into(),
            from: "c-a".into(),
            to: "c-b".into(),
            label: "母子".into(),
            bidirectional: true,
            note: "".into(),
        });
        save_character_graph(dir.path(), &book_id, graph, None).unwrap();

        let after_del = delete_character(dir.path(), &book_id, "c-b", None).unwrap();
        assert_eq!(after_del.data.characters.items.len(), 1);
        assert!(after_del.data.characters.graph.edges.is_empty());
        assert!(!after_del.data.characters.graph.nodes.contains_key("c-b"));
        assert!(after_del.data.characters.graph.nodes.contains_key("c-a"));
    }

    #[test]
    fn plot_outline_beats_and_multi_timelines_roundtrip() {
        let (dir, book_id) = setup_book();
        save_master_outline(dir.path(), &book_id, "# 总纲\n\n第一卷".into(), None).unwrap();
        save_plot_beats(
            dir.path(),
            &book_id,
            vec![PlotBeat {
                id: "b-1".into(),
                title: "归港".into(),
                body: "夜雨抵达".into(),
                done: true,
            }],
            None,
        )
        .unwrap();
        let out = save_plot_timelines(
            dir.path(),
            &book_id,
            PlotTimelines {
                schema_version: STUDIO_SCHEMA_VERSION,
                active_track_id: "tl-past".into(),
                tracks: vec![
                    TimelineTrack {
                        id: "tl-main".into(),
                        name: "主线".into(),
                        events: vec![],
                    },
                    TimelineTrack {
                        id: "tl-past".into(),
                        name: "回忆线".into(),
                        events: vec![TimelineEvent {
                            id: "ev-1".into(),
                            time: "二十年前".into(),
                            title: "大雾夜".into(),
                            desc: "灯塔熄灭".into(),
                        }],
                    },
                ],
            },
            None,
        )
        .unwrap();
        assert_eq!(out.data.plot.master_outline, "# 总纲\n\n第一卷");
        assert_eq!(out.data.plot.beats.len(), 1);
        assert!(out.data.plot.beats[0].done);
        assert_eq!(out.data.plot.timelines.active_track_id, "tl-past");
        assert_eq!(out.data.plot.timelines.tracks[1].events[0].time, "二十年前");
    }

    #[test]
    fn rejects_path_traversal_ids() {
        let (dir, book_id) = setup_book();
        let err = delete_world_entry(dir.path(), &book_id, "../secret", None).unwrap_err();
        assert!(matches!(err, MewseError::InvalidFileName { .. }));
    }
}
