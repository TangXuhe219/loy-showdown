use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;
/// 对流 — 能耗变化符号反转。
pub struct DuiLiuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DuiLiuTrait);
impl Trait for DuiLiuTrait {
    crate::balance::bind_handler!();
    fn get_energy_cost_change_multiplier(&self, _state: &BattleState, _side_idx: usize) -> f64 { -self.bound_rules().param_f64(171, 1.0) }
}
