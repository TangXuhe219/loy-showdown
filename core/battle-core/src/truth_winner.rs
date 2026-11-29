//! 存活/胜负态判据的**三态化**（单一实现，引擎与 FFI/WASM 边界共用）。
//!
//! ## 为什么在 battle-core
//!
//! 2026-11-10：原实现只在 `boundary-common::truth_winner`（协议真值回正层），而引擎自己的
//! 阵亡结算 [`crate::engine::faint_handler`] 仍在用布尔 `!is_placeholder && is_alive`
//! 筛替补——**同一语义两处实现**（L1-016 违反），于是出现实机反馈 61 的故障：
//! 敌方名单不可见（6 槽占位），唯一已知的迪莫倒下 → 引擎判「无可替换精灵」→ 判负
//! → `finished=true` → 引擎整局停摆 19 回合（军师全无建议）。
//! 边界层无法被 battle-core 依赖（L1-001），故判据下沉到这里，边界层改为再导出。
//!
//! ## 问题（实机 B 局 + 报错 61 实证）
//!
//! 大师以下敌方名单不可见（ADR-173 隐藏局），播种时 6 槽全是 `is_placeholder`。
//! 旧实现把「占位」当成「阵亡」：
//!
//! ```ignore
//! let alive = |s| pets[s].iter().any(|p| !p.fainted && !p.is_placeholder);
//! if alive0 && alive1 { 清 winner }
//! else if alive0 || alive1 { winner = Some(占优方) }   // ← 敌方全占位 ⇒ 判我方胜
//! ```
//!
//! ⇒ `winner=Some(0)` → `finished=true` → 引擎会话整局冻结、军师搜索 0 动作。
//! 这是 **L1-019 的典型违反：把「不知道」当成「没有」**。
//!
//! ## 判据
//!
//! 每侧三态，而不是布尔：
//!
//! | 状态 | 含义 | 可据以判胜负 |
//! |---|---|---|
//! | [`SideAliveState::Alive`] | 有真身（非占位）存活 | ✅ |
//! | [`SideAliveState::Wiped`] | **无占位** 且全部阵亡 | ✅（确定全灭） |
//! | [`SideAliveState::Unknown`] | 无真身存活但**存在占位**（真身未揭示） | ❌ **禁止判负** |
//!
//! 回正动作只有三种：清 winner / 置胜 / 保持——由 [`decide_winner_adjustment`] 单点裁定，
//! 引擎阵亡结算、wasm、ffi 共用（L1-016），禁止各自再写一套。

/// 单侧存活状态（三态）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum SideAliveState {
    /// 有真身（非占位）宠物存活。
    Alive,
    /// **无占位** 且全部阵亡 ⇒ 确定全灭。
    Wiped,
    /// 无真身存活但存在占位槽 ⇒ 该侧阵容**尚未揭示**，存活状态未知。
    Unknown,
}

/// 胜负态回正动作（由协议真值驱动，不臆断）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum WinnerAdjustment {
    /// 保持现状（双方都确定全灭 / 状态未知且无既有 winner 可清）。
    Keep,
    /// 清除既有 winner（双方仍有存活，或任一方状态未知 ⇒ 不得判负）。
    Clear,
    /// 置该侧为胜（对方**确定**全灭且本侧有存活）。
    Set(usize),
}

/// 从一侧的战斗状态推断存活三态。
///
/// 判据顺序刻意写死（防止后续"优化"再次把占位当阵亡）：
/// 1. 有非占位、非阵亡 ⇒ [`SideAliveState::Alive`]
/// 2. 否则若有占位 ⇒ [`SideAliveState::Unknown`]（**不能判负**）
/// 3. 否则 ⇒ [`SideAliveState::Wiped`]
pub fn side_alive_state(
    pets: impl Iterator<Item = (bool, bool)>, // (fainted, is_placeholder)
) -> SideAliveState {
    let mut has_placeholder = false;
    for (fainted, is_placeholder) in pets {
        if is_placeholder {
            has_placeholder = true;
            continue;
        }
        if !fainted {
            return SideAliveState::Alive;
        }
    }
    if has_placeholder {
        SideAliveState::Unknown
    } else {
        SideAliveState::Wiped
    }
}

/// 由双方三态裁定 winner 回正动作（单一实现，引擎/wasm/ffi 共用）。
///
/// 规则表：
///
/// | my \ opp | Alive | Wiped | Unknown |
/// |---|---|---|---|
/// | **Alive** | Clear | Set(my) | Clear（对手未知不判） |
/// | **Wiped** | Set(opp) | Keep | Clear（我方可判负，但对手未知 ⇒ 不臆断谁赢） |
/// | **Unknown** | Clear | Clear | Clear |
///
/// `Clear` 在"没有既有 winner"时等价于无操作——调用方按 [`WinnerAdjustment`]
/// 执行即可，不需要先查状态。
pub fn decide_winner_adjustment(
    my: SideAliveState,
    opp: SideAliveState,
) -> WinnerAdjustment {
    use SideAliveState::{Alive, Unknown, Wiped};
    match (my, opp) {
        // 双方都有真身存活 ⇒ 清掉影子仿真自死的误置（历史根因：实机 R17 起恒 17 回合）
        (Alive, Alive) => WinnerAdjustment::Clear,
        // 对手确定全灭 ⇒ 我方胜
        (Alive, Wiped) => WinnerAdjustment::Set(0),
        // 我方确定全灭 ⇒ 对手胜
        (Wiped, Alive) => WinnerAdjustment::Set(1),
        // 双方都确定全灭 ⇒ 交权威结算裁决
        (Wiped, Wiped) => WinnerAdjustment::Keep,
        // 任一方阵容未揭示 ⇒ **禁止判胜负**（L1-019）；清掉可能的误置，等协议结算
        (Unknown, _) | (_, Unknown) => WinnerAdjustment::Clear,
    }
}

/// 阵营未揭示时的暂停来源标记（`PendingSwitchRequest::source`）。
///
/// 语义 = 「该侧还有未知槽，但当前没有可换的真身」——**不是**阵亡换人请求，
/// 驱动层不得拿它去弹「选择替补」（候选为空），也不得据此判负；等阵容揭示后
/// 由 [`crate::engine::battle_engine::BattleEngine::execute_pre_action`] 自动续推。
pub const LINEUP_UNREVEALED_SOURCE: &str = "lineup_unrevealed";

#[cfg(test)]
mod tests {
    use super::*;
    use SideAliveState::{Alive, Unknown, Wiped};

    fn st(items: &[(bool, bool)]) -> SideAliveState {
        side_alive_state(items.iter().copied())
    }

    /// 核心回归：**敌方 6 槽全占位（大师以下隐藏局）不得判我方胜**。
    #[test]
    fn all_placeholder_side_is_unknown_not_wiped() {
        let opp = st(&[(false, true), (false, true), (false, true),
                       (false, true), (false, true), (false, true)]);
        assert_eq!(opp, Unknown, "全占位 = 未知，不是全灭");
        assert_eq!(
            decide_winner_adjustment(Alive, opp),
            WinnerAdjustment::Clear,
            "敌方未知时禁止置胜（turn=1 finished=true 的根因）"
        );
        // 镜像：我方占位、敌方存活 → 也不能判敌方胜
        assert_eq!(decide_winner_adjustment(opp, Alive), WinnerAdjustment::Clear);
    }

    #[test]
    fn mixed_placeholder_and_fainted_is_still_unknown() {
        // 占位 + 已阵亡的真身：没有存活真身，但仍有占位 ⇒ 未知
        assert_eq!(st(&[(true, false), (false, true)]), Unknown);
    }

    #[test]
    fn real_wiped_requires_no_placeholder() {
        // 6 只真身全部阵亡、无占位 ⇒ 确定全灭
        let wiped = st(&[(true, false), (true, false), (true, false)]);
        assert_eq!(wiped, Wiped);
        assert_eq!(decide_winner_adjustment(Alive, wiped), WinnerAdjustment::Set(0));
        assert_eq!(decide_winner_adjustment(wiped, Alive), WinnerAdjustment::Set(1));
        assert_eq!(decide_winner_adjustment(wiped, wiped), WinnerAdjustment::Keep);
    }

    #[test]
    fn alive_short_circuits_before_placeholder() {
        // 有真身存活 ⇒ Alive（占位不影响）
        assert_eq!(st(&[(false, false), (false, true)]), Alive);
        assert_eq!(decide_winner_adjustment(Alive, Alive), WinnerAdjustment::Clear);
    }

    #[test]
    fn empty_side_is_wiped() {
        // 空 pets（无占位）⇒ 确定全灭（防守性：调用方不该拿空侧来判，但语义要明确）
        assert_eq!(st(&[]), Wiped);
    }

    /// 报错 61 的最小复现：敌方唯一真身阵亡 + 5 个占位 ⇒ Unknown（不得判负）。
    #[test]
    fn report_61_single_known_pet_dead_is_unknown() {
        let enemy = st(&[
            (true, false),  // 迪莫（唯一已知，已倒下）
            (false, true),  // 未知精灵2..6
            (false, true),
            (false, true),
            (false, true),
            (false, true),
        ]);
        assert_eq!(enemy, Unknown);
        assert_eq!(
            decide_winner_adjustment(Alive, enemy),
            WinnerAdjustment::Clear,
            "唯一已知精灵倒下 ≠ 全灭；判我方胜即 61 的假终局"
        );
    }
}
