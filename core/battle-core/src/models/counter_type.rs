/// 应对类型枚举。
///
/// 定义技能之间的应对关系：
/// - 防御技能 vs 攻击技能 → 防御方应对成功
/// - 特定状态技能 vs 防御技能 → 状态方应对成功
/// - 攻击技能 vs 状态技能 → 攻击方应对成功
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum CounterType {
    /// 无应对关系。
    None,
    /// 防御技能应对攻击技能。
    DefenseVsAttack,
    /// 状态技能应对防御技能。
    StatusVsDefense,
    /// 攻击技能应对状态技能。
    AttackVsStatus,
}