use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

/// 斗技 ?应对成功后，全技能威力永?20?///
/// 通知型特性：引擎在应对成功时调用本钩?
pub struct DouJiTrait;

impl DouJiTrait {
    /// 每层固定威力加成?
    pub const POWER_BONUS_PER_STACK: i32 = 20;
}

impl Trait for DouJiTrait {
    fn is_permanent(&self) -> bool {
        true
    }

    fn on_counter_success(&self, ctx: &mut dyn EffectContext, side_idx: usize) {
        let current = ctx.get_trait_buff_stacks(side_idx, "斗技");
        ctx.add_trait_buff(side_idx, "斗技", current + 1);
    }

    fn get_fixed_power_modifier(
        &self,
        state: &BattleState,
        side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> i32 {
        let pet = state.sides[side_idx].current_pet();
        let stacks = pet.trait_buffs.get("斗技").copied().unwrap_or(0);
        if stacks <= 0 { return 0; }
        stacks * Self::POWER_BONUS_PER_STACK
    }
}