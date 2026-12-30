use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 定向精炼 — 己方精灵每使用1次防御技能，自己入场时机械和地面系技能威力+10%。
/// 场下累积计数器（永久），入场后机械系/地面系技能威力 +10%/层。
pub struct DingXiangJingLianTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DingXiangJingLianTrait);

impl Trait for DingXiangJingLianTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool { true }

    fn on_ally_after_skill_damage(&self, ctx: &mut dyn EffectContext, _side_idx: usize, my_idx: usize, _defender_idx: usize, skill: &BattleSkillSpec, _type_modifier: f64) {
        if !skill.is_defense() { return; }
        let current = ctx.get_trait_buff_stacks_by_pet_idx(_side_idx, my_idx, "定向精炼");
        ctx.set_trait_buff_by_pet_idx(_side_idx, my_idx, "定向精炼", current + ctx.battle_rules().param_i32(592, 1));
    }

    fn get_power_percent_delta(&self, state: &BattleState, side_idx: usize, skill: &BattleSkillSpec) -> f64 {
        if skill.r#type != "machine" && skill.r#type != "ground" { return 0.0; }
        let stacks = state.sides[side_idx].current_pet().trait_buffs.get("定向精炼").copied().unwrap_or(0);
        if stacks <= 0 { return 0.0; }
        stacks as f64 * self.bound_rules().param_f64(32, 0.10)
    }
}
