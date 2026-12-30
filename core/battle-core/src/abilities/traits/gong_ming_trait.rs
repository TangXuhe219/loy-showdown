use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 共鸣 — 携带的「虫鸣」技能威力 +20（固定值，官方文本）。
pub struct GongMingTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub GongMingTrait);

impl GongMingTrait {
    pub const POWER_BONUS: i32 = 20;
    pub const SKILL_NAME: &'static str = "虫鸣";
}

impl Trait for GongMingTrait {
    crate::balance::bind_handler!();
    fn get_fixed_power_modifier(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        if skill.name == Self::SKILL_NAME {
            self.bound_rules().param_i32(524, Self::POWER_BONUS)
        } else {
            0
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn skill(name: &str) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            category: "physical".to_string(),
            power: 40,
            ..Default::default()
        }
    }

    #[test]
    fn boosts_chong_ming_only() {
        let state = create_test_battle_state();
        assert_eq!(GongMingTrait.get_fixed_power_modifier(&state, 0, &skill("虫鸣")), 20);
        assert_eq!(GongMingTrait.get_fixed_power_modifier(&state, 0, &skill("撞击")), 0);
    }
}
