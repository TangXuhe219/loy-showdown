use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 嫉妒 — 蓄力状态下可以使用任一携带技能。
///
/// 查询型特性：引擎在蓄力状态时查询本钩子。
pub struct JiDuTrait;

impl Trait for JiDuTrait {
    fn can_use_any_skill_while_charging(&self, _state: &BattleState, _side_idx: usize) -> bool {
        true
    }
}