use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 盲拧 — 回合开始时技能顺序打乱，4 号位技能能耗 -4（官方文本）。
pub struct MangNingTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub MangNingTrait);

impl MangNingTrait {
    pub const SLOT4_COST_DELTA: i32 = -4;
}

impl Trait for MangNingTrait {
    crate::balance::bind_handler!();
    fn on_pre_transmission(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        if ctx.shuffle_skill_slots(side_idx) {
            ctx.add_log("    [盲拧] 技能顺序已打乱".to_string());
        }
    }

    fn get_self_cost_increase(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        let pet = state.sides[side_idx].current_pet();
        let Some(spec_idx) = pet.spec.skills.iter().position(|s| s.name == skill.name) else {
            return 0;
        };
        let Some(pos) = pet
            .skill_slot_order
            .iter()
            .position(|&v| v == spec_idx as i32)
        else {
            return 0;
        };
        if crate::balance::matches_slot(Some(pos), self.bound_rules().param_i32(876, 8)) {
            self.bound_rules().param_i32(555, Self::SLOT4_COST_DELTA)
        } else {
            0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn fill_four_skills(state: &mut BattleState) {
        let base = state.sides[0].current_pet().spec.skills[0].clone();
        let pet = state.sides[0].current_pet_mut();
        pet.spec.skills = (0..4)
            .map(|i| {
                let mut s = base.clone();
                s.name = format!("技能{}", i);
                s
            })
            .collect();
        pet.skill_slot_order = vec![0, 1, 2, 3];
    }

    #[test]
    fn slot4_skill_gets_cost_reduction() {
        let mut state = create_test_battle_state();
        fill_four_skills(&mut state);
        let skill = state.sides[0].current_pet().spec.skills[3].clone();
        assert_eq!(
            MangNingTrait.get_self_cost_increase(&state, 0, &skill),
            -4
        );
        let skill0 = state.sides[0].current_pet().spec.skills[0].clone();
        assert_eq!(MangNingTrait.get_self_cost_increase(&state, 0, &skill0), 0);
    }

    #[test]
    fn shuffle_preserves_slot_set() {
        let mut state = create_test_battle_state();
        fill_four_skills(&mut state);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            MangNingTrait.on_pre_transmission(&mut ctx, 0);
        }
        let mut order = state.sides[0].current_pet().skill_slot_order.clone();
        order.sort();
        assert_eq!(order, vec![0, 1, 2, 3]);
    }
}
