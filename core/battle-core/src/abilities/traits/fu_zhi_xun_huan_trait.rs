use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;

/// 腐植循环 — 每回复 1 能量，同时回复 5% 最大生命（官方文本）。
pub struct FuZhiXunHuanTrait;

impl FuZhiXunHuanTrait {
    /// 每点能量的回血比例。
    pub const HEAL_RATIO_PER_ENERGY: f64 = 0.05;
}

impl Trait for FuZhiXunHuanTrait {
    fn on_energy_gained(&self, ctx: &mut dyn EffectContext, side_idx: usize, amount: i32) {
        if amount <= 0 {
            return;
        }
        let heal = (ctx.get_max_hp(side_idx) as f64
            * ctx.battle_rules().param_f64(148, Self::HEAL_RATIO_PER_ENERGY)
            * amount as f64)
            .floor() as i32;
        if heal <= 0 {
            return;
        }
        let before = ctx.get_current_hp(side_idx);
        ctx.heal(side_idx, heal);
        let healed = ctx.get_current_hp(side_idx) - before;
        if healed > 0 {
            ctx.add_log(format!(
                "    [腐植循环] 回复 {} 能量 → 回复 {} HP",
                amount, healed
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn heals_five_percent_per_energy() {
        let mut state = create_test_battle_state();
        state.sides[0].current_pet_mut().current_hp = 50;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            FuZhiXunHuanTrait.on_energy_gained(&mut ctx, 0, 2);
        }
        assert_eq!(state.sides[0].current_pet().current_hp, 60, "2 能量 × 5% = 10 HP");
    }

    #[test]
    fn noop_when_amount_zero() {
        let mut state = create_test_battle_state();
        state.sides[0].current_pet_mut().current_hp = 50;
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            FuZhiXunHuanTrait.on_energy_gained(&mut ctx, 0, 0);
        }
        assert_eq!(state.sides[0].current_pet().current_hp, 50);
    }
}
