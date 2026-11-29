/// 巧变范围（协议层，阶段3.16-23 引入）。
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct QiaoBianScope {
    pub r#type: Option<String>,
    pub category: Option<String>,
    pub special: Option<String>,
}