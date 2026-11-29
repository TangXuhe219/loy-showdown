//! 横幅 × 协议 对拍报告（ADR-324）——离线批处理入口。
//!
//! 输入 = `tools/banner_crosscheck_bundle.py` 产出的对齐包（JSON）：
//! ```json
//! {
//!   "casts": [{"turn":3,"side":"my","skillId":7160380,"name":"加油","bannerIndex":0}],
//!   "banners": [{"tail":"先距的加油蟹使出了會4加油！"}]
//! }
//! ```
//! 输出 = 逐条三态 + 汇总（stdout JSON）。`--fail-on-mismatch` 时有冲突即退出码 1，
//! 可挂 CI/发版前的校准闸。
//!
//! 纪律：本程序**只读文件、只打印报告**；不写库、不改任何 skillId/trait 字段（L1-020）。
//!
//! 用法：
//!   cargo run -p battle-protocol --example banner_crosscheck -- bundle.json [--fail-on-mismatch]

use std::process::ExitCode;

use battle_protocol::banner_crosscheck::{
    crosscheck, BannerLine, CastEvent, Side, Summary, Verdict,
};
use serde_json::Value;

fn main() -> ExitCode {
    let mut args = std::env::args().skip(1);
    let Some(path) = args.next() else {
        eprintln!("用法: banner_crosscheck <bundle.json> [--fail-on-mismatch]");
        return ExitCode::from(2);
    };
    let fail_on_mismatch = args.any(|a| a == "--fail-on-mismatch");

    let raw = match std::fs::read_to_string(&path) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("读取失败 {path}: {e}");
            return ExitCode::from(2);
        }
    };
    let doc: Value = match serde_json::from_str(&raw) {
        Ok(v) => v,
        Err(e) => {
            eprintln!("JSON 解析失败: {e}");
            return ExitCode::from(2);
        }
    };

    // 横幅：只取尾段原文（其它字段由 Python 侧负责，不在报告里复述）。
    let banners: Vec<BannerLine> = doc
        .get("banners")
        .and_then(|v| v.as_array())
        .map(|rows| {
            rows.iter()
                .filter_map(|b| b.get("tail").and_then(|t| t.as_str()))
                .map(|t| BannerLine { tail: t.to_string() })
                .collect()
        })
        .unwrap_or_default();

    // 施放：side 非法 / skillId 缺失的条目**丢弃并计数**（不猜）。
    let mut casts: Vec<CastEvent> = Vec::new();
    let mut dropped = 0usize;
    for c in doc.get("casts").and_then(|v| v.as_array()).into_iter().flatten() {
        let Some(side) = c.get("side").and_then(|s| s.as_str()).and_then(Side::parse) else {
            dropped += 1;
            continue;
        };
        let Some(skill_id) = c.get("skillId").and_then(|s| s.as_i64()) else {
            dropped += 1;
            continue;
        };
        casts.push(CastEvent {
            turn: c.get("turn").and_then(|t| t.as_u64()).unwrap_or(0) as u32,
            side,
            skill_id,
            name: c.get("name").and_then(|n| n.as_str()).map(str::to_string),
            banner_index: c
                .get("bannerIndex")
                .and_then(|b| b.as_u64())
                .map(|b| b as usize),
        });
    }

    let rows = crosscheck(&casts, &banners);
    let summary = Summary::of(&rows);

    let json_rows: Vec<Value> = rows
        .iter()
        .map(|r| {
            serde_json::json!({
                "turn": r.turn,
                "side": r.side.as_str(),
                "skillId": r.skill_id,
                "name": r.name,
                "bannerTail": r.banner_tail,
                "verdict": r.verdict.as_str(),
            })
        })
        .collect();

    let report = serde_json::json!({
        "summary": {
            "total": summary.total,
            "matched": summary.matched,
            "mismatched": summary.mismatched,
            "noBanner": summary.no_banner,
            "noName": summary.no_name,
            "droppedCasts": dropped,
        },
        // 口径提示：本报告只是校准证据，不改任何字段（L1-020）。
        "caliber": "banner_vs_protocol_crosscheck · read-only evidence",
        "rows": json_rows,
    });
    println!("{}", serde_json::to_string_pretty(&report).unwrap_or_default());

    if fail_on_mismatch && summary.mismatched > 0 {
        return ExitCode::from(1);
    }
    if let Some(unknown) = rows.iter().find(|r| r.verdict == Verdict::NoName) {
        eprintln!(
            "提示：有 {} 条施放的技能名未收录（首个 turn={} skillId={}）——先补名字再谈对拍",
            summary.no_name, unknown.turn, unknown.skill_id
        );
    }
    ExitCode::SUCCESS
}
