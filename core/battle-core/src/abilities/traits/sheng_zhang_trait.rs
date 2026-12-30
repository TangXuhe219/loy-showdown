use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 生长 ?回合末无条件自身回复 12% 最大生?///
/// 通知型特性：引擎在回合末调用本钩子，由引擎根据特性名
/// ?[AbilityHooks] 中执行实际回复逻辑?///
/// 实际实现效果?/// - 触发时机：回合末?.5），无条件被动触?/// - 效果：回?maxHp × 12%
/// - 满血时不触发
pub struct ShengZhangTrait;

impl ShengZhangTrait {
    /// 回复比例?2% 最大生命?
    pub const HEAL_RATIO: f64 = 0.12;
}

impl Trait for ShengZhangTrait {
    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        if ctx.get_current_hp(side_idx) >= ctx.get_max_hp(side_idx) { return; }
        let heal = (ctx.get_max_hp(side_idx) as f64 * ctx.battle_rules().param_f64(213, Self::HEAL_RATIO)) as i32;
        if heal > 0 {
            ctx.heal(side_idx, heal);
        }
}
}
