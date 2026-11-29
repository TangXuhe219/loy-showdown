use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;
/// 守望星 — 星陨引爆时仅消耗一半层数。
pub struct ShouWangXingTrait;
impl Trait for ShouWangXingTrait {
    fn get_meteor_consumption_count(&self, _state: &BattleState, _attacker_idx: usize, _defender_idx: usize, meteor_stacks: i32) -> i32 { meteor_stacks / 2 }
}