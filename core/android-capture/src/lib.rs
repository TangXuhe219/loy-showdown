//! Android VpnService 捕获段（ADR-181）。
//!
//! 分层纪律：
//! - 本 crate 只做「取包 + 逐包到达时刻登记 + 批次投递」，**不做任何协议解析**
//!   （BE21 切帧 / TGCP 定界 / 解密唯一实现在 `core/protocol-wire`，ADR-014 AD-3 / ADR-046 AD-6）。
//! - `tap` = 纯逻辑，平台无关，可离线单测；
//! - `android` = 平台受限层（`tun2proxy` 转发 + `TeeDevice` 逐包抄录）。

pub mod tap;

#[cfg(target_os = "android")]
pub mod android;

pub use tap::{PacketTap, RecordOutcome, TapBatch, TapConfig, TapDirection, TapStats};

#[cfg(target_os = "android")]
pub use android::{start, CaptureHandle, SharedStatus, Sink, StopDiag, StopOutcome, StopSnapshot};
