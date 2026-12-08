use super::battle_pet_spec::BattlePetSpec;

/// 队伍静态规格。
///
/// 对应 Dart 端的 [BattleTeamSpec]，描述一方的完整队伍配置。
#[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct BattleTeamSpec {
    /// 玩家 ID。
    pub player_id: String,
    /// 玩家名。
    pub player_name: String,
    /// 6 只精灵的静态规格。
    pub pets: Vec<BattlePetSpec>,
    /// 共鸣魔法类型（None = 无共鸣魔法）。
    pub resonance_magic: Option<String>,
}