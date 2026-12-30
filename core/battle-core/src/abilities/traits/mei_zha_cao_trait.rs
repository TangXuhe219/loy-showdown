use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 煤渣草 — 在场时灼烧衰减变为增长。
pub struct MeiZhaCaoTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub MeiZhaCaoTrait);
impl Trait for MeiZhaCaoTrait {
    crate::balance::bind_handler!();
    fn on_burn_tick(&self, _state: &BattleState, _side_idx: usize, current_stacks: i32, _default_decayed_stacks: i32) -> i32 { current_stacks * self.bound_rules().param_i32(485, 2) }
}
