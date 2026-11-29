use serde::{Deserialize, Serialize};

/// 战斗阶段枚举。
///
/// JSON 契约与 Dart `BattlePhase` 对齐：waiting_actions/resolving/ended。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum BattlePhase {
    WaitingActions,
    Resolving,
    Ended,
}