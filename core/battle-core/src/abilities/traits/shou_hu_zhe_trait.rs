use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;

/// 守护者 — 入场时己方其他精灵每有1层萌化，全技能能耗-1（入场快照）。
pub struct ShouHuZheTrait;

impl Trait for ShouHuZheTrait {
    fn on_switch_in(&self, ctx: &mut dyn EffectContext, side_idx: usize, pet_idx: usize, _entry_type: EntryType) {
        let total_moe = ctx.count_ally_moe_stacks(side_idx, pet_idx);
        if total_moe > 0 {
            ctx.set_trait_buff_by_pet_idx(side_idx, pet_idx, "守护者", total_moe);
        }
    }
}