//! 身份锚点（勿以拼音文件名猜技能名）：官方名「撕裂」，种子库 skill_uid=e73a8f31ef08c50f。
use crate::abilities::skill_effect::SkillEffect;
/// 撕裂 — 应对成功时 100% 吸血。
pub struct SiLieSkillEffect;
impl SkillEffect for SiLieSkillEffect {
    fn lifesteal_rate(&self) -> f64 { 1.0 }
}