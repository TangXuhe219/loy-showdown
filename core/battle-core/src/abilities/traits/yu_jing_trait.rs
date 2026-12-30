use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 预警 — 回合开始时若敌方技能足够击败自己，速度+50（固定值）。
///
/// 通知型特性：引擎在回合开始时调用本钩子，由引擎根据特性名
/// 在 [AbilityHooks] 中执行实际速度加成逻辑。
pub struct YuJingTrait;

impl Trait for YuJingTrait {
    fn on_turn_start(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        if ctx.would_incoming_damage_defeat(side_idx) {
            let current = ctx.get_trait_buff_stacks(side_idx, "预警");
            if current < ctx.battle_rules().param_i32(733, 2) {
                ctx.add_trait_buff(side_idx, "预警", current + ctx.battle_rules().param_i32(734, 1));
            }
        } else {
            // ADR-571 D32：条件不满足的回合不得保留速度 +50（257586 T11/T12
            // 黑猫 HP 174/285 > 敌方地刺 111，实际速度 170 慢于 404 的 187；
            // 协议 buff 21300010 仅触发标记，速度由本钩子逐回合按条件重挂）。
            ctx.remove_trait_buff(side_idx, "预警");
        }
    }
}
