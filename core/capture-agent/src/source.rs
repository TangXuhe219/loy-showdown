//! ADR-226 AD-1：采集源抽象层（Agent 与具体流量采集实现的接缝）。
//!
//! 为什么先立 trait 而不是直接搬 `desktop/src-tauri/src/assistant_protocol_capture.rs`：
//! 那份实现与 Tauri AppHandle / 应用数据目录 / 身份锚点写入口耦合（约 7800 行），
//! 搬迁必须连解耦一起做。先用 trait 把**契约固定下来**，采集实现按批接入即可：
//!
//! | 批 | 实现 | 说明 |
//! |---|---|---|
//! | C-P0（本批） | [`StubSource`] | 不流量采集；`state=Idle`；事件流空跑（验证服务与契约） |
//! | C-P0b | `WindowsWpcapSource` | 迁移现有 wpcap 采集 + 解析流水线（ADR-219 全案随迁） |
//! | C-P2 | 同上 + 跨机消费 | 手机连 PC（Android 助手作 HUD） |
//!
//! 契约要求（实现方必须遵守）：
//! 1. `subscribe()` 返回的通道**只发不可变事件**（事件构造后不修改）；
//! 2. `state()` 必须反映真实状态（`Degraded` 时仍可订阅，只是无数据类事件——
//!    对应主应用「降级只发 status」的既有语义）；
//! 3. 事件 `seq` 单调递增（消费端据此发现丢事件；lagged 时如实跳号，不重编号）。

use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;

use tokio::sync::broadcast;

use crate::contract::{BootstrapResponse, CaptureStatus, ErrorResponse, ProtocolEvent, CONTRACT_VERSION};

/// 事件通道容量：主应用 + 手机 HUD 双消费者，各留 4096 条缓冲
/// （协议事件低频——一局下来百条级；4096 足以覆盖消费者短暂卡顿）。
pub const EVENT_CHANNEL_CAPACITY: usize = 4096;

/// 采集源（可插拔）。Agent 只通过与实现无关的这套接口工作。
pub trait CaptureSource: Send + Sync {
    /// 采集状态（`Running` / `Idle` / `Degraded`）。
    fn state(&self) -> CaptureStatus;
    /// 协议解析器版本指纹（同局数据可追溯；实现可返回编译期常量）。
    fn parser_rev(&self) -> String;
    /// 订阅事件流（可多消费者）。
    fn subscribe(&self) -> broadcast::Receiver<ProtocolEvent>;
    /// 全量状态快照（`bootstrap` 用；幂等可反复调用）。
    fn bootstrap(&self) -> BootstrapResponse;
    /// 启动采集（已启动 = 幂等成功）。失败给出稳定错误码 `capture_unavailable`。
    fn start(&self) -> Result<(), ErrorResponse>;
    /// 停止采集（幂等）。
    fn stop(&self);
}

/// C-P0 占位实现：不流量采集，`state=Idle`，事件流空跑。
///
/// 作用 = 让**服务与契约**可独立验证（配对、鉴权、SSE、bootstrap、版本协商），
/// 采集实现（C-P0b）接入时只需替换这一个类型，路由与契约零改动。
pub struct StubSource {
    tx: broadcast::Sender<ProtocolEvent>,
    seq: Arc<AtomicU64>,
}

impl Default for StubSource {
    fn default() -> Self {
        Self::new()
    }
}

impl StubSource {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(EVENT_CHANNEL_CAPACITY);
        Self { tx, seq: Arc::new(AtomicU64::new(0)) }
    }

    /// 测试/自检用：注入一条事件（真实实现里由采集线程调用）。
    pub fn emit(&self, mut ev: ProtocolEvent) {
        ev.seq = Some(self.seq.fetch_add(1, Ordering::Relaxed) + 1);
        // 无订阅者时 send 返回 Err——正常（丢弃，不算错误）。
        let _ = self.tx.send(ev);
    }

    /// 当前事件序号（bootstrap 的 `event_seq`）。
    pub fn event_seq(&self) -> u64 {
        self.seq.load(Ordering::Relaxed)
    }
}

impl CaptureSource for StubSource {
    fn state(&self) -> CaptureStatus {
        // 本批未接驱动：如实 Idle（**不谎报 Running**——主应用据此显示「采集不可用」）。
        CaptureStatus::Idle
    }

    fn parser_rev(&self) -> String {
        // 与服务端 `parser_rev` 口径一致（ADR-171）；采集未接入前为占位。
        format!("capture-agent-stub/{}", env!("CARGO_PKG_VERSION"))
    }

    fn subscribe(&self) -> broadcast::Receiver<ProtocolEvent> {
        self.tx.subscribe()
    }

    fn bootstrap(&self) -> BootstrapResponse {
        BootstrapResponse {
            contract_version: CONTRACT_VERSION,
            parser_rev: self.parser_rev(),
            capture_state: self.state(),
            battle_epoch: None,
            identity_json: None,
            roster_json: None,
            event_seq: self.event_seq(),
        }
    }

    fn start(&self) -> Result<(), ErrorResponse> {
        Err(ErrorResponse::new(
            "capture_unavailable",
            "本版本 Agent 尚未接入采集驱动（C-P0 骨架批）：请用主应用内嵌采集，或等待 C-P0b",
        ))
    }

    fn stop(&self) {}
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::EventKind;

    fn ev() -> ProtocolEvent {
        ProtocolEvent {
            kind: EventKind::Status,
            my_whitelist_json: None,
            enemy_whitelist_json: None,
            t_wall_usec: None,
            turn_hint: None,
            deaths_json: None,
            devotions_json: None,
            settle_json: None,
            identity_json: None,
            status: Some(CaptureStatus::Idle),
            degraded_reason: None,
            seq: None,
        }
    }

    /// 占位实现必须如实报 Idle（不得谎报 Running），且 `start` 给出稳定错误码。
    #[test]
    fn stub_reports_idle_and_refuses_start() {
        let src = StubSource::new();
        assert_eq!(src.state(), CaptureStatus::Idle);
        let err = src.start().unwrap_err();
        assert_eq!(err.code, "capture_unavailable");
        assert!(src.parser_rev().starts_with("capture-agent-stub/"));
        src.stop(); // 幂等
    }

    /// 事件序号单调自增（消费端据此发现丢事件）。
    #[test]
    fn emitted_events_carry_monotonic_seq() {
        let src = StubSource::new();
        let mut rx = src.subscribe();
        for _ in 0..3 {
            src.emit(ev());
        }
        let mut seqs = Vec::new();
        for _ in 0..3 {
            let got = rx.try_recv().expect("应能收到事件");
            seqs.push(got.seq.expect("seq 必须填充"));
        }
        assert_eq!(seqs, vec![1, 2, 3]);
        assert_eq!(src.event_seq(), 3, "bootstrap 的 event_seq 与最后一条一致");
    }

    /// 多消费者各自独立收到同一批事件（主应用 + 手机 HUD 并存场景）。
    #[test]
    fn multiple_consumers_receive_independently() {
        let src = StubSource::new();
        let mut a = src.subscribe();
        let mut b = src.subscribe();
        src.emit(ev());
        assert!(a.try_recv().is_ok());
        assert!(b.try_recv().is_ok(), "第二个消费者不得因第一个消费而丢");
    }

    /// 无订阅者时发送不 panic（broadcast::Sender 无接收者会 Err，此处必须吞掉）。
    #[test]
    fn emit_without_subscribers_is_silent() {
        let src = StubSource::new();
        src.emit(ev());
        assert_eq!(src.event_seq(), 1);
    }
}
