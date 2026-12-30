use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 深层氧循环：使用草系技能后回复15%最大生命。
/// 通知型：onAfterSkillDamage 触发回血。
pub struct DeepOxygenCycleTrait;

impl DeepOxygenCycleTrait {
    pub const HEAL_RATIO: f64 = 0.15;
}

impl Trait for DeepOxygenCycleTrait {
    fn on_after_skill_damage(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, skill: &BattleSkillSpec, _type_modifier: f64, _effective_cost: i32, _defender_defeated: bool, _actual_damage: i32) {
        if skill.r#type != "grass" { return; }
        let heal = (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(140, Self::HEAL_RATIO)) as i32;
        if heal > 0 && ctx.get_current_hp(attacker_idx) < ctx.get_max_hp(attacker_idx) {
            ctx.heal(attacker_idx, heal);
        }
    }
}
