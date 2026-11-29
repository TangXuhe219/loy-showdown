use crate::abilities::r#trait::Trait;
use crate::abilities::rule_capability::RuleCapability;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::status_effect::StatusType;
use crate::models::team_mark::MarkType;

/// 侵蚀 — 敌方每有 1 层中毒效果，自己获得连击数 +1。
///
/// 官方文本（种子库 `traits` 200204）为唯一语义真源（CORR-BATTLE-003）。
/// 2026-10-23 用户裁定：
/// - 「中毒效果」= 敌方**中毒状态层数 + 中毒印记层数**（两者都计入）；
/// - 连击加成仅对连击技能生效（与咔咔冲刺/自由飘/乘风连击同口径），
///   非连击技能保持技能自身基础段数，不得把单段技能变成多段；
/// - 必须保留技能基础段数（旧实现恒返 0 会把 3 连击压成 1 击）。
pub struct QinShiTrait;

impl Trait for QinShiTrait {
    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        vec![RuleCapability::HitCountFromStatus {
            status: "poison".to_string(),
            combo_only: true,
        }]
    }

    fn get_hit_count(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        let base = skill.max_hits.unwrap_or(1).max(1);
        if !skill.is_combo {
            return base;
        }
        let enemy_idx = state.opponent_index(side_idx);
        let poison_layers = state.sides[enemy_idx]
            .current_pet()
            .status_stacks(StatusType::Poison)
            + state.sides[enemy_idx].stacks_of(MarkType::Poison);
        base + poison_layers.max(0)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::BattlePetSpec;
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    fn make_pet(name: &str) -> PetBattleState {
        PetBattleState {
            spec: BattlePetSpec {
                id: name.to_string(),
                name: name.to_string(),
                ..Default::default()
            },
            instance_id: 1,
            max_hp: 100,
            current_hp: 100,
            ..Default::default()
        }
    }

    fn make_state() -> BattleState {
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("厉毒修萝")],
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
        }
    }

    fn combo_skill(max_hits: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            name: "连击".to_string(),
            is_combo: true,
            max_hits: Some(max_hits),
            ..Default::default()
        }
    }

    #[test]
    fn counts_poison_status_and_poison_mark() {
        let mut state = make_state();
        state.sides[1].current_pet_mut().add_status(StatusType::Poison, 2);
        state.sides[1].add_mark(MarkType::Poison, 3);
        let hits = QinShiTrait.get_hit_count(&state, 0, &combo_skill(3));
        assert_eq!(hits, 8, "基础 3 段 + 中毒 2 层 + 印记 3 层 = 8");
    }

    #[test]
    fn keeps_base_hit_count_without_poison() {
        let state = make_state();
        let hits = QinShiTrait.get_hit_count(&state, 0, &combo_skill(4));
        assert_eq!(hits, 4, "无中毒时不得吞掉技能基础连击数");
    }

    #[test]
    fn non_combo_skill_is_unchanged() {
        let mut state = make_state();
        state.sides[1].current_pet_mut().add_status(StatusType::Poison, 5);
        state.sides[1].add_mark(MarkType::Poison, 2);
        let skill = BattleSkillSpec {
            name: "单段".to_string(),
            is_combo: false,
            max_hits: None,
            ..Default::default()
        };
        let hits = QinShiTrait.get_hit_count(&state, 0, &skill);
        assert_eq!(hits, 1, "非连击技能不加段数，保持 1 段");
    }

    #[test]
    fn mark_only_also_counts() {
        let mut state = make_state();
        state.sides[1].add_mark(MarkType::Poison, 4);
        let hits = QinShiTrait.get_hit_count(&state, 0, &combo_skill(2));
        assert_eq!(hits, 6, "仅印记时也计入：基础 2 + 印记 4");
    }
}
