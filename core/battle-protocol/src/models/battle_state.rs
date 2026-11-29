use serde::{Deserialize, Serialize};

use super::battle_phase::BattlePhase;
use super::side_runtime::SideRuntime;
use super::weather_spec::WeatherSpec;

/// 完整战斗状态。
///
/// JSON 契约与 Dart `BattleState` 逐字段对齐（snake_case，可选字段缺省省略）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BattleState {
    pub room_id: String,
    pub turn: i32,
    pub phase: BattlePhase,
    pub sides: Vec<SideRuntime>,
    pub weather: WeatherSpec,
    pub weather_turns: i32,
    pub winner_id: Option<String>,
    pub end_reason: Option<String>,
    pub last_skill_first_idx: Option<i32>,
    pub last_turn_had_priority: bool,
    pub last_turn_speed_duel_pet_ids: Option<Vec<String>>,
    pub last_turn_speed_duel_speeds: Option<Vec<i32>>,
}