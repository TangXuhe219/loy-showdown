//! 身份锚点（勿以拼音文件名猜技能名）：官方名「截拳」，种子库 skill_uid=b6522fad39699f11。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;
/// 截拳 — 应对成功时打断 + 回复 3 能量。
pub struct JieQuanSkillEffect;
impl SkillEffect for JieQuanSkillEffect {
    fn counter_success_interrupts(&self) -> bool { true }
    fn apply_on_counter_success(
        &self,
        ctx: &mut dyn EffectContext,
        attacker_idx: usize,
        _defender_idx: usize,
        _skill: &BattleSkillSpec,
        _result: &DamageResult,
    ) {
        if let Some(interrupted) = ctx.get_countered_skill_spec(attacker_idx) {
            ctx.gain_energy(attacker_idx, interrupted.energy_cost);
        }
    }
}