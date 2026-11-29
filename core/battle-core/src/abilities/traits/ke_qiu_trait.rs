use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;

/// 渴求 ?入场时获?50% 吸血?///
/// 通知型特性：引擎在入场时调用本钩子，由引擎根据特性名
/// ?[AbilityHooks] 中执行实?traitBuffs 写入逻辑?
pub struct KeQiuTrait;

impl KeQiuTrait {
    /// 每层"渴求"提供的吸血率（0.5 = 50%?
    pub const LIFE_STEAL_RATE_PER_STACK: f64 = 0.5;
}

impl Trait for KeQiuTrait {
    fn on_switch_in(&self, ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        ctx.add_trait_buff(side_idx, "渴求", 1);
}
}