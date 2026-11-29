use crate::models::TeamSpec;

/// 加入房间请求。
pub struct ReqJoinRoom {
    pub message_type: String,
    pub room_id: Option<String>,
    pub player_name: String,
    pub team: TeamSpec,
    pub client_player_id: Option<String>,
    pub avatar_url: Option<String>,
}

impl ReqJoinRoom {
    pub fn new(player_name: String, team: TeamSpec) -> Self {
        Self {
            message_type: "req_join_room".to_string(),
            room_id: None,
            player_name,
            team,
            client_player_id: None,
            avatar_url: None,
        }
    }
}