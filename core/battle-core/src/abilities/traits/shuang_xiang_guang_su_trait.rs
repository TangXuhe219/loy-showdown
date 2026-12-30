use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;
/// 双向光速 — 在场时双方回合末效果额外触发1次。
pub struct ShuangXiangGuangSuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShuangXiangGuangSuTrait);
impl Trait for ShuangXiangGuangSuTrait {
    crate::balance::bind_handler!();
    fn get_turn_end_trigger_count_modifier(&self, _state: &BattleState, _side_idx: usize) -> i32 { self.bound_rules().param_i32(681, 1) }
}
