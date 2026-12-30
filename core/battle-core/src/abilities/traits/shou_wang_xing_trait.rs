use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;
/// 守望星 — 星陨引爆时仅消耗一半层数。
pub struct ShouWangXingTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShouWangXingTrait);
impl Trait for ShouWangXingTrait {
    crate::balance::bind_handler!();
    fn get_meteor_consumption_count(&self, _state: &BattleState, _attacker_idx: usize, _defender_idx: usize, meteor_stacks: i32) -> i32 { meteor_stacks / self.bound_rules().param_i32(679, 2) }
}
