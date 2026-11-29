//! 离线走查：把一帧 `0x1316` 原始载荷（`%TEMP%/loy_1316_frame.bin` 同口径）解成逐槽元数据。
//!
//! 用法：`cargo run -p protocol-wire --example dump_init_slots -- <frame.bin>`
//! 产物 = `extract_battle_init_slots` + `slots_json` 原样打印（ADR-233 取证/回归用）。

use std::env;
use std::fs;

fn main() {
    let Some(path) = env::args().nth(1) else {
        eprintln!("usage: dump_init_slots <0x1316.frame.bin>");
        std::process::exit(2);
    };
    let Ok(bytes) = fs::read(&path) else {
        eprintln!("read failed: {path}");
        std::process::exit(1);
    };
    let slots = protocol_wire::battle_init_slots::extract_battle_init_slots(
        &bytes,
        Some(protocol_wire::battle_init_slots::ENTER_MSG_TYPE),
    );
    println!("applicable={} note={:?}", slots.applicable, slots.note);
    println!("my={} enemy={}", slots.my.len(), slots.enemy.len());
    println!("{}", protocol_wire::battle_init_slots::slots_json(&slots));
}
