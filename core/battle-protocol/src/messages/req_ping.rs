/// 心跳请求。
pub struct ReqPing {
    pub message_type: String,
    pub timestamp: Option<i32>,
}

impl ReqPing {
    pub fn new() -> Self {
        Self {
            message_type: "req_ping".to_string(),
            timestamp: None,
        }
    }
}

impl Default for ReqPing {
    fn default() -> Self {
        Self::new()
    }
}