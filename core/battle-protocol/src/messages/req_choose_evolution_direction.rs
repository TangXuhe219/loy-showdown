/// 分支进化方向选择请求。
pub struct ReqChooseEvolutionDirection {
    pub message_type: String,
    pub direction_index: i32,
}

impl ReqChooseEvolutionDirection {
    pub fn new(direction_index: i32) -> Self {
        Self {
            message_type: "req_choose_evolution_direction".to_string(),
            direction_index,
        }
    }
}