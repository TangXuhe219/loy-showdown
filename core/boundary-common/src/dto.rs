// 共享 DTO 中间表示（damage 域）
//
// 伤害计算相关核心类型未派生 serde / UniFFI，历史做法是 ffi / wasm 各自定义
// 等价 wrapper 并逐字重复 From 转换。本模块为**唯一字段定义处**：
// - 字段名 = 两边界现行线上契约名（Kotlin 绑定 / wasmCore.ts 消费零改动）
// - serde 形状对齐 wasm 既有 JSON（枚举小写字符串、未知值兜底语义保持）
// - From<damage_core::X> 双向互转为单点实现
//
// 平台绑定结构（FfiXxx / WasmXxx）经 [crate::dto_macros] 或类型别名从本层导出。

use serde::{Deserialize, Serialize};

/// 精灵实际六项属性（↔ damage_core::PetStats）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PetStatsDto {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}

/// 精灵种族值（↔ damage_core::PetBaseStats）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PetBaseStatsDto {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}

/// 个体值（↔ damage_core::IndividualValues）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct IndividualValuesDto {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}

/// 性格修正（↔ damage_core::NatureModifier）。
///
/// 属性名使用英文枚举名（"hp"/"attack"/"magic_attack"/"defense"/"magic_defense"/"speed"），
/// 与前端 StatType 对齐；null 表示无修正。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct NatureModifierDto {
    pub increased: Option<String>,
    pub decreased: Option<String>,
}

/// 技能分类（↔ damage_core::SkillCategory）。
///
/// serde 形状 = 小写字符串（wasm 线上契约 "physical"/"magical"）；
/// 未知值兜底 Physical（与 wasm 既有 parse_skill_category 语义一致）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum SkillCategoryDto {
    Magical,
    /// 未知分类兜底（#[serde(other)] 须为最后一个变体；按名匹配 "physical" 不受顺序影响）。
    #[serde(other)]
    Physical,
}

/// 取整模式（↔ damage_core::RoundingMode）。
///
/// serde 形状 = 小写字符串（wasm 线上契约 "normal"/"floor"/"ceil"）；
/// 未知值兜底 Normal（与 wasm 既有 parse_rounding_mode 语义一致）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum RoundingModeDto {
    Floor,
    Ceil,
    /// 未知取整兜底（#[serde(other)] 须为最后一个变体；按名匹配 "normal" 不受顺序影响）。
    #[serde(other)]
    Normal,
}

/// 技能信息（↔ damage_core::Skill）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SkillDto {
    pub name: String,
    pub base_power: i32,
    pub category: SkillCategoryDto,
}

/// 伤害计算上下文（↔ damage_core::BattleContext）。
///
/// 血脉两字段为 ffi 侧承载语义（静态公式不消费）；wasm 快照 JSON 不携带，
/// `#[serde(default)]` 保证旧入参零破坏（AD-4.1：新增字段只可为可选）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BattleContextDto {
    pub attacker_level: i32,
    pub fixed_power_delta: i32,
    pub power_percent_delta: f64,
    pub trait_power_percent_delta: f64,
    pub same_type_modifier: f64,
    pub type_modifier: f64,
    pub attack_defense_rank_modifier: f64,
    pub final_modifier: f64,
    pub rounding_mode: RoundingModeDto,
    /// 血脉类型（'type' 系别 / 'leader' 首领 / None 无）。
    #[serde(default)]
    pub bloodline_type: Option<String>,
    /// 系别血脉属性英文名（fire / water / ...，None 表示首领血脉或无血脉）。
    #[serde(default)]
    pub bloodline_element: Option<String>,
}

/// 伤害分步结果（↔ damage_core::DamageBreakdown）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct DamageBreakdownDto {
    pub base_power_zone: i32,
    pub effective_power: i32,
    /// 显示威力（**保留小数**：游戏不在中间取整，2026-10-29 实机定案）
    pub display_power: f64,
    pub attack_value: i32,
    pub defense_value: i32,
    pub level_coefficient: f64,
    pub raw_damage: f64,
}

/// 伤害结果（↔ damage_core::DamageResult）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct DamageResultDto {
    pub damage: i32,
    pub hp_percent: f64,
    pub breakdown: DamageBreakdownDto,
}

/// 双向伤害计算结果（↔ damage_core::BothDirectionsDamageResult；wasm 侧消费）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct BothDirectionsDamageResultDto {
    pub my_to_enemy: DamageResultDto,
    pub enemy_to_my: DamageResultDto,
}

/// 星陨印记引爆分步结果（↔ damage_core::StarfallMarkBreakdown）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct StarfallMarkBreakdownDto {
    pub stacks: i32,
    pub power: i32,
    pub attack_value: i32,
    pub defense_value: i32,
    /// 攻击方战斗内等级（CORR-BATTLE-072：引爆吃等级系数）。
    pub attacker_level: i32,
    /// 等级系数 (0.45L+10)/41（60 级 = 37/41）。
    pub level_coefficient: f64,
    pub attack_increase_rate: f64,
    pub defense_decrease_rate: f64,
    pub defense_increase_rate: f64,
    pub attack_decrease_rate: f64,
    pub attack_correction: f64,
    pub defense_correction: f64,
    pub attack_defense_rank_modifier: f64,
    pub type_modifier: f64,
    pub damage_reduce: f64,
    pub raw_damage: f64,
}

/// 星陨印记引爆结果（↔ damage_core::StarfallMarkResult）。
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct StarfallMarkResultDto {
    pub damage: i32,
    pub hp_percent: f64,
    pub breakdown: StarfallMarkBreakdownDto,
}

// ── 反推域 DTO（ADR-097 P1，2026-10-11）──
// ↔ damage_core::stat_reverse / damage_reverse；wasm 先行直通导出，
// ffi 镜像（Android）后续批次复用同一 DTO 层（单点字段定义）。

/// 单属性反解候选的**性格方向**（↔ stat_reverse::NatureDirection）。
///
/// serde 形状 = 小写字符串（"up"/"neutral"/"down"）；未知值兜底 Neutral
/// （对齐本层枚举兜底惯例）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum NatureDirectionDto {
    Up,
    Down,
    /// 未知方向兜底（#[serde(other)] 须为最后一个变体）。
    #[serde(other)]
    Neutral,
}

/// 单属性反解候选（↔ stat_reverse::StatCandidate）：(个体值, 性格方向)。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct StatCandidateDto {
    pub iv: i32,
    pub direction: NatureDirectionDto,
}

/// 整只反解解（↔ stat_reverse::NatureSolution）：一种与全部观测一致的合法性格
/// + 逐属性可行个体值。
///
/// `per_stat_ivs` 固定 6 元素、与 STAT_ORDER 同序
/// （hp/attack/magic_attack/defense/magic_defense/speed）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NatureSolutionDto {
    pub nature: NatureModifierDto,
    pub per_stat_ivs: [Vec<i32>; 6],
}

/// 信念解集 → 逐属性两极总属性区间（↔ stat_reverse::belief_stat_extremes 出参）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct BeliefExtremesDto {
    pub min: PetStatsDto,
    pub max: PetStatsDto,
}

// ── DTO ↔ damage_core 互转（单点实现） ──

impl From<damage_core::PetStats> for PetStatsDto {
    fn from(s: damage_core::PetStats) -> Self {
        Self {
            hp: s.hp,
            attack: s.attack,
            magic_attack: s.magic_attack,
            defense: s.defense,
            magic_defense: s.magic_defense,
            speed: s.speed,
        }
    }
}

impl From<PetStatsDto> for damage_core::PetStats {
    fn from(s: PetStatsDto) -> Self {
        damage_core::PetStats::new(s.hp, s.attack, s.magic_attack, s.defense, s.magic_defense, s.speed)
    }
}

impl From<damage_core::PetBaseStats> for PetBaseStatsDto {
    fn from(s: damage_core::PetBaseStats) -> Self {
        Self {
            hp: s.hp,
            attack: s.attack,
            magic_attack: s.magic_attack,
            defense: s.defense,
            magic_defense: s.magic_defense,
            speed: s.speed,
        }
    }
}

impl From<PetBaseStatsDto> for damage_core::PetBaseStats {
    fn from(s: PetBaseStatsDto) -> Self {
        damage_core::PetBaseStats::new(s.hp, s.attack, s.magic_attack, s.defense, s.magic_defense, s.speed)
    }
}

impl From<damage_core::IndividualValues> for IndividualValuesDto {
    fn from(v: damage_core::IndividualValues) -> Self {
        Self {
            hp: v.hp,
            attack: v.attack,
            magic_attack: v.magic_attack,
            defense: v.defense,
            magic_defense: v.magic_defense,
            speed: v.speed,
        }
    }
}

impl From<IndividualValuesDto> for damage_core::IndividualValues {
    fn from(v: IndividualValuesDto) -> Self {
        damage_core::IndividualValues::new(v.hp, v.attack, v.magic_attack, v.defense, v.magic_defense, v.speed)
    }
}

impl From<damage_core::SkillCategory> for SkillCategoryDto {
    fn from(c: damage_core::SkillCategory) -> Self {
        match c {
            damage_core::SkillCategory::Physical => Self::Physical,
            damage_core::SkillCategory::Magical => Self::Magical,
        }
    }
}

impl From<SkillCategoryDto> for damage_core::SkillCategory {
    fn from(c: SkillCategoryDto) -> Self {
        match c {
            SkillCategoryDto::Physical => damage_core::SkillCategory::Physical,
            SkillCategoryDto::Magical => damage_core::SkillCategory::Magical,
        }
    }
}

impl From<damage_core::RoundingMode> for RoundingModeDto {
    fn from(m: damage_core::RoundingMode) -> Self {
        match m {
            damage_core::RoundingMode::Normal => Self::Normal,
            damage_core::RoundingMode::Floor => Self::Floor,
            damage_core::RoundingMode::Ceil => Self::Ceil,
        }
    }
}

impl From<RoundingModeDto> for damage_core::RoundingMode {
    fn from(m: RoundingModeDto) -> Self {
        match m {
            RoundingModeDto::Normal => damage_core::RoundingMode::Normal,
            RoundingModeDto::Floor => damage_core::RoundingMode::Floor,
            RoundingModeDto::Ceil => damage_core::RoundingMode::Ceil,
        }
    }
}

impl From<damage_core::NatureModifier> for NatureModifierDto {
    fn from(n: damage_core::NatureModifier) -> Self {
        Self {
            increased: n.increased_stat.map(crate::parse::stat_type_name),
            decreased: n.decreased_stat.map(crate::parse::stat_type_name),
        }
    }
}

impl From<NatureModifierDto> for damage_core::NatureModifier {
    fn from(n: NatureModifierDto) -> Self {
        damage_core::NatureModifier::new(
            n.increased.as_deref().and_then(crate::parse::parse_stat_type),
            n.decreased.as_deref().and_then(crate::parse::parse_stat_type),
        )
    }
}

impl From<damage_core::Skill> for SkillDto {
    fn from(s: damage_core::Skill) -> Self {
        Self {
            name: s.name,
            base_power: s.base_power,
            category: s.category.into(),
        }
    }
}

impl From<SkillDto> for damage_core::Skill {
    fn from(s: SkillDto) -> Self {
        damage_core::Skill::new(&s.name, s.base_power, s.category.into())
    }
}

impl From<damage_core::BattleContext> for BattleContextDto {
    fn from(c: damage_core::BattleContext) -> Self {
        Self {
            attacker_level: c.attacker_level,
            fixed_power_delta: c.fixed_power_delta,
            power_percent_delta: c.power_percent_delta,
            trait_power_percent_delta: c.trait_power_percent_delta,
            same_type_modifier: c.same_type_modifier,
            type_modifier: c.type_modifier,
            attack_defense_rank_modifier: c.attack_defense_rank_modifier,
            final_modifier: c.final_modifier,
            rounding_mode: c.rounding_mode.into(),
            bloodline_type: c.bloodline_type,
            bloodline_element: c.bloodline_element,
        }
    }
}

impl From<BattleContextDto> for damage_core::BattleContext {
    fn from(c: BattleContextDto) -> Self {
        damage_core::BattleContext::new(
            c.attacker_level,
            c.fixed_power_delta,
            c.power_percent_delta,
            c.trait_power_percent_delta,
            c.same_type_modifier,
            c.type_modifier,
            c.attack_defense_rank_modifier,
            c.final_modifier,
            c.rounding_mode.into(),
        )
        .with_bloodline(c.bloodline_type, c.bloodline_element)
    }
}

impl From<damage_core::DamageBreakdown> for DamageBreakdownDto {
    fn from(b: damage_core::DamageBreakdown) -> Self {
        Self {
            base_power_zone: b.base_power_zone,
            effective_power: b.effective_power,
            display_power: b.display_power,
            attack_value: b.attack_value,
            defense_value: b.defense_value,
            level_coefficient: b.level_coefficient,
            raw_damage: b.raw_damage,
        }
    }
}

impl From<DamageBreakdownDto> for damage_core::DamageBreakdown {
    fn from(b: DamageBreakdownDto) -> Self {
        damage_core::DamageBreakdown {
            base_power_zone: b.base_power_zone,
            effective_power: b.effective_power,
            display_power: b.display_power,
            attack_value: b.attack_value,
            defense_value: b.defense_value,
            level_coefficient: b.level_coefficient,
            raw_damage: b.raw_damage,
        }
    }
}

impl From<damage_core::DamageResult> for DamageResultDto {
    fn from(r: damage_core::DamageResult) -> Self {
        Self {
            damage: r.damage,
            hp_percent: r.hp_percent,
            breakdown: r.breakdown.into(),
        }
    }
}

impl From<DamageResultDto> for damage_core::DamageResult {
    fn from(r: DamageResultDto) -> Self {
        damage_core::DamageResult {
            damage: r.damage,
            hp_percent: r.hp_percent,
            breakdown: r.breakdown.into(),
        }
    }
}

impl From<damage_core::BothDirectionsDamageResult> for BothDirectionsDamageResultDto {
    fn from(r: damage_core::BothDirectionsDamageResult) -> Self {
        Self {
            my_to_enemy: r.my_to_enemy.into(),
            enemy_to_my: r.enemy_to_my.into(),
        }
    }
}

impl From<BothDirectionsDamageResultDto> for damage_core::BothDirectionsDamageResult {
    fn from(r: BothDirectionsDamageResultDto) -> Self {
        damage_core::BothDirectionsDamageResult {
            my_to_enemy: r.my_to_enemy.into(),
            enemy_to_my: r.enemy_to_my.into(),
        }
    }
}

impl From<damage_core::StarfallMarkBreakdown> for StarfallMarkBreakdownDto {
    fn from(b: damage_core::StarfallMarkBreakdown) -> Self {
        Self {
            stacks: b.stacks,
            power: b.power,
            attack_value: b.attack_value,
            defense_value: b.defense_value,
            attacker_level: b.attacker_level,
            level_coefficient: b.level_coefficient,
            attack_increase_rate: b.attack_increase_rate,
            defense_decrease_rate: b.defense_decrease_rate,
            defense_increase_rate: b.defense_increase_rate,
            attack_decrease_rate: b.attack_decrease_rate,
            attack_correction: b.attack_correction,
            defense_correction: b.defense_correction,
            attack_defense_rank_modifier: b.attack_defense_rank_modifier,
            type_modifier: b.type_modifier,
            damage_reduce: b.damage_reduce,
            raw_damage: b.raw_damage,
        }
    }
}

impl From<StarfallMarkBreakdownDto> for damage_core::StarfallMarkBreakdown {
    fn from(b: StarfallMarkBreakdownDto) -> Self {
        damage_core::StarfallMarkBreakdown {
            stacks: b.stacks,
            power: b.power,
            attack_value: b.attack_value,
            defense_value: b.defense_value,
            attacker_level: b.attacker_level,
            level_coefficient: b.level_coefficient,
            attack_increase_rate: b.attack_increase_rate,
            defense_decrease_rate: b.defense_decrease_rate,
            defense_increase_rate: b.defense_increase_rate,
            attack_decrease_rate: b.attack_decrease_rate,
            attack_correction: b.attack_correction,
            defense_correction: b.defense_correction,
            attack_defense_rank_modifier: b.attack_defense_rank_modifier,
            type_modifier: b.type_modifier,
            damage_reduce: b.damage_reduce,
            raw_damage: b.raw_damage,
        }
    }
}

impl From<damage_core::StarfallMarkResult> for StarfallMarkResultDto {
    fn from(r: damage_core::StarfallMarkResult) -> Self {
        Self {
            damage: r.damage,
            hp_percent: r.hp_percent,
            breakdown: r.breakdown.into(),
        }
    }
}

impl From<StarfallMarkResultDto> for damage_core::StarfallMarkResult {
    fn from(r: StarfallMarkResultDto) -> Self {
        damage_core::StarfallMarkResult {
            damage: r.damage,
            hp_percent: r.hp_percent,
            breakdown: r.breakdown.into(),
        }
    }
}

// ── 反推域互转（单点实现；speed 维 SpeedOrdering 不进 DTO，由调用方字符串解析）──

impl From<damage_core::stat_reverse::NatureDirection> for NatureDirectionDto {
    fn from(d: damage_core::stat_reverse::NatureDirection) -> Self {
        match d {
            damage_core::stat_reverse::NatureDirection::Up => Self::Up,
            damage_core::stat_reverse::NatureDirection::Neutral => Self::Neutral,
            damage_core::stat_reverse::NatureDirection::Down => Self::Down,
        }
    }
}

impl From<NatureDirectionDto> for damage_core::stat_reverse::NatureDirection {
    fn from(d: NatureDirectionDto) -> Self {
        match d {
            NatureDirectionDto::Up => Self::Up,
            NatureDirectionDto::Neutral => Self::Neutral,
            NatureDirectionDto::Down => Self::Down,
        }
    }
}

impl From<damage_core::stat_reverse::StatCandidate> for StatCandidateDto {
    fn from(c: damage_core::stat_reverse::StatCandidate) -> Self {
        Self {
            iv: c.iv,
            direction: c.direction.into(),
        }
    }
}

impl From<StatCandidateDto> for damage_core::stat_reverse::StatCandidate {
    fn from(c: StatCandidateDto) -> Self {
        Self {
            iv: c.iv,
            direction: c.direction.into(),
        }
    }
}

impl From<damage_core::stat_reverse::NatureSolution> for NatureSolutionDto {
    fn from(s: damage_core::stat_reverse::NatureSolution) -> Self {
        Self {
            nature: s.nature.into(),
            per_stat_ivs: s.per_stat_ivs,
        }
    }
}

impl From<NatureSolutionDto> for damage_core::stat_reverse::NatureSolution {
    fn from(s: NatureSolutionDto) -> Self {
        Self {
            nature: s.nature.into(),
            per_stat_ivs: s.per_stat_ivs,
        }
    }
}

// ── PVE 野怪性格推算域（↔ damage_core::pve_nature_inference，2026-10-25 公式 v2）──

/// 先手关系观测（↔ stat_reverse::SpeedOrdering）。
///
/// serde 形状 = 小写字符串（"enemy_first"/"our_first"）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpeedOrderingDto {
    EnemyFirst,
    OurFirst,
}

/// 技能观测参数（↔ pve_nature_inference::ObservedSkill）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PveObservedSkillDto {
    pub name: String,
    pub power: i32,
    pub category: SkillCategoryDto,
    /// 攻击方本系加成（true ⇒ 1.25）。
    pub same_type: bool,
    /// 克制倍率（调用方查克制表折算）。
    pub type_modifier: f64,
    /// 攻防等级系数（对局时刻冻结；未知传 1.0）。
    #[serde(default = "one_f64")]
    pub attack_defense_rank_modifier: f64,
    /// 最终乘区（对局时刻冻结；未知传 1.0）。
    #[serde(default = "one_f64")]
    pub final_modifier: f64,
    /// 固定威力增减区（骰子巧劲/强力巧劲等；未知传 0）。
    #[serde(default)]
    pub fixed_power_delta: i32,
}

fn one_f64() -> f64 {
    1.0
}

/// 观测类型（↔ pve_nature_inference::PveObservation）。
///
/// serde 形状 = tagged（`kind` 字段：`our_skill_damage` / `wild_skill_damage` /
/// `speed_ordering` / `wild_hp_total` / `wild_hp_percent`），多条并存逐条增量收窄。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum PveObservationDto {
    OurSkillDamage {
        /// 我方等级（伤害等级系数用）。
        our_level: i32,
        /// 我方面板攻击值（按技能类别给物攻/魔攻）。
        our_offensive_stat: i32,
        skill: PveObservedSkillDto,
        observed_damage: i32,
    },
    WildSkillDamage {
        /// 我方面板防御值（按技能类别给物防/魔防）。
        our_defensive_stat: i32,
        skill: PveObservedSkillDto,
        observed_damage: i32,
    },
    SpeedOrdering {
        /// 我方结算时刻有效速度。
        our_speed: i32,
        ordering: SpeedOrderingDto,
    },
    WildHpTotal {
        observed_hp: i32,
    },
    /// 野怪 HP 百分比观测（整数百分比显示 × 累计伤害；2026-11-05）。
    WildHpPercent {
        /// 截至该观测时刻我方累计实际伤害。
        our_damage_cumulative: i32,
        /// 血条显示的整数剩余百分比（1~99）。
        remaining_percent: i32,
    },
}

/// 推算输入（↔ pve_nature_inference::PveInferenceInput）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PveInferenceInputDto {
    pub wild_base: PetBaseStatsDto,
    pub wild_level: i32,
    /// 野怪最大生命倍率（奇遇精灵 1.5 / 普通 1.0；缺省 1.0，2026-11-06）。
    #[serde(default = "one_f64")]
    pub wild_hp_multiplier: f64,
    pub observations: Vec<PveObservationDto>,
}

/// 单性格判定（↔ pve_nature_inference::PveNatureVerdict）。
///
/// `per_stat_raw_ivs` 固定 6 元素、与 STAT_ORDER 同序；域 {0,7,8,9,10}，
/// 全长 = 该维未被约束；空 = 该性格被排除。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PveNatureVerdictDto {
    pub nature: NatureModifierDto,
    pub compatible: bool,
    /// 排除依据：排除该性格的观测下标（兼容时 null）。
    pub excluded_by: Option<usize>,
    pub per_stat_raw_ivs: [Vec<i32>; 6],
}

/// 推算输出（↔ pve_nature_inference::PveInferenceOutput）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PveInferenceOutputDto {
    pub verdicts: Vec<PveNatureVerdictDto>,
    /// 逐观测矛盾自解释（空 = 无矛盾）。
    pub observation_diagnostics: Vec<String>,
    /// 尚未被约束的维度（英文枚举名，建议补充观测方向）。
    pub unconstrained_stats: Vec<String>,
}

// ── 奇遇壳子性格推算（2026-11-07 · ADR-310/311）──
//
// 与普通野怪路径并列：壳子**没有个体**（无逐维可行个体）、**没有成长**、
// 性格恒 ±10%，生命由形态决定（不吃 `wild_hp_multiplier`）。
//
// 🔴 **硬规则**：本 DTO **不包含任何引擎预测伤害**。前端物理上拿不到预测值，
// 用户也就无法把预测值抄进「实测伤害」输入框——否则收到的「实测」会变成模型
// 回声，标定数据被静默污染（L1-019）。预测值只存在于 Core 的
// `ShellObservationFit`，不进边界。

/// 壳子推算输入（↔ shell_inference::ShellInferenceInput）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShellInferenceInputDto {
    /// 野怪**本体**六维（K 公式的分母与六维和）。
    pub wild_base: PetBaseStatsDto,
    /// 野怪**终态**六维（K 公式的分子；无进化则与 `wild_base` 相同）。
    #[serde(default)]
    pub final_base: Option<PetBaseStatsDto>,
    pub wild_level: i32,
    /// 壳子类型（界面下拉原文：`常规` / `污染` / `奇异` / `异色` / `破盒`）。
    ///
    /// 只有「异色」「破盒」改生命公式，其余按常规（污染/奇异无实测生命差异）。
    #[serde(default)]
    pub shell_kind: String,
    pub observations: Vec<PveObservationDto>,
}

/// 单性格判定（↔ shell_inference::ShellNatureVerdict）。
///
/// 与普通野怪不同：**没有** `per_stat_raw_ivs`（壳子不存在个体）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShellNatureVerdictDto {
    pub nature: NatureModifierDto,
    pub compatible: bool,
    /// 排除依据：排除该性格的观测下标（兼容时 null）。
    pub excluded_by: Option<usize>,
}

/// 壳子推算输出（↔ shell_inference::ShellInferenceOutput）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ShellInferenceOutputDto {
    pub verdicts: Vec<ShellNatureVerdictDto>,
    /// 逐观测矛盾自解释（空 = 无矛盾）。
    pub observation_diagnostics: Vec<String>,
    /// 尚未被约束的维度（英文枚举名，建议补充观测方向）。
    pub unconstrained_stats: Vec<String>,
    /// 显式不支持项（当前恒含速度维；禁止当作「该维无约束」）。
    pub unsupported: Vec<String>,
    /// 输入非法原因（非空时 `verdicts` 为空，**禁止**解读为「全部性格被排除」）。
    pub input_error: Option<String>,
    /// 成功复现观测的条数（只给计数，不给预测值）。
    pub consistent_observation_count: usize,
}

// ── 奇遇壳子性格推算（2026-11-07）──

impl From<ShellInferenceInputDto> for damage_core::shell_inference::ShellInferenceInput {
    fn from(i: ShellInferenceInputDto) -> Self {
        let wild_base: damage_core::PetBaseStats = i.wild_base.into();
        let final_base: damage_core::PetBaseStats =
            i.final_base.map(Into::into).unwrap_or(wild_base);
        Self {
            wild_base,
            final_base,
            wild_level: i.wild_level,
            form: damage_core::shell_panel::hp_form_of_kind(&i.shell_kind),
            observations: i.observations.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<damage_core::shell_inference::ShellNatureVerdict> for ShellNatureVerdictDto {
    fn from(v: damage_core::shell_inference::ShellNatureVerdict) -> Self {
        Self {
            nature: v.nature.into(),
            compatible: v.compatible,
            excluded_by: v.excluded_by,
        }
    }
}

impl From<damage_core::shell_inference::ShellInferenceOutput> for ShellInferenceOutputDto {
    fn from(o: damage_core::shell_inference::ShellInferenceOutput) -> Self {
        // 注意：`o.fits` 里的**预测值故意不映射**（硬规则：预测伤害不进边界）。
        // 只透出「有几条观测至少被一档性格复现」，供 UI 说明约束强度。
        let consistent_observation_count = o.fits.len();
        Self {
            verdicts: o.verdicts.into_iter().map(Into::into).collect(),
            observation_diagnostics: o.observation_diagnostics,
            unconstrained_stats: o
                .unconstrained_stats
                .into_iter()
                .map(crate::parse::stat_type_name)
                .collect(),
            unsupported: o.unsupported,
            input_error: o.input_error,
            consistent_observation_count,
        }
    }
}

// ── 验证规划器 ──

/// 验证规划：我方一条已配置候选（↔ pve_nature_inference::VerificationCandidate）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VerificationCandidateDto {
    /// UI 回指用（配置 id / 'manual'）。
    pub id: String,
    pub name: String,
    pub base: PetBaseStatsDto,
    pub level: i32,
    pub breakthrough_stage: i32,
    pub growth_level: i32,
    pub nature: NatureModifierDto,
    pub raw_ivs: IndividualValuesDto,
    /// 可用攻击技能（调用方已折算本系/克制）。
    #[serde(default)]
    pub skills: Vec<PveObservedSkillDto>,
}

/// 验证规划输入（↔ pve_nature_inference::NatureVerificationInput）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NatureVerificationInputDto {
    pub wild_base: PetBaseStatsDto,
    pub wild_level: i32,
    pub target_nature: NatureModifierDto,
    pub candidates: Vec<VerificationCandidateDto>,
}

/// 单维判定手段（↔ pve_nature_inference::VerificationMethod）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VerificationMethodDto {
    SpeedOrdering,
    OurSkillDamage,
    WildSkillDamage,
    WildHpTotal,
}

/// 单维验证方案（↔ pve_nature_inference::StatVerificationPlan）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct StatVerificationPlanDto {
    /// 英文枚举名（hp/attack/...）。
    pub stat: String,
    pub method: VerificationMethodDto,
    /// 目标性格下该维方向：1=提升 / 0=中性 / -1=降低。
    pub direction: i32,
    pub target_values: Vec<i32>,
    pub other_values: Vec<i32>,
    pub discriminating: bool,
    pub margin: i32,
    pub skill_index: Option<usize>,
    /// 建议技能名（展示；与 skill_index 同源）。
    pub skill_name: Option<String>,
    pub our_speed_window: Option<[i32; 2]>,
}

/// 单条候选的推荐结果（↔ pve_nature_inference::VerificationRecommendation）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VerificationRecommendationDto {
    pub candidate_id: String,
    pub candidate_name: String,
    pub stats: PetStatsDto,
    pub plans: Vec<StatVerificationPlanDto>,
    pub covers_increased: bool,
    pub covers_decreased: bool,
    pub score: i32,
}

/// 野怪某一维在性格三方向下的可达区间（↔ pve_nature_inference::WildStatRange）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct WildStatRangeDto {
    pub stat: String,
    pub up: [i32; 2],
    pub neutral: [i32; 2],
    pub down: [i32; 2],
}

/// 验证规划输出（↔ pve_nature_inference::NatureVerificationOutput）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct NatureVerificationOutputDto {
    pub wild_ranges: Vec<WildStatRangeDto>,
    /// 已按 score 降序。
    pub recommendations: Vec<VerificationRecommendationDto>,
}

impl From<damage_core::stat_reverse::SpeedOrdering> for SpeedOrderingDto {
    fn from(o: damage_core::stat_reverse::SpeedOrdering) -> Self {
        match o {
            damage_core::stat_reverse::SpeedOrdering::EnemyFirst => Self::EnemyFirst,
            damage_core::stat_reverse::SpeedOrdering::OurFirst => Self::OurFirst,
        }
    }
}

impl From<SpeedOrderingDto> for damage_core::stat_reverse::SpeedOrdering {
    fn from(o: SpeedOrderingDto) -> Self {
        match o {
            SpeedOrderingDto::EnemyFirst => Self::EnemyFirst,
            SpeedOrderingDto::OurFirst => Self::OurFirst,
        }
    }
}

impl From<PveObservedSkillDto> for damage_core::pve_nature_inference::ObservedSkill {
    fn from(s: PveObservedSkillDto) -> Self {
        Self {
            name: s.name,
            power: s.power,
            category: match s.category {
                SkillCategoryDto::Physical => damage_core::SkillCategory::Physical,
                SkillCategoryDto::Magical => damage_core::SkillCategory::Magical,
            },
            same_type: s.same_type,
            type_modifier: s.type_modifier,
            attack_defense_rank_modifier: s.attack_defense_rank_modifier,
            final_modifier: s.final_modifier,
            fixed_power_delta: s.fixed_power_delta,
        }
    }
}

impl From<PveObservationDto> for damage_core::pve_nature_inference::PveObservation {
    fn from(o: PveObservationDto) -> Self {
        match o {
            PveObservationDto::OurSkillDamage {
                our_level,
                our_offensive_stat,
                skill,
                observed_damage,
            } => Self::OurSkillDamage {
                our_level,
                our_offensive_stat,
                skill: skill.into(),
                observed_damage,
            },
            PveObservationDto::WildSkillDamage {
                our_defensive_stat,
                skill,
                observed_damage,
            } => Self::WildSkillDamage {
                our_defensive_stat,
                skill: skill.into(),
                observed_damage,
            },
            PveObservationDto::SpeedOrdering { our_speed, ordering } => {
                Self::SpeedOrdering { our_speed, ordering: ordering.into() }
            }
            PveObservationDto::WildHpTotal { observed_hp } => Self::WildHpTotal { observed_hp },
            PveObservationDto::WildHpPercent {
                our_damage_cumulative,
                remaining_percent,
            } => Self::WildHpPercent {
                our_damage_cumulative,
                remaining_percent,
            },
        }
    }
}

impl From<PveInferenceInputDto> for damage_core::pve_nature_inference::PveInferenceInput {
    fn from(i: PveInferenceInputDto) -> Self {
        Self {
            wild_base: i.wild_base.into(),
            wild_level: i.wild_level,
            wild_hp_multiplier: i.wild_hp_multiplier,
            observations: i.observations.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<damage_core::pve_nature_inference::PveNatureVerdict> for PveNatureVerdictDto {
    fn from(v: damage_core::pve_nature_inference::PveNatureVerdict) -> Self {
        Self {
            nature: v.nature.into(),
            compatible: v.compatible,
            excluded_by: v.excluded_by,
            per_stat_raw_ivs: v.per_stat_raw_ivs,
        }
    }
}

impl From<damage_core::pve_nature_inference::PveInferenceOutput> for PveInferenceOutputDto {
    fn from(o: damage_core::pve_nature_inference::PveInferenceOutput) -> Self {
        Self {
            verdicts: o.verdicts.into_iter().map(Into::into).collect(),
            observation_diagnostics: o.observation_diagnostics,
            unconstrained_stats: o
                .unconstrained_stats
                .into_iter()
                .map(crate::parse::stat_type_name)
                .collect(),
        }
    }
}

// ── 验证规划器（2026-10-26）──

impl From<VerificationCandidateDto>
    for damage_core::pve_nature_inference::VerificationCandidate
{
    fn from(c: VerificationCandidateDto) -> Self {
        Self {
            id: c.id,
            name: c.name,
            base: c.base.into(),
            level: c.level,
            breakthrough_stage: c.breakthrough_stage,
            growth_level: c.growth_level,
            nature: c.nature.into(),
            raw_ivs: c.raw_ivs.into(),
            skills: c.skills.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<NatureVerificationInputDto>
    for damage_core::pve_nature_inference::NatureVerificationInput
{
    fn from(i: NatureVerificationInputDto) -> Self {
        Self {
            wild_base: i.wild_base.into(),
            wild_level: i.wild_level,
            target_nature: i.target_nature.into(),
            candidates: i.candidates.into_iter().map(Into::into).collect(),
        }
    }
}

impl From<damage_core::pve_nature_inference::VerificationMethod> for VerificationMethodDto {
    fn from(m: damage_core::pve_nature_inference::VerificationMethod) -> Self {
        use damage_core::pve_nature_inference::VerificationMethod as M;
        match m {
            M::SpeedOrdering => Self::SpeedOrdering,
            M::OurSkillDamage => Self::OurSkillDamage,
            M::WildSkillDamage => Self::WildSkillDamage,
            M::WildHpTotal => Self::WildHpTotal,
        }
    }
}

impl From<damage_core::pve_nature_inference::StatVerificationPlan> for StatVerificationPlanDto {
    fn from(p: damage_core::pve_nature_inference::StatVerificationPlan) -> Self {
        Self {
            stat: crate::parse::stat_type_name(p.stat),
            method: p.method.into(),
            direction: p.direction,
            target_values: p.target_values,
            other_values: p.other_values,
            discriminating: p.discriminating,
            margin: p.margin,
            skill_index: p.skill_index,
            skill_name: p.skill_name,
            our_speed_window: p.our_speed_window,
        }
    }
}

impl From<damage_core::pve_nature_inference::VerificationRecommendation>
    for VerificationRecommendationDto
{
    fn from(r: damage_core::pve_nature_inference::VerificationRecommendation) -> Self {
        Self {
            candidate_id: r.candidate_id,
            candidate_name: r.candidate_name,
            stats: r.stats.into(),
            plans: r.plans.into_iter().map(Into::into).collect(),
            covers_increased: r.covers_increased,
            covers_decreased: r.covers_decreased,
            score: r.score,
        }
    }
}

impl From<damage_core::pve_nature_inference::WildStatRange> for WildStatRangeDto {
    fn from(r: damage_core::pve_nature_inference::WildStatRange) -> Self {
        Self {
            stat: crate::parse::stat_type_name(r.stat),
            up: r.up,
            neutral: r.neutral,
            down: r.down,
        }
    }
}

impl From<damage_core::pve_nature_inference::NatureVerificationOutput>
    for NatureVerificationOutputDto
{
    fn from(o: damage_core::pve_nature_inference::NatureVerificationOutput) -> Self {
        Self {
            wild_ranges: o.wild_ranges.into_iter().map(Into::into).collect(),
            recommendations: o.recommendations.into_iter().map(Into::into).collect(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// DTO ↔ core 往返一致（迁移自 wasm test_dto_roundtrip_pet_stats）。
    #[test]
    fn test_dto_roundtrip_pet_stats() {
        let stats = damage_core::PetStats::new(391, 181, 150, 120, 130, 200);
        let back: damage_core::PetStats = PetStatsDto::from(stats).into();
        assert_eq!(back.hp, 391);
        assert_eq!(back.speed, 200);
    }

    /// wasm 线上 JSON 契约：枚举小写字符串、未知值兜底（Physical / Normal）。
    #[test]
    fn test_serde_enum_shapes_and_fallbacks() {
        let cat: SkillCategoryDto = serde_json::from_str("\"magical\"").unwrap();
        assert_eq!(cat, SkillCategoryDto::Magical);
        let cat: SkillCategoryDto = serde_json::from_str("\"unknown\"").unwrap();
        assert_eq!(cat, SkillCategoryDto::Physical, "未知分类应兜底 Physical");
        let rm: RoundingModeDto = serde_json::from_str("\"floor\"").unwrap();
        assert_eq!(rm, RoundingModeDto::Floor);
        let rm: RoundingModeDto = serde_json::from_str("\"unknown\"").unwrap();
        assert_eq!(rm, RoundingModeDto::Normal, "未知取整应兜底 Normal");
        assert_eq!(
            serde_json::to_string(&RoundingModeDto::Ceil).unwrap(),
            "\"ceil\""
        );
    }

    /// BattleContextDto 血脉字段 serde default（wasm 旧入参无该键 → 解析零破坏）。
    #[test]
    fn test_battle_context_bloodline_defaults() {
        let json = r#"{"attacker_level":100,"fixed_power_delta":0,"power_percent_delta":0.0,
            "trait_power_percent_delta":0.0,"same_type_modifier":1.5,"type_modifier":2.0,
            "attack_defense_rank_modifier":1.0,"final_modifier":1.0,"rounding_mode":"normal"}"#;
        let ctx: BattleContextDto = serde_json::from_str(json).unwrap();
        assert_eq!(ctx.bloodline_type, None);
        assert_eq!(ctx.bloodline_element, None);
        let core: damage_core::BattleContext = ctx.into();
        assert_eq!(core.attacker_level, 100);
    }

    /// 反推域 DTO serde 往返 + 枚举兜底（ADR-097 P1）：
    /// NatureSolutionDto 是信念解集跨边界（wasm in/out）的载体，往返必须无损；
    /// NatureDirectionDto 未知值兜底 Neutral（对齐本层惯例）。
    #[test]
    fn test_reverse_dto_roundtrip_and_fallbacks() {
        let cand: StatCandidateDto = serde_json::from_str(r#"{"iv":31,"direction":"up"}"#).unwrap();
        assert_eq!(cand.iv, 31);
        assert_eq!(cand.direction, NatureDirectionDto::Up);
        let fallback: StatCandidateDto =
            serde_json::from_str(r#"{"iv":0,"direction":"unknown"}"#).unwrap();
        assert_eq!(fallback.direction, NatureDirectionDto::Neutral, "未知方向兜底 Neutral");

        let sol = NatureSolutionDto {
            nature: NatureModifierDto {
                increased: Some("attack".into()),
                decreased: Some("defense".into()),
            },
            per_stat_ivs: [
                vec![0, 1],
                vec![31],
                vec![],
                vec![],
                vec![],
                vec![],
            ],
        };
        let json = serde_json::to_string(&sol).unwrap();
        let back: NatureSolutionDto = serde_json::from_str(&json).unwrap();
        assert_eq!(back, sol, "NatureSolutionDto serde 往返应无损");
        // core 类型互转单点往返
        let core: damage_core::stat_reverse::NatureSolution = sol.clone().into();
        let dto_again: NatureSolutionDto = core.into();
        assert_eq!(dto_again, sol, "DTO ↔ core 互转应无损");
    }
}
