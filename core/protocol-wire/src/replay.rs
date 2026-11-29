//! 回放语料与混沌注入骨架（**ADR-306 W3**）。
//!
//! ## 为什么存在
//!
//! 历史事故的复现路径全靠「用户实机打十局 + 人肉看日志」：F-188/189（局中重复误判新局）、
//! 0x3bc 重复、CORR-BATTLE-047（卡顿整段缺内容）——它们的共同形态是**输入流被打断/重放/
//! 乱序**，而不是某一行算错。这类缺陷只有在「同一份语料上重复注入扰动」时才能稳定复现。
//!
//! 本模块提供最小可用的三件套：
//! 1. **语料格式**：一行一个观测（JSONL），字段见 [`ReplayEvent`]；
//! 2. **混沌注入**：[`chaos`] 按配置做丢帧 / 重复 / 乱序 / 截尾（**确定性**，不用随机数，
//!    便于 golden diff 可复现）；
//! 3. **不变量**：[`run_health`] 跑通道健康，配合 [`assert_converges`] 断言
//!    「任何扰动下都必须收敛到显式三态之一，且不得 panic」。
//!
//! 格式与 `tools/panel_evidence_collect.py` / ADR-300 `PanelEvidenceRecorder` 的落盘口径
//! 对齐方向一致（同一局 = 一份 JSONL），后续 W5 一键取证产物可直接进这里。
//!
//! ## 边界
//!
//! - 本模块**不做 IO 抽象**：`load_jsonl` 只是把文本切成事件（测试/工具共用），
//!   平台不依赖它（平台跑真流量）。
//! - 混沌是**确定性**的：同一语料 + 同一配置 ⇒ 同一输出（golden diff 的前提）。
//! - 这里只覆盖「健康状态机」的可回放性；`battle_truth` reducer 的回放走 protocol-wire
//!   既有测试（后续批次把语料喂给 reducer 时复用本模块的 [`chaos`]）。

use serde::{Deserialize, Serialize};

use crate::capture_health::{CaptureHealth, CaptureHealthConfig};

/// 一条回放观测（JSONL 一行）。
///
/// 语义 = 「此刻平台喂给 Rust 的事实」：
/// - `wire_frames`：本拍读到的原始帧数（含解不出的）；
/// - `msg_types`：本拍解出的消息号（对战族判定在 Rust，不在语料里预判）；
/// - `scene`：`true` = 对局场景提示刷新；`false` = 明确离开对局；缺省 = 本拍不喂（会自然过期）；
/// - `battle_active`：协议确认对局中（0x3bc 起局 / 结算置 false）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ReplayEvent {
    pub t_usec: u64,
    #[serde(default)]
    pub wire_frames: u64,
    #[serde(default)]
    pub msg_types: Vec<u16>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub scene: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battle_active: Option<bool>,
}

/// 解析 JSONL（空行跳过；坏行返回行号，**不静默丢弃**——语料坏掉要能被发现）。
pub fn load_jsonl(text: &str) -> Result<Vec<ReplayEvent>, (usize, String)> {
    let mut out = Vec::new();
    for (idx, line) in text.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        match serde_json::from_str::<ReplayEvent>(line) {
            Ok(ev) => out.push(ev),
            Err(e) => return Err((idx + 1, e.to_string())),
        }
    }
    Ok(out)
}

/// 混沌注入配置（全为确定性规则，不用随机数）。
#[derive(Debug, Clone, Copy, Default)]
pub struct ChaosConfig {
    /// 每 N 条丢 1 条（0 = 不丢）。
    pub drop_every: usize,
    /// 每 N 条重复 1 条（0 = 不重复）——模拟 0x3bc/帧重复到达。
    pub duplicate_every: usize,
    /// 每 N 条与前一条交换（0 = 不换）——模拟 TCP 重组乱序。
    pub swap_every: usize,
    /// 截掉尾部多少条（0 = 不截；模拟「协议中途断流」）。
    pub truncate_tail: usize,
}

/// 施加混沌（确定性；顺序固定 = 先截尾 → 再重复 → 再交换 → 再丢）。
pub fn chaos(events: &[ReplayEvent], cfg: ChaosConfig) -> Vec<ReplayEvent> {
    let mut v: Vec<ReplayEvent> = if cfg.truncate_tail >= events.len() {
        Vec::new()
    } else {
        events[..events.len() - cfg.truncate_tail].to_vec()
    };
    if cfg.duplicate_every > 0 {
        let mut out = Vec::with_capacity(v.len() * 2);
        for (i, ev) in v.iter().enumerate() {
            out.push(ev.clone());
            if (i + 1) % cfg.duplicate_every == 0 {
                out.push(ev.clone());
            }
        }
        v = out;
    }
    if cfg.swap_every > 0 {
        let mut i = 0;
        while i + 1 < v.len() {
            if (i + 1) % cfg.swap_every == 0 {
                v.swap(i, i + 1);
            }
            i += 1;
        }
    }
    if cfg.drop_every > 0 {
        v = v
            .into_iter()
            .enumerate()
            .filter(|(i, _)| (i + 1) % cfg.drop_every != 0)
            .map(|(_, ev)| ev)
            .collect();
    }
    v
}

/// 按事件流喂通道健康，返回每拍的快照（golden diff 用）。
///
/// 严格按 `t_usec` 升序喂；乱序语料先排序（时间倒流的语料本身不合法——
/// 平台侧时钟单调，排序是「恢复真实到达序」而不是猜测）。
pub fn run_health(
    events: &[ReplayEvent],
    cfg: CaptureHealthConfig,
) -> Vec<crate::capture_health::CaptureHealthSnapshot> {
    let mut sorted = events.to_vec();
    sorted.sort_by_key(|e| e.t_usec);
    let mut h = CaptureHealth::with_config(cfg);
    // 采集在采（回放 = 已起采）。
    h.set_started(true, sorted.first().map(|e| e.t_usec).unwrap_or(0));
    let mut out = Vec::with_capacity(sorted.len());
    for ev in &sorted {
        if ev.wire_frames > 0 {
            h.on_wire_frames(ev.wire_frames, ev.t_usec);
        }
        for mt in &ev.msg_types {
            h.on_protocol_message(*mt, ev.t_usec);
        }
        match ev.scene {
            Some(true) => h.on_scene_battle(ev.t_usec),
            Some(false) => h.clear_scene(ev.t_usec),
            None => {}
        }
        if let Some(active) = ev.battle_active {
            if active {
                h.set_battle_active(true);
            } else {
                h.on_battle_boundary(ev.t_usec);
            }
        }
        out.push(h.snapshot(ev.t_usec));
    }
    out
}

/// 不变量：任何输入（含混沌）都必须收敛到**显式三态之一**，且不得 panic / 不得出现空原因码
/// 的 dead。
///
/// 返回最后一个快照；违例返回 Err（供测试直接 `unwrap()` 展示原文）。
pub fn assert_converges(
    snapshots: &[crate::capture_health::CaptureHealthSnapshot],
) -> Result<(), String> {
    for (i, s) in snapshots.iter().enumerate() {
        if s.state == crate::capture_health::CaptureState::Dead && s.reason.is_empty() {
            return Err(format!("第 {i} 拍：dead 态没有原因码（违反 L1-019）"));
        }
        if s.state != crate::capture_health::CaptureState::Dead
            && s.reason != crate::capture_health::REASON_NONE
        {
            return Err(format!(
                "第 {i} 拍：非 dead 却带原因码 {}（状态/原因不自洽）",
                s.reason
            ));
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::capture_health::{CaptureState, REASON_BATTLE_LAG, REASON_CAPTURE_ZERO};

    const SEC: u64 = 1_000_000;

    fn cfg() -> CaptureHealthConfig {
        CaptureHealthConfig {
            dead_after_usec: 90 * SEC,
            lag_after_usec: 60 * SEC,
            scene_stale_usec: 60 * SEC,
            drift_min_frames: 300,
        }
    }

    /// 一局健康语料：场景成立 + 帧在流 + 每 20s 一条 0x131a 心跳，持续 5 分钟。
    fn healthy_battle_corpus() -> Vec<ReplayEvent> {
        (0..15)
            .map(|i| {
                let t = i * 20 * SEC;
                ReplayEvent {
                    t_usec: t,
                    wire_frames: 40,
                    msg_types: vec![0x131a],
                    scene: Some(true),
                    battle_active: Some(true),
                }
            })
            .collect()
    }

    fn zero_packet_corpus() -> Vec<ReplayEvent> {
        (0..10)
            .map(|i| ReplayEvent {
                t_usec: i * 20 * SEC,
                wire_frames: 0,
                msg_types: vec![],
                scene: Some(true),
                battle_active: None,
            })
            .collect()
    }

    #[test]
    fn jsonl_roundtrip_and_bad_line_reports_lineno() {
        let text = r#"{"t_usec":1,"wire_frames":3,"msg_types":[4890],"scene":true}
# 注释行跳过

{"t_usec":2,"wire_frames":1}"#;
        let evs = load_jsonl(text).expect("合法语料");
        assert_eq!(evs.len(), 2);
        assert_eq!(evs[0].msg_types, vec![0x131a]);
        assert_eq!(evs[1].scene, None);

        let bad = load_jsonl("{\"t_usec\":1}\nnot-json\n");
        let (line, _) = bad.expect_err("坏行必须报错");
        assert_eq!(line, 2, "行号从 1 起");
    }

    #[test]
    fn healthy_corpus_stays_healthy() {
        let snaps = run_health(&healthy_battle_corpus(), cfg());
        assert_converges(&snaps).expect("不变量");
        assert!(snaps.iter().all(|s| s.state == CaptureState::Healthy));
    }

    #[test]
    fn zero_packet_corpus_converges_to_capture_zero() {
        let snaps = run_health(&zero_packet_corpus(), cfg());
        assert_converges(&snaps).expect("不变量");
        let last = snaps.last().expect("非空");
        assert_eq!(last.state, CaptureState::Dead);
        assert_eq!(last.reason, REASON_CAPTURE_ZERO);
    }

    #[test]
    fn chaos_drop_never_panics_and_converges() {
        // 丢一半心跳：可能退化为 lag 或保持 healthy，但必须自洽收敛。
        let evs = chaos(
            &healthy_battle_corpus(),
            ChaosConfig { drop_every: 2, ..Default::default() },
        );
        let snaps = run_health(&evs, cfg());
        assert_converges(&snaps).expect("不变量");
        let last = snaps.last().expect("非空");
        assert!(
            matches!(last.state, CaptureState::Healthy | CaptureState::Degraded),
            "丢帧只应导致健康或降级，实际 {:?}",
            last.state
        );
        if last.state == CaptureState::Degraded {
            assert_eq!(last.reason, REASON_BATTLE_LAG);
        }
    }

    #[test]
    fn chaos_duplicate_does_not_fake_health() {
        // 重复（0x3bc 重复局同型）不得把零包语料变成 healthy。
        let evs = chaos(
            &zero_packet_corpus(),
            ChaosConfig { duplicate_every: 2, ..Default::default() },
        );
        let snaps = run_health(&evs, cfg());
        assert_converges(&snaps).expect("不变量");
        assert_eq!(snaps.last().expect("非空").state, CaptureState::Dead);
    }

    #[test]
    fn chaos_truncate_tail_is_deterministic() {
        let base = healthy_battle_corpus();
        let a = chaos(&base, ChaosConfig { truncate_tail: 5, ..Default::default() });
        let b = chaos(&base, ChaosConfig { truncate_tail: 5, ..Default::default() });
        assert_eq!(a, b, "混沌必须确定性（golden diff 前提）");
        assert_eq!(a.len(), base.len() - 5);
    }

    #[test]
    fn swap_events_sorted_before_feed() {
        // 乱序语料在喂之前按 t 排序 —— 结果与有序语料一致（说明排序不是"猜"）。
        let base = healthy_battle_corpus();
        let swapped = chaos(&base, ChaosConfig { swap_every: 3, ..Default::default() });
        assert_ne!(base, swapped, "确有乱序");
        let a = run_health(&base, cfg());
        let b = run_health(&swapped, cfg());
        assert_eq!(a.last().unwrap().state, b.last().unwrap().state);
    }

    #[test]
    fn truncate_all_produces_no_snapshot() {
        let evs = chaos(
            &healthy_battle_corpus(),
            ChaosConfig { truncate_tail: usize::MAX, ..Default::default() },
        );
        assert!(evs.is_empty());
        assert!(run_health(&evs, cfg()).is_empty());
    }
}
