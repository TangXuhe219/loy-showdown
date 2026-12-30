use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::BattleState;

/// 复方汤剂 — 场上持有此特性时，场上所有中毒每回合多 tick 1 次，回合末回复 10% HP。
///
/// 纯被动光环特性，无状态存储，不可被清除。
pub struct FuFangTangJiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub FuFangTangJiTrait);

impl FuFangTangJiTrait {
    /// 额外中毒 tick 次数。
        const EXTRA_TICK_COUNT: i32 = 1;
    /// 回复比例 10% 最大生命值。
        const HEAL_RATIO: f64 = 0.10;
}

impl Trait for FuFangTangJiTrait {
    crate::balance::bind_handler!();
    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        if ctx.get_current_hp(side_idx) < ctx.get_max_hp(side_idx) {
            let heal = (ctx.get_max_hp(side_idx) as f64 * ctx.battle_rules().param_f64(147, Self::HEAL_RATIO)) as i32;
            ctx.heal(side_idx, heal);
        }
    }

    fn get_poison_tick_extra_count(&self, _state: &BattleState, _ticked_side_idx: usize) -> i32 {
        self.bound_rules().param_i32(519, Self::EXTRA_TICK_COUNT)
    }
}
