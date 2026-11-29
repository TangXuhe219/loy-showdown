/// 强制换人选择请求。
pub struct ReqChooseSwitchPet {
    pub message_type: String,
    pub target_pet_id: String,
}

impl ReqChooseSwitchPet {
    pub fn new(target_pet_id: String) -> Self {
        Self {
            message_type: "req_choose_switch_pet".to_string(),
            target_pet_id,
        }
    }
}