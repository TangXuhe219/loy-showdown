//! 身份锚点（勿以拼音文件名猜技能名）：本文件承载 3 个技能效果官方名：
//! - 官方名「龙之利爪」，种子库 skill_uid=e8db69d58bda4055。
//! - 官方名「汲取」，种子库 skill_uid=59e91763989e1895。
//! - 官方名「蝙蝠」，种子库 skill_uid=d76ba82f1a9f8c83。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::damage_result::DamageResult;
/// 吸血 — 按比例回复生命。
pub struct LifestealSkillEffect(pub f64);
impl SkillEffect for LifestealSkillEffect {
    fn lifesteal_rate(&self) -> f64 { self.0 }
    fn apply_after_damage(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &crate::models::battle_skill_spec::BattleSkillSpec, _result: &DamageResult) {
        let actual = ctx.get_actual_damage();
        let heal = (actual as f64 * self.lifesteal_rate()) as i32;
        ctx.heal(attacker_idx, heal);
    }
}