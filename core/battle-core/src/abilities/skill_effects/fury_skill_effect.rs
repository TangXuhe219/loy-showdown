//! 身份锚点（勿以拼音文件名猜技能名）：官方名「怒火」，种子库 skill_uid=e01a2b89d37e6502。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
/// 怒火 — 双攻 +120%（12 层）、双防 -40%（-4 层）。
pub struct FurySkillEffect;
impl SkillEffect for FurySkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.apply_buff(attacker_idx, "attack", ctx.battle_rules().param_i32(94, 12));
        ctx.apply_buff(attacker_idx, "magicAttack", ctx.battle_rules().param_i32(95, 12));
        ctx.apply_buff(attacker_idx, "defense", -ctx.battle_rules().param_i32(96, 4));
        ctx.apply_buff(attacker_idx, "magicDefense", -ctx.battle_rules().param_i32(97, 4));
    }
}
