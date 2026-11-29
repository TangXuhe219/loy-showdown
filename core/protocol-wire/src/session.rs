//! 会话事件（E-09 / E-10 / E-12）：`tools/protocol/__main__.py::_collect_session_events` 的纯逻辑移植
//! （Python 开发机工具层不进 `core/`，算法本身平台无关，ADR-014 Q1 / R-2a）。
//!
//! 口径（与 Python 逐字同义，L1-012）：
//! - **每个 BE21 帧一条事件**；按 `t_wall` 升序**稳定排序**后从 0 重编 `seq`；
//! - `t_wall`（微秒）= 帧级墙钟**反查**（`Be21Packet` 不带时间戳）；反查不到**显式报错**，禁填 0（L1-019）；
//! - 非 `0x4013` 控制帧 / 解密失败 ⇒ `status = not_applicable`；`0x4013` 解密成功 ⇒ 取
//!   `LayoutDecode.status`；**`status → decode_path` 的唯一映射在本模块**（`layout` 只产 status，L2-009/011）；
//! - `kind`（E-13）按 `(direction, msg_type)` 查调用方给出的映射表，未命中一律 `unknown`；
//! - `turn` 仅 `0x131a` 命中已实测锚点（`turn.rs`：f2.f2 回合计数）时填原值，其余恒 `None`
//!   （语义未解禁猜，L1-019）；
//! - 字节与解释分离：L1 字节档（`tail_bytes` / `frame_header_bytes` / `trailer_bytes` / `unmodeled_bytes`）
//!   只归档 hex；L2 结构事实走 `unmodeled_wire` **独立通道**，绝不并入 `payload.fields`（ADR-043 §C.5）；
//! - 可选字段「**不出现**」而非 `null`（同 Python `if ... is not None`）。
//!
//! 方向由调用方显式给定（见 `direction` 模块纪律，不从帧内容反推）；`Unknown` ⇒ 显式报错，不猜。

use serde::ser::Serializer;
use serde::Serialize;
use std::collections::HashMap;

use crate::be21::{Be21Packet, CMD_DATA};
use crate::crypto::{inspect_body, TRAILER_TAIL_LEN};
use crate::direction::Direction;
use crate::error::ProtocolWireError;
use crate::layout::{
    decode_payload, hex_lower, LayoutTable, UnmodeledWireFacts, STATUS_NO_MATCH, STATUS_PARSED,
    STATUS_UNMODELED,
};
use crate::tgcp::parse_tgcp_header;
use crate::wire_walk::{WireField, WireValue};

/// 会话事件 `schema` 版本（契约 `SESSION_SCHEMA_VERSION`）。
pub const SESSION_SCHEMA_VERSION: u32 = 1;

/// 非 `0x4013` 控制帧 / `0x4013` 解密失败：布局数据提取不适用。
/// （`layout` 只产 parsed / unmodeled / no_match，本值由会话层补上。）
pub const STATUS_NOT_APPLICABLE: &str = "not_applicable";

/// `decode_path` 四值（契约 `DECODE_PATH_*`；`schema_payload` 为 E-08 备路径，当前不产）。
pub const DECODE_PATH_WIRE: &str = "wire";
pub const DECODE_PATH_SCHEMA_PAYLOAD: &str = "schema_payload";
pub const DECODE_PATH_FAILED: &str = "failed";
pub const DECODE_PATH_NOT_APPLICABLE: &str = "not_applicable";

/// E-13 未命中映射表时的 `kind`（不猜语义）。
pub const EVENT_KIND_UNKNOWN: &str = "unknown";

/// 原字节归档通道的字段名（契约键，逐字取自 `ndjson_schema`，禁改写）。
pub const SESSION_FIELD_TAIL_BYTES: &str = "tail_bytes";
pub const SESSION_FIELD_FRAME_HEADER_BYTES: &str = "frame_header_bytes";
pub const SESSION_FIELD_TRAILER_BYTES: &str = "trailer_bytes";
pub const SESSION_FIELD_UNMODELED_BYTES: &str = "unmodeled_bytes";
pub const SESSION_FIELD_UNMODELED_WIRE: &str = "unmodeled_wire";

/// 帧级墙钟反查能力（由**平台取流层**实现；本 crate 不持有重组分段时刻表，R-2a）。
///
/// 返回 `run#run_index` 内 `stream_offset` 处的微秒时刻；反查不到 ⇒ `None`，
/// 由 [`collect_session_events`] 显式报错（禁止流级近似 / 填 0 兜底，L1-019）。
pub trait FrameClock {
    /// 帧偏移 → 墙钟（微秒）；无映射返回 `None`。
    fn ts_at(&self, run_index: usize, stream_offset: usize) -> Option<u64>;
}

/// 一条待产事件的帧输入（对应 Python `_FrameEntry`，方向已由调用方判定）。
pub struct SessionFrame<'a> {
    /// 流下标（错误信息与 `flow_index` 同源）。
    pub flow_index: usize,
    /// 该流方向（`Unknown` ⇒ 显式报错）。
    pub direction: Direction,
    /// 帧（切分产物）。
    pub packet: &'a Be21Packet,
    /// 该流的帧级墙钟反查表。
    pub clock: &'a dyn FrameClock,
}

/// varint 原值（`u128`）的 JSON 包装：**必须走主序列化路径**直接写数字。
///
/// 不得先经 `serde_json::Value`（未开启 arbitrary_precision 时无法承载 > `u64::MAX` 的整数）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FieldValue(pub u128);

impl Serialize for FieldValue {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        serializer.serialize_u128(self.0)
    }
}

/// `payload.fields[]` 单条：`number` / `wire` 恒出现，`value` 与 `value_hex` **至多其一**（契约互斥）。
#[derive(Debug, Clone, Serialize)]
pub struct PayloadField {
    /// 字段号。
    pub number: u32,
    /// wire type。
    pub wire: u8,
    /// varint 原值（`wire=0`）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value: Option<FieldValue>,
    /// 定长 / length-delimited 原字节（hex）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub value_hex: Option<String>,
}

/// `payload` 两形态：未命中模板 ⇒ `{}`（`fields = None`）；命中模板 ⇒ `{"fields": [...]}`。
#[derive(Debug, Clone, Serialize)]
pub struct Payload {
    /// 零解释原值清单（**不含** `unmodeled_wire`）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fields: Option<Vec<PayloadField>>,
}

/// 一条会话事件（字段名 / 顺序 / 值域与 `schemas/session.schema.json` 同名同义）。
///
/// 键序与 Python 侧字面量一致：9 个必填 → `msg_type` / `turn` / `kind` / `actor` / `payload` /
/// `layout_id` / `tail_len` / `tail_sha256`（恒出现，可 `null`）→ 5 个可选字节档（缺省不出现）。
#[derive(Debug, Clone, Serialize)]
pub struct SessionEvent {
    pub schema: u32,
    pub t_wall: u64,
    pub seq: u64,
    pub dir: &'static str,
    pub op: u16,
    pub op_hex: String,
    pub msg_type: Option<u16>,
    pub turn: Option<u32>,
    pub kind: String,
    pub actor: Option<String>,
    pub payload: Payload,
    pub raw_len: usize,
    pub status: &'static str,
    pub decode_path: &'static str,
    pub layout_id: Option<String>,
    pub tail_len: Option<usize>,
    pub tail_sha256: Option<String>,
    /// L1 档：尾块原字节（hex）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub tail_bytes: Option<String>,
    /// L1 档：BE21 21B 帧头 + TGCP internal header 顺序拼接（hex）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub frame_header_bytes: Option<String>,
    /// L1 档：`tsf4g` trailer 6 字节原字节（hex）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub trailer_bytes: Option<String>,
    /// L1 档：`unmodeled` / `no_match` 的 proto 区整段未解释原字节（hex）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unmodeled_bytes: Option<String>,
    /// L2 档独立通道：结构事实（**绝不并入** `payload.fields`）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub unmodeled_wire: Option<UnmodeledWireFacts>,
}

/// `status → decode_path` **唯一映射**（契约 `STATUS_DECODE_PATH`）。
pub fn decode_path_for(status: &str) -> &'static str {
    match status {
        STATUS_PARSED => DECODE_PATH_WIRE,
        STATUS_UNMODELED | STATUS_NO_MATCH => DECODE_PATH_FAILED,
        _ => DECODE_PATH_NOT_APPLICABLE,
    }
}

/// 逐帧产事件 → 按 `t_wall` 稳定排序 → 从 0 重编 `seq`。
///
/// `kinds` 为 E-13 的 `(direction, msg_type) → kind` 映射表（首期可为空表，未命中一律 `unknown`）。
/// 三个归档开关各自独立（默认全关，ADR-043 §C.5 四处同改同批落）：
/// - `keep_tail_bytes`：L1 档 `tail_bytes` / `unmodeled_bytes`；
/// - `keep_frame_headers`：L1 档 `frame_header_bytes` / `trailer_bytes`；
/// - `keep_unmodeled_wire`：L2 档结构事实独立通道 `unmodeled_wire`。
pub fn collect_session_events(
    frames: &[SessionFrame<'_>],
    key: &[u8],
    table: &LayoutTable,
    kinds: &HashMap<(Direction, u16), String>,
    keep_tail_bytes: bool,
    keep_frame_headers: bool,
    keep_unmodeled_wire: bool,
) -> Result<Vec<SessionEvent>, ProtocolWireError> {
    let mut events = Vec::with_capacity(frames.len());
    for frame in frames {
        events.push(build_event(
            frame,
            key,
            table,
            kinds,
            keep_tail_bytes,
            keep_frame_headers,
            keep_unmodeled_wire,
        )?);
    }
    // 稳定排序：同时刻保持帧源顺序（流序 → run 序 → 帧序）。
    events.sort_by_key(|event| event.t_wall);
    for (seq, event) in events.iter_mut().enumerate() {
        event.seq = seq as u64;
    }
    Ok(events)
}

fn build_event(
    frame: &SessionFrame<'_>,
    key: &[u8],
    table: &LayoutTable,
    kinds: &HashMap<(Direction, u16), String>,
    keep_tail_bytes: bool,
    keep_frame_headers: bool,
    keep_unmodeled_wire: bool,
) -> Result<SessionEvent, ProtocolWireError> {
    let packet = frame.packet;
    let t_wall = frame.clock.ts_at(packet.run_index, packet.stream_offset).ok_or(
        ProtocolWireError::FrameWallClockUnavailable {
            flow_index: frame.flow_index,
            run_index: packet.run_index,
            stream_offset: packet.stream_offset,
        },
    )?;
    if frame.direction == Direction::Unknown {
        return Err(ProtocolWireError::DirectionUndetermined {
            flow_index: frame.flow_index,
        });
    }
    let direction = frame.direction;

    let mut status = STATUS_NOT_APPLICABLE;
    let mut msg_type: Option<u16> = None;
    let mut turn: Option<u32> = None;
    let mut layout_id: Option<String> = None;
    let mut tail_len: Option<usize> = None;
    let mut tail_sha256: Option<String> = None;
    let mut tail_bytes: Option<String> = None;
    let mut frame_header_bytes: Option<String> = None;
    let mut trailer_bytes: Option<String> = None;
    let mut unmodeled_bytes: Option<String> = None;
    let mut unmodeled_wire: Option<UnmodeledWireFacts> = None;
    let mut payload = Payload { fields: None };

    if packet.cmd == CMD_DATA {
        if let Some(skeleton) = inspect_body(&packet.body, key)? {
            let (header, raw_payload) = parse_tgcp_header(&skeleton.plaintext, direction);
            msg_type = header.msg_type;
            // trailer 命中才采信 proto 区末端；否则整段（Python 同口径，越界按截断不抛）。
            let proto_end = if skeleton.trailer_ok {
                raw_payload.len().saturating_sub(TRAILER_TAIL_LEN)
            } else {
                raw_payload.len()
            };
            // `turn`（E-13）：仅 `0x131a` 命中已实测锚点（f2.f2 回合计数，turn.rs）时填原值；
            // 其余 `msg_type` 恒 `None`——语义未解禁猜（L1-019，PENDING-B2-3 解除条件①的离线面）。
            if header.msg_type == Some(crate::turn::TURN_MSG_TYPE) {
                turn = crate::turn::extract_turn_observation(&raw_payload[..proto_end], header.msg_type)
                    .turn;
            }
            let decode = decode_payload(
                raw_payload,
                proto_end,
                table.get(header.direction, header.msg_type),
                header.direction,
                header.msg_type,
                keep_tail_bytes,
                keep_unmodeled_wire,
            )?;
            status = decode.status;
            tail_len = decode.tail_len;
            tail_sha256 = decode.tail_sha256.clone();
            tail_bytes = decode.tail_bytes.as_deref().map(hex_lower);
            unmodeled_bytes = decode.unmodeled_bytes.as_deref().map(hex_lower);
            // 命中模板（parsed / no_match）才落字段原值；unmodeled ⇒ `{}`。
            if decode.layout_id.is_some() {
                payload = Payload {
                    fields: Some(payload_fields(&decode.fields, &decode.values)),
                };
            }
            layout_id = decode.layout_id;
            unmodeled_wire = decode.unmodeled_wire;
            if keep_frame_headers {
                let mut concat = packet.fixed_header.clone();
                concat.extend_from_slice(&header.raw);
                frame_header_bytes = Some(hex_lower(&concat));
                if skeleton.trailer_ok {
                    let start = skeleton.plaintext.len() - TRAILER_TAIL_LEN;
                    trailer_bytes = Some(hex_lower(&skeleton.plaintext[start..]));
                }
            }
        }
    }

    Ok(SessionEvent {
        schema: SESSION_SCHEMA_VERSION,
        t_wall,
        seq: 0, // 排序后统一重编
        dir: direction.code(),
        op: packet.cmd,
        op_hex: format!("0x{:04x}", packet.cmd),
        msg_type,
        turn,
        kind: kind_for(kinds, direction, msg_type),
        actor: None,
        payload,
        raw_len: packet.pkt_len(),
        status,
        decode_path: decode_path_for(status),
        layout_id,
        tail_len,
        tail_sha256,
        tail_bytes,
        frame_header_bytes,
        trailer_bytes,
        unmodeled_bytes,
        unmodeled_wire,
    })
}

/// E-13 查表：仅 `(direction, Some(msg_type))` 命中才有语义，未命中一律 `unknown`（不猜）。
fn kind_for(
    kinds: &HashMap<(Direction, u16), String>,
    direction: Direction,
    msg_type: Option<u16>,
) -> String {
    msg_type
        .and_then(|msg_type| kinds.get(&(direction, msg_type)).cloned())
        .unwrap_or_else(|| EVENT_KIND_UNKNOWN.to_string())
}

/// 零解释原值 → `payload.fields[]`（`number` / `wire` 恒出现，值档互斥）。
fn payload_fields(fields: &[WireField], values: &[WireValue]) -> Vec<PayloadField> {
    fields
        .iter()
        .enumerate()
        .map(|(index, field)| {
            let (value, value_hex) = match values.get(index) {
                Some(WireValue::Varint(number)) => (Some(FieldValue(*number)), None),
                Some(WireValue::Bytes(bytes)) => (None, Some(hex_lower(bytes))),
                // group(3/4) 无值；`fields` / `values` 同长同序，缺失亦按无值处理。
                _ => (None, None),
            };
            PayloadField {
                number: field.0,
                wire: field.1,
                value,
                value_hex,
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::be21::CMD_ACK;
    use crate::layout::{load_layouts, STATUS_NO_MATCH, STATUS_PARSED, STATUS_UNMODELED};
    use serde_json::Value;
    use std::path::Path;

    struct Clock(Option<u64>);

    impl FrameClock for Clock {
        fn ts_at(&self, _run_index: usize, _stream_offset: usize) -> Option<u64> {
            self.0
        }
    }

    fn packet(cmd: u16, stream_offset: usize) -> Be21Packet {
        Be21Packet {
            run_index: 0,
            stream_offset,
            cmd,
            seq: stream_offset as u32,
            hdr_len: 21,
            body_len: 0,
            fixed_header: vec![0u8; 21],
            header_extra: Vec::new(),
            body: Vec::new(),
        }
    }

    fn empty_table() -> LayoutTable {
        // 目录不存在 ⇒ 空表（纯逻辑层不推导工具层路径，R-2a）。
        let absent = std::env::temp_dir().join("loy_no_such_layouts_dir_protocol_wire");
        load_layouts(Path::new(&absent)).expect("空目录应得空表")
    }

    fn collect(
        frames: &[SessionFrame<'_>],
        keep_frame_headers: bool,
    ) -> Result<Vec<SessionEvent>, ProtocolWireError> {
        let kinds: HashMap<(Direction, u16), String> = HashMap::new();
        collect_session_events(
            frames,
            &[0u8; 16],
            &empty_table(),
            &kinds,
            false,
            keep_frame_headers,
            false,
        )
    }

    #[test]
    fn events_are_sorted_by_wall_clock_and_resequenced() {
        let early = packet(CMD_ACK, 1);
        let late = packet(CMD_ACK, 2);
        let clock_early = Clock(Some(300));
        let clock_late = Clock(Some(100));
        let frames = [
            SessionFrame {
                flow_index: 0,
                direction: Direction::S2c,
                packet: &early,
                clock: &clock_early,
            },
            SessionFrame {
                flow_index: 1,
                direction: Direction::C2s,
                packet: &late,
                clock: &clock_late,
            },
        ];
        let events = collect(&frames, false).expect("控制帧不应报错");
        assert_eq!(events.len(), 2);
        assert_eq!((events[0].t_wall, events[0].seq), (100, 0));
        assert_eq!((events[1].t_wall, events[1].seq), (300, 1));
        // 控制帧：不适用布局数据提取，字节档默认不出现。
        assert_eq!(events[0].status, STATUS_NOT_APPLICABLE);
        assert_eq!(events[0].decode_path, DECODE_PATH_NOT_APPLICABLE);
        assert_eq!(events[0].dir, "c2s");
        assert_eq!(events[0].op_hex, "0x1002");
        assert_eq!(events[0].kind, EVENT_KIND_UNKNOWN);
        assert_eq!(events[0].raw_len, 21);
        assert!(events[0].tail_bytes.is_none() && events[0].frame_header_bytes.is_none());
        let line = serde_json::to_string(&events[0]).expect("序列化");
        assert!(line.starts_with("{\"schema\":1,\"t_wall\":100,\"seq\":0,\"dir\":\"c2s\","));
        assert!(line.contains("\"payload\":{}"));
        assert!(!line.contains(SESSION_FIELD_FRAME_HEADER_BYTES));
        assert!(line.contains("\"msg_type\":null") && line.contains("\"turn\":null"));
    }

    #[test]
    fn missing_wall_clock_is_an_error_not_a_zero_fallback() {
        let frame_packet = packet(CMD_ACK, 7);
        let clock = Clock(None);
        let frames = [SessionFrame {
            flow_index: 3,
            direction: Direction::S2c,
            packet: &frame_packet,
            clock: &clock,
        }];
        assert_eq!(
            collect(&frames, false).unwrap_err(),
            ProtocolWireError::FrameWallClockUnavailable {
                flow_index: 3,
                run_index: 0,
                stream_offset: 7,
            }
        );
    }

    #[test]
    fn undetermined_direction_is_an_error() {
        let frame_packet = packet(CMD_ACK, 4);
        let clock = Clock(Some(1));
        let frames = [SessionFrame {
            flow_index: 5,
            direction: Direction::Unknown,
            packet: &frame_packet,
            clock: &clock,
        }];
        assert_eq!(
            collect(&frames, false).unwrap_err(),
            ProtocolWireError::DirectionUndetermined { flow_index: 5 }
        );
    }

    #[test]
    fn decode_path_mapping_is_single_source() {
        assert_eq!(decode_path_for(STATUS_PARSED), DECODE_PATH_WIRE);
        assert_eq!(decode_path_for(STATUS_UNMODELED), DECODE_PATH_FAILED);
        assert_eq!(decode_path_for(STATUS_NO_MATCH), DECODE_PATH_FAILED);
        assert_eq!(
            decode_path_for(STATUS_NOT_APPLICABLE),
            DECODE_PATH_NOT_APPLICABLE
        );
    }

    #[test]
    fn u128_varint_and_value_hex_stay_mutually_exclusive() {
        let event = SessionEvent {
            schema: SESSION_SCHEMA_VERSION,
            t_wall: 1,
            seq: 0,
            dir: "s2c",
            op: CMD_DATA,
            op_hex: "0x4013".to_string(),
            msg_type: Some(0x0416),
            turn: None,
            kind: EVENT_KIND_UNKNOWN.to_string(),
            actor: None,
            payload: Payload {
                fields: Some(vec![
                    PayloadField {
                        number: 1,
                        wire: 0,
                        value: Some(FieldValue(u128::MAX)),
                        value_hex: None,
                    },
                    PayloadField {
                        number: 2,
                        wire: 2,
                        value: None,
                        value_hex: Some("ab".to_string()),
                    },
                    PayloadField {
                        number: 3,
                        wire: 3,
                        value: None,
                        value_hex: None,
                    },
                ]),
            },
            raw_len: 21,
            status: STATUS_PARSED,
            decode_path: decode_path_for(STATUS_PARSED),
            layout_id: None,
            tail_len: None,
            tail_sha256: None,
            tail_bytes: None,
            frame_header_bytes: None,
            trailer_bytes: None,
            unmodeled_bytes: None,
            unmodeled_wire: None,
        };
        let line = serde_json::to_string(&event).expect("u128 必须可序列化");
        // u128 全量十进制（不经 Value 截断）。
        assert!(line.contains("\"value\":340282366920938463463374607431768211455"));
        assert!(line.contains("{\"number\":2,\"wire\":2,\"value_hex\":\"ab\"}"));
        // group 无值档：两个值键都不出现。
        assert!(line.contains("{\"number\":3,\"wire\":3}"));
        assert!(!line.contains(SESSION_FIELD_TAIL_BYTES));
        assert!(!line.contains(SESSION_FIELD_UNMODELED_WIRE));
        // 可选字段读回是「缺键」而非 null。
        let value: Value = serde_json::from_str(&line).expect("回读");
        assert!(value["tail_bytes"].as_null().is_some());
        assert!(value["payload"]["fields"][0].get("value_hex").is_none());
        assert_eq!(
            serde_json::to_string(&Payload { fields: None }).expect("空 payload"),
            "{}"
        );
    }
}
