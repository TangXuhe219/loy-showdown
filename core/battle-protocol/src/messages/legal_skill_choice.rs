use serde::{Deserialize, Serialize};

/// 合法技能选择信息（选择系统 E8）。
///
/// JSON 契约与 Dart `LegalSkillChoice` 对齐：skill_id / choices / light_description? / dark_description?。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LegalSkillChoice {
    pub skill_id: String,
    pub choices: Vec<String>,
    pub light_description: Option<String>,
    pub dark_description: Option<String>,
}