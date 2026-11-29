use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 警惕 — 回合结束时，若自己能量为0则脱离。
pub struct JingTiTrait;

impl Trait for JingTiTrait {
    fn should_force_switch_at_turn_end(&self, state: &BattleState, side_idx: usize) -> bool {
        state.sides[side_idx].current_pet().energy == 0
    }
}