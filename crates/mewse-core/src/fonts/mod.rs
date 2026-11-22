//! 系统已安装字体枚举与常用文学排版预设。
//!
//! 纯 Rust 通过 `fontdb` 扫描本机字体目录，不执行任何 `unsafe` 或系统 COM 调用。

use std::collections::BTreeMap;

use serde::Serialize;

/// 字体选项信息，供前端正文排版抽屉渲染。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct FontInfo {
    /// 供 CSS `font-family` 使用的稳定标识或系统族名。
    pub id: String,
    /// 展示用中文/英文友好名称。
    pub display_name: String,
    /// 类别：`preset` | `system`。
    pub category: String,
    /// 实际拼入 CSS `font-family` 的字体回退链。
    pub css_family: String,
}

/// 内置文学排版预设列表（永远置顶）。
pub fn preset_fonts() -> Vec<FontInfo> {
    vec![
        FontInfo {
            id: "serif-noto".to_string(),
            display_name: "思源宋体（衬线默认）".to_string(),
            category: "preset".to_string(),
            css_family: "'Noto Serif CJK SC', 'Source Han Serif SC', 'Songti SC', SimSun, serif"
                .to_string(),
        },
        FontInfo {
            id: "sans".to_string(),
            display_name: "系统黑体".to_string(),
            category: "preset".to_string(),
            css_family: "'Microsoft YaHei', 'PingFang SC', 'Noto Sans CJK SC', sans-serif"
                .to_string(),
        },
        FontInfo {
            id: "kai".to_string(),
            display_name: "楷体".to_string(),
            category: "preset".to_string(),
            css_family: "KaiTi, 'STKaiti', 'Kaiti SC', serif".to_string(),
        },
        FontInfo {
            id: "fangsong".to_string(),
            display_name: "仿宋".to_string(),
            category: "preset".to_string(),
            css_family: "FangSong, 'STFangsong', 'Fangsong SC', serif".to_string(),
        },
    ]
}

/// 枚举内置预设与本地系统已安装字体（去重并按中文优先排序）。
pub fn list_system_fonts() -> Vec<FontInfo> {
    let mut result = preset_fonts();
    let mut db = fontdb::Database::new();
    db.load_system_fonts();

    let mut seen: BTreeMap<String, FontInfo> = BTreeMap::new();
    for face in db.faces() {
        let Some((primary, _)) = face.families.first() else {
            continue;
        };
        let raw_name = primary.trim();
        if raw_name.is_empty() || raw_name.starts_with('.') {
            continue;
        }
        // 若存在非 ASCII 名称（通常是中文字体名），将其优先作为展示名并把所有族名拼入回退链。
        let chinese_alias = face
            .families
            .iter()
            .map(|(name, _)| name.trim())
            .find(|name| name.chars().any(|ch| ch as u32 >= 0x4E00));
        let display = chinese_alias.unwrap_or(raw_name).to_string();

        let mut css_names: Vec<String> = Vec::new();
        for (name, _) in &face.families {
            let trimmed = name.trim();
            if !trimmed.is_empty() && !css_names.iter().any(|n| n == trimmed) {
                css_names.push(trimmed.to_string());
            }
        }
        let css_family = css_names
            .iter()
            .map(|name| quote_css_family(name))
            .collect::<Vec<_>>()
            .join(", ");

        seen.entry(display.to_lowercase()).or_insert(FontInfo {
            id: format!("system:{raw_name}"),
            display_name: display,
            category: "system".to_string(),
            css_family: format!("{css_family}, serif"),
        });
    }

    let mut system_fonts: Vec<FontInfo> = seen.into_values().collect();
    // 含中文名称的字体排前，其余按字母序。
    system_fonts.sort_by(|a, b| {
        let a_zh = a.display_name.chars().any(|c| c as u32 >= 0x4E00);
        let b_zh = b.display_name.chars().any(|c| c as u32 >= 0x4E00);
        b_zh.cmp(&a_zh).then_with(|| {
            a.display_name
                .to_lowercase()
                .cmp(&b.display_name.to_lowercase())
        })
    });

    result.extend(system_fonts);
    result
}

fn quote_css_family(name: &str) -> String {
    let escaped = name.replace('\'', "\\'");
    format!("'{escaped}'")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preset_fonts_always_present_and_system_fonts_enumerate() {
        let fonts = list_system_fonts();
        assert!(fonts.len() >= 4);
        assert_eq!(fonts[0].id, "serif-noto");
        assert!(fonts
            .iter()
            .all(|f| !f.display_name.is_empty() && !f.css_family.is_empty()));
    }
}
