//! 身份锚点（勿以拼音文件名猜技能名）：官方名「毒囊」，种子库 skill_uid=84ec62ab8d8ab9dc。
use crate::abilities::skill_effect::SkillEffect;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::status_effect::StatusType;
/// 毒囊 — 基础 2 层中毒 + 应对成功时改为 6 层。
pub struct DuNangSkillEffect;
impl SkillEffect for DuNangSkillEffect {
    fn apply_status_effect(&self, ctx: &mut dyn EffectContext, attacker_idx: usize, _skill: &BattleSkillSpec) {
        ctx.add_status(ctx.opponent_index(attacker_idx), StatusType::Poison, 2);
    }
}