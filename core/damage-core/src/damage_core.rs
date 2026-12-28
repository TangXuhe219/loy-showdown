// ──────────────────────────────────────────────
//  枚举定义
// ──────────────────────────────────────────────

/// 技能分类：物攻 / 魔攻。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SkillCategory {
    Physical,
    Magical,
}

/// 六项属性类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StatType {
    Hp,
    Attack,
    MagicAttack,
    Defense,
    MagicDefense,
    Speed,
}

/// 取整模式。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum RoundingMode {
    Normal, // 四舍五入
    Floor,  // 向下取整
    Ceil,   // 向上取整
}

/// 克制效果。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TypeEffectiveness {
    Normal, // 普通（1x）
    Weak,   // 克制（2x）
    Resist, // 抵抗（0.5x）
}

// ──────────────────────────────────────────────
//  数据模型
// ──────────────────────────────────────────────

/// 精灵种族值。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PetBaseStats {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}

impl PetBaseStats {
    pub const fn new(
        hp: i32,
        attack: i32,
        magic_attack: i32,
        defense: i32,
        magic_defense: i32,
        speed: i32,
    ) -> Self {
        Self {
            hp,
            attack,
            magic_attack,
            defense,
            magic_defense,
            speed,
        }
    }

    /// 六维种族值之和。
    pub fn total(&self) -> i32 {
        self.hp
            + self.attack
            + self.magic_attack
            + self.defense
            + self.magic_defense
            + self.speed
    }
}

/// 个体值。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct IndividualValues {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}

impl IndividualValues {
    pub const fn new(
        hp: i32,
        attack: i32,
        magic_attack: i32,
        defense: i32,
        magic_defense: i32,
        speed: i32,
    ) -> Self {
        Self {
            hp,
            attack,
            magic_attack,
            defense,
            magic_defense,
            speed,
        }
    }

    /// 平衡后最大个体值（默认 60）。
    pub const fn balanced_max() -> Self {
        Self {
            hp: 60,
            attack: 60,
            magic_attack: 60,
            defense: 60,
            magic_defense: 60,
            speed: 60,
        }
    }
}

/// 性格修正。
///
/// 提升一项属性 20%，降低一项属性 10%。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NatureModifier {
    pub increased_stat: Option<StatType>,
    pub decreased_stat: Option<StatType>,
}

impl NatureModifier {
    pub const fn new(
        increased_stat: Option<StatType>,
        decreased_stat: Option<StatType>,
    ) -> Self {
        Self {
            increased_stat,
            decreased_stat,
        }
    }

    /// 中性性格（无修正）。
    pub const fn neutral() -> Self {
        Self {
            increased_stat: None,
            decreased_stat: None,
        }
    }

    /// 获取某属性的修正系数。
    ///
    /// - 提升属性：+0.2
    /// - 降低属性：-0.1
    /// - 其他属性：0.0
    pub fn modifier_for(&self, stat: StatType) -> f64 {
        if self.increased_stat == Some(stat) {
            0.2
        } else if self.decreased_stat == Some(stat) {
            -0.1
        } else {
            0.0
        }
    }
}

/// 精灵的实际战斗属性。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct PetStats {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}

impl PetStats {
    pub const fn new(
        hp: i32,
        attack: i32,
        magic_attack: i32,
        defense: i32,
        magic_defense: i32,
        speed: i32,
    ) -> Self {
        Self {
            hp,
            attack,
            magic_attack,
            defense,
            magic_defense,
            speed,
        }
    }
}

/// 技能信息。
#[derive(Debug, Clone, PartialEq)]
pub struct Skill {
    pub name: String,
    pub base_power: i32,
    pub category: SkillCategory,
}

impl Skill {
    pub fn new(name: &str, base_power: i32, category: SkillCategory) -> Self {
        Self {
            name: name.to_string(),
            base_power,
            category,
        }
    }
}

/// 一次伤害计算需要的上下文。
#[derive(Debug, Clone, PartialEq)]
pub struct BattleContext {
    /// 攻击方等级（PVP 通常平衡至 60 级）。
    pub attacker_level: i32,
    /// 固定威力增减区（如 +20、-10）。
    pub fixed_power_delta: i32,
    /// 技能威力增减百分比（如 0.2 表示 +20%）。
    pub power_percent_delta: f64,
    /// 特性带来的威力百分比修正（独立通道）。
    pub trait_power_percent_delta: f64,
    /// 本系加成（洛克王国中为 1.25）。
    pub same_type_modifier: f64,
    /// 克制关系倍率。
    pub type_modifier: f64,
    /// 攻防等级系数。
    pub attack_defense_rank_modifier: f64,
    /// 最终乘区。
    pub final_modifier: f64,
    /// 当前计算使用的取整规则。
    pub rounding_mode: RoundingMode,
    /// 血脉类型（'type' 系别 / 'leader' 首领 / None 无）。
    ///
    /// 静态伤害公式**不消费**该字段（与 Flutter damage_core 基准逐行等价：
    /// 血脉只经引擎层 4 条间接路径影响伤害——愿力冲击技能属性、血脉技能池、
    /// 血脉判定型特性 +100% 威力、首领进化），此处仅为 FFI 边界承载语义，
    /// 供后续引擎/愿力通道扩展使用。
    pub bloodline_type: Option<String>,
    /// 系别血脉属性英文名（fire / water / ...，None 表示首领血脉或无血脉）。
    /// 语义同上：公式层不消费，仅承载。
    pub bloodline_element: Option<String>,
}

impl BattleContext {
    #[allow(clippy::too_many_arguments)]
    pub fn new(
        attacker_level: i32,
        fixed_power_delta: i32,
        power_percent_delta: f64,
        trait_power_percent_delta: f64,
        same_type_modifier: f64,
        type_modifier: f64,
        attack_defense_rank_modifier: f64,
        final_modifier: f64,
        rounding_mode: RoundingMode,
    ) -> Self {
        Self {
            attacker_level,
            fixed_power_delta,
            power_percent_delta,
            trait_power_percent_delta,
            same_type_modifier,
            type_modifier,
            attack_defense_rank_modifier,
            final_modifier,
            rounding_mode,
            bloodline_type: None,
            bloodline_element: None,
        }
    }

    /// 追加血脉语义（公式层不消费，仅 FFI 承载，供后续引擎/愿力通道扩展）。
    pub fn with_bloodline(
        mut self,
        bloodline_type: Option<String>,
        bloodline_element: Option<String>,
    ) -> Self {
        self.bloodline_type = bloodline_type;
        self.bloodline_element = bloodline_element;
        self
    }
}

impl Default for BattleContext {
    fn default() -> Self {
        Self {
            attacker_level: 60,
            fixed_power_delta: 0,
            power_percent_delta: 0.0,
            trait_power_percent_delta: 0.0,
            same_type_modifier: 1.0,
            type_modifier: 1.0,
            attack_defense_rank_modifier: 1.0,
            final_modifier: 1.0,
            rounding_mode: RoundingMode::Normal,
            bloodline_type: None,
            bloodline_element: None,
        }
    }
}

/// 公式分步结果。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DamageBreakdown {
    /// 基础威力区 = 技能原始威力 + 固定威力增减区。
    pub base_power_zone: i32,
    /// 有效威力 = 基础威力区 × (1 + 技能威力增减%) × (1 + 特性威力增减%)。
    pub effective_power: i32,
    /// 显示威力区 = 有效威力 × 本系加成 × 克制关系 × 攻防等级系数。
    ///
    /// **保留小数**（f64）：2026-10-29 实机 9 点定案——游戏不在中间取整，
    /// 112.5 / 187.5 / 62.5 这类小数一路带到最终 floor（取整会差 1）。
    pub display_power: f64,
    pub attack_value: i32,
    pub defense_value: i32,
    pub level_coefficient: f64,
    /// 未向下取整前的最终伤害。
    pub raw_damage: f64,
}

/// 伤害结果。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DamageResult {
    /// 最终伤害。
    pub damage: i32,
    /// 伤害占防御方生命值百分比。
    pub hp_percent: f64,
    /// 分段计算结果。
    pub breakdown: DamageBreakdown,
}

/// 双向伤害计算结果。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BothDirectionsDamageResult {
    pub my_to_enemy: DamageResult,
    pub enemy_to_my: DamageResult,
}

/// 星陨印记引爆分步结果。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StarfallMarkBreakdown {
    pub stacks: i32,
    pub power: i32,
    pub attack_value: i32,
    pub defense_value: i32,
    /// 攻击方战斗内等级（引爆伤害按等级系数缩放，2026-11-14 CORR-BATTLE-072）。
    pub attacker_level: i32,
    /// 等级系数 = (等级×45/100 + 10) / 41（60 级 = 37/41 ≈ 0.9024）。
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

/// 星陨印记引爆结果。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct StarfallMarkResult {
    pub damage: i32,
    pub hp_percent: f64,
    pub breakdown: StarfallMarkBreakdown,
}

// ──────────────────────────────────────────────
//  顶层函数
// ──────────────────────────────────────────────

/// 30 性格裸名 → (增属性, 减属性) 静态表（引擎内置名单表）。
///
/// 出处：`core/lineup-code/src/tables.rs::NATURE_TABLE`（ADR-064 性格表唯一真相源，
/// 30 项中文名 + 增减属性 key）；与 Android `PetNature.kt::natureOptions`、
/// Web `teamStore.ts` 性格名单逐项一致。
///
/// 用途：服务端预设 seed 下发裸性格名（如「平和」「开朗」，无「xx+ xx-」后缀），
/// 严格解析直接查表救活；30 项全为「一项 +、一项 -」，无中性项。
pub const NATURE_BARE_TABLE: &[(&str, StatType, StatType)] = &[
    ("大胆", StatType::Attack, StatType::Defense),
    ("固执", StatType::Attack, StatType::MagicAttack),
    ("调皮", StatType::Attack, StatType::MagicDefense),
    ("勇敢", StatType::Attack, StatType::Speed),
    ("逞强", StatType::Attack, StatType::Hp),
    ("稳重", StatType::Defense, StatType::Attack),
    ("天真", StatType::Defense, StatType::MagicAttack),
    ("懒散", StatType::Defense, StatType::MagicDefense),
    ("悠闲", StatType::Defense, StatType::Speed),
    ("坦率", StatType::Defense, StatType::Hp),
    ("聪明", StatType::MagicAttack, StatType::Attack),
    ("专注", StatType::MagicAttack, StatType::Defense),
    ("偏执", StatType::MagicAttack, StatType::MagicDefense),
    ("冷静", StatType::MagicAttack, StatType::Speed),
    ("理性", StatType::MagicAttack, StatType::Hp),
    ("警惕", StatType::MagicDefense, StatType::Attack),
    ("温顺", StatType::MagicDefense, StatType::Defense),
    ("害羞", StatType::MagicDefense, StatType::MagicAttack),
    ("慎重", StatType::MagicDefense, StatType::Speed),
    ("焦虑", StatType::MagicDefense, StatType::Hp),
    ("胆小", StatType::Speed, StatType::Attack),
    ("急躁", StatType::Speed, StatType::Defense),
    ("开朗", StatType::Speed, StatType::MagicAttack),
    ("莽撞", StatType::Speed, StatType::MagicDefense),
    ("热情", StatType::Speed, StatType::Hp),
    ("沉默", StatType::Hp, StatType::Attack),
    ("忧郁", StatType::Hp, StatType::Defense),
    ("平和", StatType::Hp, StatType::MagicAttack),
    ("粗心", StatType::Hp, StatType::MagicDefense),
    ("踏实", StatType::Hp, StatType::Speed),
];

/// 裸性格名（如「平和」「开朗」）→ 性格修正；名单表未命中返回 None（不猜）。
pub fn nature_modifier_by_bare_name(name: &str) -> Option<NatureModifier> {
    let trimmed = name.trim();
    NATURE_BARE_TABLE
        .iter()
        .find(|(bare, _, _)| *bare == trimmed)
        .map(|(_, inc, dec)| NatureModifier::new(Some(*inc), Some(*dec)))
}

/// 根据性格名解析为 NatureModifier。
///
/// 性格名格式："中文名 属性+ 属性-"，如 "胆小 速度+ 物攻-"
/// → 速度 +20%、物攻 -10%。
///
/// 兜底策略：
/// - null / 空字符串 / "无修正" → 中性
/// - 裸性格名（"平和"/"开朗" 等 30 性格表内名）→ 查表得修正（2026-12-23 与严格解析同表）
/// - 解析失败 → 中性
pub fn parse_nature_modifier(name: Option<&str>) -> NatureModifier {
    let name = match name {
        Some(n) if !n.is_empty() && n != "无修正" => n,
        _ => return NatureModifier::neutral(),
    };
    // 2026-12-23：服务端先验配置下发裸性格名（如「平和」「开朗」）——与严格解析共用
    // 同一张 30 性格表；否则外部配置（敌方先验 / 我方配置）在此被静默当性情中性。
    if let Some(modifier) = nature_modifier_by_bare_name(name) {
        return modifier;
    }

    let parts: Vec<&str> = name.split(' ').collect();
    if parts.len() < 3 {
        return NatureModifier::neutral();
    }

    let increased = parse_stat_type_from_nature_part(parts[1]);
    let decreased = parse_stat_type_from_nature_part(parts[2]);

    match (increased, decreased) {
        (Some(inc), Some(dec)) => NatureModifier::new(Some(inc), Some(dec)),
        _ => NatureModifier::neutral(),
    }
}

/// ADR-514 D2：seed 注入用的严格性格解析——格式不符/无法解析返回 None，
/// 供调用方拒绝注入（区别于 parse_nature_modifier 的中性兜底；L1-019 禁静默兜底）。
/// 格式："中文名 属性+ 属性-"（三段，如 "胆小 速度+ 物攻-"）；
/// 裸性格名（服务端预设 seed 口径，如 "平和"/"开朗"）先查内置 30 性格名单表
/// [`NATURE_BARE_TABLE`] 救活；未命中再走三段式严格解析。名单表外 → None。
pub fn try_parse_nature_modifier_strict(name: &str) -> Option<NatureModifier> {
    if let Some(modifier) = nature_modifier_by_bare_name(name) {
        return Some(modifier);
    }
    let parts: Vec<&str> = name.split(' ').collect();
    if parts.len() != 3 {
        return None;
    }
    let increased = parse_stat_type_from_nature_part(parts[1])?;
    let decreased = parse_stat_type_from_nature_part(parts[2])?;
    Some(NatureModifier::new(Some(increased), Some(decreased)))
}

/// 解析性格名中的属性片段（如 "速度+"、"物攻-"）为 StatType。
fn parse_stat_type_from_nature_part(part: &str) -> Option<StatType> {
    if part.is_empty() {
        return None;
    }
    // P2 修复：仅当以单字节 ASCII '+'/'-' 结尾时才去掉末尾符号——符号是最后
    // 一个字符时 `part.len()-1` 必为字符边界，中文切片安全；否则（畸形 token，
    // 如 "速度" 或非法组合）不再按字节 `[..len-1]` 切片（原实现会切到多字节
    // 中间 panic，违背「解析失败→中性」契约），按整串解析 → 匹配失败返回 None。
    let stat_name = match part.as_bytes().last() {
        Some(b'+') | Some(b'-') => &part[..part.len() - 1],
        _ => part,
    };
    match stat_name {
        "生命" => Some(StatType::Hp),
        "物攻" => Some(StatType::Attack),
        "魔攻" => Some(StatType::MagicAttack),
        "物防" => Some(StatType::Defense),
        "魔防" => Some(StatType::MagicDefense),
        "速度" => Some(StatType::Speed),
        _ => None,
    }
}

/// 根据种族值、公式个体、性格计算实际六项属性（PVP 满培养口径：60级 / 5星）。
///
/// `individual_values` 语义 = **公式个体**（= 原始个体 × (突破星级+1)；5星满培养
/// 下即 0~60——与既有全部调用方口径一致，行为兼容）。等级/星级参数化版本见
/// [`calculate_pet_stats_at`]；原始个体（0~10）口径见 [`calculate_pet_stats_from_raw`]。
pub fn calculate_pet_stats(
    base_stats: &PetBaseStats,
    individual_values: &IndividualValues,
    nature: &NatureModifier,
    rounding_mode: RoundingMode,
) -> PetStats {
    calculate_pet_stats_at(
        base_stats,
        individual_values,
        nature,
        crate::cultivation::Cultivation::pvp(),
        rounding_mode,
    )
}

/// 培养参数化属性计算（公式个体口径）。
///
/// 公式 v3（2026-10-27，实机资质页 21 只 / 126 点对拍定案，见 ADR-190 修订十一；
/// **2026-12-14 修订**：`2×种族` 与 `公式个体` 分两项各自 f32 除乘后再相加，见
/// [`stat_value`]）：
/// - HP：`base_term + iv_term + 等级 + 10` → RoundToInt → ×性格 → RoundToInt → `+2×成长等级`
/// - 非HP：`base_term + iv_term + 10` → RoundToInt → ×性格 → RoundToInt → `+成长等级`
/// - 全程 **f32 且先除后乘、base/iv 分项**：`.5` 落在半点哪一侧由 f32 表示误差决定，
///   不是「精确 .5 一律向下」。
/// - 60级/5星特化与旧公式逐项恒等（仅 .5 边界行可能有 −1 差异，见 `stat_panel_corpus` 测试）。
pub fn calculate_pet_stats_at(
    base_stats: &PetBaseStats,
    individual_values: &IndividualValues,
    nature: &NatureModifier,
    cultivation: crate::cultivation::Cultivation,
    rounding_mode: RoundingMode,
) -> PetStats {
    calculate_pet_stats_with_formula(StatFormula::LEGACY, base_stats, individual_values, nature, cultivation, rounding_mode)
}

#[derive(Clone, Copy, Debug)]
pub struct StatFormula {
    offsets: [f32; 3],
    scale: [i32; 2],
    divisors: [f32; 4],
}

impl StatFormula {
    pub const LEGACY: Self = Self {
        offsets: [25.0, 50.0, 10.0],
        scale: [2, 2],
        divisors: [100.0, 100.0, 200.0, 200.0],
    };

    /// Offsets are HP, non-HP and final. Divisors are base and IV for HP, then non-HP.
    pub fn new(offsets: [f32; 3], scale: [i32; 2], divisors: [f32; 4]) -> Result<Self, &'static str> {
        if !offsets.iter().all(|v| (0.000001..=10000.0).contains(v))
            || !scale.iter().all(|v| (1..=100).contains(v))
            || !divisors.iter().all(|v| (1.0..=10000.0).contains(v)) {
            return Err("invalid stat coefficients");
        }
        Ok(Self { offsets, scale, divisors })
    }
}

pub fn calculate_pet_stats_with_formula(
    formula: StatFormula,
    base_stats: &PetBaseStats,
    individual_values: &IndividualValues,
    nature: &NatureModifier,
    cultivation: crate::cultivation::Cultivation,
    rounding_mode: RoundingMode,
) -> PetStats {
    validate_base_stats(base_stats);
    validate_individual_values(individual_values);
    validate_cultivation(&cultivation);

    PetStats::new(
        stat_value(formula, base_stats.hp, individual_values.hp, nature.modifier_for(StatType::Hp), cultivation, StatType::Hp, rounding_mode),
        stat_value(formula, base_stats.attack, individual_values.attack, nature.modifier_for(StatType::Attack), cultivation, StatType::Attack, rounding_mode),
        stat_value(formula, base_stats.magic_attack, individual_values.magic_attack, nature.modifier_for(StatType::MagicAttack), cultivation, StatType::MagicAttack, rounding_mode),
        stat_value(formula, base_stats.defense, individual_values.defense, nature.modifier_for(StatType::Defense), cultivation, StatType::Defense, rounding_mode),
        stat_value(formula, base_stats.magic_defense, individual_values.magic_defense, nature.modifier_for(StatType::MagicDefense), cultivation, StatType::MagicDefense, rounding_mode),
        stat_value(formula, base_stats.speed, individual_values.speed, nature.modifier_for(StatType::Speed), cultivation, StatType::Speed, rounding_mode),
    )
}

/// 原始个体口径属性计算（游戏个体条真源域：每维 0 或 7~10）。
///
/// 内部按 `公式个体 = 原始个体 × (突破星级+1)` 换算后走 [`calculate_pet_stats_at`]。
pub fn calculate_pet_stats_from_raw(
    base_stats: &PetBaseStats,
    raw_individual_values: &IndividualValues,
    nature: &NatureModifier,
    cultivation: crate::cultivation::Cultivation,
    rounding_mode: RoundingMode,
) -> PetStats {
    let effective =
        crate::cultivation::effective_ivs(raw_individual_values, cultivation.breakthrough_stage);
    calculate_pet_stats_at(base_stats, &effective, nature, cultivation, rounding_mode)
}

/// 计算克制倍率。
///
/// - 克制效果加法叠加：每被克制一次 +100%
/// - 抵抗效果乘法叠加：每抵抗一次 ×50%
/// - 克制与抵抗同时存在时，先加法叠加克制，再乘法叠加抵抗
pub fn calculate_type_modifier(effects: &[TypeEffectiveness]) -> f64 {
    calculate_type_modifier_with_rules(0.5, effects)
}

pub fn calculate_type_modifier_with_rules(resistance: f64, effects: &[TypeEffectiveness]) -> f64 {
    let weak_count = effects.iter().filter(|e| **e == TypeEffectiveness::Weak).count();
    let resist_count = effects.iter().filter(|e| **e == TypeEffectiveness::Resist).count();

    // 克制加法叠加：1 + 100% × 被克制次数
    let mut modifier = 1.0 + weak_count as f64;

    // 抵抗乘法叠加：每抵抗一次 ×50%
    for _ in 0..resist_count {
        modifier *= resistance;
    }

    modifier
}

/// KO 回合数（含聚能补偿）——战术估计纯函数。
///
/// 口径来源：roco-sandbox（MIT，github.com/HZ-KMNO/roco-sandbox）`battle.ts::calcKoTurns`
/// 移植（2026-10-13 深读对照批，ADR-107；仅此一函数，附源注记即可合规）。
///
/// 模型假设：初始能量 = 上限 = 10；不攻击的回合（聚能）+5 能量；每次攻击按
/// [energy_cost] 扣费。`raw_turns = ceil(hp / damage)` 次攻击的总耗能超出 10 的部分
/// 需要 `ceil((总耗能 - 10) / 5)` 个聚能回合补足 ⇒ KO 回合 = 二者之和。
/// 相比纯次数 htk（K 段口径），该估计显式计入补能回合，更贴实战节奏。
///
/// 返回 `None` = 无法 KO（伤害 ≤ 0 或 HP ≤ 0，对应原实现的 `Infinity`）。
pub fn ko_turns_with_focus(best_damage: i32, defender_hp: i32, energy_cost: i32) -> Option<u32> {
    ko_turns_with_focus_with_rules(10, 5.0, best_damage, defender_hp, energy_cost)
}

pub fn ko_turns_with_focus_with_rules(energy: i32, recovery: f64, best_damage: i32, defender_hp: i32, energy_cost: i32) -> Option<u32> {
    if best_damage <= 0 || defender_hp <= 0 {
        return None;
    }
    let cost = energy_cost.max(0) as i64;
    let raw_turns = (f64::from(defender_hp) / f64::from(best_damage)).ceil() as i64;
    let total_energy_cost = raw_turns * cost;
    if energy < 0 || !recovery.is_finite() || recovery < 1.0 { return None; }
    let focus_turns = ((total_energy_cost - i64::from(energy)).max(0) as f64 / recovery).ceil() as i64;
    u32::try_from(raw_turns + focus_turns).ok()
}

/// 计算攻防等级系数。
///
/// 公式：(1 + 我方攻击提升比率 + 敌方防御降低比率)
///       ÷ (1 + 我方攻击降低比率 + 敌方防御提升比率)
pub fn calculate_attack_defense_rank_modifier(
    attack_increase_rate: f64,
    defense_decrease_rate: f64,
    attack_decrease_rate: f64,
    defense_increase_rate: f64,
) -> f64 {
    let numerator = 1.0 + attack_increase_rate + defense_decrease_rate;
    let denominator = 1.0 + attack_decrease_rate + defense_increase_rate;

    assert!(numerator >= 0.0, "攻防等级系数分子不能小于 0");
    assert!(denominator > 0.0, "攻防等级系数分母必须大于 0");

    numerator / denominator
}

/// 计算最终乘区。
///
/// 普通增伤/减伤先合并为 additive_percent。
/// 多个独立减伤效果放入 multiplicative_modifiers。
pub fn calculate_final_modifier(
    additive_percent: f64,
    multiplicative_modifiers: &[f64],
) -> f64 {
    let mut result = 1.0 + additive_percent;

    for &modifier in multiplicative_modifiers {
        assert!(modifier >= 0.0, "最终乘区中的乘算倍率不能小于 0");
        result *= modifier;
    }

    result
}

/// Coefficients shared by projection, execution and observation.
#[derive(Clone, Copy, Debug)]
pub struct DamageFormula {
    rate: f64,
    offset: f64,
    divisor: f64,
    curve: i32,
}

impl DamageFormula {
    pub const LEGACY: Self = Self { rate: 45.0, offset: 10.0, divisor: 41.0, curve: 24 };

    pub fn new(rate: f64, offset: f64, divisor: f64, curve: i32) -> Result<Self, &'static str> {
        if ![rate, offset, divisor].iter().all(|v| (0.000001..=10000.0).contains(v))
            || !(1..=10000).contains(&curve) {
            return Err("invalid damage coefficients");
        }
        Ok(Self { rate, offset, divisor, curve })
    }

    pub fn coefficient(self, level: i32) -> f64 {
        (f64::from(level) * self.rate / 100.0 + self.offset) / self.divisor
    }

    pub fn mark_power(self, stacks: i32) -> i32 {
        assert!(stacks >= 0);
        if stacks == 0 { return 0; }
        let n = i64::from(stacks);
        (n * n + i64::from(self.curve) * (n - 1)).min(i64::from(i32::MAX)) as i32
    }
}

/// 计算星陨印记威力。
///
/// Power = X² + 24X - 24，X 为星陨印记层数。
pub fn calculate_starfall_mark_power(stacks: i32) -> i32 {
    DamageFormula::LEGACY.mark_power(stacks)
}

/// 伤害等级系数 = (等级×45/100 + 10) / 41。
///
/// 口径说明（2026-10-25 公式 v2）：该形态**仅 L=60 有实证锚定**（现行 PVP 平衡
/// 口径，由实机伤害反解校准）；非 60 级形态未实证——专业版计算器/PVE 推算消费
/// 时按本式外推，收敛路径与数据债登记见 docs/数据债台账.md（下赛季非 60 精灵
/// 上线后用反解链实测校准）。
pub fn level_coefficient(level: i32) -> f64 {
    DamageFormula::LEGACY.coefficient(level)
}

/// 计算最终伤害。
pub fn calculate_damage(
    attacker: &PetStats,
    defender: &PetStats,
    skill: &Skill,
    context: &BattleContext,
) -> DamageResult {
    calculate_damage_with_formula(DamageFormula::LEGACY, attacker, defender, skill, context)
}

pub fn calculate_damage_with_formula(
    formula: DamageFormula,
    attacker: &PetStats,
    defender: &PetStats,
    skill: &Skill,
    context: &BattleContext,
) -> DamageResult {
    validate_pet_stats(attacker);
    validate_pet_stats(defender);
    validate_skill(skill);
    validate_battle_context(context);

    let attack_value = match skill.category {
        SkillCategory::Physical => attacker.attack,
        SkillCategory::Magical => attacker.magic_attack,
    };

    let defense_value = match skill.category {
        SkillCategory::Physical => defender.defense,
        SkillCategory::Magical => defender.magic_defense,
    };

    let base_power_zone = skill.base_power + context.fixed_power_delta;

    // base_power_zone <= 0 时返回 0 伤害
    if base_power_zone <= 0 {
        let level_coefficient = formula.coefficient(context.attacker_level);
        return DamageResult {
            damage: 0,
            hp_percent: 0.0,
            breakdown: DamageBreakdown {
                base_power_zone,
                effective_power: 0,
                display_power: 0.0,
                attack_value,
                defense_value,
                level_coefficient,
                raw_damage: 0.0,
            },
        };
    }

    // 2026-10-29 实机定案（9 点全中）：**中间量一律不取整**，一路精确算到最终 floor。
    // 证据：吹火 50×1.25=62.5 → 保留得 91，四舍五入成 63 得 92（实机 91）；
    // 天洪 150×1.25=187.5 → 保留得 233，成 188 得 234（实机 233）。
    // effective_power 仅作展示字段保留整型，参与计算的是 effective_power_exact。
    let effective_power_exact = base_power_zone as f64
        * (1.0 + context.power_percent_delta)
        * (1.0 + context.trait_power_percent_delta);
    let effective_power = round_by_mode(effective_power_exact, context.rounding_mode);

    // effective_power <= 0 时返回 0 伤害
    if effective_power <= 0 {
        let level_coefficient = formula.coefficient(context.attacker_level);
        return DamageResult {
            damage: 0,
            hp_percent: 0.0,
            breakdown: DamageBreakdown {
                base_power_zone,
                effective_power,
                display_power: 0.0,
                attack_value,
                defense_value,
                level_coefficient,
                raw_damage: 0.0,
            },
        };
    }

    // 威力百分比乘区后先向下取整（整数威力面）：363495 T24/T25 追打
    // 75+20=95 ×1.25 = 118.75 → 实机按 118 结算（304/171×118×…=189/195），
    // 保留 118.75 会得 190/196；270818 T6 水刃 115×1.5=172.5 → 172；869382 T32
    // 应对！龙卷风 105×1.5=157.5 → 157。后续本系/克制/攻防等级仍保留小数。
    let display_power = effective_power_exact.floor()
        * context.same_type_modifier
        * context.type_modifier
        * context.attack_defense_rank_modifier;

    let level_coefficient = formula.coefficient(context.attacker_level);

    let raw_damage = attack_value as f64
        * display_power
        * level_coefficient
        / defense_value as f64
        * context.final_modifier;

    let damage = raw_damage.floor() as i32;

    DamageResult {
        damage,
        hp_percent: damage as f64 / defender.hp as f64 * 100.0,
        breakdown: DamageBreakdown {
            base_power_zone,
            effective_power,
            display_power,
            attack_value,
            defense_value,
            level_coefficient,
            raw_damage,
        },
    }
}

/// 计算星陨印记引爆伤害。
///
/// 口径（2026-11-14 CORR-BATTLE-072 定案）：引爆是「额外一次幻系伤害」，走与
/// 主伤害同一套等级系数 `(0.45L+10)/41`（60 级 = 37/41 ≈ 0.9024），不再用历史
/// 常量 0.9。0.9 系从冻结 Dart 参考端逐字迁入的 60 级近似值（无推导记录），
/// 后果：60 级每次引爆少 0.27%，非 60 级（PVE/专业版计算器）偏差线性放大
/// （100 级应为 55/41≈1.341，旧值 0.9 少 33%）。
///
/// `attacker_level` 取攻击方**战斗内有效等级**（ADR-338 三通道），与主伤害
/// `BattleContext.attacker_level` 同源。
#[allow(clippy::too_many_arguments)]
pub fn calculate_starfall_mark_explosion(
    attacker: &PetStats,
    defender: &PetStats,
    trigger_category: SkillCategory,
    stacks: i32,
    attacker_level: i32,
    attack_increase_rate: f64,
    defense_decrease_rate: f64,
    defense_increase_rate: f64,
    attack_decrease_rate: f64,
    type_modifier: f64,
    damage_reduce: f64,
) -> StarfallMarkResult {
    calculate_starfall_mark_explosion_with_formula(DamageFormula::LEGACY, attacker, defender, trigger_category, stacks, attacker_level, attack_increase_rate, defense_decrease_rate, defense_increase_rate, attack_decrease_rate, type_modifier, damage_reduce)
}

pub fn calculate_starfall_mark_explosion_with_formula(
    formula: DamageFormula,
    attacker: &PetStats,
    defender: &PetStats,
    trigger_category: SkillCategory,
    stacks: i32,
    attacker_level: i32,
    attack_increase_rate: f64,
    defense_decrease_rate: f64,
    defense_increase_rate: f64,
    attack_decrease_rate: f64,
    type_modifier: f64,
    damage_reduce: f64,
) -> StarfallMarkResult {
    validate_pet_stats(attacker);
    validate_pet_stats(defender);

    assert!(stacks >= 0, "星陨印记层数不能小于 0");
    assert!(attacker_level > 0, "星陨印记攻击方等级必须大于 0");

    assert!(
        attack_increase_rate >= 0.0
            && defense_decrease_rate >= 0.0
            && defense_increase_rate >= 0.0
            && attack_decrease_rate >= 0.0,
        "星陨印记攻防增减比率不能小于 0"
    );
    assert!(type_modifier >= 0.0, "星陨印记克制倍率不能小于 0");
    assert!(
        (0.0..=1.0).contains(&damage_reduce),
        "星陨印记减伤 DmgReduce 必须在 0 到 1 之间"
    );

    let power = formula.mark_power(stacks);

    let attack_value = match trigger_category {
        SkillCategory::Physical => attacker.attack,
        SkillCategory::Magical => attacker.magic_attack,
    };

    let defense_value = match trigger_category {
        SkillCategory::Physical => defender.defense,
        SkillCategory::Magical => defender.magic_defense,
    };

    let attack_correction = 1.0 + attack_increase_rate + defense_decrease_rate;
    let defense_correction = 1.0 + defense_increase_rate + attack_decrease_rate;

    assert!(defense_correction > 0.0, "星陨印记防御修正分母必须大于 0");

    let attack_defense_rank_modifier = attack_correction / defense_correction;

    let level_coefficient = formula.coefficient(attacker_level);

    let raw_damage = power as f64
        * ((attack_value as f64 * attack_correction) / (defense_value as f64 * defense_correction))
        * level_coefficient
        * type_modifier
        * (1.0 - damage_reduce);

    let damage = raw_damage.floor() as i32;

    StarfallMarkResult {
        damage,
        hp_percent: damage as f64 / defender.hp as f64 * 100.0,
        breakdown: StarfallMarkBreakdown {
            stacks,
            power,
            attack_value,
            defense_value,
            attacker_level,
            level_coefficient,
            attack_increase_rate,
            defense_decrease_rate,
            defense_increase_rate,
            attack_decrease_rate,
            attack_correction,
            defense_correction,
            attack_defense_rank_modifier,
            type_modifier,
            damage_reduce,
            raw_damage,
        },
    }
}

/// 计算双方互相攻击时的伤害。
pub fn calculate_both_directions(
    my_pet: &PetStats,
    enemy_pet: &PetStats,
    my_skill: &Skill,
    enemy_skill: &Skill,
    my_attack_context: &BattleContext,
    enemy_attack_context: &BattleContext,
) -> BothDirectionsDamageResult {
    let my_to_enemy = calculate_damage(my_pet, enemy_pet, my_skill, my_attack_context);
    let enemy_to_my = calculate_damage(enemy_pet, my_pet, enemy_skill, enemy_attack_context);

    BothDirectionsDamageResult {
        my_to_enemy,
        enemy_to_my,
    }
}

// ──────────────────────────────────────────────
//  私有辅助函数
// ──────────────────────────────────────────────

/// 单属性计算（培养参数化 · 公式 v3：f32 真值流水线，2026-10-27 定案 / 2026-12-14 分项修正）。
///
/// **游戏实机口径（126/126 实机点值全中 + 40974 维 f14 协议面板 375/375 唯一点全中）**：
/// 游戏全程 float32 逐步运算、**先除后乘**，且 `2×种族` 与 `公式个体` **分两项各自算完
/// 再相加**：
///
/// ```text
/// lv        = 等级 + 25 (HP) / 等级 + 50 (非HP)
/// base_term = f32(f32(2×种族 / 100 or 200) * lv)
/// iv_term   = f32(f32(公式个体 / 100 or 200) * lv)
/// HP    : base_term + iv_term + 等级 + 10
/// 非HP  : base_term + iv_term + 10
/// ```
///
/// 关键在每项 `÷100/200` **先落成 f32 再乘**，以及**两项分开累加**——这决定数学上的
/// `.5` 最终落在半点哪一侧。2026-12-14 修正：旧实现先合并 `core = 2×种族 + 公式个体`
/// 再除，在「两项拆开时 f32 落在 .5 两侧」的点位与协议 f14 差 ±1（例：种族75/个体60 →
/// 实机 126 旧算 125；种族105/个体0 → 两边均 125；协议 f14 40974 维实证）。
/// 历史样本上「同样恰 .5 却有时上有时下」由此完全解释，不需要任何特例分支。
///
/// 取整 = UE4 `RoundToInt` = `floor(x + 0.5)`（见 [`round_stat_f32`]）。性格乘区在
/// **整数路径精确算术**下做：`before × (100 + pct) / 100` 后取整（2026-11-05 觉醒样本
/// 定案：f32 乘算在 .5 边界错落半点——125×0.9 = 112.49999f32 → 112，实机 113；
/// 见迪莫觉醒5魔防 163，ADR-290），最后加星级成长值（round-then-add）。
fn stat_value(
    formula: StatFormula,
    base_stat: i32,
    formula_iv: i32,
    nature_modifier: f64,
    cultivation: crate::cultivation::Cultivation,
    stat: StatType,
    rounding_mode: RoundingMode,
) -> i32 {
    // 属性流水线 f32（IEEE-754 binary32），与游戏 float 口径逐位一致。
    // 禁止改成 f64、禁止把 base/iv 合并回单 core、也禁止调换乘除顺序——都会改变 .5 边界落点。
    let level = cultivation.level as f32;
    let group = usize::from(!matches!(stat, StatType::Hp));
    let lv = level + formula.offsets[group];
    let base_term = (i64::from(base_stat) * i64::from(formula.scale[group])) as f32
        / formula.divisors[group * 2] * lv;
    let iv_term = formula_iv as f32 / formula.divisors[group * 2 + 1] * lv;
    let raw = if group == 0 {
        base_term + iv_term + level + formula.offsets[2]
    } else {
        base_term + iv_term + formula.offsets[2]
    };
    let before_nature = round_stat_f32(raw, rounding_mode);

    // 性格乘区：提升项 = 10% + 2%×星级（封顶 20%），降低项恒 −10%（NATURE_CONF：1000‰ ± 200‰×星）。
    let percent: i32 = if nature_modifier > 0.0 {
        crate::cultivation::nature_up_percent(cultivation.breakthrough_stage)
    } else if nature_modifier < 0.0 {
        crate::cultivation::nature_down_percent()
    } else {
        0
    };

    // 性格乘区：整数路径精确算术（before × (100 + pct) / 100）。
    // 2026-11-05 觉醒样本定案：f32 乘算在 .5 边界错落半点（125×0.9 = 112.49999f32 → 112，
    // 实机 113 = 迪莫觉醒5魔防 163）；整数路径 125×90/100 = 112.5 → 113 ✓。
    // 1~5 星非边界值与 f32 逐位一致；对 846 金标准的 ↓性格边界行需复核（见 cargo test）。
    let after_nature = match rounding_mode {
        RoundingMode::Normal => {
            let scaled = i64::from(before_nature) * i64::from(100 + percent);
            (scaled as f64 / 100.0 + 0.5).floor() as i32
        }
        RoundingMode::Floor => ((i64::from(before_nature) * i64::from(100 + percent)) as f64 / 100.0).floor() as i32,
        RoundingMode::Ceil => {
            let v = (i64::from(before_nature) * i64::from(100 + percent)) as f64 / 100.0;
            let f = v.floor() as i32;
            if (f64::from(f) - v).abs() > f64::EPSILON {
                f + 1
            } else {
                f
            }
        }
    };

    after_nature.saturating_add(crate::cultivation::growth_bonus(stat, cultivation.growth_level))
}

/// 属性链取整（f32 口径）：`Normal` = UE4 `RoundToInt` = `floor(x + 0.5)`。
///
/// 属性链**没有**「精确 .5 特判」——f32 流水线几乎不会正好落在 .5 上；少数精确落点
/// （如 126.5）按 UE4 语义向上取整，与实机一致。伤害链仍走 [`round_by_mode`]，
/// 其口径待单独验证（ADR-190 待办），不在本条改动范围内。
fn round_stat_f32(value: f32, mode: RoundingMode) -> i32 {
    match mode {
        RoundingMode::Normal => (value + 0.5).floor() as i32,
        RoundingMode::Floor => value.floor() as i32,
        RoundingMode::Ceil => value.ceil() as i32,
    }
}

/// 伤害链取整（**f64 口径，仅供伤害链使用**）。
///
/// 属性链已改走 [`round_stat_f32`]（f32 先除后乘，2026-10-27 实机定案）；本函数保留给
/// `effective_power` / `display_power` 等伤害链取整点，口径待单独验证（ADR-190 待办）。
///
/// 现行语义：恰为 N+0.5 → N（向下），其余 half-up。历史依据是 candymo
/// `stat-f32-round-down` 数据集——该数据集已被核实为**按"f32 结果向下"筛出的展柜**
/// （metadata.filter 自述，且 `server_rounded` 系第三方模型输出），**不再作为属性链证据**；
/// 伤害链是否同规则需另行对拍，见 ADR-190 修订十一。
fn round_by_mode(value: f64, mode: RoundingMode) -> i32 {
    match mode {
        RoundingMode::Normal => {
            if value.fract() == 0.5 {
                value.floor() as i32
            } else {
                value.round() as i32
            }
        }
        RoundingMode::Floor => value.floor() as i32,
        RoundingMode::Ceil => value.ceil() as i32,
    }
}

// ──────────────────────────────────────────────
//  参数校验
// ──────────────────────────────────────────────

fn validate_base_stats(stats: &PetBaseStats) {
    assert!(
        stats.hp > 0
            && stats.attack > 0
            && stats.magic_attack > 0
            && stats.defense > 0
            && stats.magic_defense > 0
            && stats.speed > 0,
        "种族值必须大于 0"
    );
}

fn validate_individual_values(values: &IndividualValues) {
    assert!(
        values.hp >= 0
            && values.attack >= 0
            && values.magic_attack >= 0
            && values.defense >= 0
            && values.magic_defense >= 0
            && values.speed >= 0,
        "个体值不能小于 0"
    );
}

fn validate_cultivation(cultivation: &crate::cultivation::Cultivation) {
    assert!(cultivation.level >= 1, "等级必须大于 0");
    assert!(
        (0..=crate::cultivation::MAX_BREAKTHROUGH_STAGE).contains(&cultivation.breakthrough_stage),
        "突破星级必须在 0~{} 之间",
        crate::cultivation::MAX_BREAKTHROUGH_STAGE
    );
}

fn validate_pet_stats(stats: &PetStats) {
    assert!(
        stats.hp > 0
            && stats.attack > 0
            && stats.magic_attack > 0
            && stats.defense > 0
            && stats.magic_defense > 0
            && stats.speed > 0,
        "实际属性必须大于 0"
    );
}

fn validate_skill(skill: &Skill) {
    assert!(skill.base_power >= 0, "技能原始威力不能为负数");
}

fn validate_battle_context(context: &BattleContext) {
    assert!(context.attacker_level > 0, "攻击方等级必须大于 0");
    assert!(
        context.same_type_modifier >= 0.0
            && context.type_modifier >= 0.0
            && context.attack_defense_rank_modifier >= 0.0
            && context.final_modifier >= 0.0,
        "倍率不能小于 0"
    );
}

// ──────────────────────────────────────────────
//  单元测试
// ──────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_ko_turns_with_focus() {
        // 无伤害 / 无血量 ⇒ 无法 KO（Infinity 语义）。
        assert_eq!(ko_turns_with_focus(0, 500, 3), None);
        assert_eq!(ko_turns_with_focus(50, 0, 3), None);
        // 零费技能：无聚能补偿。
        assert_eq!(ko_turns_with_focus(100, 500, 0), Some(5));
        // 3 刀 KO × 2 费：总耗 6 ≤ 10 ⇒ 无聚能。
        assert_eq!(ko_turns_with_focus(100, 300, 2), Some(3));
        // 4 刀 × 3 费：总耗 12 > 10 ⇒ 补 ceil(2/5)=1 聚能回合。
        assert_eq!(ko_turns_with_focus(100, 400, 3), Some(5));
        // 2 刀 × 5 费：总耗 10 = 初始能量 ⇒ 恰好无聚能。
        assert_eq!(ko_turns_with_focus(200, 400, 5), Some(2));
        // 3 刀 × 5 费：总耗 15 ⇒ 补 ceil(5/5)=1。
        assert_eq!(ko_turns_with_focus(100, 300, 5), Some(4));
        // 整除边界：hp=300 damage=150 ⇒ 2 刀（ceil 语义）。
        assert_eq!(ko_turns_with_focus(150, 300, 1), Some(2));
        // 负费防御性归零（协议观测异常值不猜）。
        assert_eq!(ko_turns_with_focus(100, 300, -7), Some(3));
    }

    #[test]
    fn test_parse_nature_modifier() {
        let nature = parse_nature_modifier(Some("胆小 速度+ 物攻-"));
        assert_eq!(nature.increased_stat, Some(StatType::Speed));
        assert_eq!(nature.decreased_stat, Some(StatType::Attack));

        let neutral = parse_nature_modifier(None);
        assert_eq!(neutral.increased_stat, None);
        assert_eq!(neutral.decreased_stat, None);

        // 2026-12-23：裸性格名（先验配置口径）同样生效（此前被当性情中性）。
        let kailang = parse_nature_modifier(Some("开朗"));
        assert_eq!(kailang.increased_stat, Some(StatType::Speed));
        assert_eq!(kailang.decreased_stat, Some(StatType::MagicAttack));
    }

    #[test]
    fn test_try_parse_nature_modifier_strict() {
        let parsed = try_parse_nature_modifier_strict("胆小 速度+ 物攻-").unwrap();
        assert_eq!(parsed.increased_stat, Some(StatType::Speed));
        assert_eq!(parsed.decreased_stat, Some(StatType::Attack));
        assert!(try_parse_nature_modifier_strict("认真").is_none());
        assert!(try_parse_nature_modifier_strict("认真 中性 中性").is_none());
        assert!(try_parse_nature_modifier_strict("胆小 速度+").is_none());
        // 4 段（多余尾巴）也须拒绝——段数必须恰为 3（名实相符）。
        assert!(try_parse_nature_modifier_strict("胆小 速度+ 物攻- 多余").is_none());
    }

    #[test]
    fn test_try_parse_nature_modifier_strict_bare_names() {
        // 2026-12-23（ADR-514 修）：服务端预设 seed 下发裸性格名，内置 30 性格名单表救活。
        // 出处：core/lineup-code/src/tables.rs::NATURE_TABLE（平和高 hp+ 魔攻-、
        // 开朗 23 速度+ 魔攻-、胆小 21 速度+ 物攻-）。
        let heping = try_parse_nature_modifier_strict("平和").unwrap();
        assert_eq!(heping.increased_stat, Some(StatType::Hp));
        assert_eq!(heping.decreased_stat, Some(StatType::MagicAttack));

        let kailang = try_parse_nature_modifier_strict("开朗").unwrap();
        assert_eq!(kailang.increased_stat, Some(StatType::Speed));
        assert_eq!(kailang.decreased_stat, Some(StatType::MagicAttack));

        let danxiao = try_parse_nature_modifier_strict("胆小").unwrap();
        assert_eq!(danxiao.increased_stat, Some(StatType::Speed));
        assert_eq!(danxiao.decreased_stat, Some(StatType::Attack));

        // 名单表外裸名仍拒绝（不猜）。
        assert!(try_parse_nature_modifier_strict("未知性格").is_none());
        assert_eq!(
            nature_modifier_by_bare_name("平和")
                .map(|m| (m.increased_stat, m.decreased_stat)),
            Some((Some(StatType::Hp), Some(StatType::MagicAttack)))
        );
    }

    #[test]
    fn test_calculate_pet_stats() {
        let base = PetBaseStats::new(100, 80, 90, 70, 85, 75);
        let iv = IndividualValues::balanced_max();
        let nature = NatureModifier::neutral();
        let stats = calculate_pet_stats(&base, &iv, &nature, RoundingMode::Normal);

        // HP: (1.7*100 + 60*0.85 + 70) = 170 + 51 + 70 = 291, round → 291, *1 → 291, +100 = 391
        assert_eq!(stats.hp, 391);
        // Attack: (1.1*80 + 60*0.55 + 10) = 88 + 33 + 10 = 131, round → 131, *1 → 131, +50 = 181
        assert_eq!(stats.attack, 181);
    }

    #[test]
    fn test_calculate_type_modifier() {
        // 单克制
        let modifier = calculate_type_modifier(&[TypeEffectiveness::Weak]);
        assert!((modifier - 2.0).abs() < 1e-10);

        // 双克制
        let modifier = calculate_type_modifier(&[TypeEffectiveness::Weak, TypeEffectiveness::Weak]);
        assert!((modifier - 3.0).abs() < 1e-10);

        // 单抵抗
        let modifier = calculate_type_modifier(&[TypeEffectiveness::Resist]);
        assert!((modifier - 0.5).abs() < 1e-10);

        // 一克制一抵抗 → 自然抵消
        let modifier = calculate_type_modifier(&[TypeEffectiveness::Weak, TypeEffectiveness::Resist]);
        assert!((modifier - 1.0).abs() < 1e-10);
    }

    #[test]
    fn test_calculate_damage_normal() {
        let attacker = PetStats::new(391, 181, 150, 120, 130, 200);
        let defender = PetStats::new(350, 160, 140, 130, 120, 180);
        let skill = Skill::new("测试技能", 100, SkillCategory::Physical);
        let context = BattleContext::default();

        let result = calculate_damage(&attacker, &defender, &skill, &context);
        assert!(result.damage > 0);
        assert!(result.hp_percent > 0.0);
    }

    /// 威力百分比乘区后先向下取整再进入本系/克制/攻防等级乘区。
    ///
    /// 实机锚（Table2）：363495 T24/T25 追打 75+20=95 ×1.25=118.75 → 游戏按
    /// 118 结算（每段 189/195），保留 118.75 会得 190/196；270818 T6 水刃
    /// 115×1.5=172.5 → 172；869382 T32 应对！龙卷风 105×1.5=157.5 → 157。
    #[test]
    fn effective_power_percent_floors_before_display_multipliers() {
        let attacker = PetStats::new(400, 304, 100, 100, 100, 100);
        let defender = PetStats::new(400, 100, 100, 171, 100, 100);
        let skill = Skill::new("追打", 75, SkillCategory::Physical);
        let context = BattleContext::new(
            60,
            20,
            0.25,
            0.0,
            1.0,
            1.0,
            1.0,
            1.0,
            RoundingMode::Normal,
        );
        let result = calculate_damage(&attacker, &defender, &skill, &context);
        // 保留未取整 118.75 → 190；游戏先 floor 到 118 → 189。
        assert_eq!(result.damage, 189);
    }

    #[test]
    fn test_calculate_damage_zero_power() {
        let attacker = PetStats::new(391, 181, 150, 120, 130, 200);
        let defender = PetStats::new(350, 160, 140, 130, 120, 180);
        let skill = Skill::new("零威力技能", 0, SkillCategory::Physical);
        let context = BattleContext::default();

        let result = calculate_damage(&attacker, &defender, &skill, &context);
        assert_eq!(result.damage, 0);
    }

    #[test]
    fn test_calculate_starfall_mark_power() {
        assert_eq!(calculate_starfall_mark_power(0), 0);
        assert_eq!(calculate_starfall_mark_power(1), 1 + 24 - 24);
        assert_eq!(calculate_starfall_mark_power(3), 9 + 72 - 24);
    }

    /// 引爆系数 = 等级系数（CORR-BATTLE-072）。
    ///
    /// 用例即 2026-11-14 群友截图行「星陨继承目空：202攻、4层」：
    /// 4 层威力 = 4²+24×4−24 = 88，攻 202 / 防 147。
    /// - 60 级按 37/41：88×(202/147)×0.902439 = 109.13 → **109**（群友列 / 其他引擎）
    /// - 旧常量 0.9：88×(202/147)×0.9 = 108.83 → **108**（我方旧值，正是被反馈的差 1）
    #[test]
    fn test_calculate_starfall_mark_explosion_uses_level_coefficient() {
        let attacker = PetStats::new(400, 150, 202, 150, 150, 120);
        let defender = PetStats::new(400, 147, 147, 147, 147, 120);
        let explosion = |level: i32| {
            calculate_starfall_mark_explosion(
                &attacker,
                &defender,
                SkillCategory::Magical,
                4,
                level,
                0.0,
                0.0,
                0.0,
                0.0,
                1.0,
                0.0,
            )
        };

        let lv60 = explosion(60);
        assert_eq!(lv60.damage, 109);
        assert_eq!(lv60.breakdown.attacker_level, 60);
        assert!((lv60.breakdown.level_coefficient - 37.0 / 41.0).abs() < 1e-12);

        // 旧常量 0.9 的口径（仅作回归对照，不得再写入实现）
        let legacy = (88.0f64 * (202.0 / 147.0) * 0.9).floor() as i32;
        assert_eq!(legacy, lv60.damage - 1);

        // 非 60 级必须随等级变化：100 级 = (45+10)/41 = 55/41 ≈ 1.341
        let lv100 = explosion(100);
        assert!((lv100.breakdown.level_coefficient - 55.0 / 41.0).abs() < 1e-12);
        assert!(lv100.damage > lv60.damage);
        assert_eq!(
            lv100.damage,
            (88.0f64 * (202.0 / 147.0) * (55.0 / 41.0)).floor() as i32
        );
    }

    #[test]
    fn test_calculate_attack_defense_rank_modifier() {
        let modifier = calculate_attack_defense_rank_modifier(0.5, 0.0, 0.0, 0.0);
        assert!((modifier - 1.5).abs() < 1e-10);
    }

    #[test]
    fn test_calculate_final_modifier() {
        let modifier = calculate_final_modifier(0.2, &[0.7]);
        assert!((modifier - 0.84).abs() < 1e-10);
    }
}
#[cfg(test)]
mod versioned_formula_tests {
    use super::*;

    #[test]
    fn damage_coefficient_and_mark_curve_are_independent() {
        let custom = DamageFormula::new(20.0, 2.0, 4.0, 3).unwrap();
        assert_eq!(custom.coefficient(10), 1.0);
        assert_eq!(custom.mark_power(0), 0);
        assert_eq!(custom.mark_power(1), 1);
        assert_eq!(custom.mark_power(3), 15);
        assert_eq!(level_coefficient(60), 37.0 / 41.0);
        assert!(DamageFormula::new(1.0, 2.0, 0.0, 3).is_err());
        assert!(DamageFormula::new(f64::NAN, 2.0, 4.0, 3).is_err());
    }

    #[test]
    fn stat_formula_validates_each_denominator_and_distinguishes_hp() {
        for i in 0..4 {
            let mut divisors = [20.0; 4];
            divisors[i] = 0.0;
            assert!(StatFormula::new([2.0; 3], [1; 2], divisors).is_err());
        }
        let formula = StatFormula::new([20.0, 40.0, 3.0], [2, 3], [20.0; 4]).unwrap();
        let stat = |kind| stat_value(formula, 10, 0, 0.0,
            crate::cultivation::Cultivation::wild(60), kind, RoundingMode::Normal);
        assert_eq!(stat(StatType::Hp), 143);
        assert_eq!(stat(StatType::Attack), 153);
    }
}
