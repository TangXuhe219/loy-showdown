use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::status_effect::StatusType;

/// 下黑手：敌方换出精灵时（除阵亡外），新上场的精灵获得 5 层中毒。
///
/// 实际实现效果：
/// - 触发时机：on_opponent_switch_out_after_clear（敌方换出且状态清除后）
/// - 不触发场景：阵亡换入（processFaints 路径不走此钩子）
/// - 效果：敌方新上场精灵获得 5 层中毒
/// - 时序：clearDebuffs 先执行 → 本钩子挂毒 → 中毒不会被误清
pub struct XiaHeiShouTrait;

impl XiaHeiShouTrait {
    /// 施加的中毒层数。
    pub const POISON_STACKS: i32 = 5;
}

impl Trait for XiaHeiShouTrait {
    fn on_opponent_switch_out_after_clear(&self, ctx: &mut dyn EffectContext,
        opponent_side_idx: usize,
        _old_pet_idx: usize,
        _new_pet_idx: usize,
    ) {
        // 给敌方新上场精灵挂 5 层中毒
        // add_status 内部会处理属性免疫（毒系免疫中毒）和特性免疫
        ctx.add_status(opponent_side_idx, StatusType::Poison, ctx.battle_rules().param_i32(824, Self::POISON_STACKS));
    }
}
