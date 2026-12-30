use crate::abilities::r#trait::Trait;

/// 慢热型 — 初始能量为0，入场前己方精灵每成功应对1次，回复5能量。
pub struct ManReXingTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ManReXingTrait);

impl Trait for ManReXingTrait {
    crate::balance::bind_handler!();
    fn on_ally_counter_success(&self, ctx: &mut dyn crate::engine::effect_context::EffectContext, side: usize, slot: usize) {
        if !ctx.has_pet_ever_entered(side, slot) {
            ctx.gain_energy_by_pet_idx(side, slot, self.bound_rules().param_i32(654, 5));
        }
    }

    fn initial_energy(&self) -> i32 {
        0
    }
}
