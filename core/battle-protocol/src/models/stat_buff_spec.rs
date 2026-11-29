use serde::{Deserialize, Serialize};

/// 增益减益类型。
///
/// JSON 契约与 Dart `StatBuffKind` 对齐：`buff` / `debuff` / `other`。
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StatBuffKind {
    Buff,
    Debuff,
    Other,
}

/// 增益减益条目规格（协议层传输用）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatBuffSpec {
    pub label: String,
    pub stacks: i32,
    pub kind: StatBuffKind,
    /// 展示文本（「物攻+100%」等规范写法，2026-09-21 新增）。
    ///
    /// 引擎按「每层 ±10%（属性）/ ±10（速度·威力）」换算后下发，客户端**禁止**
    /// 自行换算（数值口径单一真相源 = Rust Core，L1-018）。
    /// 缺省 = 旧服务端未下发 → 客户端回退「label × stacks」自组装（向后兼容）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub display: Option<String>,
}