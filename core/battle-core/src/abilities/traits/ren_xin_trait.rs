use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::status_effect::StatusType;

/// 仁心 — 敌方受到灼烧伤害时，自己回复等量生命。
///
/// 通知型：on_opponent_status_tick 监听敌方灼烧 tick 伤害。
pub struct RenXinTrait;

impl Trait for RenXinTrait {
    fn on_opponent_status_tick(&self, ctx: &mut dyn EffectContext, my_side_idx: usize, _opponent_side_idx: usize, status_type: StatusType, damage: i32) {
        if status_type != StatusType::Burn { return; }
        if damage <= 0 { return; }
        ctx.heal(my_side_idx, damage);
    }
}