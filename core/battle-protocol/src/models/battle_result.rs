use super::battle_state::BattleState;
use super::team_spec::TeamSpec;

/// 对局结束结果。
pub struct BattleResult {
    pub room_id: String,
    pub player_id: String,
    pub player_name: String,
    pub opponent_id: Option<String>,
    pub opponent_name: Option<String>,
    pub winner_id: String,
    pub reason: String,
    pub total_turns: i32,
    pub final_state: BattleState,
    pub my_team_spec: Option<TeamSpec>,
    pub opponent_team_spec: Option<TeamSpec>,
    pub ended_at: String,
}