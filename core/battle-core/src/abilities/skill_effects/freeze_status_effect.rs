//! 身份锚点（勿以拼音文件名猜技能名）：官方名「暴风雪」，种子库 skill_uid=aaf021c13b54689a。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;
use crate::models::status_effect::StatusType;
/// 冻结状态附加 — 攻击后给敌方附加 N 层冻结。
pub struct FreezeStatusEffect(pub i32);
impl SkillEffect for FreezeStatusEffect {
    fn apply_after_damage(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &DamageResult) {
        ctx.add_status(defender_idx, StatusType::Freeze, self.0);
    }
}