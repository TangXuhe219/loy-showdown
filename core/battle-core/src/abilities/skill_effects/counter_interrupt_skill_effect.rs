//! 身份锚点（勿以拼音文件名猜技能名）：本文件承载 3 个技能效果官方名：
//! - 官方名「斩断」，种子库 skill_uid=f91f83454e146418。
//! - 官方名「阻断」，种子库 skill_uid=2a5e562c6993b82d。
//! - 官方名「地刺」，种子库 skill_uid=3da7cf2b35c41cae。
use crate::abilities::skill_effect::SkillEffect;
/// 应对打断 — 应对成功时额外打断被应对技能。
pub struct CounterInterruptSkillEffect;
impl SkillEffect for CounterInterruptSkillEffect {
    fn counter_success_interrupts(&self) -> bool { true }
}