use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 奔波命 — 使用防御技能后，回合结束时脱离。
pub struct BenPoMingTrait;

impl Trait for BenPoMingTrait {
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, skill: &BattleSkillSpec, _type_modifier: f64, _effective_cost: i32, _defender_defeated: bool, _actual_damage: i32) {
        if !skill.is_defense() { return; }
        ctx.add_trait_buff(attacker_idx, "奔波命", 1);
    }

    fn should_force_switch_at_turn_end(&self, state: &BattleState, side_idx: usize) -> bool {
        state.sides[side_idx].current_pet().trait_buffs.contains_key("奔波命")
    }
}