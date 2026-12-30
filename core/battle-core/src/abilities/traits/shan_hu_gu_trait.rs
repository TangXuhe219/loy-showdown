use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 珊瑚骨 — 敌方主动换人离场时，自己获得全技能能耗-3（累积，换人清除）。
pub struct ShanHuGuTrait;

impl Trait for ShanHuGuTrait {
    fn on_opponent_switch_out(&self, ctx: &mut dyn EffectContext, _opponent_side_idx: usize, _old_pet_idx: usize, _new_pet_idx: usize) {
        let my_side_idx = 1 - _opponent_side_idx;
        let current = ctx.get_trait_buff_stacks(my_side_idx, "珊瑚骨");
        ctx.add_trait_buff(my_side_idx, "珊瑚骨", current + ctx.battle_rules().param_i32(673, 1));
    }
}
