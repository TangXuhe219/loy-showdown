//! 闸 1 离线真值快照（**ADR-329 §2 验收：只依赖 battle-core 即可跑完一局语料**）。
//!
//! ## 用途
//!
//! 读「协议真值帧」JSONL（键与 ffi/wasm 载荷同契约：`myIndex` / `sides` / `activeSlots`），
//! 逐帧应用到同一份 `BattleState`，每帧输出一条六域快照 + 回执。闸 1 的第二段比对
//!（引擎 vs 协议）因此**不需要载入 ffi / wasm**，也不会与线上采集抢会话。
//!
//! ## 用法
//!
//! ```text
//! cargo run -p battle-core --bin gate1_truth_snapshot < frames.jsonl > snapshots.jsonl
//! ```
//!
//! 输入：每行一个 TruthFrame JSON；**第一行同时充当开局名单**（`hpMax` = 初始上限，
//! `activeSlots` = 开局在场位），空行忽略。
//!
//! 输出：每帧一行 `{"frame":N,"receipt":{...},"snapshot":{...}}`；进程结束时向 stderr
//! 打一行汇总。
//!
//! ## 失败口径（L1-019 不静默）
//!
//! 任一帧 JSON 非法/非对象 ⇒ 立即向 stderr 报「第几行、原因」并以退出码 2 结束；
//! **不跳过、不产出半份快照**（半份快照会被下游当成「这一帧没问题」）。

use std::io::{BufRead, Write};

use battle_core::protocol_apply::{
    apply_truth_frame, init_state_from_frame, snapshot_of_state, TruthFrame,
};

fn main() {
    let stdin = std::io::stdin();
    let stdout = std::io::stdout();
    let mut out = std::io::BufWriter::new(stdout.lock());

    let mut state = None;
    let mut frames = 0usize;
    let mut applied = 0usize;
    let mut last_my_index = 0usize;

    for (lineno, line) in stdin.lock().lines().enumerate() {
        let line = match line {
            Ok(l) => l,
            Err(e) => fail(lineno + 1, &format!("读 stdin 失败：{e}")),
        };
        if line.trim().is_empty() {
            continue;
        }
        let value: serde_json::Value = match serde_json::from_str(&line) {
            Ok(v) => v,
            Err(e) => fail(lineno + 1, &format!("不是合法 JSON：{e}")),
        };
        if !value.is_object() {
            fail(lineno + 1, "帧必须是 JSON 对象");
        }
        let frame = TruthFrame::from_json(&value);
        // 首帧建名单；后续帧只应用事实（名单结构变化不在本工具范围）。
        let st = state.get_or_insert_with(|| init_state_from_frame(&frame));
        last_my_index = frame.my_index.min(1);

        let receipt = apply_truth_frame(st, &frame);
        frames += 1;
        applied += receipt.applied;

        let record = serde_json::json!({
            "frame": frames,
            "receipt": {
                "applied": receipt.applied,
                "faintsAccounted": receipt.faints_accounted,
                "nameChanged": receipt.name_changed,
                "revived": receipt.revived,
                "winnerCleared": receipt.winner_cleared,
                "activeSet": receipt.active_set,
                "levelTruthSet": receipt.level_truth_set,
                "turnSet": receipt.turn_set,
            },
            "snapshot": snapshot_of_state(st, last_my_index).to_json(),
        });
        if let Err(e) = writeln!(out, "{record}") {
            fail(lineno + 1, &format!("写 stdout 失败：{e}"));
        }
    }

    if let Err(e) = out.flush() {
        fail(0, &format!("flush stdout 失败：{e}"));
    }
    eprintln!(
        "gate1_truth_snapshot: frames={frames} applied_rows={applied} myIndex={last_my_index}"
    );
}

/// 硬失败：报原因 + 退出码 2（**不产出半份快照**）。
fn fail(lineno: usize, reason: &str) -> ! {
    if lineno > 0 {
        eprintln!("gate1_truth_snapshot: 第 {lineno} 行{reason}");
    } else {
        eprintln!("gate1_truth_snapshot: {reason}");
    }
    std::process::exit(2)
}
