//! 身份锚点（勿以拼音文件名猜技能名）：官方名「等待」（技能 id 7000012，眩晕回合强制空动作，
//! 0 能耗无效果；pak 表确有该行，非派生实现）。另一用途 = 未匹配技能的效果默认回退。
use crate::abilities::skill_effect::SkillEffect;
/// 空技能效果（默认回退）。
pub struct NoSkillEffect;
impl SkillEffect for NoSkillEffect {}
