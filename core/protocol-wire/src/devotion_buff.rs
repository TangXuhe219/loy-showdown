//! 奉献 buff id 映射（ADR-368 批 1.2 · P0 协议探针）。
//!
//! 事实：
//! - 20172450..20172490 是「奉献威力/连击/中毒/能耗/吸血」五个 buff id（`effect_names_generated` 同名）；
//! - **层数在 `0x1324` 的 `BattlePerformInfo.f4 BattleBuffChange` → `f8 BattleBuffInfo.f4 stack`**
//!   （变化后层数；`f4 BuffChangeType` 1=ADD/2=CHANGE/3=REMOVE），**不在**
//!   `BattleInsidePetInfo.buffs` 快照里；
//! - 20920030..20920070「奉献1..5」在 101 局语料中 0 次出现，类型映射未取证，不做猜测。
//!
//! 本模块只做 id→语义映射；逐回合层数读取见 `examples/probe_devotion_turn.rs`。

/// 可识别的五种奉献 buff。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum DevotionBuffKind {
    Power,
    Combo,
    Poison,
    Energy,
    Lifesteal,
}

impl DevotionBuffKind {
    pub fn as_str(&self) -> &'static str {
        match self {
            DevotionBuffKind::Power => "power",
            DevotionBuffKind::Combo => "combo",
            DevotionBuffKind::Poison => "poison",
            DevotionBuffKind::Energy => "energy",
            DevotionBuffKind::Lifesteal => "lifesteal",
        }
    }
}

/// buff_id → 奉献类型；非奉献 id 返回 None。
///
/// 20920030..20920070（「奉献1..5」）暂不映射：与上述 5 类不是同一命名空间，
/// 需实机层数/效果对表后再定（L1-019 不猜）。
pub fn devotion_buff_kind(buff_id: u64) -> Option<DevotionBuffKind> {
    match buff_id {
        20172450 => Some(DevotionBuffKind::Power),
        20172460 => Some(DevotionBuffKind::Combo),
        20172470 => Some(DevotionBuffKind::Poison),
        20172480 => Some(DevotionBuffKind::Energy),
        20172490 => Some(DevotionBuffKind::Lifesteal),
        _ => None,
    }
}

/// 是否属于已识别的奉献 buff 区间（含未映射的 20920030..70 不算）。
pub fn is_devotion_buff(buff_id: u64) -> bool {
    devotion_buff_kind(buff_id).is_some()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_five_known_devotion_buffs() {
        assert_eq!(devotion_buff_kind(20172450), Some(DevotionBuffKind::Power));
        assert_eq!(devotion_buff_kind(20172460), Some(DevotionBuffKind::Combo));
        assert_eq!(devotion_buff_kind(20172470), Some(DevotionBuffKind::Poison));
        assert_eq!(devotion_buff_kind(20172480), Some(DevotionBuffKind::Energy));
        assert_eq!(devotion_buff_kind(20172490), Some(DevotionBuffKind::Lifesteal));
    }

    #[test]
    fn unverified_stack_ids_are_not_guessed() {
        // 20920030..70「奉献1..5」尚未对表，不得硬映射。
        for id in 20920030..=20920070 {
            assert_eq!(devotion_buff_kind(id), None, "id={id}");
        }
    }
}
