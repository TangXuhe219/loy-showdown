//! `desync_guard` —— 引擎↔协议回合失同步的**对账与分级自愈决策**（ADR-306 W2 唯一实现）。
//!
//! ## 为什么存在
//!
//! FB-58 判例：协议打到回合 20，引擎自 04:59:54 起 `引擎=off`（`sessionTrace.engineTurn`
//! 冻结在 11，`flag=state_turn_desync`）→ 军师停发、信念连拒、面板空转，**整局弃管**。
//! 根因不是「某处算错」，而是：引擎与协议没有任何**逐收束点对账**，一旦落后就永久落后，
//! 且没有界（要么静默出无意义建议，要么整局丢弃）。
//!
//! 本模块只做**决策**（`Ok / Degrade`），不碰任何平台状态：
//! - 输入：引擎回合、协议回合、时刻；
//! - 输出：该吞哪个动作 + 留痕条目。
//!
//! 执行方（FFI / WASM）按 verdict 调用各自既有的真值注入 / 停发通道——**决策单点，
//! 执行平台化**（L1-003 / L1-016）。
//!
//! ## 两态判定 + 自愈窗口（ADR-459 D3，取代 ADR-306 §7 D2 的 Reinject/Rebuild）
//!
//! | level | 含义 | 执行方动作 |
//! |---|---|---|
//! | `Ok` | 在容忍带内，或仍处自愈窗口（`heal_attempts < max`） | 窗口内 `reason` 非空 ⇒ 走既有真值注入通道重锚 |
//! | `Degrade` | 连续 `max_heal_attempts` 次偏离仍未收敛 | **停发建议** + 显式原因（禁止静默出建议） |
//!
//! `Reinject` / `Rebuild` 已删除（ADR-459 §6 拍板）：全仓无执行方，只计数不落动作；
//! 重锚走「truth 快照重锚」单点（D3），不再保留第二套恢复路径。自愈窗口的语义保留在
//! `reason`（`engine_behind` / `engine_ahead`）+ `heal_attempts`，平台据此触发既有
//! 真值注入，不新增通道。
//!
//! ## 口径纪律
//!
//! - **容忍带**：`|Δ| ≤ tolerance`（默认 0）直接 Ok。`|Δ| = 1` 属在途批次瞬态
//!   （CORR-RECOG-046 晚到批会让引擎短暂领先/落后 1 回合），需**连续 `lag_limit` 个
//!   收束点**仍未收敛才动作；`|Δ| ≥ 2` 立即动作（不再等）。
//! - **不用定时器**：只在回合收束点调用（CORR-BATTLE-049 的 3s tick 事故判例）。
//! - **降级可按决策点恢复**：连续 `RECOVER_STREAK_REQUIRED` 次回到容忍带即解除降级
//!   （2026-11-13 局7 P4；ADR-459 把「单次追上即恢复」改为「连续 2 次」防抖）。
//!   缺状态字段（冷却/蓄力）由上层 `state_incomplete` 逐决策点降级，**不由本守卫冒充补齐**。
//! - **留痕有界**：trace 是环形缓冲（默认 16 条），供 sessionTrace / W3 夹具回放。

use std::collections::VecDeque;

use serde::Serialize;

/// 容忍带（回合数）：`0` = 只有完全相等才算 Ok。
///
/// 差 1 不进容忍带而是进「连续观察」通道（`lag_limit` 个收束点仍差 1 才动作）——
/// 单点差 1 是协议晚到批的正常瞬态（CORR-RECOG-046），连续差 1 才是真落后。
pub const DEFAULT_TOLERANCE_ROUNDS: i64 = 0;
/// `|Δ| = tolerance + 1` 需连续多少个收束点未收敛才动作。
pub const DEFAULT_LAG_LIMIT: u32 = 2;
/// 连续自愈次数上限（超过 ⇒ 降级）。
pub const DEFAULT_MAX_HEAL_ATTEMPTS: u32 = 2;
/// 降级后连续多少次回到容忍带才恢复（防「单次追上」抖动）。
pub const RECOVER_STREAK_REQUIRED: u32 = 2;
/// 留痕环形缓冲容量。
pub const TRACE_CAPACITY: usize = 16;

/// 对账结论。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum DesyncLevel {
    Ok,
    Degrade,
}

/// 原因码（消费端 i18n；Rust 不写文案）。
pub const REASON_NONE: &str = "";
pub const REASON_ENGINE_BEHIND: &str = "engine_behind";
pub const REASON_ENGINE_AHEAD: &str = "engine_ahead";
pub const REASON_HEAL_EXHAUSTED: &str = "heal_exhausted";
/// 2026-11-13 局7 P4：连续 2 次回到容忍带 ⇒ 解除降级（状态恢复就恢复给建议）。
pub const REASON_RECOVERED: &str = "recovered";

/// 单次对账结论（带留痕字段）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DesyncDecision {
    pub level: DesyncLevel,
    pub reason: &'static str,
    pub engine_turn: i64,
    pub protocol_round: i64,
    /// `engine - protocol`（正 = 引擎领先）。
    pub delta: i64,
    /// 本次已尝试的自愈次数（含本次）。
    pub heal_attempts: u32,
    /// 连续「离线容忍带 1 回合」的收束点计数。
    pub lag_streak: u32,
    /// 本局当前是否已降级（可恢复；连续 [`RECOVER_STREAK_REQUIRED`] 次回容忍带即解除）。
    pub degraded: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct TraceEntry {
    at_usec: u64,
    engine_turn: i64,
    protocol_round: i64,
    delta: i64,
    level: DesyncLevel,
    reason: &'static str,
}

/// 失同步守卫（纯内存；每场对局一个实例，新局 reset）。
#[derive(Debug)]
pub struct DesyncGuard {
    tolerance: i64,
    lag_limit: u32,
    max_heal_attempts: u32,
    lag_streak: u32,
    /// 连续「差 1」的方向（-1 引擎落后 / +1 引擎领先 / 0 无）。
    lag_dir: i8,
    heal_attempts: u32,
    degraded: bool,
    /// 连续回到容忍带的次数（降级后用于判定恢复；局7 P4）。
    recover_streak: u32,
    last: Option<DesyncDecision>,
    trace: VecDeque<TraceEntry>,
}

impl Default for DesyncGuard {
    fn default() -> Self {
        Self::new()
    }
}

impl DesyncGuard {
    pub fn new() -> Self {
        Self::with_params(
            DEFAULT_TOLERANCE_ROUNDS,
            DEFAULT_LAG_LIMIT,
            DEFAULT_MAX_HEAL_ATTEMPTS,
        )
    }

    pub fn with_params(tolerance: i64, lag_limit: u32, max_heal_attempts: u32) -> Self {
        Self {
            tolerance: tolerance.max(0),
            lag_limit: lag_limit.max(1),
            max_heal_attempts: max_heal_attempts.max(1),
            lag_streak: 0,
            lag_dir: 0,
            heal_attempts: 0,
            degraded: false,
            recover_streak: 0,
            last: None,
            trace: VecDeque::with_capacity(TRACE_CAPACITY),
        }
    }

    /// 新局：清空全部状态（**降级不跨局**）。
    pub fn reset(&mut self) {
        self.lag_streak = 0;
        self.lag_dir = 0;
        self.heal_attempts = 0;
        self.degraded = false;
        self.last = None;
        self.trace.clear();
    }

    pub fn is_degraded(&self) -> bool {
        self.degraded
    }

    /// 最近一次结论（无对账时 None）。
    pub fn last(&self) -> Option<&DesyncDecision> {
        self.last.as_ref()
    }

    /// 回合收束点对账（**只在此调用**，不用定时器）。
    ///
    /// `engine_turn` 与 `protocol_round` 必须是**同一口径的回合指针**（都用「下一回合」或
    /// 都用「最后收束」）。平台侧拿到的通常是「引擎 turn（下一回合）+ 协议最后收束回合」，
    /// 请走 [`Self::observe_round_close`]，不要直接调本方法——两者差 1 是编号口径差，
    /// 不是失同步（2026-11-10 实机：Δ 恒为 1 ⇒ 第 4 回合整局误降级）。
    ///
    /// 返回的 level 由执行方落实；自愈窗口内 `reason` 非空但 level 仍为 `Ok`
    /// （平台据此走既有真值注入通道重锚），超出上限才 `Degrade`。
    pub fn observe(&mut self, engine_turn: i64, protocol_round: i64, at_usec: u64) -> DesyncDecision {
        let delta = engine_turn.saturating_sub(protocol_round);
        self.observe_delta(delta, engine_turn, protocol_round, at_usec)
    }

    /// **回合收束点对账（跨端统一入口，L1-016 单点归一）**。
    ///
    /// 引擎 `turn` 是「下一回合指针」（执行完第 N 回合后 = N+1），协议 `roundNo` 是
    /// 「最后已收束回合」（= N）——两者语义不同，直接相减恒得 +1，会被本守卫误判成
    /// 连续失同步并粘性降级。此处统一把协议侧 +1 归到「下一回合」再比较。
    ///
    /// `engine_turn` = 引擎当前 turn；`last_closed_round` = 协议最后收束回合。
    /// 决策里回执的 `protocol_round` 仍是**原始收束回合**（日志可读，不偷偷改口径）。
    pub fn observe_round_close(
        &mut self,
        engine_turn: i64,
        last_closed_round: i64,
        at_usec: u64,
    ) -> DesyncDecision {
        // 协议「最后收束 N」⇔ 引擎「即将执行 N+1」；引擎已执行完 N ⇒ turn = N+1 ⇒ Δ=0。
        let delta = engine_turn.saturating_sub(last_closed_round.saturating_add(1));
        self.observe_delta(delta, engine_turn, last_closed_round, at_usec)
    }

    fn observe_delta(
        &mut self,
        delta: i64,
        engine_turn: i64,
        protocol_round: i64,
        at_usec: u64,
    ) -> DesyncDecision {
        let abs = delta.abs();

        // ★ 2026-11-13 局7 P4：**降级可恢复**。
        //
        // 旧实现 `degraded` 一旦置位即粘性终态（只有新局 battle_start 才清）⇒ 实机
        // 「引擎一度落后触发降级，后来追平了军师也不恢复、整局停发」，与守卫目的
        // （保证建议基于可信状态）相反：状态恢复就该恢复建议。
        // 现规则：连续 2 次对账都回到容忍带 ⇒ 解除降级、清零自愈计数（再给一次自愈机会）。
        if self.degraded {
            if abs <= self.tolerance {
                self.recover_streak = self.recover_streak.saturating_add(1);
                if self.recover_streak >= RECOVER_STREAK_REQUIRED {
                    self.degraded = false;
                    self.heal_attempts = 0;
                    self.lag_streak = 0;
                    self.lag_dir = 0;
                    self.recover_streak = 0;
                    let decision = DesyncDecision {
                        level: DesyncLevel::Ok,
                        reason: REASON_RECOVERED,
                        engine_turn,
                        protocol_round,
                        delta,
                        heal_attempts: 0,
                        lag_streak: 0,
                        degraded: false,
                    };
                    self.push_trace(at_usec, &decision);
                    self.last = Some(decision.clone());
                    return decision;
                }
            } else {
                self.recover_streak = 0;
            }
        }

        let (level, reason) = if self.degraded {
            (DesyncLevel::Degrade, REASON_HEAL_EXHAUSTED)
        } else if abs <= self.tolerance {
            // 回到容忍带：清连续计数；自愈计数保持（本局已经动过几次手术是事实）。
            self.lag_streak = 0;
            self.lag_dir = 0;
            (DesyncLevel::Ok, REASON_NONE)
        } else if abs == self.tolerance + 1 {
            // 差 1：可能是在途批次（协议晚到）——连续 lag_limit 个**同方向**收束点
            // 都没收敛才算失同步（方向翻转说明是抖动，不是稳定落后）。
            let dir: i8 = if delta < 0 { -1 } else { 1 };
            self.lag_streak = if self.lag_dir == dir {
                self.lag_streak.saturating_add(1)
            } else {
                self.lag_dir = dir;
                1
            };
            if self.lag_streak < self.lag_limit {
                (DesyncLevel::Ok, REASON_NONE)
            } else {
                self.escalate(delta)
            }
        } else {
            // 差 ≥ 2：立即动作，不再等。
            self.escalate(delta)
        };

        let decision = DesyncDecision {
            level,
            reason,
            engine_turn,
            protocol_round,
            delta,
            heal_attempts: self.heal_attempts,
            lag_streak: self.lag_streak,
            degraded: self.degraded,
        };
        if level != DesyncLevel::Ok || reason != REASON_NONE {
            self.push_trace(at_usec, &decision);
        }
        self.last = Some(decision.clone());
        decision
    }

    /// 升级路径（ADR-459 D3：两态）。
    ///
    /// 自愈窗口内（`heal_attempts < max`）**不停发**，只递增计数并回传
    /// `engine_behind` / `engine_ahead`——平台按既有真值注入通道重锚（不新增恢复路径）。
    /// 窗口用尽仍偏离 ⇒ 置 `degraded` 并返回 `Degrade`（停发建议）。
    fn escalate(&mut self, delta: i64) -> (DesyncLevel, &'static str) {
        if self.heal_attempts >= self.max_heal_attempts {
            self.degraded = true;
            return (DesyncLevel::Degrade, REASON_HEAL_EXHAUSTED);
        }
        self.heal_attempts = self.heal_attempts.saturating_add(1);
        let reason = if delta < 0 { REASON_ENGINE_BEHIND } else { REASON_ENGINE_AHEAD };
        (DesyncLevel::Ok, reason)
    }

    fn push_trace(&mut self, at_usec: u64, d: &DesyncDecision) {
        if self.trace.len() == TRACE_CAPACITY {
            self.trace.pop_front();
        }
        self.trace.push_back(TraceEntry {
            at_usec,
            engine_turn: d.engine_turn,
            protocol_round: d.protocol_round,
            delta: d.delta,
            level: d.level,
            reason: d.reason,
        });
    }

    /// 快照 JSON（sessionTrace / 面板诊断消费）。
    pub fn snapshot_json(&self) -> String {
        #[derive(Serialize)]
        #[serde(rename_all = "camelCase")]
        struct Snap<'a> {
            delta: i64,
            level: &'a str,
            reason: &'a str,
            engine_turn: i64,
            protocol_round: i64,
            degraded: bool,
            heal_attempts: u32,
            lag_streak: u32,
            trace: Vec<&'a TraceEntry>,
        }
        let (delta, level, reason, engine_turn, protocol_round) = match self.last.as_ref() {
            Some(d) => (
                d.delta,
                level_code(d.level),
                d.reason,
                d.engine_turn,
                d.protocol_round,
            ),
            None => (0, "ok", REASON_NONE, 0, 0),
        };
        let snap = Snap {
            delta,
            level,
            reason,
            engine_turn,
            protocol_round,
            degraded: self.degraded,
            heal_attempts: self.heal_attempts,
            lag_streak: self.lag_streak,
            trace: self.trace.iter().collect(),
        };
        serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string())
    }
}

fn level_code(level: DesyncLevel) -> &'static str {
    match level {
        DesyncLevel::Ok => "ok",
        DesyncLevel::Degrade => "degrade",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exact_match_is_ok() {
        let mut g = DesyncGuard::new();
        assert_eq!(g.observe(5, 5, 1).level, DesyncLevel::Ok);
        assert_eq!(g.observe(6, 6, 2).level, DesyncLevel::Ok);
        assert_eq!(g.observe(30, 30, 3).level, DesyncLevel::Ok);
        assert!(!g.is_degraded());
    }

    /// 2026-11-10 实机回归（Windows 1.0.28 整局误降级）：
    /// 引擎 turn 是「下一回合指针」、协议 roundNo 是「最后收束回合」——正常对局每一次
    /// 收束点都满足 `engine_turn == last_closed + 1`，必须恒判 Ok，不得累计 streak。
    #[test]
    fn round_close_offset_by_one_is_ok_and_never_degrades() {
        let mut g = DesyncGuard::new();
        // 实机日志序列（16:45:11 起）：引擎 3/4/5/9/17/29 vs 协议 2/3/4/8/16/28。
        for (engine, closed) in [(3, 2), (4, 3), (5, 4), (9, 8), (17, 16), (29, 28)] {
            let d = g.observe_round_close(engine, closed, 1);
            assert_eq!(d.level, DesyncLevel::Ok, "engine={engine} closed={closed} 应判 Ok");
            assert_eq!(d.delta, 0);
            assert_eq!(d.lag_streak, 0, "正常口径差不累计连续计数");
        }
        assert!(!g.is_degraded(), "口径差 1 不得导致降级");
    }

    /// 归一后仍能抓真失同步：
    /// - 引擎执行完第 10 回合、协议只收束到 7（真落后 2 回合）⇒ 立即进入自愈窗口；
    /// - 真落后 1 回合（协议连续两个收束点都没追上）⇒ 第 2 个点才动作（在途批容忍）。
    #[test]
    fn round_close_real_lag_still_escalates() {
        let mut g = DesyncGuard::new();
        let d = g.observe_round_close(10, 7, 1);
        assert_eq!(d.level, DesyncLevel::Ok, "自愈窗口内不停发");
        assert_eq!(d.reason, REASON_ENGINE_AHEAD);
        assert_eq!(d.heal_attempts, 1);
        assert_eq!(d.delta, 2);

        let mut g = DesyncGuard::new();
        assert_eq!(g.observe_round_close(9, 7, 1).level, DesyncLevel::Ok, "单点在途批容忍");
        let d = g.observe_round_close(9, 7, 2);
        assert_eq!(d.reason, REASON_ENGINE_AHEAD, "连续两点仍未收敛 ⇒ 自愈窗口动作");
        assert_eq!(d.heal_attempts, 1);
        assert_eq!(d.delta, 1);
    }

    #[test]
    fn delta1_first_point_is_still_ok() {
        // 单点差 1 = 协议晚到批的正常瞬态，不得立刻动手。
        let mut g = DesyncGuard::new();
        assert_eq!(g.observe(5, 6, 1).level, DesyncLevel::Ok);
        assert_eq!(g.observe(6, 5, 2).level, DesyncLevel::Ok); // 方向翻转也是新观察
        assert_eq!(g.observe(7, 7, 3).level, DesyncLevel::Ok); // 收敛
        assert!(!g.is_degraded());
    }

    #[test]
    fn delta1_requires_two_consecutive_points() {
        // 协议晚到批：连续 1 次偏离不动作，第 2 个收束点仍未收敛才进自愈窗口。
        let mut g = DesyncGuard::new();
        assert_eq!(g.observe(5, 6, 1).level, DesyncLevel::Ok);
        let d = g.observe(5, 6, 2);
        assert_eq!(d.level, DesyncLevel::Ok, "自愈窗口内不停发");
        assert_eq!(d.reason, REASON_ENGINE_BEHIND);
        assert_eq!(d.heal_attempts, 1);
    }

    #[test]
    fn delta2_is_immediate() {
        let mut g = DesyncGuard::new();
        let d = g.observe(11, 20, 1);
        assert_eq!(d.level, DesyncLevel::Ok, "首偏离进自愈窗口");
        assert_eq!(d.reason, REASON_ENGINE_BEHIND);
        assert_eq!(d.heal_attempts, 1);
        assert_eq!(d.delta, -9);
    }

    #[test]
    fn engine_ahead_reason() {
        let mut g = DesyncGuard::new();
        let d = g.observe(9, 3, 1);
        assert_eq!(d.reason, REASON_ENGINE_AHEAD);
        assert_eq!(d.delta, 6);
    }

    #[test]
    fn heal_window_then_degrade() {
        let mut g = DesyncGuard::new();
        let d1 = g.observe(11, 20, 1);
        assert_eq!(d1.level, DesyncLevel::Ok, "第 1 次偏离：自愈窗口");
        assert_eq!(d1.heal_attempts, 1);
        // 重注入后仍偏离（下一收束点）。
        let d2 = g.observe(11, 21, 2);
        assert_eq!(d2.level, DesyncLevel::Ok, "第 2 次偏离：窗口用尽前不停发");
        assert_eq!(d2.heal_attempts, 2);
        // 窗口用尽仍偏离 ⇒ 降级。
        let d = g.observe(11, 22, 3);
        assert_eq!(d.level, DesyncLevel::Degrade);
        assert_eq!(d.reason, REASON_HEAL_EXHAUSTED);
        assert!(g.is_degraded());
    }

    #[test]
    fn single_ok_after_degrade_keeps_degraded() {
        let mut g = DesyncGuard::new();
        g.observe(11, 20, 1);
        g.observe(11, 21, 2);
        g.observe(11, 22, 3);
        assert!(g.is_degraded());
        // 2026-11-13 局7 P4 语义：**单次**追上不恢复（防抖；错过的回合效果仍缺失，
        // 需要"连续 2 次 ok"证明状态已稳定）——见 `degrade_recovers_after_two_ok_samples`。
        let d = g.observe(22, 22, 4);
        assert_eq!(d.level, DesyncLevel::Degrade);
        assert!(d.degraded);
    }

    #[test]
    fn reset_clears_degraded_between_battles() {
        let mut g = DesyncGuard::new();
        g.observe(11, 20, 1);
        g.observe(11, 21, 2);
        g.observe(11, 22, 3);
        assert!(g.is_degraded());
        g.reset();
        assert!(!g.is_degraded());
        assert_eq!(g.observe(0, 0, 10).level, DesyncLevel::Ok);
        let json = g.snapshot_json();
        assert!(json.contains("\"degraded\":false"));
        assert!(json.contains("\"trace\":[]"));
    }

    #[test]
    fn convergence_clears_lag_streak() {
        let mut g = DesyncGuard::new();
        assert_eq!(g.observe(5, 6, 1).level, DesyncLevel::Ok); // streak=1
        assert_eq!(g.observe(6, 6, 2).level, DesyncLevel::Ok); // 收敛 ⇒ streak=0
        assert_eq!(g.observe(6, 7, 3).level, DesyncLevel::Ok); // streak=1，不触发
    }

    #[test]
    fn trace_is_bounded() {
        let mut g = DesyncGuard::new();
        for i in 0..40 {
            g.observe(0, 10, i as u64);
        }
        let json = g.snapshot_json();
        let count = json.matches("\"atUsec\"").count();
        assert!(count <= TRACE_CAPACITY, "trace={count}");
        assert!(count > 0);
    }

    #[test]
    fn json_shape() {
        let mut g = DesyncGuard::new();
        g.observe(11, 20, 1234);
        let json = g.snapshot_json();
        assert!(json.contains("\"level\":\"ok\""));
        assert!(json.contains("\"reason\":\"engine_behind\""), "自愈窗口 reason 非空供平台重锚");
        assert!(json.contains("\"healAttempts\":1"));
        assert!(json.contains("\"engineTurn\":11"));
    }

    /// 局7 P4 守卫：**降级不是终态**——连续 2 次回到容忍带即恢复。
    /// 反例（实机）：引擎一度落后触发降级，之后追平了军师仍整局停发。
    #[test]
    fn degrade_recovers_after_two_ok_samples() {
        let mut g = DesyncGuard::new();
        // 连续大幅落后（引擎 5 / 协议 20..22）⇒ 自愈窗口 ×2 → Degrade
        for i in 0..3 {
            let _ = g.observe_round_close(5, 20 + i, 1_000 + i as u64);
        }
        let d0 = g.observe_round_close(5, 22, 9_999);
        assert_eq!(d0.level, DesyncLevel::Degrade, "3 次大规模落后后应已降级");
        // 对齐样本 = 引擎 turn == 最后收束回合 + 1（协议 29 ⇒ 引擎 30）
        let d1 = g.observe_round_close(30, 29, 10_000);
        assert_eq!(d1.level, DesyncLevel::Degrade, "单次 ok 不恢复（防抖）");
        let d2 = g.observe_round_close(30, 29, 10_001);
        assert_eq!(d2.level, DesyncLevel::Ok, "连续 2 次 ok 必须恢复");
        assert_eq!(d2.reason, REASON_RECOVERED);
        assert!(!d2.degraded, "恢复后 degraded 应为 false");
        assert_eq!(d2.heal_attempts, 0, "恢复后自愈计数清零");
    }
}
