use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 浪潮 ?使用水系技能后自身全技能能?2（永久，换人清除?///
/// 通知型特性：引擎在技能阶段结束后调用本钩子，由引擎根据特性名
/// ?[AbilityHooks] 中执行实际能耗减免逻辑?
pub struct LangChaoTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub LangChaoTrait);

impl Trait for LangChaoTrait {
    crate::balance::bind_handler!();
    fn get_self_cost_increase(&self, state: &crate::models::battle_state::BattleState, side: usize, _: &BattleSkillSpec) -> i32 {
        -state.sides[side].current_pet().trait_buffs.get("浪潮").copied().unwrap_or(0) * self.bound_rules().param_i32(643, 2)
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
        // 全技能能耗-2（由引擎层通过 totalCostReduction 处理）
        let current = ctx.get_trait_buff_stacks(attacker_idx, "浪潮");
        ctx.add_trait_buff(attacker_idx, "浪潮", current + ctx.battle_rules().param_i32(644, 1));
    }
}
