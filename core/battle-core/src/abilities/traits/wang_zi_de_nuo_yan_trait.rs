use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 王子的诺言 — 每回合各 1 次：获得增益时，同时获得全技能能耗 -1；
/// 获得减益时，同时获得全技能能耗 +1（官方文本）。
///
/// 能耗变化写入 `trait_buffs["costReduction"]`（正数 = 降低能耗，
/// 负数 = 提高能耗），由引擎有效能耗聚合统一消费。
pub struct WangZiDeNuoYanTrait;

impl WangZiDeNuoYanTrait {
    pub const COST_KEY: &'static str = "costReduction";
    const GAIN_TURN_KEY: &'static str = "王子_增益回合";
    const LOSS_TURN_KEY: &'static str = "王子_减益回合";
}

impl Trait for WangZiDeNuoYanTrait {
    fn on_stat_buff_gained(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _key: &str,
        delta: i32,
    ) {
        if delta <= 0 {
            return;
        }
        let turn = ctx.get_turn();
        if ctx.get_trait_buff_stacks(side_idx, Self::GAIN_TURN_KEY) == turn {
            return;
        }
        ctx.add_trait_buff(side_idx, Self::GAIN_TURN_KEY, turn);
        let current = ctx.get_trait_buff_stacks(side_idx, Self::COST_KEY);
        ctx.add_trait_buff(side_idx, Self::COST_KEY, current + ctx.battle_rules().param_i32(709, 1));
        ctx.add_log(format!("    [王子的诺言] 获得增益 → 全技能能耗 -{v0}",
                v0 = ctx.battle_rules().param_i32(709, 1)));
    }

    fn on_stat_buff_lost(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _key: &str,
        lost: i32,
    ) {
        if lost <= 0 {
            return;
        }
        let turn = ctx.get_turn();
        if ctx.get_trait_buff_stacks(side_idx, Self::LOSS_TURN_KEY) == turn {
            return;
        }
        ctx.add_trait_buff(side_idx, Self::LOSS_TURN_KEY, turn);
        let current = ctx.get_trait_buff_stacks(side_idx, Self::COST_KEY);
        ctx.add_trait_buff(side_idx, Self::COST_KEY, current - ctx.battle_rules().param_i32(562, 1));
        ctx.add_log(format!("    [王子的诺言] 获得减益 → 全技能能耗 +{v0}",
                v0 = ctx.battle_rules().param_i32(562, 1)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn cost_reduction(state: &crate::models::battle_state::BattleState) -> i32 {
        state.sides[0]
            .current_pet()
            .trait_buffs
            .get(WangZiDeNuoYanTrait::COST_KEY)
            .copied()
            .unwrap_or(0)
    }

    #[test]
    fn gain_once_per_turn() {
        let mut state = create_test_battle_state();
        state.turn = 1;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            WangZiDeNuoYanTrait.on_stat_buff_gained(&mut ctx, 0, "Attack", 1);
            WangZiDeNuoYanTrait.on_stat_buff_gained(&mut ctx, 0, "Defense", 1);
        }
        assert_eq!(cost_reduction(&state), 1);
        state.turn = 2;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            WangZiDeNuoYanTrait.on_stat_buff_gained(&mut ctx, 0, "Attack", 1);
        }
        assert_eq!(cost_reduction(&state), 2);
    }

    #[test]
    fn loss_once_per_turn_increases_cost() {
        let mut state = create_test_battle_state();
        state.turn = 1;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            WangZiDeNuoYanTrait.on_stat_buff_lost(&mut ctx, 0, "Attack", 1);
            WangZiDeNuoYanTrait.on_stat_buff_lost(&mut ctx, 0, "Defense", 1);
        }
        assert_eq!(cost_reduction(&state), -1, "同回合只 +1 一次");
    }
}
