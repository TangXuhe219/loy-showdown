//! 星陨印记引爆的**只读计算单点**（实战结算与面板预览共用）。
//!
//! 为什么单独抽出来（ADR-457）：
//! - 引爆伤害的公式在 `damage_core::calculate_starfall_mark_explosion`，但进入公式前的
//!   「有效攻防 / 战斗等级 / 幻系克制 + 特性覆写 / 受击减伤 / 特性额外层」装配一直只写在
//!   `SkillPhaseResolver::trigger_starfall_explosion` 里（私有、要 mutable state）。
//! - 面板要做「直伤 + 星陨 + 结算」的斩杀构成与「还需要几层」，不能在 TS 里另写一套；
//!   必须复用同一装配。本模块把这部分抽成**非突变**的上下文，结算路径与预览路径同用。
//!
//! 边界：
//! - 只读：不写 HP、不消耗印记、不发事件；结算路径拿到 damage/consumed 后自行落地。
//! - 触发条件（攻击技/非幻系/目标未死/有层）仍由调用方判定——本模块只负责「有层时怎么算」。
//! - 预测口径假设由调用方显式标注；本模块不猜天气/免疫等未建模条件。

use crate::abilities::ability_hooks::DamageSource;
use crate::engine::battle_engine::BattleEngine;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::team_mark::MarkType;

use damage_core::{calculate_starfall_mark_explosion_with_formula, PetStats, SkillCategory};

/// 星陨引爆的只读上下文：同一场/同一攻守/同一触发类别下，换层数只换 `stacks`。
///
/// 构造一次后可用 [`Self::damage_for_stacks`] 反复算 0..99 层（面板求「斩杀所需层数」）。
#[derive(Debug, Clone)]
pub struct StarfallExplosionContext {
    formula: damage_core::DamageFormula,
    attacker_stats: PetStats,
    defender_stats: PetStats,
    /// 攻 / 守通道倍率（DBT-ENGINE-052 不取整口径；`damage_for_stacks` 折成 rates）。
    attacker_mult: crate::models::pet_battle_state::EffectiveDamageMultipliers,
    defender_mult: crate::models::pet_battle_state::EffectiveDamageMultipliers,
    attacker_level: i32,
    category: SkillCategory,
    type_modifier: f64,
    damage_reduce: f64,
    defense_skill_modifier: f64,
    base_stacks: i32,
    total_stacks: i32,
    consumed_stacks: i32,
}

impl StarfallExplosionContext {
    /// 受击方当前**印记层**（不含特性额外层）。
    pub fn base_stacks(&self) -> i32 {
        self.base_stacks
    }

    /// 引爆使用的总层数（印记 + 特性额外层）。
    pub fn total_stacks(&self) -> i32 {
        self.total_stacks
    }

    /// 特性覆写后的消耗层数。
    pub fn consumed_stacks(&self) -> i32 {
        self.consumed_stacks
    }

    /// 防御技能/应对攻击的减伤乘区（用于结算路径的日志；预览不重复算）。
    pub fn defense_skill_modifier(&self) -> f64 {
        self.defense_skill_modifier
    }

    /// 按指定总层数计算引爆伤害（只读；`stacks <= 0` ⇒ 0）。
    ///
    /// 复用 `damage_core` 公式，禁止在本模块另写威力/攻防/克制公式。
    pub fn damage_for_stacks(&self, stacks: i32) -> i32 {
        if stacks <= 0 {
            return 0;
        }
        // DBT-ENGINE-052：能力等级倍率**不取整**——用基数面板 + 倍率之比经 rates 通道进入
        // `calculate_starfall_mark_explosion`（`attack_correction / defense_correction`）：
        // 基数攻 / 基数防 × (攻倍率 / 防倍率)，与主伤害同口径。该 API 的 rates 断言非负，
        // 所以比值 ≥1 放分子（attack_increase_rate）、<1 放分母（defense_increase_rate）。
        let (att_m, def_m) = match self.category {
            SkillCategory::Physical => (self.attacker_mult.attack, self.defender_mult.defense),
            SkillCategory::Magical => {
                (self.attacker_mult.magic_attack, self.defender_mult.magic_defense)
            }
        };
        let ratio = att_m / def_m;
        let (attack_increase_rate, defense_increase_rate) = if ratio >= 1.0 {
            (ratio - 1.0, 0.0)
        } else {
            (0.0, 1.0 / ratio - 1.0)
        };
        calculate_starfall_mark_explosion_with_formula(
            self.formula,
            &self.attacker_stats,
            &self.defender_stats,
            self.category,
            stacks,
            self.attacker_level,
            attack_increase_rate,
            0.0, // defense_decrease_rate
            defense_increase_rate,
            0.0, // attack_decrease_rate
            self.type_modifier,
            self.damage_reduce,
        )
        .damage
    }
}

/// 装配星陨引爆上下文（只读）。无层且无特性额外层 ⇒ `None`。
///
/// 调用方必须已判定：主技能是攻击技、非幻系、受击方未因主伤阵亡、伤害未被免疫。
pub fn starfall_explosion_context(
    state: &BattleState,
    engine: &BattleEngine,
    attacker_idx: usize,
    defender_idx: usize,
    trigger_category: &str,
    extra_stacks: i32,
    base_stacks_override: Option<i32>,
) -> Option<StarfallExplosionContext> {
    // ADR-457：协议状态板真值优先（引擎 marks 可能未同步）；None = 回落引擎账。
    let base_stacks = base_stacks_override
        .unwrap_or_else(|| state.sides[defender_idx].stacks_of(MarkType::Meteor))
        .max(0);
    let extra = extra_stacks.max(0);
    if base_stacks <= 0 && extra <= 0 {
        return None;
    }
    let total_stacks = base_stacks.saturating_add(extra);
    let consumed_stacks = engine.ability_hooks.get_meteor_consumption_count(
        state,
        attacker_idx,
        defender_idx,
        base_stacks,
    );

    let cond_attacker =
        |stat: &str| engine.ability_hooks.get_conditional_stat_bonus(state, attacker_idx, stat);
    let cond_defender =
        |stat: &str| engine.ability_hooks.get_conditional_stat_bonus(state, defender_idx, stat);
    // DBT-ENGINE-052：基数面板 + 通道倍率（不取整；倍率在 damage_for_stacks 里折成 rates）。
    let (attacker_stats, attacker_mult) = state.sides[attacker_idx]
        .current_pet()
        .effective_damage_base(&cond_attacker);
    let (defender_stats, defender_mult) = state.sides[defender_idx]
        .current_pet()
        .effective_damage_base(&cond_defender);

    // 幻系克制 + 特性覆写（完全偏振等）。
    let starfall_original = engine.type_multiplier(
        "phantom",
        &state.sides[defender_idx].current_pet().spec.types,
    );
    let temp_spec = BattleSkillSpec {
        id: "starfall_explosion".to_string(),
        name: "星陨印记引爆".to_string(),
        power: 0,
        r#type: "phantom".to_string(),
        category: trigger_category.to_string(),
        energy_cost: 0,
        ..Default::default()
    };
    let type_modifier = engine
        .ability_hooks
        .get_type_modifier_override(
            state,
            attacker_idx,
            defender_idx,
            &temp_spec,
            starfall_original,
        )
        .unwrap_or(starfall_original);

    // 受击乘区 = 特性独立减伤 × 防御技/应对攻击减伤（独立乘算，CORR-BATTLE-073）。
    let incoming_modifier = engine.ability_hooks.get_incoming_damage_modifier(
        state,
        defender_idx,
        "phantom",
        DamageSource::StarfallExplosion,
        0,
    );
    let defense_skill_modifier = state.sides[defender_idx]
        .current_pet()
        .incoming_damage_multiplier_this_turn
        .unwrap_or(1.0);
    let combined_incoming = if defense_skill_modifier < 1.0 {
        incoming_modifier * defense_skill_modifier
    } else {
        incoming_modifier
    };
    let damage_reduce = (1.0 - combined_incoming).clamp(0.0, 1.0);

    let category = if trigger_category == "magical" {
        SkillCategory::Magical
    } else {
        SkillCategory::Physical
    };
    let attacker_level = state.sides[attacker_idx].current_pet().battle_level().max(1);

    Some(StarfallExplosionContext {
        formula: engine.rules().damage_formula(),
        attacker_stats,
        defender_stats,
        attacker_mult,
        defender_mult,
        attacker_level,
        category,
        type_modifier,
        damage_reduce,
        defense_skill_modifier,
        base_stacks,
        total_stacks,
        consumed_stacks,
    })
}

/// 面板预览结果（只在 `preview_skill_damages` 里消费；不写回引擎）。
#[derive(Debug, Clone, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StarfallKillPreview {
    /// 当前层数下实际会触发的引爆伤害（直伤已击杀 ⇒ 0，因为引擎不会引爆）。
    pub starfall_damage: i32,
    /// 受击方印记层（不含特性额外层；与状态行展示的印记层一致）。
    pub starfall_base_stacks: i32,
    /// 特性额外星陨层（月牙雪糕等；0 = 无额外层）。
    pub starfall_extra_stacks: i32,
    /// 引爆使用的总层数（印记 + 特性额外层）。
    pub starfall_stacks: i32,
    /// 本次直伤后是否真的会引爆（直伤未击杀且总层数 > 0）。
    pub starfall_applied: bool,
    /// 直伤 + 星陨 + 回合末结算。
    pub combined_damage: i32,
    /// 合计占受击方**当前 HP** 的百分比（斩杀口径；与 maxHP 口径的 hpPercent 分开）。
    pub combined_hp_percent: f64,
    /// 所需星陨总层数（0..99；直伤+结算已击杀 ⇒ 0；99 层仍不够 ⇒ null）。
    pub required_starfall_layers: Option<i32>,
    /// 合计是否 ≥ 当前 HP。
    pub lethal: bool,
}

/// 单技能星陨斩杀预览：给定直伤与回合末结算，返回构成/所需层数。
///
/// - `trigger_category`：触发技能分类（`physical`/`magical`）；
/// - `direct_damage`：引擎预览的直伤合计（含连击；由调用方给出，不在此重算）；
/// - `settlement_damage`：协议状态板真值覆盖后的回合末 DoT 合计（调用方给出，0 = 不计）；
/// - `extra_stacks`：特性额外星陨层（调用方从 hooks 取）。
///
/// `direct_damage` 已击杀目标 ⇒ 引擎不会引爆，`starfall_damage` 记 0、所需层数记 0；
/// 构成仍返回直伤 + 结算（回合末结算在目标已死时不再发生，仅作展示口径，UI 以 lethal 为准）。
pub fn starfall_kill_preview(
    state: &BattleState,
    engine: &BattleEngine,
    attacker_idx: usize,
    defender_idx: usize,
    trigger_category: &str,
    direct_damage: i32,
    settlement_damage: i32,
    extra_stacks: i32,
    base_stacks_override: Option<i32>,
) -> Option<StarfallKillPreview> {
    let ctx = starfall_explosion_context(
        state,
        engine,
        attacker_idx,
        defender_idx,
        trigger_category,
        extra_stacks,
        base_stacks_override,
    )?;
    let hp = state.sides[defender_idx].current_pet().current_hp.max(0);
    if hp <= 0 {
        return None;
    }
    let direct = direct_damage.max(0);
    let settlement = settlement_damage.max(0);
    let applied = direct < hp && ctx.total_stacks() > 0;
    let starfall_damage = if applied {
        ctx.damage_for_stacks(ctx.total_stacks())
    } else {
        0
    };
    let direct_plus_settlement = direct.saturating_add(settlement);
    let combined = direct_plus_settlement.saturating_add(starfall_damage);
    let lethal = combined >= hp;
    let required_starfall_layers = if direct_plus_settlement >= hp {
        Some(0)
    } else {
        (0..=99).find(|n| {
            direct_plus_settlement.saturating_add(ctx.damage_for_stacks(*n)) >= hp
        })
    };
    Some(StarfallKillPreview {
        starfall_damage,
        starfall_base_stacks: ctx.base_stacks(),
        starfall_extra_stacks: ctx.total_stacks().saturating_sub(ctx.base_stacks()),
        starfall_stacks: ctx.total_stacks(),
        starfall_applied: applied,
        combined_damage: combined,
        combined_hp_percent: combined as f64 / hp as f64 * 100.0,
        required_starfall_layers,
        lethal,
    })
}
