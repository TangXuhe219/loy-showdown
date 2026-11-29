//! 身份锚点（勿以拼音文件名猜技能名）：本文件承载 7 个技能效果官方名：
//! - 官方名「迫近攻击」，种子库 skill_uid=00926ad273f3a6ff。
//! - 官方名「微型斥候」，种子库 skill_uid=1ca0fa36b3b09e91。
//! - 官方名「能量刃」，种子库 skill_uid=8550713cd0d5f47e。
//! - 官方名「落雷」，种子库 skill_uid=8bce0c13d699fbcb。
//! - 官方名「水波术」，种子库 skill_uid=d02c17c46d87499f。
//! - 官方名「绵里藏针」，种子库 skill_uid=67091907b2507b17。
//! - 官方名「齿轮扭矩」，种子库 skill_uid=88901c2e7051f707。
//! 永久威力提升技能效果（阶段3.6 + 阶段3.9 永久型）。
//!
//! 对齐 Dart 冻结参考 `passive_power_skill_effects.dart`（光能聚集/吹火/山火/
//! 过曝/迫近攻击/微型斥候/能量刃/落雷）与 `conditional_power_skill_effects.dart`
//! 的永久型部分（水波术/绵里藏针/齿轮扭矩）。
//!
//! 存储通道（对齐 Dart `skillOverrides`，Rust 以技能名为 key）：
//! - `skill_overrides[name].power_delta`：线性累加（+20/+45/+90 等固定值）
//! - `skill_overrides[name].power_multiplier`：指数累积（×2 翻倍，山火专用）
//! - `skill_overrides[name].pending_entry_bonus`：落雷入场待结算标记
//!
//! 消费点：伤害计算的 [crate::models::pet_battle_state::PetBattleState::skill_power_delta] /
//! [crate::models::pet_battle_state::PetBattleState::skill_power_multiplier]；
//! 换人时由 [crate::models::pet_battle_state::PetBattleState::clear_trait_buffs]
//! 清除（新精灵不继承旧精灵的累积，与 Dart clearTraitBuffs 一致）。

use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;

/// 迫近攻击（normal）— 本技能使用后，威力永久+45。
///
/// Dart 语义（passive_power_skill_effects.dart `PoJinGongJiSkillEffect`）：
/// - 钩子：onAfterSkillUsed，触发条件 `usedSkill.name == ownSkill.name`
///   （仅本技能使用后自触发，被应对/未命中/击杀均无条件触发）
/// - 效果：skillOverrides.powerDelta += 45
/// - 累积：使用 2 次 → +90
pub struct PoJinGongJiSkillEffect;

impl SkillEffect for PoJinGongJiSkillEffect {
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
        ctx.add_skill_power_delta(side_idx, &own_skill.name, 45);
    }
}

/// 微型斥候（machine）— 受到抵抗伤害后，威力永久+20。
///
/// Dart 语义（passive_power_skill_effects.dart `WeiXingChiHouSkillEffect`）：
/// - 钩子：onAfterTakenDamage，触发条件 `typeModifier < 1.0`
///   （抵抗伤害，含 0.0 完全免疫；引擎已过滤 actualDamage > 0）
/// - 效果：skillOverrides.powerDelta += 20
pub struct WeiXingChiHouSkillEffect;

impl SkillEffect for WeiXingChiHouSkillEffect {
    fn on_after_taken_damage(
        &self,
        ctx: &mut dyn EffectContext,
        defender_idx: usize,
        own_skill: &BattleSkillSpec,
        _attacker_idx: usize,
        _used_skill: &BattleSkillSpec,
        result: &DamageResult,
    ) {
        // 仅抵抗伤害触发（typeModifier < 1.0）
        if result.type_modifier >= 1.0 {
            return;
        }
        ctx.add_skill_power_delta(defender_idx, &own_skill.name, 20);
    }
}

/// 能量刃（normal）— 己方任意应对成功后，威力永久+90。
///
/// Dart 语义（passive_power_skill_effects.dart `NengLiangRenSkillEffect`）：
/// - 钩子：onAnyCounterSuccess，无条件触发（不限本技能是否是应对成功技能，
///   只要求是携带能量刃的精灵的任意技能应对成功）
/// - 效果：skillOverrides.powerDelta += 90
pub struct NengLiangRenSkillEffect;

impl SkillEffect for NengLiangRenSkillEffect {
    fn on_any_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        _counter_skill: &BattleSkillSpec,
        _countered_side: usize,
    ) {
        // 任意应对成功都触发，无需额外条件判断
        ctx.add_skill_power_delta(side_idx, &own_skill.name, 90);
    }
}

/// 落雷（electric）— 入场时记录标记，下场时威力永久+40。
///
/// Dart 语义（passive_power_skill_effects.dart `LuoLeiSkillEffect`，
/// 设计规则用户确认 2026-07-15）：
/// - "入场→下场"算一次完整入场周期；入场当回合不叠加威力，下场时才叠加
/// - onInitialEntry：设置 pendingEntryBonus = true（不叠加威力）
/// - onSwitchOut：标记为 true 时清除并 powerDelta += 40
/// - 阵亡下场不触发 onSwitchOut，标记随 skillOverrides 换人清空而消失
pub struct LuoLeiSkillEffect;

impl SkillEffect for LuoLeiSkillEffect {
    /// 入场时记录标记，不叠加威力。
    fn on_initial_entry(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        _entry_turn: i32,
    ) {
        ctx.mark_skill_pending_entry_bonus(side_idx, &own_skill.name);
    }

    /// 下场时检查标记，若为 true 则叠加威力并清除标记。
    fn on_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
    ) {
        ctx.settle_skill_pending_entry_bonus(side_idx, &own_skill.name, 40);
    }
}

/// 水波术（water）— 回合结束时，威力永久+20。
///
/// Dart 语义（conditional_power_skill_effects.dart `ShuiBoShuSkillEffect`）：
/// - 钩子：onTurnEnd，每回合末触发一次（精灵存活即可）
/// - 效果：skillOverrides.powerDelta += 20
/// - 累积：3 回合后 +60
pub struct ShuiBoShuSkillEffect;

impl SkillEffect for ShuiBoShuSkillEffect {
    fn on_turn_end(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        _turn: i32,
    ) {
        ctx.add_skill_power_delta(side_idx, &own_skill.name, 20);
    }
}

/// 绵里藏针 — 本回合未使用攻击技能时，回合末威力永久+20。
///
/// Dart 语义（conditional_power_skill_effects.dart `MianLiCangZhenSkillEffect`）：
/// - 钩子：onTurnEnd + 本回合未使用攻击技能
///   （`usedAttackSkillThisTurn` 不包含 sideIdx）
/// - 效果：skillOverrides.powerDelta += 20
/// - 绵里藏针自身是攻击技能，使用后本回合不触发（鼓励"有时不用"以累积威力）
pub struct MianLiCangZhenSkillEffect;

impl SkillEffect for MianLiCangZhenSkillEffect {
    fn on_turn_end(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        _turn: i32,
    ) {
        // 本回合使用过攻击技能则不触发
        if ctx.has_used_attack_skill_this_turn(side_idx) {
            return;
        }
        ctx.add_skill_power_delta(side_idx, &own_skill.name, 20);
    }
}

/// 齿轮扭矩 — 本技能位置变化时永久威力 +15（对齐参考端 Dart ChiLunNiuJu）。
pub struct ChiLunNiuJuSkillEffect;
impl SkillEffect for ChiLunNiuJuSkillEffect {
    /// 传动阶段后，本方位置变化的技能集合命中本技能 id 时，永久提升威力（P1-10 补全）。
    ///
    /// 实际实现效果：经 `invoke_transmission_changed` 传入的 changed_skill_ids 判定；
    /// 覆写以技能名写入 `skill_overrides.power_delta`（与既有威力覆写通道一致）。
    fn on_transmission_changed(
        &self,
        ctx: &mut dyn crate::engine::effect_context::EffectContext,
        side_idx: usize,
        own_skill: &crate::models::battle_skill_spec::BattleSkillSpec,
        changed_skill_ids: &std::collections::HashSet<String>,
    ) {
        if changed_skill_ids.contains(&own_skill.id) {
            ctx.add_skill_power_delta(side_idx, &own_skill.name, 15);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_skill_spec::BattleSkillSpec;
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

    fn power_delta_of(state: &crate::models::battle_state::BattleState, skill_name: &str) -> i32 {
        state.sides[0].pets[0]
            .skill_overrides
            .get(skill_name)
            .map(|o| o.power_delta)
            .unwrap_or(0)
    }

    #[test]
    fn test_po_jin_gong_ji_accumulates_and_ignores_other_skills() {
        let own = make_skill("s1", "迫近攻击", "normal");
        let other = make_skill("s2", "其他技能", "normal");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone(), other.clone()];
        let effect = PoJinGongJiSkillEffect;

        // 负例：使用其他技能不触发
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &other);
        }
        assert_eq!(power_delta_of(&state, "迫近攻击"), 0);

        // 累积两次：+45 × 2 = +90
        for _ in 0..2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &own);
        }
        assert_eq!(power_delta_of(&state, "迫近攻击"), 90);
        // 其他技能不受影响
        assert_eq!(power_delta_of(&state, "其他技能"), 0);
    }

    #[test]
    fn test_wei_xing_chi_hou_triggers_on_resisted_damage_only() {
        let own = make_skill("s1", "微型斥候", "machine");
        let attacker_skill = make_skill("s2", "攻击技能", "fire");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone()];
        let effect = WeiXingChiHouSkillEffect;

        // 负例：非抵抗伤害（typeModifier >= 1.0）不触发
        let normal_hit = DamageResult::new(100, 80, 80, 1.0, 1, 100);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_taken_damage(&mut ctx, 0, &own, 1, &attacker_skill, &normal_hit);
        }
        assert_eq!(power_delta_of(&state, "微型斥候"), 0);

        // 累积两次抵抗伤害（×0.5）：+20 × 2 = +40
        let resisted_hit = DamageResult::new(50, 40, 40, 0.5, 1, 100);
        for _ in 0..2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_taken_damage(&mut ctx, 0, &own, 1, &attacker_skill, &resisted_hit);
        }
        assert_eq!(power_delta_of(&state, "微型斥候"), 40);
    }

    #[test]
    fn test_neng_liang_ren_accumulates_on_counter_success() {
        let own = make_skill("s1", "能量刃", "normal");
        let counter = make_skill("s2", "任意应对技能", "normal");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone(), counter.clone()];
        let effect = NengLiangRenSkillEffect;

        // 触发前无累积
        assert_eq!(power_delta_of(&state, "能量刃"), 0);

        // 己方任意技能（counter）应对成功两次：+90 × 2 = +180
        for _ in 0..2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_any_counter_success(&mut ctx, 0, &own, &counter, 1);
        }
        assert_eq!(power_delta_of(&state, "能量刃"), 180);
        // 应对成功的技能本身不受影响（加成只落在能量刃）
        assert_eq!(power_delta_of(&state, "任意应对技能"), 0);
    }

    #[test]
    fn test_luo_lei_settles_on_switch_out_only() {
        let own = make_skill("s1", "落雷", "electric");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone()];
        let effect = LuoLeiSkillEffect;

        // 负例：未入场直接下场，无标记不叠加
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_switch_out(&mut ctx, 0, &own);
        }
        assert_eq!(power_delta_of(&state, "落雷"), 0);

        // 周期 1：入场（只标记不叠加威力）
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_initial_entry(&mut ctx, 0, &own, 1);
        }
        assert_eq!(power_delta_of(&state, "落雷"), 0);
        // 下场结算 +40；标记一次性，重复下场不再叠加
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_switch_out(&mut ctx, 0, &own);
            effect.on_switch_out(&mut ctx, 0, &own);
        }
        assert_eq!(power_delta_of(&state, "落雷"), 40);

        // 周期 2：再入场再下场 → +40，合计 +80
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_initial_entry(&mut ctx, 0, &own, 3);
        }
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_switch_out(&mut ctx, 0, &own);
        }
        assert_eq!(power_delta_of(&state, "落雷"), 80);
    }

    #[test]
    fn test_shui_bo_shu_accumulates_per_turn_end() {
        let own = make_skill("s1", "水波术", "water");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone()];
        let effect = ShuiBoShuSkillEffect;

        // 触发前无累积（负例基线）
        assert_eq!(power_delta_of(&state, "水波术"), 0);

        // 两个回合末：+20 × 2 = +40
        for turn in 1..=2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_turn_end(&mut ctx, 0, &own, turn);
        }
        assert_eq!(power_delta_of(&state, "水波术"), 40);
    }

    #[test]
    fn test_mian_li_cang_zhen_requires_no_attack_this_turn() {
        let own = make_skill("s1", "绵里藏针", "normal");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone()];
        let effect = MianLiCangZhenSkillEffect;

        // 未使用攻击技能：两个回合末 +20 × 2 = +40
        for turn in 1..=2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_turn_end(&mut ctx, 0, &own, turn);
        }
        assert_eq!(power_delta_of(&state, "绵里藏针"), 40);

        // 负例：本回合使用过攻击技能 → 回合末不触发
        state.used_attack_skill_this_turn.insert(0);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_turn_end(&mut ctx, 0, &own, 3);
        }
        assert_eq!(power_delta_of(&state, "绵里藏针"), 40);
    }
}
