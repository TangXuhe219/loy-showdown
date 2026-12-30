//! 身份锚点（勿以拼音文件名猜技能名）：官方名「撕裂」，种子库 skill_uid=e73a8f31ef08c50f。
use crate::abilities::skill_effect::SkillEffect;
/// 撕裂 — 应对成功时 100% 吸血。
pub struct SiLieSkillEffect { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub SiLieSkillEffect);
impl SkillEffect for SiLieSkillEffect {
    crate::balance::bind_handler!();
    fn lifesteal_rate(&self) -> f64 { self.bound_rules().param_f64(182, 1.0) }
}
