//! 配队分析契约 `lineup_analysis/v1`（ADR-368）。
//!
//! 实际实现效果：
//! - 输入 = 三端装配好的「形态 + 种族值 + 当前配置 + 学习面 + 威胁池 + 候选池」；
//! - 输出 = 整队打法定位 / 速度 / 威胁应答 / 字段级建议（含 patch）/ 投影 / 数据质量；
//! - 纯 serde、零 IO；输入解析失败由边界层降级，不在本层 panic。
//!
//! ✅ 符合 L1-003 / L1-016 / L1-018（业务与数值单一实现）、L2-004（可脱离平台单测）

use serde::{Deserialize, Serialize};

pub const LINEUP_ANALYSIS_VERSION: u32 = 1;
pub const CONTRACT: &str = "lineup_analysis/v1";

fn default_version() -> u32 {
    LINEUP_ANALYSIS_VERSION
}
fn default_level() -> u32 {
    60
}
fn default_max_per_category() -> usize {
    3
}
fn default_true() -> bool {
    true
}
fn default_learnable_cap() -> usize {
    80
}

#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AnalysisSource {
    #[default]
    OwnTeam,
    Uploaded,
    Opponent,
}

impl AnalysisSource {
    pub fn as_str(&self) -> &'static str {
        match self {
            AnalysisSource::OwnTeam => "own_team",
            AnalysisSource::Uploaded => "uploaded",
            AnalysisSource::Opponent => "opponent",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AnalysisConfig {
    #[serde(default = "default_level")]
    pub level: u32,
    #[serde(default = "default_max_per_category")]
    pub max_per_category: usize,
    #[serde(default = "default_true")]
    pub include_pet_swap: bool,
    #[serde(default = "default_true")]
    pub include_opponent_plan: bool,
    #[serde(default = "default_learnable_cap")]
    pub max_learnable_skills: usize,
}

impl Default for AnalysisConfig {
    fn default() -> Self {
        Self {
            level: default_level(),
            max_per_category: default_max_per_category(),
            include_pet_swap: true,
            include_opponent_plan: true,
            max_learnable_skills: default_learnable_cap(),
        }
    }
}

/// 配队分析输入（三端装配；属性名 = 引擎英文小写）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LineupAnalysisInput {
    #[serde(default = "default_version")]
    pub version: u32,
    #[serde(default)]
    pub source: AnalysisSource,
    #[serde(default)]
    pub config: AnalysisConfig,
    #[serde(default)]
    pub team: Vec<LineupPetInput>,
    #[serde(default)]
    pub opponent: Vec<LineupPetInput>,
    /// 直接复用 `team_advisor::ThreatV2`（三端已有装配代码）。
    #[serde(default)]
    pub threats: Vec<team_advisor::ThreatV2>,
    /// 直接复用 `team_advisor::CandidateV2`（三端已有装配代码）。
    #[serde(default)]
    pub candidates: Vec<team_advisor::CandidateV2>,
    /// 共鸣魔法名（如「愿力强化」）。愿力经济学按引擎实现口径消费：
    /// 愿力强化 + 系别血脉 ⇒ 愿力冲击（威力 80 / 能耗 2 / 属性 = 血脉系别）。
    #[serde(default)]
    pub resonance_magic_name: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LineupPetInput {
    #[serde(default)]
    pub slot: usize,
    #[serde(default)]
    pub form_uid: String,
    #[serde(default)]
    pub pet_name: String,
    /// 防御属性（1..2 个，引擎英文小写）。
    #[serde(default)]
    pub types: Vec<String>,
    /// 种族值六维（非最终属性）。
    #[serde(default)]
    pub base_stats: team_advisor::StatsLite,
    #[serde(default)]
    pub level: Option<u32>,
    #[serde(default)]
    pub nature: Option<NatureInput>,
    #[serde(default)]
    pub ivs: Option<IvsInput>,
    #[serde(default)]
    pub bloodline: Option<BloodlineInput>,
    #[serde(default)]
    pub trait_name: Option<String>,
    #[serde(default)]
    pub skills: Vec<SkillInput>,
    #[serde(default)]
    pub learnable_skills: Vec<SkillInput>,
    #[serde(default)]
    pub available_bloodlines: Vec<BloodlineInput>,
    #[serde(default)]
    pub provenance: Provenance,
}

impl LineupPetInput {
    pub fn level_or(&self, cfg: &AnalysisConfig) -> u32 {
        self.level.unwrap_or(cfg.level)
    }

    pub fn is_empty_slot(&self) -> bool {
        self.form_uid.trim().is_empty() && self.pet_name.trim().is_empty()
    }

    /// 当前配置指纹（用于建议 stale 校验）。只覆盖会影响分析的字段。
    ///
    /// **返回规范串本身，不做哈希**（2026-11-20 修）：三端前端需要同步计算并与
    /// 本字段做字符串相等比较；此前返回 `sha256(规范串)` 而 Web 端算的是规范串，
    /// 导致「应用」永远提示「该建议已过期」。改为纯规范串后，Rust / Web / Android
    /// 可共用同一可读口径（不再要求前端实现 SHA-256）。分隔与排序规则保持稳定。
    pub fn fingerprint(&self) -> String {
        let mut canonical = String::new();
        canonical.push_str(&self.form_uid);
        canonical.push('|');
        canonical.push_str(self.nature.as_ref().map(|n| n.name.as_str()).unwrap_or(""));
        canonical.push('|');
        if let Some(ivs) = &self.ivs {
            canonical.push_str(&format!(
                "{},{},{},{},{},{}",
                ivs.hp, ivs.attack, ivs.magic_attack, ivs.defense, ivs.magic_defense, ivs.speed
            ));
        }
        canonical.push('|');
        if let Some(b) = &self.bloodline {
            canonical.push_str(&b.kind);
            canonical.push(':');
            canonical.push_str(b.type_name.as_deref().unwrap_or(""));
        }
        canonical.push('|');
        let mut skill_keys: Vec<String> = self
            .skills
            .iter()
            .map(|s| {
                if !s.uid.is_empty() {
                    s.uid.clone()
                } else {
                    format!("{}#{}", s.id, s.name)
                }
            })
            .collect();
        skill_keys.sort();
        canonical.push_str(&skill_keys.join(","));
        canonical
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct NatureInput {
    #[serde(default)]
    pub name: String,
}

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct IvsInput {
    #[serde(default)]
    pub hp: u8,
    #[serde(default)]
    pub attack: u8,
    #[serde(default)]
    pub magic_attack: u8,
    #[serde(default)]
    pub defense: u8,
    #[serde(default)]
    pub magic_defense: u8,
    #[serde(default)]
    pub speed: u8,
}

impl IvsInput {
    pub fn values(&self) -> [(String, u8); 6] {
        [
            ("hp".to_string(), self.hp),
            ("attack".to_string(), self.attack),
            ("magic_attack".to_string(), self.magic_attack),
            ("defense".to_string(), self.defense),
            ("magic_defense".to_string(), self.magic_defense),
            ("speed".to_string(), self.speed),
        ]
    }

    /// 合法性：最多 3 项非零，且每项 ∈ {0, 7, 8, 9, 10}。
    pub fn is_valid(&self) -> bool {
        let mut non_zero = 0;
        for (_, v) in self.values() {
            if v == 0 {
                continue;
            }
            non_zero += 1;
            if !(7..=10).contains(&v) {
                return false;
            }
        }
        non_zero <= 3
    }

    pub fn to_individual_values(&self) -> damage_core::IndividualValues {
        // 5 星口径：effective_iv = raw × (5 + 1)（damage_core::cultivation::effective_iv）。
        let eff = |raw: u8| damage_core::cultivation::effective_iv(raw as i32, 5);
        damage_core::IndividualValues::new(
            eff(self.hp),
            eff(self.attack),
            eff(self.magic_attack),
            eff(self.defense),
            eff(self.magic_defense),
            eff(self.speed),
        )
    }

    pub fn with(&self, stat: &str, raw: u8) -> Self {
        let mut next = self.clone();
        match stat {
            "hp" => next.hp = raw,
            "attack" => next.attack = raw,
            "magic_attack" => next.magic_attack = raw,
            "defense" => next.defense = raw,
            "magic_defense" => next.magic_defense = raw,
            "speed" => next.speed = raw,
            _ => {}
        }
        next
    }

    /// 当前已分配项数。
    pub fn used_stats(&self) -> usize {
        self.values().iter().filter(|(_, v)| *v > 0).count()
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BloodlineInput {
    /// `none` / `type` / `leader`
    #[serde(default)]
    pub kind: String,
    #[serde(default)]
    pub type_name: Option<String>,
    #[serde(default)]
    pub skill_uids: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SkillInput {
    #[serde(default)]
    pub uid: String,
    #[serde(default)]
    pub id: i64,
    #[serde(default)]
    pub name: String,
    #[serde(default)]
    pub type_name: String,
    #[serde(default)]
    pub category: String,
    #[serde(default)]
    pub power: i64,
    #[serde(default)]
    pub cost: i64,
    #[serde(default)]
    pub priority: i32,
    #[serde(default)]
    pub hits: i32,
    #[serde(default)]
    pub learn_method: String,
    #[serde(default)]
    pub usage_share: Option<f64>,
}

impl SkillInput {
    pub fn is_attack(&self) -> bool {
        self.category == "physical" || self.category == "magical"
    }

    pub fn is_defense(&self) -> bool {
        self.category == "defense"
    }

    pub fn hits_or_one(&self) -> i32 {
        if self.hits > 0 {
            self.hits
        } else {
            1
        }
    }

    pub fn to_skill_lite(&self) -> team_advisor::SkillLite {
        team_advisor::SkillLite {
            name: self.name.clone(),
            type_name: self.type_name.clone(),
            category: self.category.clone(),
            power: self.power,
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Provenance {
    #[serde(default)]
    pub nature: String,
    #[serde(default)]
    pub ivs: String,
    #[serde(default)]
    pub bloodline: String,
    #[serde(default)]
    pub skills: String,
    #[serde(default)]
    pub trait_name: String,
}

// ──────────────────────────────────────────────────────────────
// 输出
// ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LineupAnalysis {
    pub version: u32,
    pub engine_rev: String,
    pub analysis_id: String,
    pub source: String,
    pub degraded: bool,
    pub summary: AnalysisSummary,
    pub profile: TeamProfile,
    /// 队伍画像（ADR-465）：二维坐标 + 6 轴；空队/数据不足时缺失。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub team_shape: Option<TeamShape>,
    /// 队伍核心包（毒/虫奉献/狼王速冻/霞光/传增益）；空 = 未识别到成型包。
    #[serde(default)]
    pub packages: Vec<TeamPackageOut>,
    /// 打法知识种子库匹配（top-3；空 = 未命中）。
    #[serde(default)]
    pub playbooks: Vec<PlaybookMatchOut>,
    /// 通用战术画像（P5）：压力六维 / 起点终点 / 有效种族值 / MU 姿态 / 愿力经济学。
    /// 对任意阵容恒常输出，不依赖命名包。
    #[serde(default)]
    pub tactical: TacticalProfile,
    pub pets: Vec<PetAnalysis>,
    pub speed: SpeedSection,
    pub threats: Vec<ThreatRow>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matchup: Option<MatchupSection>,
    pub plan: GamePlan,
    pub optimizations: Vec<Optimization>,
    pub projection: Projection,
    /// 引擎规则能力（速度反转/减速印记/增益继承/毒链等），来源 = 引擎实现。
    #[serde(default)]
    pub rule_modifiers: Vec<RuleModifierOut>,
    pub data_quality: DataQuality,
    pub basis: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AnalysisSummary {
    pub archetype: ArchetypeVerdict,
    pub headline: String,
    pub win_conditions: Vec<WinCondition>,
    pub biggest_risk: Option<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ArchetypeVerdict {
    pub primary: ArchetypeScore,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secondary: Option<ArchetypeScore>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ArchetypeScore {
    pub key: String,
    pub label: String,
    pub score: f64,
    pub confidence: f64,
    pub evidence: Vec<String>,
}

/// 队伍画像（ADR-465）：二维坐标 + 六轴特征；v1 绝对刻度。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TeamShape {
    pub version: u32,
    pub shape_rev: String,
    pub calibration: String,
    pub map: TeamShapeMap,
    pub axes: Vec<TeamShapeAxis>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TeamShapeMap {
    pub x: f64,
    pub y: f64,
    pub x_key: String,
    pub y_key: String,
    pub x_label: String,
    pub y_label: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TeamShapeAxis {
    pub key: String,
    pub label: String,
    pub value: f64,
    pub evidence: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct WinCondition {
    pub kind: String,
    pub text: String,
    pub slots: Vec<usize>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TeamProfile {
    pub attack_direction: AttackDirectionCounts,
    pub speed_band: SpeedBand,
    pub coverage: CoverageProfile,
    pub bulk: BulkProfile,
    pub functions: FunctionCounts,
    pub energy: EnergyProfile,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct AttackDirectionCounts {
    pub physical: usize,
    pub magical: usize,
    pub mixed: usize,
    pub none: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SpeedBand {
    pub min: i64,
    pub median: i64,
    pub max: i64,
    pub p50: i64,
    pub p75: i64,
    pub p90: i64,
    pub p95: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CoverageProfile {
    pub super_effective_types: Vec<String>,
    pub uncovered_types: Vec<String>,
    pub resisted_types: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BulkProfile {
    /// 相对耐久指数（hp × 物防 / 1000）；仅用于队内比较，不是伤害口径。
    pub physical: f64,
    /// 相对耐久指数（hp × 魔防 / 1000）。
    pub magical: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct FunctionCounts {
    pub setup: usize,
    pub recovery: usize,
    pub priority: usize,
    pub weather: usize,
    pub hazard: usize,
    pub hazard_clear: usize,
    pub control: usize,
    pub defense: usize,
    pub shield: usize,
    pub phazing: usize,
    pub switch_self: usize,
    pub self_destruct: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EnergyProfile {
    pub avg_cost: f64,
    pub high_cost_count: usize,
    /// 携带 ≥1 个 0 费技能的精灵数（0 费填充 = 能量枯竭回合仍有事做）。
    #[serde(default)]
    pub zero_cost_pets: usize,
    /// 携带回能技（energy_gain 标签：自己/己方回复能量）的精灵数。
    #[serde(default)]
    pub energy_recovery_pets: usize,
    /// 全队携带的应对技总数（counter 标签；应对技先手发动）。
    #[serde(default)]
    pub counter_skills: usize,
    /// 携带技能费用分布（0/1/2/3/4+ 费的技能数）。
    #[serde(default)]
    pub cost_curve: Vec<CostBucket>,
    /// 逐只待检查：缺防御/状态技、缺应对技、能量卡手等（对齐同行「队伍检查」）。
    #[serde(default)]
    pub checks: Vec<EnergyCheck>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CostBucket {
    /// `0` / `1` / `2` / `3` / `4+`
    pub label: String,
    pub count: usize,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EnergyCheck {
    pub slot: usize,
    pub pet: String,
    /// 问题清单（如「无防御/状态技」「无应对技」「无 0 费填充」）。
    #[serde(default)]
    pub issues: Vec<String>,
    /// 教学式解释（为什么这是问题）。
    #[serde(default)]
    pub advice: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PlaybookMatchOut {
    pub id: String,
    pub title: String,
    pub archetype: String,
    /// `curated` / `community`（种子库人工整理；community 必须有来源）
    pub confidence: String,
    pub score: i32,
    pub why: Vec<String>,
    pub win_condition: String,
    pub opening_plan: String,
    pub lead_rule: String,
}

// ──────────────────────────────────────────────────────────────
// P5 · 通用战术画像（任意阵容恒常输出；不依赖命名包）
// ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TacticalProfile {
    /// 压力六维（属性/速度/击杀/能量/魔力值/场下）；score 0..1，高 = 对我方有利。
    #[serde(default)]
    pub pressure: Vec<PressureDim>,
    /// 起点终点：谁抢资源（首发候选）、谁是资源受益人（终端）。
    #[serde(default)]
    pub roles: RoleAssignment,
    /// 有效种族值：按攻向砍掉用不到的攻击项（《洛手PVP圣经》口径）。
    #[serde(default)]
    pub effective_bst: EffectiveBst,
    /// 环境对位姿态：稳扎稳打 / 大胆猜拳（《圣经》阵容相性口径）。
    #[serde(default)]
    pub meta_stance: Vec<MetaStance>,
    /// 愿力经济学：血脉→愿力冲击的打击面账（引擎实现口径）。
    #[serde(default)]
    pub wish_power: WishPowerSection,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PressureDim {
    /// `type` / `speed` / `kill` / `energy` / `magic` / `bench`
    pub kind: String,
    pub label: String,
    /// 0..1；高 = 该维度对我方有利（能量/魔力值为资源充裕度，其余为对对手的压力）。
    pub score: f64,
    pub evidence: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RoleAssignment {
    #[serde(default)]
    pub starters: Vec<RoleSlot>,
    #[serde(default)]
    pub finishers: Vec<RoleSlot>,
    #[serde(default)]
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RoleSlot {
    pub slot: usize,
    pub pet: String,
    pub why: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EffectiveBst {
    #[serde(default)]
    pub rows: Vec<BstRow>,
    pub team_raw: i64,
    pub team_effective: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct BstRow {
    pub slot: usize,
    pub pet: String,
    pub raw: i64,
    pub effective: i64,
    /// 被砍掉的攻击项（`magic_attack` / `attack`；混合/无攻向为空）。
    #[serde(default)]
    pub dropped: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MetaStance {
    /// 环境打法名（种子库条目标题）。
    pub enemy: String,
    /// `steady`（稳扎稳打）/ `gamble`（大胆猜拳）
    pub stance: String,
    pub why: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct WishPowerSection {
    /// 输入回显的共鸣魔法名；None = 未提供。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resonance: Option<String>,
    /// 共鸣是否为「愿力强化」（愿力冲击只在此时存在于行动面）。
    pub active: bool,
    /// 每只系别血脉精灵的愿力冲击条目。
    #[serde(default)]
    pub rows: Vec<WishRow>,
    /// 队内愿力面覆盖的属性（去重排序）。
    #[serde(default)]
    pub covered_types: Vec<String>,
    /// 引擎实现口径的固定说明（威力80/能耗2/属性=血脉系别/每场2次/冷却3/首领化不生效）。
    #[serde(default)]
    pub notes: Vec<String>,
    /// 威胁表无稳定解的对位（愿力/换人预算的去处）。
    #[serde(default)]
    pub exchanges: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct WishRow {
    pub slot: usize,
    pub pet: String,
    /// 血脉系别（引擎英文小写）。
    pub bloodline: String,
    /// 该系血脉技（bloodline_index 口径；换血脉会失去/得到什么）。
    pub bloodline_move: String,
    pub bloodline_move_category: String,
    pub bloodline_move_power: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct TeamPackageOut {
    /// `poison` / `bug_devotion` / `wolf_frost` / `dreamland` / `buff_transfer`
    pub id: String,
    pub name: String,
    /// 0..1；缺件时下降，但不会把「2/3 核心」说成完整包。
    pub confidence: f64,
    pub core: Vec<PackageMemberOut>,
    /// 核心成员槽位：禁止用 `set_pet` 拆包（字段微调仍允许）。
    #[serde(default)]
    pub locked_slots: Vec<usize>,
    /// 包定义技能（速冻/筑梦/击鼓传花）锁：禁止被技能建议替换。
    #[serde(default)]
    pub locked_skills: Vec<PackageSkillLock>,
    pub win_condition: String,
    pub notes: Vec<String>,
    /// 缺件说明（如「缺裘卡」「虫系不足 3 只」）。
    #[serde(default)]
    pub missing: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PackageMemberOut {
    pub slot: usize,
    pub pet: String,
    /// `enabler` / `payoff` / `support` / `weather` / `carrier`
    pub role: String,
    /// 引擎实现口径的证据（来自 rule capability / 特性材料）。
    pub evidence: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PackageSkillLock {
    pub slot: usize,
    pub pet: String,
    pub skill: String,
    pub reason: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PetAnalysis {
    pub slot: usize,
    pub name: String,
    pub form_uid: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trait_name: Option<String>,
    /// `ready` / `needs_setup` / `late_game` / `unknown`
    pub trait_readiness: String,
    /// `enabler` / `payoff` / `support` / `unknown`
    pub trait_role: String,
    pub level: u32,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stats: Option<StatBlock>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub stats_range: Option<StatRange>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed_percentile: Option<f64>,
    pub attack_direction: String,
    pub function_tags: Vec<String>,
    pub trait_tags: Vec<String>,
    pub data_quality: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StatBlock {
    pub hp: i64,
    pub attack: i64,
    pub magic_attack: i64,
    pub defense: i64,
    pub magic_defense: i64,
    pub speed: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StatRange {
    pub min: StatBlock,
    pub max: StatBlock,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SpeedSection {
    pub env_percentiles: Vec<SpeedPercentile>,
    pub rows: Vec<SpeedRow>,
    pub key_relations: Vec<SpeedRelation>,
    /// `normal` / `inverted_if_dreamland`
    #[serde(default)]
    pub order_mode: String,
    #[serde(default)]
    pub notes: Vec<String>,
}

/// 引擎规则能力在报告里的投影。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct RuleModifierOut {
    pub kind: String,
    /// `trait` / `skill`
    pub source: String,
    pub name: String,
    pub slot: usize,
    pub pet: String,
    pub detail: String,
    pub capability: serde_json::Value,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SpeedPercentile {
    pub label: String,
    pub value: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SpeedRow {
    /// `team` / `opponent`
    pub side: String,
    pub slot: usize,
    pub pet: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed_min: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub speed_max: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub percentile: Option<f64>,
    pub known: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SpeedRelation {
    pub our_slot: usize,
    pub their_slot: usize,
    /// `outspeed` / `outsped` / `tie` / `uncertain`
    pub relation: String,
    pub margin: i64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ThreatRow {
    pub threat: String,
    pub threat_types: Vec<String>,
    pub weight: f64,
    pub answers: Vec<Answer>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Answer {
    pub slot: usize,
    pub pet: String,
    pub skill: String,
    pub kills_in: i32,
    pub survives_hits: i32,
    pub assessment: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MatchupSection {
    pub opponent_archetype: ArchetypeVerdict,
    pub lead_candidates: Vec<LeadCandidate>,
    /// 6×6 对位：先后手 / 双方确N / 可接N发 / 优劣势。
    #[serde(default)]
    pub matrix: Vec<MatchupCell>,
    /// 针对每个敌方首发候选，我方怎么开。
    #[serde(default)]
    pub our_lead_answers: Vec<OurLeadAnswer>,
    /// 每只敌方精灵由谁处理、几发、什么技能。
    #[serde(default)]
    pub enemy_handling: Vec<EnemyHandling>,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct MatchupCell {
    pub our_slot: usize,
    pub our_pet: String,
    pub enemy_slot: usize,
    pub enemy_pet: String,
    /// `our_first` / `enemy_first` / `tie` / `unknown`
    pub speed_order: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub our_skill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub our_damage: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub our_kills_in: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub our_survives_hits: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enemy_skill: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enemy_damage: Option<i64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enemy_kills_in: Option<i32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enemy_survives_hits: Option<i32>,
    /// `优势` / `均势` / `劣势` / `未知`
    pub assessment: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct OurLeadAnswer {
    pub our_slot: usize,
    pub our_pet: String,
    pub enemy_slot: usize,
    pub enemy_lead: String,
    pub plan: Vec<String>,
    pub confidence: f64,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EnemyHandling {
    pub enemy_slot: usize,
    pub enemy_pet: String,
    pub answer_slot: usize,
    pub answer_pet: String,
    pub assessment: String,
    pub plan: Vec<String>,
    #[serde(default)]
    pub risk: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LeadCandidate {
    pub slot: usize,
    pub pet: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub probability: Option<f64>,
    pub source: String,
    pub confidence: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct GamePlan {
    pub lead: LeadPlan,
    pub phases: Vec<PlanPhase>,
    pub switch_rules: Vec<SwitchRule>,
    pub key_risks: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct LeadPlan {
    pub slot: usize,
    pub pet: String,
    pub reasons: Vec<String>,
    pub confidence: f64,
    pub source: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PlanPhase {
    pub phase: String,
    pub text: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct SwitchRule {
    pub text: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Optimization {
    pub id: String,
    /// `pet_swap` / `nature` / `iv` / `bloodline` / `skill`
    pub category: String,
    pub slot: usize,
    pub pet: String,
    pub field: String,
    pub before: String,
    pub after: String,
    pub patch: serde_json::Value,
    pub reasons: Vec<Reason>,
    pub expected_gain: String,
    pub confidence: f64,
    /// `engine` / `llm_validated`
    pub source: String,
    pub depends_on: Vec<String>,
    pub fingerprint: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Reason {
    pub kind: String,
    pub text: String,
    pub numbers: Vec<EvidenceNumber>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EvidenceNumber {
    pub label: String,
    pub value: f64,
}

impl EvidenceNumber {
    pub fn new(label: &str, value: impl Into<f64>) -> Self {
        Self {
            label: label.to_string(),
            value: value.into(),
        }
    }
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct Projection {
    pub applied: usize,
    pub before: ProjectionStats,
    pub after: ProjectionStats,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ProjectionStats {
    pub speed_band: SpeedBand,
    pub coverage_count: usize,
    pub threat_answers: usize,
}

/// 单条 patch 的引擎复算结果（LLM 补充建议校验 / UI 预览共用）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct PatchEvaluation {
    /// patch 是否合法（能被引擎应用）。
    pub accepted: bool,
    /// 投影是否「不降且有提升」。
    pub improved: bool,
    pub reason: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub before: Option<ProjectionStats>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub after: Option<ProjectionStats>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct DataQuality {
    pub missing: Vec<String>,
    pub inferred: Vec<String>,
    pub approximations: Vec<String>,
    pub unsupported: Vec<String>,
}

impl DataQuality {
    pub fn push_missing(&mut self, msg: impl Into<String>) {
        let msg = msg.into();
        if !self.missing.contains(&msg) {
            self.missing.push(msg);
        }
    }
    pub fn push_inferred(&mut self, msg: impl Into<String>) {
        let msg = msg.into();
        if !self.inferred.contains(&msg) {
            self.inferred.push(msg);
        }
    }
    pub fn push_approximation(&mut self, msg: impl Into<String>) {
        let msg = msg.into();
        if !self.approximations.contains(&msg) {
            self.approximations.push(msg);
        }
    }
    pub fn push_unsupported(&mut self, msg: impl Into<String>) {
        let msg = msg.into();
        if !self.unsupported.contains(&msg) {
            self.unsupported.push(msg);
        }
    }
}

#[cfg(test)]
mod fingerprint_tests {
    use super::*;

    fn sample() -> LineupPetInput {
        LineupPetInput {
            slot: 0,
            form_uid: "f1".to_string(),
            pet_name: "测试".to_string(),
            nature: Some(NatureInput {
                name: "胆小".to_string(),
            }),
            ivs: Some(IvsInput {
                hp: 1,
                attack: 2,
                magic_attack: 3,
                defense: 4,
                magic_defense: 5,
                speed: 6,
            }),
            bloodline: Some(BloodlineInput {
                kind: "type".to_string(),
                type_name: Some("fire".to_string()),
                skill_uids: Vec::new(),
            }),
            skills: vec![
                SkillInput {
                    uid: "s1".to_string(),
                    ..Default::default()
                },
                SkillInput {
                    id: 2,
                    name: "b".to_string(),
                    ..Default::default()
                },
            ],
            ..Default::default()
        }
    }

    /// 跨语言契约（Web `slotFingerprint`）：返回可读规范串，不是哈希；
    /// 技能键按字符串升序，空 uid 用 `id#name`。
    #[test]
    fn fingerprint_is_plain_canonical_for_client_parity() {
        assert_eq!(
            sample().fingerprint(),
            "f1|胆小|1,2,3,4,5,6|type:fire|2#b,s1"
        );
    }

    #[test]
    fn fingerprint_changes_with_config() {
        let mut pet = sample();
        let before = pet.fingerprint();
        pet.nature = Some(NatureInput {
            name: "固执".to_string(),
        });
        assert_ne!(pet.fingerprint(), before);
    }
}
