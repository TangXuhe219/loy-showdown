//! `capture_health` —— 采集/协议通道健康状态机（**ADR-306 W1 唯一实现**）。
//!
//! ## 为什么存在
//!
//! FB-56/57 判例：本地流量采集适配器整局零包（`ps_recv=0` 持续 8h），协议通道从未建立，
//! 但面板恒显「对账：无差异」——**两边全空的平凡真冒充正常**。用户读成「软件显示正常但
//! 没数据 = 软件坏了」。这是 L1-019 诚实降级在**通道域**的缺位。
//!
//! 修复前该判定长在平台层，且是两份：
//! - Windows `assistantCaptureHealth.ts`（`totalFrames == 0` + 视觉战斗帧时效）；
//! - Android `ProtocolCaptureVpnService`（`captureStalled` / `protocolSilent`，
//!   且 `protocolSilent` 依赖协议自身能进 BATTLE 态——通道一死反而永不触发）。
//!
//! 同一语义两套判据必然漂移（L1-016），且 Android 那份在「通道从头就死」场景**结构性失效**。
//! 本模块把它收成唯一实现：输入 = 平台喂的**事实**（帧计数 / 协议消息号 / 对局场景提示），
//! 输出 = 三态健康 + 原因码。平台只做两件事：喂数据、按状态渲染（L1-003 / L1-012）。
//!
//! ## 三态与原因码
//!
//! | state | reason | 判据 |
//! |---|---|---|
//! | `idle` | — | 采集未起 / 不在对局场景：**不适用**，不得显示任何横幅 |
//! | `healthy` | — | 默认 |
//! | `dead` | `capture_zero` | 对局场景成立 + 采集总帧 == 0 持续 ≥ `dead_after_usec` |
//! | `dead` | `protocol_drift` | 对局场景成立 + 帧在流但**本次采集从未解出任何对战族消息** ≥ `drift_min_frames`（协议被更新/密钥不匹配） |
//! | `degraded` | `battle_lag` | 协议已确认对局中 + 距最后一条对战族消息 ≥ `lag_after_usec`（帧在动但对战内容停滞） |
//!
//! **优先级**：`dead` > `degraded` > `healthy`。`dead` 的两个原因互斥（有帧 ⇒ 非 zero）。
//!
//! ★ 2026-11-26 修正（实机「已 2 回合但回合 1 未收束」）：`protocol_drift` 的「从未」
//! 旧实现按**场景窗口**计（视觉提示闪断 60s 后回来 ⇒ 窗口计数清零）⇒ 一局里明明解出过
//! 首发/回合消息，窗口一重置就判「从未解出」，提示条误报「游戏可能更新或**密钥失效**」
//! （实机证据：同局 `0x131a命中=1`、`不可解密=0`）。现改为**本次对局累计计数**
//! （`battle_scope_frames`，停采 / 上局结算帧清零）：本局解出过任何对战消息 ⇒ 不判 drift，
//! 改为 `battle_lag`（诚实说「停滞」）；只有本局连一条都没解出才判 drift。
//!
//! ## 口径纪律
//!
//! - **场景提示不是真值**（L1-020）：`on_scene_battle` 只用于「该不该报警」，**不得**写入任何
//!   游戏字段；它来自视觉/进程等平台信号，权级仅限健康判定。
//! - **不猜**（L1-019）：`dead` 只在实际条件满足时给出；任一条件打破立即解除并清起点。
//! - **不自动重启采集**（CORR-RECOG-046）：本模块只产出状态与原因，恢复动作由平台按
//!   §7 D1「自愈三分法 + 确诊白名单」执行——未确诊原因码只引导、不自动动作。
//! - 判定全部是**时间与计数的纯函数**，无 IO、无全局状态（L2-004 可脱离平台单测）。

use serde::Serialize;

/// 对战族消息号（解出任一即证明「协议真的在动」）。
///
/// 只收**对局语义**的消息：首发名单 / 回合 / 表演 / 名单 / 阵容 / 动作 / 结果。
/// 刻意不含登录、背包（`0x0102`）、盒子等局外消息——它们在对局中也会到，
/// 放进来会让 `protocol_drift` 永不成立（假阴性）。
pub const BATTLE_MSG_TYPES: &[u16] = &[
    0x03bc, // starter（首发名单）
    0x131a, // turn（回合观测 + 技能池）
    0x1324, // perform（表演流：伤害/换人/阵亡）
    0x132c, // roster（名单/结算）
    0x1316, // enter（阵容快照）
    0x130b, // action select
    0x1322, // action declare
    0x130c, // result
];

/// 某消息号是否属对战族（判定单点，平台禁止另写一份）。
pub fn is_battle_msg_type(msg_type: u16) -> bool {
    BATTLE_MSG_TYPES.contains(&msg_type)
}

/// 健康状态（严格三态；`Idle` = 不适用，不显示任何通道横幅）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CaptureState {
    Idle,
    Healthy,
    Degraded,
    Dead,
}

/// 原因码（空串 = 无异常；消费端按码做 i18n，禁在 Rust 写文案，L1-007）。
pub const REASON_NONE: &str = "";
pub const REASON_CAPTURE_ZERO: &str = "capture_zero";
pub const REASON_PROTOCOL_DRIFT: &str = "protocol_drift";
pub const REASON_BATTLE_LAG: &str = "battle_lag";

/// 阈值（初始口径，随实机分布校准；ADR-306 §7 D2 同款参数化纪律）。
#[derive(Debug, Clone, Copy)]
pub struct CaptureHealthConfig {
    /// 零包持续多久判 `dead(capture_zero)`（防对局刚开局瞬间误报）。
    pub dead_after_usec: u64,
    /// 对战族消息停滞多久判 `degraded(battle_lag)`。
    pub lag_after_usec: u64,
    /// 场景提示时效：超过即视为「不在对局场景」，全部判定退出。
    pub scene_stale_usec: u64,
    /// 场景成立后，帧累计到多少仍无一条对战族消息才判 `protocol_drift`（防少量杂帧误判）。
    pub drift_min_frames: u64,
}

impl Default for CaptureHealthConfig {
    fn default() -> Self {
        Self {
            dead_after_usec: 90_000_000,
            lag_after_usec: 60_000_000,
            scene_stale_usec: 60_000_000,
            drift_min_frames: 300,
        }
    }
}

/// 健康快照（JSON 消费面；字段全 camelCase）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureHealthSnapshot {
    pub state: CaptureState,
    pub reason: &'static str,
    /// 进入当前 `state` 的时刻（μs；用于「已持续 N 秒」与恢复计时）。
    pub since_usec: u64,
    /// 本轮状态**首次**跨过判定阈（消费一次即清；供一次性提示，防刷屏）。
    pub just_changed: bool,
    /// 采集会话是否已在采。
    pub started: bool,
    /// 场景提示当前是否有效（= 最近 `scene_stale_usec` 内有对局场景信号）。
    pub scene_battle: bool,
    pub total_frames: u64,
    /// 本次场景窗口内解出的对战族消息数。
    pub scene_battle_frames: u64,
    /// 本次场景窗口内的帧数。
    pub scene_frames: u64,
    /// **本次对局**累计解出的对战族消息数（停采或上局结算才清零；`protocol_drift` 的判据）。
    pub battle_scope_frames: u64,
    pub last_frame_usec: Option<u64>,
    pub last_battle_frame_usec: Option<u64>,
    /// `battle_lag` 的停滞秒数（非该原因时 0）。
    pub lag_seconds: u64,
    /// 状态迁移累计次数（诊断；配合 W3 夹具回放看抖动）。
    pub transitions: u32,
    /// 上一状态（诊断；空 = 无迁移过）。
    pub previous_state: &'static str,
}

/// 通道健康状态机（事件进，快照出；纯内存）。
#[derive(Debug)]
pub struct CaptureHealth {
    cfg: CaptureHealthConfig,
    started: bool,
    scene_at: Option<u64>,
    /// 本次场景窗口起点（场景从「无效」转「有效」时重置计数）。
    scene_started_usec: Option<u64>,
    scene_frames: u64,
    scene_battle_frames: u64,
    /// 本次**对局**累计解出的对战族消息数（`protocol_drift` 判据；停采 / 上局结算清零）。
    ///
    /// 与 `scene_battle_frames` 的区别：后者随场景窗口重置（视觉提示闪断即归零），
    /// 拿它判「从未解出」会在「明明解出过、只是窗口重置过」的局里误报漂移；
    /// 按**对局边界**（结算帧）重新武装才是正确粒度——上一局的心跳不掩盖下一局，
    /// 本局解出过任何一条也不再误报。
    battle_scope_frames: u64,
    total_frames: u64,
    last_frame_usec: Option<u64>,
    last_battle_frame_usec: Option<u64>,
    /// 协议侧确认「对局中」（0x3bc 起局 ~ 结算帧）。
    battle_active: bool,
    /// `capture_zero` 条件首次成立时刻。
    zero_since: Option<u64>,
    /// `protocol_drift` 条件首次成立时刻。
    drift_since: Option<u64>,
    state: CaptureState,
    reason: &'static str,
    since_usec: u64,
    previous_state: &'static str,
    transitions: u32,
    just_changed: bool,
}

impl Default for CaptureHealth {
    fn default() -> Self {
        Self::new()
    }
}

impl CaptureHealth {
    pub fn new() -> Self {
        Self::with_config(CaptureHealthConfig::default())
    }

    pub fn with_config(cfg: CaptureHealthConfig) -> Self {
        Self {
            cfg,
            started: false,
            scene_at: None,
            scene_started_usec: None,
            scene_frames: 0,
            scene_battle_frames: 0,
            battle_scope_frames: 0,
            total_frames: 0,
            last_frame_usec: None,
            last_battle_frame_usec: None,
            battle_active: false,
            zero_since: None,
            drift_since: None,
            state: CaptureState::Idle,
            reason: REASON_NONE,
            since_usec: 0,
            previous_state: "",
            transitions: 0,
            just_changed: false,
        }
    }

    pub fn config(&self) -> CaptureHealthConfig {
        self.cfg
    }

    /// 采集会话起停（平台：Tauri 采集线程 / Android VpnService 起采）。
    pub fn set_started(&mut self, started: bool, now_usec: u64) {
        if self.started == started {
            return;
        }
        self.started = started;
        if !started {
            // 停采 = 不适用：计数与起点全清，展示层回 Idle。
            self.scene_at = None;
            self.scene_started_usec = None;
            self.scene_frames = 0;
            self.scene_battle_frames = 0;
            self.battle_scope_frames = 0;
            self.battle_active = false;
            self.zero_since = None;
            self.drift_since = None;
        }
        self.set_state(CaptureState::Idle, REASON_NONE, now_usec);
    }

    /// 对局场景提示（平台信号：视觉战斗帧 / 进程前台 / 阶段机；**不是真值**，L1-020）。
    ///
    /// 场景从无效→有效视为**新窗口**：本窗口的帧/对战消息计数归零（跨局复用同一实例时，
    /// 上一局的战绩不得掩盖本局的漂移）。
    pub fn on_scene_battle(&mut self, now_usec: u64) {
        let was_active = self.scene_active(now_usec);
        if !was_active {
            self.scene_started_usec = Some(now_usec);
            self.scene_frames = 0;
            self.scene_battle_frames = 0;
            self.zero_since = None;
            self.drift_since = None;
        }
        self.scene_at = Some(now_usec);
    }

    /// 场景结束（平台明确告知「已离开对局界面」）：立即退出全部判定。
    ///
    /// 与「不刷提示等它过期」的区别：离开对局后不该再挂着 dead 横幅（那是误报）。
    pub fn clear_scene(&mut self, now_usec: u64) {
        self.scene_at = None;
        self.scene_started_usec = None;
        self.scene_frames = 0;
        self.scene_battle_frames = 0;
        self.zero_since = None;
        self.drift_since = None;
        self.set_state(CaptureState::Healthy, REASON_NONE, now_usec);
    }

    /// 帧到达（平台：本批原始帧数；含解不出的帧）。
    pub fn on_wire_frames(&mut self, count: u64, now_usec: u64) {
        if count == 0 {
            return;
        }
        self.total_frames = self.total_frames.saturating_add(count);
        if self.scene_active(now_usec) {
            self.scene_frames = self.scene_frames.saturating_add(count);
        }
        self.last_frame_usec = Some(now_usec);
    }

    /// 协议消息到达（平台：解出的消息号）。
    pub fn on_protocol_message(&mut self, msg_type: u16, now_usec: u64) {
        if !is_battle_msg_type(msg_type) {
            return;
        }
        self.battle_scope_frames = self.battle_scope_frames.saturating_add(1);
        self.scene_battle_frames = if self.scene_active(now_usec) {
            self.scene_battle_frames.saturating_add(1)
        } else {
            self.scene_battle_frames
        };
        self.last_battle_frame_usec = Some(now_usec);
    }

    /// 协议确认对局中（0x3bc 起局 → true；结算帧 / 新采集会话 → false）。
    pub fn set_battle_active(&mut self, active: bool) {
        self.battle_active = active;
    }

    /// 结算 / 新局边界：对战族心跳起点清空（否则上一局的心跳会掩盖新局的停滞）。
    ///
    /// ★ 2026-11-26：同时**重新武装** `protocol_drift`（对局范围计数归零）——下一局又是
    /// 「从未解出任何对战消息」的全新判定。
    pub fn on_battle_boundary(&mut self, now_usec: u64) {
        self.last_battle_frame_usec = Some(now_usec);
        self.battle_active = false;
        self.battle_scope_frames = 0;
        self.drift_since = None;
    }

    fn scene_active(&self, now_usec: u64) -> bool {
        self.scene_at
            .map(|at| now_usec.saturating_sub(at) <= self.cfg.scene_stale_usec)
            .unwrap_or(false)
    }

    fn set_state(&mut self, next: CaptureState, reason: &'static str, now_usec: u64) {
        if self.state == next && self.reason == reason {
            return;
        }
        self.previous_state = state_code(self.state);
        self.state = next;
        self.reason = reason;
        self.since_usec = now_usec;
        self.transitions = self.transitions.saturating_add(1);
        self.just_changed = true;
    }

    /// 评估并返回快照（`&mut` 因为 `just_changed` 是一次性边沿）。
    pub fn snapshot(&mut self, now_usec: u64) -> CaptureHealthSnapshot {
        // 边沿语义：自上次快照以来（喂事件 / set_started 期间）发生的迁移都要报一次。
        let pending_edge = self.just_changed;
        self.just_changed = false;

        let scene_active = self.scene_active(now_usec);

        let (next_state, next_reason) = if !self.started {
            (CaptureState::Idle, REASON_NONE)
        } else if !scene_active {
            // 不在对局场景：全部判定退出，起点清空（诚实：不适用 ≠ 健康）。
            self.zero_since = None;
            self.drift_since = None;
            (CaptureState::Healthy, REASON_NONE)
        } else {
            self.evaluate_in_scene(now_usec)
        };
        self.set_state(next_state, next_reason, now_usec);

        let just_changed = pending_edge || self.just_changed;
        self.just_changed = false;
        let lag_seconds = if self.state == CaptureState::Degraded && self.reason == REASON_BATTLE_LAG {
            now_usec
                .saturating_sub(self.last_battle_frame_usec.unwrap_or(now_usec))
                / 1_000_000
        } else {
            0
        };

        CaptureHealthSnapshot {
            state: self.state,
            reason: self.reason,
            since_usec: self.since_usec,
            just_changed,
            started: self.started,
            scene_battle: scene_active,
            total_frames: self.total_frames,
            scene_battle_frames: self.scene_battle_frames,
            scene_frames: self.scene_frames,
            battle_scope_frames: self.battle_scope_frames,
            last_frame_usec: self.last_frame_usec,
            last_battle_frame_usec: self.last_battle_frame_usec,
            lag_seconds,
            transitions: self.transitions,
            previous_state: self.previous_state,
        }
    }

    /// 场景内的判定（优先级 dead > degraded）。
    ///
    /// 注意 `drift` 与 `battle_lag` 的**互斥**：本次采集从未解出对战族消息 ⇒ 只可能是
    /// `protocol_drift`（协议被更新/密钥不匹配），不是「停滞」——后者要求曾经有过心跳。
    /// 「从未」按 `battle_scope_frames`（本次对局累计，结算才归零）判，**不按场景窗口**
    /// （窗口随视觉提示重置，会误报；见文件头 2026-11-26 修正）。
    fn evaluate_in_scene(&mut self, now_usec: u64) -> (CaptureState, &'static str) {
        if self.total_frames == 0 {
            // 零包：从「场景成立且零包」首次成立起计时。
            let since = *self.zero_since.get_or_insert(now_usec);
            if now_usec.saturating_sub(since) >= self.cfg.dead_after_usec {
                return (CaptureState::Dead, REASON_CAPTURE_ZERO);
            }
            // 零包但未到阈值：不是健康（有场景却一帧没有），按 degraded 呈现？
            // 诚实口径：未达阈值时无确证，保持 Healthy（避免开局瞬间误报），
            // 但起点已记，达阈值即 Dead。
            return (CaptureState::Healthy, REASON_NONE);
        }
        self.zero_since = None;

        if self.battle_scope_frames == 0 {
            // 本次采集帧在流但一条对战族消息都没有：协议漂移（或密钥不匹配）。
            let since = *self.drift_since.get_or_insert(now_usec);
            if self.scene_frames >= self.cfg.drift_min_frames
                && now_usec.saturating_sub(since) >= self.cfg.dead_after_usec
            {
                return (CaptureState::Dead, REASON_PROTOCOL_DRIFT);
            }
            return (CaptureState::Healthy, REASON_NONE);
        }
        self.drift_since = None;

        if self.battle_active {
            if let Some(last) = self.last_battle_frame_usec {
                if now_usec.saturating_sub(last) >= self.cfg.lag_after_usec {
                    return (CaptureState::Degraded, REASON_BATTLE_LAG);
                }
            }
        }
        (CaptureState::Healthy, REASON_NONE)
    }

    /// 抹平边沿计数（消费端拿过 `just_changed` 后调用；web/FFI 双通道共用）。
    pub fn clear_edge(&mut self) {
        self.just_changed = false;
    }

    /// 快照 JSON（消费面契约；字段见 [`CaptureHealthSnapshot`]）。
    pub fn snapshot_json(&mut self, now_usec: u64) -> String {
        let snap = self.snapshot(now_usec);
        serde_json::to_string(&snap).unwrap_or_else(|_| "{}".to_string())
    }
}

fn state_code(state: CaptureState) -> &'static str {
    match state {
        CaptureState::Idle => "idle",
        CaptureState::Healthy => "healthy",
        CaptureState::Degraded => "degraded",
        CaptureState::Dead => "dead",
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const SEC: u64 = 1_000_000;

    fn cfg() -> CaptureHealthConfig {
        CaptureHealthConfig {
            dead_after_usec: 90 * SEC,
            lag_after_usec: 60 * SEC,
            scene_stale_usec: 60 * SEC,
            drift_min_frames: 300,
        }
    }

    /// 测试时序器：**场景提示按真实节奏逐帧刷新**（视觉/进程信号每 20s 一次），
    /// 避免测试把「场景提示过期」误当成健康判定对象。
    struct Harness {
        h: CaptureHealth,
        last_tick: u64,
    }

    impl Harness {
        fn new() -> Self {
            let mut h = CaptureHealth::with_config(cfg());
            h.set_started(true, 0);
            let mut me = Self { h, last_tick: 0 };
            me.h.on_scene_battle(0);
            // 平台按固定节拍轮询快照：起点（zero_since/drift_since）在**首次评估**时种下，
            // 所以测试必须在 t=0 评估一次，否则 90s 阈值会从首次查询点重新起算。
            let _ = me.h.snapshot(0);
            me
        }
        fn tick(&mut self, to: u64) {
            let mut t = self.last_tick;
            while t < to {
                t = (t + 20 * SEC).min(to);
                self.h.on_scene_battle(t);
            }
            self.last_tick = to;
        }
        fn at(&mut self, to: u64) -> CaptureHealthSnapshot {
            self.tick(to);
            self.h.snapshot(to)
        }
        /// 场景信号中断 `gap` 后再进入（用于跨窗口/超时测试）。
        fn scene_gap(&mut self, at: u64) {
            self.h.on_scene_battle(at);
            self.last_tick = at;
        }
    }

    #[test]
    fn idle_when_not_started() {
        let mut h = CaptureHealth::with_config(cfg());
        let s = h.snapshot(10 * SEC);
        assert_eq!(s.state, CaptureState::Idle);
        assert_eq!(s.reason, REASON_NONE);
    }

    #[test]
    fn healthy_when_scene_absent_even_without_frames() {
        // 采集起了但不在对局场景（大厅/局外）：不判死，也不得报 dead。
        let mut h = CaptureHealth::with_config(cfg());
        h.set_started(true, 0);
        for t in 0..10 {
            let s = h.snapshot(t * 100 * SEC);
            assert_eq!(s.state, CaptureState::Healthy, "t={t}");
        }
    }

    #[test]
    fn dead_capture_zero_after_threshold() {
        // FB-56/57：对局场景成立 + 整局零帧 ⇒ 90s 后 dead(capture_zero)。
        let mut m = Harness::new();
        assert_eq!(m.at(0).state, CaptureState::Healthy);
        assert_eq!(m.at(89 * SEC).state, CaptureState::Healthy);
        let s = m.at(90 * SEC);
        assert_eq!(s.state, CaptureState::Dead);
        assert_eq!(s.reason, REASON_CAPTURE_ZERO);
        // 恢复：来帧即解除（诚实：条件打破就清）。
        m.h.on_wire_frames(10, 100 * SEC);
        m.h.on_protocol_message(0x131a, 100 * SEC);
        let s = m.at(101 * SEC);
        assert_eq!(s.state, CaptureState::Healthy);
        assert_eq!(s.reason, REASON_NONE);
    }

    #[test]
    fn dead_protocol_drift_when_frames_flow_but_no_battle_message() {
        // 帧在流（登录/心跳/背包）但整窗口无对战族消息 ⇒ dead(protocol_drift)。
        let mut m = Harness::new();
        // 帧先到（场景窗口内），随后才可能谈「解不出对战族消息」。
        m.h.on_wire_frames(400, 10 * SEC);
        m.h.on_protocol_message(0x0102, 11 * SEC); // 背包：不算对战族
        assert_eq!(m.at(20 * SEC).state, CaptureState::Healthy); // 漂移起点种下
        let s = m.at(110 * SEC);
        assert_eq!(s.state, CaptureState::Dead);
        assert_eq!(s.reason, REASON_PROTOCOL_DRIFT);
    }

    #[test]
    fn drift_requires_min_frames() {
        // 帧太少不足以断言漂移（防开局 3 帧误判）。
        let mut m = Harness::new();
        m.h.on_wire_frames(10, 1 * SEC);
        let s = m.at(200 * SEC);
        assert_eq!(s.state, CaptureState::Healthy);
    }

    #[test]
    fn degraded_when_battle_active_but_battle_frames_stall() {
        // CORR-BATTLE-047 同型：协议确认对局中，帧在动但对战族消息 60s 无更新。
        let mut m = Harness::new();
        m.h.on_wire_frames(50, 1 * SEC);
        m.h.on_protocol_message(0x3bc, 1 * SEC);
        m.h.set_battle_active(true);
        assert_eq!(m.at(20 * SEC).state, CaptureState::Healthy);
        m.h.on_wire_frames(20, 40 * SEC); // 帧仍在流
        let s = m.at(65 * SEC);
        assert_eq!(s.state, CaptureState::Degraded);
        assert_eq!(s.reason, REASON_BATTLE_LAG);
        assert!(s.lag_seconds >= 60);
        // 心跳恢复 ⇒ 立即解除。
        m.h.on_protocol_message(0x131a, 66 * SEC);
        assert_eq!(m.at(67 * SEC).state, CaptureState::Healthy);
    }

    #[test]
    fn lag_requires_battle_active() {
        // 未确认对局中（只有 0x3bc 还没进战斗）：不判 lag（长思考/大厅停留不误报）。
        let mut m = Harness::new();
        m.h.on_wire_frames(50, 1 * SEC);
        m.h.on_protocol_message(0x131a, 1 * SEC);
        assert_eq!(m.at(500 * SEC).state, CaptureState::Healthy);
    }

    #[test]
    fn scene_new_window_does_not_rearm_drift_when_battle_already_decoded() {
        // ★ 2026-11-26 实机回归（「已 2 回合但回合 1 未收束」+ 提示条误报「密钥失效」）：
        // 本局已解出过对战消息（0x131a）后，场景窗口重置（视觉提示闪断）**不得**把
        // protocol_drift 重新武装——旧实现按窗口计数，这里会误判 dead(protocol_drift)，
        // 提示条随之说「游戏可能更新或密钥失效」，而实际解密零失败。
        let mut m = Harness::new();
        m.h.on_wire_frames(10, 1 * SEC);
        m.h.on_protocol_message(0x131a, 1 * SEC);
        assert_eq!(m.at(2 * SEC).scene_battle_frames, 1);
        // 场景信号中断（> 60s 无提示）后再进入 ⇒ 新窗口（跳到 300s，不逐 20s 补提示）。
        m.h.on_scene_battle(300 * SEC);
        m.last_tick = 300 * SEC;
        m.h.on_wire_frames(400, 301 * SEC); // 新窗口内的帧
        let s = m.h.snapshot(300 * SEC);
        assert_eq!(s.scene_battle_frames, 0, "窗口计数确实归零");
        assert_eq!(s.battle_scope_frames, 1, "对局范围计数保留（本局解出过）");
        assert_eq!(
            m.at(400 * SEC).state,
            CaptureState::Healthy,
            "本局解出过对战消息 ⇒ 不得判 protocol_drift"
        );
    }

    #[test]
    fn settle_rearms_drift_for_next_battle() {
        // 结算 = 对局边界：下一局从「从未解出」重新判——上一局的心跳不得掩盖下一局。
        let mut m = Harness::new();
        m.h.on_wire_frames(10, 1 * SEC);
        m.h.on_protocol_message(0x131a, 1 * SEC);
        m.h.set_battle_active(true);
        m.h.on_battle_boundary(2 * SEC);
        assert_eq!(m.h.snapshot(2 * SEC).battle_scope_frames, 0);
        assert_eq!(m.at(3 * SEC).state, CaptureState::Healthy); // 漂移起点种下
        // 下一局的帧在流（场景提示按真实节奏刷新，帧才计入窗口），但无对战消息。
        m.h.on_scene_battle(300 * SEC);
        m.last_tick = 300 * SEC;
        m.h.on_wire_frames(400, 301 * SEC);
        assert_eq!(m.at(302 * SEC).state, CaptureState::Healthy); // 新窗口的漂移起点
        let s = m.at(400 * SEC);
        assert_eq!(s.state, CaptureState::Dead);
        assert_eq!(s.reason, REASON_PROTOCOL_DRIFT);
    }

    #[test]
    fn scene_stale_window_clears_judgement() {
        // 场景提示过期（用户离开对局界面）⇒ 判定退出、起点清空，不得保持 dead。
        let mut m = Harness::new();
        let s = m.at(90 * SEC);
        assert_eq!(s.state, CaptureState::Dead);
        // 停止刷场景信号 5 分钟后再看：Idle 语义在 started=true 下退化为 Healthy。
        let s = m.h.snapshot(600 * SEC);
        assert_eq!(s.state, CaptureState::Healthy);
        assert!(!s.scene_battle);
    }

    #[test]
    fn just_changed_is_one_shot() {
        let mut m = Harness::new();
        assert!(m.at(90 * SEC).just_changed);
        assert!(!m.at(91 * SEC).just_changed);
    }

    #[test]
    fn stop_capture_resets_to_idle() {
        let mut m = Harness::new();
        assert_eq!(m.at(90 * SEC).state, CaptureState::Dead);
        m.h.set_started(false, 95 * SEC);
        let s = m.h.snapshot(96 * SEC);
        assert_eq!(s.state, CaptureState::Idle);
        assert_eq!(s.total_frames, 0);
    }

    #[test]
    fn json_shape_is_camel_case() {
        let mut m = Harness::new();
        m.tick(90 * SEC);
        let json = m.h.snapshot_json(90 * SEC);
        assert!(json.contains("\"state\":\"dead\""));
        assert!(json.contains("\"reason\":\"capture_zero\""));
        assert!(json.contains("\"totalFrames\""));
        assert!(json.contains("\"sceneBattle\":true"));
    }

    #[test]
    fn battle_msg_type_set_excludes_lobby_messages() {
        assert!(is_battle_msg_type(0x131a));
        assert!(is_battle_msg_type(0x03bc));
        assert!(!is_battle_msg_type(0x0102));
        assert!(!is_battle_msg_type(0));
    }
}
