use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 涂鸦 — 使用非本系技能时威力 +50%（官方文本）。
///
/// 走 `get_power_modifier`（实战伤害路径唯一消费的特性百分比通道）。
pub struct TuYaTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub TuYaTrait);

impl TuYaTrait {
    pub const POWER_BONUS: f64 = 0.5;
}

impl Trait for TuYaTrait {
    crate::balance::bind_handler!();
    fn get_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        if !skill.is_attack() {
            return 0.0;
        }
        let pet = state.sides[side_idx].current_pet();
        if pet.spec.types.iter().any(|t| t == &skill.r#type) {
            0.0
        } else {
            self.bound_rules().param_f64(223, Self::POWER_BONUS)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn skill(element: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            category: "physical".to_string(),
            power: 40,
            r#type: element.to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn non_stab_gets_bonus() {
        let state = create_test_battle_state(); // 本系 normal
        assert_eq!(TuYaTrait.get_power_modifier(&state, 0, &skill("water")), 0.5);
    }

    #[test]
    fn stab_gets_no_bonus() {
        let state = create_test_battle_state();
        assert_eq!(TuYaTrait.get_power_modifier(&state, 0, &skill("normal")), 0.0);
    }
}
