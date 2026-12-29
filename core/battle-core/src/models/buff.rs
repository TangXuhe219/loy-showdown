// JSON object keys must be strings. Preserve every field of composite buff keys.
pub mod json_buffs {
    use super::{BuffEntry, BuffKey};
    use serde::{Deserialize, Deserializer, Serialize, Serializer};
    use std::collections::{BTreeMap, HashMap};
    type Buffs = HashMap<BuffKey, BuffEntry>;

    pub fn serialize<S: Serializer>(map: &Buffs, s: S) -> Result<S::Ok, S::Error> {
        map.iter().map(|(k,v)| serde_json::to_string(k).map(|key| (key,v)))
            .collect::<Result<BTreeMap<_,_>,_>>().map_err(serde::ser::Error::custom)?.serialize(s)
    }
    pub fn deserialize<'de,D: Deserializer<'de>>(d: D) -> Result<Buffs,D::Error> {
        BTreeMap::<String,BuffEntry>::deserialize(d)?.into_iter()
            .map(|(k,v)| serde_json::from_str(&k).map(|key| (key,v)).map_err(serde::de::Error::custom)).collect()
    }
    #[derive(Serialize, Deserialize)]
    struct Wrapped(#[serde(with="super::json_buffs")] Buffs);
    pub mod optional {
        use super::*;
        /// Some 分支的载体：与 Wrapped 的字段级 `with` 同一条序列化路径（写 map）。
        struct SomeBuffs<'a>(&'a Buffs);
        impl Serialize for SomeBuffs<'_> {
            fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
                super::serialize(self.0, s)
            }
        }
        /// 必须与 `deserialize`（经 `Option::<Wrapped>`）对称：Some 走 `serialize_some`，
        /// 由格式的 Option 编解码写入/读取选项标记。此前 Some 直接写 map、解码却先读标记，
        /// 在 JSON（自描述）下看不出来，在 postcard（ADR-460 快照通道）下必报
        /// `DeserializeBadOption`。
        pub fn serialize<S: Serializer>(map: &Option<Buffs>, s: S) -> Result<S::Ok,S::Error> {
            match map { Some(m) => s.serialize_some(&SomeBuffs(m)), None => s.serialize_none() }
        }
        pub fn deserialize<'de,D: Deserializer<'de>>(d: D) -> Result<Option<Buffs>,D::Error> {
            Ok(Option::<Wrapped>::deserialize(d)?.map(|m|m.0))
        }
    }
}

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

/// 速度能力等级每层固定值（±10/层）。
///
/// 与引擎 `effective_stats` 的速度能力等级固定值通道同单位，由
/// [`speed_stage_flat_delta`] 单点消费（ADR-588：belief 先手反解与引擎同源，禁另写算术）。
pub const SPEED_STAGE_FLAT_PER_LAYER: i32 = 10;

/// 速度能力等级净层数 → 固定值增量（攻/防走百分比通道，速度走固定值通道）。
///
/// `stacks` = 带符号净层数（升为正、降为负）；`halved` = 棱镜球/绝缘球等减半通道
/// （向零截断，与引擎既有 `~/` 语义一致）。单点复用方：
/// - 引擎 `PetBattleState::effective_stat_parts_mode` 的 `speed_stage_flat`；
/// - belief 先手反解 `belief_observation::observe_speed_candidates`（ADR-588 §3）。
pub fn speed_stage_flat_delta(stacks: i32, halved: bool) -> i64 {
    let delta = SPEED_STAGE_FLAT_PER_LAYER as i64 * stacks as i64;
    if halved {
        delta / 2
    } else {
        delta
    }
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

#[cfg(test)]
mod json_roundtrip {
    use super::*;
    use crate::models::pet_battle_state::PetBattleState;

    #[test]
    fn json_roundtrips_distinct_buff_sources() {
        let mut pet = PetBattleState::default();
        for (source, count) in [("first", 2), ("second", 3)] {
            let key = BuffKey::Typed {
                buff_type: BuffType::Speed,
                halved: false,
                source: Some(source.to_owned()),
                from_trait: false,
            };
            pet.buffs.insert(key, BuffEntry::positive(count));
        }
        let json = serde_json::to_string(&pet).unwrap();
        let restored: PetBattleState = serde_json::from_str(&json).unwrap();
        assert_eq!(restored.buffs.len(), 2);
        for (key, entry) in &pet.buffs {
            assert_eq!(restored.buffs[key].stacks, entry.stacks);
        }
    }
}
