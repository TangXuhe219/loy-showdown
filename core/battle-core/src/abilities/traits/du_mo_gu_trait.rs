//! 身份锚点（勿以拼音文件名猜特性名）：官方名「毒蘑菇」，种子库 trait_uid=66f28c550406415b。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 毒蘑??回合末偷取敌方当前出战精?1 能量?///
/// 通知型特性：引擎在回合末调用本钩子，由引擎根据特性名
/// ?[AbilityHooks] 中执行实际能量转移逻辑?///
/// 实际实现效果?/// - 触发时机：回合末?.5），无条件被动触?/// - 效果：敌方当前出战精?-1 能量，持?+1 能量
/// - 阵亡约束：任意一方阵亡都不生?/// - 边界处理：敌方能量为 0 时无可偷取，自身也不获得
pub struct DuMoGuTrait;

impl DuMoGuTrait {
    /// 每回合偷取的能量?
    pub const ENERGY_STEAL: i32 = 1;
}

impl Trait for DuMoGuTrait {
    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let opponent = ctx.opponent_index(side_idx);
        let opp_before = ctx.get_energy(opponent);
        ctx.lose_energy(opponent, ctx.battle_rules().param_i32(505, Self::ENERGY_STEAL));
        let opp_after = ctx.get_energy(opponent);
        let stolen = opp_before - opp_after;
        if stolen > 0 {
            ctx.gain_energy(side_idx, stolen);
        }
}
}
