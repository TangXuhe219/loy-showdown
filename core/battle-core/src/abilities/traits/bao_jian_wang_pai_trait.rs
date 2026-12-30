use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 宝剑王牌 — 仅可以使用1号和3号位技能。
///
/// 纯查询型：isSkillSlotDisabled 禁用非1号位和3号位。
pub struct BaoJianWangPaiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BaoJianWangPaiTrait);

impl Trait for BaoJianWangPaiTrait {
    crate::balance::bind_handler!();
    /// 官方文本「仅可使用1号和3号位技能」→ 禁用 0/2/4/5 号位（0-based）。
    fn is_skill_slot_disabled(&self, state: &BattleState, side_idx: usize, skill_index: i32) -> bool {
        let order = &state.sides[side_idx].current_pet().skill_slot_order;
        let skill_index = order.iter().position(|&idx| idx == skill_index).map_or(skill_index, |i| i as i32);
        !crate::balance::matches_slot(usize::try_from(skill_index).ok(), self.bound_rules().param_i32(877, 5))
    }
}
