//! Stage C **双源等价性测试**（ADR-046 AD-2 硬约束 2 · 落码任务表 ⑤）。
//!
//! ## 口径（Stage C 已裁定，ADR-046 §三 Q6 / AD-9）
//!
//! - 原方案「同一份 pcap 双喂 + `ipstack` 离线装配」经实读**不可行**（`ipstack` 只能重组
//!   「自己就是对端所 ACK 的那个端点」的在途流）⇒ Stage C 改走**在途重放**：仓外 spike
//!   harness（`D:\_spike\t2p`，Stage B 真 TUN 在途装配扩展）**同时取两路同源观测**并落盘
//!   NDJSON，本测试消费该产物做全部断言（spike 只落盘、不解析、不断言）：
//!   - **路径 B（包级）**：TUN 边界逐包（裸 IP / `DLT_RAW`，垫片 `poll_read`=c2s /
//!     `poll_write`=s2c）⇒ 走本仓 `flows::scan_frames` → `reassemble`（`FlowReassembler`）；
//!   - **路径 A（流级 · AD-2 主口径）**：出口 TCP 连接对端 socket 逐块（纯载荷，
//!     `read`=c2s / `write`=s2c，逐块携带墙钟时刻）。
//!   - 两路是**同一条 TCP 连接的两端** ⇒ 载荷字节流必须**逐字节一致**，BE21 帧
//!     边界 / 帧内容 / 扫描统计必须**一致**；分块边界不同 ⇒ 逐段时刻只断言
//!     「可反查 / 序一致 / 偏移有界」，**禁**宣称逐字节同刻。
//! - **素材两轮**：第一轮确定性合成 BE21 结构帧 ⇒ 产物入库
//!   `tests/fixtures/stage_c_synthetic.ndjson`（本测试**始终**运行）；
//!   第二轮真实 pcap 双向 payload ⇒ 产物**留仓外**，经环境变量
//!   `PROTOCOL_WIRE_STAGE_C_FIXTURE` 指向本测试；**未提供时打印原因并跳过（不静默绿，L1-019）**。
//! - 真实素材提取：`D:\_spike\t2p\payloads\extract_stage_c_payloads.py`
//!   （复用 `tools/protocol/flows.py` 唯一实现，L1-016）。
//!
//! ✅ 符合 L1-016（断言唯一实现）、L1-019（跳过显式打印原因；不以近似冒充等价）、ADR-046 AD-2/AD-6/AD-8。

use std::path::Path;

use protocol_wire::be21::{scan_flow, Be21Packet, Be21ScanStats, WireRun};
use protocol_wire::flows::{
    extract_tcp, reassemble, scan_frames, RawFrame, ReassembledFlow, TcpSegment, DLT_RAW,
};

/// 两路观测的偏移有界上限（微秒）。
///
/// 两路观测点为同一 TCP 连接的两端、钟为同一系统墙钟；管道延迟毫秒级。取 5s 宽限防
/// 调度抖动误报；该界兜得住「时钟错位 / 方向配对错位」级异常，不是「逐字节同刻」宣称。
const TS_OFFSET_BOUND_USEC: u64 = 5_000_000;

// ---- NDJSON fixture 装载（schema 见 spike harness `phase15_stage_c.rs` 头注释）----

struct Meta {
    dlt: i32,
    c2s_len: usize,
    s2c_len: usize,
    tun_ip: [u8; 4],
    egress_ip: [u8; 4],
    c2s_kind: String,
    s2c_kind: String,
}

/// 一条原始记录（`tun` = 完整裸 IP 帧；`egress` = 纯载荷块），方向标签随行携带。
struct Rec {
    ts_usec: u64,
    dir: &'static str,
    data: Vec<u8>,
}

struct Fixture {
    meta: Meta,
    tun: Vec<Rec>,
    egress: Vec<Rec>,
}

fn unhex(s: &str) -> Vec<u8> {
    (0..s.len() / 2)
        .map(|i| u8::from_str_radix(&s[2 * i..2 * i + 2], 16).expect("data_hex 含非十六进制字符"))
        .collect()
}

fn parse_ip4(s: &str, what: &str) -> [u8; 4] {
    let o: Vec<u8> = s
        .split('.')
        .map(|p| p.parse().unwrap_or_else(|e| panic!("{what} 非法 IPv4：{e}")))
        .collect();
    o.try_into().unwrap_or_else(|_| panic!("{what} 段数非 4：{s}"))
}

fn load_fixture(path: &Path) -> Fixture {
    let text = std::fs::read_to_string(path)
        .unwrap_or_else(|e| panic!("读 fixture {} 失败：{e}", path.display()));
    let mut meta: Option<Meta> = None;
    let mut tun = Vec::new();
    let mut egress = Vec::new();
    for (ln, line) in text.lines().enumerate() {
        if line.trim().is_empty() {
            continue;
        }
        let v: serde_json::Value = serde_json::from_str(line)
            .unwrap_or_else(|e| panic!("fixture 第 {} 行 NDJSON 非法：{e}", ln + 1));
        let dir_tag = |v: &serde_json::Value| match v["dir"].as_str() {
            Some("c2s") => "c2s",
            Some("s2c") => "s2c",
            other => panic!("fixture 第 {} 行方向非法：{other:?}", ln + 1),
        };
        match v["rec"].as_str() {
            Some("meta") => {
                meta = Some(Meta {
                    dlt: v["dlt"].as_i64().expect("meta.dlt 缺失") as i32,
                    c2s_len: v["c2s_len"].as_u64().expect("meta.c2s_len 缺失") as usize,
                    s2c_len: v["s2c_len"].as_u64().expect("meta.s2c_len 缺失") as usize,
                    tun_ip: parse_ip4(v["tun_ip"].as_str().expect("meta.tun_ip 缺失"), "tun_ip"),
                    egress_ip: parse_ip4(
                        v["egress"].as_str().expect("meta.egress 缺失").rsplit_once(':').expect("egress 缺端口").0,
                        "egress",
                    ),
                    c2s_kind: v["c2s_kind"].as_str().unwrap_or_default().to_string(),
                    s2c_kind: v["s2c_kind"].as_str().unwrap_or_default().to_string(),
                });
            }
            Some("tun") => tun.push(Rec {
                ts_usec: v["ts_usec"].as_u64().expect("tun.ts_usec 缺失"),
                dir: dir_tag(&v),
                data: unhex(v["data_hex"].as_str().expect("tun.data_hex 缺失")),
            }),
            Some("egress") => egress.push(Rec {
                ts_usec: v["ts_usec"].as_u64().expect("egress.ts_usec 缺失"),
                dir: dir_tag(&v),
                data: unhex(v["data_hex"].as_str().expect("egress.data_hex 缺失")),
            }),
            other => panic!("fixture 第 {} 行 rec 非法：{other:?}", ln + 1),
        }
    }
    let meta = meta.expect("fixture 缺 meta 首行");
    assert_eq!(meta.dlt, DLT_RAW, "fixture DLT 必须为 DLT_RAW=101（真 TUN 裸 IP）");
    assert!(!tun.is_empty() && !egress.is_empty(), "两路原始记录不得为空");
    Fixture { meta, tun, egress }
}

// ---- 单方向双源对照 ----

struct DirectionCheck<'a> {
    label: &'a str,
    expected_len: usize,
    /// 该方向的路径 A（egress）逐块记录（保持落盘顺序）。
    egress: Vec<&'a Rec>,
    /// 该方向的路径 B（tun）TCP 段（保持到达顺序）。
    segs: Vec<TcpSegment>,
}

/// 断言单方向：字节流等价 + BE21 等价 + 逐段时刻（可反查 / 序一致 / 偏移有界）。
fn assert_direction(d: DirectionCheck<'_>) {
    // ── 路径 B：包级重组（本仓唯一实现）
    let flows_b = reassemble(&d.segs);
    assert_eq!(flows_b.len(), 1, "[{}] 路径 B 应重组出恰好一条单向流", d.label);
    let flow: &ReassembledFlow = &flows_b[0];
    assert_eq!(flow.runs.len(), 1, "[{}] 路径 B 单 run 无缺口（真 TUN 在途捕获不丢段）", d.label);
    assert!(!flow.has_gap(), "[{}] 路径 B 存在缺口：{:?}", d.label, flow.gaps);
    assert_eq!(
        flow.total_bytes(),
        d.expected_len,
        "[{}] 路径 B 重组字节数 ≠ meta 期望",
        d.label
    );
    let stream_b = &flow.runs[0].data;

    // ── 路径 A：流级拼接（对端 socket 逐块，保持顺序）
    let mut stream_a = Vec::with_capacity(d.expected_len);
    for r in &d.egress {
        stream_a.extend_from_slice(&r.data);
    }
    assert_eq!(
        stream_a.len(),
        d.expected_len,
        "[{}] 路径 A 拼接字节数 ≠ meta 期望",
        d.label
    );
    let stream_a_len = stream_a.len();

    // ── 硬断言 1：两路字节流逐字节一致（AD-2 硬约束 2 主断言）
    assert_eq!(stream_b, &stream_a, "[{}] 两路字节流不一致（垫片引入偏差？）", d.label);

    // ── 硬断言 2：BE21 帧边界 / 帧内容 / 扫描统计两路一致（帧边界 + 帧内容）
    let (packets_b, stats_b) = be21_scan(flow.wire_runs());
    let (packets_a, stats_a) = be21_scan(vec![WireRun::new(0, stream_a)]);
    assert!(
        !packets_b.is_empty(),
        "[{}] BE21 扫描零帧（素材应至少含 1 帧合法 BE21 结构）",
        d.label
    );
    assert_eq!(packets_b, packets_a, "[{}] BE21 帧边界/帧内容两路不一致", d.label);
    assert_eq!(stats_b, stats_a, "[{}] BE21 扫描统计两路不一致", d.label);

    // ── 硬断言 3：逐段时刻——可反查 / 序一致 / 偏移有界（分块边界不同，禁逐字节同刻）
    assert_ts(d.label, flow, &d.egress);

    println!(
        "[{label}] 两路等价：{n} 字节 / BE21 {k} 帧 / 路径B 段数 {segs} / 路径A 块数 {chunks}",
        label = d.label,
        n = stream_a_len,
        k = packets_b.len(),
        segs = d.segs.len(),
        chunks = d.egress.len(),
    );
}

fn be21_scan(runs: Vec<WireRun>) -> (Vec<Be21Packet>, Vec<Be21ScanStats>) {
    let scans = scan_flow(&runs);
    scans
        .into_iter()
        .map(|s| (s.packets, s.stats))
        .fold(
            (Vec::new(), Vec::new()),
            |mut acc, (p, st)| {
                acc.0.extend(p);
                acc.1.push(st);
                acc
            },
        )
}

fn assert_ts(label: &str, flow: &ReassembledFlow, egress: &[&Rec]) {
    let run = &flow.runs[0];

    // 路径 B：可反查 + 序一致（chunks 已按偏移序，逐段时刻必须非降）
    let mut last = 0u64;
    for c in &run.chunks {
        assert!(c.ts_usec >= last, "[{label}] 路径 B 逐段时刻非单调（违 AD-2 逐段时刻无损）");
        last = c.ts_usec;
    }

    // 路径 A：逐块序一致
    let mut last = 0u64;
    for r in egress {
        assert!(r.ts_usec >= last, "[{label}] 路径 A 逐块时刻非单调");
        last = r.ts_usec;
    }

    // 偏移有界：路径 A 每块中点字节，反查路径 B 承载段的到达时刻，按方向断言符号 + 界
    let c2s_first = egress.first().expect("方向块为空").dir == "c2s";
    let mut offset = 0usize;
    let mut max_delta = 0u64;
    for r in egress {
        let mid = offset + r.data.len() / 2;
        let ts_b = flow
            .ts_at(0, mid)
            .unwrap_or_else(|| panic!("[{label}] 路径 B 偏移 {mid} 时刻不可反查（违 FlowChunk 口径）"));
        let (ahead, behind) = (r.ts_usec, ts_b); // 路径 A 时刻 / 路径 B 时刻
        let delta = if c2s_first {
            // c2s：应用 → TUN（B）→ 出口 socket（A）⇒ A 时刻必须不早于 B
            assert!(ahead >= behind, "[{label}] c2s 路径 A 时刻早于路径 B（方向/配对错位）");
            ahead - behind
        } else {
            // s2c：出口 socket（A）→ TUN（B）⇒ B 时刻必须不早于 A
            assert!(behind >= ahead, "[{label}] s2c 路径 B 时刻早于路径 A（方向/配对错位）");
            behind - ahead
        };
        assert!(
            delta <= TS_OFFSET_BOUND_USEC,
            "[{label}] 两路偏移 {delta}µs 超界 {}µs（时钟错位？）",
            TS_OFFSET_BOUND_USEC
        );
        max_delta = max_delta.max(delta);
        offset += r.data.len();
    }
    assert_eq!(offset, run.data.len(), "[{label}] 路径 A 块总长与路径 B run 不齐");
    println!("[{label}] 逐段时刻：可反查 / 序一致 / 最大偏移 {max_delta}µs（界 {}s）", TS_OFFSET_BOUND_USEC / 1_000_000);
}

// ---- 共用主流程 ----

fn run_equivalence(fixture_path: &Path, round: &str) {
    let fx = load_fixture(fixture_path);
    println!(
        "『{round}』fixture：{}（tun {} 条 / egress {} 条 / c2s_len={} / s2c_len={} / c2s_kind={} / s2c_kind={}）",
        fixture_path.display(),
        fx.tun.len(),
        fx.egress.len(),
        fx.meta.c2s_len,
        fx.meta.s2c_len,
        fx.meta.c2s_kind,
        fx.meta.s2c_kind,
    );

    // ── 路径 B 全帧统计不变量：解析零错误（截断 / 残帧一律显式失败，L1-019）
    let raws: Vec<RawFrame> = fx
        .tun
        .iter()
        .map(|r| RawFrame { ts_usec: r.ts_usec, data: r.data.clone() })
        .collect();
    let (_all, stats) = scan_frames(&raws, fx.meta.dlt);
    assert_eq!(stats.frames, fx.tun.len() as u64, "扫描帧数与记录数不符");
    assert_eq!(
        stats.parse_errors, 0,
        "路径 B 存在解析失败帧（截断 / 非法帧静默流入？）：{:?}",
        stats.error_messages
    );

    // ── 逐帧 extract_tcp：按端点归类方向，并与记录的方向标签对照（AD-2 硬约束 1）
    let mut c2s_segs = Vec::new();
    let mut s2c_segs = Vec::new();
    let mut stray = 0usize;
    for r in &fx.tun {
        if let Some(seg) = extract_tcp(&r.data, fx.meta.dlt, r.ts_usec).expect("帧解析失败") {
            let tun_ip = protocol_wire::ipv4_addr(fx.meta.tun_ip);
            let egress_ip = protocol_wire::ipv4_addr(fx.meta.egress_ip);
            let dir = if seg.src == tun_ip && seg.dst == egress_ip {
                "c2s"
            } else if seg.src == egress_ip && seg.dst == tun_ip {
                "s2c"
            } else {
                stray += 1; // 非 TCP / IPv6 邻居发现等：不产段，落此的应为会话外杂帧
                continue;
            };
            assert_eq!(
                r.dir, dir,
                "记录方向标签 {} 与端点判定 {} 不符（AD-2 硬约束 1 两向不得合流）",
                r.dir, dir
            );
            if dir == "c2s" {
                c2s_segs.push(seg);
            } else {
                s2c_segs.push(seg);
            }
        }
    }
    assert_eq!(stray, 0, "存在会话外 TCP 杂帧（封闭 netns 内不应出现）");
    assert!(!c2s_segs.is_empty() && !s2c_segs.is_empty(), "双向段均不得为空");

    // 两方向属同一条 TCP 连接（conversation 归一一致）
    let conv_c = c2s_segs[0].key().conversation();
    let conv_s = s2c_segs[0].key().conversation();
    assert_eq!(conv_c, conv_s, "两方向非同一条双向连接");

    assert_direction(DirectionCheck {
        label: "c2s",
        expected_len: fx.meta.c2s_len,
        egress: fx.egress.iter().filter(|r| r.dir == "c2s").collect(),
        segs: c2s_segs,
    });
    assert_direction(DirectionCheck {
        label: "s2c",
        expected_len: fx.meta.s2c_len,
        egress: fx.egress.iter().filter(|r| r.dir == "s2c").collect(),
        segs: s2c_segs,
    });
}

/// 第一轮：确定性合成 BE21 结构帧（产物入库，始终运行）。
#[test]
fn stage_c_synthetic_double_source() {
    let path = Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("fixtures")
        .join("stage_c_synthetic.ndjson");
    assert!(
        path.exists(),
        "入库合成 fixture 缺失：{}（须重跑 spike stage_c.sh 并回填）",
        path.display()
    );
    run_equivalence(&path, "合成轮");
}

/// 第二轮：真实 pcap 双向 payload（产物留仓外，经环境变量指向；未提供时显式跳过）。
#[test]
fn stage_c_real_double_source() {
    let Some(path) = std::env::var_os("PROTOCOL_WIRE_STAGE_C_FIXTURE").filter(|p| !p.is_empty())
    else {
        let why = "SKIP stage_c_real_double_source：未设置 PROTOCOL_WIRE_STAGE_C_FIXTURE —— 真实轮产物留仓外（pcap 提取与复跑步骤见 tests/stage_c_double_source.rs 头注释），本跳过为显式声明而非静默通过（L1-019）";
        println!("{why}");
        eprintln!("{why}");
        return;
    };
    run_equivalence(Path::new(&path), "真实轮");
}
