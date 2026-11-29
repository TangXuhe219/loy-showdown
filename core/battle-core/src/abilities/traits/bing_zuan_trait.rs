use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 冰钻 — 敌方携带技能总能耗每有 1 点，自己攻击时威力 +10%（官方文本）。
///
/// 走 `get_power_modifier`（实战伤害路径唯一消费的特性百分比通道）。
pub struct BingZuanTrait;

impl BingZuanTrait {
    /// 每点敌方总能耗的威力增量。
    pub const POWER_BONUS_PER_COST: f64 = 0.10;
}

impl Trait for BingZuanTrait {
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
        let total_cost: i32 = state.sides[enemy_idx]
            .current_pet()
            .spec
            .skills
            .iter()
            .map(|s| s.energy_cost)
            .sum();
        Self::POWER_BONUS_PER_COST * total_cost.max(0) as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn attack_skill() -> BattleSkillSpec {
        BattleSkillSpec {
            category: "physical".to_string(),
            power: 40,
            ..Default::default()
        }
    }

    #[test]
    fn scales_with_enemy_total_cost() {
        let state = create_test_battle_state();
        // 测试精灵自带 1 个能耗 2 的技能 → +20%
        let delta = BingZuanTrait.get_power_modifier(&state, 0, &attack_skill());
        assert!((delta - 0.2).abs() < 1e-9);
    }

    #[test]
    fn non_attack_skill_no_bonus() {
        let state = create_test_battle_state();
        let skill = BattleSkillSpec {
            category: "status".to_string(),
            ..Default::default()
        };
        assert_eq!(BingZuanTrait.get_power_modifier(&state, 0, &skill), 0.0);
    }
}
