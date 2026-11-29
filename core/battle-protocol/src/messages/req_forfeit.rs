/// 投降请求。
pub struct ReqForfeit {
    pub message_type: String,
}

impl ReqForfeit {
    pub fn new() -> Self {
        Self {
            message_type: "req_forfeit".to_string(),
        }
    }
}

impl Default for ReqForfeit {
    fn default() -> Self {
        Self::new()
    }
}