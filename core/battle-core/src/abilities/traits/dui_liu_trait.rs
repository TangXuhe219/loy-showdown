use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;
/// 对流 — 能耗变化符号反转。
pub struct DuiLiuTrait;
impl Trait for DuiLiuTrait {
    fn get_energy_cost_change_multiplier(&self, _state: &BattleState, _side_idx: usize) -> f64 { -1.0 }
}