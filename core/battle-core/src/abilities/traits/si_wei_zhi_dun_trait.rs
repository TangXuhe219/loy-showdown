use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 思维之盾 ?应对成功后，下次行动技能能?5?///
/// 通知+查询型特性：引擎在应对成?行动时调用本钩子?
pub struct SiWeiZhiDunTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub SiWeiZhiDunTrait);

impl SiWeiZhiDunTrait {
    /// traitBuffs 中存储的 key?
    pub const BUFF_KEY: &'static str = "思维之盾";
}

impl Trait for SiWeiZhiDunTrait {
    crate::balance::bind_handler!();
    fn get_self_cost_increase(&self, state: &crate::models::battle_state::BattleState, side: usize,
        _: &crate::models::battle_skill_spec::BattleSkillSpec) -> i32 {
        -state.sides[side].current_pet().trait_buffs.get(Self::BUFF_KEY).copied().unwrap_or(0) * self.bound_rules().param_i32(684, 5)
    }

    fn on_counter_resolved(&self, ctx: &mut dyn EffectContext, side_idx: usize, _skill: &crate::models::battle_skill_spec::BattleSkillSpec) {
        ctx.add_trait_buff(side_idx, Self::BUFF_KEY, 1);
    }

    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        ctx.remove_trait_buff(attacker_idx, Self::BUFF_KEY);
    }
}
