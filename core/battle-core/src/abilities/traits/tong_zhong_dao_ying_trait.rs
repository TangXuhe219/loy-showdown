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

    // 注（ADR-571 续修）：官方文本「自己或其他精灵离场时」= 己方侧离场（自己或
    // 己方其他精灵），不响应敌方换人。旧实现额外挂了 on_opponent_switch_out，
    // 317345 T17 敌方风隐强制脱离时把满血邪眼巨魔与 24/467 的食尘短绒换血
    // （邪眼→21HP），T18 再与满血巨噬换血使巨噬仅 25HP 被虫击打死 → 误触发
    // 落雷+40 与后续 T24 伤害偏低；123387/577157 亦只在己方换人时触发。
    /// 己方场下精灵：同侧其他精灵离场时不换血。
    ///
    /// ADR-571 续修实证（577157 T12/T15）：持有者在场下时，队友离场换入新精灵
    /// 不会触发换血——T12 烈火战神入场前 HP308/420 未变（若换血会变 176），
    /// T15 pet1_3 离场前后保持 398/398（若换血会变 291）。旧实现按「任意位置」
    /// 触发，导致烈火战神被误杀多扣生命格、整局提前结束。仅保留 on_switch_out
    /// （持有者自己离场）与官方文本「自己离场时与换入精灵交换」的实证路径。
    fn on_ally_switch_out(
        &self,
        _ctx: &mut dyn EffectContext,
        _my_side_idx: usize,
        _my_pet_idx: usize,
        _old_pet_idx: usize,
        _new_pet_idx: usize,
    ) {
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
    fn opponent_switch_does_not_swap() {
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
        assert_eq!(state.sides[0].pets[0].current_hp, 40, "敌方离场不换血");
        assert_eq!(state.sides[1].pets[1].current_hp, 80, "敌方离场不换血");
    }

    #[test]
    fn ally_switch_does_not_swap_bench_holder() {
        // ADR-571 D33（577157 T12/T15 实证）：持有者在场下时，队友离场换入新宠
        // 不触发换血（旧 on_ally_switch_out 实现会误换并导致烈火战神提前阵亡）。
        let mut state = create_test_battle_state();
        let old_active = state.sides[0].current_pet().clone();
        let mut bench_holder = old_active.clone();
        bench_holder.instance_id = 99;
        bench_holder.current_hp = 100;
        let mut newcomer = old_active.clone();
        newcomer.instance_id = 100;
        newcomer.current_hp = 200;
        state.sides[0].pets = vec![old_active, bench_holder, newcomer];
        state.sides[0].current_idx = 0;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            TongZhongDaoYingTrait.on_ally_switch_out(&mut ctx, 0, 1, 0, 2);
        }
        assert_eq!(state.sides[0].pets[1].current_hp, 100, "场下持有者不换血");
        assert_eq!(state.sides[0].pets[2].current_hp, 200, "换入精灵保持原 HP");
    }
}
