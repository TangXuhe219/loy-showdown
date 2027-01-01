use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 浪潮只累积首领化后的水系技能次数。浸润保留原层数，按原特性单独减费。
pub struct LangChaoTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub LangChaoTrait);

impl Trait for LangChaoTrait {
    crate::balance::bind_handler!();
    fn get_self_cost_increase(
        &self,
        state: &crate::models::battle_state::BattleState,
        side: usize,
        skill: &BattleSkillSpec,
    ) -> i32 {
        let pet = state.sides[side].current_pet();
        let inherited = if pet.is_leader_transformed || pet.retains_leader_traits {
            super::JinRunTrait.get_self_cost_increase(state, side, skill)
        } else {
            0
        };
        let waves = pet.trait_buffs.get("浪潮").copied().unwrap_or(0);
        inherited - waves * self.bound_rules().param_i32(643, 2)
    }

    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        _defender_defeated: bool,
        _actual_damage: i32,
    ) {
        if skill.r#type != "water" { return; }
        let current = ctx.get_trait_buff_stacks(attacker_idx, "浪潮");
        ctx.add_trait_buff(attacker_idx, "浪潮", current + ctx.battle_rules().param_i32(644, 1));
    }
}
