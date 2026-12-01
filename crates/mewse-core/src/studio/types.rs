//! V2 阶段一「设定台（Studio）」强类型数据模型（与前端 `src/types/ipc.ts` 1:1 对齐）。

use std::collections::BTreeMap;

use serde::{Deserialize, Serialize};

/// 设定台持久化 Schema 版本。
pub const STUDIO_SCHEMA_VERSION: u32 = 1;

fn default_schema_version() -> u32 {
    STUDIO_SCHEMA_VERSION
}

fn default_graph_scale() -> f64 {
    1.0
}

/// 世界书分类。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldCategory {
    pub id: String,
    pub name: String,
}

/// 世界书词条。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldEntry {
    pub id: String,
    pub category_id: String,
    pub name: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub tags: Vec<String>,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub updated_at: i64,
}

/// 删除非空分类时的处理策略。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(tag = "mode", rename_all = "snake_case")]
pub enum DeleteCategoryStrategy {
    /// 将该分类下所有词条迁移至目标分类后再删除分类。
    #[serde(rename_all = "camelCase")]
    Migrate { target_category_id: String },
    /// 连同该分类下所有词条一并直接删除（不进 180 天回收站）。
    PurgeEntries,
}

/// 人物自选键值属性项。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterAttr {
    pub key: String,
    pub value: String,
}

/// 人物卡档案（纯文字轻量档案，不含头像）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterItem {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub aliases: Vec<String>,
    #[serde(default)]
    pub roles: Vec<String>,
    #[serde(default)]
    pub summary: String,
    #[serde(default)]
    pub attrs: Vec<CharacterAttr>,
    #[serde(default)]
    pub notes: String,
    #[serde(default)]
    pub updated_at: i64,
}

/// 关系网画布中单个节点的位置与入图状态。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphNodeState {
    #[serde(default)]
    pub in_graph: bool,
    #[serde(default)]
    pub x: f64,
    #[serde(default)]
    pub y: f64,
}

/// 人物关系连线（单向或双向）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterEdge {
    pub id: String,
    pub from: String,
    pub to: String,
    pub label: String,
    #[serde(default)]
    pub bidirectional: bool,
    #[serde(default)]
    pub note: String,
}

/// 关系网画布视图变换（缩放与平移）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GraphViewState {
    #[serde(default = "default_graph_scale")]
    pub scale: f64,
    #[serde(default)]
    pub tx: f64,
    #[serde(default)]
    pub ty: f64,
}

impl Default for GraphViewState {
    fn default() -> Self {
        Self {
            scale: 1.0,
            tx: 30.0,
            ty: 20.0,
        }
    }
}

/// 人物关系网完整持久态（对应 `characters/graph.json`）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CharacterGraph {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    #[serde(default)]
    pub view: GraphViewState,
    #[serde(default)]
    pub nodes: BTreeMap<String, GraphNodeState>,
    #[serde(default)]
    pub edges: Vec<CharacterEdge>,
}

impl Default for CharacterGraph {
    fn default() -> Self {
        Self {
            schema_version: STUDIO_SCHEMA_VERSION,
            view: GraphViewState::default(),
            nodes: BTreeMap::new(),
            edges: Vec::new(),
        }
    }
}

/// 自由剧情节点（阶段大纲）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlotBeat {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub done: bool,
}

/// 时间轴事件节点。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineEvent {
    pub id: String,
    pub time: String,
    pub title: String,
    #[serde(default)]
    pub desc: String,
}

/// 单条独立时间轴。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TimelineTrack {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub events: Vec<TimelineEvent>,
}

/// 多时间轴集合。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlotTimelines {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub active_track_id: String,
    #[serde(default)]
    pub tracks: Vec<TimelineTrack>,
}

impl Default for PlotTimelines {
    fn default() -> Self {
        Self {
            schema_version: STUDIO_SCHEMA_VERSION,
            active_track_id: "tl-main".to_string(),
            tracks: default_timeline_tracks(),
        }
    }
}

/// 世界书完整快照。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioWorld {
    pub categories: Vec<WorldCategory>,
    pub entries: Vec<WorldEntry>,
}

/// 人物卡与关系网完整快照。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioCharacters {
    pub items: Vec<CharacterItem>,
    pub graph: CharacterGraph,
}

/// 大纲与时间线完整快照。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioPlot {
    pub master_outline: String,
    pub beats: Vec<PlotBeat>,
    pub timelines: PlotTimelines,
}

/// 单部作品设定台全量数据。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioData {
    #[serde(default = "default_schema_version")]
    pub schema_version: u32,
    pub world: StudioWorld,
    pub characters: StudioCharacters,
    pub plot: StudioPlot,
}

impl Default for StudioData {
    fn default() -> Self {
        Self {
            schema_version: STUDIO_SCHEMA_VERSION,
            world: StudioWorld {
                categories: default_world_categories(),
                entries: Vec::new(),
            },
            characters: StudioCharacters {
                items: Vec::new(),
                graph: CharacterGraph::default(),
            },
            plot: StudioPlot {
                master_outline: String::new(),
                beats: Vec::new(),
                timelines: PlotTimelines::default(),
            },
        }
    }
}

/// 单次写盘或删除操作的结果：携带同步所需的相对路径与最新完整快照。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StudioMutationOutcome {
    pub changed_rel_paths: Vec<String>,
    pub deleted_rel_paths: Vec<String>,
    pub data: StudioData,
}

/// 默认内置世界书基础分类（开箱即用：地点、设定与规则、物品）。
pub fn default_world_categories() -> Vec<WorldCategory> {
    vec![
        WorldCategory {
            id: "cat-place".to_string(),
            name: "地点".to_string(),
        },
        WorldCategory {
            id: "cat-rule".to_string(),
            name: "设定与规则".to_string(),
        },
        WorldCategory {
            id: "cat-item".to_string(),
            name: "物品".to_string(),
        },
    ]
}

/// 默认主时间轴。
pub fn default_timeline_tracks() -> Vec<TimelineTrack> {
    vec![TimelineTrack {
        id: "tl-main".to_string(),
        name: "主线时间轴".to_string(),
        events: Vec::new(),
    }]
}
