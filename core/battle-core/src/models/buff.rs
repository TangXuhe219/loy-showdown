/// Buff key 枚举。
///
/// 对应 Dart 端的 sealed class [BuffKey] 体系，统一表示增益/减益/常驻/特性效果。
#[derive(Debug, Clone, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum BuffKey {
    /// 能力阶段增益（物攻/魔攻/物防/魔防/速度/威力）。
    Typed {
        buff_type: BuffType,
        halved: bool,
        source: Option<String>,
        from_trait: bool,
    },
    /// 正向增益（攻击上升/防御上升等）。
    Positive {
        positive_type: PositiveBuffType,
        halved: bool,
        per_stack_value: i32,
        element_type: Option<String>,
        only_attack: bool,
        source: Option<String>,
        from_trait: bool,
    },
    /// 负向减益（攻击下降/防御下降等）。
    Negative {
        negative_type: NegativeBuffType,
        per_stack_value: i32,
        only_attack: bool,
    },
    /// 特性复合效果 key。
    Trait {
        effect_name: String,
        variant: Option<String>,
    },
    /// 常驻效果 key。
    Permanent {
        effect_name: String,
    },
}

/// Buff 类型（能力阶段）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum BuffType {
    Attack,
    MagicAttack,
    Defense,
    MagicDefense,
    Speed,
    Power,
    Vampirism,
    CostReduction,
    CostIncrease,
    HitCount,
    HitCountDouble,
}

/// 正向 Buff 子类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum PositiveBuffType {
    AttackUp,
    MagicAttackUp,
    DefenseUp,
    MagicDefenseUp,
    SpeedUp,
    PowerUp,
    PowerUpPercent,
    Vampirism,
    CostDown,
    HitCountUp,
    HitCountDouble,
}

/// 负向 Buff 子类型。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, serde::Serialize, serde::Deserialize)]
pub enum NegativeBuffType {
    AttackDown,
    MagicAttackDown,
    DefenseDown,
    MagicDefenseDown,
    SpeedDown,
    PowerDown,
    CostUp,
    HitCountDown,
    Poison,
    Burn,
    Freeze,
    Parasite,
    Stun,
}

/// Buff 极性标签。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
pub enum BuffPolarity {
    Positive,
    Negative,
    Permanent,
    Neutral,
}

/// Buff 条目。
///
/// 对应 Dart 端的 [BuffEntry]，含层数 + 极性标签 + 可选寄生来源。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct BuffEntry {
    /// 层数。
    pub stacks: i32,
    /// 极性。
    pub polarity: BuffPolarity,
    /// 寄生来源精灵 ID（仅寄生类型有意义）。
    pub parasite_source: Option<String>,
    /// 剩余持续回合数（None = 永久）。
    pub duration: Option<i32>,
}

impl BuffEntry {
    /// 创建正向条目。
    pub fn positive(stacks: i32) -> Self {
        Self {
            stacks,
            polarity: BuffPolarity::Positive,
            parasite_source: None,
            duration: None,
        }
    }

    /// 创建负向条目。
    pub fn negative(stacks: i32) -> Self {
        Self {
            stacks,
            polarity: BuffPolarity::Negative,
            parasite_source: None,
            duration: None,
        }
    }

    /// 创建常驻条目。
    pub fn permanent(stacks: i32) -> Self {
        Self {
            stacks,
            polarity: BuffPolarity::Permanent,
            parasite_source: None,
            duration: None,
        }
    }
}