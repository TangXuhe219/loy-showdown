use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 友谊之果 — 回合结束时，双方队伍中的所有精灵回复 1 能量（官方文本）。
pub struct YouYiZhiGuoTrait;

impl YouYiZhiGuoTrait {
    pub const ENERGY_GAIN: i32 = 1;
}

impl Trait for YouYiZhiGuoTrait {
    fn on_turn_end(&self, ctx: &mut dyn EffectContext, _side_idx: usize) {
        for side in 0..2 {
            let count = ctx.get_side_pet_count(side);
            for pet_idx in 0..count {
                if ctx.get_current_hp_by_pet_idx(side, pet_idx) > 0 {
                    ctx.gain_energy_by_pet_idx(side, pet_idx, ctx.battle_rules().param_i32(833, Self::ENERGY_GAIN));
                }
            }
        }
        ctx.add_log(format!("    [友谊之果] 双方队伍所有精灵回复 {v0} 能量",
                v0 = ctx.battle_rules().param_i32(833, Self::ENERGY_GAIN)));
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn grants_energy_to_all_pets_both_sides() {
        let mut state = create_test_battle_state();
        state.sides[0].current_pet_mut().energy = 5;
        state.sides[1].current_pet_mut().energy = 5;
        let mut bench = state.sides[0].current_pet().clone();
        bench.instance_id = 99;
        bench.energy = 5;
        state.sides[0].pets.push(bench);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            YouYiZhiGuoTrait.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(state.sides[0].pets[0].energy, 6);
        assert_eq!(state.sides[0].pets[1].energy, 6);
        assert_eq!(state.sides[1].pets[0].energy, 6);
    }
}
