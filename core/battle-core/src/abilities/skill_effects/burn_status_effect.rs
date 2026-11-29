//! 身份锚点（勿以拼音文件名猜技能名）：本文件承载 2 个技能效果官方名：
//! - 官方名「易燃物质」，种子库 skill_uid=3c7a4b7254ff4ed6。
//! - 官方名「烈焰风暴」，种子库 skill_uid=e28bf7170033b2ac。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::damage_result::DamageResult;
use crate::models::status_effect::StatusType;
/// 灼烧状态附加 — 攻击后给敌方附加 N 层灼烧。
pub struct BurnStatusEffect(pub i32);
impl SkillEffect for BurnStatusEffect {
    fn apply_after_damage(&self, ctx: &mut dyn EffectContext, _attacker_idx: usize, defender_idx: usize, _skill: &BattleSkillSpec, _result: &DamageResult) {
        ctx.add_status(defender_idx, StatusType::Burn, self.0);
    }
}