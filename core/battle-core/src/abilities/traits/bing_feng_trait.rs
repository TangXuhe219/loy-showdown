use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::BattleState;
use crate::models::status_effect::StatusType;

/// 冰封 — 在场时敌方全技能能耗+1，回合开始时给对手附加 1 层冰冻。
///
/// 纯被动光环特性，无状态存储，不可被清除。
pub struct BingFengTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BingFengTrait);

impl BingFengTrait {
    /// 敌方全技能能耗增加量。
        const COST_INCREASE: i32 = 1;
}

impl Trait for BingFengTrait {
    crate::balance::bind_handler!();
    fn on_turn_start(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let opponent = ctx.opponent_index(side_idx);
        let amount = ctx.battle_rules().status_amount(crate::balance::StatusAmount::IceSeal);
        ctx.add_status(opponent, StatusType::Freeze, amount);
    }

    fn get_opponent_energy_cost_increase(&self, _state: &BattleState, _my_side_idx: usize) -> i32 {
        self.bound_rules().param_i32(471, Self::COST_INCREASE)
    }
}
