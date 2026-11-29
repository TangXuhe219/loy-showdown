//! B2-6 离线回放对账（A3）：campaign pcap 帧按到达时刻回放进**与 live 同一条**解析流水线
//! （[`super::ProtocolPipeline`]），断言与 `tools/protocol_verify` 输出逐条一致——
//! 「live 壳换数据源，解析零分叉」。
//!
//! 对照组构成（如实登记）：
//! - `read_pcap`：**逐字转写** `tools/protocol_verify/src/main.rs::read_pcap`（pcap 容器
//!   薄壳，R-2a：取流产物解析不入 core；该 crate 为独立 bin 不可依赖，故转写并同源注释）；
//! - `reference_verify`：**1:1 转写** `protocol_verify::run_one` 的离线全量链
//!   （scan_frames → reassemble → wire_runs → scan_flows → 0x1002 采钥/锚反推 →
//!   0x4013 inspect → TGCP → 0x1316 → 阵容快照），唯一增补 = 对 hit 序列施加与流水线
//!   相同的「同 run 内连续去重」过滤（protocol-verify CLI 展示全量命中，不做去重）。
//!   2026-10-13 起**采钥步骤两侧同步改为 per-flow**（DBT-PROTO-012 定案：每流持钥、
//!   同流后写覆盖、无钥流回退最近全局钥；CLI 与本转写同日同语义更新，1:1 保持）。
//!
//! 语料纪律：campaign pcap 为 gitignore 的仓内实测语料（`tools/protocol/state/campaign_*`）。
//! 测试按 CARGO_MANIFEST_DIR 相对路径**自动发现**；语料不在盘 ⇒ 显式打印跳过原因
//! （Stage C env-var 前例同口径，禁止静默，L1-019）。损坏 / 截断的 pcap（实测
//! `campaign_20260917_0414/gameplay_1.pcap` 文件尾部截断，protocol-verify CLI 同样报错）
//! 逐个显式跳过并计数，不静默。

use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

use protocol_wire::be21::{self, WireRun};
use protocol_wire::crypto::{self, TRAILER_TAIL_LEN};
use protocol_wire::direction::Direction;
use protocol_wire::flows::{reassemble, scan_frames, FlowKey, RawFrame, ReassembledFlow};
use protocol_wire::hex_lower;
use protocol_wire::tgcp;

use super::pipeline::ProtocolPipeline;
use super::{filter_frame, FrameFilter, ProtocolFeedKind, ProtocolFeedPayload};

// ══════════════════════════════════════════════════════════════════════════
// pcap 容器薄壳（转写 protocol_verify/src/main.rs；常量同名同义）
// ══════════════════════════════════════════════════════════════════════════

/// 经典 pcap magic（微秒时间戳）。
const MAGIC_USEC: u32 = 0xA1B2_C3D4;
/// 经典 pcap magic（纳秒时间戳）。
const MAGIC_NSEC: u32 = 0xA1B3_C2D4;
/// pcapng magic —— 夹具不支持，**显式拒绝**。
const PCAPNG_MAGIC: u32 = 0x0A0D_0D0A;
/// 全局头长度。
const GLOBAL_HEADER_LEN: usize = 24;
/// 每帧记录头长度（4×u32）。
const PKTHDR_LEN: usize = 16;
/// snaplen 上限（与 capture.py `MAX_SNAPLEN` 同值）。
const MAX_SNAPLEN: u32 = 262_144;

#[derive(Debug)]
struct PcapFile {
    dlt: i32,
    frames: Vec<RawFrame>,
}

fn le_u32(buf: &[u8], off: usize) -> Result<u32, String> {
    let slice = buf
        .get(off..off + 4)
        .ok_or_else(|| format!("pcap 读取越界：u32 @ {off}（len={}）", buf.len()))?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

/// 读经典 pcap（仅此一种容器；pcapng / 未知 magic **显式拒绝**，不硬解）。
fn read_pcap(path: &Path) -> Result<PcapFile, String> {
    let bytes = std::fs::read(path).map_err(|exc| format!("读取失败：{exc}"))?;
    if bytes.len() < GLOBAL_HEADER_LEN {
        return Err(format!(
            "全局头不足 {GLOBAL_HEADER_LEN} 字节（实际 {}）",
            bytes.len()
        ));
    }
    let magic = le_u32(&bytes, 0)?;
    if magic == PCAPNG_MAGIC {
        return Err("该文件是 pcapng 格式，本夹具仅支持经典 pcap".to_string());
    }
    let resolution: u64 = match magic {
        MAGIC_USEC => 1,
        MAGIC_NSEC => 1000,
        other => return Err(format!("不支持的 pcap magic：0x{other:08x}")),
    };
    let snaplen = le_u32(&bytes, 16)?;
    let dlt = le_u32(&bytes, 20)?;
    if snaplen == 0 || snaplen > MAX_SNAPLEN {
        return Err(format!("全局头 snaplen 非法：{snaplen}"));
    }

    let mut frames: Vec<RawFrame> = Vec::new();
    let mut off = GLOBAL_HEADER_LEN;
    while off < bytes.len() {
        if bytes.len() - off < PKTHDR_LEN {
            return Err(format!(
                "文件在第 {} 包处截断（记录头不足 {PKTHDR_LEN} 字节）",
                frames.len() + 1
            ));
        }
        let ts_sec = u64::from(le_u32(&bytes, off)?);
        let ts_sub = u64::from(le_u32(&bytes, off + 4)?);
        let incl_len = le_u32(&bytes, off + 8)? as usize;
        off += PKTHDR_LEN;
        if u64::from(incl_len as u32) > u64::from(snaplen) {
            return Err(format!(
                "第 {} 包 incl_len={incl_len} 超过全局 snaplen={snaplen}，文件已损坏",
                frames.len() + 1
            ));
        }
        if bytes.len() - off < incl_len {
            return Err(format!(
                "文件在第 {} 包处截断（数据不足 {incl_len} 字节）",
                frames.len() + 1
            ));
        }
        frames.push(RawFrame {
            ts_usec: (ts_sec * 1_000_000 + ts_sub) / resolution,
            data: bytes[off..off + incl_len].to_vec(),
        });
        off += incl_len;
    }
    Ok(PcapFile { dlt: dlt as i32, frames })
}

// ══════════════════════════════════════════════════════════════════════════
// 对照组：protocol_verify::run_one 的 1:1 转写（离线全量链）
// ══════════════════════════════════════════════════════════════════════════

/// 一条 `0x1316` 命中（对账字段；CLI 另打印的 seq / 流标签等不参与对账）。
#[derive(Debug, PartialEq, Eq)]
struct RefHit {
    my_whitelist_json: String,
    enemy_whitelist_json: String,
    t_wall_usec: Option<u64>,
    /// 命中时刻已见的最近 `0x131a` 回合观测（与流水线同序演进；对账 `turn_hint` 用）。
    turn_observed: Option<u32>,
}

#[derive(Debug, Default)]
struct RefOutcome {
    /// 采得会话密钥（无 0x1002 ⇒ None）。per-flow 语义下 = 最近采纳的全局兜底钥。
    key: Option<[u8; 16]>,
    /// per-flow 密钥表（DBT-PROTO-012：每流持钥、同流后写覆盖；排序稳定供对账比对）。
    flow_keys: Vec<(FlowKey, [u8; 16])>,
    /// `0x1316` 命中总数（去重前；对应 CLI「命中 N 帧」）。
    raw_hit_count: usize,
    /// 同 run 内连续去重后的命中序列（对账基准）。
    hits: Vec<RefHit>,
    /// `0x4013` 中长度不符、未解密计数（key 就绪后）。
    undecryptable: u64,
    /// `0x131a` 提取成功总数（去重前；对账流水线 `turn_hits_total`）。
    turn_hits: u64,
    /// `0x3bc` 提取出 ≥1 名的总数（去重前；对账流水线 `starter_hits_total`）。
    starter_hits: u64,
}

/// 离线全量链：**逐行对应** `protocol_verify/src/main.rs::run_one`（msg_types=[0x1316]、
/// 无 `--key` / `--local-ip`），下行注释标注与 CLI 的对应步骤。
fn reference_verify(frames: &[RawFrame], dlt: i32) -> RefOutcome {
    // CLI：scan_frames → reassemble → wire_runs → scan_flows
    let (segments, _stats) = scan_frames(frames, dlt);
    let reassembled: Vec<ReassembledFlow> = reassemble(&segments);
    let wire_runs: Vec<Vec<WireRun>> = reassembled.iter().map(|f| f.wire_runs()).collect();
    let (packets, per_flow) = protocol_wire::be21::scan_flows(&wire_runs);

    // CLI：帧 → 流归属展开 owner[]
    let mut owner: Vec<usize> = Vec::new();
    for (flow_index, scans) in per_flow.iter().enumerate() {
        for scan in scans {
            owner.extend(std::iter::repeat(flow_index).take(scan.packets.len()));
        }
    }

    // 采钥（per-flow，DBT-PROTO-012 定案 2026-10-13；与 pipeline.rs 同语义）：每个 0x1002
    // 写入所属流（同流后写覆盖），`latest` = 最近采纳的全局兜底钥（无自有钥的流回退）。
    // 旧口径「流量采集内首个 0x1002 即停」为全局单钥假设——多连接语料（三流三钥）下与
    // 流水线「最后覆盖」恒分歧，两实现现已统一为游戏真实模型。
    let mut flow_keys: BTreeMap<FlowKey, [u8; 16]> = BTreeMap::new();
    let mut latest: Option<[u8; 16]> = None;
    let mut anchor: Option<std::net::IpAddr> = None;
    for (index, packet) in packets.iter().enumerate() {
        if packet.cmd != be21::CMD_ACK || index >= owner.len() {
            continue;
        }
        if let Some(candidate) = be21::session_key(packet) {
            if let Ok(k) = <[u8; 16]>::try_from(candidate) {
                flow_keys.insert(reassembled[owner[index]].key, k);
                latest = Some(k);
                anchor = Some(reassembled[owner[index]].key.dst);
            }
        }
    }

    let Some(_) = latest else {
        // 无 key ⇒ 明确放弃，不解密（不猜）
        return RefOutcome::default();
    };

    let mut outcome = RefOutcome { key: latest, ..RefOutcome::default() };
    // 同 run 内连续去重（与流水线同口径的对账过滤；CLI 本身不去重）
    let mut dedup_run: usize = 0;
    let mut dedup_flow: usize = 0;
    let mut dedup_content: Option<(String, String)> = None;
    // 回合观测（与流水线 process_turn 同序演进：值级去重；不设钟门——回放语料 ts_at 恒可得）
    let mut ref_last_turn: Option<u32> = None;

    for (index, packet) in packets.iter().enumerate() {
        if packet.cmd != be21::CMD_DATA || index >= owner.len() {
            continue;
        }
        // per-flow 取钥（同 pipeline.rs 优先级：本流钥 → 全局兜底钥）。
        let flow = &reassembled[owner[index]];
        let Some(key) = flow_keys.get(&flow.key).copied().or(latest) else {
            continue; // 理论不可达（latest 兜底非空）；防御性跳过（不猜，L1-019）
        };
        let skeleton = match crypto::inspect_body(&packet.body, &key) {
            Ok(Some(skeleton)) => skeleton,
            Ok(None) => {
                outcome.undecryptable += 1;
                continue;
            }
            Err(_) => continue, // CLI 视为致命；转写层按跳过计数（实测语料无此分支）
        };
        let direction = match anchor {
            Some(ip) if flow.key.src == ip => Direction::C2s,
            Some(_) => Direction::S2c,
            None => Direction::Unknown,
        };
        let (header, payload) = tgcp::parse_tgcp_header(&skeleton.plaintext, direction);
        if !header.is_parsed() {
            continue;
        }
        let Some(msg_type) = header.msg_type else {
            continue;
        };
        let proto_len = if skeleton.trailer_ok {
            payload.len().saturating_sub(TRAILER_TAIL_LEN)
        } else {
            payload.len()
        };
        // `0x131a` 回合观测：提取成功才计数 + 值级去重（与流水线口径一致）
        if msg_type == protocol_wire::turn::TURN_MSG_TYPE {
            if let Some(turn) =
                protocol_wire::turn::extract_turn_observation(&payload[..proto_len], Some(msg_type))
                    .turn
            {
                outcome.turn_hits += 1;
                if ref_last_turn != Some(turn) {
                    ref_last_turn = Some(turn);
                }
            }
            continue;
        }
        // `0x3bc` 首发阵容：提取出 ≥1 名才计数（与流水线口径一致）
        if msg_type == protocol_wire::starter::STARTER_MSG_TYPE {
            if !protocol_wire::starter::extract_starter_lineup(&payload[..proto_len], Some(msg_type))
                .my_pets
                .is_empty()
            {
                outcome.starter_hits += 1;
            }
            continue;
        }
        if msg_type != protocol_wire::lineup::LINEUP_MSG_TYPE {
            continue;
        }
        outcome.raw_hit_count += 1;
        let snapshot =
            protocol_wire::lineup::extract_lineup_snapshot(&payload[..proto_len], Some(msg_type));
        // ADR-114 P3：参照环与流水线同口径——creature 可用时按 `[帧内名, 种子形态名]`
        // 产对（B2 形态收紧），否则按侧回落名单-only 快照（见 pipeline.rs process_lineup）。
        let creatures =
            protocol_wire::extract_lineup_creatures(&payload[..proto_len], Some(msg_type));
        let my = if creatures.applicable && !creatures.my.is_empty() {
            super::creature_whitelist_pairs_json(&creatures.my)
        } else {
            snapshot.my_whitelist_json()
        };
        let enemy = if creatures.applicable && !creatures.enemy.is_empty() {
            super::creature_whitelist_pairs_json(&creatures.enemy)
        } else {
            snapshot.enemy_whitelist_json()
        };
        // CLI：t_wall = flow.ts_at(run_index, stream_offset)
        let ts = flow.ts_at(packet.run_index, packet.stream_offset);
        let content = (my.clone(), enemy.clone());
        let duplicate =
            dedup_flow == owner[index] && dedup_run == packet.run_index && dedup_content.as_ref() == Some(&content);
        if duplicate {
            continue;
        }
        dedup_flow = owner[index];
        dedup_run = packet.run_index;
        dedup_content = Some(content);
        outcome.hits.push(RefHit {
            my_whitelist_json: my,
            enemy_whitelist_json: enemy,
            t_wall_usec: ts,
            turn_observed: ref_last_turn,
        });
    }
    outcome.flow_keys = flow_keys.into_iter().collect();
    outcome
}

// ══════════════════════════════════════════════════════════════════════════
// 实验组驱动：pcap 帧 → filter_frame（live 同款过滤）→ 流水线攒批回放
// ══════════════════════════════════════════════════════════════════════════

/// 按「每 batch_frames 帧刷一批」回放（batch_frames=usize::MAX ≙ 单批）。
/// 返回 `(载荷, 白名单对账, 回合观测对账, 首发阵容对账, per-flow 密钥表快照)`。
fn replay_via_pipeline(
    frames: &[RawFrame],
    dlt: i32,
    batch_frames: usize,
) -> (
    Vec<ProtocolFeedPayload>,
    (Option<[u8; 16]>, u64, u64),
    (u64, u64),
    (u64, u64),
    Vec<(FlowKey, [u8; 16])>,
) {
    let mut pipeline = ProtocolPipeline::new();
    let mut payloads: Vec<ProtocolFeedPayload> = Vec::new();
    let mut batch: Vec<protocol_wire::TcpSegment> = Vec::new();
    for frame in frames {
        match filter_frame(&frame.data, dlt, frame.ts_usec) {
            FrameFilter::Hit(seg) => {
                batch.push(*seg);
                if batch.len() >= batch_frames {
                    payloads.extend(pipeline.ingest(&batch));
                    batch.clear();
                }
            }
            // DBT-PROTO-083：非协议端口段走 OffPort（只做连接普查，不入解析流水线）。
            FrameFilter::Miss | FrameFilter::Malformed(_) | FrameFilter::OffPort(_) => {}
        }
    }
    if !batch.is_empty() {
        payloads.extend(pipeline.ingest(&batch));
    }
    (
        payloads,
        pipeline.reconciliation(),
        pipeline.turn_reconciliation(),
        pipeline.starter_reconciliation(),
        pipeline.flow_keys_snapshot(),
    )
}

/// 语料发现：`tools/protocol/state/campaign_*/gameplay*.pcap`（仓内相对 CARGO_MANIFEST_DIR）。
fn discover_campaign_pcaps() -> Vec<PathBuf> {
    let state_dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../tools/protocol/state");
    let mut out: Vec<PathBuf> = Vec::new();
    let Ok(entries) = std::fs::read_dir(&state_dir) else {
        return out;
    };
    let mut campaigns: Vec<PathBuf> = entries
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir() && p.file_name().is_some_and(|n| n.to_string_lossy().starts_with("campaign_")))
        .collect();
    campaigns.sort();
    for campaign in campaigns {
        let Ok(files) = std::fs::read_dir(&campaign) else {
            continue;
        };
        let mut pcaps: Vec<PathBuf> = files
            .flatten()
            .map(|e| e.path())
            .filter(|p| {
                p.file_name()
                    .is_some_and(|n| n.to_string_lossy().starts_with("gameplay") && n.to_string_lossy().ends_with(".pcap"))
            })
            .collect();
        pcaps.sort();
        out.extend(pcaps);
    }
    out
}

/// 对账断言：参照 = 全量链（+同口径去重），实验 = 流水线回放。
fn assert_reconciliation(pcap: &Path, frames: &[RawFrame], dlt: i32) -> (usize, usize, usize, usize) {
    let reference = reference_verify(frames, dlt);
    let (payloads, pipeline_recon, turn_recon, starter_recon, pipeline_flow_keys) =
        replay_via_pipeline(frames, dlt, usize::MAX);

    // ① per-flow 密钥表一致（DBT-PROTO-012：流级键集对账，取代旧「全局单钥相等」——
    //    多连接语料（三流三钥）在旧口径下恒分歧）
    assert_eq!(
        pipeline_flow_keys,
        reference.flow_keys,
        "{pcap:?}：per-flow 采钥表不一致"
    );
    // ①' 全局兜底钥一致（最近采纳；单流语料与 ① 等价）
    assert_eq!(
        pipeline_recon.0.map(|k| hex_lower(&k)),
        reference.key.map(|k| hex_lower(&k)),
        "{pcap:?}：兜底钥不一致"
    );
    // ② 0x1316 命中总数一致（去重前）
    assert_eq!(
        pipeline_recon.1, reference.raw_hit_count as u64,
        "{pcap:?}：0x1316 命中数不一致"
    );
    // ③ 不可解密计数一致（DATA 帧集合一致的旁证）
    assert_eq!(
        pipeline_recon.2, reference.undecryptable,
        "{pcap:?}：不可解密计数不一致"
    );
    // ③′ 0x131a 回合观测命中一致（提取成功、去重前）
    assert_eq!(
        turn_recon.0, reference.turn_hits,
        "{pcap:?}：0x131a 命中数不一致"
    );
    // ④ 白名单事件逐条一致（同 run 去重后）：kind / 双侧 JSON / 帧钟 / 携带回合观测
    let lineup_payloads: Vec<&ProtocolFeedPayload> = payloads
        .iter()
        .filter(|p| p.kind == ProtocolFeedKind::LineupWhitelist)
        .collect();
    assert_eq!(
        lineup_payloads.len(),
        reference.hits.len(),
        "{pcap:?}：去重后事件数不一致"
    );
    for (index, (payload, hit)) in lineup_payloads.iter().zip(&reference.hits).enumerate() {
        assert_eq!(payload.kind, ProtocolFeedKind::LineupWhitelist, "{pcap:?}#{index}");
        assert_eq!(
            payload.my_whitelist_json.as_deref(),
            Some(hit.my_whitelist_json.as_str()),
            "{pcap:?}#{index}：我方白名单不一致"
        );
        assert_eq!(
            payload.enemy_whitelist_json.as_deref(),
            Some(hit.enemy_whitelist_json.as_str()),
            "{pcap:?}#{index}：敌方白名单不一致"
        );
        assert_eq!(
            payload.t_wall_usec, hit.t_wall_usec,
            "{pcap:?}#{index}：帧钟不一致（须逐段反查同值）"
        );
        assert_eq!(
            payload.turn_hint, hit.turn_observed,
            "{pcap:?}#{index}：携带回合观测不一致"
        );
        assert!(payload.status.is_none());
    }
    // ③″ 0x3bc 首发阵容命中一致（提取出 ≥1 名、去重前）
    assert_eq!(
        starter_recon.0, reference.starter_hits,
        "{pcap:?}：0x3bc 命中数不一致"
    );
    // ④′ 回合观测事件：值级去重后产出数一致 + 载荷形态（白名单恒 null、帧钟恒 Some）
    let turn_payloads: Vec<&ProtocolFeedPayload> = payloads
        .iter()
        .filter(|p| p.kind == ProtocolFeedKind::TurnObservation)
        .collect();
    assert_eq!(
        turn_payloads.len() as u64, turn_recon.1,
        "{pcap:?}：回合观测产出数与计数不一致"
    );
    for (index, payload) in turn_payloads.iter().enumerate() {
        assert!(payload.turn_hint.is_some(), "{pcap:?}#turn{index}");
        assert!(payload.t_wall_usec.is_some(), "{pcap:?}#turn{index}");
        assert_eq!(payload.my_whitelist_json, None, "{pcap:?}#turn{index}");
        assert_eq!(payload.enemy_whitelist_json, None, "{pcap:?}#turn{index}");
    }
    // ④″ 首发阵容事件：产出数一致 + 载荷形态（我方必有名单、敌方恒 null=不动敌侧、帧钟恒 Some）
    let starter_payloads: Vec<&ProtocolFeedPayload> = payloads
        .iter()
        .filter(|p| p.kind == ProtocolFeedKind::StarterLineup)
        .collect();
    assert_eq!(
        starter_payloads.len() as u64, starter_recon.1,
        "{pcap:?}：首发阵容产出数与计数不一致"
    );
    for (index, payload) in starter_payloads.iter().enumerate() {
        assert!(payload.my_whitelist_json.is_some(), "{pcap:?}#starter{index}");
        assert_eq!(payload.enemy_whitelist_json, None, "{pcap:?}#starter{index}");
        assert!(payload.t_wall_usec.is_some(), "{pcap:?}#starter{index}");
    }
    (
        lineup_payloads.len(),
        reference.raw_hit_count,
        turn_payloads.len(),
        starter_payloads.len(),
    )
}

// ══════════════════════════════════════════════════════════════════════════
// A3 测试
// ══════════════════════════════════════════════════════════════════════════

/// 全语料回放对账：每 pcap「流水线单批回放 ↔ protocol-verify 转写链」逐条一致。
#[test]
fn campaign_replay_reconciliation() {
    let pcaps = discover_campaign_pcaps();
    if pcaps.is_empty() {
        println!(
            "[跳过] 未发现 campaign 语料（{{CARGO_MANIFEST_DIR}}/../../tools/protocol/state/campaign_*/gameplay*.pcap 不在盘）——离线对账未执行（Stage C env-var 前例同口径，显式跳过非静默）"
        );
        return;
    }
    let mut reconciled = 0usize;
    let mut keyless = 0usize;
    let mut skipped = 0usize;
    let mut emitted_total = 0usize;
    let mut hit_total = 0usize;
    let mut turn_total = 0usize;
    let mut turn_reconciled = 0usize;
    let mut starter_total = 0usize;
    for pcap in &pcaps {
        let pcap_file = match read_pcap(pcap) {
            Ok(f) => f,
            Err(e) => {
                // 实测 campaign_20260917_0414/gameplay_1.pcap 尾部截断（protocol-verify CLI 同样报错）
                println!("[跳过] {}：{e}", pcap.display());
                skipped += 1;
                continue;
            }
        };
        let (emitted, raw_hits, turn_hits, starter_hits) =
            assert_reconciliation(pcap, &pcap_file.frames, pcap_file.dlt);
        if raw_hits == 0 {
            keyless += 1;
        } else {
            reconciled += 1;
        }
        if turn_hits > 0 {
            turn_reconciled += 1;
        }
        emitted_total += emitted;
        hit_total += raw_hits;
        turn_total += turn_hits;
        starter_total += starter_hits;
        println!(
            "[一致] {}：0x1316 命中={raw_hits}（去重后事件 {emitted}）0x131a 回合观测={turn_hits} 0x3bc 首发阵容={starter_hits}",
            pcap.display()
        );
    }
    println!(
        "回放对账汇总：pcap 总数={} 含钥且命中={reconciled}（事件 {emitted_total} / 命中 {hit_total}）无钥={keyless} 损坏跳过={skipped} 回合观测非零局数={turn_reconciled}（观测事件 {turn_total}）首发阵容事件 {starter_total}",
        pcaps.len()
    );
    assert!(
        reconciled >= 1,
        "至少 1 个含钥 pcap 完成命中级对账（当前语料应为 5 个）"
    );
    // 回合观测不作硬断言（语料属性，非链路判定）：在盘语料的 0x131a 全部位于无钥局
    // （2100 的 g2~g5 靠 latest.key 回放，进程级 key 纪律禁测试落盘依赖），含钥局 g1 恰
    // 无 0x131a ⇒ 真实语料对账恒 0=0。流水线回合观测分支的确定性覆盖 =
    // pipeline.rs `turn_observation_value_dedup_and_lineup_attachment`（合成加密帧），
    // live 实测归 T-1/M1。此处仅打印，供语料结构变化时人工察觉。
    if turn_total == 0 {
        println!(
            "[登记] 语料含钥局均无 0x131a（回合观测对账 0=0，一致性仍被校验）；端到端覆盖见合成加密帧测试"
        );
    }
    if starter_total == 0 {
        println!(
            "[登记] 语料含钥局均无 0x3bc 提取命中（首发阵容对账 0=0，一致性仍被校验）——正常语料应含钥局必有 0x3bc（首发界面推送），归零 = 提取回归或语料被替换"
        );
    }
}

/// 批切边界（帧跨批到达）：同 pcap 按 7 帧/批回放 ⇒ 与单批回放产出完全一致（真实语料）。
#[test]
fn campaign_replay_batch_split_equivalence() {
    let pcaps = discover_campaign_pcaps();
    if pcaps.is_empty() {
        println!("[跳过] 未发现 campaign 语料（同 campaign_replay_reconciliation）");
        return;
    }
    let mut checked = 0usize;
    for pcap in &pcaps {
        let Ok(pcap_file) = read_pcap(pcap) else {
            continue; // 损坏语料由全量对账测试显式登记
        };
        let (single, single_recon, single_turn, single_starter, single_flow_keys) =
            replay_via_pipeline(&pcap_file.frames, pcap_file.dlt, usize::MAX);
        let (stepped, stepped_recon, stepped_turn, stepped_starter, stepped_flow_keys) =
            replay_via_pipeline(&pcap_file.frames, pcap_file.dlt, 7);
        assert_eq!(single, stepped, "{pcap:?}：7 帧/批与单批产出不一致");
        assert_eq!(single_recon, stepped_recon, "{pcap:?}：批切影响内部计数");
        assert_eq!(single_turn, stepped_turn, "{pcap:?}：批切影响回合观测计数");
        assert_eq!(single_starter, stepped_starter, "{pcap:?}：批切影响首发阵容计数");
        assert_eq!(single_flow_keys, stepped_flow_keys, "{pcap:?}：批切影响 per-flow 采钥");
        checked += 1;
    }
    println!("批切等价：{checked} 个 pcap（7 帧/批 ≡ 单批）");
    assert!(checked >= 1);
}

// ── 合成端到端：DLT 三态 + pcap 容器拒绝面（无密文依赖） ────────────────────

/// 造 IPv4 + TCP 帧（校验和填 0：本层不校验和；flows.rs 测试同款）。
fn ipv4_tcp(src: [u8; 4], dst: [u8; 4], sport: u16, dport: u16, seq: u32, payload: &[u8]) -> Vec<u8> {
    const IPV4_MIN: usize = 20;
    const TCP_MIN: usize = 20;
    let total = (IPV4_MIN + TCP_MIN + payload.len()) as u16;
    let mut pkt = vec![0u8; IPV4_MIN + TCP_MIN];
    pkt[0] = 0x45;
    pkt[2..4].copy_from_slice(&total.to_be_bytes());
    pkt[8] = 64;
    pkt[9] = 6; // TCP
    pkt[12..16].copy_from_slice(&src);
    pkt[16..20].copy_from_slice(&dst);
    pkt[20..22].copy_from_slice(&sport.to_be_bytes());
    pkt[22..24].copy_from_slice(&dport.to_be_bytes());
    pkt[24..28].copy_from_slice(&seq.to_be_bytes());
    pkt[32] = 0x50;
    pkt[33] = 0x18; // PSH|ACK
    pkt.extend_from_slice(payload);
    pkt
}

/// BE21 帧（pipeline 测试同款结构：magic 2B + 固定头 21B + header_extra + body）。
fn be21_frame(cmd: u16, header_extra: &[u8], body: &[u8]) -> Vec<u8> {
    let hdr_len = (21 + header_extra.len()) as u32;
    let mut frame = Vec::new();
    frame.extend_from_slice(b"\x33\x66");
    frame.extend_from_slice(&[0x00, 0x0b, 0x00, 0x0b]);
    frame.extend_from_slice(&cmd.to_be_bytes());
    frame.push(0x00);
    frame.extend_from_slice(&1u32.to_be_bytes());
    frame.extend_from_slice(&hdr_len.to_be_bytes());
    frame.extend_from_slice(&(body.len() as u32).to_be_bytes());
    frame.extend_from_slice(header_extra);
    frame.extend_from_slice(body);
    frame
}

/// `filter_frame` × DLT 三态（EN10MB / NULL / RAW）：同一游戏帧三种链路封装都应命中。
#[test]
fn filter_frame_hits_on_all_supported_dlts() {
    let server = [122u8, 192, 37, 25];
    let client = [192u8, 168, 0, 105];
    let key = *b"0123456789abcdef";
    let mut extra = vec![0xAA, 0xBB];
    extra.extend_from_slice(&key);
    let body = be21_frame(be21::CMD_ACK, &extra, b"");
    let ippkt = ipv4_tcp(server, client, super::PROTOCOL_PORT, 5513, 1, &body);

    // EN10MB：14 字节以太头
    let mut eth = vec![0u8; 14];
    eth[12..14].copy_from_slice(&0x0800u16.to_be_bytes());
    eth.extend_from_slice(&ippkt);
    // NULL：4 字节 AF_INET
    let mut lo = 2u32.to_be_bytes().to_vec();
    lo.extend_from_slice(&ippkt);

    for (dlt, frame) in [
        (protocol_wire::DLT_EN10MB, eth.as_slice()),
        (protocol_wire::DLT_NULL, lo.as_slice()),
        (protocol_wire::DLT_RAW, ippkt.as_slice()),
    ] {
        match filter_frame(frame, dlt, 42) {
            FrameFilter::Hit(seg) => {
                assert_eq!(seg.ts_usec, 42, "dlt={dlt}");
                assert_eq!(seg.payload, body.as_slice(), "dlt={dlt}");
            }
            other => panic!("dlt={dlt} 应命中，实际 {other:?}"),
        }
    }
    // 不支持 DLT ⇒ Malformed（不猜测）
    assert!(matches!(
        filter_frame(&ippkt, 999, 1),
        FrameFilter::Malformed(_)
    ));
    // 端口不符 ⇒ OffPort（DBT-PROTO-083：交连接普查，不进解析流水线）
    let other_port = ipv4_tcp(server, client, 12345, 5513, 1, &body);
    assert!(matches!(
        filter_frame(&other_port, protocol_wire::DLT_RAW, 1),
        FrameFilter::OffPort(_)
    ));
}

/// pcap 薄壳拒绝面：pcapng magic / 未知 magic 显式拒绝（不硬解）。
#[test]
fn pcap_reader_rejects_pcapng_and_unknown_magic() {
    let dir = std::env::temp_dir();
    let pcapng = dir.join("loy_b22_replay_pcapng.bin");
    let mut pcapng_bytes = 0x0A0D0D0Au32.to_le_bytes().to_vec();
    pcapng_bytes.extend_from_slice(&[0u8; 32]); // 超过全局头长度，越过长度前置检查
    std::fs::write(&pcapng, &pcapng_bytes).unwrap();
    assert!(read_pcap(&pcapng).unwrap_err().contains("pcapng"));
    let unknown = dir.join("loy_b22_replay_unknown.bin");
    let mut unknown_bytes = 0x12345678u32.to_le_bytes().to_vec();
    unknown_bytes.extend_from_slice(&[0u8; 32]);
    std::fs::write(&unknown, &unknown_bytes).unwrap();
    assert!(read_pcap(&unknown).unwrap_err().contains("magic"));
    let _ = std::fs::remove_file(&pcapng);
    let _ = std::fs::remove_file(&unknown);
}

/// 合成 pcap（以太封装）端到端：容器读取 → filter_frame → 流水线采钥。
#[test]
fn synthetic_pcap_end_to_end_key_adoption() {
    let server = [122u8, 192, 37, 25];
    let client = [192u8, 168, 0, 105];
    let key = *b"0123456789abcdef";
    let mut extra = vec![0xAA, 0xBB];
    extra.extend_from_slice(&key);
    let body = be21_frame(be21::CMD_ACK, &extra, b"");
    let ippkt = ipv4_tcp(server, client, super::PROTOCOL_PORT, 5513, 1, &body);
    let mut eth = vec![0u8; 14];
    eth[12..14].copy_from_slice(&0x0800u16.to_be_bytes());
    eth.extend_from_slice(&ippkt);

    // 手工组 pcap：全局头（USEC, DLT_EN10MB）+ 1 条记录
    let mut pcap: Vec<u8> = Vec::new();
    pcap.extend_from_slice(&MAGIC_USEC.to_le_bytes());
    pcap.extend_from_slice(&[2u8, 0, 0, 0]); // 版本 2.4
    pcap.extend_from_slice(&[0u8, 0, 0, 0]); // thiszone
    pcap.extend_from_slice(&[0u8, 0, 0, 0]); // sigfigs
    pcap.extend_from_slice(&262_144u32.to_le_bytes()); // snaplen
    pcap.extend_from_slice(&1u32.to_le_bytes()); // DLT_EN10MB
    pcap.extend_from_slice(&123u32.to_le_bytes()); // ts_sec
    pcap.extend_from_slice(&456u32.to_le_bytes()); // ts_usec
    pcap.extend_from_slice(&(eth.len() as u32).to_le_bytes());
    pcap.extend_from_slice(&(eth.len() as u32).to_le_bytes());
    pcap.extend_from_slice(&eth);

    let dir = std::env::temp_dir();
    let path = dir.join("loy_b22_replay_synthetic.pcap");
    std::fs::write(&path, &pcap).unwrap();
    let parsed = read_pcap(&path).expect("合成 pcap 应可读");
    let _ = std::fs::remove_file(&path);
    assert_eq!(parsed.dlt, protocol_wire::DLT_EN10MB);
    assert_eq!(parsed.frames.len(), 1);
    assert_eq!(parsed.frames[0].ts_usec, 123_000_456);

    let (payloads, recon, turn_recon, starter_recon, flow_keys) =
        replay_via_pipeline(&parsed.frames, parsed.dlt, usize::MAX);
    assert!(payloads.is_empty()); // 无 0x1316 ⇒ 无载荷
    assert_eq!(recon.0, Some(key));
    assert_eq!(turn_recon, (0, 0)); // 无 0x131a ⇒ 无回合观测
    assert_eq!(starter_recon, (0, 0)); // 无 0x3bc ⇒ 无首发阵容
    // per-flow 采钥表：单流单 ACK ⇒ 恰一条（流键 = client/server 五元组方向归一）。
    assert_eq!(flow_keys.len(), 1, "单流语料应恰一条 per-flow 钥");
    assert_eq!(flow_keys[0].1, key);
}

/// per-flow 采钥（DBT-PROTO-012，2026-10-13）：多连接多钥——两条 TCP 流各持一钥
/// 互不覆盖（live 语料「三流三钥」形态的最小复现；旧全局单钥语义下只会剩最后一把，
/// 且对账两实现「首键 vs 末键」恒分歧——本测试即该债的最小回归锚）。
#[test]
fn multi_flow_per_flow_key_adoption() {
    let server = [122u8, 192, 37, 25];
    let client = [192u8, 168, 0, 105];
    let key_a = *b"0123456789abcdef";
    let key_b = *b"fedcba9876543210";
    let mut extra_a = vec![0xAA, 0xBB];
    extra_a.extend_from_slice(&key_a);
    let mut extra_b = vec![0xAA, 0xBB];
    extra_b.extend_from_slice(&key_b);
    let body_a = be21_frame(be21::CMD_ACK, &extra_a, b"");
    let body_b = be21_frame(be21::CMD_ACK, &extra_b, b"");
    let frames = vec![
        RawFrame {
            ts_usec: 1,
            data: ipv4_tcp(server, client, super::PROTOCOL_PORT, 5513, 1, &body_a),
        },
        RawFrame {
            ts_usec: 2,
            data: ipv4_tcp(server, client, super::PROTOCOL_PORT, 5514, 1, &body_b),
        },
    ];
    let reference = reference_verify(&frames, protocol_wire::DLT_RAW);
    assert_eq!(reference.flow_keys.len(), 2, "参照实现：两流各持一钥");

    let (payloads, recon, _, _, flow_keys) =
        replay_via_pipeline(&frames, protocol_wire::DLT_RAW, usize::MAX);
    assert!(payloads.is_empty());
    assert_eq!(flow_keys, reference.flow_keys, "流水线与参照 per-flow 键表一致");
    assert_eq!(recon.0, Some(key_b), "全局兜底钥 = 最近采纳（key_b）");
    let key_set: std::collections::HashSet<[u8; 16]> =
        flow_keys.iter().map(|(_, k)| *k).collect();
    assert!(
        key_set.contains(&key_a) && key_set.contains(&key_b),
        "两流异钥并存（旧全局语义会只剩最后一把）"
    );
}

/// DBT-PROTO-083：按流帧类分布——段数与字节按**单向流**分别累计、按段数降序导出。
///
/// 帧类命中（0x1316/0x131a/0x3bc/0x1324）需要真实加密帧，端到端覆盖由上面的回放测试
/// 承担；本测试只守「段数/字节按流归属」这一层不被全局计数吞掉。
#[test]
fn flow_census_counts_segments_per_flow() {
    use protocol_wire::flows::TcpSegment;
    let mut pipeline = ProtocolPipeline::new();
    let seg = |src: [u8; 4], sport: u16, dst: [u8; 4], dport: u16, len: usize| TcpSegment {
        ts_usec: 1,
        src: std::net::IpAddr::V4(src.into()),
        dst: std::net::IpAddr::V4(dst.into()),
        src_port: sport,
        dst_port: dport,
        seq: 0,
        ack: 0,
        flags: 0x010,
        payload: vec![0u8; len],
    };
    let server = [122u8, 192, 37, 25];
    let client = [192u8, 168, 0, 105];
    let s2c = seg(server, super::PROTOCOL_PORT, client, 5513, 10);
    let c2s = seg(client, 5513, server, super::PROTOCOL_PORT, 7);
    pipeline.ingest(&[s2c.clone(), s2c.clone(), c2s.clone()]);
    let census = pipeline.flow_census();
    assert_eq!(census.len(), 2, "两个方向是两条单向流");
    assert_eq!(census[0].counters.segments, 2);
    assert_eq!(census[0].counters.bytes, 20);
    assert_eq!(census[1].counters.segments, 1);
    assert_eq!(census[1].counters.bytes, 7);
    assert_eq!(census[0].flow.dst_port, 5513, "段数多者为 s2c 方向");
}

/// ADR-288 §八 本机整链回放：固定读 `tools/protocol/captures/battle_*.pcap`（目录已 gitignore，
/// pcap 含全接口流量，禁入库）。样本体积大，默认 ignore：
/// `cargo test --lib wild_encounter_replay -- --ignored --nocapture`。///
/// 校验：每条 `wild_encounter` 都是合法 JSON；至少出现过野怪；回放结束时已被结算清空。
#[test]
#[ignore = "需要本机 tools/protocol/captures/battle_*.pcap"]
fn wild_encounter_replay_local_captures() {
    let captures = Path::new(env!("CARGO_MANIFEST_DIR"))
        .ancestors()
        .nth(2)
        .expect("仓库根")
        .join("tools/protocol/captures");
    let mut pcaps: Vec<PathBuf> = std::fs::read_dir(&captures)
        .expect("captures 目录")
        .flatten()
        .map(|e| e.path())
        .filter(|p| {
            p.file_name()
                .is_some_and(|n| n.to_string_lossy().starts_with("battle_") && n.to_string_lossy().ends_with(".pcap"))
        })
        .collect();
    pcaps.sort();
    assert!(!pcaps.is_empty(), "未发现本机 pcap");
    for capture in pcaps {
        let pcap = read_pcap(&capture).expect("读取 pcap");
        let (payloads, ..) = replay_via_pipeline(&pcap.frames, pcap.dlt, 256);
        let events: Vec<(u64, String)> = payloads
            .iter()
            .filter(|p| p.kind == ProtocolFeedKind::WildEncounter)
            .map(|p| (p.t_wall_usec.unwrap_or(0), p.wild_units_json.clone().unwrap_or_default()))
            .collect();
        let settles = payloads.iter().filter(|p| p.kind == ProtocolFeedKind::BattleSettle).count();
        let t0 = events.first().map_or(0, |e| e.0);
        for (t, json) in &events {
            println!("t+{:7.1}s {json}", (t - t0) as f64 / 1e6);
        }
        println!("{}: wild_encounter={} battle_settle={settles}", capture.display(), events.len());
        let mut with_units = 0;
        for (_, json) in &events {
            let value: serde_json::Value = serde_json::from_str(json).expect("合法 JSON");
            if !value.as_array().expect("数组").is_empty() {
                with_units += 1;
            }
        }
        assert!(with_units > 0, "应至少产出一条野怪事件");
        assert_eq!(events.last().map(|e| e.1.as_str()), Some("[]"), "回放结束应已清空");
    }
}
