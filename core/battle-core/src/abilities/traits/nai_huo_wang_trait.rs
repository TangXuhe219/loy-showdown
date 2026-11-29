use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::status_effect::StatusType;

/// 耐活王 — 敌方受到中毒效果伤害时，自己回复等量生命。
///
/// 通知型：on_opponent_status_tick 监听敌方中毒 tick 伤害。
pub struct NaiHuoWangTrait;

impl Trait for NaiHuoWangTrait {
    fn on_opponent_status_tick(&self, ctx: &mut dyn EffectContext, my_side_idx: usize, _opponent_side_idx: usize, status_type: StatusType, damage: i32) {
        if status_type != StatusType::Poison { return; }
        if damage <= 0 { return; }
        ctx.heal(my_side_idx, damage);
    }
}