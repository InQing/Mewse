//! Markdown Frontmatter 无损编解码器。
//!
//! 编码规则：头部使用 `---` 包裹，每行 `key: <JSON 字面量>`（同时为合法 YAML 1.2 子集），
//! 保证任意中文、冒号、引号、换行及 Unicode 字符无损往返且无需额外 YAML 解析依赖；
//! 同时人类创作者与后续 V3 AI 均可直接阅读。

use std::collections::BTreeMap;

use serde_json::Value;

use crate::error::{MewseError, Result};
use crate::fs::encoding::normalize_newlines;
use crate::studio::types::{CharacterAttr, CharacterItem, WorldEntry};

/// 将键值对与 Markdown 正文编码为标准 Frontmatter 文档。
pub fn format_frontmatter_doc(fields: &[(&str, Value)], body: &str) -> Result<String> {
    let mut out = String::from("---\n");
    for (key, value) in fields {
        let encoded = serde_json::to_string(value).map_err(|e| {
            MewseError::internal_io(format!("序列化 Frontmatter 字段 {key} 失败：{e}"))
        })?;
        out.push_str(key);
        out.push_str(": ");
        out.push_str(&encoded);
        out.push('\n');
    }
    out.push_str("---\n");
    let clean_body = normalize_newlines(body);
    if !clean_body.is_empty() {
        out.push('\n');
        out.push_str(&clean_body);
        if !clean_body.ends_with('\n') {
            out.push('\n');
        }
    }
    Ok(out)
}

/// 从 Markdown 文档拆分出 Frontmatter 字段表与正文。
pub fn parse_frontmatter_doc(raw: &str) -> (BTreeMap<String, Value>, String) {
    let normalized = normalize_newlines(raw);
    let mut fields = BTreeMap::new();
    let Some(rest) = normalized.strip_prefix("---\n") else {
        return (fields, normalized);
    };

    let mut lines = rest.split('\n');
    let mut header_lines = Vec::new();
    let mut closed = false;
    for line in lines.by_ref() {
        if line == "---" {
            closed = true;
            break;
        }
        header_lines.push(line);
    }

    if !closed {
        return (fields, normalized);
    }

    for line in header_lines {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let Some((k, v)) = line.split_once(':') else {
            continue;
        };
        let key = k.trim();
        let val_str = v.trim();
        if key.is_empty() {
            continue;
        }
        let parsed = serde_json::from_str::<Value>(val_str)
            .unwrap_or_else(|_| Value::String(unquote_loose(val_str)));
        fields.insert(key.to_string(), parsed);
    }

    let body_raw: String = lines.collect::<Vec<_>>().join("\n");
    // 剥离编码时在 `---` 后插入的单个视觉空行与末尾补齐的单个换行。
    let body_trimmed = body_raw.strip_prefix('\n').unwrap_or(&body_raw);
    let body = body_trimmed
        .strip_suffix('\n')
        .unwrap_or(body_trimmed)
        .to_string();
    (fields, body)
}

fn unquote_loose(raw: &str) -> String {
    if raw.len() >= 2
        && ((raw.starts_with('"') && raw.ends_with('"'))
            || (raw.starts_with('\'') && raw.ends_with('\'')))
    {
        raw[1..raw.len() - 1].to_string()
    } else {
        raw.to_string()
    }
}

fn str_field(map: &BTreeMap<String, Value>, key: &str) -> Option<String> {
    map.get(key)?.as_str().map(str::to_string)
}

fn str_vec_field(map: &BTreeMap<String, Value>, key: &str) -> Vec<String> {
    let Some(arr) = map.get(key).and_then(|v| v.as_array()) else {
        return Vec::new();
    };
    arr.iter()
        .filter_map(|v| v.as_str().map(str::to_string))
        .filter(|s| !s.trim().is_empty())
        .collect()
}

fn i64_field(map: &BTreeMap<String, Value>, key: &str) -> i64 {
    map.get(key).and_then(|v| v.as_i64()).unwrap_or(0)
}

/// 编码世界书词条为 Markdown。
pub fn serialize_world_entry(entry: &WorldEntry) -> Result<String> {
    format_frontmatter_doc(
        &[
            ("id", Value::String(entry.id.clone())),
            ("categoryId", Value::String(entry.category_id.clone())),
            ("name", Value::String(entry.name.clone())),
            (
                "aliases",
                Value::Array(entry.aliases.iter().cloned().map(Value::String).collect()),
            ),
            (
                "tags",
                Value::Array(entry.tags.iter().cloned().map(Value::String).collect()),
            ),
            ("updatedAt", Value::Number(entry.updated_at.into())),
        ],
        &entry.body,
    )
}

/// 解析世界书词条 Markdown；缺省 `id` 时回落为文件名 stem。
pub fn deserialize_world_entry(fallback_id: &str, raw: &str) -> WorldEntry {
    let (map, body) = parse_frontmatter_doc(raw);
    WorldEntry {
        id: str_field(&map, "id").unwrap_or_else(|| fallback_id.to_string()),
        category_id: str_field(&map, "categoryId").unwrap_or_else(|| "cat-place".to_string()),
        name: str_field(&map, "name").unwrap_or_default(),
        aliases: str_vec_field(&map, "aliases"),
        tags: str_vec_field(&map, "tags"),
        body,
        updated_at: i64_field(&map, "updatedAt"),
    }
}

/// 编码人物卡档案为 Markdown。
pub fn serialize_character(item: &CharacterItem) -> Result<String> {
    let attrs_val = serde_json::to_value(&item.attrs)
        .map_err(|e| MewseError::internal_io(format!("序列化人物属性失败：{e}")))?;
    format_frontmatter_doc(
        &[
            ("id", Value::String(item.id.clone())),
            ("name", Value::String(item.name.clone())),
            (
                "aliases",
                Value::Array(item.aliases.iter().cloned().map(Value::String).collect()),
            ),
            (
                "roles",
                Value::Array(item.roles.iter().cloned().map(Value::String).collect()),
            ),
            ("summary", Value::String(item.summary.clone())),
            ("attrs", attrs_val),
            ("updatedAt", Value::Number(item.updated_at.into())),
        ],
        &item.notes,
    )
}

/// 解析人物卡 Markdown；缺省 `id` 时回落为文件名 stem。
pub fn deserialize_character(fallback_id: &str, raw: &str) -> CharacterItem {
    let (map, notes) = parse_frontmatter_doc(raw);
    let attrs = map
        .get("attrs")
        .and_then(|v| serde_json::from_value::<Vec<CharacterAttr>>(v.clone()).ok())
        .unwrap_or_default();
    CharacterItem {
        id: str_field(&map, "id").unwrap_or_else(|| fallback_id.to_string()),
        name: str_field(&map, "name").unwrap_or_default(),
        aliases: str_vec_field(&map, "aliases"),
        roles: str_vec_field(&map, "roles"),
        summary: str_field(&map, "summary").unwrap_or_default(),
        attrs,
        notes,
        updated_at: i64_field(&map, "updatedAt"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn world_entry_frontmatter_roundtrips_special_chars_and_multiline_body() {
        let entry = WorldEntry {
            id: "w-lighthouse".to_string(),
            category_id: "cat-place".to_string(),
            name: "旧灯塔：\"北岬\"".to_string(),
            aliases: vec!["灯塔".into(), "北岬:三号".into()],
            tags: vec!["核心场景".into()],
            body: "# 简介\n\n第一段包含 `---` 分割线：\n---\n第二段。".to_string(),
            updated_at: 1_796_100_000_000,
        };
        let md = serialize_world_entry(&entry).unwrap();
        let parsed = deserialize_world_entry("w-lighthouse", &md);
        assert_eq!(parsed, entry);
    }

    #[test]
    fn character_frontmatter_roundtrips_empty_and_populated_notes() {
        let ch = CharacterItem {
            id: "c-shenzhou".to_string(),
            name: "沈舟".to_string(),
            aliases: vec!["阿舟".into()],
            roles: vec!["主角".into()],
            summary: "对声音敏感的气象员。".to_string(),
            attrs: vec![
                CharacterAttr {
                    key: "年龄".into(),
                    value: "26".into(),
                },
                CharacterAttr {
                    key: "随身物".into(),
                    value: "停走的表".into(),
                },
            ],
            notes: "".to_string(),
            updated_at: 1_796_100_000_000,
        };
        let md = serialize_character(&ch).unwrap();
        let parsed = deserialize_character("c-shenzhou", &md);
        assert_eq!(parsed, ch);
    }
}
