use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 系统发育 — 获得能量或生命时，会将等量的能量或生命随机分配给场下的精灵（官方文本）。
pub struct XiTongFaYuTrait;

impl XiTongFaYuTrait {
    fn bench_indices(ctx: &dyn EffectContext, side_idx: usize) -> Vec<usize> {
        ctx.get_backup_pets_info(side_idx)
            .into_iter()
            .filter(|(_, _, fainted)| !*fainted)
            .map(|(idx, _, _)| idx)
            .collect()
    }
}

impl Trait for XiTongFaYuTrait {
    fn on_energy_gained(&self, ctx: &mut dyn EffectContext, side_idx: usize, amount: i32) {
        if amount <= 0 {
            return;
        }
        let bench = Self::bench_indices(ctx, side_idx);
        if bench.is_empty() {
            return;
        }
        let mut distributed = 0;
        for i in 0..amount.min(999) {
            let pick = ctx.pseudo_seed(0x58F0_0001 ^ i as u64) as usize % bench.len();
            ctx.gain_energy_by_pet_idx(side_idx, bench[pick], 1);
            distributed += 1;
        }
        if distributed > 0 {
            ctx.add_log(format!(
                "    [系统发育] {} 点能量随机分配给场下精灵",
                distributed
            ));
        }
    }

    fn on_healed(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _requested: i32,
        actual: i32,
    ) {
        if actual <= 0 {
            return;
        }
        let bench = Self::bench_indices(ctx, side_idx);
        if bench.is_empty() {
            return;
        }
        let mut distributed = 0;
        for i in 0..actual.min(999) {
            let pick = ctx.pseudo_seed(0x58F0_0002 ^ i as u64) as usize % bench.len();
            if ctx.heal_by_pet_idx(side_idx, bench[pick], 1) > 0 {
                distributed += 1;
            }
        }
        if distributed > 0 {
            ctx.add_log(format!(
                "    [系统发育] {} 点生命随机分配给场下精灵",
                distributed
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn with_bench() -> crate::models::battle_state::BattleState {
        let mut state = create_test_battle_state();
        let mut bench = state.sides[0].current_pet().clone();
        bench.instance_id = 99;
        bench.energy = 0;
        bench.current_hp = 50;
        state.sides[0].pets.push(bench);
        state
    }

    #[test]
    fn distributes_gained_energy_to_bench() {
        let mut state = with_bench();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            XiTongFaYuTrait.on_energy_gained(&mut ctx, 0, 2);
        }
        assert_eq!(state.sides[0].pets[1].energy, 2);
    }

    #[test]
    fn distributes_gained_hp_to_bench() {
        let mut state = with_bench();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            XiTongFaYuTrait.on_healed(&mut ctx, 0, 2, 2);
        }
        assert_eq!(state.sides[0].pets[1].current_hp, 52);
    }
}
