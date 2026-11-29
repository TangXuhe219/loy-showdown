use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 拨浪鼓 — 己方精灵每使用1次状态技能，自己入场时毒系和萌系技能威力+10%。
/// 场下累积计数器（永久），入场后毒系/萌系技能威力 +10%/层。
pub struct BoLangGuTrait;

impl Trait for BoLangGuTrait {
    fn is_permanent(&self) -> bool { true }

    fn on_ally_after_skill_damage(&self, ctx: &mut dyn EffectContext, _side_idx: usize, my_idx: usize, _defender_idx: usize, skill: &BattleSkillSpec, _type_modifier: f64) {
        if !skill.is_status() { return; }
        let current = ctx.get_trait_buff_stacks_by_pet_idx(_side_idx, my_idx, "拨浪鼓");
        ctx.set_trait_buff_by_pet_idx(_side_idx, my_idx, "拨浪鼓", current + 1);
    }

    fn get_power_percent_delta(&self, state: &BattleState, side_idx: usize, skill: &BattleSkillSpec) -> f64 {
        if skill.r#type != "poison" && skill.r#type != "cute" { return 0.0; }
        let stacks = state.sides[side_idx].current_pet().trait_buffs.get("拨浪鼓").copied().unwrap_or(0);
        if stacks <= 0 { return 0.0; }
        stacks as f64 * 0.10
    }
}