use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::team_mark::MarkType;

/// 坠星 — 敌方每有 1 层星陨印记，自己的技能威力 +20%（官方文本）。
///
/// 走 `get_power_modifier`（实战伤害路径唯一消费的特性百分比通道；
/// `get_power_percent_delta` 目前只在预估路径被使用，勿用）。
pub struct ZhuiXingTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ZhuiXingTrait);

impl ZhuiXingTrait {
    /// 每层星陨的威力增量。
    pub const POWER_BONUS_PER_STACK: f64 = 0.20;
}

impl Trait for ZhuiXingTrait {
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
        let enemy_idx = state.opponent_index(side_idx);
        let stacks = state.sides[enemy_idx].stacks_of(MarkType::Meteor);
        self.bound_rules().param_f64(239, Self::POWER_BONUS_PER_STACK) * stacks.max(0) as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn scales_with_enemy_meteor_stacks() {
        let mut state = create_test_battle_state();
        state.sides[1].add_mark(MarkType::Meteor, 2);
        let skill = BattleSkillSpec {
            category: "physical".to_string(),
            power: 40,
            ..Default::default()
        };
        let delta = ZhuiXingTrait.get_power_modifier(&state, 0, &skill);
        assert!((delta - 0.4).abs() < 1e-9);
    }

    #[test]
    fn no_meteor_no_bonus() {
        let state = create_test_battle_state();
        let skill = BattleSkillSpec {
            category: "physical".to_string(),
            power: 40,
            ..Default::default()
        };
        assert_eq!(ZhuiXingTrait.get_power_modifier(&state, 0, &skill), 0.0);
    }
}
