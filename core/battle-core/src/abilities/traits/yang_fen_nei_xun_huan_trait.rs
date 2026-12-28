//! 身份锚点（勿以拼音文件名猜特性名）：官方名「养分内循环」，种子库 trait_uid=d2f281b8129adb41。
use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 养分内循环 — 回合结束时回复 6 能量（官方文本）。
pub struct YangFenNeiXunHuanTrait;

impl YangFenNeiXunHuanTrait {
    /// 每回合末回复能量。
    pub const ENERGY_GAIN: i32 = 6;
}

impl Trait for YangFenNeiXunHuanTrait {
    fn on_turn_end(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let before = ctx.get_energy(side_idx);
        ctx.gain_energy(side_idx, ctx.battle_rules().param_i32(828, Self::ENERGY_GAIN));
        let gained = ctx.get_energy(side_idx) - before;
        if gained > 0 {
            ctx.add_log(format!("    [养分内循环] 回复 {} 能量", gained));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn gains_six_energy_at_turn_end() {
        let mut state = create_test_battle_state();
        state.sides[0].current_pet_mut().energy = 2;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            YangFenNeiXunHuanTrait.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(state.sides[0].current_pet().energy, 8);
    }

    #[test]
    fn capped_at_energy_cap() {
        let mut state = create_test_battle_state();
        state.sides[0].current_pet_mut().energy = 8;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            YangFenNeiXunHuanTrait.on_turn_end(&mut ctx, 0);
        }
        assert_eq!(state.sides[0].current_pet().energy, 10, "不超过能量上限");
    }
}
