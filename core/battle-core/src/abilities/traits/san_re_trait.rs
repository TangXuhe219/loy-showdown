use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 散热 — 初始能量 0，入场前己方每放 1 次火系技能，回复 3 能量。
///
/// 该特性在场下也会生效，是少数影响\"非出战精灵\"状态的特性。
/// 通过 gain_energy_by_pet_idx 对指定场下精灵回复能量。
pub struct SanReTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub SanReTrait);

impl SanReTrait {
    /// 每次触发回复的能量值。
    pub const ENERGY_GAIN_PER_TRIGGER: i32 = 3;

    /// 散热精灵初始能量为 0（覆盖默认值）。
    pub const INITIAL_ENERGY: i32 = 0;
}

impl Trait for SanReTrait {
    crate::balance::bind_handler!();
    fn initial_energy(&self) -> i32 {
        self.bound_rules().param_i32(802, Self::INITIAL_ENERGY)
    }

    fn on_ally_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        ally_idx: usize,
        my_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
    ) {
        if skill.r#type != "fire" { return; }
        ctx.gain_energy_by_pet_idx(ally_idx, my_idx, ctx.battle_rules().param_i32(801, Self::ENERGY_GAIN_PER_TRIGGER));
    }
}
