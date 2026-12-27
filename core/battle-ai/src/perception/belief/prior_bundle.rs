//! 动态先验包 `prior_bundle/v2`（ADR-141；v2 增量见 ADR-531 P1）。
//!
//! 定位：把「谁在用、怎么配、首发什么」这类**随赛季/段位变化的环境知识**从代码与
//! 权重里拆出来，做成带版本、可校验、可热替换的数据产物。模型权重只保留不随环境
//! 变化的推理结构；先验表按小时~天级刷新，不需要重训。
//!
//! 当前实际实现效果：
//! - 查询顺序 = 全局 → 属性组合 → 同族 → 物种，逐级按样本量收缩；
//! - **粗层缺失某技能时不视为 0**（粗层会被 top-K 截断，缺失不代表没用过），
//!   只有该层确有记录时才参与收缩——避免新流行技能被上层稀疏表误罚；
//! - 组建先验在物种样本不足时按 `alpha = n/(n+k)` 与上层混合（不是硬切换）；
//! - 包体本身不含任何 IO；加载/热替换见 [`super::prior_store`]。
//! - **v2 增量（ADR-531 P1，公开先验数据层）**：物种级 / 聚合层新增性格分布
//!   （`natures`）、个体加点组合 Top-K（`iv_patterns`）与逐维边际（`iv_stat_share`）、
//!   共鸣分布（`resonance`）；队伍模板新增形态级 `composition_key`、首发分布
//!   （`leads`）、阵容共鸣分布（`resonances`）与阵容内单宠条件配置（`members`）。
//!   v1 包仍可解析（新字段按空/0 缺省，见 [`is_supported_schema_version`]）。
//!   **只做分布先验，不点值断言、不覆盖观测**（ADR-531 D1/D2）。
//! - **v2 低支持收缩（ADR-531 P2.1）**：性格 / 个体 / 模板成员组建在样本量低于
//!   `min_species_samples` 时按 `alpha = n/(n+k)` 向父层（成员→物种→全局→域均匀）
//!   收缩；达到阈值才直采自身分布。原始访问器（`nature_prior_for` / `iv_patterns_for` /
//!   `builds_for`）保持原语义不变，消费侧走 `smoothed_*` 方法。

use std::collections::{BTreeMap, HashMap, HashSet};

use serde::{Deserialize, Serialize};

use damage_core::cultivation::RAW_IV_VALUES;
use damage_core::nature_modifier_by_bare_name;
use damage_core::NATURE_BARE_TABLE;

use super::build_prior_db::{BuildPriorDB, BuildPriorEntry};

/// 先验包契约版本（升版见 ADR-531 P1；新增字段均为 additive）。
pub const SCHEMA_VERSION: &str = "prior_bundle/v2";
/// v1 契约（兼容读取：缺 v2 新字段，按空/0 缺省）。
pub const SCHEMA_VERSION_V1: &str = "prior_bundle/v1";
/// 支持的契约版本（v1 向后兼容读取；写出一律由导出器写 [`SCHEMA_VERSION`]）。
pub fn is_supported_schema_version(version: &str) -> bool {
    version == SCHEMA_VERSION || version == SCHEMA_VERSION_V1
}
/// 收缩系数：新物种达到该样本量时，自身经验与上层先验约各占一半。
pub const DEFAULT_SHRINKAGE_K: f64 = 20.0;
/// 物种自身样本达到该值后不再向上回退（组建先验的硬阈值参考）。
pub const DEFAULT_MIN_SPECIES_SAMPLES: u32 = 30;
/// 单条组建技能数上限（防御脏数据；正常为 4）。
pub const MAX_BUILD_SKILLS: usize = 8;
/// 个体加点六维属性键顺序（与 `damage_core::stat_reverse::STAT_ORDER` / 引擎一致）。
pub const IV_STAT_KEYS: [&str; 6] = [
    "hp",
    "attack",
    "magic_attack",
    "defense",
    "magic_defense",
    "speed",
];
/// 单只非零个体维数上限（游戏规则：最多 3 项加满）。
pub const MAX_NONZERO_IVS: usize = 3;
const SHARE_EPS: f64 = 1e-6;

/// 先验层级（从粗到细）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PriorLevel {
    Global,
    TypeCombo,
    Family,
    Species,
}

impl PriorLevel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Global => "global",
            Self::TypeCombo => "type_combo",
            Self::Family => "family",
            Self::Species => "species",
        }
    }
}

/// 一次先验查询的结果（值 + 生效层级 + 该层样本量，便于观测回退率）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
pub struct PriorEstimate {
    pub value: f64,
    pub level: PriorLevel,
    pub samples: u32,
}

/// 一条组建先验（技能组 + 占比）。
///
/// `skills` 顺序 = 技能栏号位顺序（index 0..3 对应槽位；导出器保留源顺序，不排序）；
/// 运行时按同一号位 pin 已揭示技能，同集合不同号位视为不同组建。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct BuildPriorSpec {
    #[serde(default)]
    pub skills: Vec<String>,
    #[serde(default)]
    pub share: f64,
}

/// 一条个体加点先验（六维原始个体值 + 占比；ADR-531 P1）。
///
/// `ivs` 顺序固定 = [`IV_STAT_KEYS`]（hp / attack / magic_attack / defense /
/// magic_defense / speed，与引擎 `STAT_ORDER` 一致）；取值域 = [`RAW_IV_VALUES`]
/// `[0, 7, 8, 9, 10]`（原始档，×6 = 满星公式个体），单只最多 3 维非零。
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
pub struct IvPatternPrior {
    #[serde(default)]
    pub ivs: Vec<i32>,
    #[serde(default)]
    pub share: f64,
}

/// v2 个体加点收缩结果（ADR-531 P2.1）。
///
/// `patterns` 为已合并、按六维个体值排序的有效模式权重，`uniform_mass` 为 Top-K 截断 /
/// 低支持回退到合法域均匀采样的质量；两者之和为 1（允许浮点微小误差）。
#[derive(Debug, Clone, Default, PartialEq)]
pub struct SmoothedIvPrior {
    pub patterns: Vec<IvPatternPrior>,
    pub uniform_mass: f64,
}

/// 聚合层先验（全局 / 属性组合 / 同族共用）。
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct AggregatePrior {
    /// 该层样本量（对局/观测条数）。
    #[serde(default)]
    pub n: u32,
    /// 该层覆盖的物种数（usage 回退时分母；全局层 = 图鉴物种总数）。
    #[serde(default)]
    pub members: u32,
    /// 该层使用率之和（回退时按 members 取均值）。
    #[serde(default)]
    pub usage_share: f64,
    /// P(skill | 层)：使用率边缘。
    #[serde(default)]
    pub skill_share: HashMap<String, f64>,
    /// 该层常见组建（Top-K）。
    #[serde(default)]
    pub builds: Vec<BuildPriorSpec>,
    /// 共鸣魔法分布（v2：物种 / 聚合层均可有；全局层沿用）。
    #[serde(default)]
    pub resonance: HashMap<String, f64>,
    /// 性格分布（裸 30 性格名 → 占比；v2 新增）。
    #[serde(default)]
    pub natures: HashMap<String, f64>,
    /// 个体加点组合 Top-K（v2 新增）。
    #[serde(default)]
    pub iv_patterns: Vec<IvPatternPrior>,
    /// 逐维个体值边际：属性 key → (原始个体值字符串 → 占比)（v2 新增）。
    #[serde(default)]
    pub iv_stat_share: HashMap<String, HashMap<String, f64>>,
}

/// 物种级先验。
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct SpeciesPrior {
    #[serde(default)]
    pub form_uid: Option<String>,
    /// 进化链/家族键（与 `pet_forms.family_id` 对齐，字符串化以便跨库稳定）。
    #[serde(default)]
    pub family_id: Option<String>,
    /// 属性组合，主属性在前（用于属性组合层回退）。
    #[serde(default)]
    pub types: Vec<String>,
    #[serde(default)]
    pub pokedex_no: Option<u32>,
    /// 该物种的观测样本量。
    #[serde(default)]
    pub n: u32,
    /// 真实选用次数（缺省回落到 n）。
    #[serde(default)]
    pub pick_count: u32,
    /// 使用率（赛季 × 段位内归一）。
    #[serde(default)]
    pub usage_share: f64,
    /// 首发出场率。
    #[serde(default)]
    pub lead_share: f64,
    /// P(skill | species)。
    #[serde(default)]
    pub skill_share: HashMap<String, f64>,
    /// Top-K 组建。
    #[serde(default)]
    pub builds: Vec<BuildPriorSpec>,
    /// 血脉分布。
    #[serde(default)]
    pub bloodlines: HashMap<String, f64>,
    /// 天分（个体加成类别）分布（类别名 → 占比；v2 使用率先验表带，缺失为空）。
    #[serde(default)]
    pub talents: HashMap<String, f64>,
    /// 性格分布（裸 30 性格名 → 占比；v2 新增）。
    #[serde(default)]
    pub natures: HashMap<String, f64>,
    /// 个体加点组合 Top-K（v2 新增）。
    #[serde(default)]
    pub iv_patterns: Vec<IvPatternPrior>,
    /// 逐维个体值边际（v2 新增）。
    #[serde(default)]
    pub iv_stat_share: HashMap<String, HashMap<String, f64>>,
    /// 共鸣魔法分布（该物种所在队伍的共鸣分布；v2 新增）。
    #[serde(default)]
    pub resonance: HashMap<String, f64>,
}

/// 队伍层先验（共现 + 成套阵容）。
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct TeamPrior {
    #[serde(default)]
    pub cooccurrence: Vec<CooccurrenceEdge>,
    #[serde(default)]
    pub templates: Vec<TeamTemplate>,
}

impl TeamPrior {
    /// 按形态级组成键（ADR-251：6 个权威 form_uid 排序 `-` 连接）查队伍模板。
    pub fn template_for_composition(&self, composition_key: &str) -> Option<&TeamTemplate> {
        if composition_key.trim().is_empty() {
            return None;
        }
        self.templates
            .iter()
            .find(|t| t.composition_key.as_deref() == Some(composition_key))
    }

    /// 按物种名集合（顺序无关）查队伍模板（无 `composition_key` 的旧包/记录回退）。
    pub fn template_for_species(&self, species: &[String]) -> Option<&TeamTemplate> {
        let mut want: Vec<String> = species
            .iter()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .collect();
        want.sort();
        want.dedup();
        if want.is_empty() {
            return None;
        }
        self.templates.iter().find(|t| {
            let mut have: Vec<String> = t
                .species
                .iter()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            have.sort();
            have.dedup();
            have == want
        })
    }
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct CooccurrenceEdge {
    #[serde(default)]
    pub a: String,
    #[serde(default)]
    pub b: String,
    #[serde(default)]
    pub n: u32,
    /// 共现提升度（同队概率 / 独立概率），>1 表示互相偏爱。
    #[serde(default)]
    pub lift: f64,
}

/// 队伍模板内单个物种的条件先验（「这个精灵在这套阵容里通常怎么配」；ADR-531 P1）。
#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct TeamMemberPrior {
    /// 该模板内该物种的观测样本量（技能分布样本数；与 `Agg.n` 同口径）。
    #[serde(default)]
    pub n: u32,
    /// 性格分布（裸 30 性格名 → 占比）。
    #[serde(default)]
    pub natures: HashMap<String, f64>,
    /// 个体加点组合 Top-K。
    #[serde(default)]
    pub iv_patterns: Vec<IvPatternPrior>,
    /// 逐维个体值边际。
    #[serde(default)]
    pub iv_stat_share: HashMap<String, HashMap<String, f64>>,
    /// P(skill | 该阵容内该物种)。
    #[serde(default)]
    pub skill_share: HashMap<String, f64>,
    /// Top-K 有序组建（技能栏号位顺序不排序）。
    #[serde(default)]
    pub builds: Vec<BuildPriorSpec>,
    /// 该物种在该阵容中的共鸣分布（与物种级 `resonance` 同口径；导出器 v2 写入）。
    #[serde(default)]
    pub resonance: HashMap<String, f64>,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct TeamTemplate {
    #[serde(default)]
    pub species: Vec<String>,
    /// 该阵容最常见的共鸣魔法（兼容 v1 单值字段；由 `resonances` 最高占比回填）。
    #[serde(default)]
    pub resonance: Option<String>,
    #[serde(default)]
    pub share: f64,
    #[serde(default)]
    pub n: u32,
    /// 形态级组成键（ADR-251：6 个权威 `form_uid` 排序 `-` 连接；缺 meta = None）。
    #[serde(default)]
    pub composition_key: Option<String>,
    /// 阵容共鸣魔法分布（v2 新增）。
    #[serde(default)]
    pub resonances: HashMap<String, f64>,
    /// 阵容首发分布（物种名 → 占比；v2 新增，开局剧本先验）。
    #[serde(default)]
    pub leads: HashMap<String, f64>,
    /// 阵容内各物种条件先验（物种名 → 配置分布；v2 新增）。
    #[serde(default)]
    pub members: HashMap<String, TeamMemberPrior>,
}

impl TeamTemplate {
    /// 该模板内某物种的条件先验（不存在或空 → None）。
    pub fn member(&self, species: &str) -> Option<&TeamMemberPrior> {
        self.members.get(species)
    }

    /// 该模板内某物种的首发占比（无记录 → 0）。
    pub fn lead_share(&self, species: &str) -> f64 {
        self.leads.get(species).copied().unwrap_or(0.0).clamp(0.0, 1.0)
    }

    /// 该模板某共鸣的占比（无记录 → 0）。
    pub fn resonance_share(&self, resonance: &str) -> f64 {
        self.resonances
            .get(resonance)
            .copied()
            .unwrap_or(0.0)
            .clamp(0.0, 1.0)
    }
}

/// 覆盖度报告（生成时写入，加载时可重算比对）。
///
/// 逐字段 `serde(default)`：允许旧包/手工包只写部分字段（缺失按 0），
/// 避免因为一个可选统计块把整包判为解析失败。
#[derive(Debug, Clone, Default, Deserialize, Serialize, PartialEq)]
pub struct Coverage {
    #[serde(default)]
    pub species_total: u32,
    /// 自身样本达标，直接用自身经验。
    #[serde(default)]
    pub species_direct: u32,
    /// 自身不足但同族达标。
    #[serde(default)]
    pub species_backoff_family: u32,
    /// 自身/同族不足但属性组合达标。
    #[serde(default)]
    pub species_backoff_type: u32,
    /// 只能回到全局层。
    #[serde(default)]
    pub species_global_only: u32,
    /// 全局层技能数（规模参考）。
    #[serde(default)]
    pub skills_covered: u32,
    /// 有组建先验的物种数。
    #[serde(default)]
    pub builds_covered: u32,
    /// 有性格先验的物种数（v2）。
    #[serde(default)]
    pub natures_covered: u32,
    /// 有个体加点先验的物种数（v2）。
    #[serde(default)]
    pub ivs_covered: u32,
    /// 有共鸣先验的物种数（v2）。
    #[serde(default)]
    pub resonance_covered: u32,
    /// 队伍模板总数（v2）。
    #[serde(default)]
    pub team_templates: u32,
    /// 有阵容内条件配置先验的模板数（v2）。
    #[serde(default)]
    pub compositions_covered: u32,
    /// 有首发分布先验的模板数（v2）。
    #[serde(default)]
    pub leads_covered: u32,
    /// 有共鸣分布的模板数（v2）。
    #[serde(default)]
    pub teams_resonance_covered: u32,
}

/// 校验问题级别。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum IssueSeverity {
    Error,
    Warning,
}

#[derive(Debug, Clone, Serialize)]
pub struct ValidationIssue {
    pub severity: IssueSeverity,
    pub code: &'static str,
    pub message: String,
}

impl ValidationIssue {
    fn error(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            severity: IssueSeverity::Error,
            code,
            message: message.into(),
        }
    }

    fn warning(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            severity: IssueSeverity::Warning,
            code,
            message: message.into(),
        }
    }
}

/// 动态先验包。
#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct PriorBundle {
    #[serde(default)]
    pub schema_version: String,
    #[serde(default)]
    pub generated_at: String,
    #[serde(default)]
    pub season: SeasonRef,
    /// 段位/分组键（沿用统计表 `segment` 口径，不在此层解释语义）。
    #[serde(default)]
    pub segment: String,
    #[serde(default)]
    pub source: SourceInfo,
    #[serde(default = "default_shrinkage_k")]
    pub shrinkage_k: f64,
    #[serde(default = "default_min_samples")]
    pub min_species_samples: u32,
    #[serde(default)]
    pub species: HashMap<String, SpeciesPrior>,
    #[serde(default)]
    pub families: HashMap<String, AggregatePrior>,
    #[serde(default)]
    pub type_combos: HashMap<String, AggregatePrior>,
    #[serde(default)]
    pub global: AggregatePrior,
    #[serde(default)]
    pub teams: TeamPrior,
    #[serde(default)]
    pub coverage: Coverage,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct SeasonRef {
    #[serde(default)]
    pub id: Option<i64>,
    #[serde(default)]
    pub name: String,
}

#[derive(Debug, Clone, Default, Deserialize, Serialize)]
pub struct SourceInfo {
    /// `sqlite` / `records` / `manual`。
    #[serde(default)]
    pub kind: String,
    /// 聚合行数（对局/观测）。
    #[serde(default)]
    pub rows: u64,
    /// 时间窗描述（生成工具填入，供审计）。
    #[serde(default)]
    pub window: String,
    /// 数据切分口径（如 `human_clone_split_v1:train(fold!=0)` / `exclude_fold=1`；v2）。
    #[serde(default)]
    pub split: String,
}

fn default_shrinkage_k() -> f64 {
    DEFAULT_SHRINKAGE_K
}

fn default_min_samples() -> u32 {
    DEFAULT_MIN_SPECIES_SAMPLES
}

impl PriorBundle {
    /// 解析 + 校验；出现 Error 级问题即拒绝（调用方必须保留旧包）。
    pub fn from_json(raw: &str) -> Result<Self, Vec<ValidationIssue>> {
        let bundle: Self = serde_json::from_str(raw).map_err(|e| {
            vec![ValidationIssue::error(
                "parse",
                format!("先验包 JSON 解析失败: {e}"),
            )]
        })?;
        let issues = bundle.validate();
        if issues
            .iter()
            .any(|i| matches!(i.severity, IssueSeverity::Error))
        {
            return Err(issues);
        }
        Ok(bundle)
    }

    /// 结构校验（不做语义推断，只查契约可判定的部分）。
    pub fn validate(&self) -> Vec<ValidationIssue> {
        let mut issues = Vec::new();
        if !is_supported_schema_version(&self.schema_version) {
            issues.push(ValidationIssue::error(
                "schema_version",
                format!(
                    "契约版本不匹配：期望 {SCHEMA_VERSION}（兼容 {SCHEMA_VERSION_V1}），实际 {}",
                    if self.schema_version.is_empty() {
                        "<空>"
                    } else {
                        self.schema_version.as_str()
                    }
                ),
            ));
        }
        if !self.shrinkage_k.is_finite() || self.shrinkage_k < 0.0 {
            issues.push(ValidationIssue::error(
                "shrinkage_k",
                format!("收缩系数必须为非负有限数，实际 {}", self.shrinkage_k),
            ));
        }
        if self.min_species_samples == 0 {
            issues.push(ValidationIssue::warning(
                "min_species_samples",
                "min_species_samples=0 会让单条噪声样本直接成为物种经验",
            ));
        }
        if self.generated_at.trim().is_empty() {
            issues.push(ValidationIssue::warning(
                "generated_at",
                "缺少 generated_at，无法审计先验时效",
            ));
        }
        if self.species.is_empty() {
            issues.push(ValidationIssue::warning(
                "species_empty",
                "物种表为空：所有查询都会退到全局层",
            ));
        }

        check_shares("global", &self.global.skill_share, &mut issues);
        check_aggregate_v2("global", &self.global, &mut issues);
        for (key, agg) in &self.families {
            check_shares(&format!("families.{key}"), &agg.skill_share, &mut issues);
            check_builds(&format!("families.{key}"), &agg.builds, &mut issues);
            check_aggregate_v2(&format!("families.{key}"), agg, &mut issues);
        }
        for (key, agg) in &self.type_combos {
            check_shares(&format!("type_combos.{key}"), &agg.skill_share, &mut issues);
            check_builds(&format!("type_combos.{key}"), &agg.builds, &mut issues);
            check_aggregate_v2(&format!("type_combos.{key}"), agg, &mut issues);
        }
        for (name, sp) in &self.species {
            if name.trim().is_empty() {
                issues.push(ValidationIssue::error(
                    "species_key",
                    "物种键不能为空",
                ));
                continue;
            }
            if sp.types.len() > 2 {
                issues.push(ValidationIssue::warning(
                    "species_types",
                    format!("{name}: 属性数 {} > 2", sp.types.len()),
                ));
            }
            check_shares(&format!("species.{name}"), &sp.skill_share, &mut issues);
            check_shares(&format!("species.{name}.bloodlines"), &sp.bloodlines, &mut issues);
            check_shares(&format!("species.{name}.talents"), &sp.talents, &mut issues);
            check_builds(&format!("species.{name}"), &sp.builds, &mut issues);
            check_natures(&format!("species.{name}"), &sp.natures, &mut issues);
            check_iv_patterns(&format!("species.{name}"), &sp.iv_patterns, &mut issues);
            check_iv_stat_share(&format!("species.{name}"), &sp.iv_stat_share, &mut issues);
            check_shares(&format!("species.{name}.resonance"), &sp.resonance, &mut issues);
        }
        for (i, tpl) in self.teams.templates.iter().enumerate() {
            let scope = format!("teams.templates[{i}]");
            if !tpl.share.is_finite() || tpl.share < -SHARE_EPS || tpl.share > 1.0 + SHARE_EPS {
                issues.push(ValidationIssue::error(
                    "template_share",
                    format!("{scope}.share = {}，必须在 [0,1]", tpl.share),
                ));
            }
            if let Some(key) = &tpl.composition_key {
                if key.trim().is_empty() {
                    issues.push(ValidationIssue::error(
                        "composition_key",
                        format!("{scope}.composition_key 不能为空字符串"),
                    ));
                }
            }
            check_shares(&format!("{scope}.resonances"), &tpl.resonances, &mut issues);
            check_shares(&format!("{scope}.leads"), &tpl.leads, &mut issues);
            for (species, member) in &tpl.members {
                let mscope = format!("{scope}.members.{species}");
                check_shares(&format!("{mscope}.skill_share"), &member.skill_share, &mut issues);
                check_builds(&mscope, &member.builds, &mut issues);
                check_natures(&mscope, &member.natures, &mut issues);
                check_iv_patterns(&mscope, &member.iv_patterns, &mut issues);
                check_iv_stat_share(&mscope, &member.iv_stat_share, &mut issues);
                check_shares(&format!("{mscope}.resonance"), &member.resonance, &mut issues);
            }
        }

        // 覆盖度：生成值与重算值不一致只告警（允许生成器按更严口径统计）。
        let recomputed = self.coverage_counts();
        if self.coverage.species_total > 0 && self.coverage != recomputed {
            issues.push(ValidationIssue::warning(
                "coverage_mismatch",
                format!(
                    "coverage 与包内容不一致：写入 {:?}，重算 {:?}",
                    self.coverage, recomputed
                ),
            ));
        }
        issues
    }

    pub fn is_valid(&self) -> bool {
        self.validate()
            .iter()
            .all(|i| matches!(i.severity, IssueSeverity::Warning))
    }

    /// 物种层的回退判定（不计算具体技能值）。
    pub fn level_of(&self, species: &str) -> PriorLevel {
        let min = self.min_species_samples;
        if let Some(sp) = self.species.get(species) {
            if sp.n >= min {
                return PriorLevel::Species;
            }
        }
        if self.family_of(species).map_or(false, |a| a.n >= min) {
            return PriorLevel::Family;
        }
        if self.type_combo_of(species).map_or(false, |a| a.n >= min) {
            return PriorLevel::TypeCombo;
        }
        PriorLevel::Global
    }

    /// P(skill | species)，逐级收缩。
    ///
    /// 层级语义：`PriorEstimate.level` = **本次计算实际参与的最细层**（该层确有该
    /// 技能记录，不按样本阈值），`samples` 为该层样本量；判断「该物种整体是否已
    /// 脱离回退」请用 [`Self::level_of`]（按 `min_species_samples` 判定）。
    ///
    /// 返回 None = 所有层级都没有该技能记录（调用方按自身地板权重处理）。
    pub fn skill_share(&self, species: &str, skill: &str) -> Option<PriorEstimate> {
        let k = self.shrinkage_k.max(0.0);
        let mut value: Option<f64> = self.global.skill_share.get(skill).copied();
        let mut level = PriorLevel::Global;
        let mut samples = self.global.n;

        if let Some(agg) = self.type_combo_of(species) {
            if let Some(child) = agg.skill_share.get(skill).copied() {
                value = Some(blend(value, child, agg.n, k));
                level = PriorLevel::TypeCombo;
                samples = agg.n;
            }
        }
        if let Some(agg) = self.family_of(species) {
            if let Some(child) = agg.skill_share.get(skill).copied() {
                value = Some(blend(value, child, agg.n, k));
                level = PriorLevel::Family;
                samples = agg.n;
            }
        }
        if let Some(sp) = self.species.get(species) {
            if let Some(child) = sp.skill_share.get(skill).copied() {
                value = Some(blend(value, child, sp.n, k));
                level = PriorLevel::Species;
                samples = sp.n;
            }
        }

        value.map(|v| PriorEstimate {
            value: v.clamp(0.0, 1.0),
            level,
            samples,
        })
    }

    /// 组建先验：物种样本不足时按 `alpha=n/(n+k)` 与上层混合。
    pub fn builds_for(&self, species: &str) -> Vec<BuildPriorEntry> {
        let parent = self.parent_builds(species);
        let Some(sp) = self.species.get(species) else {
            return parent;
        };
        if sp.builds.is_empty() {
            return parent;
        }
        if sp.n >= self.min_species_samples {
            return to_entries(&sp.builds, 1.0);
        }
        let k = self.shrinkage_k.max(0.0);
        let alpha = sp.n as f64 / (sp.n as f64 + k);
        blend_builds(&sp.builds, alpha, &parent)
    }

    /// 使用率权重（回退到同族/属性组合的人均使用率；都没有则均匀）。
    pub fn usage_weight(&self, species: &str) -> f64 {
        if let Some(sp) = self.species.get(species) {
            if sp.usage_share > 0.0 {
                return sp.usage_share;
            }
        }
        if let Some(agg) = self.family_of(species) {
            if agg.members > 0 && agg.usage_share > 0.0 {
                return agg.usage_share / agg.members as f64;
            }
        }
        if let Some(agg) = self.type_combo_of(species) {
            if agg.members > 0 && agg.usage_share > 0.0 {
                return agg.usage_share / agg.members as f64;
            }
        }
        let n = self.species.len().max(1);
        1.0 / n as f64
    }

    /// 血脉分布（物种级；没有跨层回退——血脉与具体形态强绑定）。
    pub fn bloodline_for(&self, species: &str) -> Option<&HashMap<String, f64>> {
        let sp = self.species.get(species)?;
        if sp.bloodlines.is_empty() {
            None
        } else {
            Some(&sp.bloodlines)
        }
    }

    /// 共鸣魔法全局分布。
    pub fn resonance(&self) -> &HashMap<String, f64> {
        &self.global.resonance
    }

    /// 物种性格分布（物种级；空 → None；v2 新增）。
    pub fn nature_prior_for(&self, species: &str) -> Option<&HashMap<String, f64>> {
        let sp = self.species.get(species)?;
        if sp.natures.is_empty() {
            None
        } else {
            Some(&sp.natures)
        }
    }

    /// 物种个体加点组合 Top-K（空 → None；v2 新增）。
    pub fn iv_patterns_for(&self, species: &str) -> Option<&[IvPatternPrior]> {
        let sp = self.species.get(species)?;
        if sp.iv_patterns.is_empty() {
            None
        } else {
            Some(&sp.iv_patterns)
        }
    }

    /// 物种逐维个体值边际分布（空 → None；v2 新增）。
    pub fn iv_stat_share_for(
        &self,
        species: &str,
    ) -> Option<&HashMap<String, HashMap<String, f64>>> {
        let sp = self.species.get(species)?;
        if sp.iv_stat_share.is_empty() {
            None
        } else {
            Some(&sp.iv_stat_share)
        }
    }

    /// 物种共鸣分布（该物种所在队伍的共鸣分布；空 → None；v2 新增）。
    pub fn species_resonance(&self, species: &str) -> Option<&HashMap<String, f64>> {
        let sp = self.species.get(species)?;
        if sp.resonance.is_empty() {
            None
        } else {
            Some(&sp.resonance)
        }
    }

    /// 样本量是否达到直采阈值（≥ `min_species_samples`）。
    ///
    /// 达到阈值时消费侧直接使用自身分布；低于阈值按 `alpha = n/(n+k)` 向父层收缩
    /// （ADR-531 P2.1；`k = shrinkage_k`）。
    pub fn has_direct_support(&self, n: u32) -> bool {
        n >= self.min_species_samples
    }

    /// v2 性格分布（物种级）——低支持时按样本量向全局 / 域均匀收缩（ADR-531 P2.1）。
    ///
    /// - 达到 `min_species_samples`：返回自身分布（有效项归一化，同旧消费口径）；
    /// - 低于阈值：`alpha = n/(n+k)` 自身 + `(1-alpha)` 父层（全局性格 → 域均匀）；
    /// - 物种无性格字段但全局有：回退全局（v1 包全局也为空 → None，旧路径不变）。
    pub fn smoothed_natures_for_species(&self, species: &str) -> Option<HashMap<String, f64>> {
        let sp = self.species.get(species);
        let global_raw = (!self.global.natures.is_empty()).then_some(&self.global.natures);
        let raw = sp.map(|s| &s.natures).filter(|m| !m.is_empty());
        match (raw, global_raw) {
            (None, None) => None,
            (None, Some(g)) => Some(complete_nature_distribution(g)),
            (Some(raw), global_raw) => {
                let n = sp.map(|s| s.n).unwrap_or(0);
                if self.has_direct_support(n) {
                    valid_nature_weights(raw)
                } else {
                    let child = complete_nature_distribution(raw);
                    let parent = match global_raw {
                        Some(g) => complete_nature_distribution(g),
                        None => uniform_nature_distribution(),
                    };
                    let alpha = self.support_alpha(n);
                    Some(blend_nature_distributions(&child, &parent, alpha))
                }
            }
        }
    }

    /// v2 性格分布（模板成员条件优先）——低支持时向物种级（再全局 / 域均匀）收缩。
    pub fn smoothed_natures_for_member(
        &self,
        species: &str,
        member: &TeamMemberPrior,
    ) -> Option<HashMap<String, f64>> {
        if member.natures.is_empty() {
            return None;
        }
        if self.has_direct_support(member.n) {
            return valid_nature_weights(&member.natures);
        }
        let child = complete_nature_distribution(&member.natures);
        let parent = self.smoothed_natures_for_species(species).unwrap_or_else(|| {
            if !self.global.natures.is_empty() {
                complete_nature_distribution(&self.global.natures)
            } else {
                uniform_nature_distribution()
            }
        });
        let alpha = self.support_alpha(member.n);
        Some(blend_nature_distributions(&child, &parent, alpha))
    }

    /// v2 个体加点分布（物种级）——低支持时向全局模式 / 合法域均匀收缩（ADR-531 P2.1）。
    pub fn smoothed_iv_patterns_for_species(&self, species: &str) -> Option<SmoothedIvPrior> {
        let sp = self.species.get(species);
        let global = if self.global.iv_patterns.is_empty() {
            None
        } else {
            iv_patterns_with_residual(&self.global.iv_patterns)
        };
        let raw = sp
            .map(|s| s.iv_patterns.as_slice())
            .filter(|p| !p.is_empty());
        match (raw, global) {
            (None, None) => None,
            (None, Some(g)) => Some(g),
            (Some(raw), global) => {
                let n = sp.map(|s| s.n).unwrap_or(0);
                if self.has_direct_support(n) {
                    iv_patterns_normalized(raw)
                } else {
                    let child = iv_patterns_with_residual(raw)?;
                    let parent = global.unwrap_or(SmoothedIvPrior {
                        patterns: Vec::new(),
                        uniform_mass: 1.0,
                    });
                    let alpha = self.support_alpha(n);
                    Some(blend_iv_priors(&child, &parent, alpha))
                }
            }
        }
    }

    /// v2 个体加点分布（模板成员条件优先）——低支持时向物种级（再全局 / 域均匀）收缩。
    pub fn smoothed_iv_patterns_for_member(
        &self,
        species: &str,
        member: &TeamMemberPrior,
    ) -> Option<SmoothedIvPrior> {
        if member.iv_patterns.is_empty() {
            return None;
        }
        if self.has_direct_support(member.n) {
            return iv_patterns_normalized(&member.iv_patterns);
        }
        let child = iv_patterns_with_residual(&member.iv_patterns)?;
        let parent = self
            .smoothed_iv_patterns_for_species(species)
            .unwrap_or_else(|| {
                if let Some(g) = iv_patterns_with_residual(&self.global.iv_patterns) {
                    g
                } else {
                    SmoothedIvPrior {
                        patterns: Vec::new(),
                        uniform_mass: 1.0,
                    }
                }
            });
        let alpha = self.support_alpha(member.n);
        Some(blend_iv_priors(&child, &parent, alpha))
    }

    /// v2 模板成员组建——低支持时按 `alpha = n/(n+k)` 向物种级组建（`builds_for`）收缩。
    ///
    /// 达到 `min_species_samples` 保持原成员组建（与旧消费口径一致）；空 → 空（调用方
    /// 回落物种级）。物种级 `builds_for` 自身的收缩语义不变（ADR-531 P2.1）。
    pub fn smoothed_member_builds_for(
        &self,
        species: &str,
        member: &TeamMemberPrior,
    ) -> Vec<BuildPriorEntry> {
        if member.builds.is_empty() {
            return Vec::new();
        }
        if self.has_direct_support(member.n) {
            return to_entries(&member.builds, 1.0);
        }
        let alpha = self.support_alpha(member.n);
        let parent = self.builds_for(species);
        let mut out = blend_builds(&member.builds, alpha, &parent);
        let total: f64 = out.iter().map(|e| e.probability).sum();
        if total > 0.0 && (total - 1.0).abs() > SHARE_EPS {
            for e in &mut out {
                e.probability /= total;
            }
        }
        out
    }

    fn support_alpha(&self, n: u32) -> f64 {
        if self.has_direct_support(n) {
            return 1.0;
        }
        let k = self.shrinkage_k.max(0.0);
        if k <= 0.0 {
            return 1.0;
        }
        n as f64 / (n as f64 + k)
    }

    /// 队伍模板：按形态级组成键查（ADR-251 口径）。
    pub fn template_for_composition(&self, composition_key: &str) -> Option<&TeamTemplate> {
        self.teams.template_for_composition(composition_key)
    }

    /// 队伍模板：按物种名集合查（顺序无关；兼容无 composition_key 的旧包）。
    pub fn template_for_species(&self, species: &[String]) -> Option<&TeamTemplate> {
        self.teams.template_for_species(species)
    }

    pub fn coverage_counts(&self) -> Coverage {
        let min = self.min_species_samples;
        let mut cov = Coverage {
            species_total: self.species.len() as u32,
            skills_covered: self.global.skill_share.len() as u32,
            team_templates: self.teams.templates.len() as u32,
            ..Coverage::default()
        };
        for (name, sp) in &self.species {
            if sp.n >= min {
                cov.species_direct += 1;
            } else if self.family_of(name).map_or(false, |a| a.n >= min) {
                cov.species_backoff_family += 1;
            } else if self.type_combo_of(name).map_or(false, |a| a.n >= min) {
                cov.species_backoff_type += 1;
            } else {
                cov.species_global_only += 1;
            }
            if !sp.builds.is_empty() {
                cov.builds_covered += 1;
            }
            if !sp.natures.is_empty() {
                cov.natures_covered += 1;
            }
            if !sp.iv_patterns.is_empty() {
                cov.ivs_covered += 1;
            }
            if !sp.resonance.is_empty() {
                cov.resonance_covered += 1;
            }
        }
        for tpl in &self.teams.templates {
            if !tpl.members.is_empty() {
                cov.compositions_covered += 1;
            }
            if !tpl.leads.is_empty() {
                cov.leads_covered += 1;
            }
            if !tpl.resonances.is_empty() {
                cov.teams_resonance_covered += 1;
            }
        }
        cov
    }

    /// 物化到旧消费面（`BuildPriorDB`）。
    ///
    /// 口径：对包内每个物种，把自身/家族/属性/全局支持集上的技能都算成收缩后的
    /// 有效值，下游按物种名直接查表即可；包内没有的物种不下发键（调用方仍走地板）。
    pub fn to_build_prior_db(&self) -> BuildPriorDB {
        let names: Vec<String> = self.species.keys().cloned().collect();
        let mut skill_share: HashMap<String, HashMap<String, f64>> = HashMap::new();
        let mut skill_priors: HashMap<String, Vec<BuildPriorEntry>> = HashMap::new();
        let mut bloodline_priors: HashMap<String, HashMap<String, f64>> = HashMap::new();
        let mut nature_priors: HashMap<String, HashMap<String, f64>> = HashMap::new();
        let mut talent_priors: HashMap<String, HashMap<String, f64>> = HashMap::new();
        let mut species_usage: HashMap<String, u32> = HashMap::new();

        for name in names {
            let mut support: HashSet<&str> = HashSet::new();
            support.extend(self.global.skill_share.keys().map(String::as_str));
            if let Some(agg) = self.type_combo_of(&name) {
                support.extend(agg.skill_share.keys().map(String::as_str));
            }
            if let Some(agg) = self.family_of(&name) {
                support.extend(agg.skill_share.keys().map(String::as_str));
            }
            if let Some(sp) = self.species.get(&name) {
                support.extend(sp.skill_share.keys().map(String::as_str));
            }
            let mut effective: HashMap<String, f64> = HashMap::new();
            for skill in support {
                if let Some(est) = self.skill_share(&name, skill) {
                    effective.insert(skill.to_string(), est.value);
                }
            }
            skill_share.insert(name.clone(), effective.clone());

            let builds = self.builds_for(&name);
            if !builds.is_empty() {
                skill_priors.insert(name.clone(), builds);
            } else {
                // 无组建先验（如使用率快照只给技能边际）→ 复用 `from_usage_json` 的
                // 独立伯努利合成（单一实现 L1-016）；按使用率降序 + 名称升序保证确定性。
                let mut shares: Vec<(String, f64)> =
                    effective.iter().map(|(k, v)| (k.clone(), *v)).collect();
                shares.sort_by(|a, b| {
                    b.1.partial_cmp(&a.1)
                        .unwrap_or(std::cmp::Ordering::Equal)
                        .then_with(|| a.0.cmp(&b.0))
                });
                if !shares.is_empty() {
                    skill_priors
                        .insert(name.clone(), BuildPriorDB::synthesize_skill_priors(&name, &shares));
                }
            }
            if let Some(bl) = self.bloodline_for(&name) {
                bloodline_priors.insert(name.clone(), bl.clone());
            }
            if let Some(sp) = self.species.get(&name) {
                let usage = if sp.pick_count > 0 { sp.pick_count } else { sp.n };
                species_usage.insert(name.clone(), usage);
                if !sp.natures.is_empty() {
                    nature_priors.insert(name.clone(), sp.natures.clone());
                }
                if !sp.talents.is_empty() {
                    talent_priors.insert(name.clone(), sp.talents.clone());
                }
            }
        }

        BuildPriorDB {
            skill_priors,
            bloodline_priors,
            resonance_priors: self.global.resonance.clone(),
            species_usage,
            skill_share,
            nature_priors,
            talent_priors,
        }
    }

    fn family_of(&self, species: &str) -> Option<&AggregatePrior> {
        let sp = self.species.get(species)?;
        let fid = sp.family_id.as_deref()?;
        self.families.get(fid)
    }

    fn type_combo_of(&self, species: &str) -> Option<&AggregatePrior> {
        let sp = self.species.get(species)?;
        if sp.types.is_empty() {
            return None;
        }
        let key = sp.types.join("|");
        self.type_combos.get(&key)
    }

    fn parent_builds(&self, species: &str) -> Vec<BuildPriorEntry> {
        let min = self.min_species_samples;
        if let Some(agg) = self.family_of(species) {
            if agg.n >= min && !agg.builds.is_empty() {
                return to_entries(&agg.builds, 1.0);
            }
        }
        if let Some(agg) = self.type_combo_of(species) {
            if agg.n >= min && !agg.builds.is_empty() {
                return to_entries(&agg.builds, 1.0);
            }
        }
        if !self.global.builds.is_empty() {
            return to_entries(&self.global.builds, 1.0);
        }
        Vec::new()
    }
}

fn blend(parent: Option<f64>, child: f64, n: u32, k: f64) -> f64 {
    match parent {
        Some(p) if n > 0 => (n as f64 * child + k * p) / (n as f64 + k),
        Some(p) => p,
        None => child,
    }
}

fn to_entries(builds: &[BuildPriorSpec], scale: f64) -> Vec<BuildPriorEntry> {
    builds
        .iter()
        .filter(|b| !b.skills.is_empty())
        .map(|b| {
            BuildPriorEntry::new(
                b.skills.clone(),
                None,
                None,
                (b.share * scale).clamp(0.0, 1.0),
            )
        })
        .collect()
}

fn blend_builds(
    species: &[BuildPriorSpec],
    alpha: f64,
    parent: &[BuildPriorEntry],
) -> Vec<BuildPriorEntry> {
    // 技能组顺序 = 技能栏号位顺序（index = 槽位；运行时按号位 pin 已揭示技能）。
    // 禁止 sort：同集合不同号位不是同一组建（号位敏感技能取决于槽位），且排序会让
    // 已揭示号位 pin 与先验组建恒不兼容、整批退化为 marginal。
    let mut by_sig: HashMap<String, BuildPriorEntry> = HashMap::new();
    for b in species {
        if b.skills.is_empty() {
            continue;
        }
        let skills = b.skills.clone();
        let sig = skills.join("\u{1f}");
        by_sig.insert(
            sig,
            BuildPriorEntry::new(skills, None, None, (b.share * alpha).clamp(0.0, 1.0)),
        );
    }
    for p in parent {
        let skills = p.skills.clone();
        let sig = skills.join("\u{1f}");
        let entry = by_sig
            .entry(sig)
            .or_insert_with(|| BuildPriorEntry::new(skills, None, None, 0.0));
        entry.probability += p.probability * (1.0 - alpha);
    }
    let mut out: Vec<BuildPriorEntry> = by_sig
        .into_values()
        .filter(|e| e.probability > 0.0)
        .collect();
    out.sort_by(|a, b| {
        b.probability
            .partial_cmp(&a.probability)
            .unwrap_or(std::cmp::Ordering::Equal)
            // HashMap 迭代序不定；等概率时按技能顺序作全序 tie-break，保证重放/截断确定。
            .then_with(|| a.skills.cmp(&b.skills))
    });
    out.truncate(MAX_BUILD_SKILLS);
    out
}

fn valid_nature_weights(raw: &HashMap<String, f64>) -> Option<HashMap<String, f64>> {
    let mut out: HashMap<String, f64> = HashMap::new();
    let mut total = 0.0;
    for (name, w) in raw {
        if w.is_finite() && *w > 0.0 && nature_modifier_by_bare_name(name).is_some() {
            *out.entry(name.clone()).or_insert(0.0) += *w;
            total += *w;
        }
    }
    if total <= 0.0 {
        return None;
    }
    for v in out.values_mut() {
        *v /= total;
    }
    Some(out)
}

fn uniform_nature_distribution() -> HashMap<String, f64> {
    let each = 1.0 / NATURE_BARE_TABLE.len() as f64;
    NATURE_BARE_TABLE
        .iter()
        .map(|(name, _, _)| ((*name).to_string(), each))
        .collect()
}

/// 把可能经 Top-K 截断的分布补成 30 性格上的完整分布：未列出的合法性格均分残差质量；
/// 零/非法项忽略，脏数据份额 >1 时归一化。
fn complete_nature_distribution(raw: &HashMap<String, f64>) -> HashMap<String, f64> {
    let mut listed: HashMap<String, f64> = HashMap::new();
    let mut mass = 0.0;
    for (name, w) in raw {
        if w.is_finite() && *w > 0.0 && nature_modifier_by_bare_name(name).is_some() {
            *listed.entry(name.clone()).or_insert(0.0) += *w;
            mass += *w;
        }
    }
    if mass <= 0.0 {
        return uniform_nature_distribution();
    }
    if mass > 1.0 {
        let total: f64 = listed.values().sum();
        for v in listed.values_mut() {
            *v /= total;
        }
        return listed;
    }
    let unseen: Vec<&str> = NATURE_BARE_TABLE
        .iter()
        .map(|(name, _, _)| *name)
        .filter(|name| !listed.contains_key(*name))
        .collect();
    let residual = (1.0 - mass).max(0.0);
    if !unseen.is_empty() && residual > 0.0 {
        let each = residual / unseen.len() as f64;
        for name in unseen {
            listed.insert(name.to_string(), each);
        }
    }
    let total: f64 = listed.values().sum();
    if total > 0.0 {
        for v in listed.values_mut() {
            *v /= total;
        }
    }
    listed
}

fn blend_nature_distributions(
    child: &HashMap<String, f64>,
    parent: &HashMap<String, f64>,
    alpha: f64,
) -> HashMap<String, f64> {
    let mut out: HashMap<String, f64> = HashMap::new();
    for (name, w) in parent {
        if w.is_finite() && *w > 0.0 {
            out.insert(name.clone(), (1.0 - alpha) * *w);
        }
    }
    for (name, w) in child {
        if w.is_finite() && *w > 0.0 {
            *out.entry(name.clone()).or_insert(0.0) += alpha * *w;
        }
    }
    out.retain(|_, w| w.is_finite() && *w > 0.0);
    out
}

fn to_iv_array(ivs: &[i32]) -> Option<[i32; 6]> {
    if ivs.len() != 6 {
        return None;
    }
    let mut arr = [0i32; 6];
    for (i, v) in ivs.iter().enumerate() {
        if !RAW_IV_VALUES.contains(v) {
            return None;
        }
        arr[i] = *v;
    }
    if arr.iter().filter(|v| **v != 0).count() > MAX_NONZERO_IVS {
        return None;
    }
    Some(arr)
}

/// 合法模式合并 + 排序；非法档 / 超 3 维非零 / 非正份额丢弃（与消费侧旧过滤同口径）。
fn collect_valid_iv_patterns(patterns: &[IvPatternPrior]) -> Vec<([i32; 6], f64)> {
    let mut map: BTreeMap<[i32; 6], f64> = BTreeMap::new();
    for p in patterns {
        if !p.share.is_finite() || p.share <= 0.0 {
            continue;
        }
        let Some(arr) = to_iv_array(&p.ivs) else {
            continue;
        };
        *map.entry(arr).or_insert(0.0) += p.share;
    }
    map.into_iter().collect()
}

/// 直采（达标样本）：有效模式归一化为 1，无均匀残差（保持旧消费口径）。
fn iv_patterns_normalized(patterns: &[IvPatternPrior]) -> Option<SmoothedIvPrior> {
    let items = collect_valid_iv_patterns(patterns);
    let total: f64 = items.iter().map(|(_, w)| *w).sum();
    if total <= 0.0 {
        return None;
    }
    Some(SmoothedIvPrior {
        patterns: items
            .into_iter()
            .map(|(arr, w)| IvPatternPrior {
                ivs: arr.to_vec(),
                share: w / total,
            })
            .collect(),
        uniform_mass: 0.0,
    })
}

/// 收缩输入：保留原始份额作为模式质量，份额不足 1 的残差记入均匀回退质量。
fn iv_patterns_with_residual(patterns: &[IvPatternPrior]) -> Option<SmoothedIvPrior> {
    let items = collect_valid_iv_patterns(patterns);
    let total: f64 = items.iter().map(|(_, w)| *w).sum();
    if total <= 0.0 {
        return None;
    }
    if total > 1.0 {
        return iv_patterns_normalized(patterns);
    }
    Some(SmoothedIvPrior {
        patterns: items
            .into_iter()
            .map(|(arr, w)| IvPatternPrior {
                ivs: arr.to_vec(),
                share: w,
            })
            .collect(),
        uniform_mass: (1.0 - total).max(0.0),
    })
}

fn blend_iv_priors(
    child: &SmoothedIvPrior,
    parent: &SmoothedIvPrior,
    alpha: f64,
) -> SmoothedIvPrior {
    let mut map: BTreeMap<[i32; 6], f64> = BTreeMap::new();
    for p in &child.patterns {
        if let Some(arr) = to_iv_array(&p.ivs) {
            *map.entry(arr).or_insert(0.0) += alpha * p.share;
        }
    }
    for p in &parent.patterns {
        if let Some(arr) = to_iv_array(&p.ivs) {
            *map.entry(arr).or_insert(0.0) += (1.0 - alpha) * p.share;
        }
    }
    let patterns: Vec<IvPatternPrior> = map
        .into_iter()
        .filter(|(_, w)| w.is_finite() && *w > 0.0)
        .map(|(arr, w)| IvPatternPrior {
            ivs: arr.to_vec(),
            share: w,
        })
        .collect();
    let uniform = alpha * child.uniform_mass + (1.0 - alpha) * parent.uniform_mass;
    SmoothedIvPrior {
        patterns,
        uniform_mass: uniform.clamp(0.0, 1.0),
    }
}

fn check_shares(scope: &str, shares: &HashMap<String, f64>, issues: &mut Vec<ValidationIssue>) {
    for (key, v) in shares {
        if !v.is_finite() || *v < -SHARE_EPS || *v > 1.0 + SHARE_EPS {
            issues.push(ValidationIssue::error(
                "share_range",
                format!("{scope}.{key} = {v}，占比必须在 [0,1]"),
            ));
        }
    }
}

fn check_builds(scope: &str, builds: &[BuildPriorSpec], issues: &mut Vec<ValidationIssue>) {
    for (i, b) in builds.iter().enumerate() {
        if b.skills.is_empty() {
            issues.push(ValidationIssue::error(
                "build_empty",
                format!("{scope}.builds[{i}] 技能组为空"),
            ));
        }
        if b.skills.len() > MAX_BUILD_SKILLS {
            issues.push(ValidationIssue::error(
                "build_size",
                format!(
                    "{scope}.builds[{i}] 技能数 {} > {MAX_BUILD_SKILLS}",
                    b.skills.len()
                ),
            ));
        }
        if !b.share.is_finite() || b.share < -SHARE_EPS || b.share > 1.0 + SHARE_EPS {
            issues.push(ValidationIssue::error(
                "build_share",
                format!("{scope}.builds[{i}].share = {}，必须在 [0,1]", b.share),
            ));
        }
    }
}

fn check_natures(scope: &str, natures: &HashMap<String, f64>, issues: &mut Vec<ValidationIssue>) {
    for (name, v) in natures {
        if nature_modifier_by_bare_name(name).is_none() {
            issues.push(ValidationIssue::error(
                "nature_name",
                format!("{scope}.natures 未知性格名 {name:?}（需为 30 性格裸名）"),
            ));
        }
        if !v.is_finite() || *v < -SHARE_EPS || *v > 1.0 + SHARE_EPS {
            issues.push(ValidationIssue::error(
                "nature_share",
                format!("{scope}.natures.{name} = {v}，占比必须在 [0,1]"),
            ));
        }
    }
}

fn check_iv_patterns(
    scope: &str,
    patterns: &[IvPatternPrior],
    issues: &mut Vec<ValidationIssue>,
) {
    for (i, p) in patterns.iter().enumerate() {
        let pscope = format!("{scope}.iv_patterns[{i}]");
        if p.ivs.len() != IV_STAT_KEYS.len() {
            issues.push(ValidationIssue::error(
                "iv_pattern_len",
                format!(
                    "{pscope}.ivs 长度 {} != {}（需按 {IV_STAT_KEYS:?} 顺序）",
                    p.ivs.len(),
                    IV_STAT_KEYS.len()
                ),
            ));
        } else {
            for (stat, v) in IV_STAT_KEYS.iter().zip(p.ivs.iter()) {
                if !RAW_IV_VALUES.contains(v) {
                    issues.push(ValidationIssue::error(
                        "iv_value",
                        format!("{pscope}.ivs.{stat} = {v}，必须在合法域 {RAW_IV_VALUES:?}"),
                    ));
                }
            }
            let nonzero = p.ivs.iter().filter(|v| **v != 0).count();
            if nonzero > MAX_NONZERO_IVS {
                issues.push(ValidationIssue::error(
                    "iv_nonzero_count",
                    format!("{pscope}.ivs 非零维数 {nonzero} > {MAX_NONZERO_IVS}"),
                ));
            }
        }
        if !p.share.is_finite() || p.share < -SHARE_EPS || p.share > 1.0 + SHARE_EPS {
            issues.push(ValidationIssue::error(
                "iv_pattern_share",
                format!("{pscope}.share = {}，必须在 [0,1]", p.share),
            ));
        }
    }
}

fn check_iv_stat_share(
    scope: &str,
    shares: &HashMap<String, HashMap<String, f64>>,
    issues: &mut Vec<ValidationIssue>,
) {
    for (stat, by_value) in shares {
        if !IV_STAT_KEYS.contains(&stat.as_str()) {
            issues.push(ValidationIssue::error(
                "iv_stat_key",
                format!("{scope}.iv_stat_share 未知属性 key {stat:?}"),
            ));
            continue;
        }
        for (raw, v) in by_value {
            let parsed = raw.parse::<i32>().ok();
            if !parsed.map_or(false, |x| RAW_IV_VALUES.contains(&x)) {
                issues.push(ValidationIssue::error(
                    "iv_stat_value",
                    format!(
                        "{scope}.iv_stat_share.{stat}.{raw} 取值非法（需为 {RAW_IV_VALUES:?} 的字符串）"
                    ),
                ));
            }
            if !v.is_finite() || *v < -SHARE_EPS || *v > 1.0 + SHARE_EPS {
                issues.push(ValidationIssue::error(
                    "iv_stat_share",
                    format!("{scope}.iv_stat_share.{stat}.{raw} = {v}，占比必须在 [0,1]"),
                ));
            }
        }
    }
}

fn check_aggregate_v2(scope: &str, agg: &AggregatePrior, issues: &mut Vec<ValidationIssue>) {
    check_natures(scope, &agg.natures, issues);
    check_iv_patterns(scope, &agg.iv_patterns, issues);
    check_iv_stat_share(scope, &agg.iv_stat_share, issues);
    check_shares(&format!("{scope}.resonance"), &agg.resonance, issues);
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample_json() -> String {
        serde_json::json!({
            "schema_version": SCHEMA_VERSION,
            "generated_at": "2026-10-18T00:00:00Z",
            "season": {"id": 3, "name": "S3"},
            "segment": "rank:top1000",
            "source": {"kind": "records", "rows": 5, "window": "", "split": "exclude_fold=0"},
            "shrinkage_k": 20.0,
            "min_species_samples": 30,
            "global": {
                "n": 1000, "members": 10,
                "skill_share": {"棘突": 0.3, "通用技": 0.5},
                "resonance": {"收割": 0.4},
                "builds": [{"skills": ["通用技", "通用技2"], "share": 0.5}],
                "natures": {"固执": 0.6, "胆小": 0.4},
                "iv_patterns": [{"ivs": [10, 10, 0, 0, 10, 0], "share": 0.5}],
                "iv_stat_share": {"hp": {"10": 0.6, "0": 0.4}}
            },
            "type_combos": {
                "water|fairy": {
                    "n": 500, "members": 10,
                    "skill_share": {"棘突": 0.4},
                    "builds": [{"skills": ["棘突", "水炮"], "share": 0.6}]
                }
            },
            "families": {
                "1": {
                    "n": 200, "members": 2, "usage_share": 0.4,
                    "skill_share": {"棘突": 0.5},
                    "builds": [{"skills": ["棘突", "家族技"], "share": 0.7}]
                }
            },
            "species": {
                "迪莫": {
                    "family_id": "1", "types": ["water", "fairy"],
                    "n": 100, "pick_count": 120, "usage_share": 0.2, "lead_share": 0.4,
                    "skill_share": {"棘突": 0.6, "新技": 0.9},
                    "builds": [{"skills": ["棘突", "X"], "share": 0.5}],
                    "bloodlines": {"火": 1.0},
                    "natures": {"固执": 0.7, "胆小": 0.3},
                    "iv_patterns": [
                        {"ivs": [10, 10, 0, 0, 10, 0], "share": 0.8},
                        {"ivs": [0, 0, 0, 0, 10, 10], "share": 0.2}
                    ],
                    "iv_stat_share": {
                        "hp": {"10": 0.8, "0": 0.2},
                        "speed": {"10": 0.6, "0": 0.4}
                    },
                    "resonance": {"收割": 0.9, "光合治愈": 0.1}
                },
                "新宠": {
                    "family_id": "1", "types": ["water", "fairy"],
                    "n": 0, "usage_share": 0.0
                },
                "孤儿": {
                    "n": 0, "usage_share": 0.0
                }
            },
            "teams": {
                "templates": [
                    {
                        "species": ["新宠", "迪莫"],
                        "resonance": "收割",
                        "share": 0.5,
                        "n": 10,
                        "composition_key": "u1-u2",
                        "resonances": {"收割": 0.7, "光合治愈": 0.3},
                        "leads": {"迪莫": 0.8, "新宠": 0.2},
                        "members": {
                            "迪莫": {
                                "n": 10,
                                "natures": {"固执": 1.0},
                                "iv_patterns": [{"ivs": [10, 10, 0, 0, 10, 0], "share": 1.0}],
                                "iv_stat_share": {"hp": {"10": 1.0}},
                                "skill_share": {"棘突": 0.8},
                                "builds": [{"skills": ["棘突", "X"], "share": 0.8}]
                            }
                        }
                    }
                ]
            }
        })
        .to_string()
    }

    fn bundle() -> PriorBundle {
        PriorBundle::from_json(&sample_json()).expect("样例包应通过校验")
    }

    #[test]
    fn parses_validates_and_rejects_bad_versions() {
        let b = bundle();
        assert_eq!(b.schema_version, SCHEMA_VERSION);
        assert!(b.is_valid());
        assert_eq!(b.segment, "rank:top1000");

        let mut bad: serde_json::Value = serde_json::from_str(&sample_json()).unwrap();
        bad["schema_version"] = serde_json::json!("prior_bundle/v0");
        let err = PriorBundle::from_json(&bad.to_string()).unwrap_err();
        assert!(err.iter().any(|i| i.code == "schema_version"));

        let mut bad: serde_json::Value = serde_json::from_str(&sample_json()).unwrap();
        bad["shrinkage_k"] = serde_json::json!(-1.0);
        assert!(PriorBundle::from_json(&bad.to_string()).is_err());

        let mut bad: serde_json::Value = serde_json::from_str(&sample_json()).unwrap();
        bad["species"]["迪莫"]["skill_share"]["棘突"] = serde_json::json!(1.5);
        assert!(PriorBundle::from_json(&bad.to_string()).is_err());
    }

    #[test]
    fn backoff_walks_family_then_species() {
        let b = bundle();
        // 逐级收缩（每级都把上一级结果当先验，不是只和紧邻上层比）：
        // type:   (500*0.4 + 20*0.3) / 520 = 0.3961538
        // family: (200*0.5 + 20*0.3961538) / 220 = 0.4905594
        let est = b.skill_share("新宠", "棘突").expect("同族应有该技能");
        assert_eq!(est.level, PriorLevel::Family);
        assert!((est.value - 0.490_559_44).abs() < 1e-6, "{est:?}");

        // species: (100*0.6 + 20*0.4905594) / 120 = 0.5817599
        let est = b.skill_share("迪莫", "棘突").expect("自身应有该技能");
        assert_eq!(est.level, PriorLevel::Species);
        assert!((est.value - 0.581_759_9).abs() < 1e-6, "{est:?}");

        assert_eq!(b.level_of("迪莫"), PriorLevel::Species);
        assert_eq!(b.level_of("新宠"), PriorLevel::Family);
        assert_eq!(b.level_of("孤儿"), PriorLevel::Global);
    }

    #[test]
    fn truncated_parent_does_not_punish_new_skill() {
        let b = bundle();
        // 「新技」只在物种层出现，粗层因 top-K 截断缺失：必须保留自身值，不能拉向 0
        let est = b.skill_share("迪莫", "新技").expect("自身记录");
        assert!((est.value - 0.9).abs() < 1e-9, "{est:?}");
    }

    #[test]
    fn unknown_skill_returns_none() {
        assert!(bundle().skill_share("迪莫", "从未出现").is_none());
    }

    #[test]
    fn builds_backoff_blends_by_sample_count() {
        let b = bundle();
        // 新宠 0 样本 → 直接用同族组建
        let builds = b.builds_for("新宠");
        assert_eq!(builds.len(), 1);
        assert!(builds[0].skills.contains(&"家族技".to_string()));

        // 迪莫 100 样本 ≥ 30 → 直接用自身组建
        let builds = b.builds_for("迪莫");
        assert_eq!(builds.len(), 1);
        assert!(builds[0].skills.contains(&"X".to_string()));
    }

    #[test]
    fn blend_builds_preserves_slot_order() {
        let species = vec![BuildPriorSpec {
            skills: vec!["B".into(), "A".into(), "D".into(), "C".into()],
            share: 0.5,
        }];
        // 不同号位顺序不得按集合合并
        let parent = vec![BuildPriorEntry::new(
            vec!["A".into(), "B".into(), "D".into(), "C".into()],
            None,
            None,
            0.5,
        )];
        let out = blend_builds(&species, 0.5, &parent);
        assert_eq!(out.len(), 2, "不同号位顺序应保留为两个组建");
        assert!(out.iter().any(|e| e.skills == vec!["B", "A", "D", "C"]));
        assert!(out.iter().any(|e| e.skills == vec!["A", "B", "D", "C"]));
        for _ in 0..20 {
            let again = blend_builds(&species, 0.5, &parent);
            assert_eq!(again.len(), 2);
            assert_eq!(
                again[0].skills,
                vec!["A", "B", "D", "C"],
                "等概率须按技能顺序确定性 tie-break"
            );
            assert_eq!(again[1].skills, vec!["B", "A", "D", "C"]);
        }

        // 同号位顺序才合并概率
        let parent_same = vec![BuildPriorEntry::new(
            vec!["B".into(), "A".into(), "D".into(), "C".into()],
            None,
            None,
            0.5,
        )];
        let out2 = blend_builds(&species, 0.5, &parent_same);
        assert_eq!(out2.len(), 1);
        assert_eq!(out2[0].skills, vec!["B", "A", "D", "C"]);
        assert!((out2[0].probability - 0.5).abs() < 1e-9);
    }

    #[test]
    fn usage_and_bloodline_backoff() {
        let b = bundle();
        assert!((b.usage_weight("迪莫") - 0.2).abs() < 1e-9);
        // 新宠自身 0 → 同族 0.4 / 2 成员 = 0.2
        assert!((b.usage_weight("新宠") - 0.2).abs() < 1e-9);
        // 孤儿无任何上层 → 1/物种数
        assert!((b.usage_weight("孤儿") - 1.0 / 3.0).abs() < 1e-9);

        assert!(b.bloodline_for("迪莫").is_some());
        assert!(b.bloodline_for("新宠").is_none());
        assert!((b.resonance().get("收割").copied().unwrap_or(0.0) - 0.4).abs() < 1e-9);
    }

    #[test]
    fn materializes_legacy_db_with_backoff_values() {
        let db = bundle().to_build_prior_db();
        let share = db.skill_share_for("新宠", "棘突").expect("回退值应下发");
        assert!((share - 0.490_559_44).abs() < 1e-6, "{share}");
        assert_eq!(db.species_usage.get("迪莫").copied(), Some(120));
        assert!(db.skill_prior_for("新宠").is_some());
        assert!(db.skill_share.get("孤儿").is_some(), "全局层技能也要下发");
    }

    #[test]
    fn coverage_counts_classifies_levels() {
        let cov = bundle().coverage_counts();
        assert_eq!(cov.species_total, 3);
        assert_eq!(cov.species_direct, 1);
        assert_eq!(cov.species_backoff_family, 1);
        assert_eq!(cov.species_global_only, 1);
        assert_eq!(cov.builds_covered, 1);
        assert_eq!(cov.natures_covered, 1);
        assert_eq!(cov.ivs_covered, 1);
        assert_eq!(cov.resonance_covered, 1);
        assert_eq!(cov.team_templates, 1);
        assert_eq!(cov.compositions_covered, 1);
        assert_eq!(cov.leads_covered, 1);
        assert_eq!(cov.teams_resonance_covered, 1);
    }

    #[test]
    fn v2_accessors_expose_prior_distributions() {
        let b = bundle();
        assert_eq!(b.source.split, "exclude_fold=0");
        assert_eq!(b.nature_prior_for("迪莫").unwrap().get("固执"), Some(&0.7));
        assert!(b.nature_prior_for("新宠").is_none());
        let patterns = b.iv_patterns_for("迪莫").unwrap();
        assert_eq!(patterns.len(), 2);
        assert_eq!(patterns[0].ivs, vec![10, 10, 0, 0, 10, 0]);
        assert!(b.iv_patterns_for("新宠").is_none());
        assert!((b.iv_stat_share_for("迪莫").unwrap()["hp"]["10"] - 0.8).abs() < 1e-9);
        assert_eq!(b.species_resonance("迪莫").unwrap().get("收割"), Some(&0.9));

        let tpl = b.template_for_composition("u1-u2").expect("composition_key 查询");
        assert_eq!(tpl.species, vec!["新宠", "迪莫"]);
        assert!((tpl.lead_share("迪莫") - 0.8).abs() < 1e-9);
        assert!((tpl.resonance_share("收割") - 0.7).abs() < 1e-9);
        assert_eq!(tpl.member("迪莫").unwrap().n, 10);
        assert!(tpl.member("新宠").is_none());
        assert!(b.template_for_composition("").is_none());
        assert!(b.template_for_species(&["迪莫".into(), "新宠".into()]).is_some());
        assert!(b.template_for_species(&["迪莫".into()]).is_none());
    }

    // ── ADR-531 P2.1：v2 低支持收缩（性格 / 个体 / 成员组建）──

    fn smoothing_bundle() -> PriorBundle {
        fn sp(
            n: u32,
            nature: &str,
            species_iv: [i32; 6],
            build: [&str; 4],
        ) -> SpeciesPrior {
            SpeciesPrior {
                n,
                natures: HashMap::from([(nature.to_string(), 1.0)]),
                iv_patterns: vec![IvPatternPrior {
                    ivs: species_iv.to_vec(),
                    share: 1.0,
                }],
                builds: vec![BuildPriorSpec {
                    skills: build.iter().map(|s| (*s).to_string()).collect(),
                    share: 1.0,
                }],
                ..Default::default()
            }
        }
        PriorBundle {
            schema_version: SCHEMA_VERSION.to_string(),
            generated_at: "2026-12-24T00:00:00Z".to_string(),
            season: SeasonRef::default(),
            segment: "test".to_string(),
            source: SourceInfo::default(),
            shrinkage_k: 20.0,
            min_species_samples: 30,
            species: HashMap::from([
                (
                    "低支持".to_string(),
                    sp(1, "固执", [10, 0, 0, 0, 0, 0], ["甲", "乙", "丙", "丁"]),
                ),
                (
                    "达标".to_string(),
                    sp(30, "胆小", [0, 0, 0, 0, 10, 10], ["S1", "S2", "S3", "S4"]),
                ),
                ("缺性格".to_string(), SpeciesPrior::default()),
            ]),
            families: HashMap::new(),
            type_combos: HashMap::new(),
            global: AggregatePrior {
                n: 100,
                natures: HashMap::from([
                    ("固执".to_string(), 0.5),
                    ("开朗".to_string(), 0.5),
                ]),
                iv_patterns: vec![IvPatternPrior {
                    ivs: vec![0, 0, 0, 10, 10, 10],
                    share: 0.8,
                }],
                builds: vec![BuildPriorSpec {
                    skills: vec!["G1".into(), "G2".into(), "G3".into(), "G4".into()],
                    share: 0.5,
                }],
                ..Default::default()
            },
            teams: TeamPrior::default(),
            coverage: Coverage::default(),
        }
    }

    fn member_prior(
        n: u32,
        nature: &str,
        ivs: [i32; 6],
        skills: [&str; 4],
    ) -> TeamMemberPrior {
        TeamMemberPrior {
            n,
            natures: HashMap::from([(nature.to_string(), 1.0)]),
            iv_patterns: vec![IvPatternPrior {
                ivs: ivs.to_vec(),
                share: 1.0,
            }],
            builds: vec![BuildPriorSpec {
                skills: skills.iter().map(|s| (*s).to_string()).collect(),
                share: 1.0,
            }],
            ..Default::default()
        }
    }

    #[test]
    fn v2_smoothed_natures_shrink_low_support_toward_global() {
        let b = smoothing_bundle();
        // n=1, k=20：alpha=1/21；child={"固执":1}，parent={"固执":.5,"开朗":.5}
        let low = b.smoothed_natures_for_species("低支持").expect("低支持性格");
        assert!((low["固执"] - 11.0 / 21.0).abs() < 1e-9, "{low:?}");
        assert!((low["开朗"] - 10.0 / 21.0).abs() < 1e-9, "{low:?}");
        assert!((low.values().sum::<f64>() - 1.0).abs() < 1e-9);

        // n=30 达标：直采自身分布，不混全局
        let direct = b.smoothed_natures_for_species("达标").expect("达标性格");
        assert_eq!(direct.len(), 1);
        assert!((direct["胆小"] - 1.0).abs() < 1e-9, "{direct:?}");

        // 无物种性格但全局有：回退全局（v2 包）；v1 无全局 → None
        let fallback = b.smoothed_natures_for_species("缺性格").expect("全局回退");
        assert!((fallback["固执"] - 0.5).abs() < 1e-9, "{fallback:?}");
        assert!(fallback.get("开朗").map_or(false, |w| (*w - 0.5).abs() < 1e-9));

        // 成员 n=10 < 30：alpha=1/3，父层=物种达标（胆小 1.0）；n=30 直采
        let member_low = member_prior(10, "平和", [0, 0, 0, 0, 0, 10], ["M1", "M2", "M3", "M4"]);
        let mixed = b
            .smoothed_natures_for_member("达标", &member_low)
            .expect("成员性格");
        assert!((mixed["平和"] - 1.0 / 3.0).abs() < 1e-9, "{mixed:?}");
        assert!((mixed["胆小"] - 2.0 / 3.0).abs() < 1e-9, "{mixed:?}");
        let member_direct = member_prior(30, "平和", [0, 0, 0, 0, 0, 10], ["M1", "M2", "M3", "M4"]);
        let raw = b
            .smoothed_natures_for_member("达标", &member_direct)
            .expect("成员直采");
        assert_eq!(raw.len(), 1);
        assert!((raw["平和"] - 1.0).abs() < 1e-9, "{raw:?}");
    }

    #[test]
    fn v2_smoothed_iv_patterns_shrink_low_support_toward_global_and_uniform() {
        let b = smoothing_bundle();
        let low = b.smoothed_iv_patterns_for_species("低支持").expect("低支持个体");
        let a = low
            .patterns
            .iter()
            .find(|p| p.ivs == vec![10, 0, 0, 0, 0, 0])
            .expect("child 模式保留");
        assert!((a.share - 1.0 / 21.0).abs() < 1e-9, "{low:?}");
        let g = low
            .patterns
            .iter()
            .find(|p| p.ivs == vec![0, 0, 0, 10, 10, 10])
            .expect("global 模式混入");
        assert!((g.share - (20.0 / 21.0) * 0.8).abs() < 1e-9, "{low:?}");
        assert!((low.uniform_mass - (20.0 / 21.0) * 0.2).abs() < 1e-9, "{low:?}");
        let sum: f64 = low.patterns.iter().map(|p| p.share).sum::<f64>() + low.uniform_mass;
        assert!((sum - 1.0).abs() < 1e-9, "分布总和应为 1: {sum}");

        let direct = b.smoothed_iv_patterns_for_species("达标").expect("达标个体");
        assert_eq!(direct.patterns.len(), 1);
        assert_eq!(direct.patterns[0].ivs, vec![0, 0, 0, 0, 10, 10]);
        assert!((direct.patterns[0].share - 1.0).abs() < 1e-9);
        assert_eq!(direct.uniform_mass, 0.0);

        let member_low = member_prior(10, "平和", [10, 10, 10, 0, 0, 0], ["M1", "M2", "M3", "M4"]);
        let mixed = b
            .smoothed_iv_patterns_for_member("达标", &member_low)
            .expect("成员个体");
        let m = mixed
            .patterns
            .iter()
            .find(|p| p.ivs == vec![10, 10, 10, 0, 0, 0])
            .expect("成员模式保留");
        assert!((m.share - 1.0 / 3.0).abs() < 1e-9, "{mixed:?}");
        let sp = mixed
            .patterns
            .iter()
            .find(|p| p.ivs == vec![0, 0, 0, 0, 10, 10])
            .expect("物种父层混入");
        assert!((sp.share - 2.0 / 3.0).abs() < 1e-9, "{mixed:?}");
        assert_eq!(mixed.uniform_mass, 0.0);
    }

    #[test]
    fn v2_smoothed_member_builds_shrink_toward_species() {
        let b = smoothing_bundle();
        let member_low = member_prior(10, "平和", [0, 0, 0, 0, 0, 10], ["M1", "M2", "M3", "M4"]);
        let mixed = b.smoothed_member_builds_for("达标", &member_low);
        let m = mixed
            .iter()
            .find(|e| e.skills == vec!["M1", "M2", "M3", "M4"])
            .expect("成员组建保留");
        assert!((m.probability - 1.0 / 3.0).abs() < 1e-9, "{mixed:?}");
        let s = mixed
            .iter()
            .find(|e| e.skills == vec!["S1", "S2", "S3", "S4"])
            .expect("物种父层混入");
        assert!((s.probability - 2.0 / 3.0).abs() < 1e-9, "{mixed:?}");
        let total: f64 = mixed.iter().map(|e| e.probability).sum();
        assert!((total - 1.0).abs() < 1e-9, "{total}");

        let member_direct = member_prior(30, "平和", [0, 0, 0, 0, 0, 10], ["M1", "M2", "M3", "M4"]);
        let raw = b.smoothed_member_builds_for("达标", &member_direct);
        assert_eq!(raw.len(), 1);
        assert_eq!(raw[0].skills, vec!["M1", "M2", "M3", "M4"]);
    }

    #[test]
    fn v2_smoothed_methods_stay_none_without_v2_fields() {
        let b = PriorBundle {
            schema_version: SCHEMA_VERSION_V1.to_string(),
            generated_at: "2026-12-24T00:00:00Z".to_string(),
            season: SeasonRef::default(),
            segment: "test".to_string(),
            source: SourceInfo::default(),
            shrinkage_k: 20.0,
            min_species_samples: 30,
            species: HashMap::from([(
                "无v2".to_string(),
                SpeciesPrior {
                    n: 5,
                    ..Default::default()
                },
            )]),
            families: HashMap::new(),
            type_combos: HashMap::new(),
            global: AggregatePrior::default(),
            teams: TeamPrior::default(),
            coverage: Coverage::default(),
        };
        assert!(b.smoothed_natures_for_species("无v2").is_none());
        assert!(b.smoothed_iv_patterns_for_species("无v2").is_none());
        let empty_member = TeamMemberPrior::default();
        assert!(b.smoothed_natures_for_member("无v2", &empty_member).is_none());
        assert!(b.smoothed_iv_patterns_for_member("无v2", &empty_member).is_none());
        assert!(b.smoothed_member_builds_for("无v2", &empty_member).is_empty());
    }

    #[test]
    fn legacy_v1_bundle_still_parses_with_empty_v2_fields() {
        let mut v: serde_json::Value = serde_json::from_str(&sample_json()).unwrap();
        v["schema_version"] = serde_json::json!("prior_bundle/v1");
        for sp in v["species"].as_object_mut().unwrap().values_mut() {
            sp.as_object_mut().unwrap().remove("natures");
            sp.as_object_mut().unwrap().remove("iv_patterns");
            sp.as_object_mut().unwrap().remove("iv_stat_share");
            sp.as_object_mut().unwrap().remove("resonance");
        }
        v["global"].as_object_mut().unwrap().remove("natures");
        v["global"].as_object_mut().unwrap().remove("iv_patterns");
        v["global"].as_object_mut().unwrap().remove("iv_stat_share");
        v["teams"] = serde_json::json!({"cooccurrence": [], "templates": [{"species": ["迪莫"], "resonance": serde_json::Value::Null, "share": 1.0, "n": 1}]});
        let b = PriorBundle::from_json(&v.to_string()).expect("v1 向后兼容应可解析");
        assert_eq!(b.schema_version, SCHEMA_VERSION_V1);
        assert!(b.nature_prior_for("迪莫").is_none());
        assert!(b.iv_patterns_for("迪莫").is_none());
        assert!(b.template_for_species(&["迪莫".into()]).is_some());
    }

    #[test]
    fn invalid_v2_prior_distributions_are_rejected() {
        let mut v: serde_json::Value = serde_json::from_str(&sample_json()).unwrap();
        v["species"]["迪莫"]["natures"]["不存在的性格"] = serde_json::json!(0.1);
        let err = PriorBundle::from_json(&v.to_string()).unwrap_err();
        assert!(err.iter().any(|i| i.code == "nature_name"), "{err:?}");

        let mut v: serde_json::Value = serde_json::from_str(&sample_json()).unwrap();
        v["species"]["迪莫"]["iv_patterns"][0]["ivs"] = serde_json::json!([10, 10, 10, 10, 0, 0]);
        let err = PriorBundle::from_json(&v.to_string()).unwrap_err();
        assert!(err.iter().any(|i| i.code == "iv_nonzero_count"), "{err:?}");

        let mut v: serde_json::Value = serde_json::from_str(&sample_json()).unwrap();
        v["species"]["迪莫"]["iv_patterns"][0]["ivs"] = serde_json::json!([10, 10, 0, 0, 10, 5]);
        let err = PriorBundle::from_json(&v.to_string()).unwrap_err();
        assert!(err.iter().any(|i| i.code == "iv_value"), "{err:?}");

        let mut v: serde_json::Value = serde_json::from_str(&sample_json()).unwrap();
        v["species"]["迪莫"]["iv_stat_share"]["hp"]["6"] = serde_json::json!(0.1);
        let err = PriorBundle::from_json(&v.to_string()).unwrap_err();
        assert!(err.iter().any(|i| i.code == "iv_stat_value"), "{err:?}");

        let mut v: serde_json::Value = serde_json::from_str(&sample_json()).unwrap();
        v["teams"]["templates"][0]["composition_key"] = serde_json::json!("");
        let err = PriorBundle::from_json(&v.to_string()).unwrap_err();
        assert!(err.iter().any(|i| i.code == "composition_key"), "{err:?}");
    }

    #[test]
    fn invalid_build_is_rejected() {
        let mut v: serde_json::Value = serde_json::from_str(&sample_json()).unwrap();
        v["species"]["迪莫"]["builds"] = serde_json::json!([{"skills": [], "share": 0.5}]);
        let err = PriorBundle::from_json(&v.to_string()).unwrap_err();
        assert!(err.iter().any(|i| i.code == "build_empty"));
    }

    #[test]
    fn partial_coverage_is_accepted() {
        let mut v: serde_json::Value = serde_json::from_str(&sample_json()).unwrap();
        v["coverage"] = serde_json::json!({"species_total": 3});
        let b = PriorBundle::from_json(&v.to_string()).expect("部分 coverage 应可解析");
        assert_eq!(b.coverage.species_total, 3);
        assert_eq!(b.coverage.species_direct, 0, "缺失字段按 0");
    }

    /// ADR-534：`tools/export_usage_prior_bundle.py` 产出的使用率包必须通过契约校验；
    /// 物化到 legacy 后技能/性格/天分先验齐全（缺文件跳过：公开树不含 assets）。
    #[test]
    fn usage_prior_bundle_asset_validates_and_materializes() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../assets/seed_data/prior_bundle.json"
        );
        let Ok(raw) = std::fs::read_to_string(path) else {
            return;
        };
        let bundle = PriorBundle::from_json(&raw).expect("使用率先验包须通过契约校验");
        assert!(bundle.species.len() > 100, "物种数异常: {}", bundle.species.len());
        let legacy = bundle.to_build_prior_db();
        assert!(!legacy.skill_share.is_empty());
        assert!(!legacy.skill_priors.is_empty(), "无 builds 时须由技能边际合成组合先验");
        assert!(!legacy.nature_priors.is_empty(), "性格先验须物化");
        assert!(!legacy.talent_priors.is_empty(), "天分先验须物化");
    }
}
