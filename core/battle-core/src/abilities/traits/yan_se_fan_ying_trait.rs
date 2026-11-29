use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 焰色反应 — 灼烧衰减部分转化为等层数中毒。
pub struct YanSeFanYingTrait;
impl Trait for YanSeFanYingTrait {
    fn on_burn_tick(&self, _state: &BattleState, _side_idx: usize, _current_stacks: i32, default_decayed_stacks: i32) -> i32 { default_decayed_stacks }
}