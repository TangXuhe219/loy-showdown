//! 身份锚点（勿以拼音文件名猜技能名）：官方名「力量增效」，种子库 skill_uid=4ae8dc8c851c64d0。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
/// 力量增效 — 物攻 +100%（10 层）。
pub struct PowerBoostSkillEffect;
impl SkillEffect for PowerBoostSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(232, 10));
    }
}
