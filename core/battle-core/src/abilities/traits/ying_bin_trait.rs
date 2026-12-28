use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 迎宾 — 自己或其他精灵离场时，更换入场的精灵获得萌化（官方文本）。
pub struct YingBinTrait;

impl YingBinTrait {
    const MOE_STACKS: i32 = 1;
}

impl Trait for YingBinTrait {
    fn on_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        old_idx: usize,
        new_idx: usize,
    ) {
        if old_idx == new_idx {
            return;
        }
        ctx.add_moe_stacks_by_pet_idx(side_idx, new_idx, ctx.battle_rules().param_i32(831, Self::MOE_STACKS));
        ctx.add_log(format!("    [迎宾] 换入精灵获得 {v0} 层萌化",
                v0 = ctx.battle_rules().param_i32(831, Self::MOE_STACKS)));
    }

    fn on_opponent_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        opponent_side_idx: usize,
        old_pet_idx: usize,
        new_pet_idx: usize,
    ) {
        if old_pet_idx == new_pet_idx {
            return;
        }
        ctx.add_moe_stacks_by_pet_idx(opponent_side_idx, new_pet_idx, ctx.battle_rules().param_i32(831, Self::MOE_STACKS));
        ctx.add_log(format!("    [迎宾] 敌方换入精灵获得 {v0} 层萌化",
                v0 = ctx.battle_rules().param_i32(831, Self::MOE_STACKS)));
    }

    fn on_ally_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        my_pet_idx: usize,
        _old_pet_idx: usize,
        new_pet_idx: usize,
    ) {
        if my_pet_idx == new_pet_idx {
            return;
        }
        ctx.add_moe_stacks_by_pet_idx(my_side_idx, new_pet_idx, ctx.battle_rules().param_i32(831, Self::MOE_STACKS));
        ctx.add_log(format!("    [迎宾] 己方换入精灵获得 {v0} 层萌化",
                v0 = ctx.battle_rules().param_i32(831, Self::MOE_STACKS)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn incoming_pet_gains_one_moe() {
        let mut state = create_test_battle_state();
        let mut bench = state.sides[0].current_pet().clone();
        bench.instance_id = 99;
        bench.spec.trait_name = Some("无忧无虑".to_string()); // 放开 moe_cap 以验证通道
        state.sides[0].pets.push(bench);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            YingBinTrait.on_switch_out(&mut ctx, 0, 0, 1);
        }
        assert_eq!(state.sides[0].pets[1].moe_stacks, 1);
    }
}
