//! 身份锚点（勿以拼音文件名猜技能名）：官方名「抽枝」，种子库 skill_uid=88c72e8a13ae90e7。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;
/// 抽枝 — 应对成功时回复 50% 最大 HP + 5 能量。
pub struct ChouZhiSkillEffect;
impl SkillEffect for ChouZhiSkillEffect {
    fn apply_on_counter_success(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _defender_idx: usize, _skill: &BattleSkillSpec, _result: &DamageResult) {
        ctx.heal(attacker_idx, (ctx.get_max_hp(attacker_idx) as f64 * ctx.battle_rules().param_f64(20, 0.50)) as i32);
        ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(43, 5));
    }
}
