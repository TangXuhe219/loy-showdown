//! 身份锚点（勿以拼音文件名猜特性名）：官方名「石天平」，种子库 trait_uid=40a70d11f104dcf6。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// Compare the costs of both resolved actions, never the opponent's remaining energy.
pub struct ShiTianPingTrait;
impl Trait for ShiTianPingTrait {
    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side: usize) {
        let enemy = ctx.opponent_index(side);
        if let (Some(a), Some(b)) = (ctx.resolved_action_cost(side), ctx.resolved_action_cost(enemy)) {
            if a > b { ctx.lose_energy(enemy, a - b); }
        }
    }
}
