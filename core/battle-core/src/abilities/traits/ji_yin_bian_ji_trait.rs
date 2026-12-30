use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 基因编辑 — 自己携带技能的基础能耗，变为上回合双方使用的技能能耗之和。
///
/// 描述来源：seed.db `traits` 表（章脑丸/智辉章脑特性，Bwiki 实页核验 2026-09-15，ADR-042 批次 2）。
///
/// 实现口径（ADR-042 D6）：
/// - 数据源 = `last_turn_used_skill_energy_cost_sum`（ADR-042 基建：双方全类别
///   技能基础能耗总和，回合末轮转）；
/// - 经 `get_self_cost_increase` 通道实现「变为」：`增量 = 总和 - 本技能基础能耗`
///   （可为负 = 降耗；引擎能耗下限钳 0，与「变为 X」语义一致）；
/// - 首回合（`turn <= 1`）**不修改能耗**——「上回合」不存在，按无数据处理；
///   自回合 2 起，即使上回合双方均未出技能（总和 0）也照「变为 0」执行。
pub struct JiYinBianJiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub JiYinBianJiTrait);

impl Trait for JiYinBianJiTrait {
    crate::balance::bind_handler!();
    fn get_self_cost_increase(
        &self,
        state: &BattleState,
        _side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        if state.turn <= self.bound_rules().param_i32(523, 1) {
            return 0;
        }
        state.last_turn_used_skill_energy_cost_sum - skill.energy_cost
    }

    fn get_passive_bonus_label(
        &self,
        state: &BattleState,
        _side_idx: usize,
        _pet: &PetBattleState,
    ) -> Option<String> {
        if state.turn > self.bound_rules().param_i32(523, 1) {
            Some(format!(
                "能耗={}（上回合双方能耗之和）",
                state.last_turn_used_skill_energy_cost_sum
            ))
        } else {
            None
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_state::BattleSide;
    use crate::models::pet_battle_state::PetBattleState;

    fn make_state(turn: i32, last_sum: i32) -> BattleState {
        let make_pet = |name: &str| PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 100,
            current_hp: 100,
            ..Default::default()
        };
        let mut state = BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("章脑丸")],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet("敌方")],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        state.turn = turn;
        state.last_turn_used_skill_energy_cost_sum = last_sum;
        state
    }

    fn make_skill(cost: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            energy_cost: cost,
            ..Default::default()
        }
    }

    #[test]
    fn test_cost_becomes_last_turn_sum() {
        let state = make_state(2, 7);
        let t = JiYinBianJiTrait;
        // 技能基础能耗 5，上回合总和 7 → 增量 +2（生效能耗 7）
        assert_eq!(t.get_self_cost_increase(&state, 0, &make_skill(5)), 2);
        // 技能基础能耗 9，总和 7 → 增量 -2（生效能耗 7）
        assert_eq!(t.get_self_cost_increase(&state, 0, &make_skill(9)), -2);
        // 技能基础能耗 7 → 0（不变）
        assert_eq!(t.get_self_cost_increase(&state, 0, &make_skill(7)), 0);
    }

    #[test]
    fn test_first_turn_unchanged() {
        let state = make_state(1, 0);
        let t = JiYinBianJiTrait;
        assert_eq!(
            t.get_self_cost_increase(&state, 0, &make_skill(5)),
            0,
            "首回合无上回合历史，不改能耗"
        );
    }

    #[test]
    fn test_zero_sum_after_history_gives_free_skills() {
        let state = make_state(2, 0);
        let t = JiYinBianJiTrait;
        // 上回合双方都没放技能（总和 0）→ 本回合全部 0 能耗（按描述「变为之和」）
        assert_eq!(t.get_self_cost_increase(&state, 0, &make_skill(5)), -5);
    }
}
