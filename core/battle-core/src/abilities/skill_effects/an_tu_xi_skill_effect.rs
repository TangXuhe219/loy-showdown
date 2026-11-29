//! 身份锚点（勿以拼音文件名猜技能名）：官方名「暗突袭」，种子库 skill_uid=5f46a2f6b4327d8c。
use crate::abilities::skill_effect::SkillEffect;
/// 暗突袭 — 50% 吸血 + 应对成功时威力翻倍。
pub struct AnTuXiSkillEffect;
impl SkillEffect for AnTuXiSkillEffect {
    fn lifesteal_rate(&self) -> f64 { 0.5 }
}