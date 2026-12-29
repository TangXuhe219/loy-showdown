//! 身份锚点（勿以拼音文件名猜技能名）：本文件承载 6 个技能效果官方名：
//! - 官方名「冲撞」，种子库 skill_uid=af005e48824b49df。
//! - 官方名「抛石」，种子库 skill_uid=9f3c3ffc2f14f720。
//! - 官方名「岩土暴击」，种子库 skill_uid=c6c9f27ba7c1ad71。
//! - 官方名「水炮」，种子库 skill_uid=122ffcc3430ca559。
//! - 官方名「蓄能轰击」，种子库 skill_uid=9b606c7e37c1b4e5。
//! - 官方名「重击」，种子库 skill_uid=10b9180f96fee65f。
//! 永久能耗变化技能效果（阶段3.7）。
//!
//! 对齐 Dart 冻结参考 `passive_cost_skill_effects.dart`：
//! - 冲撞：回合结束时，本技能能耗永久-1
//! - 抛石：回合结束时，本技能能耗永久-5
//! - 岩土暴击：每被攻击1次，本技能能耗永久-1
//! - 水炮：本技能使用后，能耗永久-1
//! - 蓄能轰击：每使用1次其他普通系技能，本技能能耗永久-2
//! - 重击：本技能使用后，能耗永久+1（惩罚型）
//!
//! 存储通道（对齐 Dart `skillOverrides.costDelta`，Rust 以技能名为 key）：
//! `skill_overrides[name].cost_delta` 线性累加，可正可负；
//! 换人时由 [crate::models::pet_battle_state::PetBattleState::clear_trait_buffs]
//! 清除（新精灵不继承旧精灵的累积）。
//!
//! 生效通道（2026-09-21 起）：引擎在 `execute_skill_for_side` 的能耗计算中**中央
//! 聚合** `skill_overrides[技能名].cost_delta`（对齐 Dart `totalCostReduction`
//! 第 6 通道 / `totalCostIncrease`，可正可负，下限 0 由引擎保证）。
//!
//! 历史：此前 Rust 未做该全局聚合，本文件各效果一律额外覆写
//! `SkillEffect::get_conditional_cost_delta` 读回存储值作为逐技能近似——该近似
//! 使**无注册效果**的技能拿不到自身 cost_delta（巧变变形目标等），故改为中央聚合，
//! 读回实现随之退役（否则重复计算）。

use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;

/// 冲撞 — 回合结束时，本技能能耗永久-1。
///
/// Dart 语义（passive_cost_skill_effects.dart `ChongZhuangSkillEffect`）：
/// - 钩子：onTurnEnd，每回合末触发一次（精灵存活即可）
/// - 效果：skillOverrides.costDelta -= 1；累积 5 回合 → -5
pub struct ChongZhuangSkillEffect;

impl SkillEffect for ChongZhuangSkillEffect {
    fn on_turn_end(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        _turn: i32,
    ) {
        ctx.add_skill_cost_delta(side_idx, &own_skill.name, -ctx.battle_rules().param_i32(42, 1));
    }

    // 能耗折算由引擎中央聚合（`skill_overrides[技能名].cost_delta`，对齐 Dart
    // totalCostReduction 第 6 通道）——本效果只负责写入，不再逐技能读回。
}

/// 抛石 — 回合结束时，本技能能耗永久-5。
///
/// Dart 语义（passive_cost_skill_effects.dart `PaoShiSkillEffect`）：
/// - 钩子：onTurnEnd，每回合末触发一次；与冲撞（-1）的区别是每回合 -5
/// - 效果：skillOverrides.costDelta -= 5；累积 2 回合 → -10
pub struct PaoShiSkillEffect;

impl SkillEffect for PaoShiSkillEffect {
    fn on_turn_end(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        _turn: i32,
    ) {
        ctx.add_skill_cost_delta(side_idx, &own_skill.name, -ctx.battle_rules().param_i32(220, 5));
    }

    // 能耗折算由引擎中央聚合（`skill_overrides[技能名].cost_delta`，对齐 Dart
    // totalCostReduction 第 6 通道）——本效果只负责写入，不再逐技能读回。
}

/// 岩土暴击 — 每被攻击1次，本技能能耗永久-1。
///
/// Dart 语义（passive_cost_skill_effects.dart `YanTuBaoJiSkillEffect`）：
/// - 钩子：onAfterTakenDamage，任意伤害都触发（不限 typeModifier；
///   引擎已过滤 actualDamage > 0，"被攻击"即受到伤害）
/// - 与微型斥候（仅抵抗伤害）的区别：岩土暴击响应任意伤害
/// - 效果：skillOverrides.costDelta -= 1；被攻击 5 次 → -5
pub struct YanTuBaoJiSkillEffect;

impl SkillEffect for YanTuBaoJiSkillEffect {
    fn on_after_taken_damage(
        &self,
        ctx: &mut dyn EffectContext,
        defender_idx: usize,
        own_skill: &BattleSkillSpec,
        _attacker_idx: usize,
        _used_skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        ctx.add_skill_cost_delta(defender_idx, &own_skill.name, -ctx.battle_rules().param_i32(406, 1));
    }

    // 能耗折算由引擎中央聚合（`skill_overrides[技能名].cost_delta`，对齐 Dart
    // totalCostReduction 第 6 通道）——本效果只负责写入，不再逐技能读回。
}

/// 水炮 — 本技能使用后，能耗永久-1。
///
/// Dart 语义（passive_cost_skill_effects.dart `ShuiPaoSkillEffect`）：
/// - 钩子：onAfterSkillUsed，触发条件 `usedSkill.name == ownSkill.name`
///   （被应对/未命中/击杀均无条件触发）
/// - 效果：skillOverrides.costDelta -= 1；使用 3 次 → -3
pub struct ShuiPaoSkillEffect;

impl SkillEffect for ShuiPaoSkillEffect {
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
        ctx.add_skill_cost_delta(side_idx, &own_skill.name, -ctx.battle_rules().param_i32(295, 1));
    }

    // 能耗折算由引擎中央聚合（`skill_overrides[技能名].cost_delta`，对齐 Dart
    // totalCostReduction 第 6 通道）——本效果只负责写入，不再逐技能读回。
}

/// 蓄能轰击 — 每使用1次其他普通系技能，本技能能耗永久-2。
///
/// Dart 语义（passive_cost_skill_effects.dart `XuNengHongJiSkillEffect`）：
/// - 钩子：onAfterSkillUsed，触发条件 `usedSkill.name != ownSkill.name`
///   且 `usedSkill.type == 'normal'`（自身使用不触发）
/// - 效果：skillOverrides.costDelta -= 2；使用 3 次其他普通系技能 → -6
pub struct XuNengHongJiSkillEffect;

impl SkillEffect for XuNengHongJiSkillEffect {
    fn on_after_skill_used(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        own_skill: &BattleSkillSpec,
        used_skill: &BattleSkillSpec,
    ) {
        // 排除本技能自身触发，仅响应其他普通系技能
        if used_skill.name == own_skill.name {
            return;
        }
        if used_skill.r#type != "normal" {
            return;
        }
        ctx.add_skill_cost_delta(side_idx, &own_skill.name, -ctx.battle_rules().param_i32(397, 2));
    }

    // 能耗折算由引擎中央聚合（`skill_overrides[技能名].cost_delta`，对齐 Dart
    // totalCostReduction 第 6 通道）——本效果只负责写入，不再逐技能读回。
}

/// 重击 — 本技能使用后，能耗永久+1（惩罚型）。
///
/// Dart 语义（passive_cost_skill_effects.dart `ZhongJiSkillEffect`）：
/// - 钩子：onAfterSkillUsed，触发条件 `usedSkill.name == ownSkill.name`
/// - 效果：skillOverrides.costDelta += 1（能耗增加）；使用 3 次 → +3
pub struct ZhongJiSkillEffect;

impl SkillEffect for ZhongJiSkillEffect {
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
        ctx.add_skill_cost_delta(side_idx, &own_skill.name, ctx.battle_rules().param_i32(444, 1));
    }

    // 能耗折算由引擎中央聚合（`skill_overrides[技能名].cost_delta`，对齐 Dart
    // totalCostReduction 第 6 通道）——本效果只负责写入，不再逐技能读回。
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::BattleState;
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

    fn cost_delta_of(state: &BattleState, skill_name: &str) -> i32 {
        state.sides[0].pets[0]
            .skill_overrides
            .get(skill_name)
            .map(|o| o.cost_delta)
            .unwrap_or(0)
    }

    #[test]
    fn test_chong_zhuang_reduces_cost_per_turn_end() {
        let own = make_skill("s1", "冲撞", "normal");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone()];
        let effect = ChongZhuangSkillEffect;

        // 触发前无减免（负例基线）
        assert_eq!(cost_delta_of(&state, "冲撞"), 0);

        // 两个回合末：-1 × 2 = -2，读回通道同步生效
        for turn in 1..=2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_turn_end(&mut ctx, 0, &own, turn);
        }
        assert_eq!(cost_delta_of(&state, "冲撞"), -2);
    }

    #[test]
    fn test_pao_shi_reduces_cost_five_per_turn_end() {
        let own = make_skill("s1", "抛石", "earth");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone()];
        let effect = PaoShiSkillEffect;

        // 两个回合末：-5 × 2 = -10
        for turn in 1..=2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_turn_end(&mut ctx, 0, &own, turn);
        }
        assert_eq!(cost_delta_of(&state, "抛石"), -10);
    }

    #[test]
    fn test_yan_tu_bao_ji_reduces_cost_per_hit_taken() {
        let own = make_skill("s1", "岩土暴击", "earth");
        let attacker_skill = make_skill("s2", "攻击技能", "fire");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone()];
        let effect = YanTuBaoJiSkillEffect;

        // 触发前无减免（负例基线）
        assert_eq!(cost_delta_of(&state, "岩土暴击"), 0);

        // 被攻击 2 次（克制与非克制都算）：-1 × 2 = -2
        let resisted = DamageResult::new(50, 40, 40, 0.5, 1, 100);
        let normal_hit = DamageResult::new(100, 80, 80, 1.5, 1, 100);
        for result in [&resisted, &normal_hit] {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_taken_damage(&mut ctx, 0, &own, 1, &attacker_skill, result);
        }
        assert_eq!(cost_delta_of(&state, "岩土暴击"), -2);
    }

    #[test]
    fn test_shui_pao_reduces_cost_after_own_use_only() {
        let own = make_skill("s1", "水炮", "water");
        let other = make_skill("s2", "其他水系技能", "water");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone(), other.clone()];
        let effect = ShuiPaoSkillEffect;

        // 负例：使用其他技能不触发
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &other);
        }
        assert_eq!(cost_delta_of(&state, "水炮"), 0);

        // 累积两次：-1 × 2 = -2
        for _ in 0..2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &own);
        }
        assert_eq!(cost_delta_of(&state, "水炮"), -2);
    }

    #[test]
    fn test_xu_neng_hong_ji_reduces_cost_on_other_normal_skills() {
        let own = make_skill("s1", "蓄能轰击", "electric");
        let normal_other = make_skill("s2", "普通系技能", "normal");
        let fire_other = make_skill("s3", "火系技能", "fire");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone(), normal_other.clone(), fire_other.clone()];
        let effect = XuNengHongJiSkillEffect;

        // 负例：自身使用 + 其他非普通系技能都不触发
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &own);
            effect.on_after_skill_used(&mut ctx, 0, &own, &fire_other);
        }
        assert_eq!(cost_delta_of(&state, "蓄能轰击"), 0);

        // 其他普通系技能使用 2 次：-2 × 2 = -4
        for _ in 0..2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &normal_other);
        }
        assert_eq!(cost_delta_of(&state, "蓄能轰击"), -4);
    }

    #[test]
    fn test_zhong_ji_increases_cost_after_own_use() {
        let own = make_skill("s1", "重击", "normal");
        let other = make_skill("s2", "其他技能", "normal");
        let mut state = create_test_battle_state();
        state.sides[0].pets[0].spec.skills = vec![own.clone(), other.clone()];
        let effect = ZhongJiSkillEffect;

        // 负例：使用其他技能不触发
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &other);
        }
        assert_eq!(cost_delta_of(&state, "重击"), 0);

        // 累积两次（惩罚型，正向）：+1 × 2 = +2
        for _ in 0..2 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            effect.on_after_skill_used(&mut ctx, 0, &own, &own);
        }
        assert_eq!(cost_delta_of(&state, "重击"), 2);
    }
}
