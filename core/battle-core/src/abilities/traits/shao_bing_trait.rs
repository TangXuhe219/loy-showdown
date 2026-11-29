use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::BattleState;

/// 哨兵 — 回合开始时若敌方技能足够击败自己，速度+50，行动后脱离。
///
/// 查询型特性：引擎在行动后查询是否脱离战场。
pub struct ShaoBingTrait;

impl Trait for ShaoBingTrait {
    fn on_turn_start(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let predicted = ctx.get_predicted_max_incoming_damage(side_idx);
        if predicted >= ctx.get_current_hp(side_idx) {
            ctx.add_trait_buff(side_idx, "哨兵", 1);
        }
    }

    fn should_force_switch_after_action(&self, state: &BattleState, side_idx: usize) -> bool {
        state.sides[side_idx].current_pet().trait_buffs.contains_key("哨兵")
    }

    fn should_new_pet_skip_to_end_after_action(&self, _state: &BattleState, _side_idx: usize) -> bool {
        false
    }
}