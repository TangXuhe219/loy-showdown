use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 营养液泡：自身获得增益时，对该条目额外+2层。
///
/// 实际实现效果：
/// - 触发时机：on_stat_buff_gained（自身 buffs 正向变化时）
/// - 效果：对该 key 额外 +2 层（加法语义：N → N+2）
/// - 直接修改自身 buffs，不写入 traitBuffs
/// - 换人时由 clearDefaultBuffs 自动清空
pub struct YingYangYePaoTrait;

impl YingYangYePaoTrait {
    /// 每次获得增益时额外增加的层数。
    pub const EXTRA_LAYERS: i32 = 2;
}

impl Trait for YingYangYePaoTrait {
    fn on_stat_buff_gained(&self, ctx: &mut dyn EffectContext, side_idx: usize, key: &str, delta: i32) {
        if delta <= 0 { return; }
        ctx.apply_buff_delta(side_idx, key, ctx.battle_rules().param_i32(832, Self::EXTRA_LAYERS));
    }
}
