use serde::{Deserialize, Serialize};

use super::skill_spec::SkillCategory;

/// 技能运行时状态。
///
/// JSON 契约与 Dart `SkillRuntime` 对齐；`r#type` 序列化为 `type`。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillRuntime {
    pub id: String,
    pub name: String,
    pub power: i32,
    pub r#type: String,
    pub usable: bool,
    pub category: SkillCategory,
    pub cost: i32,
    pub effective_cost: Option<i32>,
    pub display_power: Option<i32>,
    pub type_effectiveness: Option<f64>,
    pub devotion_affected: bool,
    /// 本回合槽位变形来源（`复写` / `取念` / `借用`；ADR-294 AD-5）。
    ///
    /// 非 null 表示该槽本回合是变形出来的技能（显示的是抽到的技能而非本体），
    /// UI 据此打「变形」角标并播放切牌动效；旧端忽略未知键（向后兼容）。
    #[serde(default)]
    pub morph_from: Option<String>,
}

#[allow(dead_code)]
fn default_usable() -> bool {
    true
}