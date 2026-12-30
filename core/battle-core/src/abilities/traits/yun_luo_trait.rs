use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;
/// 陨落 — 在场时双方回合末效果不触发。
pub struct YunLuoTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub YunLuoTrait);
impl Trait for YunLuoTrait {
    crate::balance::bind_handler!();
    fn get_turn_end_trigger_count_modifier(&self, _state: &BattleState, _side_idx: usize) -> i32 { -self.bound_rules().param_i32(736, 1) }
}
