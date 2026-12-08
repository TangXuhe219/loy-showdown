/// 状态效果类型。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum StatusType {
    /// 中毒。
    #[default]
    Poison,
    /// 灼烧。
    Burn,
    /// 冻结。
    Freeze,
    /// 寄生。
    Parasite,
    /// 眩晕。
    Stun,
    /// 麻痹。
    Paralysis,
}

impl StatusType {
    /// snake_case 串 → 状态类型（`StatusType::parse("poison")`）。
    ///
    /// 用于协议/覆写层以字符串传递异常类型（如 `SkillOverride.additional_status_on_hit`）。
    /// 未知串返回 `None`（不静默兜底为某个状态）。
    pub fn parse(name: &str) -> Option<StatusType> {
        match name {
            "poison" => Some(StatusType::Poison),
            "burn" => Some(StatusType::Burn),
            "freeze" => Some(StatusType::Freeze),
            "parasite" => Some(StatusType::Parasite),
            "stun" => Some(StatusType::Stun),
            "paralysis" => Some(StatusType::Paralysis),
            _ => None,
        }
    }
}

/// 状态效果条目。
#[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct StatusEffect {
    /// 状态类型。
    pub r#type: StatusType,
    /// 层数。
    pub stacks: i32,
    /// 寄生来源精灵 ID（仅寄生类型有意义）。
    pub parasited_by: Option<String>,
}