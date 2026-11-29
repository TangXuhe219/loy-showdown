//! 身份锚点（勿以拼音文件名猜技能名）：官方名「寒潮」，种子库 skill_uid=0f635b42fd46694e。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::status_effect::StatusType;
/// 寒潮 — 基础 1 层冻结 + 应对成功时额外 4 层。
pub struct HanChaoSkillEffect;
impl SkillEffect for HanChaoSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.add_status(ctx.opponent_index(attacker_idx), StatusType::Freeze, 1);
    }
}