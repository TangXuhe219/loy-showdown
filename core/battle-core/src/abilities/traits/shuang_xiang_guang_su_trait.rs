use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;
/// 双向光速 — 在场时双方回合末效果额外触发1次。
pub struct ShuangXiangGuangSuTrait;
impl Trait for ShuangXiangGuangSuTrait {
    fn get_turn_end_trigger_count_modifier(&self, _state: &BattleState, _side_idx: usize) -> i32 { 1 }
}