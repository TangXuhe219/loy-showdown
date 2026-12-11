//! 对局记录契约层（ADR-293 P0-1 / ADR-085 D2 预留位）。
//!
//! ## 实际实现效果
//! - [`DecisionSnapshot`]：**逐回合一个决策点**的完整快照——当时有哪些合法动作、
//!   军师建议了什么（含停发与技能面来源）、LLM 拿到了什么输出了什么、玩家最终选了什么、
//!   以及引擎/数据版本戳。序列化形态即跨端契约 `decision_snapshot/v1`。
//! - [`DecisionSnapshot::validate`]：把 ADR-293 §5 的硬约束（G1~G5）落成机械校验，
//!   阻断项用于服务端拒收与单测闸门；非阻断项（`chosen_not_legal` 等）只告警。
//! - [`DecisionSnapshot::shadow_review`]：赛后对拍，输出**三态**判定
//!   `rated` / `unrated` / `advice_absent`，禁止用 0 或 50% 填充未知（L1-019）。
//!
//! ## 为什么单独成 crate 且零内部依赖
//! 四端共同消费同一份 JSON：Windows 账本 sidecar、Android、Web 回放、服务端存储。
//! 只解析 JSON 的一端不该被拖入 battle-ai 整条推理栈；同时本 crate 处于依赖图最底层，
//! 将来 battle-ai 若要自录决策也不会形成环（L1-016 隔离变化点）。
//!
//! ## 单位约定（必读）
//! 所有胜率相关数值一律为**胜率小数**（0..1）：`0.032` = 3.2 个百分点。
//! 字段名刻意不带 `_pp` 后缀——「存小数 + 名带 pp + 展示直接打印」是 ×100 漏乘的
//! 经典来源，此处用命名把单位钉死（与 `ActionRecommendationOut::action_win_rate_deltas`
//! 的既有口径一致）。
//!
//! ## 不做
//! 无 IO、无平台依赖、不引用 AI/引擎类型、不存自由文本理由（P3 再议，见 ADR-293 §8）。

/// 逐帧回放闸的帧序列契约 + 纯比对器（RM 线 1a；零引擎依赖）。
pub mod frame_diff;
mod review;
pub mod session_replay;
mod types;
mod validate;

pub use frame_diff::{compare_frames, Frame, FrameDiff, Mismatch};
pub use review::{ShadowTurnVerdict, ShadowVerdictState};
pub use session_replay::{
    ActionKind, ActionRecord, Comparable, EnergyInit, HpObs, Initial, Measurement, Meta, PetSeed,
    Provenance, SessionReplay, SideSeed, SkillSeed, SlotRef, Stats6, TurnObserved, TurnRecord,
    TypeChart, SCHEMA as BATTLE_SESSION_REPLAY_SCHEMA,
};
pub use types::{
    ActionValue, ActiveFacts, ActivePetFact, AdviceSnapshot, BattleRef, BattleSource, ChosenAction,
    ChosenSource, DecisionAction, DecisionSnapshot, DecisionWindow, FactLayer, FactSource,
    LlmDecision, LlmMode, LlmStatus, SkillFaceSource, SnapshotStamp,
};
pub use validate::{Violation, ViolationKind};

/// 契约版本标识（写入每条快照的 `schema` 字段；消费端按此分流）。
pub const DECISION_SNAPSHOT_SCHEMA: &str = "decision_snapshot/v1";

#[cfg(test)]
mod tests;
