//! 身份锚点（勿以拼音文件名猜技能名）：官方名「聚能」（种子库无同名行，有意保留——见数据债台账死注册定性）。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
/// 聚能 — 回复 5 能量。
pub struct GatherEnergySkillEffect;
impl SkillEffect for GatherEnergySkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.gain_energy(attacker_idx, ctx.battle_rules().param_i32(101, 5));
    }
}
