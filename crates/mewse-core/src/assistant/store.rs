//! 写作辅助 `_assistant/` 书库级磁盘持久化、防复活惰性加载与每日一句自然日抽取逻辑。

use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::assistant::presets::{
    default_pocket_sentences, default_tech_categories, default_tech_entries,
};
use crate::assistant::types::{
    AssistantData, AssistantMutationOutcome, DailyQuoteResult, DeleteTechCategoryStrategy,
    PocketEntry, RestorePresetsResult, SemanticCorpusDoc, TechniqueCategory, TechniqueEntry,
    ASSISTANT_SCHEMA_VERSION, POCKET_CATEGORIES,
};
use crate::book::meta::ASSISTANT_DIR_NAME;
use crate::config::workspace::{
    ensure_mewse_dir, workspace_state_path, DailyQuoteCache, WorkspaceState,
};
use crate::doc::content_sha256;
use crate::error::{MewseError, Result};
use crate::fs::atomic::atomic_write;
use crate::fs::echo_guard::EchoGuard;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct PocketCategoryFile {
    #[serde(default = "default_version")]
    schema_version: u32,
    #[serde(default)]
    items: Vec<PocketEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TechCategoriesFile {
    #[serde(default = "default_version")]
    schema_version: u32,
    #[serde(default)]
    categories: Vec<TechniqueCategory>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct TechEntriesFile {
    #[serde(default = "default_version")]
    schema_version: u32,
    #[serde(default)]
    entries: Vec<TechniqueEntry>,
}

fn default_version() -> u32 {
    ASSISTANT_SCHEMA_VERSION
}

/// 校验写作辅助实体与分类 ID：仅允许 ASCII 字母、数字、`-` 与 `_`，杜绝路径穿越。
pub fn validate_assistant_id(id: &str) -> Result<()> {
    let trimmed = id.trim();
    if trimmed.is_empty()
        || trimmed.len() > 80
        || !trimmed
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    {
        return Err(MewseError::invalid_file_name(format!(
            "非法的写作辅助标识：{id}"
        )));
    }
    Ok(())
}

/// 校验并规范锦囊分类标识。
pub fn validate_pocket_category(category: &str) -> Result<&'static str> {
    match category.trim() {
        "word" => Ok("word"),
        "sentence" => Ok("sentence"),
        "paragraph" => Ok("paragraph"),
        "idea" => Ok("idea"),
        other => Err(MewseError::invalid_file_name(format!(
            "未知的锦囊分类：{other}"
        ))),
    }
}

fn pocket_file_name(category: &str) -> &'static str {
    match category {
        "word" => "words.json",
        "sentence" => "sentences.json",
        "paragraph" => "paragraphs.json",
        _ => "ideas.json",
    }
}

struct AssistantPaths {
    root: PathBuf,
}

impl AssistantPaths {
    fn open(workspace_root: &Path) -> Result<Self> {
        if !workspace_root.is_dir() {
            return Err(MewseError::workspace_not_found(workspace_root));
        }
        Ok(Self {
            root: workspace_root.join(ASSISTANT_DIR_NAME),
        })
    }

    fn pocket_file(&self, category: &str) -> PathBuf {
        self.root.join("pocket").join(pocket_file_name(category))
    }

    fn tech_categories_file(&self) -> PathBuf {
        self.root.join("techniques").join("categories.json")
    }

    fn tech_entries_file(&self) -> PathBuf {
        self.root.join("techniques").join("items.json")
    }

    fn pocket_rel(category: &str) -> String {
        format!("{ASSISTANT_DIR_NAME}/pocket/{}", pocket_file_name(category))
    }

    fn tech_categories_rel() -> String {
        format!("{ASSISTANT_DIR_NAME}/techniques/categories.json")
    }

    fn tech_entries_rel() -> String {
        format!("{ASSISTANT_DIR_NAME}/techniques/items.json")
    }
}

fn atomic_write_json<T: Serialize>(abs: &Path, value: &T, echo: Option<&EchoGuard>) -> Result<()> {
    let bytes = serde_json::to_vec_pretty(value)
        .map_err(|e| MewseError::internal_io(format!("序列化写作辅助数据失败：{e}")))?;
    if let Some(guard) = echo {
        guard.record_write(abs, content_sha256(&bytes));
    }
    atomic_write(abs, &bytes)
}

fn read_json_file<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    if !path.is_file() {
        return None;
    }
    let bytes = fs::read(path).ok()?;
    serde_json::from_slice::<T>(&bytes).ok()
}

fn load_pocket_category_items(paths: &AssistantPaths, category: &str) -> Vec<PocketEntry> {
    let file = paths.pocket_file(category);
    if file.is_file() {
        let mut items = read_json_file::<PocketCategoryFile>(&file)
            .map(|f| f.items)
            .unwrap_or_default();
        for item in &mut items {
            item.category = category.to_string();
        }
        return items;
    }
    if category == "sentence" {
        return default_pocket_sentences();
    }
    Vec::new()
}

fn load_tech_categories_items(paths: &AssistantPaths) -> Vec<TechniqueCategory> {
    let file = paths.tech_categories_file();
    if file.is_file() {
        return read_json_file::<TechCategoriesFile>(&file)
            .map(|f| f.categories)
            .unwrap_or_default();
    }
    default_tech_categories()
}

fn load_tech_entries_items(paths: &AssistantPaths) -> Vec<TechniqueEntry> {
    let file = paths.tech_entries_file();
    if file.is_file() {
        return read_json_file::<TechEntriesFile>(&file)
            .map(|f| f.entries)
            .unwrap_or_default();
    }
    default_tech_entries()
}

fn load_data_from_paths(paths: &AssistantPaths) -> AssistantData {
    let mut pocket = Vec::new();
    for cat in POCKET_CATEGORIES {
        pocket.extend(load_pocket_category_items(paths, cat));
    }
    pocket.sort_by(|a, b| b.updated_at.cmp(&a.updated_at).then(a.id.cmp(&b.id)));
    AssistantData {
        schema_version: ASSISTANT_SCHEMA_VERSION,
        pocket,
        tech_categories: load_tech_categories_items(paths),
        tech_entries: load_tech_entries_items(paths),
    }
}

/// 惰性读取书库级写作辅助完整数据（目标文件缺失时于内存返回确定性种子，绝不污染旧书库磁盘）。
pub fn load_assistant_data(workspace_root: &Path) -> Result<AssistantData> {
    let paths = AssistantPaths::open(workspace_root)?;
    Ok(load_data_from_paths(&paths))
}

/// 新增或更新一条锦囊素材（支持跨分类迁移：同时重写源分类与目标分类文件）。
pub fn upsert_pocket_entry(
    workspace_root: &Path,
    mut entry: PocketEntry,
    now_ms: i64,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<AssistantMutationOutcome> {
    validate_assistant_id(&entry.id)?;
    let target_cat = validate_pocket_category(&entry.category)?.to_string();
    let content = entry.content.trim().to_string();
    if content.is_empty() {
        return Err(MewseError::invalid_file_name("锦囊内容不能为空"));
    }

    entry.category = target_cat.clone();
    entry.content = content;
    entry.source = entry.source.trim().to_string();
    let mut seen_tags = HashSet::new();
    entry.tags = entry
        .tags
        .into_iter()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty() && seen_tags.insert(t.clone()))
        .collect();
    if entry.created_at <= 0 {
        entry.created_at = now_ms;
    }
    entry.updated_at = now_ms;

    let paths = AssistantPaths::open(workspace_root)?;
    let echo_ref = echo.map(|e| e.as_ref());
    let mut changed_rel_paths = Vec::new();

    // 查找是否已存在于其他分类（跨分类编辑场景）。
    let mut old_category: Option<String> = None;
    for cat in POCKET_CATEGORIES {
        let mut list = load_pocket_category_items(&paths, cat);
        if let Some(pos) = list.iter().position(|item| item.id == entry.id) {
            if cat == target_cat {
                entry.created_at = list[pos].created_at;
                list[pos] = entry.clone();
                atomic_write_json(
                    &paths.pocket_file(cat),
                    &PocketCategoryFile {
                        schema_version: ASSISTANT_SCHEMA_VERSION,
                        items: list,
                    },
                    echo_ref,
                )?;
                changed_rel_paths.push(AssistantPaths::pocket_rel(cat));
                return Ok(AssistantMutationOutcome {
                    data: load_data_from_paths(&paths),
                    changed_rel_paths,
                    deleted_rel_paths: Vec::new(),
                });
            }
            entry.created_at = list[pos].created_at;
            list.remove(pos);
            atomic_write_json(
                &paths.pocket_file(cat),
                &PocketCategoryFile {
                    schema_version: ASSISTANT_SCHEMA_VERSION,
                    items: list,
                },
                echo_ref,
            )?;
            changed_rel_paths.push(AssistantPaths::pocket_rel(cat));
            old_category = Some(cat.to_string());
            break;
        }
    }

    let _ = old_category;
    let mut target_list = load_pocket_category_items(&paths, &target_cat);
    target_list.insert(0, entry);
    atomic_write_json(
        &paths.pocket_file(&target_cat),
        &PocketCategoryFile {
            schema_version: ASSISTANT_SCHEMA_VERSION,
            items: target_list,
        },
        echo_ref,
    )?;
    changed_rel_paths.push(AssistantPaths::pocket_rel(&target_cat));

    Ok(AssistantMutationOutcome {
        data: load_data_from_paths(&paths),
        changed_rel_paths,
        deleted_rel_paths: Vec::new(),
    })
}

/// 直接删除一条锦囊素材（不进 180 天回收站；删除默认金句或删空句子库时写入空列表以阻止后续复活）。
pub fn delete_pocket_entry(
    workspace_root: &Path,
    entry_id: &str,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<AssistantMutationOutcome> {
    validate_assistant_id(entry_id)?;
    let paths = AssistantPaths::open(workspace_root)?;
    let echo_ref = echo.map(|e| e.as_ref());
    let mut changed_rel_paths = Vec::new();

    for cat in POCKET_CATEGORIES {
        let mut list = load_pocket_category_items(&paths, cat);
        let before = list.len();
        list.retain(|item| item.id != entry_id);
        if list.len() != before {
            atomic_write_json(
                &paths.pocket_file(cat),
                &PocketCategoryFile {
                    schema_version: ASSISTANT_SCHEMA_VERSION,
                    items: list,
                },
                echo_ref,
            )?;
            changed_rel_paths.push(AssistantPaths::pocket_rel(cat));
            break;
        }
    }

    Ok(AssistantMutationOutcome {
        data: load_data_from_paths(&paths),
        changed_rel_paths,
        deleted_rel_paths: Vec::new(),
    })
}

/// 保存描法词典分类列表（新增 / 重命名 / 排序）。
pub fn save_tech_categories(
    workspace_root: &Path,
    mut categories: Vec<TechniqueCategory>,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<AssistantMutationOutcome> {
    let mut seen = HashSet::new();
    for cat in &mut categories {
        validate_assistant_id(&cat.id)?;
        cat.name = cat.name.trim().to_string();
        if cat.name.is_empty() {
            return Err(MewseError::invalid_file_name("描写分类名称不能为空"));
        }
        if !seen.insert(cat.id.clone()) {
            return Err(MewseError::name_conflict(format!(
                "存在重复的分类标识：{}",
                cat.id
            )));
        }
    }

    let paths = AssistantPaths::open(workspace_root)?;
    let echo_ref = echo.map(|e| e.as_ref());
    atomic_write_json(
        &paths.tech_categories_file(),
        &TechCategoriesFile {
            schema_version: ASSISTANT_SCHEMA_VERSION,
            categories,
        },
        echo_ref,
    )?;

    Ok(AssistantMutationOutcome {
        data: load_data_from_paths(&paths),
        changed_rel_paths: vec![AssistantPaths::tech_categories_rel()],
        deleted_rel_paths: Vec::new(),
    })
}

/// 删除描法词典分类：支持非空迁移至目标分类或连带直删下属词条。
pub fn delete_tech_category(
    workspace_root: &Path,
    category_id: &str,
    strategy: DeleteTechCategoryStrategy,
    now_ms: i64,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<AssistantMutationOutcome> {
    validate_assistant_id(category_id)?;
    let paths = AssistantPaths::open(workspace_root)?;
    let echo_ref = echo.map(|e| e.as_ref());

    let mut categories = load_tech_categories_items(&paths);
    if !categories.iter().any(|c| c.id == category_id) {
        return Err(MewseError::workspace_not_found(format!(
            "描写分类 {category_id} 不存在"
        )));
    }
    let mut entries = load_tech_entries_items(&paths);
    let mut changed_rel_paths = Vec::new();
    let has_entries = entries.iter().any(|e| e.category_id == category_id);

    if has_entries {
        match strategy {
            DeleteTechCategoryStrategy::Migrate { target_category_id } => {
                validate_assistant_id(&target_category_id)?;
                if target_category_id == category_id
                    || !categories.iter().any(|c| c.id == target_category_id)
                {
                    return Err(MewseError::invalid_file_name(
                        "迁移目标分类无效或与当前分类相同",
                    ));
                }
                for entry in &mut entries {
                    if entry.category_id == category_id {
                        entry.category_id = target_category_id.clone();
                        entry.updated_at = now_ms;
                    }
                }
            }
            DeleteTechCategoryStrategy::PurgeEntries => {
                entries.retain(|e| e.category_id != category_id);
            }
        }
        atomic_write_json(
            &paths.tech_entries_file(),
            &TechEntriesFile {
                schema_version: ASSISTANT_SCHEMA_VERSION,
                entries,
            },
            echo_ref,
        )?;
        changed_rel_paths.push(AssistantPaths::tech_entries_rel());
    }

    categories.retain(|c| c.id != category_id);
    atomic_write_json(
        &paths.tech_categories_file(),
        &TechCategoriesFile {
            schema_version: ASSISTANT_SCHEMA_VERSION,
            categories,
        },
        echo_ref,
    )?;
    changed_rel_paths.push(AssistantPaths::tech_categories_rel());

    Ok(AssistantMutationOutcome {
        data: load_data_from_paths(&paths),
        changed_rel_paths,
        deleted_rel_paths: Vec::new(),
    })
}

/// 新增或更新一条描法词条（内置词条与自建词条走同一写入路径）。
pub fn upsert_tech_entry(
    workspace_root: &Path,
    mut entry: TechniqueEntry,
    now_ms: i64,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<AssistantMutationOutcome> {
    validate_assistant_id(&entry.id)?;
    validate_assistant_id(&entry.category_id)?;
    entry.name = entry.name.trim().to_string();
    entry.core_idea = entry.core_idea.trim().to_string();
    entry.examples = entry.examples.trim().to_string();
    entry.tips = entry.tips.trim().to_string();
    entry.notes = entry.notes.trim().to_string();

    if entry.name.is_empty() {
        return Err(MewseError::invalid_file_name("描写手法名称不能为空"));
    }
    if entry.core_idea.is_empty() {
        return Err(MewseError::invalid_file_name("核心思路不能为空"));
    }

    let paths = AssistantPaths::open(workspace_root)?;
    let categories = load_tech_categories_items(&paths);
    if !categories.iter().any(|c| c.id == entry.category_id) {
        return Err(MewseError::workspace_not_found(format!(
            "所属描写分类 {} 不存在",
            entry.category_id
        )));
    }

    let mut entries = load_tech_entries_items(&paths);
    if let Some(existing) = entries.iter_mut().find(|item| item.id == entry.id) {
        entry.created_at = existing.created_at;
        entry.is_preset = existing.is_preset;
        entry.updated_at = now_ms;
        *existing = entry;
    } else {
        if entry.created_at <= 0 {
            entry.created_at = now_ms;
        }
        entry.updated_at = now_ms;
        entries.insert(0, entry);
    }

    atomic_write_json(
        &paths.tech_entries_file(),
        &TechEntriesFile {
            schema_version: ASSISTANT_SCHEMA_VERSION,
            entries,
        },
        echo.map(|e| e.as_ref()),
    )?;

    Ok(AssistantMutationOutcome {
        data: load_data_from_paths(&paths),
        changed_rel_paths: vec![AssistantPaths::tech_entries_rel()],
        deleted_rel_paths: Vec::new(),
    })
}

/// 删除描法词典词条（内置词条亦可直接删除且重启绝不复活）。
pub fn delete_tech_entry(
    workspace_root: &Path,
    entry_id: &str,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<AssistantMutationOutcome> {
    validate_assistant_id(entry_id)?;
    let paths = AssistantPaths::open(workspace_root)?;
    let mut entries = load_tech_entries_items(&paths);
    let before = entries.len();
    entries.retain(|item| item.id != entry_id);
    let mut changed_rel_paths = Vec::new();
    if entries.len() != before {
        atomic_write_json(
            &paths.tech_entries_file(),
            &TechEntriesFile {
                schema_version: ASSISTANT_SCHEMA_VERSION,
                entries,
            },
            echo.map(|e| e.as_ref()),
        )?;
        changed_rel_paths.push(AssistantPaths::tech_entries_rel());
    }

    Ok(AssistantMutationOutcome {
        data: load_data_from_paths(&paths),
        changed_rel_paths,
        deleted_rel_paths: Vec::new(),
    })
}

/// 显式恢复缺失的预置描法分类与基础词条（绝不覆盖用户已修改或改名的同 ID 词条）。
pub fn restore_preset_techniques(
    workspace_root: &Path,
    echo: Option<&Arc<EchoGuard>>,
) -> Result<RestorePresetsResult> {
    let paths = AssistantPaths::open(workspace_root)?;
    let echo_ref = echo.map(|e| e.as_ref());

    let mut categories = load_tech_categories_items(&paths);
    let existing_cat_ids: HashSet<String> = categories.iter().map(|c| c.id.clone()).collect();
    let mut restored_categories = 0usize;
    for preset_cat in default_tech_categories() {
        if !existing_cat_ids.contains(&preset_cat.id) {
            categories.push(preset_cat);
            restored_categories += 1;
        }
    }

    let valid_cat_ids: HashSet<String> = categories.iter().map(|c| c.id.clone()).collect();
    let mut entries = load_tech_entries_items(&paths);
    let existing_entry_ids: HashSet<String> = entries.iter().map(|e| e.id.clone()).collect();
    let mut restored_entries = 0usize;
    for mut preset in default_tech_entries() {
        if !existing_entry_ids.contains(&preset.id) {
            if !valid_cat_ids.contains(&preset.category_id) {
                if let Some(first_cat) = categories.first() {
                    preset.category_id = first_cat.id.clone();
                }
            }
            entries.push(preset);
            restored_entries += 1;
        }
    }

    let mut changed_rel_paths = Vec::new();
    if restored_categories > 0 {
        atomic_write_json(
            &paths.tech_categories_file(),
            &TechCategoriesFile {
                schema_version: ASSISTANT_SCHEMA_VERSION,
                categories,
            },
            echo_ref,
        )?;
        changed_rel_paths.push(AssistantPaths::tech_categories_rel());
    }
    if restored_entries > 0 {
        atomic_write_json(
            &paths.tech_entries_file(),
            &TechEntriesFile {
                schema_version: ASSISTANT_SCHEMA_VERSION,
                entries,
            },
            echo_ref,
        )?;
        changed_rel_paths.push(AssistantPaths::tech_entries_rel());
    }

    Ok(RestorePresetsResult {
        data: load_data_from_paths(&paths),
        restored_categories,
        restored_entries,
        changed_rel_paths,
    })
}

/// 获取或按自然日随机刷新书架首页「每日一句」。
///
/// 规则：
/// - 同一自然日内缓存相同 `entryId` 并始终返回该条最新文本；
/// - 跨入新自然日时重抽（有多条时尽量避开上一日条目）；
/// - 当日条目被删除时从剩余句子库补抽；句子库全空时返回 `None`（书架零占位隐藏）；
/// - 仅读写 `.mewse/workspace_state.json`，绝不污染 `_assistant/` 或触发云同步冲突。
pub fn get_or_roll_daily_quote(workspace_root: &Path, date_key: &str) -> Result<DailyQuoteResult> {
    let paths = AssistantPaths::open(workspace_root)?;
    let sentences = load_pocket_category_items(&paths, "sentence");
    let state_path = workspace_state_path(workspace_root);
    let mut ws_state = WorkspaceState::load_or_default(&state_path)?;

    if sentences.is_empty() {
        if ws_state.daily_quote.is_some() {
            ws_state.daily_quote = None;
            let _ = ensure_mewse_dir(workspace_root);
            let _ = ws_state.save(&state_path);
        }
        return Ok(DailyQuoteResult {
            date: date_key.to_string(),
            entry: None,
        });
    }

    if let Some(cache) = &ws_state.daily_quote {
        if cache.date == date_key {
            if let Some(matched) = sentences.iter().find(|item| item.id == cache.entry_id) {
                return Ok(DailyQuoteResult {
                    date: date_key.to_string(),
                    entry: Some(matched.clone()),
                });
            }
        }
    }

    let previous_id = ws_state
        .daily_quote
        .as_ref()
        .map(|c| c.entry_id.as_str())
        .unwrap_or("");
    let raw_idx = (uuid::Uuid::new_v4().as_u128() as usize) % sentences.len();
    let idx = if sentences.len() > 1 && sentences[raw_idx].id == previous_id {
        (raw_idx + 1) % sentences.len()
    } else {
        raw_idx
    };
    let chosen = sentences[idx].clone();

    ws_state.daily_quote = Some(DailyQuoteCache {
        date: date_key.to_string(),
        entry_id: chosen.id.clone(),
    });
    ensure_mewse_dir(workspace_root)?;
    ws_state.save(&state_path)?;

    Ok(DailyQuoteResult {
        date: date_key.to_string(),
        entry: Some(chosen),
    })
}

/// 面向后期「据意查词」（本地 Embedding 管线）预留的统一语料投影入口。
pub fn build_semantic_corpus(data: &AssistantData) -> Vec<SemanticCorpusDoc> {
    let mut out = Vec::with_capacity(data.pocket.len() + data.tech_entries.len());
    for item in &data.pocket {
        out.push(SemanticCorpusDoc {
            id: item.id.clone(),
            source_kind: "pocket".to_string(),
            category: item.category.clone(),
            title: item.source.clone(),
            text: item.content.clone(),
            tags: item.tags.clone(),
        });
    }
    for tech in &data.tech_entries {
        out.push(SemanticCorpusDoc {
            id: tech.id.clone(),
            source_kind: "technique".to_string(),
            category: tech.category_id.clone(),
            title: tech.name.clone(),
            text: format!("{}\n{}\n{}", tech.core_idea, tech.examples, tech.tips),
            tags: Vec::new(),
        });
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::book::library::mount_workspace;

    #[test]
    fn lazy_load_returns_deterministic_seeds_without_touching_disk() {
        let dir = crate::test_support::tempdir();
        mount_workspace(dir.path()).unwrap();

        let data = load_assistant_data(dir.path()).unwrap();
        assert_eq!(data.pocket.len(), 1);
        assert_eq!(data.pocket[0].id, "seed-quote-001");
        assert_eq!(data.tech_categories.len(), 7);
        assert_eq!(data.tech_entries.len(), 28);
        assert!(!dir.path().join(ASSISTANT_DIR_NAME).exists());
    }

    #[test]
    fn deleting_seed_quote_prevents_resurrection_and_hides_daily_quote() {
        let dir = crate::test_support::tempdir();
        mount_workspace(dir.path()).unwrap();

        let first = get_or_roll_daily_quote(dir.path(), "2026-12-03").unwrap();
        assert_eq!(
            first.entry.as_ref().map(|e| e.id.as_str()),
            Some("seed-quote-001")
        );

        let out = delete_pocket_entry(dir.path(), "seed-quote-001", None).unwrap();
        assert!(out.data.pocket.is_empty());
        assert!(dir
            .path()
            .join(ASSISTANT_DIR_NAME)
            .join("pocket/sentences.json")
            .is_file());

        let reloaded = load_assistant_data(dir.path()).unwrap();
        assert!(reloaded.pocket.is_empty());

        let empty_quote = get_or_roll_daily_quote(dir.path(), "2026-12-03").unwrap();
        assert!(empty_quote.entry.is_none());
    }

    #[test]
    fn daily_quote_stays_stable_same_day_reflects_edits_and_rolls_on_new_day() {
        let dir = crate::test_support::tempdir();
        mount_workspace(dir.path()).unwrap();

        upsert_pocket_entry(
            dir.path(),
            PocketEntry {
                id: "q-2".to_string(),
                category: "sentence".to_string(),
                content: "长风破浪会有时。".to_string(),
                source: "李白".to_string(),
                tags: vec!["古诗".to_string()],
                created_at: 100,
                updated_at: 100,
            },
            100,
            None,
        )
        .unwrap();

        let q1 = get_or_roll_daily_quote(dir.path(), "2026-12-03").unwrap();
        let picked = q1.entry.clone().unwrap();
        let q1_again = get_or_roll_daily_quote(dir.path(), "2026-12-03").unwrap();
        assert_eq!(q1_again.entry.as_ref().map(|e| &e.id), Some(&picked.id));

        // 同日修改对应金句内容：实时反映新文本
        upsert_pocket_entry(
            dir.path(),
            PocketEntry {
                id: picked.id.clone(),
                category: "sentence".to_string(),
                content: "修改后的今日金句".to_string(),
                source: "自记".to_string(),
                tags: vec![],
                created_at: picked.created_at,
                updated_at: 200,
            },
            200,
            None,
        )
        .unwrap();
        let q1_edited = get_or_roll_daily_quote(dir.path(), "2026-12-03").unwrap();
        assert_eq!(q1_edited.entry.unwrap().content, "修改后的今日金句");

        // 跨日切换到新的一条
        let q2 = get_or_roll_daily_quote(dir.path(), "2026-12-04").unwrap();
        assert_ne!(q2.entry.as_ref().map(|e| &e.id), Some(&picked.id));

        // 当日条目被删除后立即补抽剩余条目
        let q2_id = q2.entry.unwrap().id;
        delete_pocket_entry(dir.path(), &q2_id, None).unwrap();
        let q2_refill = get_or_roll_daily_quote(dir.path(), "2026-12-04").unwrap();
        assert_eq!(q2_refill.entry.as_ref().map(|e| &e.id), Some(&picked.id));
    }

    #[test]
    fn pocket_cross_category_move_updates_both_files() {
        let dir = crate::test_support::tempdir();
        mount_workspace(dir.path()).unwrap();

        upsert_pocket_entry(
            dir.path(),
            PocketEntry {
                id: "pk-1".to_string(),
                category: "word".to_string(),
                content: "酴醾".to_string(),
                source: String::new(),
                tags: vec!["花名".to_string()],
                created_at: 10,
                updated_at: 10,
            },
            10,
            None,
        )
        .unwrap();

        let moved = upsert_pocket_entry(
            dir.path(),
            PocketEntry {
                id: "pk-1".to_string(),
                category: "idea".to_string(),
                content: "酴醾作茶肆名".to_string(),
                source: "笔记".to_string(),
                tags: vec!["命名".to_string()],
                created_at: 10,
                updated_at: 20,
            },
            20,
            None,
        )
        .unwrap();

        assert_eq!(moved.changed_rel_paths.len(), 2);
        assert_eq!(
            moved
                .data
                .pocket
                .iter()
                .filter(|p| p.id == "pk-1")
                .map(|p| p.category.as_str())
                .collect::<Vec<_>>(),
            vec!["idea"]
        );
    }

    #[test]
    fn tech_restore_missing_presets_never_overwrites_modified_entries() {
        let dir = crate::test_support::tempdir();
        mount_workspace(dir.path()).unwrap();

        let mut data = load_assistant_data(dir.path()).unwrap();
        let mut modified = data.tech_entries[0].clone();
        modified.name = "白描勾勒（我的版本）".to_string();
        modified.notes = "个人心得：三笔以内见风骨".to_string();
        upsert_tech_entry(dir.path(), modified, 500, None).unwrap();

        // 删除另一条内置词条
        let deleted_id = data.tech_entries[1].id.clone();
        delete_tech_entry(dir.path(), &deleted_id, None).unwrap();

        // 重读确认已删条目不复活
        data = load_assistant_data(dir.path()).unwrap();
        assert_eq!(data.tech_entries.len(), 27);
        assert!(!data.tech_entries.iter().any(|t| t.id == deleted_id));

        // 显式恢复缺失：只补回那 1 条，绝不覆盖用户改过的第 1 条
        let restored = restore_preset_techniques(dir.path(), None).unwrap();
        assert_eq!(restored.restored_entries, 1);
        assert_eq!(restored.data.tech_entries.len(), 28);
        let first = restored
            .data
            .tech_entries
            .iter()
            .find(|t| t.id == "tech-preset-01")
            .unwrap();
        assert_eq!(first.name, "白描勾勒（我的版本）");
        assert_eq!(first.notes, "个人心得：三笔以内见风骨");
    }
}
