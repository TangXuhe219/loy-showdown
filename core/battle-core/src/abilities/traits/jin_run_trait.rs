use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 浸润 ?使用水系技能后获得全技能能?1（累积型，上?10 层）?///
/// 通知型特性：引擎在技能阶段结束后调用本钩子，由引擎根据特性名
/// ?[AbilityHooks] 中执行实?traitBuffs 累积逻辑?
pub struct JinRunTrait;

impl Trait for JinRunTrait {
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
        let current = ctx.get_trait_buff_stacks(attacker_idx, "浸润");
        ctx.add_trait_buff(attacker_idx, "浸润", current + 1);
    }
}