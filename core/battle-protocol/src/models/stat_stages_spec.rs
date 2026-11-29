use serde::{Deserialize, Serialize};

/// 能力升降阶段（-6 ~ +6），对应 battle_core.StatStages 的可序列化版本。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatStagesSpec {
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
    /// 技能威力等级（阶段3.15 新增）。
    pub power: i32,
}

impl Default for StatStagesSpec {
    fn default() -> Self {
        Self {
            attack: 0,
            magic_attack: 0,
            defense: 0,
            magic_defense: 0,
            speed: 0,
            power: 0,
        }
    }
}