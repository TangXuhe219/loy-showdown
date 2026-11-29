//! 身份锚点（勿以拼音文件名猜技能名）：本文件承载 5 个技能效果官方名：
//! - 官方名「寒风吹」，种子库 skill_uid=f1d25fca5c8bf77c。
//! - 官方名「网缚」，种子库 skill_uid=64371ed7f8ba5397。
//! - 官方名「炎打」，种子库 skill_uid=855ef03799421e97。
//! - 官方名「超导加速」，种子库 skill_uid=e6b2e71095731cb8。
//! - 官方名「丢冰块」，种子库 skill_uid=3e6d3230fce9e860。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;
/// 攻击附带能力等级变化 — 攻击后给自己或敌方增减能力等级。
pub struct StatBuffAttackSkillEffect {
    pub target: i32, // 0=attacker, 1=defender
    pub stat: &'static str,
    pub delta: i32,
}
impl SkillEffect for StatBuffAttackSkillEffect {
    fn apply_after_damage(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &DamageResult) {
        let target_idx = if self.target == 0 { attacker_idx } else { defender_idx };
        ctx.apply_buff(target_idx, self.stat, self.delta);
    }
}