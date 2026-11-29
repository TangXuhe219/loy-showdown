//! 身份锚点（勿以拼音文件名猜技能名）：官方名「炙热波动」，种子库 skill_uid=a06ac503377da8ee。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::status_effect::StatusType;
/// 炙热波动 — 基础 4 层灼烧 + 应对成功时额外 4 层 + 威力翻倍。
pub struct ZhiReBoDongSkillEffect;
impl SkillEffect for ZhiReBoDongSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.add_status(ctx.opponent_index(attacker_idx), StatusType::Burn, 4);
    }
}