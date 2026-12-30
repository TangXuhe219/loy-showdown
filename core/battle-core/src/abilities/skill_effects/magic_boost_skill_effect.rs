//! 身份锚点（勿以拼音文件名猜技能名）：官方名「魔法增效」，种子库 skill_uid=709aae7f115b6e7f。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
/// 魔法增效 — 魔攻 +70%（7 层）。
pub struct MagicBoostSkillEffect;
impl SkillEffect for MagicBoostSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(197, 7));
    }
}
