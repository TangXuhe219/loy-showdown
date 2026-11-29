use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 预警 — 回合开始时若敌方技能足够击败自己，速度+50（固定值）。
///
/// 通知型特性：引擎在回合开始时调用本钩子，由引擎根据特性名
/// 在 [AbilityHooks] 中执行实际速度加成逻辑。
pub struct YuJingTrait;

impl Trait for YuJingTrait {
    fn on_turn_start(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let predicted = ctx.get_predicted_max_incoming_damage(side_idx);
        if predicted >= ctx.get_current_hp(side_idx) {
            let current = ctx.get_trait_buff_stacks(side_idx, "预警");
            if current < 2 {
                ctx.add_trait_buff(side_idx, "预警", current + 1);
            }
        }
    }
}