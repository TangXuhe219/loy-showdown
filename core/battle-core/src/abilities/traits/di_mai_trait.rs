use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 地脉 ?己方放地系技能时，场下地脉精?+3 能量（上?10?///
/// 通知型特性：引擎在技能阶段结束后调用本钩子，由引擎根据特性名
/// ?[AbilityHooks] 中执行实际场下能量累积逻辑?
pub struct DiMaiTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DiMaiTrait);

impl DiMaiTrait {
    /// 每次触发回复的能量?
    pub const ENERGY_GAIN_PER_TRIGGER: i32 = 3;

    /// 地脉精灵初始能量?0（覆盖默?10?
    pub const INITIAL_ENERGY: i32 = 0;
}

impl Trait for DiMaiTrait {
    crate::balance::bind_handler!();
    fn initial_energy(&self) -> i32 {
        self.bound_rules().param_i32(499, Self::INITIAL_ENERGY)
    }

    fn on_ally_after_skill_damage(&self, ctx: &mut dyn EffectContext, side: usize,
        slot: usize, _: usize, skill: &BattleSkillSpec, _: f64) {
        if ctx.has_pet_ever_entered(side, slot) { return; }
        if skill.r#type == "ground" {
            ctx.gain_energy_by_pet_idx(side, slot, ctx.battle_rules().param_i32(498, Self::ENERGY_GAIN_PER_TRIGGER));
        }
    }
}
