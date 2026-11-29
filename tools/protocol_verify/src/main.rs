//! `tools/protocol_verify` —— 线 A（协议真值 → 视觉白名单）**离线端到端实证夹具**。
//!
//! ---------------------------------------------------------------------------
//! 定位与边界
//! ---------------------------------------------------------------------------
//!
//! - **pcap 是平台取流产物**，按实施规范 v1 R-2a 不得进入 `core/` ⇒ pcap 解析薄壳落本 crate
//!   （与 `tools/capture_stress/` 同级：`tools` 下独立 bin crate，非 workspace member）。
//! - 协议数据提取**必须**走 `core/protocol-wire` 唯一实现（L1-016 / L2-011），本 crate **不复制任何算法**。
//! - 输出为**离线对账报告**：口径对齐 `tools/protocol/state/_dump_frame.py`，
//!   对账基准 = `tools/protocol/state/campaign_*/_dump1316_all3_deep.txt` 的实测名。
//!
//! 链路（全部为 `core/protocol-wire` 公开 API）：
//!
//! ```text
//! pcap → RawFrame → flows::scan_frames → flows::reassemble → ReassembledFlow::wire_runs
//!      → be21::scan_flows（帧 → 流归属展开 owner[]）
//!      → 0x1002 取 key（be21::session_key）/ 反推 c2s IP
//!      → 0x4013 crypto::inspect_body → tgcp::parse_tgcp_header（Direction）
//!      → 按 msg_type 过滤 → lineup::extract_lineup_snapshot
//! ```
//!
//! ---------------------------------------------------------------------------
//! 纪律
//! ---------------------------------------------------------------------------
//!
//! - 零 panic（L2-015）：一切越界读取走 `Result`，不 `unwrap` 生产路径；
//! - 缺 key **不猜**（L1-019）：无 `0x1002` 且未给 `--key` ⇒ 明示放弃，不用假 key 试解；
//! - 帧归属数不匹配 ⇒ 显式 `[警告]`（不静默截断，不假装对齐）；
//! - 长度不符 / 解密失败 ⇒ 计数上报（`inspect_body` 的 `Ok(None)` 语义），不当错误吞掉。

use std::collections::BTreeMap;
use std::process::ExitCode;

use protocol_wire::be21::{self, WireRun};
use protocol_wire::crypto::{self, BodySkeleton};
use protocol_wire::direction::Direction;
use protocol_wire::flows::{ipv4_str, reassemble, scan_frames, RawFrame, ReassembledFlow};
use protocol_wire::lineup::{self, LineupSnapshot};
use protocol_wire::hex_lower;
use protocol_wire::tgcp::{self, TgcpHeader};

// ---- pcap 容器常量（与 tools/protocol/capture.py 同名同义，L1-012）----

/// 经典 pcap magic（微秒时间戳）。
const MAGIC_USEC: u32 = 0xA1B2_C3D4;
/// 经典 pcap magic（纳秒时间戳）。
const MAGIC_NSEC: u32 = 0xA1B3_C2D4;
/// pcapng magic —— 本夹具不支持，**显式拒绝**而非按残缺 pcap 硬解。
const PCAPNG_MAGIC: u32 = 0x0A0D_0D0A;
/// 全局头长度。
const GLOBAL_HEADER_LEN: usize = 24;
/// 每帧记录头长度（4×u32）。
const PKTHDR_LEN: usize = 16;
/// snaplen 上限（与 capture.py `MAX_SNAPLEN` 同值）。
const MAX_SNAPLEN: u32 = 262_144;

const USAGE: &str = "\
protocol-verify —— 线 A 离线端到端实证夹具（pcap → 0x1316 → 阵容白名单 JSON）

用法：
  protocol-verify <pcap> [<pcap> ...] [选项]

选项：
  --key <hex|ascii>   会话 key（16 字节 hex 或 16 字节 ASCII）；缺省从流量采集内 0x1002 提取
  --local-ip <a.b.c.d> 本机 IP（c2s 方向锚）；缺省由 0x1002 接收侧反推
  --msg-type <列表>    目标 msg_type，逗号分隔，支持 0x 前缀（默认 0x1316）
  --max <n>            每个 msg_type 最多展示 n 帧（默认全展）
  -h, --help           显示本帮助

退出码：0 全部成功；1 有 pcap 处理失败；2 参数错误";

fn main() -> ExitCode {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    if argv.iter().any(|a| a == "-h" || a == "--help") {
        println!("{USAGE}");
        return ExitCode::SUCCESS;
    }
    let args = match parse_args(argv) {
        Ok(args) => args,
        Err(exc) => {
            eprintln!("参数错误：{exc}\n\n{USAGE}");
            return ExitCode::from(2);
        }
    };

    let mut failed = 0usize;
    for path in &args.pcaps {
        println!();
        if let Err(exc) = run_one(path, &args) {
            eprintln!("[失败] {path}：{exc}");
            failed += 1;
        }
    }
    if failed == 0 {
        ExitCode::SUCCESS
    } else {
        ExitCode::from(1)
    }
}

// ---- 命令行 ----

struct Args {
    pcaps: Vec<String>,
    key: Option<String>,
    local_ip: Option<[u8; 4]>,
    msg_types: Vec<u16>,
    max: Option<usize>,
}

fn parse_args(argv: Vec<String>) -> Result<Args, String> {
    let mut pcaps: Vec<String> = Vec::new();
    let mut key: Option<String> = None;
    let mut local_ip: Option<[u8; 4]> = None;
    let mut msg_types: Vec<u16> = vec![lineup::LINEUP_MSG_TYPE];
    let mut max: Option<usize> = None;

    let mut it = argv.into_iter();
    while let Some(arg) = it.next() {
        match arg.as_str() {
            "--key" => key = Some(it.next().ok_or("--key 缺少取值")?),
            "--local-ip" => {
                let text = it.next().ok_or("--local-ip 缺少取值")?;
                local_ip = Some(parse_ipv4_arg(&text)?);
            }
            "--msg-type" => {
                let text = it.next().ok_or("--msg-type 缺少取值")?;
                msg_types = parse_msg_types(&text)?;
            }
            "--max" => {
                let text = it.next().ok_or("--max 缺少取值")?;
                max = Some(
                    text.parse::<usize>()
                        .map_err(|_| format!("--max 非法：{text}"))?,
                );
            }
            other if other.starts_with("--") => return Err(format!("未知参数：{other}")),
            other => pcaps.push(other.to_string()),
        }
    }
    if pcaps.is_empty() {
        return Err("至少需要一个 pcap 路径".to_string());
    }
    Ok(Args {
        pcaps,
        key,
        local_ip,
        msg_types,
        max,
    })
}

fn parse_ipv4_arg(text: &str) -> Result<[u8; 4], String> {
    let parts: Vec<&str> = text.split('.').collect();
    if parts.len() != 4 {
        return Err(format!("--local-ip 非法：{text}"));
    }
    let mut out = [0u8; 4];
    for (index, part) in parts.iter().enumerate() {
        out[index] = part
            .parse::<u8>()
            .map_err(|_| format!("--local-ip 非法：{text}"))?;
    }
    Ok(out)
}

fn parse_msg_types(text: &str) -> Result<Vec<u16>, String> {
    let mut out: Vec<u16> = Vec::new();
    for raw in text.split(',') {
        let item = raw.trim();
        if item.is_empty() {
            continue;
        }
        let value = match item.strip_prefix("0x").or_else(|| item.strip_prefix("0X")) {
            Some(hex) => u16::from_str_radix(hex, 16).map_err(|_| format!("--msg-type 非法：{item}"))?,
            None => item
                .parse::<u16>()
                .map_err(|_| format!("--msg-type 非法：{item}"))?,
        };
        out.push(value);
    }
    if out.is_empty() {
        return Err("--msg-type 未给出有效取值".to_string());
    }
    Ok(out)
}

// ---- pcap 薄壳（R-2a：取流产物解析留在 core 之外）----

struct PcapFile {
    dlt: i32,
    snaplen: u32,
    frames: Vec<RawFrame>,
    truncated_frames: u64,
}

fn le_u32(buf: &[u8], off: usize) -> Result<u32, String> {
    let slice = buf
        .get(off..off + 4)
        .ok_or_else(|| format!("pcap 读取越界：u32 @ {off}（len={}）", buf.len()))?;
    Ok(u32::from_le_bytes([slice[0], slice[1], slice[2], slice[3]]))
}

/// 读经典 pcap（仅此一种容器；pcapng / 未知 magic **显式拒绝**，不硬解）。
fn read_pcap(path: &str) -> Result<PcapFile, String> {
    let bytes = std::fs::read(path).map_err(|exc| format!("读取失败：{exc}"))?;
    if bytes.len() < GLOBAL_HEADER_LEN {
        return Err(format!(
            "全局头不足 {GLOBAL_HEADER_LEN} 字节（实际 {}）",
            bytes.len()
        ));
    }
    let magic = le_u32(&bytes, 0)?;
    if magic == PCAPNG_MAGIC {
        return Err(
            "该文件是 pcapng 格式（Wireshark 4 默认另存格式），本夹具仅支持经典 pcap；请另存为 pcap"
                .to_string(),
        );
    }
    let resolution: u64 = match magic {
        MAGIC_USEC => 1,
        MAGIC_NSEC => 1000,
        other => return Err(format!("不支持的 pcap magic：0x{other:08x}")),
    };
    let snaplen = le_u32(&bytes, 16)?;
    let dlt = le_u32(&bytes, 20)?;
    if snaplen == 0 || snaplen > MAX_SNAPLEN {
        return Err(format!(
            "全局头 snaplen 非法：{snaplen}（期望 (0, {MAX_SNAPLEN}]）"
        ));
    }

    let mut frames: Vec<RawFrame> = Vec::new();
    let mut truncated_frames = 0u64;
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
        let orig_len = le_u32(&bytes, off + 12)? as usize;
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
        if orig_len > incl_len {
            // snaplen 截断：帧不可当作完整帧参与解析，如实计数（L1-019）。
            truncated_frames += 1;
        }
        frames.push(RawFrame {
            ts_usec: (ts_sec * 1_000_000 + ts_sub) / resolution,
            data: bytes[off..off + incl_len].to_vec(),
        });
        off += incl_len;
    }

    Ok(PcapFile {
        dlt: dlt as i32,
        snaplen,
        frames,
        truncated_frames,
    })
}

// ---- 单个 pcap 的完整实证 ----

/// 一条命中的 `0x4013` 帧及其全部派生事实（原样留存，打印阶段不再重算）。
struct Hit {
    frame_index: usize,
    flow_index: usize,
    run_index: usize,
    stream_offset: usize,
    seq: u32,
    body_len: usize,
    msg_type: u16,
    header: TgcpHeader,
    payload: Vec<u8>,
    skeleton: BodySkeleton,
    ts: Option<u64>,
    proto_len: usize,
    snapshot: LineupSnapshot,
}

fn run_one(path: &str, args: &Args) -> Result<(), String> {
    let pcap = read_pcap(path)?;
    let (segments, stats) = scan_frames(&pcap.frames, pcap.dlt);
    let reassembled: Vec<ReassembledFlow> = reassemble(&segments);
    let wire_runs: Vec<Vec<WireRun>> = reassembled.iter().map(|f| f.wire_runs()).collect();
    let (packets, per_flow) = be21::scan_flows(&wire_runs);

    let base = std::path::Path::new(path)
        .file_name()
        .map(|s| s.to_string_lossy().to_string())
        .unwrap_or_else(|| path.to_string());
    println!("=== {path} ===");
    println!(
        "pcap={base}  snaplen={}  dlt={}  帧扫描={}  TCP帧={}  带载荷TCP帧={}  截断帧={}",
        pcap.snaplen, pcap.dlt, stats.frames, stats.tcp_frames, stats.tcp_with_payload,
        pcap.truncated_frames
    );
    println!(
        "解析失败帧={}  非TCP={}  IP分片={}  其它链路={}  单向流={}  切出帧={}",
        stats.parse_errors,
        stats.non_tcp,
        stats.ip_fragments,
        stats.other_link,
        reassembled.len(),
        packets.len()
    );
    println!(
        "cmd 直方图：{}",
        histogram_text(&packets)
    );

    // ---- 帧 → 流归属展开（照抄 _dump_frame.py 的 owner[]）----
    let mut owner: Vec<usize> = Vec::new();
    for (flow_index, scans) in per_flow.iter().enumerate() {
        for scan in scans {
            owner.extend(std::iter::repeat(flow_index).take(scan.packets.len()));
        }
    }
    if owner.len() != packets.len() {
        println!(
            "[警告] 帧归属数不匹配：{} vs {}（按序截断对齐）",
            owner.len(),
            packets.len()
        );
    }
    owner.truncate(packets.len());

    // ---- key：`--key` 优先（preset = 兜底钥语义），否则流量采集内 0x1002 per-flow 采钥 ----
    // （DBT-PROTO-012，2026-10-13：游戏真实模型 = 每流持钥、同流后写覆盖；无自有钥的流
    //  回退「最近采纳的全局兜底钥」。旧「首个 0x1002 即停」全局单钥语义在多连接语料
    //  （三流三钥）下丢钥，与 live 流水线同日同步为 per-flow——两实现保持 1:1。）
    let mut flow_keys: BTreeMap<usize, Vec<u8>> = BTreeMap::new();
    let mut latest_key: Option<Vec<u8>> = None;
    let key_src: String;
    if let Some(text) = &args.key {
        latest_key = Some(
            crypto::parse_key(text)
                .map_err(|exc| format!("--key 无法解析：{exc}"))?
                .to_vec(),
        );
        key_src = "--key（preset 兜底：全部流未持自有钥时回退）".to_string();
    } else {
        let mut ack_count = 0usize;
        for (index, packet) in packets.iter().enumerate() {
            if packet.cmd != be21::CMD_ACK || index >= owner.len() {
                continue;
            }
            if let Some(candidate) = be21::session_key(packet) {
                flow_keys.insert(owner[index], candidate.clone());
                latest_key = Some(candidate);
                ack_count += 1;
            }
        }
        key_src = format!("流量采集内 0x1002 ×{ack_count}（per-flow {}/{} 流）", flow_keys.len(), reassembled.len());
        if latest_key.is_none() {
            println!("无 key：既未给 --key，也未在流量采集内命中 0x1002 ⇒ 无法解密，退出（不猜）");
            return Ok(());
        }
    }
    let key: &Vec<u8> = latest_key.as_ref().expect("上方已保证非空");
    let ascii = be21::key_ascii(&key)
        .map(|text| format!("'{text}'"))
        .unwrap_or_else(|| "（非全可打印 ASCII）".to_string());
    println!("key 来源：{key_src}  0x{}  ASCII={ascii}", hex_lower(&key));

    // ---- c2s IP 锚 ----
    let mut c2s_ip = args.local_ip;
    let mut c2s_src = "--local-ip";
    if c2s_ip.is_none() {
        for (index, packet) in packets.iter().enumerate() {
            if packet.cmd != be21::CMD_ACK || index >= owner.len() {
                continue;
            }
            if be21::session_key(packet).is_some() {
                c2s_ip = Some(reassembled[owner[index]].key.dst);
                c2s_src = "0x1002 接收侧反推";
                break;
            }
        }
    }
    match c2s_ip {
        Some(ip) => println!("c2s IP 锚：{}（{c2s_src}）", ipv4_str(&ip)),
        None => println!(
            "c2s IP 锚：未定（未给 --local-ip 且未命中 0x1002）⇒ 方向一律 unknown（不猜，L1-019）"
        ),
    }

    // ---- t0：全部帧 ts_at 的最小值（滤 None 与 0）----
    let mut earliest: Option<u64> = None;
    for (index, packet) in packets.iter().enumerate() {
        if index >= owner.len() {
            continue;
        }
        if let Some(ts) = reassembled[owner[index]].ts_at(packet.run_index, packet.stream_offset) {
            if ts != 0 {
                earliest = Some(match earliest {
                    Some(current) => current.min(ts),
                    None => ts,
                });
            }
        }
    }
    let t0 = earliest.unwrap_or(0);
    println!("t0（最早帧）= {t0}");

    // ---- 逐帧解密 / 定向 / 过滤 ----
    let mut undecryptable: u64 = 0;
    let mut groups: BTreeMap<u16, Vec<Hit>> = BTreeMap::new();
    for (index, packet) in packets.iter().enumerate() {
        if packet.cmd != be21::CMD_DATA || index >= owner.len() {
            continue;
        }
        // per-flow 取钥：本流钥 → 全局兜底钥（--key preset / 最近采纳）。
        let packet_key: &Vec<u8> = flow_keys.get(&owner[index]).unwrap_or(key);
        let skeleton = match crypto::inspect_body(&packet.body, packet_key) {
            Ok(Some(skeleton)) => skeleton,
            // 长度不符 ⇒ 结构层直接判定「非密文」：计数上报，不当错误（L1-019 显式降级）。
            Ok(None) => {
                undecryptable += 1;
                continue;
            }
            Err(exc) => return Err(format!("第 {index} 帧解密调用失败：{exc}")),
        };
        let flow = &reassembled[owner[index]];
        let direction = match c2s_ip {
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
        if !args.msg_types.contains(&msg_type) {
            continue;
        }
        // proto 区口径与 session.rs 同源：trailer 命中才采信末端；否则整段（越界按截断不抛）。
        let proto_len = if skeleton.trailer_ok {
            payload.len().saturating_sub(crypto::TRAILER_TAIL_LEN)
        } else {
            payload.len()
        };
        let snapshot = lineup::extract_lineup_snapshot(&payload[..proto_len], header.msg_type);
        let ts = flow.ts_at(packet.run_index, packet.stream_offset);
        groups.entry(msg_type).or_default().push(Hit {
            frame_index: index,
            flow_index: owner[index],
            run_index: packet.run_index,
            stream_offset: packet.stream_offset,
            seq: packet.seq,
            body_len: packet.body_len as usize,
            msg_type,
            header,
            payload: payload.to_vec(),
            skeleton,
            ts,
            proto_len,
            snapshot,
        });
    }
    println!("0x4013 帧中长度不符、未解密={undecryptable}");

    if groups.is_empty() {
        println!(
            "### 目标 msg_type（{}）无命中",
            args.msg_types
                .iter()
                .map(|mt| format!("0x{mt:04x}"))
                .collect::<Vec<_>>()
                .join(",")
        );
        return Ok(());
    }

    for (msg_type, group) in &groups {
        print_group(msg_type, group, &reassembled, t0, args.max);
    }
    Ok(())
}

fn histogram_text(packets: &[be21::Be21Packet]) -> String {
    let histogram = be21::command_histogram(packets);
    if histogram.is_empty() {
        return "（无切出帧）".to_string();
    }
    histogram
        .iter()
        .map(|(cmd, count)| format!("0x{cmd:04x}({})={count}", be21::command_name(*cmd)))
        .collect::<Vec<_>>()
        .join("  ")
}

fn print_group(
    msg_type: &u16,
    group: &[Hit],
    reassembled: &[ReassembledFlow],
    t0: u64,
    max: Option<usize>,
) {
    let mut direction_tally: BTreeMap<&str, usize> = BTreeMap::new();
    let mut rel_first: Option<f64> = None;
    let mut rel_last: Option<f64> = None;
    for hit in group {
        *direction_tally.entry(hit.header.direction.code()).or_insert(0) += 1;
        if let Some(ts) = hit.ts {
            let rel = (ts as f64 - t0 as f64) / 1_000_000.0;
            if rel_first.is_none() {
                rel_first = Some(rel);
            }
            rel_last = Some(rel);
        }
    }
    let direction_text = direction_tally
        .iter()
        .map(|(code, count)| format!("'{code}': {count}"))
        .collect::<Vec<_>>()
        .join(", ");
    let rel_text = match (rel_first, rel_last) {
        (Some(first), Some(last)) => format!("{first:+.1}s … {last:+.1}s"),
        _ => "?（无可用到达时刻）".to_string(),
    };
    println!(
        "### msg_type=0x{msg_type:04x}（十进制 {msg_type}）命中 {} 帧  方向={{{direction_text}}}  相对时刻 {rel_text}",
        group.len()
    );

    let shown_len = match max {
        Some(limit) if group.len() > limit => limit,
        _ => group.len(),
    };
    if shown_len < group.len() {
        println!("（--max 截断：仅展示前 {shown_len} / {} 帧）", group.len());
    }
    for (position, hit) in group.iter().take(shown_len).enumerate() {
        print_hit(position, shown_len, hit, reassembled, t0);
    }
}

fn print_hit(
    position: usize,
    total: usize,
    hit: &Hit,
    reassembled: &[ReassembledFlow],
    t0: u64,
) {
    let flow = &reassembled[hit.flow_index];
    let ts_text = match hit.ts {
        Some(ts) => ts.to_string(),
        None => "?（无到达时刻映射）".to_string(),
    };
    let rel_text = match hit.ts {
        Some(ts) => format!("{:+.1}s", (ts as f64 - t0 as f64) / 1_000_000.0),
        None => "?".to_string(),
    };
    println!(
        "[{}/{}] frame#{}  {}  run#{} off={}  tcp_seq={}  t_wall={}  rel={}",
        position + 1,
        total,
        hit.frame_index,
        flow.key.label(),
        hit.run_index,
        hit.stream_offset,
        hit.seq,
        ts_text,
        rel_text
    );
    println!(
        "  dir={} msg_type=0x{:04x} header_len={} raw_len={} plaintext_len={} trailer_ok={} proto_len={}",
        hit.header.direction.code(),
        hit.msg_type,
        hit.header.header_len,
        hit.body_len,
        hit.skeleton.plaintext.len(),
        hit.skeleton.trailer_ok,
        hit.proto_len
    );
    println!("  tgcp_header.raw= {}", hex_spaced(&hit.header.raw));
    println!("  payload[:64]   = {}", hex_head(&hit.payload, 64));

    let snapshot = &hit.snapshot;
    println!(
        "  阵容 applicable={} walk_exact={} 我方={} 名 敌方={} 名",
        snapshot.applicable,
        snapshot.walk_exact,
        snapshot.my_pets.len(),
        snapshot.enemy_pets.len()
    );
    println!("    我方：{}", names_text(&snapshot.my_pets));
    println!("    敌方：{}", names_text(&snapshot.enemy_pets));
    println!("    my_whitelist_json = {}", snapshot.my_whitelist_json());
    println!("    enemy_whitelist_json = {}", snapshot.enemy_whitelist_json());
    println!(
        "    note = {}",
        if snapshot.note.is_empty() {
            "（空）"
        } else {
            snapshot.note.as_str()
        }
    );
}

fn names_text(names: &[String]) -> String {
    if names.is_empty() {
        "（无）".to_string()
    } else {
        names.join(" / ")
    }
}

fn hex_spaced(bytes: &[u8]) -> String {
    bytes
        .iter()
        .map(|byte| format!("{byte:02x}"))
        .collect::<Vec<_>>()
        .join(" ")
}

fn hex_head(bytes: &[u8], limit: usize) -> String {
    let head = if bytes.len() > limit {
        format!("{} …", hex_spaced(&bytes[..limit]))
    } else {
        hex_spaced(bytes)
    };
    if head.is_empty() {
        "（空）".to_string()
    } else {
        head
    }
}
