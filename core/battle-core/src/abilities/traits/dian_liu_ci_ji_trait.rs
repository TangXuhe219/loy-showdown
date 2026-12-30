use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 电流刺激 — 携带的攻击技能获得迸发：威力 +40（官方文本）。
pub struct DianLiuCiJiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DianLiuCiJiTrait);

impl DianLiuCiJiTrait {
    pub const BURST_POWER_BONUS: i32 = 40;
}

impl Trait for DianLiuCiJiTrait {
    crate::balance::bind_handler!();
    fn grants_burst(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> bool {
        skill.is_attack()
    }

    fn get_fixed_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        if state.phase_context.burst_active_side == Some(side_idx) && skill.is_attack() {
            self.bound_rules().param_i32(500, Self::BURST_POWER_BONUS)
        } else {
            0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn attack() -> BattleSkillSpec {
        BattleSkillSpec {
            category: "physical".to_string(),
            power: 40,
            ..Default::default()
        }
    }

    #[test]
    fn grants_burst_to_attack_skills() {
        let state = create_test_battle_state();
        assert!(DianLiuCiJiTrait.grants_burst(&state, 0, &attack()));
        let status = BattleSkillSpec {
            category: "status".to_string(),
            ..Default::default()
        };
        assert!(!DianLiuCiJiTrait.grants_burst(&state, 0, &status));
    }

    #[test]
    fn adds_fixed_power_only_during_burst() {
        let mut state = create_test_battle_state();
        state.phase_context.burst_active_side = Some(0);
        assert_eq!(
            DianLiuCiJiTrait.get_fixed_power_modifier(&state, 0, &attack()),
            40
        );
        state.phase_context.burst_active_side = None;
        assert_eq!(
            DianLiuCiJiTrait.get_fixed_power_modifier(&state, 0, &attack()),
            0
        );
    }
}
