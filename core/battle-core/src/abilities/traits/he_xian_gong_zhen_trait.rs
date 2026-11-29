use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;
use crate::models::team_mark::MarkType;

/// 和弦共振 — 双方场上每有 1 种不同的印记，自己获得魔攻 +50%（官方文本）。
pub struct HeXianGongZhenTrait;

impl HeXianGongZhenTrait {
    pub const MAGIC_ATTACK_BONUS_PER_MARK_TYPE: f64 = 0.5;

    /// 全部印记类型（用于统计「不同印记」种类）。
    const ALL_MARK_TYPES: [MarkType; 15] = [
        MarkType::Wet,
        MarkType::Dragon,
        MarkType::Charge,
        MarkType::Wind,
        MarkType::Electric,
        MarkType::Photo,
        MarkType::Attack,
        MarkType::Sprout,
        MarkType::Slow,
        MarkType::Spirit,
        MarkType::Meteor,
        MarkType::Poison,
        MarkType::Thorn,
        MarkType::ElectricInduction,
        MarkType::DarkSurge,
    ];
}

impl Trait for HeXianGongZhenTrait {
    fn get_conditional_stat_bonus_with_state(
        &self,
        state: &BattleState,
        _side_idx: usize,
        _pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        if stat != "magicAttack" {
            return 0.0;
        }
        let distinct = Self::ALL_MARK_TYPES
            .iter()
            .filter(|mark| {
                state.sides[0].stacks_of(**mark) > 0 || state.sides[1].stacks_of(**mark) > 0
            })
            .count();
        Self::MAGIC_ATTACK_BONUS_PER_MARK_TYPE * distinct as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn counts_distinct_mark_types_on_both_sides() {
        let mut state = create_test_battle_state();
        state.sides[0].add_mark(MarkType::Wet, 1);
        state.sides[1].add_mark(MarkType::Thorn, 2);
        // 双方同类型只算 1 种
        state.sides[1].add_mark(MarkType::Wet, 3);
        let pet = state.sides[0].current_pet().clone();
        let bonus = HeXianGongZhenTrait.get_conditional_stat_bonus_with_state(
            &state, 0, &pet, "magicAttack",
        );
        assert!((bonus - 1.0).abs() < 1e-9, "2 种印记 × 50% = +100%");
    }

    #[test]
    fn other_stat_no_bonus() {
        let state = create_test_battle_state();
        let pet = state.sides[0].current_pet().clone();
        assert_eq!(
            HeXianGongZhenTrait.get_conditional_stat_bonus_with_state(
                &state, 0, &pet, "physicalAttack"
            ),
            0.0
        );
    }
}
