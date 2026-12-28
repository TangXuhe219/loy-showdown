use crate::abilities::r#trait::{SkillChoiceGrant, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::skill_choice::SkillChoice;

/// 长久保存制法 — 自己的「聚能」获得选择：偷取敌方 3 能量（官方文本）。
pub struct ChangJiuBaoCunZhiFaTrait;

impl ChangJiuBaoCunZhiFaTrait {
    pub const SKILL_NAME: &'static str = "聚能";
    pub const STEAL_AMOUNT: i32 = 3;

    /// 偷取敌方能量并转化给己方（按敌方剩余能量截断）。
    fn steal_energy(ctx: &mut dyn EffectContext, side_idx: usize) {
        let enemy_idx = ctx.opponent_index(side_idx);
        if ctx.get_current_hp(enemy_idx) <= 0 {
            return;
        }
        let before = ctx.get_energy(enemy_idx);
        ctx.lose_energy(enemy_idx, ctx.battle_rules().param_i32(477, Self::STEAL_AMOUNT));
        let stolen = before - ctx.get_energy(enemy_idx);
        if stolen <= 0 {
            return;
        }
        ctx.gain_energy(side_idx, stolen);
        ctx.on_successful_theft(side_idx);
        ctx.add_log(format!("    [长久保存制法] 聚能暗分支：偷取敌方 {} 能量", stolen));
    }
}

impl Trait for ChangJiuBaoCunZhiFaTrait {
    fn get_granted_skill_choice(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> Option<SkillChoiceGrant> {
        if skill.name != Self::SKILL_NAME {
            return None;
        }
        Some(SkillChoiceGrant {
            light_description: "聚能原本效果".to_string(),
            dark_description: "偷取敌方3能量".to_string(),
            replaces_original_status_effect: false,
            dark_cost_delta: 0,
        })
    }

    fn apply_granted_choice_status_effect(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        skill: &BattleSkillSpec,
        choice: SkillChoice,
    ) {
        if choice == SkillChoice::Dark && skill.name == Self::SKILL_NAME {
            Self::steal_energy(ctx, side_idx);
        }
    }

    fn apply_granted_choice_after_damage(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _result: &crate::models::damage_result::DamageResult,
        choice: SkillChoice,
    ) {
        if choice == SkillChoice::Dark && skill.name == Self::SKILL_NAME {
            Self::steal_energy(ctx, side_idx);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn ju_neng() -> BattleSkillSpec {
        BattleSkillSpec {
            name: "聚能".to_string(),
            category: "status".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn grants_choice_only_for_ju_neng() {
        let state = create_test_battle_state();
        assert!(ChangJiuBaoCunZhiFaTrait
            .get_granted_skill_choice(&state, 0, &ju_neng())
            .is_some());
        let other = BattleSkillSpec {
            name: "撞击".to_string(),
            ..Default::default()
        };
        assert!(ChangJiuBaoCunZhiFaTrait
            .get_granted_skill_choice(&state, 0, &other)
            .is_none());
    }

    #[test]
    fn dark_branch_steals_three_energy() {
        let mut state = create_test_battle_state();
        state.sides[1].current_pet_mut().energy = 5;
        state.sides[0].current_pet_mut().energy = 0;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ChangJiuBaoCunZhiFaTrait.apply_granted_choice_status_effect(
                &mut ctx,
                0,
                &ju_neng(),
                SkillChoice::Dark,
            );
        }
        assert_eq!(state.sides[1].current_pet().energy, 2);
        assert_eq!(state.sides[0].current_pet().energy, 3);
    }
}
