use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use super::pet_runtime::PetRuntime;
use super::team_mark_spec::TeamMarkSpec;

/// 单方运行时状态。
///
/// JSON 契约与 Dart `SideRuntime` 对齐；`devotions` key 为 DevotionType camelCase 英文名。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SideRuntime {
    pub player_id: String,
    pub player_name: String,
    pub pets: Vec<PetRuntime>,
    pub current_pet_id: String,
    pub lives: i32,
    pub resonance_uses_left: i32,
    pub resonance_cooldown: i32,
    pub pos_mark: Option<TeamMarkSpec>,
    pub neg_mark: Option<TeamMarkSpec>,
    pub devotions: HashMap<String, i32>,
}

#[allow(dead_code)]
fn default_lives() -> i32 {
    4
}