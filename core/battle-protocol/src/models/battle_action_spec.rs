use serde::{Deserialize, Serialize};

/// 战斗行动序列化模型。
///
/// JSON 契约与 Dart `BattleActionSpec` 对齐（action_type/skill_choice 等）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BattleActionSpec {
    pub action_type: String,
    pub skill_index: Option<i32>,
    pub target_index: Option<i32>,
    pub skill_id: Option<String>,
    pub target_pet_id: Option<String>,
    pub use_resonance: bool,
    pub skill_choice: Option<String>,
}

impl BattleActionSpec {
    /// 是否为使用技能行动。
    pub fn is_use_skill(&self) -> bool {
        self.action_type == "use_skill"
    }

    /// 是否为换人行动。
    pub fn is_switch_pet(&self) -> bool {
        self.action_type == "switch_pet"
    }
}