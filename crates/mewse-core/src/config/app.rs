//! Level 1：系统 `AppData/app_config.json` 全局配置层（本机固有，不随书库移动）。

use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

use crate::error::{io_err, MewseError, Result};
use crate::fs::atomic::atomic_write;
use crate::fs::naming::sanitize_title;

/// 配置 Schema 版本，迁移时据此分支。
pub const CONFIG_SCHEMA_VERSION: u32 = 1;

/// 配置文件相对 `AppData` 目录的文件名。
pub const CONFIG_FILE_NAME: &str = "app_config.json";

/// 六套内置护眼氛围主题标识（三浅三深：旧日书店/晴日明窗/林荫小道 + 冷月海港/琥珀书房/午夜剧场）。
pub const THEME_IDS: [&str; 6] = ["paper", "white", "green", "dark", "rain", "theater"];

fn default_schema_version() -> u32 {
    CONFIG_SCHEMA_VERSION
}

fn default_theme() -> String {
    "paper".to_string()
}

/// 最近书库条目。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct RecentWorkspace {
    pub path: String,
    pub last_opened_at: i64,
}

/// 正文字体族预设标识。`customFontName` 非空时优先使用自定义字体。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct Typography {
    pub font_family: String,
    pub custom_font_name: Option<String>,
    pub font_size: u32,
    pub line_height: f32,
    pub paragraph_gap: f32,
    pub measure_width: u32,
    pub auto_indent: bool,
    pub dialogue_highlight: bool,
    pub typewriter_scroll: bool,
}

impl Default for Typography {
    fn default() -> Self {
        Self {
            font_family: "serif-noto".to_string(),
            custom_font_name: None,
            font_size: 19,
            line_height: 2.0,
            paragraph_gap: 1.05,
            measure_width: 680,
            auto_indent: true,
            dialogue_highlight: true,
            typewriter_scroll: false,
        }
    }
}

/// 发布格式预设（作用于「复制本章」与「导出本章」）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct PublishPreset {
    pub indent_full_width: bool,
    pub blank_line_between_paragraphs: bool,
    pub prepend_title: bool,
    pub divider_style: String,
}

impl Default for PublishPreset {
    fn default() -> Self {
        Self {
            indent_full_width: true,
            blank_line_between_paragraphs: false,
            prepend_title: false,
            divider_style: "———".to_string(),
        }
    }
}

/// 窗口几何与分屏比例。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct WindowState {
    pub width: u32,
    pub height: u32,
    pub maximized: bool,
    pub split_ratio: f32,
}

impl Default for WindowState {
    fn default() -> Self {
        Self {
            width: 1360,
            height: 860,
            maximized: false,
            split_ratio: 0.46,
        }
    }
}

fn default_studio_mode() -> String {
    "docked".to_string()
}

fn default_studio_non_full_mode() -> String {
    "docked".to_string()
}

fn default_studio_dock_side() -> String {
    "right".to_string()
}

fn default_studio_dock_width_pct() -> u32 {
    50
}

fn default_studio_float_w() -> u32 {
    880
}

fn default_studio_float_h() -> u32 {
    620
}

fn default_studio_tab() -> String {
    "world".to_string()
}

fn default_studio_char_sub() -> String {
    "profiles".to_string()
}

fn default_studio_plot_sub() -> String {
    "outline".to_string()
}

fn default_true() -> bool {
    true
}

/// V2 阶段一「设定台」视图习惯与正文词条识别开关（Level 1 本机持久化）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StudioPrefs {
    #[serde(default = "default_studio_mode")]
    pub mode: String,
    #[serde(default = "default_studio_non_full_mode")]
    pub last_non_full_mode: String,
    #[serde(default = "default_studio_dock_side")]
    pub dock_side: String,
    #[serde(default = "default_studio_dock_width_pct")]
    pub dock_width_pct: u32,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub float_x: Option<i32>,
    #[serde(default)]
    pub float_y: Option<i32>,
    #[serde(default = "default_studio_float_w")]
    pub float_w: u32,
    #[serde(default = "default_studio_float_h")]
    pub float_h: u32,
    #[serde(default = "default_studio_tab")]
    pub active_tab: String,
    #[serde(default = "default_studio_char_sub")]
    pub char_sub: String,
    #[serde(default = "default_studio_plot_sub")]
    pub plot_sub: String,
    #[serde(default = "default_true")]
    pub entity_highlight: bool,
}

impl Default for StudioPrefs {
    fn default() -> Self {
        Self {
            mode: default_studio_mode(),
            last_non_full_mode: default_studio_non_full_mode(),
            dock_side: default_studio_dock_side(),
            dock_width_pct: default_studio_dock_width_pct(),
            pinned: false,
            float_x: None,
            float_y: None,
            float_w: default_studio_float_w(),
            float_h: default_studio_float_h(),
            active_tab: default_studio_tab(),
            char_sub: default_studio_char_sub(),
            plot_sub: default_studio_plot_sub(),
            entity_highlight: true,
        }
    }
}

impl StudioPrefs {
    /// 钳位设定台偏好至安全区间，非法枚举值回落到默认值。
    pub fn normalized(mut self) -> Self {
        if !matches!(self.mode.as_str(), "floating" | "docked" | "fullscreen") {
            self.mode = default_studio_mode();
        }
        if !matches!(self.last_non_full_mode.as_str(), "floating" | "docked") {
            self.last_non_full_mode = default_studio_non_full_mode();
        }
        if !matches!(self.dock_side.as_str(), "left" | "right") {
            self.dock_side = default_studio_dock_side();
        }
        self.dock_width_pct = self.dock_width_pct.clamp(28, 72);
        self.float_w = self.float_w.clamp(540, 3840);
        self.float_h = self.float_h.clamp(420, 2160);
        if !matches!(self.active_tab.as_str(), "world" | "character" | "plot") {
            self.active_tab = default_studio_tab();
        }
        if !matches!(self.char_sub.as_str(), "profiles" | "graph") {
            self.char_sub = default_studio_char_sub();
        }
        if !matches!(self.plot_sub.as_str(), "outline" | "timeline") {
            self.plot_sub = default_studio_plot_sub();
        }
        self
    }
}

fn default_journal_dock_width_pct() -> u32 {
    36
}

fn default_journal_float_w() -> u32 {
    480
}

fn default_journal_float_h() -> u32 {
    640
}

fn default_journal_tab() -> String {
    "annotations".to_string()
}

/// V2 阶段二「手账」窗口形态偏好与正文视觉装饰开关（Level 1 本机持久化，与设定台统一三态模型）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct JournalPrefs {
    #[serde(default)]
    pub open: bool,
    #[serde(default = "default_studio_mode")]
    pub mode: String,
    #[serde(default = "default_studio_non_full_mode")]
    pub last_non_full_mode: String,
    #[serde(default = "default_studio_dock_side")]
    pub dock_side: String,
    #[serde(default = "default_journal_dock_width_pct")]
    pub dock_width_pct: u32,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub float_x: Option<i32>,
    #[serde(default)]
    pub float_y: Option<i32>,
    #[serde(default = "default_journal_float_w")]
    pub float_w: u32,
    #[serde(default = "default_journal_float_h")]
    pub float_h: u32,
    #[serde(default = "default_journal_tab")]
    pub active_tab: String,
    #[serde(default = "default_true")]
    pub show_annotations: bool,
    #[serde(default = "default_true")]
    pub show_foreshadows: bool,
}

impl Default for JournalPrefs {
    fn default() -> Self {
        Self {
            open: false,
            mode: default_studio_mode(),
            last_non_full_mode: default_studio_non_full_mode(),
            dock_side: default_studio_dock_side(),
            dock_width_pct: default_journal_dock_width_pct(),
            pinned: false,
            float_x: None,
            float_y: None,
            float_w: default_journal_float_w(),
            float_h: default_journal_float_h(),
            active_tab: default_journal_tab(),
            show_annotations: true,
            show_foreshadows: true,
        }
    }
}

impl JournalPrefs {
    /// 钳位手账偏好至安全区间，非法枚举与页签回落到默认值。
    pub fn normalized(mut self) -> Self {
        if !matches!(self.mode.as_str(), "floating" | "docked" | "fullscreen") {
            self.mode = default_studio_mode();
        }
        if !matches!(self.last_non_full_mode.as_str(), "floating" | "docked") {
            self.last_non_full_mode = default_studio_non_full_mode();
        }
        if !matches!(self.dock_side.as_str(), "left" | "right") {
            self.dock_side = default_studio_dock_side();
        }
        self.dock_width_pct = self.dock_width_pct.clamp(28, 72);
        self.float_w = self.float_w.clamp(360, 3840);
        self.float_h = self.float_h.clamp(420, 2160);
        if !matches!(
            self.active_tab.as_str(),
            "annotations" | "foreshadows" | "notes" | "check"
        ) {
            self.active_tab = default_journal_tab();
        }
        self
    }
}

fn default_assistant_tab() -> String {
    "pocket".to_string()
}

fn default_assistant_all() -> String {
    "all".to_string()
}

fn default_assistant_dock_width_pct() -> u32 {
    40
}

fn default_assistant_float_w() -> u32 {
    780
}

fn default_assistant_float_h() -> u32 {
    600
}

/// V2 阶段三「锦囊（原写作辅助）」窗口形态与筛选偏好（Level 1 本机持久化，与设定台统一三态模型）。
///
/// `active_tab` 取值 `"pocket"` | `"dictionary"` | `"semantic"`。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AssistantPrefs {
    #[serde(default)]
    pub open: bool,
    #[serde(default = "default_studio_mode")]
    pub mode: String,
    #[serde(default = "default_studio_non_full_mode")]
    pub last_non_full_mode: String,
    #[serde(default = "default_studio_dock_side")]
    pub dock_side: String,
    #[serde(default = "default_assistant_dock_width_pct")]
    pub dock_width_pct: u32,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub float_x: Option<i32>,
    #[serde(default)]
    pub float_y: Option<i32>,
    #[serde(default = "default_assistant_float_w")]
    pub float_w: u32,
    #[serde(default = "default_assistant_float_h")]
    pub float_h: u32,
    #[serde(default = "default_assistant_tab")]
    pub active_tab: String,
    #[serde(default = "default_assistant_all")]
    pub pocket_category: String,
    #[serde(default = "default_assistant_all")]
    pub dict_category: String,
}

impl Default for AssistantPrefs {
    fn default() -> Self {
        Self {
            open: false,
            mode: default_studio_mode(),
            last_non_full_mode: default_studio_non_full_mode(),
            dock_side: default_studio_dock_side(),
            dock_width_pct: default_assistant_dock_width_pct(),
            pinned: false,
            float_x: None,
            float_y: None,
            float_w: default_assistant_float_w(),
            float_h: default_assistant_float_h(),
            active_tab: default_assistant_tab(),
            pocket_category: default_assistant_all(),
            dict_category: default_assistant_all(),
        }
    }
}

impl AssistantPrefs {
    /// 钳位锦囊窗口与筛选偏好至安全区间，非法枚举、页签或分类回落默认值。
    pub fn normalized(mut self) -> Self {
        if !matches!(self.mode.as_str(), "floating" | "docked" | "fullscreen") {
            self.mode = default_studio_mode();
        }
        if !matches!(self.last_non_full_mode.as_str(), "floating" | "docked") {
            self.last_non_full_mode = default_studio_non_full_mode();
        }
        if !matches!(self.dock_side.as_str(), "left" | "right") {
            self.dock_side = default_studio_dock_side();
        }
        self.dock_width_pct = self.dock_width_pct.clamp(28, 72);
        self.float_w = self.float_w.clamp(420, 3840);
        self.float_h = self.float_h.clamp(420, 2160);
        if !matches!(
            self.active_tab.as_str(),
            "pocket" | "dictionary" | "semantic"
        ) {
            self.active_tab = default_assistant_tab();
        }
        if !matches!(
            self.pocket_category.as_str(),
            "all" | "word" | "sentence" | "paragraph" | "idea"
        ) {
            self.pocket_category = default_assistant_all();
        }
        if self.dict_category.trim().is_empty() {
            self.dict_category = default_assistant_all();
        }
        self
    }
}

fn default_mascot_edge() -> String {
    "right".to_string()
}

fn default_mascot_offset_y() -> f32 {
    0.86
}

fn default_muse_dock_width_pct() -> u32 {
    36
}

fn default_muse_float_w() -> u32 {
    440
}

fn default_muse_float_h() -> u32 {
    620
}

/// V3 阶段一：魔法小黑猫「Mewse」桌宠显隐与停靠位置偏好（Level 1 本机非敏感配置）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct MascotPrefs {
    #[serde(default = "default_true")]
    pub visible: bool,
    #[serde(default = "default_mascot_edge")]
    pub edge: String,
    #[serde(default = "default_mascot_offset_y")]
    pub offset_y_ratio: f32,
}

impl Default for MascotPrefs {
    fn default() -> Self {
        Self {
            visible: true,
            edge: default_mascot_edge(),
            offset_y_ratio: default_mascot_offset_y(),
        }
    }
}

impl MascotPrefs {
    /// 钳位桌宠边缘与纵向比例至安全区间，非法枚举与 NaN/无穷大回落默认值。
    pub fn normalized(mut self) -> Self {
        if !matches!(self.edge.as_str(), "left" | "right") {
            self.edge = default_mascot_edge();
        }
        if !self.offset_y_ratio.is_finite() {
            self.offset_y_ratio = default_mascot_offset_y();
        } else {
            let clamped = self.offset_y_ratio.clamp(0.06, 0.94);
            self.offset_y_ratio = (clamped * 10_000.0).round() / 10_000.0;
        }
        self
    }
}

/// V3 阶段一：「问问缪斯」对话面板三态窗口偏好（与 `JournalPrefs` / `AssistantPrefs` 同构）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct MusePrefs {
    #[serde(default)]
    pub open: bool,
    #[serde(default = "default_studio_mode")]
    pub mode: String,
    #[serde(default = "default_studio_non_full_mode")]
    pub last_non_full_mode: String,
    #[serde(default = "default_studio_dock_side")]
    pub dock_side: String,
    #[serde(default = "default_muse_dock_width_pct")]
    pub dock_width_pct: u32,
    #[serde(default)]
    pub pinned: bool,
    #[serde(default)]
    pub float_x: Option<i32>,
    #[serde(default)]
    pub float_y: Option<i32>,
    #[serde(default = "default_muse_float_w")]
    pub float_w: u32,
    #[serde(default = "default_muse_float_h")]
    pub float_h: u32,
}

impl Default for MusePrefs {
    fn default() -> Self {
        Self {
            open: false,
            mode: default_studio_mode(),
            last_non_full_mode: default_studio_non_full_mode(),
            dock_side: default_studio_dock_side(),
            dock_width_pct: default_muse_dock_width_pct(),
            pinned: false,
            float_x: None,
            float_y: None,
            float_w: default_muse_float_w(),
            float_h: default_muse_float_h(),
        }
    }
}

impl MusePrefs {
    /// 钳位缪斯面板窗口偏好至安全区间，非法枚举回落默认值。
    pub fn normalized(mut self) -> Self {
        if !matches!(self.mode.as_str(), "floating" | "docked" | "fullscreen") {
            self.mode = default_studio_mode();
        }
        if !matches!(self.last_non_full_mode.as_str(), "floating" | "docked") {
            self.last_non_full_mode = default_studio_non_full_mode();
        }
        if !matches!(self.dock_side.as_str(), "left" | "right") {
            self.dock_side = default_studio_dock_side();
        }
        self.dock_width_pct = self.dock_width_pct.clamp(28, 72);
        self.float_w = self.float_w.clamp(340, 3840);
        self.float_h = self.float_h.clamp(420, 2160);
        self
    }
}

/// Level 1 全局配置。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct AppConfig {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub device_id: String,
    pub device_label: String,
    pub last_workspace_path: Option<String>,
    #[serde(default)]
    pub recent_workspaces: Vec<RecentWorkspace>,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default)]
    pub typography: Typography,
    #[serde(default)]
    pub publish_preset: PublishPreset,
    #[serde(default)]
    pub window: WindowState,
    #[serde(default)]
    pub studio_prefs: StudioPrefs,
    #[serde(default)]
    pub journal_prefs: JournalPrefs,
    #[serde(default)]
    pub assistant_prefs: AssistantPrefs,
    #[serde(default)]
    pub mascot_prefs: MascotPrefs,
    #[serde(default)]
    pub muse_prefs: MusePrefs,
}

/// 允许的场景分割线发布输出样式。
pub const PUBLISH_DIVIDER_STYLES: [&str; 3] = ["———", "***", "空行"];

impl Typography {
    /// 钳位排版参数至产品规范区间，防止异常值破坏画布。
    pub fn normalized(mut self) -> Self {
        self.font_size = self.font_size.clamp(14, 24);
        self.line_height = (self.line_height * 10.0).round() / 10.0;
        self.line_height = self.line_height.clamp(1.6, 2.2);
        self.paragraph_gap = (self.paragraph_gap * 100.0).round() / 100.0;
        self.paragraph_gap = self.paragraph_gap.clamp(0.3, 1.8);
        self.measure_width = self.measure_width.clamp(520, 820);
        self.custom_font_name = self
            .custom_font_name
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty());
        if self.font_family.trim().is_empty() {
            self.font_family = "serif-noto".to_string();
        }
        self
    }
}

impl PublishPreset {
    /// 规范化发布预设，未知分割线样式回退至 `———`。
    pub fn normalized(mut self) -> Self {
        if !PUBLISH_DIVIDER_STYLES.contains(&self.divider_style.as_str()) {
            self.divider_style = "———".to_string();
        }
        self
    }
}

impl AppConfig {
    /// 全新装机时的初始配置：生成稳定 `deviceId`（用于码字统计分桶）。
    pub fn fresh(device_label: impl Into<String>) -> Self {
        Self {
            schema_version: CONFIG_SCHEMA_VERSION,
            device_id: new_device_id(),
            device_label: device_label.into(),
            last_workspace_path: None,
            recent_workspaces: Vec::new(),
            theme: default_theme(),
            typography: Typography::default(),
            publish_preset: PublishPreset::default(),
            window: WindowState::default(),
            studio_prefs: StudioPrefs::default(),
            journal_prefs: JournalPrefs::default(),
            assistant_prefs: AssistantPrefs::default(),
            mascot_prefs: MascotPrefs::default(),
            muse_prefs: MusePrefs::default(),
        }
    }

    /// 从磁盘加载；文件缺失时返回 `Ok(None)`，损坏时备份并重建（绝不阻断启动）。
    pub fn load(path: &Path) -> Result<Option<Self>> {
        if !path.exists() {
            return Ok(None);
        }
        let bytes = std::fs::read(path).map_err(|e| io_err("读取全局配置失败", &e))?;
        if bytes.iter().all(|b| b.is_ascii_whitespace()) {
            return Ok(None);
        }
        match serde_json::from_slice::<Self>(&bytes) {
            Ok(mut config) => {
                if !THEME_IDS.contains(&config.theme.as_str()) {
                    config.theme = default_theme();
                }
                config.studio_prefs = config.studio_prefs.normalized();
                config.journal_prefs = config.journal_prefs.normalized();
                config.assistant_prefs = config.assistant_prefs.normalized();
                config.mascot_prefs = config.mascot_prefs.normalized();
                config.muse_prefs = config.muse_prefs.normalized();
                Ok(Some(config))
            }
            Err(err) => {
                backup_corrupt(path);
                Err(MewseError::CorruptionRecovered {
                    message: format!("全局配置无法解析，已备份原文件并重建：{err}"),
                })
            }
        }
    }

    /// 加载或初始化：返回 `(配置, 是否为新建)`。
    pub fn load_or_init(path: &Path, device_label: impl Into<String>) -> Result<(Self, bool)> {
        match Self::load(path) {
            Ok(Some(config)) => Ok((config, false)),
            Ok(None) => {
                let config = Self::fresh(device_label);
                Ok((config, true))
            }
            Err(MewseError::CorruptionRecovered { .. }) => {
                let config = Self::fresh(device_label);
                Ok((config, true))
            }
            Err(err) => Err(err),
        }
    }

    /// 原子写盘。
    pub fn save(&self, path: &Path) -> Result<()> {
        let bytes = serde_json::to_vec_pretty(self)
            .map_err(|e| MewseError::internal_io(format!("序列化全局配置失败：{e}")))?;
        atomic_write(path, &bytes)
    }

    /// 记录一次书库挂载：更新 `lastWorkspacePath` 与最近列表（去重、按时间倒序、最多 8 条）。
    pub fn remember_workspace(&mut self, root: &Path, now_ms: i64) {
        let path = root.display().to_string();
        self.last_workspace_path = Some(path.clone());
        self.recent_workspaces.retain(|item| item.path != path);
        self.recent_workspaces.insert(
            0,
            RecentWorkspace {
                path,
                last_opened_at: now_ms,
            },
        );
        self.recent_workspaces.truncate(8);
    }

    /// 设置主题，非法标识被拒绝。
    pub fn set_theme(&mut self, theme: &str) -> Result<()> {
        if !THEME_IDS.contains(&theme) {
            return Err(MewseError::invalid_file_name(format!(
                "未知主题标识：{theme}"
            )));
        }
        self.theme = theme.to_string();
        Ok(())
    }

    /// 更新全局排版参数并钳位至安全范围。
    pub fn set_typography(&mut self, typography: Typography) {
        self.typography = typography.normalized();
    }

    /// 更新全局发布格式预设。
    pub fn set_publish_preset(&mut self, preset: PublishPreset) {
        self.publish_preset = preset.normalized();
    }

    /// 更新设定台窗口与视图偏好。
    pub fn set_studio_prefs(&mut self, prefs: StudioPrefs) {
        self.studio_prefs = prefs.normalized();
    }

    /// 更新手账右侧边栏与正文装饰偏好。
    pub fn set_journal_prefs(&mut self, prefs: JournalPrefs) {
        self.journal_prefs = prefs.normalized();
    }

    /// 更新写作辅助浮窗与页签偏好。
    pub fn set_assistant_prefs(&mut self, prefs: AssistantPrefs) {
        self.assistant_prefs = prefs.normalized();
    }

    /// 更新魔法小黑猫桌宠显隐与停靠位置偏好。
    pub fn set_mascot_prefs(&mut self, prefs: MascotPrefs) {
        self.mascot_prefs = prefs.normalized();
    }

    /// 更新「问问缪斯」三态窗口偏好。
    pub fn set_muse_prefs(&mut self, prefs: MusePrefs) {
        self.muse_prefs = prefs.normalized();
    }
}

/// 本机设备标识：`dev-` + 8 位十六进制。
pub fn new_device_id() -> String {
    let raw = uuid::Uuid::new_v4().simple().to_string();
    format!("dev-{}", &raw[..8])
}

/// 设备友好名（写入 `deviceLabel`，用于后续同步明细展示）。
pub fn default_device_label() -> String {
    let host = std::env::var("COMPUTERNAME")
        .or_else(|_| std::env::var("HOSTNAME"))
        .unwrap_or_else(|_| "Mewse".to_string());
    sanitize_title(&host).unwrap_or_else(|_| "Mewse".to_string())
}

fn backup_corrupt(path: &Path) {
    let stamp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let backup = path.with_file_name(format!("app_config.corrupt-{stamp}.json"));
    let _ = std::fs::copy(path, &backup);
}

/// 给定 `AppData` 根目录，返回配置文件路径。
pub fn config_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(CONFIG_FILE_NAME)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn fresh_config_has_stable_defaults() {
        let config = AppConfig::fresh("测试机");
        assert_eq!(config.schema_version, CONFIG_SCHEMA_VERSION);
        assert!(config.device_id.starts_with("dev-"));
        assert_eq!(config.device_id.len(), 12);
        assert_eq!(config.theme, "paper");
        assert!(config.typography.auto_indent);
    }

    #[test]
    fn save_then_load_roundtrip() {
        let dir = crate::test_support::tempdir();
        let path = config_path(dir.path());
        let mut config = AppConfig::fresh("测试机");
        config.set_theme("dark").unwrap();
        config.remember_workspace(Path::new("D:/Writing/MewseLibrary"), 1_795_180_800_000);
        config.save(&path).unwrap();

        let loaded = AppConfig::load(&path).unwrap().unwrap();
        assert_eq!(loaded, config);
        assert_eq!(loaded.recent_workspaces[0].path, "D:/Writing/MewseLibrary");
    }

    #[test]
    fn remember_workspace_deduplicates_and_caps() {
        let mut config = AppConfig::fresh("测试机");
        for i in 0..12 {
            config.remember_workspace(Path::new(&format!("D:/lib{i}")), i as i64);
        }
        config.remember_workspace(Path::new("D:/lib5"), 999);
        assert_eq!(config.recent_workspaces.len(), 8);
        assert_eq!(config.recent_workspaces[0].path, "D:/lib5");
        assert_eq!(
            config
                .recent_workspaces
                .iter()
                .filter(|w| w.path == "D:/lib5")
                .count(),
            1
        );
        assert_eq!(config.last_workspace_path.as_deref(), Some("D:/lib5"));
    }

    #[test]
    fn invalid_theme_is_rejected() {
        let mut config = AppConfig::fresh("测试机");
        assert!(config.set_theme("neon").is_err());
        assert_eq!(config.theme, "paper");
    }

    #[test]
    fn new_dark_themes_roundtrip_and_unknown_falls_back() {
        let dir = crate::test_support::tempdir();
        let path = config_path(dir.path());
        let mut config = AppConfig::fresh("测试机");
        for id in ["rain", "theater"] {
            config.set_theme(id).unwrap();
            config.save(&path).unwrap();
            let loaded = AppConfig::load(&path).unwrap().unwrap();
            assert_eq!(loaded.theme, id);
        }

        std::fs::write(
            &path,
            r#"{"deviceId":"dev-abc12345","deviceLabel":"旧机","theme":"unknown-v9"}"#.as_bytes(),
        )
        .unwrap();
        let loaded = AppConfig::load(&path).unwrap().unwrap();
        assert_eq!(loaded.theme, "paper");
    }

    #[test]
    fn corrupt_config_is_backed_up_and_recovers() {
        let dir = crate::test_support::tempdir();
        let path = config_path(dir.path());
        std::fs::write(&path, b"{ not json ").unwrap();
        let err = AppConfig::load(&path).unwrap_err();
        assert!(matches!(err, MewseError::CorruptionRecovered { .. }));

        let backups: Vec<_> = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains("corrupt"))
            .collect();
        assert_eq!(backups.len(), 1);

        let (config, created) = AppConfig::load_or_init(&path, "测试机").unwrap();
        assert!(created);
        assert_eq!(config.theme, "paper");
    }

    #[test]
    fn missing_optional_fields_fall_back_to_defaults() {
        let dir = crate::test_support::tempdir();
        let path = config_path(dir.path());
        std::fs::write(
            &path,
            r#"{"deviceId":"dev-abc12345","deviceLabel":"旧机"}"#.as_bytes(),
        )
        .unwrap();
        let config = AppConfig::load(&path).unwrap().unwrap();
        assert_eq!(config.schema_version, CONFIG_SCHEMA_VERSION);
        assert_eq!(config.theme, "paper");
        assert!(config.recent_workspaces.is_empty());
    }

    #[test]
    fn blank_config_file_is_treated_as_missing() {
        let dir = crate::test_support::tempdir();
        let path = config_path(dir.path());
        std::fs::write(&path, b"   \n").unwrap();
        assert!(AppConfig::load(&path).unwrap().is_none());
    }

    #[test]
    fn typography_normalized_allows_0_3_paragraph_gap_and_clamps_below() {
        let valid = Typography {
            paragraph_gap: 0.3,
            ..Typography::default()
        }
        .normalized();
        assert!((valid.paragraph_gap - 0.3).abs() < f32::EPSILON);

        let too_small = Typography {
            paragraph_gap: 0.1,
            ..Typography::default()
        }
        .normalized();
        assert!((too_small.paragraph_gap - 0.3).abs() < f32::EPSILON);
    }

    #[test]
    fn studio_prefs_default_and_clamp_legacy_config() {
        let dir = crate::test_support::tempdir();
        let path = config_path(dir.path());
        std::fs::write(
            &path,
            r#"{"deviceId":"dev-abc12345","deviceLabel":"旧机"}"#.as_bytes(),
        )
        .unwrap();
        let mut config = AppConfig::load(&path).unwrap().unwrap();
        assert_eq!(config.studio_prefs.mode, "docked");
        assert_eq!(config.studio_prefs.dock_side, "right");
        assert_eq!(config.studio_prefs.dock_width_pct, 50);
        assert!(config.studio_prefs.entity_highlight);

        config.set_studio_prefs(StudioPrefs {
            mode: "invalid".into(),
            dock_width_pct: 99,
            float_w: 100,
            float_h: 99999,
            ..StudioPrefs::default()
        });
        assert_eq!(config.studio_prefs.mode, "docked");
        assert_eq!(config.studio_prefs.dock_width_pct, 72);
        assert_eq!(config.studio_prefs.float_w, 540);
        assert_eq!(config.studio_prefs.float_h, 2160);
    }

    #[test]
    fn journal_prefs_default_and_clamp_legacy_config() {
        let dir = crate::test_support::tempdir();
        let path = config_path(dir.path());
        std::fs::write(
            &path,
            r#"{"deviceId":"dev-abc12345","deviceLabel":"旧机","journalPrefs":{"open":true,"width":400}}"#.as_bytes(),
        )
        .unwrap();
        let mut config = AppConfig::load(&path).unwrap().unwrap();
        assert!(config.journal_prefs.open);
        assert_eq!(config.journal_prefs.mode, "docked");
        assert_eq!(config.journal_prefs.dock_side, "right");
        assert_eq!(config.journal_prefs.dock_width_pct, 36);
        assert_eq!(config.journal_prefs.float_w, 480);
        assert_eq!(config.journal_prefs.active_tab, "annotations");
        assert!(config.journal_prefs.show_annotations);
        assert!(config.journal_prefs.show_foreshadows);

        config.set_journal_prefs(JournalPrefs {
            open: true,
            mode: "bad-mode".into(),
            dock_width_pct: 99,
            float_w: 100,
            float_h: 99999,
            active_tab: "bad-tab".into(),
            show_annotations: false,
            show_foreshadows: true,
            ..JournalPrefs::default()
        });
        assert!(config.journal_prefs.open);
        assert_eq!(config.journal_prefs.mode, "docked");
        assert_eq!(config.journal_prefs.dock_width_pct, 72);
        assert_eq!(config.journal_prefs.float_w, 360);
        assert_eq!(config.journal_prefs.float_h, 2160);
        assert_eq!(config.journal_prefs.active_tab, "annotations");
        assert!(!config.journal_prefs.show_annotations);
    }

    #[test]
    fn assistant_prefs_default_and_clamp_legacy_config() {
        let dir = crate::test_support::tempdir();
        let path = config_path(dir.path());
        std::fs::write(
            &path,
            r#"{"deviceId":"dev-abc12345","deviceLabel":"旧机"}"#.as_bytes(),
        )
        .unwrap();
        let mut config = AppConfig::load(&path).unwrap().unwrap();
        assert!(!config.assistant_prefs.open);
        assert_eq!(config.assistant_prefs.mode, "docked");
        assert_eq!(config.assistant_prefs.dock_side, "right");
        assert_eq!(config.assistant_prefs.dock_width_pct, 40);
        assert_eq!(config.assistant_prefs.float_w, 780);
        assert_eq!(config.assistant_prefs.active_tab, "pocket");
        assert_eq!(config.assistant_prefs.pocket_category, "all");
        assert_eq!(config.assistant_prefs.dict_category, "all");

        // 带旧版抽屉 width 字段的配置反序列化应平滑忽略并补齐默认停靠态与独立窗尺寸。
        let legacy_path = dir.path().join("legacy_drawer.json");
        std::fs::write(
            &legacy_path,
            r#"{"deviceId":"dev-abc12345","deviceLabel":"旧机","assistantPrefs":{"open":true,"width":420}}"#.as_bytes(),
        )
        .unwrap();
        let legacy_config = AppConfig::load(&legacy_path).unwrap().unwrap();
        assert!(legacy_config.assistant_prefs.open);
        assert_eq!(legacy_config.assistant_prefs.mode, "docked");
        assert_eq!(legacy_config.assistant_prefs.dock_width_pct, 40);

        config.set_assistant_prefs(AssistantPrefs {
            open: true,
            mode: "invalid".into(),
            dock_width_pct: 10,
            float_w: 100,
            active_tab: "bad-tab".into(),
            pocket_category: "bad-cat".into(),
            dict_category: " ".into(),
            ..AssistantPrefs::default()
        });
        assert!(config.assistant_prefs.open);
        assert_eq!(config.assistant_prefs.mode, "docked");
        assert_eq!(config.assistant_prefs.dock_width_pct, 28);
        assert_eq!(config.assistant_prefs.float_w, 420);
        assert_eq!(config.assistant_prefs.active_tab, "pocket");
        assert_eq!(config.assistant_prefs.pocket_category, "all");
        assert_eq!(config.assistant_prefs.dict_category, "all");

        config.set_assistant_prefs(AssistantPrefs {
            active_tab: "semantic".into(),
            dock_width_pct: 99,
            float_w: 5000,
            ..config.assistant_prefs.clone()
        });
        assert_eq!(config.assistant_prefs.dock_width_pct, 72);
        assert_eq!(config.assistant_prefs.float_w, 3840);
        assert_eq!(config.assistant_prefs.active_tab, "semantic");
    }

    #[test]
    fn mascot_and_muse_prefs_default_and_clamp_legacy_config() {
        let dir = crate::test_support::tempdir();
        let path = config_path(dir.path());
        std::fs::write(
            &path,
            r#"{"deviceId":"dev-abc12345","deviceLabel":"旧机"}"#.as_bytes(),
        )
        .unwrap();
        let mut config = AppConfig::load(&path).unwrap().unwrap();
        assert!(config.mascot_prefs.visible);
        assert_eq!(config.mascot_prefs.edge, "right");
        assert!((config.mascot_prefs.offset_y_ratio - 0.86).abs() < 1e-5);
        assert!(!config.muse_prefs.open);
        assert_eq!(config.muse_prefs.mode, "docked");
        assert_eq!(config.muse_prefs.dock_side, "right");
        assert_eq!(config.muse_prefs.dock_width_pct, 36);
        assert_eq!(config.muse_prefs.float_w, 440);
        assert_eq!(config.muse_prefs.float_h, 620);

        config.set_mascot_prefs(MascotPrefs {
            visible: false,
            edge: "top".into(),
            offset_y_ratio: f32::NAN,
        });
        assert!(!config.mascot_prefs.visible);
        assert_eq!(config.mascot_prefs.edge, "right");
        assert!((config.mascot_prefs.offset_y_ratio - 0.86).abs() < 1e-5);

        config.set_mascot_prefs(MascotPrefs {
            visible: true,
            edge: "left".into(),
            offset_y_ratio: 1.5,
        });
        assert_eq!(config.mascot_prefs.edge, "left");
        assert!((config.mascot_prefs.offset_y_ratio - 0.94).abs() < 1e-5);

        config.set_mascot_prefs(MascotPrefs {
            visible: true,
            edge: "left".into(),
            offset_y_ratio: 0.001,
        });
        assert!((config.mascot_prefs.offset_y_ratio - 0.06).abs() < 1e-5);

        config.set_muse_prefs(MusePrefs {
            open: true,
            mode: "invalid".into(),
            last_non_full_mode: "fullscreen".into(),
            dock_side: "bottom".into(),
            dock_width_pct: 95,
            float_w: 120,
            float_h: 9999,
            ..MusePrefs::default()
        });
        assert!(config.muse_prefs.open);
        assert_eq!(config.muse_prefs.mode, "docked");
        assert_eq!(config.muse_prefs.last_non_full_mode, "docked");
        assert_eq!(config.muse_prefs.dock_side, "right");
        assert_eq!(config.muse_prefs.dock_width_pct, 72);
        assert_eq!(config.muse_prefs.float_w, 340);
        assert_eq!(config.muse_prefs.float_h, 2160);
    }
}
