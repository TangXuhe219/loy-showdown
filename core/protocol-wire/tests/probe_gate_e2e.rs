//! 探针闸端到端测试（RM-ARCH-007 离线段第一批）：合成一个最小语料局
//! （`meta.json` + `frames.jsonl`，帧 = 手造 TGCP 头 + 0x1324 protobuf + tsf4g 尾），
//! 拉起 `battle_replay_gate` 二进制跑通 stdin → stdout 全链，断言探针报告 JSON。
//!
//! 夹具事件设计（覆盖四分类中的三类 + 正例）：
//! - seq 0：et=1 施放 7000090（表内 cost 2），能量块 delta=-2/after=8 ⇒ 能耗吻合（正例）；
//! - seq 1：et=4 伤害 160 / overflow 0 / 实扣 -160 / after 238 ⇒ 差分吻合（正例）；
//! - seq 2：et=1 施放 7110200（表内 cost 3），delta=-1 ⇒ 不吻合 ⇒ `probe_inconclusive`；
//! - seq 3：et=4 伤害 100 / overflow 0 / 实扣 -50 ⇒ `engine_rule_violation`。
//!
//! 全程不依赖 `_tmp_corpus/`（gitignored 本地目录）与 `assets/`（技能表用临时小表经
//! `skills_path` 注入）——CI / 其他机器可复现。

use std::io::Write;
use std::process::{Command, Stdio};

// ---------- protobuf 手造助手（与 faint.rs 测试同风格） ----------

fn push_varint(out: &mut Vec<u8>, mut v: u64) {
    loop {
        let b = (v & 0x7F) as u8;
        v >>= 7;
        if v == 0 {
            out.push(b);
            break;
        }
        out.push(b | 0x80);
    }
}

/// tag = field<<3 | wire（**本身是 varint**：字段号 ≥16 时单字节截断会带上续行位）。
fn push_tag(out: &mut Vec<u8>, field: u32, wire: u8) {
    push_varint(out, ((field as u64) << 3) | wire as u64);
}

fn bytes_field(field: u32, body: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    push_tag(&mut out, field, 2);
    push_varint(&mut out, body.len() as u64); // len 必须是 varint（LE 分字节会坏结构）
    out.extend_from_slice(body);
    out
}

fn varint_field(field: u32, v: u64) -> Vec<u8> {
    let mut out = Vec::new();
    push_tag(&mut out, field, 0);
    push_varint(&mut out, v);
    out
}

/// 同步块（f12 容器内 f2 条目）：字段按 faint.rs `parse_sync_blocks` 锚点。
fn sync_block(fields: &[(u32, u64)]) -> Vec<u8> {
    let mut body = Vec::new();
    for (f, v) in fields {
        body.extend(varint_field(*f, *v));
    }
    bytes_field(2, &body)
}

/// et=1 施放事件（f1=1；f3 技能块 f1=槽位/f3=技能×100；f12 同步容器）。
fn cast_event(skill_x100: u64, slot: u64, energy_delta: i64, energy_after: u64) -> Vec<u8> {
    let mut info = varint_field(1, 1); // et=1
    let mut skill_blk = varint_field(1, slot);
    skill_blk.extend(varint_field(3, skill_x100));
    info.extend(bytes_field(3, &skill_blk));
    let sync = sync_block(&[
        (1, slot),
        (25, energy_delta as u64), // 有符号：补码 varint，maybe_signed 还原
        (26, energy_after),
    ]);
    info.extend(bytes_field(12, &sync));
    bytes_field(2, &info)
}

/// et=4 伤害事件：f6 技能块 + f12 内 damage 块与 hp 块（两块分离，实测形态）。
fn hit_event(
    skill_x100: u64,
    target: u64,
    damage: u64,
    overflow: i64,
    hp_change: i64,
    hp_after: u64,
) -> Vec<u8> {
    let mut info = varint_field(1, 4); // et=4
    let mut skill_blk = varint_field(1, 1);
    skill_blk.extend(varint_field(3, skill_x100));
    info.extend(bytes_field(6, &skill_blk));
    let sync = [
        sync_block(&[(1, target), (11, damage), (12, overflow as u64)]),
        sync_block(&[(1, target), (2, hp_change as u64), (3, hp_after)]),
    ]
    .concat();
    info.extend(bytes_field(12, &sync));
    bytes_field(2, &info)
}

/// 组一帧 0x1324 明文：s2c TGCP 头（10B）+ f1 容器（perform 条目拼接）+ tsf4g 尾（6B）。
fn frame_plain(infos: &[Vec<u8>]) -> Vec<u8> {
    let mut cmd = Vec::new();
    for i in infos {
        cmd.extend(i);
    }
    let payload = bytes_field(1, &cmd);
    let mut plain = vec![0x00, 0x00, 0x13, 0x24, 0x55, 0xAA, 0, 0, 0, 0];
    plain.extend(&payload);
    plain.extend(b"tsf4g");
    plain.push(0);
    plain
}

fn frame_line(seq: u32, plain: &[u8]) -> String {
    use base64::Engine as _;
    serde_json::json!({
        "seq": seq,
        "t_usec": seq as u64 * 1000,
        "dir": "s2c",
        "msg_type": 4900,
        "decrypt": "ok",
        "plain_b64": base64::engine::general_purpose::STANDARD.encode(plain),
        "trailer_ok": true,
    })
    .to_string()
}

#[test]
fn probe_gate_end_to_end_on_synthetic_game() {
    // 夹具局：4 帧（见模块头设计）。
    let frames = [
        frame_line(0, &frame_plain(&[cast_event(700_009_000, 2, -2, 8)])),
        frame_line(1, &frame_plain(&[hit_event(700_009_000, 1, 160, 0, -160, 238)])),
        frame_line(2, &frame_plain(&[cast_event(711_020_000, 2, -1, 7)])),
        frame_line(3, &frame_plain(&[hit_event(700_009_000, 1, 100, 0, -50, 188)])),
    ]
    .join("\n");

    // 临时目录：局目录 + 技能耗费小表（不依赖 assets/，可复现）。
    let root = std::env::temp_dir().join(format!(
        "probe_gate_e2e_{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    ));
    let game_dir = root.join("game");
    std::fs::create_dir_all(&game_dir).expect("建夹具目录");
    std::fs::write(
        game_dir.join("meta.json"),
        r#"{"schema":"battle_replay/v1","game_uid":"sha256:probe0e2e0000000000000000000",
            "source":"real_match","fidelity":"A","trust":"observed","holdout":false,
            "frames":4,"dropped":0,"started_at":"2026-11-10T00:00:00.000Z","redacted":false}"#,
    )
    .expect("写 meta");
    std::fs::write(game_dir.join("frames.jsonl"), frames).expect("写 frames");
    let skills_path = root.join("skills.json");
    std::fs::write(
        &skills_path,
        r#"{"skills":[
            {"id":7000090,"name":"背袭","cost":{"base":2,"turn_reduction":0}},
            {"id":7110200,"name":"超导","cost":{"base":3,"turn_reduction":0}}
        ]}"#,
    )
    .expect("写技能表");

    // 拉起闸：stdin 契约与第一段一致；skills_path 注入小表。
    let mut child = Command::new(env!("CARGO_BIN_EXE_battle_replay_gate"))
        .arg("stdin")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("拉起 battle_replay_gate");
    let req = serde_json::json!({
        "mode": "game",
        "path": game_dir.display().to_string(),
        "skills_path": skills_path.display().to_string(),
    });
    child
        .stdin
        .take()
        .expect("stdin")
        .write_all(req.to_string().as_bytes())
        .expect("写 stdin");
    let out = child.wait_with_output().expect("收输出");
    let _ = std::fs::remove_dir_all(&root); // 清理夹具

    assert!(out.status.success(), "gate 应无 A 类退出 0：{}", String::from_utf8_lossy(&out.stderr));
    let report: serde_json::Value =
        serde_json::from_slice(&out.stdout).expect("stdout 应为合法 JSON");

    // ---- 探针报告骨架 ----
    let probes = &report["probes"];
    assert_eq!(probes["schema"], "replay_probe/v1");
    assert_eq!(probes["cost_table"]["loaded"], true);
    assert_eq!(probes["cost_table"]["entries"], 2);
    assert!(
        probes["boundary_note"].as_str().unwrap().contains("协议自身"),
        "{probes}"
    );

    // ---- 能耗探针：1 吻合 + 1 inconclusive（超导 cost 3 实扣 1）----
    let energy = &probes["energy_cost_consistency"];
    assert_eq!(energy["stats"]["active_segment_evaluated"], 2, "{energy}");
    assert_eq!(energy["stats"]["consistent"], 1, "{energy}");
    assert_eq!(energy["stats"]["inconclusive"], 1, "{energy}");
    let rows = energy["findings"].as_array().expect("发现行");
    assert_eq!(rows.len(), 1, "{energy}");
    assert_eq!(rows[0]["classification"], "probe_inconclusive");
    assert_eq!(rows[0]["seq"], 2);
    assert_eq!(rows[0]["observed"]["energy_delta"], -1);
    assert_eq!(rows[0]["expected"]["declared_cost"], 3);
    assert_eq!(rows[0]["difference"], 2);

    // ---- 差分探针：2 吻合 + 1 engine_rule_violation（damage 100 实扣 50）----
    let damage = &probes["damage_hp_differential"];
    assert_eq!(damage["stats"]["pairs_evaluated"], 2, "{damage}");
    assert_eq!(damage["stats"]["pairs_consistent"], 1, "{damage}");
    assert_eq!(damage["stats"]["clamp_violations"], 1, "{damage}");
    let rows = damage["findings"].as_array().expect("发现行");
    assert_eq!(rows.len(), 1, "{damage}");
    assert_eq!(rows[0]["classification"], "engine_rule_violation");
    assert_eq!(rows[0]["seq"], 3);
    assert_eq!(rows[0]["observed"]["damage"], 100);
    assert_eq!(rows[0]["observed"]["hp_change"], -50);
    assert_eq!(rows[0]["expected"]["hp_change"], -100);

    // ---- 探针不动摇 A 类口径 ----
    assert_eq!(report["ok"], true, "探针发现不应翻转 ok");
    assert!(report["a_class"].as_array().map(|a| a.is_empty()).unwrap_or(false));
}
