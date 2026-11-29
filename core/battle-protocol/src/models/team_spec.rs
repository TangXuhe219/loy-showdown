use super::pet_spec::PetSpec;
use serde::{Deserialize, Serialize};

/// 队伍规格（含完整精灵数据）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TeamSpec {
    pub name: String,
    pub pets: Vec<PetSpec>,
    pub resonance_magic: Option<String>,
}