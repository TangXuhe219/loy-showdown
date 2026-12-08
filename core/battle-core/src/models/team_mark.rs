/// 印记类别。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum MarkCategory {
    /// 正面印记。
    Positive,
    /// 负面印记。
    Negative,
}

/// 印记类型。
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum MarkType {
    /// 湿润印记。
    #[default]
    Wet,
    /// 龙噬印记。
    Dragon,
    /// 蓄势印记。
    Charge,
    /// 风起印记。
    Wind,
    /// 蓄电印记。
    Electric,
    /// 光合印记。
    Photo,
    /// 攻击印记。
    Attack,
    /// 萌芽印记。
    Sprout,
    /// 减速印记。
    Slow,
    /// 降灵印记（官方 desc_1028；曾误名「灵动印记」，CORR-BATTLE-012 更正）。
    Spirit,
    /// 星陨印记。
    Meteor,
    /// 中毒印记。
    Poison,
    /// 棘刺印记。
    Thorn,
    /// 引电（官方为独立负面效果类型，非印记；挂在 MarkType 通道同 Dart）。
    ElectricInduction,
    /// 暗涌印记。
    DarkSurge,
}

impl MarkType {
    /// 获取印记类别。
    pub fn category(&self) -> MarkCategory {
        match self {
            MarkType::Wet
            | MarkType::Dragon
            | MarkType::Charge
            | MarkType::Wind
            | MarkType::Electric
            | MarkType::Photo
            | MarkType::Attack
            | MarkType::Sprout
            | MarkType::Spirit => MarkCategory::Positive,
            MarkType::Slow
            | MarkType::Meteor
            | MarkType::Poison
            | MarkType::Thorn
            | MarkType::ElectricInduction
            | MarkType::DarkSurge => MarkCategory::Negative,
        }
    }
}

/// 队伍印记。
#[derive(Debug, Default, Clone, serde::Serialize, serde::Deserialize)]
pub struct TeamMark {
    /// 印记类型。
    pub r#type: MarkType,
    /// 层数。
    pub stacks: i32,
}