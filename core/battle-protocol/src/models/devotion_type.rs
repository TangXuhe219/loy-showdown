use serde::{Deserialize, Serialize};

/// 奉献类型枚举。
///
/// ADR-389：游戏内唯一真源 = 5 类语义（`doze` / `power` / `cocoon` / `bind` / `combo`）。
/// 本枚举保留 `FlyCut` / `Swarm` 仅用于**旧在线消息反序列化兼容**；
/// 新产出统一为 `power` / `combo`（引擎侧 `DevotionType::canonical`）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Hash)]
#[serde(rename_all = "camelCase")]
pub enum DevotionType {
    Doze,
    /// 历史别名：等价 `Power`（威力+20/层）。
    FlyCut,
    Cocoon,
    Bind,
    /// 历史别名：等价 `Combo`（连击+1/层）。
    Swarm,
    /// 连击奉献（受奉献影响技能连击+1/层）。
    Combo,
    /// 威力奉献（受奉献影响技能威力+20/层）。
    Power,
}