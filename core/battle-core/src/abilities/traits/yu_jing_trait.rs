use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 预警只在威胁成立时增加层数，威胁消失时不重复触发，离场由换人流程清理。
pub struct YuJingTrait;

impl Trait for YuJingTrait {
    fn on_turn_start(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        if ctx.would_incoming_damage_defeat(side_idx) {
            let current = ctx.get_trait_buff_stacks(side_idx, "预警");
            let increment = ctx.battle_rules().param_i32(734, 1);
            ctx.add_trait_buff(side_idx, "预警", current.saturating_add(increment));
        }
    }
}
