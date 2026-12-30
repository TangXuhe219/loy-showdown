use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 快充 — 离场时回复 10 能量（官方文本）。
///
/// `on_switch_out` 在新精灵成为 current 之前触发，`gain_energy` 作用于离场精灵。
pub struct KuaiChongTrait;

impl KuaiChongTrait {
    /// 离场回复量。
    pub const ENERGY_GAIN: i32 = 10;
}

impl Trait for KuaiChongTrait {
    fn on_switch_out(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _old_idx: usize,
        _new_idx: usize,
    ) {
        let before = ctx.get_energy(side_idx);
        ctx.gain_energy(side_idx, ctx.battle_rules().param_i32(540, Self::ENERGY_GAIN));
        let gained = ctx.get_energy(side_idx) - before;
        if gained > 0 {
            ctx.add_log(format!("    [快充] 离场回复 {} 能量", gained));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn gains_ten_on_switch_out() {
        let mut state = create_test_battle_state();
        state.sides[0].current_pet_mut().energy = 0;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            KuaiChongTrait.on_switch_out(&mut ctx, 0, 0, 0);
        }
        assert_eq!(state.sides[0].current_pet().energy, 10);
    }
}
