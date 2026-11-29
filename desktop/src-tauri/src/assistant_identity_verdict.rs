//! ADR-225 AD-1/AD-3 每局身份校验 —— **已下沉 core，本文件只做 re-export**。
//!
//! 下沉原因（ADR-225 S-P2，2026-10-29）：判定必须在 Windows / Android（经 FFI）/
//! 采集 Agent 之间**单源**，禁止各端复制（L1-003 / L1-016）。实现与单测现位于
//! `core/protocol-wire/src/identity_verdict.rs`。
//!
//! 保留本模块的意义：`lib.rs` 的 `mod assistant_identity_verdict;` 与采集流水线、
//! Tauri 命令里的 `crate::assistant_identity_verdict::*` 调用点**零改动**——
//! 下沉只换实现位置，不换调用形态。

pub use protocol_wire::identity_verdict::*;
