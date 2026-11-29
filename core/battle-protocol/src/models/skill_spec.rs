use super::qiao_bian_scope::QiaoBianScope;
use serde::{Deserialize, Serialize};

/// 技能分类。
///
/// JSON 契约与 Dart `SkillCategory` 对齐：physical/magical/defense/status。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SkillCategory {
    Physical,
    Magical,
    Defense,
    Status,
}

/// 技能规格。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SkillSpec {
    pub id: String,
    pub name: String,
    pub power: i32,
    pub r#type: String,
    pub category: SkillCategory,
    pub priority: i32,
    pub cost: i32,
    pub max_hits: Option<i32>,
    pub has_additional_effects: bool,
    pub transmission: i32,
    pub has_burst: bool,
    pub counter_type: String,
    pub is_combo: bool,
    pub is_interrupt: bool,
    pub is_charge_skill: bool,
    pub is_swift: bool,
    pub is_common: bool,
    pub qiao_bian_scope: Option<QiaoBianScope>,
    /// 技能自带冷却（面板回合数；0/缺省 = 无自带冷却）。
    ///
    /// `#[serde(default)]` 保持旧客户端兼容（缺键 → 0，与原行为逐位一致）。
    #[serde(default)]
    pub self_cooldown: i32,
}

#[allow(dead_code)]
fn default_type() -> String {
    "normal".to_string()
}

#[allow(dead_code)]
fn default_counter_type() -> String {
    "none".to_string()
}