use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 正位宝剑 — 仅可以使用1号位技能。
///
/// 纯查询型：isSkillSlotDisabled 禁用非1号位。
pub struct ZhengWeiBaoJianTrait;

impl Trait for ZhengWeiBaoJianTrait {
    /// 官方文本「仅可以使用1号位技能」→ 禁用 0 以外槽位（0-based）。
    fn is_skill_slot_disabled(&self, _state: &BattleState, _side_idx: usize, skill_index: i32) -> bool {
        skill_index != 0
    }
}