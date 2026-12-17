//! 可调参的词库过滤与检索打分配置模块（v2：含古风防误杀与灵感多样性配置）。

use std::collections::HashSet;
use std::fs;
use std::path::Path;

use anyhow::{Context, Result};
use clap::Args;
use serde::{Deserialize, Serialize};

/// 完整过滤、文本清洗与检索排序配置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct FilterConfig {
    /// 配置方案名称（用于生成索引文件名和对比报告标识）。
    pub name: String,
    /// L1：成语库（idiom.json）过滤开关与参数。
    pub idiom: IdiomFilterConfig,
    /// L2：词语库（ci.json）形态与噪音过滤开关与参数。
    pub ci_rules: CiRulesConfig,
    /// L3：现代汉语词频与词性对齐（jieba dict.txt）开关与参数。
    pub jieba_align: JiebaAlignConfig,
    /// L3+：古风/文学描写词捞回轨道配置（防止新闻语料误杀古典意象词）。
    pub literary_rescue: LiteraryRescueConfig,
    /// L4：向量编码前释义净化开关与参数。
    pub text_clean: TextCleanConfig,
    /// 检索期打分、路由与多样性重排参数（无需重建索引即可动态调整）。
    pub ranking: RankingConfig,
}

impl Default for FilterConfig {
    fn default() -> Self {
        Self {
            name: "filtered_standard".to_string(),
            idiom: IdiomFilterConfig::default(),
            ci_rules: CiRulesConfig::default(),
            jieba_align: JiebaAlignConfig::default(),
            literary_rescue: LiteraryRescueConfig::default(),
            text_clean: TextCleanConfig::default(),
            ranking: RankingConfig::default(),
        }
    }
}

/// L1：成语库过滤配置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct IdiomFilterConfig {
    /// 是否启用成语库。
    pub enabled: bool,
    /// 最短字数（按 Unicode 标量值计）。
    pub min_len: usize,
    /// 最长字数。
    pub max_len: usize,
    /// 是否剔除仅指向其他词条的跳转释义（如“见‘某某’”“同‘某某’”）。
    pub drop_redirect: bool,
    /// 是否剔除带“同‘某某’/亦作/犹言”的异体分身成语。
    pub drop_variant: bool,
    /// 释义最短有效字符数。
    pub min_desc_len: usize,
    /// 未在 jieba 出现的冷僻成语保底词频。
    pub unseen_freq: u64,
}

impl Default for IdiomFilterConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            min_len: 2,
            max_len: 8,
            drop_redirect: true,
            drop_variant: true,
            min_desc_len: 4,
            unseen_freq: 5,
        }
    }
}

/// L2：词语库形态与百科噪音过滤配置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct CiRulesConfig {
    /// 是否启用词语库（ci.json）。
    pub enabled: bool,
    /// 最短词长。
    pub min_len: usize,
    /// 最长词长。
    pub max_len: usize,
    /// 是否只保留纯常见汉字（\u{4E00}..\u{9FFF}）。
    pub cjk_only: bool,
    /// 是否剔除空壳跳转释义。
    pub drop_redirect: bool,
    /// 释义最短有效字符数。
    pub min_desc_len: usize,
    /// 是否剔除古代地名/官职/动植物/人名等百科专名。
    pub drop_encyclopedia: bool,
    /// 百科专名关键词模式。
    pub encyclopedia_patterns: Vec<String>,
}

impl Default for CiRulesConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            min_len: 2,
            max_len: 4,
            cjk_only: true,
            drop_redirect: true,
            min_desc_len: 4,
            drop_encyclopedia: true,
            encyclopedia_patterns: default_encyclopedia_patterns(),
        }
    }
}

fn default_encyclopedia_patterns() -> Vec<String> {
    [
        "古县名", "古地名", "古国名", "古官名", "古水名", "古山名",
        "古州名", "古郡名", "古民族", "复姓", "星名", "植物名",
        "动物名", "鸟名", "鱼名", "虫名", "草名", "木名", "药名", "书名",
        "人名", "姓氏", "朝代名", "国名", "县名", "州名", "郡名", "省名",
        "河名", "江名", "湖名", "山名", "水名", "地名", "官名", "族名",
        "乐曲名", "词牌名", "曲牌名",
    ]
    .into_iter()
    .map(String::from)
    .collect()
}

/// L3：jieba 现代词频与词性对齐过滤配置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct JiebaAlignConfig {
    /// 是否启用 jieba 词频/词性过滤。
    pub enabled: bool,
    /// 是否要求词条必须出现在 jieba 现代语料词表中。
    pub require_in_jieba: bool,
    /// 排除的词性集合（移除了 nr/nrfg/nrt/nz，避免误杀萧瑟/云鬓/皓齿/韶华等古风词）。
    pub excluded_pos: Vec<String>,
    /// 非名词（动词/形容词/副词/习语等）最低词频门槛。
    pub min_freq_default: u64,
    /// 普通名词（pos == "n"）最低词频门槛。
    pub min_freq_noun: u64,
    /// 词语库最大保留数量（按词频降序或原始顺序截断）。
    pub max_ci_count: Option<usize>,
}

impl Default for JiebaAlignConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            require_in_jieba: true,
            excluded_pos: ["ns", "nt", "t", "m", "q", "u", "p", "c", "e", "y"]
                .into_iter()
                .map(String::from)
                .collect(),
            min_freq_default: 5,
            min_freq_noun: 50,
            max_ci_count: Some(30000),
        }
    }
}

/// L3+：古风与文学描写词捞回配置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct LiteraryRescueConfig {
    /// 是否启用古风/文学描写词捞回轨道。
    pub enabled: bool,
    /// 从 jieba 高频词统计的常用汉字表规模上限。
    pub common_char_top_n: usize,
    /// 是否要求词语的每个字都在现代常用汉字表内（过滤生僻怪字）。
    pub require_common_chars: bool,
    /// 描写/意象类释义触发关键词。
    pub rescue_markers: Vec<String>,
    /// 捞回词条数量上限（防止过度膨胀）。
    pub max_rescued: Option<usize>,
}

impl Default for LiteraryRescueConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            common_char_top_n: 3500,
            require_common_chars: true,
            rescue_markers: default_rescue_markers(),
            max_rescued: Some(12000),
        }
    }
}

fn default_rescue_markers() -> Vec<String> {
    [
        "形容", "比喻", "的样子", "之貌", "神情", "容貌", "姿态", "神态",
        "气氛", "景象", "景色", "光彩", "光辉", "月光", "月色", "微风",
        "清风", "细雨", "寒霜", "冰雪", "凄凉", "悲伤", "忧愁", "哀伤",
        "温柔", "美好", "美丽", "娇艳", "优雅", "清幽", "寂静", "安静",
        "寒冷", "苍茫", "明亮", "洁白", "纤细", "轻盈", "徘徊", "思念",
        "眷恋", "飘荡", "闪烁", "耀眼", "声音", "气息", "眉目", "发髻",
        "纤手",
    ]
    .into_iter()
    .map(String::from)
    .collect()
}

/// L4：编码文本净化配置。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct TextCleanConfig {
    /// 是否剥离《…》书名号古文引证与出处前缀。
    pub strip_citations: bool,
    /// 是否剥离成语释义前的单字训诂前缀（如“尽极好；态仪态；妍美丽。”）。
    pub strip_gloss_prefix: bool,
    /// 多义词最多保留前几个显式编号义项。
    pub max_senses: usize,
    /// 编码文本最大字符数。
    pub max_encode_chars: usize,
    /// 编码文本是否包含词头本身。
    pub include_word_in_encode: bool,
}

impl Default for TextCleanConfig {
    fn default() -> Self {
        Self {
            strip_citations: true,
            strip_gloss_prefix: true,
            max_senses: 2,
            max_encode_chars: 140,
            include_word_in_encode: true,
        }
    }
}

/// 运行期检索打分与多样性重排参数（支持免重编索引动态覆盖）。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct RankingConfig {
    /// 查询时是否前置 BGE 官方检索指令前缀。
    pub use_query_prefix: bool,
    /// 词面/释义 2-gram 重叠加权系数。
    pub hybrid_lexical_weight: f32,
    /// 现代词频对数偏置系数。
    pub freq_boost_weight: f32,
    /// 输入命中库内词条时，是否自动用该词核心释义扩展检索（「以词联想」）。
    pub word_lookup_expand: bool,
    /// 「以词联想」时是否排除输入词本身。
    pub exclude_self: bool,
    /// 是否启用 MMR + 共享字多样性重排。
    pub diversity_enabled: bool,
    /// 触发共享字去重惩罚的最小共享汉字数。
    pub max_shared_chars: usize,
    /// 共享字过多时的惩罚扣分值。
    pub char_overlap_penalty: f32,
    /// MMR 相关性与多样性平衡系数（1.0 表示仅按得分，越小越强调向量差异）。
    pub mmr_lambda: f32,
    /// 语义相似度最低门槛（低于此分数不返回）。
    pub min_vec_score: f32,
}

impl Default for RankingConfig {
    fn default() -> Self {
        Self {
            use_query_prefix: false,
            hybrid_lexical_weight: 0.08,
            freq_boost_weight: 0.02,
            word_lookup_expand: true,
            exclude_self: true,
            diversity_enabled: true,
            max_shared_chars: 2,
            char_overlap_penalty: 0.18,
            mmr_lambda: 0.78,
            min_vec_score: 0.0,
        }
    }
}

/// CLI 命令行对配置文件的可选临时覆盖参数。
#[derive(Debug, Clone, Default, Args)]
pub struct FilterOverrides {
    /// 覆盖配置名（影响输出索引文件名）。
    #[arg(long)]
    pub name: Option<String>,
    /// 关闭成语库。
    #[arg(long)]
    pub no_idiom: bool,
    /// 关闭词语库。
    #[arg(long)]
    pub no_ci: bool,
    /// 关闭 jieba 词频与词性对齐过滤。
    #[arg(long)]
    pub no_jieba: bool,
    /// 关闭百科专名（古地名/官职/动植物）过滤。
    #[arg(long)]
    pub no_encyclopedia: bool,
    /// 关闭异体成语剔除。
    #[arg(long)]
    pub no_variant_drop: bool,
    /// 关闭古风描写词捞回。
    #[arg(long)]
    pub no_literary_rescue: bool,
    /// 关闭单字训诂前缀剥离。
    #[arg(long)]
    pub no_gloss_strip: bool,
    /// 覆盖非名词最低词频。
    #[arg(long)]
    pub min_freq_default: Option<u64>,
    /// 覆盖普通名词最低词频。
    #[arg(long)]
    pub min_freq_noun: Option<u64>,
    /// 覆盖词语最大保留数量。
    #[arg(long)]
    pub max_ci: Option<usize>,
    /// 关闭古文引证剥离。
    #[arg(long)]
    pub no_strip_citations: bool,
    /// 编码文本中不包含词头本身。
    #[arg(long)]
    pub no_word_in_encode: bool,
    /// 启用/关闭 BGE 官方查询前缀。
    #[arg(long)]
    pub prefix: Option<bool>,
    /// 覆盖混合词面 2-gram 权重。
    #[arg(long)]
    pub lexical: Option<f32>,
    /// 覆盖词频偏置权重。
    #[arg(long)]
    pub freq_boost: Option<f32>,
    /// 关闭「以词联想」扩展。
    #[arg(long)]
    pub no_expand: bool,
    /// 关闭 MMR 多样性去重重排。
    #[arg(long)]
    pub no_diversity: bool,
    /// 覆盖语义分数最低门槛。
    #[arg(long)]
    pub min_score: Option<f32>,
}

impl FilterConfig {
    /// 从 JSON 文件读取配置。
    pub fn from_file(path: &Path) -> Result<Self> {
        let raw = fs::read_to_string(path)
            .with_context(|| format!("读取配置文件失败: {}", path.display()))?;
        let cfg: Self = serde_json::from_str(&raw)
            .with_context(|| format!("解析配置 JSON 失败: {}", path.display()))?;
        Ok(cfg)
    }

    /// 应用 CLI 临时覆盖。
    pub fn apply_overrides(&mut self, ov: &FilterOverrides) {
        if let Some(name) = &ov.name {
            self.name = name.clone();
        }
        if ov.no_idiom {
            self.idiom.enabled = false;
        }
        if ov.no_ci {
            self.ci_rules.enabled = false;
        }
        if ov.no_jieba {
            self.jieba_align.enabled = false;
        }
        if ov.no_encyclopedia {
            self.ci_rules.drop_encyclopedia = false;
        }
        if ov.no_variant_drop {
            self.idiom.drop_variant = false;
        }
        if ov.no_literary_rescue {
            self.literary_rescue.enabled = false;
        }
        if ov.no_gloss_strip {
            self.text_clean.strip_gloss_prefix = false;
        }
        if let Some(v) = ov.min_freq_default {
            self.jieba_align.min_freq_default = v;
        }
        if let Some(v) = ov.min_freq_noun {
            self.jieba_align.min_freq_noun = v;
        }
        if let Some(v) = ov.max_ci {
            self.jieba_align.max_ci_count = Some(v);
        }
        if ov.no_strip_citations {
            self.text_clean.strip_citations = false;
        }
        if ov.no_word_in_encode {
            self.text_clean.include_word_in_encode = false;
        }
        if let Some(v) = ov.prefix {
            self.ranking.use_query_prefix = v;
        }
        if let Some(v) = ov.lexical {
            self.ranking.hybrid_lexical_weight = v;
        }
        if let Some(v) = ov.freq_boost {
            self.ranking.freq_boost_weight = v;
        }
        if ov.no_expand {
            self.ranking.word_lookup_expand = false;
        }
        if ov.no_diversity {
            self.ranking.diversity_enabled = false;
        }
        if let Some(v) = ov.min_score {
            self.ranking.min_vec_score = v;
        }
    }

    /// 返回排除词性集合，便于 O(1) 查询。
    pub fn excluded_pos_set(&self) -> HashSet<&str> {
        self.jieba_align
            .excluded_pos
            .iter()
            .map(|s| s.as_str())
            .collect()
    }
}
