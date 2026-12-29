use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 冰钻 — 敌方携带技能总能耗每有 1 点，自己攻击时威力 +10%（官方文本）。
///
/// 走 `get_power_modifier`（实战伤害路径唯一消费的特性百分比通道）。
pub struct BingZuanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BingZuanTrait);

impl BingZuanTrait {
    /// 每点敌方总能耗的威力增量。
    pub const POWER_BONUS_PER_COST: f64 = 0.10;
}

impl Trait for BingZuanTrait {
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
        // 协议标记 20340060「冰钻」层数 = 敌方携带技能当前总能耗（已含能耗减免，
        // 363495 T3 从原始14降到7 → 威力+70% 对应观测542）；有标记优先用协议权威值。
        if let Some(&protocol_cost) = state.sides[enemy_idx]
            .current_pet()
            .trait_buffs
            .get("冰钻")
        {
            if protocol_cost > 0 {
                return Self::POWER_BONUS_PER_COST * protocol_cost as f64;
            }
        }
        // 「携带技能」= 实际装备的战斗技（排除特性伪技/聚能，以及回放面额外补入的
        // 应对变体副本）；回放 spec.skills 含 7~8 项会虚增总能耗：
        // 389142 T2 敌方 4 技 10 → 13（多算 3）、T12 4 技 13 → 19（多算 6），
        // 观测暴风雪威力分别只吃 +100% / +130%。
        let total_cost: i32 = state.sides[enemy_idx]
            .current_pet()
            .carried_skills()
            .into_iter()
            .filter(BattleSkillSpec::is_carried_combat_skill)
            .take(4)
            .map(|s| s.energy_cost.max(0))
            .sum();
        self.bound_rules().param_f64(129, Self::POWER_BONUS_PER_COST) * total_cost.max(0) as f64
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
        let mut state = create_test_battle_state();
        // 测试夹具 id skill_0 会被「特性伪技过滤」排除，改成真实战斗技能 id。
        state.sides[1].current_pet_mut().spec.skills[0].id = "skill_7000001".into();
        // 敌方携带 1 个能耗 2 的战斗技能 → +20%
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
