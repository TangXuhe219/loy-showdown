use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 正位宝剑 — 仅可以使用1号位技能。
///
/// 纯查询型：isSkillSlotDisabled 禁用非1号位。
pub struct ZhengWeiBaoJianTrait;

impl Trait for ZhengWeiBaoJianTrait {
    /// 官方文本「仅可以使用1号位技能」→ 禁用 0 以外槽位（0-based）。
    fn is_skill_slot_disabled(&self, state: &BattleState, side_idx: usize, skill_index: i32) -> bool {
        let order = &state.sides[side_idx].current_pet().skill_slot_order;
        let skill_index = order.iter().position(|&idx| idx == skill_index).map_or(skill_index, |i| i as i32);
        skill_index != 0
    }
}