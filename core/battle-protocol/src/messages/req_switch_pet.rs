/// 更换精灵请求。
pub struct ReqSwitchPet {
    pub message_type: String,
    pub target_pet_id: String,
    pub use_resonance: bool,
}

impl ReqSwitchPet {
    pub fn new(target_pet_id: String) -> Self {
        Self {
            message_type: "req_switch_pet".to_string(),
            target_pet_id,
            use_resonance: false,
        }
    }
}