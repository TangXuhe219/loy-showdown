use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 合拍 — 本回合与敌方使用的技能在系别 / 类型 / 能耗上每有 1 项相同，
/// 回合结束时获得物攻和物防永久 +10%（官方文本）。
///
/// 计数写入 trait_buffs["合拍"]；特性标记 `is_permanent`，换人时该键保留
/// （`clear_trait_buffs` 按 trait 名判定），实现「永久」累积。
pub struct HePaiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub HePaiTrait);

impl HePaiTrait {
    pub const KEY: &'static str = "合拍";
    pub const STAT_BONUS_PER_MATCH: f64 = 0.10;
}

impl Trait for HePaiTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let Some(mine) = ctx.get_last_used_skill_of(side_idx) else {
            return;
        };
        let Some(theirs) = ctx.get_last_used_skill_of(ctx.opponent_index(side_idx)) else {
            return;
        };
        let mut matches = 0;
        if mine.r#type == theirs.r#type {
            matches += 1;
        }
        if mine.category == theirs.category {
            matches += 1;
        }
        if mine.energy_cost == theirs.energy_cost {
            matches += 1;
        }
        if matches <= 0 {
            return;
        }
        let current = ctx.get_trait_buff_stacks(side_idx, Self::KEY);
        ctx.add_trait_buff(side_idx, Self::KEY, current + matches);
        ctx.add_log(format!(
            "    [合拍] 与敌方技能 {} 项相同 → 物攻/物防永久 +{}%",
            matches,
            matches * ctx.battle_rules().param_i32(622, 10)
        ));
    }

    fn get_conditional_stat_bonus_with_state(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        if stat != "physicalAttack" && stat != "physicalDefense" {
            return 0.0;
        }
        let stacks = pet.trait_buffs.get(Self::KEY).copied().unwrap_or(0).max(0);
        self.bound_rules().param_f64(153, Self::STAT_BONUS_PER_MATCH) * stacks as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn skill(name: &str, element: &str, category: &str, cost: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            r#type: element.to_string(),
            category: category.to_string(),
            energy_cost: cost,
            power: 40,
            ..Default::default()
        }
    }

    #[test]
    fn counts_matching_skill_fields() {
        let mut state = create_test_battle_state();
        state.last_used_skill_by_side[0] = Some(skill("A", "water", "physical", 2));
        state.last_used_skill_by_side[1] = Some(skill("B", "water", "physical", 2));
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            HePaiTrait.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(
            state.sides[0]
                .current_pet()
                .trait_buffs
                .get(HePaiTrait::KEY)
                .copied(),
            Some(3)
        );
        let pet = state.sides[0].current_pet().clone();
        let bonus = HePaiTrait.get_conditional_stat_bonus_with_state(
            &state,
            0,
            &pet,
            "physicalAttack",
        );
        assert!((bonus - 0.3).abs() < 1e-9);
    }

    #[test]
    fn no_match_no_stack() {
        let mut state = create_test_battle_state();
        state.last_used_skill_by_side[0] = Some(skill("A", "water", "physical", 2));
        state.last_used_skill_by_side[1] = Some(skill("B", "fire", "status", 5));
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            HePaiTrait.on_turn_end(&mut ctx, 0);
        }
        assert!(state.sides[0]
            .current_pet()
            .trait_buffs
            .get(HePaiTrait::KEY)
            .is_none());
    }
}
