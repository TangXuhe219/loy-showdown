use crate::models::TeamSpec;

/// 创建房间请求。
pub struct ReqCreateRoom {
    pub message_type: String,
    pub player_name: String,
    pub team: TeamSpec,
    pub client_player_id: Option<String>,
    pub avatar_url: Option<String>,
}

impl ReqCreateRoom {
    pub fn new(player_name: String, team: TeamSpec) -> Self {
        Self {
            message_type: "req_create_room".to_string(),
            player_name,
            team,
            client_player_id: None,
            avatar_url: None,
        }
    }
}