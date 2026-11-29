//! 协议开发者视图（ADR-213 · 2026-10-29；ADR-323 二期 · 2026-11-09）。
//!
//! 形态：第 5 个窗口 `loy-protocol-dev` + 全局热键 `Ctrl+Shift+F12` 切换显隐；数据面 =
//! **采集链只读 tap**（本模块内存环形）→ 调试窗命令轮询（对齐 ADR-095 记录窗/视觉对账窗
//! 同款「纯视图 + 命令轮询」，不做事件广播、不接看门狗；窗轮询自愈）。
//!
//! 为什么存在：解码结果原本只落在 13 个进程内 JSON 缓存与 6 种语义事件里，**逐帧解码流
//! 与未建模 opcode 零读面**（用户 2026-10-29：「完全看不见协议解析内容」）。本模块提供
//! 三层可看：①逐帧流（含被去重/被丢弃的帧确实到达过）②选中帧的字段三栏对照（位置 ×
//! wire 类型 × 解出值）+ hexdump 联动 + 我方纯解码结果 ③解析状态快照
//! （`assistant_protocol_dev_caches` 命令在采集模块侧）。
//!
//! ADR-323：本窗与视觉对账窗受 `dev_gate` 账号门禁（服务端 `developerMode` 只对
//! admin/maintainer 下发）。未授权时 `tap` 不入环、除 `hide` 外所有命令拒绝、热键不注册。
//!
//! 纪律：
//! - **旁路不侵入**：tap 只读、只在解密/定界之后复制字节，不改变任何解析结果；环形锁中毒
//!   不 panic（`unwrap_or_else(|e| e.into_inner())`），最坏只丢开发者窗的数据；
//! - **令牌红线**：`0x3bc` 由调用方先按 `STARTER_REDACT_PATHS` 遮蔽再入环形（与
//!   battle_ledger raw / `%TEMP%\loy_3bc_frame.bin` 同口径）；会话密钥（`0x1002`）永不入环；
//! - **字节不落盘**：环形只活在本进程内存（16MB 上限），唯一出口是用户显式点「导出」；
//! - **不猜**：帧钟缺失如实留空（不填 0）；环形溢出如实报 `evicted`（不假装连续）；
//!   字段名/标量类型没有可信表就不显示，遮蔽帧跳过语义解析。
//!
//! 合规：✅ 符合 L1-001/L1-002（tap 在桌面适配层，字段树在 core 纯逻辑层）、L1-016（走查
//! 复用 `wire_walk` / 字段树单一实现）、L1-019（启发式与溢出不静默）、L2-010（与视觉对账窗
//! 同缺陷面同收口：非客户区守卫 + 关闭转隐藏 + 同一 dev_gate）。

use std::collections::VecDeque;
use std::sync::Mutex;

use serde::Serialize;
use serde_json::json;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// 协议开发者窗 label（`capabilities/default.json` 的 windows 数组须含它，
/// 否则新窗 invoke 报 not allowed——vision-debug 十局空白的血泪根因）。
pub const PROTOCOL_DEV_LABEL: &str = "loy-protocol-dev";
/// 开发者模式开关热键（用户 2026-10-29 口径：快捷键进开发者模式）。
pub const DEV_HOTKEY: &str = "ctrl+shift+f12";
/// 窗口宽度（三栏字段对照 + hexdump 需要更宽；窄屏右对齐、可横向滚动）。
const DEV_WIDTH: f64 = 900.0;
/// 环形帧数上限（对齐「一整局数百帧」量级：覆盖最近若干局）。
const RING_MAX_FRAMES: usize = 4000;
/// 环形字节上限（16MB；0x131a ≈ 9KB/帧、0x1316 ≈ 13KB/帧、0x0102 ≈ 128KB/帧）。
const RING_MAX_BYTES: usize = 16 * 1024 * 1024;
/// 单帧字节上限：超此值的帧只记元数据（字节置空并标 `bytesDropped`），防一帧吃满预算。
const RING_MAX_FRAME_BYTES: usize = 512 * 1024;
/// hexdump 单次展示的字节上限（点击才计算；再长的帧只展示前缀 + 总长）。
const HEXDUMP_MAX_BYTES: usize = 16 * 1024;
/// 单次 tail 返回的帧数上限（前端按住暂停键/长时间未轮询时的追赶步长）。
const TAIL_MAX_LIMIT: usize = 1000;

// ── 帧类别 ────────────────────────────────────────────────────────────────

/// tap 记录的帧类别（如实标注「这一帧走到了哪一步」）。
pub(crate) mod kind {
    /// 解密 + TGCP 定界成功，进入语义分派（0x13xx / 0x3bc / 0x0102 …）。
    pub const DECODED: &str = "decoded";
    /// DATA 帧但当前 key 解不开（`inspect_body → Ok(None)`；V45 自愈计数口径同源）。
    pub const UNDECRYPTABLE: &str = "undecryptable";
    /// DATA 帧到达时还没有会话密钥（V17b 回溯缓存路径）。
    pub const KEY_MISSING: &str = "key_missing";
    /// 解密成功但 TGCP 头未定界（结构性异常）。
    pub const TGCP_INVALID: &str = "tgcp_invalid";
}

/// 环形记录的载荷来源（决定 hexdump 的口径，前端据此标注）。
pub(crate) mod payload_kind {
    /// 明文 proto 区（`payload[..proto_end]`）——常规解码帧。
    pub const PROTO: &str = "proto";
    /// 密文 body（不可解密 / 无钥帧）。
    pub const CIPHER: &str = "cipher";
    /// 解密后整段明文（TGCP 未定界帧）。
    pub const PLAINTEXT: &str = "plaintext";
}

/// tap 元数据（不含字节；`Copy` 便于调用处逐帧构造）。
#[derive(Clone, Copy)]
pub(crate) struct TapMeta {
    pub t_wall_usec: Option<u64>,
    pub msg_type: Option<u16>,
    /// `c2s` / `s2c` / `?`（方向锚未定或不适用）。
    pub direction: &'static str,
    pub kind: &'static str,
    pub payload_kind: &'static str,
    /// 明文 proto 区长度（密文帧为 `None`）。
    pub proto_len: Option<usize>,
    /// 是否已按已知令牌路径遮蔽（0x3bc）。
    pub redacted: bool,
}

struct TapFrame {
    seq: u64,
    t_wall_usec: Option<u64>,
    msg_type: Option<u16>,
    direction: &'static str,
    kind: &'static str,
    payload_kind: &'static str,
    proto_len: Option<usize>,
    redacted: bool,
    /// 字节被单帧上限丢弃（只留元数据）。
    bytes_dropped: bool,
    bytes: Vec<u8>,
}

struct Ring {
    frames: VecDeque<TapFrame>,
    bytes: usize,
    next_seq: u64,
    evicted: u64,
}

impl Ring {
    const fn new() -> Self {
        Self {
            frames: VecDeque::new(),
            bytes: 0,
            next_seq: 1,
            evicted: 0,
        }
    }

    /// 入环（逐帧淘汰：先按帧数、再按字节预算）。
    fn push(&mut self, mut frame: TapFrame, max_frames: usize, max_bytes: usize) {
        frame.seq = self.next_seq;
        self.next_seq = self.next_seq.saturating_add(1);
        self.bytes = self.bytes.saturating_add(frame.bytes.len());
        self.frames.push_back(frame);
        while self.frames.len() > max_frames || self.bytes > max_bytes {
            let Some(old) = self.frames.pop_front() else {
                break;
            };
            self.bytes = self.bytes.saturating_sub(old.bytes.len());
            self.evicted = self.evicted.saturating_add(1);
        }
    }
}

/// 进程级环形（采集线程写、调试窗读；中毒不 panic）。
static RING: Mutex<Ring> = Mutex::new(Ring::new());

fn ring() -> std::sync::MutexGuard<'static, Ring> {
    RING.lock().unwrap_or_else(|e| e.into_inner())
}

/// 采集链 tap 入口（`pipeline.rs` 在解密/定界之后调用；**只读旁路**）。
///
/// ADR-323：开发者模式未授权时直接丢弃——普通用户机器不保留任何协议字节；
/// 授权（服务端 staff）后才开始记录，窗口打开即有本次授权后的历史。
pub(crate) fn tap(meta: TapMeta, bytes: &[u8]) {
    if !crate::dev_gate::is_allowed() {
        return;
    }
    let (stored, dropped) = if bytes.len() > RING_MAX_FRAME_BYTES {
        (Vec::new(), true)
    } else {
        (bytes.to_vec(), false)
    };
    ring().push(
        TapFrame {
            seq: 0,
            t_wall_usec: meta.t_wall_usec,
            msg_type: meta.msg_type,
            direction: meta.direction,
            kind: meta.kind,
            payload_kind: meta.payload_kind,
            proto_len: meta.proto_len,
            redacted: meta.redacted,
            bytes_dropped: dropped,
            bytes: stored,
        },
        RING_MAX_FRAMES,
        RING_MAX_BYTES,
    );
}

// ── 命令出参 ──────────────────────────────────────────────────────────────

/// 一帧的元数据（字节不进 tail——详情按需拉，避免每次轮询搬 KB 级字段树）。
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct DevFrameMeta {
    pub seq: u64,
    pub t_wall_usec: Option<u64>,
    pub msg_type: Option<u16>,
    /// `0x131a` 形式（无 msg_type = `-`）。
    pub opcode: String,
    /// 语义标签（`opcode_label`；未建模显式标「未建模」）。
    pub label: String,
    pub direction: String,
    pub kind: String,
    pub payload_kind: String,
    pub byte_len: usize,
    pub proto_len: Option<usize>,
    pub redacted: bool,
    pub bytes_dropped: bool,
}

impl From<&TapFrame> for DevFrameMeta {
    fn from(f: &TapFrame) -> Self {
        Self {
            seq: f.seq,
            t_wall_usec: f.t_wall_usec,
            msg_type: f.msg_type,
            opcode: match f.msg_type {
                Some(mt) => format!("0x{mt:04x}"),
                None => "-".to_string(),
            },
            label: opcode_label(f.msg_type).to_string(),
            direction: f.direction.to_string(),
            kind: f.kind.to_string(),
            payload_kind: f.payload_kind.to_string(),
            byte_len: f.bytes.len(),
            proto_len: f.proto_len,
            redacted: f.redacted,
            bytes_dropped: f.bytes_dropped,
        }
    }
}

/// `protocol_dev_tail` 返回面。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevTail {
    pub frames: Vec<DevFrameMeta>,
    /// 环形最旧 / 最新 seq（0 = 空环）。
    pub oldest: u64,
    pub newest: u64,
    /// 累计被淘汰帧数（前端据此提示「已滚出 N 帧」，不假装连续）。
    pub evicted: u64,
    pub total: usize,
    pub total_bytes: usize,
    /// 单帧字节上限（前端说明「本帧字节未保留」的原因）。
    pub max_frame_bytes: usize,
}

/// `protocol_dev_frame_detail` 返回面。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DevFrameDetail {
    pub meta: DevFrameMeta,
    /// 通用 protobuf 字段树（`pb_tree::dump_limited`；所有层级 offset 为 proto 区绝对偏移，
    /// 嵌套节点带 `heuristic`，每节点带 `valueOffset/valueSize`）。
    pub tree: serde_json::Value,
    /// hexdump 行（空 = 本帧字节未保留，或调用方 `withHex=false`）。
    pub hex_rows: Vec<HexRow>,
    /// hexdump 覆盖的字节数 / 帧总字节数。
    pub hex_bytes: usize,
    pub total_bytes: usize,
    /// 我方纯解码器结果（`withSemantics=false` / 令牌遮蔽 / 无解码器时为空）。
    pub semantics: Vec<SemanticsSection>,
    /// 语义区说明（遮蔽跳过 / 无解码器 / 截断原因；正常时为空）。
    pub semantics_note: Option<String>,
    /// 该帧数据保存在 `%TEMP%` 的导出文件路径（点击「导出」后才写）。
    pub export_hint: String,
}

/// hexdump 一行（16 字节；`hex` 为小写无分隔，`len` = 本行字节数）。
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct HexRow {
    pub offset: usize,
    pub hex: String,
    pub ascii: String,
    pub len: usize,
}

/// 一帧的我方解析结果分区（`json` 为解码器自己产出的 JSON 字符串，前端扁平化展示）。
#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct SemanticsSection {
    pub label: String,
    pub json: String,
    /// 结果超过单区上限，`json` 已省略（UI 显示 `bytes`）。
    pub truncated: bool,
    pub bytes: usize,
}

/// 语义标签表（**只做展示**；未建模 opcode 如实标「未建模」，不猜语义）。
fn opcode_label(msg_type: Option<u16>) -> &'static str {
    use protocol_wire::{
        ACTION_DECLARE_MSG_TYPE, ACTION_SELECT_MSG_TYPE, CREATURE_MSG_TYPE, LINEUP_MSG_TYPE,
        PERFORM_MSG_TYPE, ROSTER_MSG_TYPE, STARTER_MSG_TYPE, TURN_MSG_TYPE,
    };
    match msg_type {
        Some(STARTER_MSG_TYPE) => "首发阵容/对手资料",
        Some(LINEUP_MSG_TYPE) => "阵容白名单+形态身份",
        Some(TURN_MSG_TYPE) => "回合观测+技能池+buff快照",
        Some(PERFORM_MSG_TYPE) => "表演流(施放/伤害/换人/阵亡)",
        Some(ROSTER_MSG_TYPE) => "全量名单快照/结算",
        Some(CREATURE_MSG_TYPE) => "精灵六维/等级/技能槽",
        Some(ACTION_SELECT_MSG_TYPE) => "锁招/技能选择",
        Some(ACTION_DECLARE_MSG_TYPE) => "技能宣告",
        Some(0x1314) => "未建模(周期控制)",
        // ADR-323：`extract_battle_result` 纯解码器已可在本窗按需调用，不再标「未建模」。
        Some(0x130c) => "战斗结果/回退响应",
        Some(0x13f3) => "未建模(结算域)",
        Some(0x13fc) | Some(0x13fe) => "未建模(控制)",
        Some(_) => "未建模",
        None => "无 msg_type（TGCP 未给类型）",
    }
}

// ── 读面命令 ──────────────────────────────────────────────────────────────

/// 增量拉取帧元数据。
///
/// `since_seq == 0` ⇒ 取**最新** `limit` 帧（首次打开即见历史）；否则取 `seq > since_seq`
/// 的最早 `limit` 条（增量追赶，不跳帧）。
#[tauri::command]
pub async fn protocol_dev_tail(since_seq: u64, limit: Option<usize>) -> DevTail {
    // ADR-323：未授权不返回任何帧元数据（窗口本不该存在，这里做命令级防线）。
    if !crate::dev_gate::is_allowed() {
        return DevTail {
            frames: Vec::new(),
            oldest: 0,
            newest: 0,
            evicted: 0,
            total: 0,
            total_bytes: 0,
            max_frame_bytes: RING_MAX_FRAME_BYTES,
        };
    }
    let limit = limit.unwrap_or(400).clamp(1, TAIL_MAX_LIMIT);
    let r = ring();
    let frames: Vec<DevFrameMeta> = if since_seq == 0 {
        let skip = r.frames.len().saturating_sub(limit);
        r.frames.iter().skip(skip).map(DevFrameMeta::from).collect()
    } else {
        r.frames
            .iter()
            .filter(|f| f.seq > since_seq)
            .take(limit)
            .map(DevFrameMeta::from)
            .collect()
    };
    DevTail {
        frames,
        oldest: r.frames.front().map(|f| f.seq).unwrap_or(0),
        newest: r.frames.back().map(|f| f.seq).unwrap_or(0),
        evicted: r.evicted,
        total: r.frames.len(),
        total_bytes: r.bytes,
        max_frame_bytes: RING_MAX_FRAME_BYTES,
    }
}

/// 单帧详情：字段树 + hexdump + 我方纯解码结果（点击触发，采集线程不承担序列化成本）。
///
/// 可选参数供流内浅层展开复用同一命令：
/// - `maxDepth/maxNodes`：字段树预算（流内 2/80，帧页默认 8/4000）；
/// - `withHex=false`：流内不需要 hexdump（省 32KB 级返回体）；
/// - `withSemantics=false`：流内不需要我方解析结果（省解码成本）。
#[tauri::command]
pub async fn protocol_dev_frame_detail(
    seq: u64,
    max_depth: Option<usize>,
    max_nodes: Option<usize>,
    with_hex: Option<bool>,
    with_semantics: Option<bool>,
) -> Result<DevFrameDetail, String> {
    if !crate::dev_gate::is_allowed() {
        return Err("开发者模式未授权".to_string());
    }
    let (meta, bytes) = {
        let r = ring();
        let f = r
            .frames
            .iter()
            .find(|f| f.seq == seq)
            .ok_or_else(|| format!("帧 seq={seq} 已滚出环形（或被清空）"))?;
        (DevFrameMeta::from(f), f.bytes.clone())
    };
    let max_depth = max_depth
        .unwrap_or(protocol_wire::pb_tree::DEFAULT_MAX_DEPTH)
        .clamp(1, DETAIL_MAX_DEPTH_LIMIT);
    let max_nodes = max_nodes
        .unwrap_or(protocol_wire::pb_tree::DEFAULT_MAX_NODES)
        .clamp(1, DETAIL_MAX_NODES_LIMIT);
    let with_hex = with_hex.unwrap_or(true);
    let with_semantics = with_semantics.unwrap_or(true);

    let shown = if with_hex {
        bytes.len().min(HEXDUMP_MAX_BYTES)
    } else {
        0
    };
    let (semantics, semantics_note) = if with_semantics {
        // 只有「解密 + 定界成功且载荷为 proto 区」的帧才能跑语义解码器；密文/无钥/
        // 定界失败帧只有字节可看，硬跑解码器会产出误导性的空结构（L1-019）。
        if meta.kind != kind::DECODED || meta.payload_kind != payload_kind::PROTO {
            (
                Vec::new(),
                Some("本帧未解密/未定界（只有字节可看），无语义解析".to_string()),
            )
        } else {
            semantics_for(meta.msg_type, &bytes, meta.redacted)
        }
    } else {
        (Vec::new(), None)
    };
    Ok(DevFrameDetail {
        total_bytes: bytes.len(),
        hex_bytes: shown,
        hex_rows: if with_hex {
            hexdump_rows(&bytes[..shown])
        } else {
            Vec::new()
        },
        tree: protocol_wire::pb_tree::dump_limited(&bytes, max_depth, max_nodes),
        semantics,
        semantics_note,
        export_hint: export_path(seq, &opcode_tag(meta.msg_type))
            .to_string_lossy()
            .to_string(),
        meta,
    })
}

// ── 我方纯解码结果（ADR-323 D6）────────────────────────────────────────────

/// 单区结果上限：超限只报大小不返回正文（防一帧 0x0102 把 IPC 撑爆）。
const SEMANTICS_MAX_BYTES: usize = 256 * 1024;
/// 字段树深度/节点预算上限（防前端传极大值）。
const DETAIL_MAX_DEPTH_LIMIT: usize = 32;
const DETAIL_MAX_NODES_LIMIT: usize = 16_000;

fn push_section(sections: &mut Vec<SemanticsSection>, label: &str, json: String) {
    let bytes = json.len();
    let truncated = bytes > SEMANTICS_MAX_BYTES;
    sections.push(SemanticsSection {
        label: label.to_string(),
        json: if truncated { String::new() } else { json },
        truncated,
        bytes,
    });
}

/// 按 opcode 调**现成纯解码器**（不碰 `process_*` 有状态链）。
///
/// 纪律：
/// - `0x3bc` 字节在入环前已按令牌路径遮蔽 ⇒ **跳过语义解析**（用遮蔽字节解码会与线上
///   结果产生假差异，L1-019）；
/// - 未建模 opcode / 无纯解码器 ⇒ 显式 note，不伪造空结构；
/// - 解码器自己负责「不适用/走查停点」的 note，本函数不二次解释。
fn semantics_for(
    msg_type: Option<u16>,
    bytes: &[u8],
    redacted: bool,
) -> (Vec<SemanticsSection>, Option<String>) {
    use protocol_wire::{
        ACTION_DECLARE_MSG_TYPE, ACTION_SELECT_MSG_TYPE, CREATURE_MSG_TYPE, LINEUP_MSG_TYPE,
        PERFORM_MSG_TYPE, RESULT_MSG_TYPE, ROSTER_MSG_TYPE, STARTER_MSG_TYPE, TURN_MSG_TYPE,
    };

    if redacted {
        return (
            Vec::new(),
            Some("本帧令牌已遮蔽（0x3bc）；语义解析从略，避免与线上解析产生假差异。".to_string()),
        );
    }
    if bytes.is_empty() {
        return (Vec::new(), Some("本帧字节未保留（超过单帧上限或已淘汰）".to_string()));
    }
    let Some(mt) = msg_type else {
        return (Vec::new(), Some("无 msg_type，无法选择纯解码器".to_string()));
    };

    let mut sections = Vec::new();
    let mut note: Option<String> = None;
    match mt {
        TURN_MSG_TYPE => {
            let obs = protocol_wire::turn::extract_turn_observation(bytes, Some(mt));
            push_section(
                &mut sections,
                "回合观测",
                json!({
                    "applicable": obs.applicable,
                    "turn": obs.turn,
                    "walkExact": obs.walk_exact,
                    "note": obs.note,
                })
                .to_string(),
            );
            push_section(
                &mut sections,
                "技能池",
                protocol_wire::turn::skill_pools_json(&protocol_wire::turn::extract_turn_skill_pools(
                    bytes,
                    Some(mt),
                )),
            );
            push_section(
                &mut sections,
                "共鸣/魔法使用",
                protocol_wire::turn::magic_usage_json(&protocol_wire::turn::extract_turn_magic_usage(
                    bytes,
                    Some(mt),
                )),
            );
            push_section(
                &mut sections,
                "回合精灵",
                protocol_wire::battle_creatures::round_creatures_json(
                    &protocol_wire::battle_creatures::extract_round_creatures(bytes, Some(mt)),
                ),
            );
        }
        LINEUP_MSG_TYPE => {
            push_section(
                &mut sections,
                "阵容精灵",
                protocol_wire::battle_creatures::lineup_creatures_json(
                    &protocol_wire::battle_creatures::extract_lineup_creatures(bytes, Some(mt)),
                ),
            );
            let snap = protocol_wire::lineup::extract_lineup_snapshot(bytes, Some(mt));
            push_section(&mut sections, "我方白名单", snap.my_whitelist_json());
            push_section(&mut sections, "敌方白名单", snap.enemy_whitelist_json());
        }
        STARTER_MSG_TYPE => {
            let starter = protocol_wire::starter::extract_starter_lineup(bytes, Some(mt));
            push_section(&mut sections, "首发详情", starter.starter_detail_json());
            push_section(&mut sections, "我方白名单", starter.my_whitelist_json());
            push_section(&mut sections, "敌方白名单", starter.enemy_whitelist_json());
            if let Some(opponent) = &starter.opponent {
                push_section(&mut sections, "对手资料", opponent.profile_json());
            }
        }
        ROSTER_MSG_TYPE => {
            let roster = protocol_wire::battle_roster::extract_battle_roster(bytes, Some(mt));
            push_section(&mut sections, "名单", roster.roster_json());
            push_section(&mut sections, "结算", roster.settle_json());
            push_section(&mut sections, "共鸣魔法", roster.resonance_magic_json());
        }
        CREATURE_MSG_TYPE => {
            let creatures = protocol_wire::creature::extract_creatures(bytes, Some(mt));
            push_section(
                &mut sections,
                "精灵六维",
                protocol_wire::creature::creatures_json(&creatures),
            );
        }
        ACTION_SELECT_MSG_TYPE | ACTION_DECLARE_MSG_TYPE => {
            match protocol_wire::battle_action::extract_battle_action(bytes, Some(mt)) {
                Some(action) => push_section(
                    &mut sections,
                    "动作",
                    protocol_wire::battle_action::battle_action_json(&action),
                ),
                None => {
                    note = Some("动作解码器未命中（非动作帧或走查停点）；请看字段树。".to_string())
                }
            }
        }
        PERFORM_MSG_TYPE => {
            push_section(
                &mut sections,
                "表演事件",
                protocol_wire::faint::perform_events_json(&protocol_wire::faint::extract_perform_events(
                    bytes,
                    Some(mt),
                )),
            );
            push_section(
                &mut sections,
                "阵亡",
                protocol_wire::faint::extract_perform_deaths(bytes, Some(mt)).deaths_json(),
            );
        }
        RESULT_MSG_TYPE => {
            push_section(
                &mut sections,
                "战斗结果",
                protocol_wire::battle_result::battle_result_json(
                    &protocol_wire::battle_result::extract_battle_result(bytes, Some(mt)),
                ),
            );
        }
        _ => {
            note = Some(format!(
                "opcode 0x{mt:04x} 未建模，无纯解码器；字段树与「解析状态」仍可看。"
            ));
        }
    }
    if sections.is_empty() && note.is_none() {
        note = Some("该帧解码器无输出（可能不适用或走查停点）；请看字段树。".to_string());
    }
    (sections, note)
}

/// 导出选中帧字节到 `%TEMP%`（跟随存储根，ADR-182），返回落盘路径。
///
/// 字节即入环时的字节（0x3bc 已遮蔽已知令牌 leaf）；导出文件为**后验证据**，不参与解析。
#[tauri::command]
pub async fn protocol_dev_export_frame(seq: u64) -> Result<String, String> {
    if !crate::dev_gate::is_allowed() {
        return Err("开发者模式未授权".to_string());
    }
    let (bytes, opcode) = {
        let r = ring();
        let f = r
            .frames
            .iter()
            .find(|f| f.seq == seq)
            .ok_or_else(|| format!("帧 seq={seq} 已滚出环形"))?;
        (f.bytes.clone(), opcode_tag(f.msg_type))
    };
    if bytes.is_empty() {
        return Err("本帧字节未保留（超过单帧上限或已淘汰），只剩元数据".to_string());
    }
    crate::storage::ensure_writable()?;
    let path = export_path(seq, &opcode);
    std::fs::write(&path, &bytes).map_err(|e| format!("写入帧文件失败: {e}"))?;
    log::info!(
        target: "loy::assistant",
        "[protocol-dev] 导出帧 seq={seq} {}B → {}",
        bytes.len(),
        path.display()
    );
    Ok(path.to_string_lossy().to_string())
}

/// 清空环形（下次仍是 seq 连续递增——clear 不重置计数器，防前端把旧 seq 当新帧）。
#[tauri::command]
pub async fn protocol_dev_clear() -> u64 {
    if !crate::dev_gate::is_allowed() {
        return 0;
    }
    clear_ring()
}

/// 清空环形并返回清掉的帧数（供命令与 dev_gate 撤销共用）。
pub(crate) fn clear_ring() -> u64 {
    let mut r = ring();
    let n = r.frames.len() as u64;
    r.frames.clear();
    r.bytes = 0;
    if n > 0 {
        log::info!(target: "loy::assistant", "[protocol-dev] 环形已清空（{n} 帧）");
    }
    n
}

fn export_path(seq: u64, opcode: &str) -> std::path::PathBuf {
    let safe: String = opcode
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() { c } else { '_' })
        .collect();
    crate::storage::temp_dir().join(format!("loy_dev_frame_{seq}_{safe}.bin"))
}

/// 导出文件名用的 opcode 标签（与列表展示的 `-` 区分：文件名需要稳定可读的占位）。
fn opcode_tag(msg_type: Option<u16>) -> String {
    msg_type
        .map(|m| format!("0x{m:04x}"))
        .unwrap_or_else(|| "none".to_string())
}

/// hexdump 行（16 字节一行：行偏移 + 小写 hex + ASCII；非可打印字节以 `.` 占位）。
///
/// ADR-323：改为结构化行，前端才能按字节高亮字段区间（不再解析格式化字符串）。
fn hexdump_rows(bytes: &[u8]) -> Vec<HexRow> {
    bytes
        .chunks(16)
        .enumerate()
        .map(|(row, chunk)| {
            let mut hex = String::with_capacity(chunk.len() * 2);
            for b in chunk {
                hex.push_str(&format!("{b:02x}"));
            }
            let ascii: String = chunk
                .iter()
                .map(|b| if (0x20..0x7f).contains(b) { *b as char } else { '.' })
                .collect();
            HexRow {
                offset: row * 16,
                hex,
                ascii,
                len: chunk.len(),
            }
        })
        .collect()
}

// ── 窗口 ──────────────────────────────────────────────────────────────────

/// 构建协议开发者窗（setup 主线程预建；建窗纪律同 `vision_debug`：**禁**在 sync 命令里建
/// WebView2 窗——主线程同步 build 会挂起，历史已翻车一次）。
fn build_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(w) = app.get_webview_window(PROTOCOL_DEV_LABEL) {
        return Ok(w);
    }
    let (logical_w, logical_h) = app
        .primary_monitor()
        .map_err(|e| format!("获取主显示器失败: {e}"))?
        .map(|m| {
            let size = m.size();
            let scale = m.scale_factor();
            (size.width as f64 / scale, size.height as f64 / scale)
        })
        .unwrap_or((1280.0, 800.0));
    let height = (logical_h - 16.0).min(900.0).max(420.0);
    // 与视觉对账窗（x=356 / 宽 480）并排，不遮浮窗（右侧停靠）。
    let x = 844.0_f64.min((logical_w - DEV_WIDTH - 8.0).max(8.0));

    WebviewWindowBuilder::new(app, PROTOCOL_DEV_LABEL, WebviewUrl::App("protocol-dev.html".into()))
        .title("协议开发者视图")
        .decorations(false)
        .transparent(false)
        .always_on_top(true)
        // 窗口列在任务栏：热键注册失败时用户还能从任务栏找回（与视觉对账窗不同——
        // 后者由设置页开关兜底，本窗兜底入口也在设置页，但开发者更常直接切窗）。
        .skip_taskbar(false)
        .resizable(true)
        .shadow(false)
        .focused(true)
        .visible(false)
        .inner_size(DEV_WIDTH, height)
        .position(x, 8.0)
        .disable_drag_drop_handler()
        // ADR-182：与主窗/浮窗共用同一个 WebView2 user data 目录（否则 profile 分裂）。
        .data_directory(crate::storage::webview_data_dir())
        .build()
        .map_err(|e| format!("创建协议开发者窗失败: {e}"))
        .map(|w| {
            // 无边框窗非客户区守卫（CORR-UI-017 / ADR-180）：与浮窗、视觉对账窗同一缺陷
            // 面——`.decorations(false)` 下 tao 写回 WS_CAPTION 会把系统标题条画进窗口表面。
            crate::assistant_overlay::install_nc_guard(PROTOCOL_DEV_LABEL, &w);
            crate::assistant_overlay::harden_window_frame(PROTOCOL_DEV_LABEL, &w);
            w
        })
}

/// 开发者模式授权后预建入口（由 `dev_gate` 经 `run_on_main_thread` 调用；
/// 失败留痕不阻断——show 时仍有 async 自愈）。
pub(crate) fn prebuild(app: &AppHandle) {
    if let Err(e) = build_window(app) {
        log::error!(target: "loy::assistant", "[protocol-dev] 授权预建失败（show 时自愈）：{e}");
    }
}

fn is_visible(app: &AppHandle) -> bool {
    app.get_webview_window(PROTOCOL_DEV_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

/// 隐藏并销毁窗口（ADR-323 撤销路径；关闭事件被 lib.rs 拦截为「隐藏」，故用 destroy 真正
/// 释放 WebView2；窗不存在时幂等成功）。
pub(crate) fn hide_and_destroy(app: &AppHandle) {
    let Some(w) = app.get_webview_window(PROTOCOL_DEV_LABEL) else {
        return;
    };
    let _ = w.hide();
    let _ = w.destroy();
    log::info!(target: "loy::assistant", "[protocol-dev] 开发者模式关闭：窗口已销毁");
}

/// 显示（async：跑在 tokio 线程池；缺窗自愈走 `run_on_main_thread` 逃生舱）。
async fn show_internal(app: AppHandle) -> Result<(), String> {
    if !crate::dev_gate::is_allowed() {
        return Err("开发者模式未授权".to_string());
    }
    if app.get_webview_window(PROTOCOL_DEV_LABEL).is_none() {
        let app2 = app.clone();
        app.run_on_main_thread(move || {
            if let Err(e) = build_window(&app2) {
                log::error!(target: "loy::assistant", "[protocol-dev] 自愈建窗失败：{e}");
            }
        })
        .map_err(|e| format!("自愈建窗调度失败: {e}"))?;
        for _ in 0..40 {
            if app.get_webview_window(PROTOCOL_DEV_LABEL).is_some() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }
    let w = app
        .get_webview_window(PROTOCOL_DEV_LABEL)
        .ok_or("协议开发者窗未创建（自愈失败）")?;
    w.set_always_on_top(true).map_err(|e| e.to_string())?;
    crate::assistant_overlay::harden_window_frame_forced(PROTOCOL_DEV_LABEL, &w);
    w.show().map_err(|e| e.to_string())?;
    crate::assistant_overlay::harden_window_frame_forced(PROTOCOL_DEV_LABEL, &w);
    // **不抢前台**（对齐浮窗/视觉对账窗纪律）：对局中按热键看一眼，不能被开发者窗把游戏
    // 顶成后台（全屏游戏会最小化）。窗恒置顶 ⇒ 会浮在游戏之上；要交互时点一下即获焦点。
    log::info!(target: "loy::assistant", "[protocol-dev] show 完成（不抢前台）");
    Ok(())
}

async fn hide_internal(app: AppHandle) -> Result<(), String> {
    let Some(w) = app.get_webview_window(PROTOCOL_DEV_LABEL) else {
        return Ok(()); // 窗不存在 = 本就隐藏，幂等成功
    };
    w.hide().map_err(|e| e.to_string())?;
    // hide() 经 tao apply_diff 写回 WS_CAPTION：不在此收口，下次 show 前已带标题栏样式。
    crate::assistant_overlay::harden_window_frame(PROTOCOL_DEV_LABEL, &w);
    Ok(())
}

#[tauri::command]
pub async fn protocol_dev_show(app: AppHandle) -> Result<(), String> {
    show_internal(app).await
}

#[tauri::command]
pub async fn protocol_dev_hide(app: AppHandle) -> Result<(), String> {
    hide_internal(app).await
}

/// 切显隐（热键与设置页共用）；返回切换后的可见性。
#[tauri::command]
pub async fn protocol_dev_toggle(app: AppHandle) -> Result<bool, String> {
    if !crate::dev_gate::is_allowed() {
        return Err("开发者模式未授权".to_string());
    }
    if is_visible(&app) {
        hide_internal(app).await?;
        Ok(false)
    } else {
        show_internal(app).await?;
        Ok(true)
    }
}

#[tauri::command]
pub fn protocol_dev_visible(app: AppHandle) -> bool {
    if !crate::dev_gate::is_allowed() {
        return false;
    }
    is_visible(&app)
}

// ── 全局热键 ──────────────────────────────────────────────────────────────

/// 注销开发者热键（ADR-323 撤销路径；未注册时幂等）。
pub(crate) fn unregister_hotkey(app: &AppHandle) {
    let _ = app.global_shortcut().unregister(DEV_HOTKEY);
}

/// 注册（或重注册）开发者热键。**幂等**：先注销同名再注册，可安全重复调用。
///
/// 必须在这两处 `unregister_all()` 之后重新调用，否则「在别处改一次热键/撤销授权」会让
/// 开发者入口静默消失：`assistant_overlay::set_assistant_hotkey`、
/// `assistant_beta_gate::assistant_set_beta_allowed` 的撤销分支。
pub fn ensure_hotkey(app: &AppHandle) {
    let gs = app.global_shortcut();
    let _ = gs.unregister(DEV_HOTKEY);
    // ADR-323：账号门禁未通过时不注册（beta 撤销分支/截图热键重设都会调用本函数，
    // 必须在这里收口，否则普通用户会被重新注册开发者热键）。
    if !crate::dev_gate::is_allowed() {
        return;
    }
    if let Err(e) = gs.on_shortcut(DEV_HOTKEY, |app, _sc, event| {
        if event.state() != ShortcutState::Pressed {
            return;
        }
        let app = app.clone();
        // 热键回调不得阻塞（窗口 build/show 可能等主线程）：转交运行时。
        tauri::async_runtime::spawn(async move {
            if let Err(e) = protocol_dev_toggle(app).await {
                log::warn!(target: "loy::assistant", "[protocol-dev] 热键切换失败：{e}");
            }
        });
    }) {
        log::warn!(
            target: "loy::assistant",
            "[protocol-dev] 全局热键 {DEV_HOTKEY} 注册失败（可能被其他程序占用）；\
             设置页「协议开发者视图」开关仍可打开该窗：{e}"
        );
        return;
    }
    log::info!(target: "loy::assistant", "[protocol-dev] 开发者热键已注册：{DEV_HOTKEY}");
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(len: usize) -> TapFrame {
        TapFrame {
            seq: 0,
            t_wall_usec: Some(1),
            msg_type: Some(0x131a),
            direction: "s2c",
            kind: kind::DECODED,
            payload_kind: payload_kind::PROTO,
            proto_len: Some(len),
            redacted: false,
            bytes_dropped: false,
            bytes: vec![0u8; len],
        }
    }

    #[test]
    fn ring_evicts_by_count_and_bytes() {
        let mut r = Ring::new();
        // 帧数上限 3：第 4 帧入环即淘汰最旧，evicted 累加。
        for _ in 0..4 {
            r.push(frame(1), 3, 1024);
        }
        assert_eq!(r.frames.len(), 3);
        assert_eq!(r.evicted, 1);
        assert_eq!(r.bytes, 3);
        // 字节预算 4：再入两帧 3B ⇒ 只剩 1 帧（3B ≤ 4）。
        let mut r2 = Ring::new();
        r2.push(frame(3), 10, 4);
        r2.push(frame(3), 10, 4);
        assert_eq!(r2.frames.len(), 1);
        assert_eq!(r2.bytes, 3);
        assert_eq!(r2.evicted, 1);
    }

    #[test]
    fn ring_seq_is_monotonic_and_clear_keeps_counter() {
        let mut r = Ring::new();
        r.push(frame(1), 10, 1024);
        r.push(frame(1), 10, 1024);
        assert_eq!(r.frames.back().map(|f| f.seq), Some(2));
        r.frames.clear();
        r.bytes = 0;
        r.push(frame(1), 10, 1024);
        // clear 不重置计数器 ⇒ 前端不会把旧 seq 当新帧。
        assert_eq!(r.frames.back().map(|f| f.seq), Some(3));
    }

    #[test]
    fn hexdump_rows_have_offset_hex_and_ascii() {
        let rows = hexdump_rows(b"ABCDEFGHIJKLMNOP\x00\x01");
        assert_eq!(rows.len(), 2);
        assert_eq!(rows[0].offset, 0);
        assert_eq!(rows[0].len, 16);
        assert!(rows[0].hex.starts_with("414243"));
        assert_eq!(rows[0].ascii, "ABCDEFGHIJKLMNOP");
        assert_eq!(rows[1].offset, 16);
        assert_eq!(rows[1].len, 2);
        assert_eq!(rows[1].hex, "0001");
        assert_eq!(rows[1].ascii, "..");
    }

    #[test]
    fn opcode_labels_are_explicit_about_unmodeled() {
        assert_eq!(opcode_label(Some(0x131a)), "回合观测+技能池+buff快照");
        assert_eq!(opcode_label(Some(0x1314)), "未建模(周期控制)");
        assert_eq!(opcode_label(Some(0x0777)), "未建模");
    }

    #[test]
    fn frame_meta_never_leaks_bytes() {
        // meta 只有长度，无字节字段（tail 不搬 KB 级数据）。
        let f = frame(9000);
        let meta = DevFrameMeta::from(&f);
        assert_eq!(meta.byte_len, 9000);
        assert_eq!(meta.opcode, "0x131a");
        assert_eq!(meta.proto_len, Some(9000));
        let json = serde_json::to_string(&meta).unwrap();
        assert!(json.contains("\"byteLen\":9000"));
        assert!(json.contains("\"payloadKind\":\"proto\""));
        assert!(!json.contains("\"bytes\""));
    }
}
