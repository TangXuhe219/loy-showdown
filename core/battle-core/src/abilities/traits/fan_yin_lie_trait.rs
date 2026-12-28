//! 身份锚点（勿以拼音文件名猜特性名）：官方名「泛音列」，种子库 trait_uid=23ab5c27305ba89e。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::pet_battle_state::PetBattleState;

/// 泛音列 — 使用状态技能后，敌方获得「聒噪」技能的效果，持续 3 回合（官方文本）。
///
/// 「聒噪」= 敌方全攻击技能能耗 +2（与技能效果 `GuoZaoSkillEffect`
/// 共用 `attackCostIncrease` 通道）。施加时在自身记录总层数与剩余回合，
/// 到期/离场时回收，避免敌方切人后残留计数失配。
pub struct FanYinLieTrait;

impl FanYinLieTrait {
    pub const ATTACK_COST_KEY: &'static str = "attackCostIncrease";
    pub const TOTAL_KEY: &'static str = "泛音列_总层数";
    pub const TURNS_KEY: &'static str = "泛音列_剩余回合";
    pub const COST_INCREASE: i32 = 2;
    pub const DURATION_TURNS: i32 = 3;

    fn cleanup(ctx: &mut dyn EffectContext, side_idx: usize) {
        let total = ctx.get_trait_buff_stacks(side_idx, Self::TOTAL_KEY);
        if total <= 0 {
            return;
        }
        let enemy_idx = ctx.opponent_index(side_idx);
        let current = ctx.get_trait_buff_stacks(enemy_idx, Self::ATTACK_COST_KEY);
        ctx.add_trait_buff(enemy_idx, Self::ATTACK_COST_KEY, (current - total).max(0));
        ctx.add_trait_buff(side_idx, Self::TOTAL_KEY, 0);
        ctx.add_trait_buff(side_idx, Self::TURNS_KEY, 0);
    }
}

impl Trait for FanYinLieTrait {
    fn on_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        if !skill.is_status() || _defender_defeated {
            return;
        }
        let current = ctx.get_trait_buff_stacks(defender_idx, Self::ATTACK_COST_KEY);
        ctx.add_trait_buff(defender_idx, Self::ATTACK_COST_KEY, current + ctx.battle_rules().param_i32(514, Self::COST_INCREASE));
        let total = ctx.get_trait_buff_stacks(attacker_idx, Self::TOTAL_KEY) + ctx.battle_rules().param_i32(514, Self::COST_INCREASE);
        ctx.add_trait_buff(attacker_idx, Self::TOTAL_KEY, total);
        ctx.add_trait_buff(attacker_idx, Self::TURNS_KEY, ctx.battle_rules().param_i32(515, Self::DURATION_TURNS));
        ctx.add_log(format!(
            "    [泛音列] 敌方获得聒噪：全攻击技能能耗 +{}（{} 回合）",
            ctx.battle_rules().param_i32(514, Self::COST_INCREASE), ctx.battle_rules().param_i32(515, Self::DURATION_TURNS)
        ));
    }

    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let turns = ctx.get_trait_buff_stacks(side_idx, Self::TURNS_KEY);
        if turns <= 0 {
            return;
        }
        let next = turns - 1;
        if next <= 0 {
            Self::cleanup(ctx, side_idx);
            ctx.add_log("    [泛音列] 聒噪效果到期".to_string());
        } else {
            ctx.add_trait_buff(side_idx, Self::TURNS_KEY, next);
        }
    }

    fn on_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _old_idx: usize,
        _new_idx: usize,
    ) {
        Self::cleanup(ctx, side_idx);
    }

    fn on_faint(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _fainted_pet: &PetBattleState,
    ) {
        Self::cleanup(ctx, side_idx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn status_skill() -> BattleSkillSpec {
        BattleSkillSpec {
            name: "噪声".to_string(),
            category: "status".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn applies_attack_cost_and_expires_after_three_turns() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            FanYinLieTrait.on_after_skill_damage(&mut ctx, 0, 1, &status_skill(), 1.0, 2, false, 0);
        }
        assert_eq!(
            state.sides[1]
                .current_pet()
                .trait_buffs
                .get(FanYinLieTrait::ATTACK_COST_KEY)
                .copied(),
            Some(2)
        );
        for _ in 0..3 {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            FanYinLieTrait.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(
            state.sides[1]
                .current_pet()
                .trait_buffs
                .get(FanYinLieTrait::ATTACK_COST_KEY)
                .copied()
                .unwrap_or(0),
            0
        );
    }

    #[test]
    fn ignores_attack_skill() {
        let mut state = create_test_battle_state();
        let skill = BattleSkillSpec {
            name: "撞击".to_string(),
            category: "physical".to_string(),
            ..Default::default()
        };
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            FanYinLieTrait.on_after_skill_damage(&mut ctx, 0, 1, &skill, 1.0, 2, false, 10);
        }
        assert!(state.sides[1]
            .current_pet()
            .trait_buffs
            .get(FanYinLieTrait::ATTACK_COST_KEY)
            .is_none());
    }
}
