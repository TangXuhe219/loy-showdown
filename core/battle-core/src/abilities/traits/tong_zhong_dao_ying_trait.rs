use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 瞳中倒影 — 自己或其他精灵离场时，自己与更换入场的精灵交换血量百分比（官方文本）。
pub struct TongZhongDaoYingTrait;

impl TongZhongDaoYingTrait {
    fn swap_with(ctx: &mut dyn EffectContext, side_a: usize, idx_a: usize, side_b: usize, idx_b: usize) {
        if side_a == side_b && idx_a == idx_b {
            return;
        }
        ctx.swap_hp_ratio(side_a, idx_a, side_b, idx_b);
        let name = ctx.get_pet_name(side_b, idx_b).unwrap_or_default();
        ctx.add_log(format!("    [瞳中倒影] 与换入精灵 {} 交换血量百分比", name));
    }
}

impl Trait for TongZhongDaoYingTrait {
    /// 自己离场：与换入己方的精灵交换。
    fn on_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        old_idx: usize,
        new_idx: usize,
    ) {
        Self::swap_with(ctx, side_idx, old_idx, side_idx, new_idx);
    }

    /// 敌方离场：与敌方换入的精灵交换。
    fn on_opponent_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        opponent_side_idx: usize,
        old_pet_idx: usize,
        new_pet_idx: usize,
    ) {
        let my_side = 1 - opponent_side_idx;
        let my_idx = ctx.get_current_pet_idx(my_side);
        let _ = old_pet_idx;
        Self::swap_with(ctx, my_side, my_idx, opponent_side_idx, new_pet_idx);
    }

    /// 己方场下精灵：同侧其他精灵离场时，与换入的精灵交换。
    fn on_ally_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        my_pet_idx: usize,
        _old_pet_idx: usize,
        new_pet_idx: usize,
    ) {
        Self::swap_with(ctx, my_side_idx, my_pet_idx, my_side_idx, new_pet_idx);
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn self_switch_swaps_hp_ratios() {
        let mut state = create_test_battle_state();
        let mut bench = state.sides[0].current_pet().clone();
        bench.instance_id = 99;
        bench.current_hp = 80;
        state.sides[0].pets.push(bench);
        state.sides[0].pets[0].current_hp = 40;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            TongZhongDaoYingTrait.on_switch_out(&mut ctx, 0, 0, 1);
        }
        assert_eq!(state.sides[0].pets[0].current_hp, 80);
        assert_eq!(state.sides[0].pets[1].current_hp, 40);
    }

    #[test]
    fn opponent_switch_swaps_with_my_current() {
        let mut state = create_test_battle_state();
        let mut enemy_bench = state.sides[1].current_pet().clone();
        enemy_bench.instance_id = 98;
        enemy_bench.current_hp = 80;
        state.sides[1].pets.push(enemy_bench);
        state.sides[0].pets[0].current_hp = 40;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            TongZhongDaoYingTrait.on_opponent_switch_out(&mut ctx, 1, 0, 1);
        }
        assert_eq!(state.sides[0].pets[0].current_hp, 80);
        assert_eq!(state.sides[1].pets[1].current_hp, 40);
    }
}
