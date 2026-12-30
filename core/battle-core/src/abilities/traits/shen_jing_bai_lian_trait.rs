use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 身经百练 — 己方精灵每应对1次，自己入场时水系和武系技能威力+20%。
/// 场下累积计数器（永久），入场后水系/武系技能威力 +20%/层。
pub struct ShenJingBaiLianTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShenJingBaiLianTrait);

impl Trait for ShenJingBaiLianTrait {
    crate::balance::bind_handler!();
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_ally_counter_success(&self, ctx: &mut dyn EffectContext, _side_idx: usize, my_idx: usize) {
        let current = ctx.get_trait_buff_stacks_by_pet_idx(_side_idx, my_idx, "身经百练");
        ctx.set_trait_buff_by_pet_idx(_side_idx, my_idx, "身经百练", current + ctx.battle_rules().param_i32(675, 1));
    }

    fn get_power_percent_delta(&self, state: &BattleState, side_idx: usize, skill: &BattleSkillSpec) -> f64 {
        if skill.r#type != "water" && skill.r#type != "fighting" {
            return 0.0;
        }
        let stacks = state.sides[side_idx]
            .current_pet()
            .trait_buffs
            .get("身经百练")
            .copied()
            .unwrap_or(0);
        if stacks <= 0 {
            return 0.0;
        }
        stacks as f64 * self.bound_rules().param_f64(77, 0.20)
    }
}
