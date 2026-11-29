//! 特性「受击侧」规则查询（ADR-346）——计算器防守方特性减伤的单一真相源。
//!
//! # 为什么存在
//!
//! [`super::trait_power_query`] 只覆盖**攻击方**特性的三个威力通道。伤害计算器
//! 因此完全没有「防守方特性减伤」：绝对秩序 / 偏振 / 惊吓 / 逐魂鸟 / 展翅 /
//! 恶龙的奢望 / 圣龙双特性 全部不可见，星陨减伤固定按 0 传。
//!
//! 本模块把 [`Trait::get_incoming_damage_modifier`] 与
//! [`Trait::get_type_modifier_override`] 两个受击侧钩子暴露成可查询契约，**只构造
//! 最小桩状态并调用引擎真实实现**，禁止在此重写条件判断（L1-016）。
//!
//! # 口径（重要）
//!
//! - **方向：side 0 = 防守方（特性持有者），side 1 = 攻击方**。这与
//!   [`super::trait_power_query`]（side 0 = 攻击方）相反，消费端不得接反。
//! - **`determinate == false` 时 `incoming_multiplier` 恒 1.0 / `type_modifier_override`
//!   恒 `None`**：表示「上下文不足，无法判定」。消费端禁止把它当成「不生效」
//!   （L1-019），必须转手动填写或提示补条件。
//! - `incoming_multiplier` 语义 = 引擎最终乘区：`1.0` 中性、`0.0` 免疫、`>1.0` 易伤。
//! - `type_modifier_override` 语义 = 覆写后的属性克制倍率（`None` = 不覆写）。
//! - 只覆盖**特性**通道；防御技能减伤（`incoming_damage_multiplier_this_turn`）、
//!   `get_conditional_stat_bonus` 面板修正、护盾/保留血量不在本契约内。
//!
//! # 已知边界
//!
//! - 动态脚本特性（`ScriptedTrait`，traits.json）不在注册表单例内，查询返回
//!   `known=false`（与 `trait_power_query` 同边界）。
//! - 仅覆盖单特性；多特性叠加（偷取特性等）需调用方分别查询后自行连乘。
//! - 动态系别覆写（展翅等）在引擎主伤害路径只影响克制、不影响 STAB（既有登记缺口）。
//!
//! ✅ 符合 L1-016（单点实现）、L1-018（规则值唯一真相源 = Core）、L1-019（不静默近似）

use std::collections::HashSet;

use serde::{Deserialize, Serialize};

use crate::abilities::ability_hooks::DamageSource;
use crate::abilities::trait_power_query::make_pet;
use crate::abilities::trait_registry_singleton;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::{BattleSide, BattleState};
use crate::models::pet_battle_state::PetBattleState;

/// 判定某特性的受击侧效果所必需的上下文项。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TraitIncomingField {
    /// 伤害来源（mainSkill / counterAttack / starfallExplosion / statusTick）
    DamageSource,
    /// 攻击技能系别（偏振 / 绝对秩序 / 完全偏振）
    AttackType,
    /// 引擎有效能耗（逐魂鸟；反击/星陨/状态 tick 为 0）
    EffectiveCost,
    /// 攻击方自身系别（绝对秩序）
    AttackerTypes,
    /// 攻击方当前能量（惊吓；扣能量后的结算时点）
    AttackerEnergy,
    /// 防御方携带技能系别（偏振 / 完全偏振）
    DefenderCarriedSkillTypes,
    /// 防御方有效战斗等级（`battle_level()`，含等级覆写/降级层；三条等级特性）
    DefenderBattleLevel,
    /// 防御方本回合是否先手（展翅）
    DefenderMovesFirst,
    /// 覆写前的原始属性克制倍率（狂欢开始）
    OriginalTypeModifier,
}

impl TraitIncomingField {
    /// 上报给消费端的字段名（与 [`TraitIncomingQuery`] 的 camelCase 字段同名）。
    pub const fn json_name(self) -> &'static str {
        match self {
            Self::DamageSource => "damageSource",
            Self::AttackType => "attackType",
            Self::EffectiveCost => "effectiveCost",
            Self::AttackerTypes => "attackerTypes",
            Self::AttackerEnergy => "attackerEnergy",
            Self::DefenderCarriedSkillTypes => "defenderCarriedSkillTypes",
            Self::DefenderBattleLevel => "defenderBattleLevel",
            Self::DefenderMovesFirst => "defenderMovesFirst",
            Self::OriginalTypeModifier => "originalTypeModifier",
        }
    }
}

use TraitIncomingField as Field;

/// 具备受击侧通道的特性 → 必需上下文表。
///
/// **这是唯一一张「哪些特性需要什么」的表**。新增会改变受击乘区/克制倍率的特性时
/// **必须**在此登记，否则 [`tests::every_registered_incoming_trait_is_covered`]
/// 会变红（防止重演「只在预览接、实战漏接」的静默失效）。
pub const TRAIT_INCOMING_REQUIREMENTS: &[(&str, &[TraitIncomingField])] = &[
    // —— get_incoming_damage_modifier 通道（8）——
    ("偏振", &[Field::AttackType, Field::DefenderCarriedSkillTypes]),
    (
        "绝对秩序",
        &[Field::DamageSource, Field::AttackType, Field::AttackerTypes],
    ),
    ("惊吓", &[Field::DamageSource, Field::AttackerEnergy]),
    ("逐魂鸟", &[Field::DamageSource, Field::EffectiveCost]),
    ("展翅", &[Field::DamageSource, Field::DefenderMovesFirst]),
    ("恶龙的奢望", &[Field::DefenderBattleLevel]),
    ("圣龙的心愿", &[Field::DefenderBattleLevel]),
    ("圣龙的守护", &[Field::DefenderBattleLevel]),
    // —— get_type_modifier_override 通道（2）——
    ("完全偏振", &[Field::AttackType, Field::DefenderCarriedSkillTypes]),
    ("狂欢开始", &[Field::OriginalTypeModifier]),
];

/// 仅主技能通道生效的特性：非 MainSkill 来源只需要 `damageSource` 即可判定为中性。
const MAIN_SKILL_ONLY_TRAITS: &[&str] = &["绝对秩序", "惊吓", "逐魂鸟", "展翅"];

/// 特性受击侧查询请求。
///
/// 所有 `Option` 字段语义 = 「调用方是否知道这个上下文」；`None` 表示未知，
/// 若该特性需要它则判为不可判定（不猜）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TraitIncomingQuery {
    /// 防守方特性注册名（= 引擎 `TraitRegistry` 键，如「绝对秩序」）。
    pub trait_name: String,
    /// 伤害来源：mainSkill / counterAttack / starfallExplosion / statusTick。
    pub damage_source: Option<String>,
    /// 攻击技能系别；星陨引爆固定 "phantom"，中毒 tick 固定 "poison"。
    pub attack_type: Option<String>,
    /// 引擎有效能耗（受能耗增减影响后的值，不是技能基础能耗）。
    pub effective_cost: Option<i32>,
    /// 攻击方自身系别（绝对秩序判「本系」）。
    pub attacker_types: Option<Vec<String>>,
    /// 攻击方当前能量（惊吓；结算时点 = 扣能量后）。
    pub attacker_energy: Option<i32>,
    /// 防御方携带技能系别（偏振 / 完全偏振）。
    pub defender_carried_skill_types: Option<Vec<String>>,
    /// 防御方有效战斗等级（`battle_level()`，不是 `spec.level`）。
    pub defender_battle_level: Option<i32>,
    /// 防御方本回合是否先手（展翅）。
    pub defender_moves_first: Option<bool>,
    /// 覆写前的原始属性克制倍率（狂欢开始）。
    pub original_type_modifier: Option<f64>,
}

/// 特性受击侧查询结果。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraitIncomingResult {
    /// 查询的特性名（原样回传）。
    pub trait_name: String,
    /// false = 注册表未收录（不代表「没有减伤」）。
    pub known: bool,
    /// false = 上下文不足无法判定；此时两通道恒中性。
    pub determinate: bool,
    /// 缺失的上下文项（camelCase 字段名）。
    pub missing: Vec<String>,
    /// 最终乘区：1.0 中性、0.0 免疫、>1.0 易伤。
    pub incoming_multiplier: f64,
    /// 覆写后的属性克制倍率；None = 不覆写。
    pub type_modifier_override: Option<f64>,
}

impl TraitIncomingResult {
    fn undetermined(trait_name: &str, known: bool, missing: Vec<String>) -> Self {
        Self {
            trait_name: trait_name.to_string(),
            known,
            determinate: false,
            missing,
            incoming_multiplier: 1.0,
            type_modifier_override: None,
        }
    }

    /// 两通道是否均为中性（1.0 / None）。
    pub fn is_neutral(&self) -> bool {
        self.incoming_multiplier == 1.0 && self.type_modifier_override.is_none()
    }
}

/// 查询某特性的受击侧效果（single-trait）。
///
/// 返回值的 `determinate=false` 表示「上下文不足，无法判定」。
pub fn query_trait_incoming(query: &TraitIncomingQuery) -> TraitIncomingResult {
    let registry = trait_registry_singleton();
    let Some(trait_impl) = registry.resolve(&query.trait_name) else {
        return TraitIncomingResult::undetermined(&query.trait_name, false, Vec::new());
    };

    let source = query.damage_source.as_deref().and_then(parse_damage_source);
    let requirements = effective_requirements(&query.trait_name, source);

    let missing: Vec<String> = requirements
        .iter()
        .filter(|field| !satisfied(**field, query))
        .map(|field| field.json_name().to_string())
        .collect();
    if !missing.is_empty() {
        return TraitIncomingResult::undetermined(&query.trait_name, true, missing);
    }

    // source 缺省按 MainSkill 处理：只有依赖 source 的特性会要求该字段，
    // 其余特性对 source 不敏感（实现里均忽略），不会产生静默错误。
    let source = source.unwrap_or(DamageSource::MainSkill);
    let attack_type = query.attack_type.as_deref().unwrap_or("normal");
    let effective_cost = query.effective_cost.unwrap_or(0);
    let original_type_modifier = query.original_type_modifier.unwrap_or(1.0);
    let state = build_stub_state(query);
    let skill = evaluated_skill(query);

    let incoming_multiplier =
        trait_impl.get_incoming_damage_modifier(&state, 0, attack_type, source, effective_cost);
    let type_modifier_override = trait_impl.get_type_modifier_override(
        &state,
        1, // attacker_idx
        0, // defender_idx
        &skill,
        original_type_modifier,
    );

    TraitIncomingResult {
        trait_name: query.trait_name.clone(),
        known: true,
        determinate: true,
        missing: Vec::new(),
        incoming_multiplier,
        type_modifier_override,
    }
}

/// 某上下文项是否已被调用方提供。
fn satisfied(field: TraitIncomingField, query: &TraitIncomingQuery) -> bool {
    match field {
        Field::DamageSource => query.damage_source.is_some(),
        Field::AttackType => query.attack_type.is_some(),
        Field::EffectiveCost => query.effective_cost.is_some(),
        Field::AttackerTypes => query.attacker_types.is_some(),
        Field::AttackerEnergy => query.attacker_energy.is_some(),
        Field::DefenderCarriedSkillTypes => query.defender_carried_skill_types.is_some(),
        Field::DefenderBattleLevel => query.defender_battle_level.is_some(),
        Field::DefenderMovesFirst => query.defender_moves_first.is_some(),
        Field::OriginalTypeModifier => query.original_type_modifier.is_some(),
    }
}

/// 按 `damageSource` 收窄需求：仅主技能通道生效的特性，在非 MainSkill 时
/// 只需要 `damageSource`（其余字段引擎根本不会读，不应误报「未知」）。
fn effective_requirements(
    trait_name: &str,
    source: Option<DamageSource>,
) -> &'static [TraitIncomingField] {
    let full = TRAIT_INCOMING_REQUIREMENTS
        .iter()
        .find(|(name, _)| *name == trait_name)
        .map(|(_, fields)| *fields)
        .unwrap_or(&[]);
    let non_main_skill = matches!(source, Some(s) if s != DamageSource::MainSkill);
    if non_main_skill && MAIN_SKILL_ONLY_TRAITS.contains(&trait_name) {
        &[Field::DamageSource]
    } else {
        full
    }
}

/// 伤害来源字符串 → 枚举（与引擎 `DamageSource` 一一对应）。
fn parse_damage_source(value: &str) -> Option<DamageSource> {
    match value {
        "mainSkill" | "main_skill" => Some(DamageSource::MainSkill),
        "counterAttack" | "counter_attack" => Some(DamageSource::CounterAttack),
        "starfallExplosion" | "starfall_explosion" => Some(DamageSource::StarfallExplosion),
        "statusTick" | "status_tick" => Some(DamageSource::StatusTick),
        _ => None,
    }
}

/// 被评估的技能（`id/name = evaluated`，系别取查询值）。
fn evaluated_skill(query: &TraitIncomingQuery) -> BattleSkillSpec {
    BattleSkillSpec {
        id: "evaluated".to_string(),
        name: "evaluated".to_string(),
        power: 0,
        r#type: query.attack_type.clone().unwrap_or_else(|| "normal".to_string()),
        category: "physical".to_string(),
        energy_cost: query.effective_cost.unwrap_or(0),
        ..Default::default()
    }
}

/// 构造最小对局桩：side 0 = 防守方，side 1 = 攻击方。
fn build_stub_state(query: &TraitIncomingQuery) -> BattleState {
    let defender_types = vec!["normal".to_string()];
    let defender_skills: Vec<BattleSkillSpec> = query
        .defender_carried_skill_types
        .clone()
        .unwrap_or_default()
        .iter()
        .enumerate()
        .map(|(i, t)| BattleSkillSpec {
            id: format!("carried_{i}"),
            name: format!("carried_{i}"),
            r#type: t.clone(),
            category: "physical".to_string(),
            power: 0,
            ..Default::default()
        })
        .collect();
    let mut defender_pet = make_pet(
        "defender",
        &defender_types,
        defender_skills,
        Some(query.trait_name.as_str()),
    );
    if let Some(level) = query.defender_battle_level {
        // `battle_level()` 优先读 level_truth/override；此处只给基础等级，
        // 语义=调用方已算好的有效等级（文档写明，避免二次扣减降级层）。
        defender_pet.spec.level = level;
        defender_pet.level_truth = None;
        defender_pet.level_override = None;
        defender_pet.level_down_stacks = 0;
    }

    let attacker_skills: Vec<BattleSkillSpec> = vec![BattleSkillSpec {
        id: "attacker_skill".to_string(),
        name: "attacker_skill".to_string(),
        r#type: query.attack_type.clone().unwrap_or_else(|| "normal".to_string()),
        category: "physical".to_string(),
        power: 0,
        energy_cost: query.effective_cost.unwrap_or(0),
        ..Default::default()
    }];
    let attacker_types = query
        .attacker_types
        .clone()
        .unwrap_or_else(|| vec!["normal".to_string()]);
    let mut attacker_pet = make_pet("attacker", &attacker_types, attacker_skills, None);
    if let Some(energy) = query.attacker_energy {
        attacker_pet.energy = energy;
    }

    let side = |pet: PetBattleState| BattleSide {
        pets: vec![pet],
        current_idx: 0,
        lives: 4,
        ..Default::default()
    };

    let mut state = BattleState {
        sides: vec![side(defender_pet), side(attacker_pet)],
        ..Default::default()
    };
    // 展翅按 `current_skill_first_idx != Some(defender_idx=0)` 判「后手」。
    // 必须显式写攻击方索引：留 None 也会被当成后手，造成误触 1.25。
    match query.defender_moves_first {
        Some(true) => state.phase_context.current_skill_first_idx = Some(0),
        Some(false) => state.phase_context.current_skill_first_idx = Some(1),
        None => {}
    }
    state
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::abilities::{AbilityHooks, TraitAwareHooks, TraitRegistry};

    fn query(trait_name: &str) -> TraitIncomingQuery {
        TraitIncomingQuery {
            trait_name: trait_name.to_string(),
            damage_source: Some("mainSkill".to_string()),
            attack_type: Some("water".to_string()),
            effective_cost: Some(3),
            attacker_types: Some(vec!["water".to_string()]),
            attacker_energy: Some(5),
            defender_carried_skill_types: Some(vec!["water".to_string()]),
            defender_battle_level: Some(60),
            defender_moves_first: Some(true),
            original_type_modifier: Some(2.0),
        }
    }

    #[test]
    fn absolute_order_is_stab_aware() {
        let mut q = query("绝对秩序");
        let hit = query_trait_incoming(&q);
        assert!(hit.known && hit.determinate);
        assert_eq!(hit.incoming_multiplier, 1.0, "水系打水系 = 本系，不减伤");

        q.attack_type = Some("fire".to_string());
        let hit = query_trait_incoming(&q);
        assert_eq!(hit.incoming_multiplier, 0.5, "非本系攻击 -50%");
    }

    #[test]
    fn absolute_order_non_main_source_is_neutral_without_extra_context() {
        let q = TraitIncomingQuery {
            trait_name: "绝对秩序".to_string(),
            damage_source: Some("starfallExplosion".to_string()),
            ..Default::default()
        };
        let hit = query_trait_incoming(&q);
        assert!(hit.determinate, "非主技能只需 source 即可判定");
        assert_eq!(hit.incoming_multiplier, 1.0);
    }

    #[test]
    fn polarization_and_quan_bian_zhen_use_carried_types() {
        let mut q = query("偏振");
        assert_eq!(query_trait_incoming(&q).incoming_multiplier, 0.6);
        q.attack_type = Some("fire".to_string());
        assert_eq!(query_trait_incoming(&q).incoming_multiplier, 1.0);

        let mut q = query("完全偏振");
        assert_eq!(query_trait_incoming(&q).type_modifier_override, Some(0.5));
        q.attack_type = Some("fire".to_string());
        assert_eq!(query_trait_incoming(&q).type_modifier_override, None);
    }

    #[test]
    fn jing_xia_and_zhu_hun_niao_zero_damage_conditions() {
        let mut q = query("惊吓");
        q.attacker_energy = Some(0);
        assert_eq!(query_trait_incoming(&q).incoming_multiplier, 0.0);
        q.attacker_energy = Some(5);
        assert_eq!(query_trait_incoming(&q).incoming_multiplier, 1.0);

        let mut q = query("逐魂鸟");
        q.effective_cost = Some(1);
        assert_eq!(query_trait_incoming(&q).incoming_multiplier, 0.0);
        q.effective_cost = Some(2);
        assert_eq!(query_trait_incoming(&q).incoming_multiplier, 1.0);
    }

    #[test]
    fn zhan_chi_uses_explicit_first_move_flag() {
        let mut q = query("展翅");
        q.defender_moves_first = Some(false);
        assert_eq!(query_trait_incoming(&q).incoming_multiplier, 1.25, "后手易伤");
        q.defender_moves_first = Some(true);
        assert_eq!(query_trait_incoming(&q).incoming_multiplier, 1.0, "先手不触发");
    }

    #[test]
    fn level_traits_use_battle_level() {
        for name in ["恶龙的奢望", "圣龙的心愿", "圣龙的守护"] {
            let mut q = query(name);
            q.defender_battle_level = Some(79);
            let low = query_trait_incoming(&q).incoming_multiplier;
            q.defender_battle_level = Some(80);
            let high = query_trait_incoming(&q).incoming_multiplier;
            assert!(low > 1.0, "{name} 79 级应易伤，实际 {low}");
            assert_eq!(high, 1.0, "{name} 80 级应中性");
        }
    }

    #[test]
    fn carnival_amplifies_super_effective_damage() {
        let mut q = query("狂欢开始");
        assert_eq!(query_trait_incoming(&q).type_modifier_override, Some(2.5));
        q.original_type_modifier = Some(1.0);
        assert_eq!(query_trait_incoming(&q).type_modifier_override, None, "非克制不触发");
    }

    #[test]
    fn missing_context_is_undetermined_not_neutral() {
        let q = TraitIncomingQuery {
            trait_name: "惊吓".to_string(),
            ..Default::default()
        };
        let hit = query_trait_incoming(&q);
        assert!(hit.known && !hit.determinate, "{hit:?}");
        assert!(hit.missing.contains(&"damageSource".to_string()), "{hit:?}");
        assert_eq!(hit.incoming_multiplier, 1.0);
    }

    #[test]
    fn unknown_trait_is_flagged_not_zeroed() {
        let q = TraitIncomingQuery {
            trait_name: "不存在的特性".to_string(),
            ..Default::default()
        };
        let hit = query_trait_incoming(&q);
        assert!(!hit.known && !hit.determinate);
        assert!(hit.is_neutral());
    }

    /// 对拍：查询结果必须与真实 `TraitAwareHooks` 分派（含 CompositeTrait）一致，
    /// 防止查询接错 side / 漏字段而「计算器与实战不一致」。
    #[test]
    fn query_matches_real_trait_aware_hooks() {
        let hooks = TraitAwareHooks::new(TraitRegistry::default_registry());
        let cases = [
            ("绝对秩序", "water", "mainSkill", 3),
            ("绝对秩序", "fire", "mainSkill", 3),
            ("绝对秩序", "fire", "counterAttack", 0),
            ("偏振", "water", "mainSkill", 3),
            ("偏振", "fire", "mainSkill", 3),
            ("惊吓", "water", "mainSkill", 3),
            ("逐魂鸟", "water", "mainSkill", 1),
            ("展翅", "water", "mainSkill", 3),
            ("完全偏振", "water", "mainSkill", 3),
            ("狂欢开始", "water", "mainSkill", 3),
        ];
        for (name, attack_type, source, cost) in cases {
            let q = TraitIncomingQuery {
                trait_name: name.to_string(),
                damage_source: Some(source.to_string()),
                attack_type: Some(attack_type.to_string()),
                effective_cost: Some(cost),
                attacker_types: Some(vec!["fire".to_string()]),
                attacker_energy: Some(0),
                defender_carried_skill_types: Some(vec!["water".to_string()]),
                defender_battle_level: Some(79),
                defender_moves_first: Some(false),
                original_type_modifier: Some(2.0),
            };
            let state = build_stub_state(&q);
            let skill = evaluated_skill(&q);
            let source_enum = parse_damage_source(source).unwrap();
            let real_incoming = hooks.get_incoming_damage_modifier(
                &state,
                0,
                attack_type,
                source_enum,
                cost,
            );
            let real_type = hooks
                .get_type_modifier_override(&state, 1, 0, &skill, 2.0);
            let hit = query_trait_incoming(&q);
            assert!(hit.determinate, "{name} 应可判定：{hit:?}");
            assert_eq!(
                hit.incoming_multiplier, real_incoming,
                "{name} incoming 与真实 hooks 不一致"
            );
            assert_eq!(
                hit.type_modifier_override, real_type,
                "{name} type override 与真实 hooks 不一致"
            );
        }
    }

    /// 守卫：任何会改变受击乘区/克制倍率的已注册特性，必须登记在需求表。
    #[test]
    fn every_registered_incoming_trait_is_covered() {
        let registry = trait_registry_singleton();
        let mut unexplained = Vec::new();
        for name in registry.registered_names() {
            let mut probes = Vec::new();
            for source in ["mainSkill", "counterAttack", "starfallExplosion", "statusTick"] {
                for energy in [0, 10] {
                    for cost in [0, 1, 2, 4] {
                        for level in [79, 80] {
                            for moves_first in [true, false] {
                                for original in [0.5, 1.0, 2.0] {
                                    probes.push(TraitIncomingQuery {
                                        trait_name: name.to_string(),
                                        damage_source: Some(source.to_string()),
                                        attack_type: Some("water".to_string()),
                                        effective_cost: Some(cost),
                                        attacker_types: Some(vec!["fire".to_string()]),
                                        attacker_energy: Some(energy),
                                        defender_carried_skill_types: Some(vec![
                                            "water".to_string()
                                        ]),
                                        defender_battle_level: Some(level),
                                        defender_moves_first: Some(moves_first),
                                        original_type_modifier: Some(original),
                                    });
                                }
                            }
                        }
                    }
                }
            }
            let active = probes.iter().any(|q| {
                let r = query_trait_incoming(q);
                r.determinate && !r.is_neutral()
            });
            if active
                && !TRAIT_INCOMING_REQUIREMENTS
                    .iter()
                    .any(|(n, _)| *n == name)
            {
                unexplained.push(name);
            }
        }
        assert!(
            unexplained.is_empty(),
            "以下特性的受击侧效果未登记在 TRAIT_INCOMING_REQUIREMENTS：{unexplained:?}"
        );
    }
}
