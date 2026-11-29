//! 协议真值回正：**胜负态判据的三态化** —— 本模块现为**再导出**（2026-11-10）。
//!
//! ## 为什么搬走
//!
//! 实机反馈 61 证明：同一判据在引擎阵亡结算（`battle-core::engine::faint_handler`）里
//! 另有一份"布尔版"，占位被当阵亡 ⇒ 唯一已知敌方精灵倒下就判负 ⇒ 引擎 `finished=true`
//! 后整局停摆。battle-core 不能依赖 boundary-common（L1-001），所以判据下沉到
//! [`battle_core::truth_winner`]，本模块只做**路径兼容的再导出**：
//! FFI/WASM 继续 `use boundary_common::truth_winner::{...}` 即拿到同一份实现（L1-016）。
//!
//! 判据、规则表与单测详见 [`battle_core::truth_winner`]。

pub use battle_core::truth_winner::{
    decide_winner_adjustment, side_alive_state, SideAliveState, WinnerAdjustment,
    LINEUP_UNREVEALED_SOURCE,
};
