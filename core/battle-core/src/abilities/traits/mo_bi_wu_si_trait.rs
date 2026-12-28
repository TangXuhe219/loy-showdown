use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 莫比乌斯 — 回合结束时若自己的能量为 0，则回复 10 能量（官方文本）。
pub struct MoBiWuSiTrait;

impl MoBiWuSiTrait {
    /// 触发回复量。
    pub const ENERGY_GAIN: i32 = 10;
}

impl Trait for MoBiWuSiTrait {
    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        if ctx.get_energy(side_idx) != 0 {
            return;
        }
        let before = ctx.get_energy(side_idx);
        ctx.gain_energy(side_idx, ctx.battle_rules().param_i32(557, Self::ENERGY_GAIN));
        let gained = ctx.get_energy(side_idx) - before;
        if gained > 0 {
            ctx.add_log(format!("    [莫比乌斯] 能量耗尽，回复 {} 能量", gained));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn gains_ten_when_energy_is_zero() {
        let mut state = create_test_battle_state();
        state.sides[0].current_pet_mut().energy = 0;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            MoBiWuSiTrait.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(state.sides[0].current_pet().energy, 10);
    }

    #[test]
    fn noop_when_energy_nonzero() {
        let mut state = create_test_battle_state();
        state.sides[0].current_pet_mut().energy = 1;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            MoBiWuSiTrait.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(state.sides[0].current_pet().energy, 1);
    }
}
