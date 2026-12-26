//! 特性威力规则查询（ADR-315）——计算器/对位分析的单一真相源。
//!
//! # 为什么存在
//!
//! 伤害计算器此前**没有任何特性通道**：Web/Windows 把
//! `fixed_power_delta / power_percent_delta / trait_power_percent_delta`
//! 硬编码为 0，Android 只能手填百分比，另有一份 Kotlin 静态表
//! （`TraitPowerResolver.kt`）与引擎实现形成双源。用户实测
//! 「圣凯布姆龙（热成像）草虫冲击 75 威力 → 实战 471，计算器 235」
//! 就是这条通道缺失的直接后果（235 = 无特性值，471 = 威力 150 值）。
//!
//! # 口径（重要）
//!
//! - **数值一律来自引擎真实特性实现**：本模块只构造最小 [`BattleState`] 桩，
//!   然后调用 [`Trait::get_power_modifier`] /
//!   [`Trait::get_power_percent_delta`] / [`Trait::get_fixed_power_modifier`]
//!   三个通道。禁止在此重写条件判断（否则又是一份第二实现，L1-016）。
//! - **三通道必须同时取**：只取 `get_power_modifier` 会静默漏掉另外 24 个特性
//!   （历史事故形态见 `tests/trait_stat_channels.rs`「11 个特性静默失效」）。
//! - **`determinate == false` 时一律返回 0**：表示「上下文不足，无法判定」，
//!   消费端**禁止**把这种 0 当成「特性不生效」呈现，必须区分「灰=未知」与
//!   「灰=不生效」。这是 L1-019「禁止静默近似」在特性域的落地。
//! - **已知不可静态判定**：`变形活画`（依赖敌方增益层数）与 `冰雪魂魄`
//!   （依赖天气 + 敌方冻结层数）在 [`TraitContextField::Unsupported`] 中登记，
//!   永远 `determinate=false`，由 UI 转手动填写；收敛路径见
//!   `docs/数据债台账.md`。
//!
//! ✅ 符合 L1-016（单点实现）、L1-018（规则值唯一真相源 = Core）、L1-019（不静默近似）

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use crate::abilities::trait_registry_singleton;
use crate::models::battle_pet_spec::BattlePetSpec;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::{BattleSide, BattleState};
use crate::models::pet_battle_state::PetBattleState;

/// 判定某特性的威力加成所必需的上下文项。
///
/// 每一项对应 [`TraitPowerQuery`] 的一个可选字段；缺失即 `missing` 命中，
/// 该次查询判为「不可判定」。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TraitContextField {
    /// 本次行动是否先手（破空 / 顺风）
    SelfMovesFirst,
    /// 上回合双方使用过的技能系别（热成像 / 冷光源）
    LastTurnUsedSkillTypes,
    /// 自身携带技能的系别列表（冻土统计冰系技能数 / 向心力对齐槽位）
    SelfCarriedSkillTypes,
    /// 敌方当前精灵携带技能的能耗列表（冰钻 / 烈冰钻）
    EnemyCarriedEnergyCosts,
    /// 敌方当前精灵携带技能的系别列表（血型吸引）
    EnemyCarriedSkillTypes,
    /// 敌方当前精灵血脉（绒粉星光 / 月光审判）：`"leader"` = 首领血脉，
    /// `"type:<系别>"` = 属性血脉。PR #503 后引擎按血脉判定，不再读领袖形态；
    /// 调用方未提供时，月光审判回退到查询里旧的 `enemyHasLeaderForm` 字段作兼容代理，
    /// 绒粉星光不触发（官方文本要求敌方确有属性血脉）。
    EnemyBloodline,
    /// 敌方身上的星陨印记层数（坠星 / 观星）
    EnemyMeteorStacks,
    /// 自身特性带来的增益层数（圣火骑士 / 水翼飞升 / 拨浪鼓 等）
    SelfTraitBuffStacks,
    /// 目标技能在自身携带列表中的槽位下标（向心力）
    SkillSlotIndex,
    /// 自身本回合是否处于爆发态（电流刺激）
    SelfBurstActive,
    /// 静态上下文无法判定（变更活画 / 冰雪魂魄）——永远转人工
    Unsupported,
}

impl TraitContextField {
    /// 上报给消费端的字段名（与 [`TraitPowerQuery`] 的 camelCase 字段同名）。
    pub const fn json_name(self) -> &'static str {
        match self {
            Self::SelfMovesFirst => "selfMovesFirst",
            Self::LastTurnUsedSkillTypes => "lastTurnUsedSkillTypes",
            Self::SelfCarriedSkillTypes => "selfCarriedSkillTypes",
            Self::EnemyCarriedEnergyCosts => "enemyCarriedEnergyCosts",
            Self::EnemyCarriedSkillTypes => "enemyCarriedSkillTypes",
            Self::EnemyBloodline => "enemyBloodline",
            Self::EnemyMeteorStacks => "enemyMeteorStacks",
            Self::SelfTraitBuffStacks => "selfTraitBuffStacks",
            Self::SkillSlotIndex => "skillSlotIndex",
            Self::SelfBurstActive => "selfBurstActive",
            Self::Unsupported => "unsupported",
        }
    }
}

use TraitContextField as Field;

/// 具备威力通道的特性 → 必需上下文表。
///
/// **这是唯一一张「哪些特性需要什么」的表**，与 [`TraitPowerQuery`] 字段一一对应。
/// 新增会返回非零威力加成的特性时**必须**在此登记，否则
/// [`tests::every_registered_power_trait_is_covered`] 会变红（防止重演
/// 「特性静默失效」事故）。
pub const TRAIT_POWER_REQUIREMENTS: &[(&str, &[TraitContextField])] = &[
    // —— get_power_modifier 通道（13）——
    ("不移", &[]),
    ("挺起胸脯", &[]),
    ("\u{201C}国王\u{201D}的威严", &[]),
    ("勇敢", &[]),
    ("破空", &[Field::SelfMovesFirst]),
    ("顺风", &[Field::SelfMovesFirst]),
    ("热成像", &[Field::LastTurnUsedSkillTypes]),
    ("冷光源", &[Field::LastTurnUsedSkillTypes]),
    ("涂鸦", &[]),
    ("冰钻", &[Field::EnemyCarriedEnergyCosts]),
    ("坠星", &[Field::EnemyMeteorStacks]),
    ("圣火骑士", &[Field::SelfTraitBuffStacks]),
    ("水翼飞升", &[Field::SelfTraitBuffStacks]),
    // —— get_power_percent_delta 通道（12）——
    ("变形活画", &[Field::Unsupported]),
    ("冰雪魂魄", &[Field::Unsupported]),
    ("拨浪鼓", &[Field::SelfTraitBuffStacks]),
    ("定向精炼", &[Field::SelfTraitBuffStacks]),
    ("冻土", &[Field::SelfCarriedSkillTypes]),
    ("夺目", &[]),
    ("观星", &[Field::EnemyMeteorStacks]),
    ("绒粉星光", &[Field::EnemyBloodline]),
    ("身经百练", &[Field::SelfTraitBuffStacks]),
    ("目空", &[]),
    ("烈冰钻", &[Field::EnemyCarriedEnergyCosts]),
    ("月光审判", &[Field::EnemyBloodline]),
    // —— get_fixed_power_modifier 通道（12）——
    ("电流刺激", &[Field::SelfBurstActive]),
    ("斗技", &[Field::SelfTraitBuffStacks]),
    ("共鸣", &[]),
    ("齐鸣", &[]),
    ("光度换算", &[Field::SelfTraitBuffStacks]),
    ("换碟", &[]),
    ("剪影", &[Field::SelfTraitBuffStacks]),
    ("契约的形状", &[Field::SelfTraitBuffStacks]),
    ("向心力", &[Field::SkillSlotIndex, Field::SelfCarriedSkillTypes]),
    ("血型吸引", &[Field::EnemyCarriedSkillTypes]),
    ("蒸汽革命", &[Field::SelfTraitBuffStacks]),
    ("蒸汽膨胀", &[Field::SelfTraitBuffStacks]),
];

/// 特性威力查询请求。
///
/// 所有 `Option` 字段语义 = 「调用方是否知道这个上下文」；`None` 表示未知，
/// 若该特性需要它则查询结果判为不可判定（不猜）。
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TraitPowerQuery {
    /// 特性中文名（= `TraitRegistry` 的注册键，如「热成像」）
    pub trait_name: String,
    /// 技能名（共鸣 / 齐鸣 / 换碟 等按技能名判定的特性需要）
    pub skill_name: String,
    /// 技能系别（英文枚举名，如 `bug`）
    pub skill_type: String,
    /// 技能原始能耗
    pub skill_energy_cost: i32,
    /// 技能是否为攻击技能
    pub skill_is_attack: bool,
    /// 技能是否带附加效果
    pub skill_has_additional_effects: bool,
    /// 自身系别列表（如 `["fire","bug"]`，涂鸦用）
    pub self_types: Vec<String>,
    /// 自身携带技能系别（按槽位顺序；冻土用）
    pub self_carried_skill_types: Option<Vec<String>>,
    /// 目标技能在自身携带列表中的下标（向心力用）
    pub skill_slot_index: Option<i32>,
    /// 敌方当前精灵携带技能能耗（冰钻 / 烈冰钻用）
    pub enemy_carried_energy_costs: Option<Vec<i32>>,
    /// 敌方当前精灵携带技能系别（血型吸引用）
    pub enemy_carried_skill_types: Option<Vec<String>>,
    /// 敌方是否领袖形态（旧字段；现作「首领血脉」的兼容代理——月光审判用）
    pub enemy_has_leader_form: Option<bool>,
    /// 敌方当前精灵血脉：`"leader"`（首领血脉）或 `"type:<系别>"`（属性血脉）；
    /// `None` = 未知。PR #503 后绒粉星光 / 月光审判按此判定。
    pub enemy_bloodline: Option<String>,
    /// 上回合双方使用过的技能系别（热成像 / 冷光源用）
    pub last_turn_used_skill_types: Option<Vec<String>>,
    /// 本次行动是否先手（破空 / 顺风用）
    pub self_moves_first: Option<bool>,
    /// 敌方身上的星陨印记层数（坠星 / 观星用）
    pub enemy_meteor_stacks: Option<i32>,
    /// 自身特性增益层数（圣火骑士 / 拨浪鼓 / 蒸汽革命 等用）
    pub self_trait_buff_stacks: Option<HashMap<String, i32>>,
    /// 自身本回合是否处于爆发态（电流刺激用）
    pub self_burst_active: Option<bool>,
}

/// 特性威力查询结果（三通道分离，禁止在 Core 里合并）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TraitPowerResult {
    /// 查询的特性名（原样回显）
    pub trait_name: String,
    /// 特性是否在注册表中存在（false = 未知特性，不代表「无加成」）
    pub known: bool,
    /// 上下文是否足以判定；false 时三个通道恒为 0，消费端不得据此认定「不生效」
    pub determinate: bool,
    /// 缺失/不可用的上下文项（[`TraitContextField::json_name`]）
    pub missing: Vec<String>,
    /// `get_power_modifier` 通道（小数比例，1.0 = +100%）
    pub power_percent: f64,
    /// `get_power_percent_delta` 通道（小数比例）
    pub power_percent_delta: f64,
    /// `get_fixed_power_modifier` 通道（固定威力）
    pub fixed_power: i32,
}

impl TraitPowerResult {
    fn undetermined(trait_name: &str, known: bool, missing: Vec<String>) -> Self {
        Self {
            trait_name: trait_name.to_string(),
            known,
            determinate: false,
            missing,
            power_percent: 0.0,
            power_percent_delta: 0.0,
            fixed_power: 0,
        }
    }

    /// 三个通道是否全为 0（= 本次不产生任何威力加成）。
    pub fn is_zero(&self) -> bool {
        self.power_percent == 0.0 && self.power_percent_delta == 0.0 && self.fixed_power == 0
    }
}

/// 查询某特性对某技能的威力加成。
///
/// 返回值的 `determinate=false` 表示「上下文不足，无法判定」，此时三通道恒 0。
/// 调用方必须先看 `determinate`，再决定用自动值还是转人工填写（L1-019）。
pub fn query_trait_power(query: &TraitPowerQuery) -> TraitPowerResult {
    let registry = trait_registry_singleton();
    let Some(trait_impl) = registry.resolve(&query.trait_name) else {
        // 未注册特性：known=false，不代表「没有加成」——消费端须提示「未收录」
        return TraitPowerResult::undetermined(&query.trait_name, false, Vec::new());
    };

    let requirements = TRAIT_POWER_REQUIREMENTS
        .iter()
        .find(|(name, _)| *name == query.trait_name)
        .map(|(_, fields)| *fields)
        .unwrap_or(&[]);

    let missing: Vec<String> = requirements
        .iter()
        .filter(|field| !satisfied(**field, query))
        .map(|field| field.json_name().to_string())
        .collect();

    if !missing.is_empty() {
        return TraitPowerResult::undetermined(&query.trait_name, true, missing);
    }

    let state = build_stub_state(query);
    let skill = evaluated_skill(query);

    TraitPowerResult {
        trait_name: query.trait_name.clone(),
        known: true,
        determinate: true,
        missing: Vec::new(),
        power_percent: trait_impl.get_power_modifier(&state, 0, &skill),
        power_percent_delta: trait_impl.get_power_percent_delta(&state, 0, &skill),
        fixed_power: trait_impl.get_fixed_power_modifier(&state, 0, &skill),
    }
}

/// 该上下文项是否已被调用方提供。
fn satisfied(field: TraitContextField, query: &TraitPowerQuery) -> bool {
    match field {
        TraitContextField::SelfMovesFirst => query.self_moves_first.is_some(),
        TraitContextField::LastTurnUsedSkillTypes => {
            query.last_turn_used_skill_types.is_some()
        }
        TraitContextField::SelfCarriedSkillTypes => query.self_carried_skill_types.is_some(),
        TraitContextField::EnemyCarriedEnergyCosts => {
            query.enemy_carried_energy_costs.is_some()
        }
        TraitContextField::EnemyCarriedSkillTypes => query.enemy_carried_skill_types.is_some(),
        // 血脉未提供时，月光审判回退到旧的领袖形态上下文（兼容代理，见下方 rebuild_enemy）
        TraitContextField::EnemyBloodline => {
            query.enemy_bloodline.is_some() || query.enemy_has_leader_form.is_some()
        }
        TraitContextField::EnemyMeteorStacks => query.enemy_meteor_stacks.is_some(),
        TraitContextField::SelfTraitBuffStacks => query.self_trait_buff_stacks.is_some(),
        TraitContextField::SkillSlotIndex => query.skill_slot_index.is_some(),
        TraitContextField::SelfBurstActive => query.self_burst_active.is_some(),
        // 静态上下文永远无法提供——恒为缺失，迫使消费端转人工
        TraitContextField::Unsupported => false,
    }
}

/// 被评估的技能（id 与自身携带列表第 `skill_slot_index` 项对齐，供向心力匹配）。
fn evaluated_skill(query: &TraitPowerQuery) -> BattleSkillSpec {
    let id = match query.skill_slot_index {
        Some(idx) if idx >= 0 => format!("carried_{idx}"),
        _ => "evaluated".to_string(),
    };
    BattleSkillSpec {
        id,
        name: query.skill_name.clone(),
        power: 0,
        r#type: query.skill_type.clone(),
        category: if query.skill_is_attack {
            "physical".to_string()
        } else {
            "status".to_string()
        },
        energy_cost: query.skill_energy_cost,
        has_additional_effects: query.skill_has_additional_effects,
        ..Default::default()
    }
}

/// 构造最小对局桩：左右各 1 只在场精灵，其余字段按查询填充。
///
/// 只填特性实现真正读到的字段（见各特性文件），不模拟回合推进。
fn build_stub_state(query: &TraitPowerQuery) -> BattleState {
    let self_skill_types = query.self_carried_skill_types.clone().unwrap_or_default();
    let self_skills: Vec<BattleSkillSpec> = self_skill_types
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
    let slot_order: Vec<i32> = (0..self_skills.len() as i32).collect();

    let mut self_pet = make_pet(
        "self",
        &query.self_types,
        self_skills,
        Some(query.trait_name.as_str()),
    );
    self_pet.skill_slot_order = slot_order;
    if let Some(buffs) = &query.self_trait_buff_stacks {
        self_pet.trait_buffs = buffs.clone();
    }

    let enemy_skills: Vec<BattleSkillSpec> = query
        .enemy_carried_skill_types
        .clone()
        .unwrap_or_default()
        .iter()
        .enumerate()
        .map(|(i, t)| BattleSkillSpec {
            id: format!("enemy_{i}"),
            name: format!("enemy_{i}"),
            r#type: t.clone(),
            category: "physical".to_string(),
            power: 0,
            ..Default::default()
        })
        .collect();
    let mut enemy_pet = make_pet("enemy", &["normal".to_string()], enemy_skills, None);
    if let Some(costs) = &query.enemy_carried_energy_costs {
        // 能耗列表优先于系别列表：按给定能耗重建敌方技能面
        enemy_pet.spec.skills = costs
            .iter()
            .enumerate()
            .map(|(i, c)| BattleSkillSpec {
                id: format!("enemy_{i}"),
                name: format!("enemy_{i}"),
                r#type: query
                    .enemy_carried_skill_types
                    .as_ref()
                    .and_then(|ts| ts.get(i))
                    .cloned()
                    .unwrap_or_else(|| "normal".to_string()),
                category: "physical".to_string(),
                power: 0,
                energy_cost: *c,
                ..Default::default()
            })
            .collect();
    }
    // 敌方血脉（PR #503：绒粉星光 / 月光审判按血脉判定，与 trait 实现同口径）：
    // - "leader"            ⇒ bloodline_type = leader
    // - "type:<系别>"       ⇒ bloodline_type = type + bloodline_element
    // - 未提供、且旧字段 enemyHasLeaderForm=true ⇒ 按「首领血脉」兼容代理（旧调用方不改也能得到
    //   与此前一致的首领判定）；enemyHasLeaderForm=false 不推断属性血脉——官方文本「敌方非本系
    //   系别血脉时」要求敌方确有属性血脉，缺证据不触发（L1-019，不静默近似为加成）。
    let bloodline = query.enemy_bloodline.clone().or_else(|| {
        (query.enemy_has_leader_form == Some(true)).then(|| "leader".to_string())
    });
    if let Some(b) = bloodline {
        if b == "leader" {
            enemy_pet.spec.bloodline_type = Some("leader".to_string());
            enemy_pet.spec.bloodline_element = None;
        } else if let Some(element) = b.strip_prefix("type:") {
            if !element.is_empty() {
                enemy_pet.spec.bloodline_type = Some("type".to_string());
                enemy_pet.spec.bloodline_element = Some(element.to_string());
            }
        }
    }

    let side = |pet: PetBattleState| BattleSide {
        pets: vec![pet],
        current_idx: 0,
        lives: 4,
        ..Default::default()
    };

    let mut state = BattleState {
        sides: vec![side(self_pet), side(enemy_pet)],
        ..Default::default()
    };

    if let Some(types) = &query.last_turn_used_skill_types {
        state.last_turn_used_skill_types = types.iter().cloned().collect();
    }
    if query.self_moves_first == Some(true) {
        state.phase_context.current_skill_first_idx = Some(0);
    }
    if query.self_burst_active == Some(true) {
        state.phase_context.burst_active_side = Some(0);
    }
    if let Some(stacks) = query.enemy_meteor_stacks {
        state.sides[1].add_mark(crate::models::team_mark::MarkType::Meteor, stacks);
    }
    state
}

pub(crate) fn make_pet(
    id: &str,
    types: &[String],
    skills: Vec<BattleSkillSpec>,
    trait_name: Option<&str>,
) -> PetBattleState {
    PetBattleState {
        spec: BattlePetSpec {
            id: id.to_string(),
            name: id.to_string(),
            types: types.to_vec(),
            level: 60,
            trait_name: trait_name.map(str::to_string),
            skills,
            ..Default::default()
        },
        instance_id: 0,
        max_hp: 100,
        current_hp: 100,
        energy: 10,
        energy_cap: 10,
        ..Default::default()
    }
}

impl TraitPowerQuery {
    /// 供调用方构造「自身携带技能」时的槽位对齐约定：
    /// 第 `i` 个携带技能的 id 恒为 `carried_{i}`，与 [`evaluated_skill`] 一致。
    pub fn carried_skill_id(slot_index: usize) -> String {
        format!("carried_{slot_index}")
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn query(trait_name: &str, skill_type: &str) -> TraitPowerQuery {
        TraitPowerQuery {
            trait_name: trait_name.to_string(),
            skill_type: skill_type.to_string(),
            skill_is_attack: true,
            skill_energy_cost: 2,
            ..Default::default()
        }
    }

    /// 用户实测样本：圣凯布姆龙（热成像）草虫冲击 → 小丑公爵。
    ///
    /// 热成像 = 上回合双方有精灵使用火系技能 → 本回合自己虫系技能威力 +100%。
    /// 这条断言钉住「计算器 235 vs 实战 471」的根因：加成确实是 ×2 威力。
    #[test]
    fn re_cheng_xiang_doubles_bug_power_when_fire_used_last_turn() {
        let mut q = query("热成像", "bug");
        q.last_turn_used_skill_types = Some(vec!["fire".to_string()]);
        let r = query_trait_power(&q);
        assert!(r.known && r.determinate, "{r:?}");
        assert_eq!(r.power_percent, 1.0, "虫系技能威力 +100%");
        assert!(r.missing.is_empty());
    }

    /// 上回合没火系 → 判定成立但加成为 0（灰=不生效，与「灰=未知」区分）。
    #[test]
    fn re_cheng_xiang_zero_without_fire() {
        let mut q = query("热成像", "bug");
        q.last_turn_used_skill_types = Some(vec!["water".to_string()]);
        let r = query_trait_power(&q);
        assert!(r.determinate);
        assert!(r.is_zero(), "{r:?}");
    }

    /// 上下文缺失 → 不可判定，且三通道强制为 0（禁止近似）。
    #[test]
    fn missing_context_is_undetermined_not_zero() {
        let q = query("热成像", "bug");
        let r = query_trait_power(&q);
        assert!(r.known);
        assert!(!r.determinate);
        assert_eq!(r.missing, vec!["lastTurnUsedSkillTypes".to_string()]);
        assert!(r.is_zero());
    }

    /// 纯技能条件特性：无需外部上下文即可判定。
    #[test]
    fn skill_only_traits_are_determinate() {
        let mut q = query("勇敢", "normal");
        q.skill_energy_cost = 4;
        let r = query_trait_power(&q);
        assert!(r.determinate && r.missing.is_empty());
        assert_eq!(r.power_percent, 0.4, "勇敢：能耗>3 时 +40%");

        let mut cheap = query("勇敢", "normal");
        cheap.skill_energy_cost = 2;
        assert!(query_trait_power(&cheap).is_zero());
    }

    #[test]
    fn cold_light_and_tu_ya_channels() {
        let mut cold = query("冷光源", "ice");
        cold.last_turn_used_skill_types = Some(vec!["flying".to_string()]);
        assert_eq!(query_trait_power(&cold).power_percent, 1.0);

        let mut tuya = query("涂鸦", "fire");
        tuya.self_types = vec!["water".to_string()];
        assert_eq!(query_trait_power(&tuya).power_percent, 0.5);

        // 本系技能不享受涂鸦加成
        let mut stab = query("涂鸦", "water");
        stab.self_types = vec!["water".to_string()];
        assert!(query_trait_power(&stab).is_zero());
    }

    /// 三通道各自都要被取到——只取一个通道会漏掉另外两族。
    #[test]
    fn all_three_channels_are_reported() {
        // get_power_modifier：破空（先手 +75%）
        let mut po = query("破空", "normal");
        po.self_moves_first = Some(true);
        assert_eq!(query_trait_power(&po).power_percent, 0.75);

        // get_power_percent_delta：夺目（非光系 +?%）
        let duo = query("夺目", "fire");
        assert!(query_trait_power(&duo).power_percent_delta > 0.0);

        // get_fixed_power_modifier：齐鸣（虫鸣 +20 固定威力）
        let mut qi = query("齐鸣", "bug");
        qi.skill_name = "虫鸣".to_string();
        assert_eq!(query_trait_power(&qi).fixed_power, 20);
    }

    #[test]
    fn unsupported_traits_never_guess() {
        for name in ["变形活画", "冰雪魂魄"] {
            let r = query_trait_power(&query(name, "fire"));
            assert!(!r.determinate, "{name} 应转人工");
            assert_eq!(r.missing, vec!["unsupported".to_string()]);
            assert!(r.is_zero());
        }
    }

    #[test]
    fn unknown_trait_is_flagged_not_zeroed() {
        let r = query_trait_power(&query("不存在的特性", "fire"));
        assert!(!r.known);
        assert!(!r.determinate);
        assert!(r.is_zero());
    }

    /// 守卫：任何能产生非零威力加成的已注册特性，都必须在
    /// [`TRAIT_POWER_REQUIREMENTS`] 里登记必需上下文。
    ///
    /// 反向防止「新增特性实现但忘了登记」→ 计算器静默少算（L1-019）。
    #[test]
    fn every_registered_power_trait_is_covered() {
        let registry = trait_registry_singleton();
        let probe_types = [
            "normal", "grass", "fire", "water", "light", "ground", "ice", "dragon", "electric",
            "poison", "bug", "fighting", "flying", "cute", "ghost", "dark", "machine", "phantom",
        ];
        let probe_names = ["虫鸣", "共鸣", "撞击"];
        let all_types: Vec<String> = probe_types.iter().map(|t| t.to_string()).collect();
        let mut buffs = HashMap::new();
        for name in [
            "圣火骑士", "水翼飞升", "拨浪鼓", "定向精炼", "斗技", "光度换算", "剪影",
            "契约的形状", "身经百练", "蒸汽革命", "蒸汽膨胀",
        ] {
            buffs.insert(name.to_string(), 3);
        }

        let mut uncovered = Vec::new();
        for name in registry.registered_names() {
            let mut fires = false;
            'outer: for ty in &probe_types {
                for skill_name in probe_names {
                    let q = TraitPowerQuery {
                        trait_name: name.to_string(),
                        skill_name: (*skill_name).to_string(),
                        skill_type: (*ty).to_string(),
                        skill_energy_cost: 1,
                        skill_is_attack: true,
                        skill_has_additional_effects: false,
                        self_types: vec!["normal".to_string()],
                        self_carried_skill_types: Some(all_types.clone()),
                        skill_slot_index: Some(0),
                        enemy_carried_energy_costs: Some(vec![1; 4]),
                        enemy_carried_skill_types: Some(vec![
                            "fire".to_string(),
                            "water".to_string(),
                            "grass".to_string(),
                            "ice".to_string(),
                        ]),
                        enemy_has_leader_form: Some(false),
                        enemy_bloodline: Some("leader".to_string()),
                        last_turn_used_skill_types: Some(all_types.clone()),
                        self_moves_first: Some(true),
                        enemy_meteor_stacks: Some(3),
                        self_trait_buff_stacks: Some(buffs.clone()),
                        self_burst_active: Some(true),
                    };
                    let r = query_trait_power(&q);
                    if r.power_percent != 0.0
                        || r.power_percent_delta != 0.0
                        || r.fixed_power != 0
                    {
                        fires = true;
                        break 'outer;
                    }
                }
            }
            let registered = TRAIT_POWER_REQUIREMENTS
                .iter()
                .any(|(n, _)| *n == name);
            if fires && !registered {
                uncovered.push(name);
            }
        }
        assert!(uncovered.is_empty(), "特性威力上下文表与实现不一致：{uncovered:?}");
    }
}
