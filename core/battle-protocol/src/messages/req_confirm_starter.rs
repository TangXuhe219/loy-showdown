/// 确认首发精灵请求。
pub struct ReqConfirmStarter {
    pub message_type: String,
    pub starter_pet_id: Option<String>,
}

impl ReqConfirmStarter {
    pub fn new() -> Self {
        Self {
            message_type: "req_confirm_starter".to_string(),
            starter_pet_id: None,
        }
    }
}

impl Default for ReqConfirmStarter {
    fn default() -> Self {
        Self::new()
    }
}