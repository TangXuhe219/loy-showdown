//! 合集/机制文件：承载多个技能效果注册；官方名以 skill_effect_registry.rs 与 tools/audit_engine_wiring.py F 反查表为准，勿从文件名/结构体名猜技能名。
//! 连击技能效果（阶段3.12 移植批次）。
//!
//! 对齐 Dart 冻结基准：`packages/battle_core/lib/src/abilities/skill_effects/
//! combo_skill_effects.dart`。按 hook 类型分组：
//! - 状态类连击（apply_status_effect，引擎按 hitCount 循环调用）：三连破/电离爆破/
//!   冰捆缚/星链/花炮/聚盐
//! - 条件连击（get_conditional_hit_count_delta，引擎在 hit_count 计算处查询）：
//!   埋伏/撕咬/反击拳/灵光/传感器/多维击打/月光合奏/疾风刺
//! - 永久连击（on_after_skill_used / on_any_counter_success，写 skill_overrides
//!   永久覆写通道）：撒娇/叠势/乘胜追击/孢子爆散
//! - 每段效果（apply_after_damage）：连续毒针
//! - 特殊（apply_after_damage 奉献）：虫群过境

use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::damage_result::DamageResult;
use crate::models::devotion_type::DevotionType;
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;
/// 三连破 — 3连击状态技能，每段自己物攻+30%。
pub struct SanLianPoSkillEffect;
impl SkillEffect for SanLianPoSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(267, 3));
    }
}
/// 电离爆破 — 2连击状态技能，每段敌方魔攻-20%+速度-20。
pub struct DianLiBaoPoSkillEffect;
impl SkillEffect for DianLiBaoPoSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.apply_buff(def_idx, "magicAttack", -ctx.battle_rules().param_i32(59, 2));
        ctx.apply_buff(def_idx, "speed", -ctx.battle_rules().param_i32(60, 2));
    }
}
/// 冰捆缚 — 2连击状态技能，每段敌方全技能能耗+1（引擎按 hitCount 循环调用，2 段累计 +2）。
///
/// Dart 基准：`BingKunFuSkillEffect.applyStatusEffect`（combo_skill_effects.dart）。
/// Dart 写 `NegativeBuffKey(NegativeBuffType.costUp)` +1 层（不带 source，层数累加）。
/// Rust 引擎对"敌方全技能能耗+N"的消费点是防守方 `trait_buffs["costIncrease"]`
/// （skill_phase_resolver.rs 能耗计算处；冰冻光线/冰晶坠等同类效果已用此通道），
/// 故按 Rust 既有约定累加该标签。
/// 差异标注：Dart costUp 对状态技能同样增耗（仅 onlyAttack 变体限定攻击技能），
/// Rust 消费点仅对攻击技能（is_attack）累加——引擎侧语义缺口，与同类效果一致，
/// 不在本文件修复。
pub struct BingKunFuSkillEffect;
impl SkillEffect for BingKunFuSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        // 累加"全技能能耗+1"标签（add_trait_buff 为绝对层数写入，先读后写）
        let current = ctx.get_trait_buff_stacks(def_idx, "costIncrease");
        ctx.add_trait_buff(def_idx, "costIncrease", current + ctx.battle_rules().param_i32(570, 1));
    }
}
/// 星链 — 2连击状态技能，每段敌方获得 1 层星陨印记（2 段累计 2 层）。
///
/// Dart 基准：`XingLianSkillEffect.applyStatusEffect`（combo_skill_effects.dart）。
/// Dart 经 `state.applyMark(1 - attackerIdx, MarkType.meteor, 1)` 集中入口施加
/// （印记为队伍级，兼容吟游之弦共存）；Rust 对应
/// [EffectContext::add_mark] → [crate::models::battle_state::BattleSide::add_mark]。
pub struct XingLianSkillEffect;
impl SkillEffect for XingLianSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        let def_idx = ctx.opponent_index(attacker_idx);
        ctx.add_mark(def_idx, MarkType::Meteor, ctx.battle_rules().param_i32(395, 1));
    }
}
/// 花炮 — 2连击状态技能，每段自己魔攻+60%。
pub struct HuaPaoSkillEffect;
impl SkillEffect for HuaPaoSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(120, 6));
    }
}
/// 聚盐 — 2连击状态技能，每段自己回复8%生命+连击数永久+1。
pub struct JuYanSkillEffect;
impl SkillEffect for JuYanSkillEffect {
    fn apply_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
    ) {
        ctx.heal(attacker_idx, (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(49, 0.08)) as i32);
    }
}
/// 埋伏 — 3连击，敌方本回合换人时本次连击数+3。
///
/// Dart 基准：`MaiFuSkillEffect.getConditionalHitCountDelta`（combo_skill_effects.dart）。
/// 触发条件：`switchedInThisTurn` 包含对手方索引；Rust 对应
/// [crate::models::battle_state::BattleState::switched_in_this_turn]。
/// 与"回旋踢"（条件威力）同条件，区别是埋伏改 hitCount 通道。
pub struct MaiFuSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub MaiFuSkillEffect);
impl SkillEffect for MaiFuSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_hit_count_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        _current_hit_count: i32,
    ) -> i32 {
        let opponent_idx = state.opponent_index(attacker_idx);
        if state.switched_in_this_turn.contains(&opponent_idx) {
            self.bound_rules().param_i32(198, 3)
        } else {
            0
        }
    }
}
/// 撕咬 — 3连击，自己生命 <50% 时本次连击数+2。
///
/// Dart 基准：`SiYaoSkillEffect.getConditionalHitCountDelta`（combo_skill_effects.dart）。
/// 触发条件：`currentHp < maxHp × 0.5`（严格小于，50% 整点不触发；
/// Dart int < double 提升为 f64 比较，Rust 同构）。
pub struct SiYaoSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub SiYaoSkillEffect);
impl SkillEffect for SiYaoSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_hit_count_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        _current_hit_count: i32,
    ) -> i32 {
        let pet = &state.sides[attacker_idx].current_pet();
        if (pet.current_hp as f64) < pet.max_hp as f64 * self.bound_rules().param_f64(83, 0.5) {
            self.bound_rules().param_i32(299, 2)
        } else {
            0
        }
    }
}
/// 反击拳 — 2连击，后手攻击时本次连击数+1（改为3连击）。
///
/// Dart 基准：`FanJiQuanSkillEffect.getConditionalHitCountDelta`（combo_skill_effects.dart）。
/// 触发条件：`currentSkillFirstIdx != null && currentSkillFirstIdx != attackerIdx`
/// （本方不是技能阶段先手方；None 时双末触发——双方均换人/无迅捷等场景不触发）。
/// Rust 对应 [crate::models::phase_context::PhaseContext::current_skill_first_idx]。
pub struct FanJiQuanSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub FanJiQuanSkillEffect);
impl SkillEffect for FanJiQuanSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_hit_count_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        _current_hit_count: i32,
    ) -> i32 {
        match state.phase_context.current_skill_first_idx {
            Some(first_idx) if first_idx != attacker_idx => self.bound_rules().param_i32(616, 1),
            _ => 0,
        }
    }
}
/// 灵光 — 3连击，敌方本回合换人时本次连击数翻倍（返回 currentHitCount）。
///
/// Dart 基准：`LingGuangSkillEffect.getConditionalHitCountDelta`（combo_skill_effects.dart）。
/// 与"埋伏"（固定 +3）在 3 连击基础下数值相同，但语义不同：灵光为翻倍
/// （返回 currentHitCount 使 total = 2×base），随基础连击数缩放。
pub struct LingGuangSkillEffect;
impl SkillEffect for LingGuangSkillEffect {
    fn get_conditional_hit_count_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        current_hit_count: i32,
    ) -> i32 {
        let opponent_idx = state.opponent_index(attacker_idx);
        if state.switched_in_this_turn.contains(&opponent_idx) {
            current_hit_count
        } else {
            0
        }
    }
}
/// 传感器 — 2连击，本技能位于 1 号或 3 号位（0/2 号槽位）时本次连击数+1。
///
/// Dart 基准：`ChuanGanQiSkillEffect.getConditionalHitCountDelta`（combo_skill_effects.dart）。
/// Dart 用 `runtimeSkills.indexOf(skill)`（受传动 skillSlotOrder 重排影响；
/// extraSkills 位于列表末尾索引 >= 4，不触发）。Rust 等价实现：先按 name 定位
/// spec 索引，再取其在 [crate::models::pet_battle_state::PetBattleState::skill_slot_order]
/// （槽位→技能索引）中的位置即传动号位（与 set_extra_transmission 既有先例一致）；
/// 技能不在 spec.skills（变形/额外技能）或不在当前槽位顺序中 → 不触发。
pub struct ChuanGanQiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ChuanGanQiSkillEffect);
impl SkillEffect for ChuanGanQiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_hit_count_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        skill: &BattleSkillSpec,
        _current_hit_count: i32,
    ) -> i32 {
        let pet = &state.sides[attacker_idx].current_pet();
        let Some(spec_idx) = pet.spec.skills.iter().position(|s| s.name == skill.name) else {
            return 0;
        };
        let Some(slot) = pet
            .skill_slot_order
            .iter()
            .position(|&v| v as usize == spec_idx)
        else {
            return 0;
        };
        if slot == 0 || slot == 2 {
            self.bound_rules().param_i32(582, 1)
        } else {
            0
        }
    }
}
/// 多维击打 — 1连击，敌方每有 1 层星陨印记本次连击数+1。
///
/// Dart 基准：`DuoWeiJiDaSkillEffect.getConditionalHitCountDelta`（combo_skill_effects.dart）。
/// 触发条件：敌方队伍 `stacksOf(MarkType.meteor) > 0`，返回层数
/// （含吟游之弦共存聚合层数；Rust 对应 [crate::models::battle_state::BattleSide::stacks_of]）。
/// 与"观星"特性（威力+15%/层）同数据源，区别是改连击数通道。
pub struct DuoWeiJiDaSkillEffect;
impl SkillEffect for DuoWeiJiDaSkillEffect {
    fn get_conditional_hit_count_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        _current_hit_count: i32,
    ) -> i32 {
        let opponent_idx = state.opponent_index(attacker_idx);
        let stacks = state.sides[opponent_idx].stacks_of(MarkType::Meteor);
        if stacks > 0 {
            stacks
        } else {
            0
        }
    }
}
/// 月光合奏 — 1连击，双方所有精灵（含场下）每共 1 层萌化本次连击数+1。
///
/// Dart 基准：`YueGuangHeZouSkillEffect.getConditionalHitCountDelta`（combo_skill_effects.dart）。
/// 萌化层数（moeStacks）为精灵级字段，与精灵绑定、换人不消失，
/// 故遍历双方 pets 列表累加（对齐 Dart 双层 for 循环）。
pub struct YueGuangHeZouSkillEffect;
impl SkillEffect for YueGuangHeZouSkillEffect {
    fn get_conditional_hit_count_delta(
        &self,
        state: &BattleState,
        _attacker_idx: usize,
        _skill: &BattleSkillSpec,
        _current_hit_count: i32,
    ) -> i32 {
        let total_moe: i32 = state
            .sides
            .iter()
            .flat_map(|side| side.pets.iter())
            .map(|pet| pet.moe_stacks)
            .sum();
        if total_moe > 0 {
            total_moe
        } else {
            0
        }
    }
}
/// 疾风刺 — 1连击，先于敌方攻击时本次连击数+2（改为3连击）。
///
/// Dart 基准：`JiFengCiSkillEffect.getConditionalHitCountDelta`（combo_skill_effects.dart）。
/// 触发条件：`currentSkillFirstIdx == attackerIdx`（None 时 Dart `null == idx`
/// 为 false 不触发；Rust 用 Option 精确匹配同构）。
/// 与"扇风"（条件威力+50%）同条件，区别是疾风刺改 hitCount 通道。
pub struct JiFengCiSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub JiFengCiSkillEffect);
impl SkillEffect for JiFengCiSkillEffect {
    crate::balance::bind_handler!();
    fn get_conditional_hit_count_delta(
        &self,
        state: &BattleState,
        attacker_idx: usize,
        _skill: &BattleSkillSpec,
        _current_hit_count: i32,
    ) -> i32 {
        if state.phase_context.current_skill_first_idx == Some(attacker_idx) {
            self.bound_rules().param_i32(130, 2)
        } else {
            0
        }
    }
}
/// 撒娇 — 萌化一次，全技能永久威力+10。
pub struct SaJiaoSkillEffect;
impl SkillEffect for SaJiaoSkillEffect {
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        used_skill: &BattleSkillSpec,
    ) {
        // 仅本技能使用后触发
        if used_skill.name != own_skill.name {
            return;
        }
        // 1. 自己获得 1 层萌化（Dart addMoe 有门控，见上方差异标注）
        ctx.add_moe_stacks(side_idx, ctx.battle_rules().param_i32(263, 1));
        ctx.add_permanent_stat(side_idx, crate::models::buff::BuffType::Power, ctx.battle_rules().param_i32(264, 1));
    }
}
/// 叠势 — 2连击；己方任意技能应对成功后，本技能连击数永久+2。
///
/// Dart 基准：`DieShiSkillEffect.onAnyCounterSuccess`（combo_skill_effects.dart）。
/// 无条件触发（不限本技能是否为应对技能，只要求携带叠势的精灵任意技能
/// 应对成功），效果 `skillOverrides.hitCountDelta += 2`（累积，3 次 = +6）。
/// 与"能量刃"（onAnyCounterSuccess 威力+90）对称。
/// 生效通道：引擎连击聚合已消费 `skill_overrides.hit_count_delta`（skill_phase_
/// resolver.rs 连击数修正处，条件增量之后叠加、不限连击技能），注册表已登记
/// `register_passive_watcher("叠势")`，on_any_counter_success 通知分发生效。
pub struct DieShiSkillEffect;
impl SkillEffect for DieShiSkillEffect {
    fn on_any_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        _counter_skill: &BattleSkillSpec,
        _countered_side: usize,
    ) {
        // 任意应对成功都触发，无需额外条件判断
        ctx.add_skill_hit_count_delta(side_idx, &own_skill.name, ctx.battle_rules().param_i32(65, 2));
    }
}
/// 乘胜追击 — 1连击；每次使用后本技能连击数永久+1（累积，3 次 = +3）。
///
/// Dart 基准：`ChengShengZhuiJiSkillEffect.onAfterSkillUsed`（combo_skill_effects.dart），
/// 触发条件 `ownSkill.name == usedSkill.name`，效果
/// `skillOverrides.hitCountDelta += 1`。
/// 生效通道：引擎连击聚合已消费 `skill_overrides.hit_count_delta`；注册表已登记
/// passive_watcher（on_after_skill_used 通知分发生效）。
pub struct ChengShengZhuiJiSkillEffect;
impl SkillEffect for ChengShengZhuiJiSkillEffect {
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        used_skill: &BattleSkillSpec,
    ) {
        // 仅本技能使用后触发
        if used_skill.name != own_skill.name {
            return;
        }
        ctx.add_skill_hit_count_delta(side_idx, &own_skill.name, ctx.battle_rules().param_i32(33, 1));
    }
}
/// 孢子爆散 — 1连击；每次使用后本技能连击数永久+2（累积，3 次 = +6）。
///
/// Dart 基准：`BaoZiBaoSanSkillEffect.onAfterSkillUsed`（combo_skill_effects.dart），
/// 触发条件 `ownSkill.name == usedSkill.name`，效果
/// `skillOverrides.hitCountDelta += 2`。
/// 生效通道：引擎连击聚合已消费 `skill_overrides.hit_count_delta`；注册表已登记
/// passive_watcher（on_after_skill_used 通知分发生效）。
pub struct BaoZiBaoSanSkillEffect;
impl SkillEffect for BaoZiBaoSanSkillEffect {
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        used_skill: &BattleSkillSpec,
    ) {
        // 仅本技能使用后触发
        if used_skill.name != own_skill.name {
            return;
        }
        ctx.add_skill_hit_count_delta(side_idx, &own_skill.name, ctx.battle_rules().param_i32(5, 2));
    }
}
/// 连续毒针 — 2连击×1层中毒=2层。
pub struct LianXuDuZhenSkillEffect;
impl SkillEffect for LianXuDuZhenSkillEffect {
    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_status(defender_idx, StatusType::Poison, ctx.battle_rules().param_i32(178, 2));
    }
}
/// 虫群过境 — 2连击；攻击造成伤害后，己方队伍获得 1 次"连击"奉献（队伍级，
/// 换人不消失，永久生效）。
///
/// Dart 基准：`ChongQunGuoJingSkillEffect.applyAfterDamage`（combo_skill_effects.dart，
/// 用户确认 2026-07-16）：奉献类型固定 `DevotionType.devotionCombo`，
/// 经 `side.grantDevotion(...)` 累加；连击+1/层的消费在"受奉献影响"的技能
/// （虫群等，devotion_skill_effects.dart）使用时读取，不在本效果范畴。
/// Rust 对应 [EffectContext::add_devotion] → `BattleSide.devotions`。
pub struct ChongQunGuoJingSkillEffect;
impl SkillEffect for ChongQunGuoJingSkillEffect {
    /// ADR-404 D：奉献相关（规则能力声明——推断页奉献面板显隐取引擎事实，不在前端拼名单）。
    fn rule_capabilities(&self) -> Vec<crate::abilities::rule_capability::RuleCapability> {
        use crate::abilities::rule_capability::RuleCapability;
        vec![RuleCapability::devotion(&["combo"], "fixed")]
    }

    fn apply_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_devotion(attacker_idx, DevotionType::Combo, ctx.battle_rules().param_i32(40, 1));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn make_skill(id: &str, name: &str, skill_type: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            id: id.to_string(),
            name: name.to_string(),
            power: 40,
            r#type: skill_type.to_string(),
            category: "physical".to_string(),
            energy_cost: 5,
            ..Default::default()
        }
    }

    /// 构造带 3 个技能、可指定槽位顺序的最小对战状态（双方各 1 只，满血）。
    /// 返回 (状态, 3 个技能 spec)。
    fn make_three_skill_state(slot_order: Vec<i32>) -> (BattleState, [BattleSkillSpec; 3]) {
        let skills = [
            make_skill("s0", "传感器", "electric"),
            make_skill("s1", "技能二", "normal"),
            make_skill("s2", "技能三", "fire"),
        ];
        let make_spec = |id: &str| BattlePetSpec {
            id: id.to_string(),
            name: format!("精灵{id}"),
            types: vec!["normal".to_string()],
            level: 60,
            trait_name: None,
            skills: skills.to_vec(),
            stats: PetStatsSpec {
                hp: 100,
                attack: 100,
                magic_attack: 100,
                defense: 100,
                magic_defense: 100,
                speed: 100,
            },
            ..Default::default()
        };
        let mut sides = Vec::with_capacity(2);
        for side_idx in 0..2 {
            let pet = PetBattleState {
                spec: make_spec(&format!("pet_{side_idx}")),
                instance_id: side_idx as i32,
                max_hp: 100,
                current_hp: 100,
                energy: 10,
                energy_cap: 10,
                skill_slot_order: slot_order.clone(),
                ..Default::default()
            };
            sides.push(BattleSide {
                pets: vec![pet],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            });
        }
        (
            BattleState {
                sides,
                turn: 1,
                ..Default::default()
            },
            skills,
        )
    }

    // ── A. 状态类连击 ──

    #[test]
    fn bing_kun_fu_accumulates_enemy_cost_increase_per_hit() {
        let effect = BingKunFuSkillEffect;
        let mut state = create_test_battle_state();
        let skill = make_skill("s0", "冰捆缚", "ice");

        // 负例基线：未释放前无敌方增耗标签
        assert_eq!(state.sides[1].current_pet().trait_buffs.get("costIncrease"), None);

        // 2 段连击：敌方全技能能耗 +1 × 2 = +2
        for _ in 0..2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_status_effect(&mut ctx, 0, &skill);
        }
        assert_eq!(
            state.sides[1].current_pet().trait_buffs.get("costIncrease"),
            Some(&2)
        );
        // 负例：攻击方自己不受影响
        assert_eq!(state.sides[0].current_pet().trait_buffs.get("costIncrease"), None);
    }

    #[test]
    fn xing_lian_adds_meteor_marks_to_enemy_per_hit() {
        let effect = XingLianSkillEffect;
        let mut state = create_test_battle_state();
        let skill = make_skill("s0", "星链", "electric");

        // 负例基线：无印记
        assert_eq!(state.sides[1].stacks_of(MarkType::Meteor), 0);

        // 2 段连击：敌方累计 2 层星陨印记
        for _ in 0..2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_status_effect(&mut ctx, 0, &skill);
        }
        assert_eq!(state.sides[1].stacks_of(MarkType::Meteor), 2);
        // 负例：己方不受影响
        assert_eq!(state.sides[0].stacks_of(MarkType::Meteor), 0);
    }

    // ── B. 条件连击 ──

    #[test]
    fn mai_fu_enemy_switched_this_turn_bonus() {
        let effect = MaiFuSkillEffect;
        let skill = make_skill("s0", "埋伏", "normal");

        // 敌方（side 1）本回合换人 → +3
        let mut state = create_test_battle_state();
        state.switched_in_this_turn.insert(1);
        assert_eq!(effect.get_conditional_hit_count_delta(&state, 0, &skill, 3), 3);

        // 负例：自己换人（集合含 0 不含 1）→ 0
        let mut own_switch = create_test_battle_state();
        own_switch.switched_in_this_turn.insert(0);
        assert_eq!(effect.get_conditional_hit_count_delta(&own_switch, 0, &skill, 3), 0);

        // 负例：无换人 → 0
        assert_eq!(
            effect.get_conditional_hit_count_delta(&create_test_battle_state(), 0, &skill, 3),
            0
        );
    }

    #[test]
    fn si_yao_low_hp_bonus() {
        let effect = SiYaoSkillEffect;
        let skill = make_skill("s0", "撕咬", "normal");

        // 生命 49/100（< 50%）→ +2
        let mut low = create_test_battle_state();
        low.sides[0].current_pet_mut().current_hp = 49;
        assert_eq!(effect.get_conditional_hit_count_delta(&low, 0, &skill, 3), 2);

        // 负例：50% 整点（严格小于不成立）→ 0
        let mut half = create_test_battle_state();
        half.sides[0].current_pet_mut().current_hp = 50;
        assert_eq!(effect.get_conditional_hit_count_delta(&half, 0, &skill, 3), 0);

        // 负例：满血 → 0
        assert_eq!(
            effect.get_conditional_hit_count_delta(&create_test_battle_state(), 0, &skill, 3),
            0
        );
    }

    #[test]
    fn fan_ji_quan_second_move_bonus() {
        let effect = FanJiQuanSkillEffect;
        let skill = make_skill("s0", "反击拳", "normal");
        let mut state = create_test_battle_state();

        // 后手（先手方是敌方 side 1）→ +1
        state.phase_context.current_skill_first_idx = Some(1);
        assert_eq!(effect.get_conditional_hit_count_delta(&state, 0, &skill, 2), 1);

        // 负例：自己先手 → 0
        let mut own_first = create_test_battle_state();
        own_first.phase_context.current_skill_first_idx = Some(0);
        assert_eq!(effect.get_conditional_hit_count_delta(&own_first, 0, &skill, 2), 0);

        // 负例：无先手判定（None，双方均换人等场景）→ 0
        assert_eq!(
            effect.get_conditional_hit_count_delta(&create_test_battle_state(), 0, &skill, 2),
            0
        );
    }

    #[test]
    fn ling_guang_doubles_on_enemy_switch() {
        let effect = LingGuangSkillEffect;
        let skill = make_skill("s0", "灵光", "light");

        // 敌方本回合换人 → 返回 currentHitCount（翻倍：3 → 3+3=6）
        let mut state = create_test_battle_state();
        state.switched_in_this_turn.insert(1);
        assert_eq!(effect.get_conditional_hit_count_delta(&state, 0, &skill, 3), 3);
        // 翻倍语义随基础连击数缩放：基础 2 → +2
        assert_eq!(effect.get_conditional_hit_count_delta(&state, 0, &skill, 2), 2);

        // 负例：无换人 → 0
        assert_eq!(
            effect.get_conditional_hit_count_delta(&create_test_battle_state(), 0, &skill, 3),
            0
        );
    }

    #[test]
    fn chuan_gan_qi_slot_position_bonus() {
        let effect = ChuanGanQiSkillEffect;

        // 默认槽位顺序 [0,1,2]：1 号位（槽 0）→ +1
        let (state, skills) = make_three_skill_state(vec![0, 1, 2]);
        assert_eq!(effect.get_conditional_hit_count_delta(&state, 0, &skills[0], 2), 1);
        // 3 号位（槽 2）→ +1
        assert_eq!(effect.get_conditional_hit_count_delta(&state, 0, &skills[2], 2), 1);
        // 负例：2 号位（槽 1）→ 0
        assert_eq!(effect.get_conditional_hit_count_delta(&state, 0, &skills[1], 2), 0);

        // 传动重排后 [1,2,0]：传感器落到 3 号位（槽 2）→ +1
        let (rotated, r_skills) = make_three_skill_state(vec![1, 2, 0]);
        assert_eq!(effect.get_conditional_hit_count_delta(&rotated, 0, &r_skills[0], 2), 1);
        // 重排后"技能二"落在 1 号位 → +1
        assert_eq!(effect.get_conditional_hit_count_delta(&rotated, 0, &r_skills[1], 2), 1);

        // 负例：不在携带技能列表中的技能（变形/额外技能）→ 0
        let unknown = make_skill("sx", "未知技能", "normal");
        assert_eq!(effect.get_conditional_hit_count_delta(&state, 0, &unknown, 2), 0);
    }

    #[test]
    fn duo_wei_ji_da_scales_with_enemy_meteor_marks() {
        let effect = DuoWeiJiDaSkillEffect;
        let skill = make_skill("s0", "多维击打", "bug");

        // 敌方 3 层星陨印记 → +3
        let mut state = create_test_battle_state();
        state.sides[1].add_mark(MarkType::Meteor, 3);
        assert_eq!(effect.get_conditional_hit_count_delta(&state, 0, &skill, 1), 3);

        // 负例：无印记 → 0
        assert_eq!(
            effect.get_conditional_hit_count_delta(&create_test_battle_state(), 0, &skill, 1),
            0
        );

        // 负例：仅自己有印记（敌方无）→ 0
        let mut own_only = create_test_battle_state();
        own_only.sides[0].add_mark(MarkType::Meteor, 5);
        assert_eq!(effect.get_conditional_hit_count_delta(&own_only, 0, &skill, 1), 0);
    }

    #[test]
    fn yue_guang_he_zou_sums_all_moe_stacks_both_sides() {
        let effect = YueGuangHeZouSkillEffect;
        let skill = make_skill("s0", "月光合奏", "light");

        // 己方当前精灵 1 层 + 敌方当前精灵 2 层 + 敌方场下 3 层（含场下）→ +6
        let mut state = create_test_battle_state();
        state.sides[0].current_pet_mut().moe_stacks = 1;
        state.sides[1].current_pet_mut().moe_stacks = 2;
        let mut backup = state.sides[1].current_pet().clone();
        backup.instance_id = 99;
        backup.moe_stacks = 3;
        state.sides[1].pets.push(backup);
        assert_eq!(effect.get_conditional_hit_count_delta(&state, 0, &skill, 1), 6);

        // 负例：全场无萌化 → 0
        assert_eq!(
            effect.get_conditional_hit_count_delta(&create_test_battle_state(), 0, &skill, 1),
            0
        );
    }

    #[test]
    fn ji_feng_ci_first_strike_bonus() {
        let effect = JiFengCiSkillEffect;
        let skill = make_skill("s0", "疾风刺", "wing");
        let mut state = create_test_battle_state();

        // 先于敌方攻击（自己是先手方）→ +2
        state.phase_context.current_skill_first_idx = Some(0);
        assert_eq!(effect.get_conditional_hit_count_delta(&state, 0, &skill, 1), 2);

        // 负例：后手 → 0
        let mut enemy_first = create_test_battle_state();
        enemy_first.phase_context.current_skill_first_idx = Some(1);
        assert_eq!(effect.get_conditional_hit_count_delta(&enemy_first, 0, &skill, 1), 0);

        // 负例：无先手判定（None）→ 0
        assert_eq!(
            effect.get_conditional_hit_count_delta(&create_test_battle_state(), 0, &skill, 1),
            0
        );
    }

    // ── C. 永久连击 ──

    #[test]
    fn sa_jiao_grants_moe_and_permanent_power_per_use() {
        let effect = SaJiaoSkillEffect;
        let own = make_skill("s0", "撒娇", "normal");
        let other = make_skill("s1", "其他技能", "fire");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone(), other.clone()];
        // 挂 4 阶退化链：萌化叠加受「无链不受萌化影响」上限门控
        // （2026-09-21 用户口径；4 阶 → 可退 3 层，覆盖本用例累计 +3 层）
        state.sides[0].pets[0].spec.devolution_chain = Some(vec![
            crate::models::battle_pet_spec::DevolutionStage::default();
            4
        ]);

        // 负例：使用其他技能不触发
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &other);
        }
        assert_eq!(state.sides[0].current_pet().moe_stacks, 0);
        assert_eq!(
            state.sides[0].current_pet().buff_power_flat_delta(), 0
        );

        // 使用本技能：萌化 +1、威力永久 +10
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &own);
        }
        assert_eq!(state.sides[0].current_pet().moe_stacks, 1);
        assert_eq!(
            state.sides[0].current_pet().buff_power_flat_delta(), 10
        );

        // 累积：再使用 2 次 → 萌化 +3、威力永久 +30
        for _ in 0..2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &own);
        }
        assert_eq!(state.sides[0].current_pet().moe_stacks, 3);
        assert_eq!(
            state.sides[0].current_pet().buff_power_flat_delta(), 30
        );
    }

    #[test]
    fn die_shi_permanent_hit_count_on_any_counter_success() {
        let effect = DieShiSkillEffect;
        let own = make_skill("s0", "叠势", "normal");
        let counter = make_skill("s1", "应对技能", "fire");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone()];

        // 负例基线：无应对成功记录
        assert_eq!(
            state.sides[0].current_pet().skill_overrides.get("叠势").map(|o| o.hit_count_delta),
            None
        );

        // 己方任意技能应对成功（counter_skill 非本技能也触发）→ 连击数永久 +2
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_any_counter_success(&mut ctx, 0, &own, &counter, 1);
        }
        assert_eq!(
            state.sides[0].current_pet().skill_overrides.get("叠势").map(|o| o.hit_count_delta),
            Some(2)
        );

        // 累积：3 次应对成功 → +6
        for _ in 0..2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_any_counter_success(&mut ctx, 0, &own, &counter, 1);
        }
        assert_eq!(
            state.sides[0].current_pet().skill_overrides.get("叠势").map(|o| o.hit_count_delta),
            Some(6)
        );
    }

    #[test]
    fn cheng_sheng_zhui_ji_permanent_hit_count_per_use() {
        let effect = ChengShengZhuiJiSkillEffect;
        let own = make_skill("s0", "乘胜追击", "normal");
        let other = make_skill("s1", "其他技能", "fire");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone(), other.clone()];

        // 负例：使用其他技能不触发
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &other);
        }
        assert_eq!(
            state.sides[0].current_pet().skill_overrides.get("乘胜追击").map(|o| o.hit_count_delta),
            None
        );

        // 使用本技能 2 次 → +1 × 2 = +2
        for _ in 0..2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &own);
        }
        assert_eq!(
            state.sides[0].current_pet().skill_overrides.get("乘胜追击").map(|o| o.hit_count_delta),
            Some(2)
        );
    }

    #[test]
    fn bao_zi_bao_san_permanent_hit_count_per_use() {
        let effect = BaoZiBaoSanSkillEffect;
        let own = make_skill("s0", "孢子爆散", "grass");
        let other = make_skill("s1", "其他技能", "fire");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone(), other.clone()];

        // 负例：使用其他技能不触发
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &other);
        }
        assert_eq!(
            state.sides[0].current_pet().skill_overrides.get("孢子爆散").map(|o| o.hit_count_delta),
            None
        );

        // 使用本技能 2 次 → +2 × 2 = +4
        for _ in 0..2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &own);
        }
        assert_eq!(
            state.sides[0].current_pet().skill_overrides.get("孢子爆散").map(|o| o.hit_count_delta),
            Some(4)
        );
    }

    // ── E. 特殊 ──

    #[test]
    fn chong_qun_guo_jing_grants_combo_devotion_on_damage() {
        let effect = ChongQunGuoJingSkillEffect;
        let skill = make_skill("s0", "虫群过境", "bug");
        let result = DamageResult::new(50, 40, 40, 1.0, 2, 100);
        let mut state = create_test_battle_state();

        // 负例基线：无奉献
        assert_eq!(
            state.sides[0].devotions.get(&DevotionType::Combo).copied().unwrap_or(0),
            0
        );

        // 攻击造成伤害后：己方队伍获得 1 次连击奉献
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_after_damage(&mut ctx, 0, 1, &skill, &result);
        }
        assert_eq!(state.sides[0].devotions.get(&DevotionType::Combo).copied(), Some(1));

        // 累积：再次造成伤害 → 2 层
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.apply_after_damage(&mut ctx, 0, 1, &skill, &result);
        }
        assert_eq!(state.sides[0].devotions.get(&DevotionType::Combo).copied(), Some(2));

        // 负例：敌方队伍不获得奉献
        assert_eq!(state.sides[1].devotions.get(&DevotionType::Combo).copied(), None);
    }
}
