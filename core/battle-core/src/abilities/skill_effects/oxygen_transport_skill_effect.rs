//! 身份锚点（勿以拼音文件名猜技能名）：官方名「氧输送」，种子库 skill_uid=83cd206ad3039466。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
/// 氧输送 — 回复 4 能量 + 魔攻 +70%（7 层）。
pub struct OxygenTransportSkillEffect;
impl SkillEffect for OxygenTransportSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(217, 4));
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(216, 7));
    }
}
