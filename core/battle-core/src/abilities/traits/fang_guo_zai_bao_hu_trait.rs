use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 防过载保护 — 每次行动后脱离。
pub struct FangGuoZaiBaoHuTrait;

impl Trait for FangGuoZaiBaoHuTrait {
    fn should_force_switch_after_action(&self, _state: &BattleState, _side_idx: usize) -> bool {
        true
    }
}