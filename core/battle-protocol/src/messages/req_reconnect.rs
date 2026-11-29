/// 重连请求。
pub struct ReqReconnect {
    pub message_type: String,
}

impl ReqReconnect {
    pub fn new() -> Self {
        Self {
            message_type: "req_reconnect".to_string(),
        }
    }
}

impl Default for ReqReconnect {
    fn default() -> Self {
        Self::new()
    }
}