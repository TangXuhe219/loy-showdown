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

/// 奉献「累计层数」真源：**base 族 buff id**（协议 `206400x0`）→ 类型。
///
/// ★ ADR-433 D2 修订（2026-11-30 事故局 `ledger_1796024449507_925548_1` 逐帧核对）：
/// 同一帧里存在**两套编码**——
/// - `2017245x`（实例族）：每次使用 = ADD stack=1 + 同帧 REMOVE（`left_round=1`）；
///   只回答「用了几次」，**不是**游戏显示的 ×N；
/// - `206400x0`（base 族）：ADD/CHANGE 的 `sync.stack_result` 是**累计层数绝对值**，
///   与游戏内 ×N 逐一吻合（第 15 回合：威力 6 / 连击 4 / 中毒 3 / 能耗 2，用户报值同）。
///
/// 故 ×N 取 base 族 `stack_result`（单调取大）；实例族累计降为**fallback**（base 帧
/// 尚未到达时用）。`20640090` 是共享计数（全奉献总层），不映射到五类。
pub fn devotion_base_kind(buff_id: u64) -> Option<DevotionBuffKind> {
    match buff_id {
        20640010 => Some(DevotionBuffKind::Power),
        20640020 => Some(DevotionBuffKind::Combo),
        20640030 => Some(DevotionBuffKind::Poison),
        20640040 => Some(DevotionBuffKind::Energy),
        20640050 => Some(DevotionBuffKind::Lifesteal),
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

    /// ADR-433 D2 修订：base 族 `206400x0` = 游戏内 ×N 的累计层数真源。
    #[test]
    fn maps_base_family_cumulative_stacks() {
        assert_eq!(devotion_base_kind(20640010), Some(DevotionBuffKind::Power));
        assert_eq!(devotion_base_kind(20640020), Some(DevotionBuffKind::Combo));
        assert_eq!(devotion_base_kind(20640030), Some(DevotionBuffKind::Poison));
        assert_eq!(devotion_base_kind(20640040), Some(DevotionBuffKind::Energy));
        assert_eq!(devotion_base_kind(20640050), Some(DevotionBuffKind::Lifesteal));
        // 20640090 = 全奉献共享计数（事故局到 21），不属于五类，不猜。
        assert_eq!(devotion_base_kind(20640090), None);
        assert_eq!(devotion_base_kind(20172450), None, "实例族不是 base 族");
    }
}
