//! 逐类型布局模板（E-07）的**只读消费**与四步解码（契约 ③④）。
//!
//! 移植来源：`tools/protocol/layout_templates.py`（**只读消费侧**）。职责边界与 Python 同口径：
//!
//! 1. 加载并**逐字段校验**模板表（`layouts/*.json`，一类型一文件；文件名须与内容一致）；
//! 2. `decode_payload` 四步解码：查表（无表 ⇒ `unmodeled`）→ 骨架逐位置校验（不符 ⇒ `no_match`）
//!    → 受限走查（复用 `wire_walk`，唯一实现）→ 尾块定界（`tail.mode == "fixed"` 断言失败 ⇒
//!    `no_match`）。**不做语义解释、不猜填充、不静默补默认值**（L1-019）。
//!
//! 不移植（属**探针侧 / Python 开发机工具**，按 R-2a 不进 `core/`）：`derive_skeleton` /
//! `derive_tail` / `build_template` / `merge_template` / `write_template` / `to_dict` ——
//! 模板表的**产出**归探针，本 crate 只消费（单产出方、单消费方，不产生第二份推导实现）。
//!
//! 与原版的两点差异（已在代码处注明）：
//! - 模板目录由**调用方显式给出**（`load_layouts(dir)`），不假设 `tools/protocol/layouts/` 的
//!   相对位置（那是 Python 开发机工具层路径，不得编码进纯逻辑层）；
//! - 校验失败抛 `LayoutTemplateError`（对应 Python `LayoutTemplateError`），不复用
//!   `ProtocolWireError`（后者是**会话数据提取**的调用方参数错误；模板非法属**契约/环境**错误，
//!   Python 侧亦归环境错误退出码 4）。
//!
//! 原字节归档纪律（ADR-043 §C.4）：①字节与解释分离——只归档 hex / 长度 / sha256；②
//! `unmodeled_wire` 为**独立通道**，只登记编号与 wire type、**绝不写入 `payload.fields`**。
//!
//! 合规：✅ 符合 L1-012（契约同名同义 / 字段追加兼容）、L1-016（唯一实现，不复制副本）、
//! L1-019（不猜语义、近似不静默）、L2-009/011（口径单一真相源）、L2-015（无 `unwrap` 裸奔）；
//! 12-factor-agents：F4（工具=结构化输出）、F12（无状态 reducer）。

use std::collections::HashMap;
use std::fmt;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};

use crate::direction::Direction;
use crate::error::ProtocolWireError;
use crate::wire_walk::{field_sequence, walk_proto, WalkResult, WireField, WireValue};

// ---- 契约常量（改则升 schema 版本并保证向后兼容，L1-012）----

/// 模板文件顶层 `schema` 值。
pub const TEMPLATE_SCHEMA: &str = "tgcp_layout_template/v1";
/// 模板表目录名（相对 Python 包；纯逻辑层只作展示口径，不参与路径推导）。
pub const LAYOUTS_DIRNAME: &str = "layouts";
/// 尾块定长模式。
pub const TAIL_MODE_FIXED: &str = "fixed";
/// 尾块变长模式。
pub const TAIL_MODE_VARIABLE: &str = "variable";

// status 取值来自 session.ndjson 契约（单一真相源，禁另造，L2-009/011）。本模块只产前三种；
// `not_applicable`（非 0x4013 帧不适用布局数据提取）属会话事件层，见 `session`。
/// 布局命中且尾块断言通过。
pub const STATUS_PARSED: &str = "parsed";
/// 无模板（该 `(direction, msg_type)` 未建模）⇒ 原样留字节。
pub const STATUS_UNMODELED: &str = "unmodeled";
/// 有模板但骨架不符 / 定长断言失败。
pub const STATUS_NO_MATCH: &str = "no_match";

// ---------------------------------------------------------------------------
// 错误类型（对应 Python `LayoutTemplateError`）
// ---------------------------------------------------------------------------

/// 模板 JSON 违反 schema 契约（不猜 / 不静默修正，L1-019）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LayoutTemplateError {
    /// 出错来源（文件名 / 调用方给定标识）；空串表示未指明。
    pub source: String,
    /// 违反的契约点（中文，与 Python 侧逐字同口径）。
    pub message: String,
}

impl LayoutTemplateError {
    /// 构造错误。
    pub fn new(source: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            source: source.into(),
            message: message.into(),
        }
    }
}

impl fmt::Display for LayoutTemplateError {
    /// 与 Python `_require` 同口径：`模板非法（{source}）：{message}`（source 为空时省略括号段）。
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        if self.source.is_empty() {
            write!(f, "模板非法：{}", self.message)
        } else {
            write!(f, "模板非法（{}）：{}", self.source, self.message)
        }
    }
}

impl std::error::Error for LayoutTemplateError {}

fn invalid(source: &str, message: impl Into<String>) -> LayoutTemplateError {
    LayoutTemplateError::new(source, message)
}

// ---------------------------------------------------------------------------
// 通用小工具（小写连续 hex = Python `bytes.hex()` 口径；本 crate 无既有实现）
// ---------------------------------------------------------------------------

/// 小写连续 hex 编码（与 Python `bytes.hex()` 同口径）。
///
/// 本 crate 另有 `be21::hex_spaced`（私有、带空格，供诊断），语义不同故不复用；
/// 会话事件的原字节归档字段（`*_hex`）一律走本实现，不另造（L2-009/011）。
pub fn hex_lower(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for byte in bytes {
        out.push(DIGITS[(byte >> 4) as usize] as char);
        out.push(DIGITS[(byte & 0x0f) as usize] as char);
    }
    out
}

/// `msg_type` 展示口径（对应 Python `layout_templates._hex`）：**大写** `0x0416`，无值 ⇒ `(无)`。
fn msg_type_hex(msg_type: Option<u16>) -> String {
    match msg_type {
        Some(value) => format!("0x{value:04X}"),
        None => "(无)".to_string(),
    }
}

/// 尾块指纹（与 Python `hashlib.sha256(tail).hexdigest()` 同口径）。
fn sha256_hex(bytes: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(bytes);
    let digest = hasher.finalize();
    hex_lower(digest.as_slice())
}

// ---------------------------------------------------------------------------
// 模板标识（小写，与 Python 同口径）
// ---------------------------------------------------------------------------

/// 模板标识：`{direction}_{msg_type:04x}`（**小写**，如 `s2c_0416`）。
pub fn layout_id_for(direction: Direction, msg_type: u16) -> String {
    format!("{}_{:04x}", direction.code(), msg_type)
}

/// 模板文件名：`{layout_id}.json`。
pub fn template_filename(direction: Direction, msg_type: u16) -> String {
    format!("{}.json", layout_id_for(direction, msg_type))
}

// ---------------------------------------------------------------------------
// 模板对象 / 校验 / 加载
// ---------------------------------------------------------------------------

/// 单个 `(direction, msg_type)` 的布局模板（不可变；`evidence` 为随表落盘的统计证据）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LayoutTemplate {
    /// 方向（只允许 `s2c` / `c2s`）。
    pub direction: Direction,
    /// TGCP internal header `T[2:4]` BE u16（结构判别量，非语义）。
    pub msg_type: u16,
    /// 零阈值骨架（逐位置 100% 覆盖的最长连续前缀）：`(field_no, wire)`。
    pub skeleton: Vec<(u32, u8)>,
    /// 尾块模式：`fixed` / `variable`。
    pub tail_mode: &'static str,
    /// 尾块定长长度（仅 `tail_mode == "fixed"` 时非空）。
    pub tail_fixed_len: Option<u32>,
    /// 随表落盘的统计证据（`sessions` / `pos_100pct`；只读透传，不参与解码）。
    pub evidence: serde_json::Map<String, Value>,
    /// 来源标识（文件名）；空串表示未指明。
    pub source: String,
}

impl LayoutTemplate {
    /// 模板标识（小写）。
    pub fn layout_id(&self) -> String {
        layout_id_for(self.direction, self.msg_type)
    }

    /// 骨架位置数。
    pub fn skeleton_positions(&self) -> usize {
        self.skeleton.len()
    }

    /// 尾块是否为定长模式。
    pub fn tail_is_fixed(&self) -> bool {
        self.tail_mode == TAIL_MODE_FIXED
    }
}

/// 解析并校验模板 JSON 文本（`source` 仅用于错误定位 / 文件名一致性判定）。
///
/// 与 Python `load_template_file` 的解析段同口径：JSON 语法错误 ⇒ `JSON 解析失败 {err}`。
pub fn parse_template_json(text: &str, source: &str) -> Result<LayoutTemplate, LayoutTemplateError> {
    let data: Value =
        serde_json::from_str(text).map_err(|err| invalid(source, format!("JSON 解析失败 {err}")))?;
    validate_template_data(&data, source)
}

/// 逐字段校验模板 JSON（违反即抛 `LayoutTemplateError`，不静默补默认值，L1-019）。
///
/// 校验链与 Python `validate_template_data` 一一对应：顶层对象 → `schema` → `direction`
/// （仅 `s2c` / `c2s`）→ `msg_type`（0..=65535 整数）→ `skeleton`（逐项 `[field_no, wire]`，
/// `field_no >= 1`、`wire 0..=5`）→ `skeleton_positions == len(skeleton)` → `tail.mode` /
/// `tail.fixed_len` 一致性 → `evidence.sessions`（非空键 → 非负整数）→
/// `evidence.pos_100pct == len(skeleton)`。
///
/// 注：`field_no` 上游上限由 `wire_walk::PROTOBUF_MAX_FIELD_NO` 保证，本层只校验 `>= 1`
/// （与 Python 同口径），但受 `u32` 承载约束须 `<= u32::MAX`。
pub fn validate_template_data(
    data: &Value,
    source: &str,
) -> Result<LayoutTemplate, LayoutTemplateError> {
    let object = data
        .as_object()
        .ok_or_else(|| invalid(source, "顶层须为 JSON 对象"))?;

    let schema = object.get("schema").and_then(Value::as_str);
    if schema != Some(TEMPLATE_SCHEMA) {
        return Err(invalid(
            source,
            format!("schema 须为 '{TEMPLATE_SCHEMA}'"),
        ));
    }

    let direction = object
        .get("direction")
        .and_then(Value::as_str)
        .and_then(Direction::from_code)
        .filter(|direction| matches!(direction, Direction::S2c | Direction::C2s))
        .ok_or_else(|| invalid(source, "direction 须为 s2c / c2s"))?;

    let msg_type = object
        .get("msg_type")
        .and_then(Value::as_u64)
        .filter(|value| *value <= u64::from(u16::MAX))
        .ok_or_else(|| invalid(source, "msg_type 须为 0..65535 整数"))? as u16;

    let raw_skeleton = object
        .get("skeleton")
        .and_then(Value::as_array)
        .ok_or_else(|| invalid(source, "skeleton 须为数组"))?;
    let mut skeleton: Vec<(u32, u8)> = Vec::with_capacity(raw_skeleton.len());
    for (index, item) in raw_skeleton.iter().enumerate() {
        let pair = item
            .as_array()
            .filter(|pair| pair.len() == 2)
            .ok_or_else(|| invalid(source, format!("skeleton[{index}] 须为 [field_no, wire]")))?;
        let field_no = pair[0]
            .as_u64()
            .filter(|value| *value >= 1 && *value <= u64::from(u32::MAX))
            .ok_or_else(|| invalid(source, format!("skeleton[{index}] field_no 须为 ≥1 整数")))?;
        let wire = pair[1]
            .as_u64()
            .filter(|value| *value <= 5)
            .ok_or_else(|| invalid(source, format!("skeleton[{index}] wire 须为 0..5 整数")))?;
        skeleton.push((field_no as u32, wire as u8));
    }
    if object.get("skeleton_positions").and_then(Value::as_u64) != Some(skeleton.len() as u64) {
        return Err(invalid(
            source,
            format!("skeleton_positions 须等于 len(skeleton)={}", skeleton.len()),
        ));
    }

    let tail = object
        .get("tail")
        .and_then(Value::as_object)
        .ok_or_else(|| invalid(source, "tail 须为对象"))?;
    let tail_mode = match tail.get("mode").and_then(Value::as_str) {
        Some(TAIL_MODE_FIXED) => TAIL_MODE_FIXED,
        Some(TAIL_MODE_VARIABLE) => TAIL_MODE_VARIABLE,
        _ => return Err(invalid(source, "tail.mode 须为 fixed / variable")),
    };
    let tail_fixed_len = if tail_mode == TAIL_MODE_FIXED {
        let fixed_len = tail
            .get("fixed_len")
            .and_then(Value::as_u64)
            .filter(|value| *value <= u64::from(u32::MAX))
            .ok_or_else(|| {
                invalid(source, "tail.mode=fixed 须带非负整数 fixed_len")
            })?;
        Some(fixed_len as u32)
    } else {
        // 变长模式不得带 `fixed_len`（`null` 视为未带，与 Python `tail.get(...) is None` 同口径）。
        if matches!(tail.get("fixed_len"), Some(value) if !value.is_null()) {
            return Err(invalid(source, "tail.mode=variable 不得带 fixed_len"));
        }
        None
    };

    let evidence = object
        .get("evidence")
        .and_then(Value::as_object)
        .ok_or_else(|| invalid(source, "evidence 须为对象"))?;
    let sessions = evidence
        .get("sessions")
        .and_then(Value::as_object)
        .ok_or_else(|| invalid(source, "evidence.sessions 须为对象"))?;
    for (name, count) in sessions {
        if name.is_empty() {
            return Err(invalid(source, "evidence.sessions 键须为非空字符串"));
        }
        if count.as_u64().is_none() {
            return Err(invalid(
                source,
                format!("evidence.sessions[{name}] 须为非负整数"),
            ));
        }
    }
    if evidence.get("pos_100pct").and_then(Value::as_u64) != Some(skeleton.len() as u64) {
        return Err(invalid(
            source,
            format!("evidence.pos_100pct 须等于骨架长度 {}", skeleton.len()),
        ));
    }

    Ok(LayoutTemplate {
        direction,
        msg_type,
        skeleton,
        tail_mode,
        tail_fixed_len,
        evidence: evidence.clone(),
        source: source.to_string(),
    })
}

fn file_name_of(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_default()
}

/// 从单文件加载并校验模板（文件名须与内容一致：防张冠李戴）。
pub fn load_template_file(path: &Path) -> Result<LayoutTemplate, LayoutTemplateError> {
    let name = file_name_of(path);
    let text = std::fs::read_to_string(path)
        .map_err(|err| invalid(&name, format!("读取失败 {err}")))?;
    let template = parse_template_json(&text, &name)?;
    let expected = template_filename(template.direction, template.msg_type);
    if name != expected {
        return Err(invalid(&name, format!("文件名与内容不符，应为 {expected}")));
    }
    Ok(template)
}

/// 模板查表（键 `(direction, msg_type)`）；只读、不可变。
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct LayoutTable {
    templates: HashMap<(Direction, u16), LayoutTemplate>,
}

impl LayoutTable {
    /// 查表（`msg_type` 为 `None` ⇒ `None`，与 Python 同口径）。
    pub fn get(&self, direction: Direction, msg_type: Option<u16>) -> Option<&LayoutTemplate> {
        let msg_type = msg_type?;
        self.templates.get(&(direction, msg_type))
    }

    /// 模板条数。
    pub fn len(&self) -> usize {
        self.templates.len()
    }

    /// 是否为空表（目录不存在 ⇒ 空表 ⇒ 全部 `unmodeled`）。
    pub fn is_empty(&self) -> bool {
        self.templates.is_empty()
    }

    /// 全部模板标识（升序）。
    pub fn ids(&self) -> Vec<String> {
        let mut ids: Vec<String> = self
            .templates
            .values()
            .map(LayoutTemplate::layout_id)
            .collect();
        ids.sort();
        ids
    }
}

/// 加载模板目录下全部 `*.json`（一类型一文件）。目录不存在 ⇒ **空表**（= 全部 `unmodeled`）。
///
/// 与原版差异：目录**必须显式给出**——纯逻辑层不得推导 Python 开发机工具层的路径
/// （`tools/protocol/layouts/`，R-2a）；调用方（各端 / 工具层）负责定位模板表。
pub fn load_layouts(directory: &Path) -> Result<LayoutTable, LayoutTemplateError> {
    let mut templates: HashMap<(Direction, u16), LayoutTemplate> = HashMap::new();
    if !directory.is_dir() {
        return Ok(LayoutTable { templates });
    }

    let entries = std::fs::read_dir(directory).map_err(|err| {
        invalid(
            &directory.display().to_string(),
            format!("目录读取失败 {err}"),
        )
    })?;
    let mut paths: Vec<PathBuf> = Vec::new();
    for entry in entries {
        let entry = entry.map_err(|err| {
            invalid(
                &directory.display().to_string(),
                format!("目录读取失败 {err}"),
            )
        })?;
        let path = entry.path();
        if path.extension().and_then(|extension| extension.to_str()) == Some("json") {
            paths.push(path);
        }
    }
    paths.sort();

    for path in paths {
        let template = load_template_file(&path)?;
        let key = (template.direction, template.msg_type);
        if let Some(existing) = templates.get(&key) {
            let name = file_name_of(&path);
            return Err(invalid(
                &name,
                format!(
                    "模板重复：{name} 与 {} 同为 {}",
                    existing.source,
                    template.layout_id()
                ),
            ));
        }
        templates.insert(key, template);
    }
    Ok(LayoutTable { templates })
}

// ---------------------------------------------------------------------------
// 契约 ③④：四步解码消费
// ---------------------------------------------------------------------------

/// L2 独立通道结构事实的字段序列项（**只登记编号与 wire type，不登记任何值**）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WireSequenceItem {
    /// protobuf 字段编号。
    pub number: u32,
    /// protobuf wire type（0..=5）。
    pub wire: u8,
}

/// L2 独立通道结构事实（`unmodeled_wire`；字段名即契约键，禁止改写成 `payload.fields` 形态）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct UnmodeledWireFacts {
    /// 走查停点（相对 payload 起始的偏移）。
    pub walk_stop: usize,
    /// 字段骨架序列（编号 + wire type）。
    pub wire_sequence: Vec<WireSequenceItem>,
    /// 机械原因（走查停点原因或骨架 / 定长断言失败原因）。
    pub reason: String,
}

fn unmodeled_wire_facts(walk: &WalkResult, reason: &str) -> UnmodeledWireFacts {
    UnmodeledWireFacts {
        walk_stop: walk.stop,
        wire_sequence: field_sequence(&walk.fields)
            .into_iter()
            .map(|(number, wire)| WireSequenceItem { number, wire })
            .collect(),
        reason: reason.to_string(),
    }
}

/// 单帧 payload 的布局解码结果（字段口径对齐契约 ④⑤）。
///
/// `values` 与 `fields` **同长同序**（零解释原值，见 `wire_walk` 模块说明）：仅供上层（会话事件
/// `payload`）如实上报，本层不赋含义（L1-019）；`unmodeled` 分支两者均为空。
///
/// `status → decode_path` 映射（`parsed → wire` / `unmodeled` / `no_match → failed` /
/// `not_applicable → not_applicable`）属 **session.ndjson 事件契约**，由 `session` 层持有
/// **单一映射**（本层只产 `status`，不复制映射表，L2-009/011）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct LayoutDecode {
    /// 三态之一定长：`parsed` / `unmodeled` / `no_match`。
    pub status: &'static str,
    /// 命中模板标识（`unmodeled` 为 `None`；`no_match` 亦有值）。
    pub layout_id: Option<String>,
    /// 走查到的字段（`unmodeled` 分支为空）。
    pub fields: Vec<WireField>,
    /// 与 `fields` 同长同序的零解释原值。
    pub values: Vec<WireValue>,
    /// 走查停点（`unmodeled` 分支为 `None`）。
    pub stop: Option<usize>,
    /// 尾块长度（仅命中分支有值）。
    pub tail_len: Option<usize>,
    /// 尾块 sha256（小写 hex；仅命中分支有值）。
    pub tail_sha256: Option<String>,
    /// 尾块原字节（L1 档 `--keep-tail-bytes` 开启且命中时才有值）。
    pub tail_bytes: Option<Vec<u8>>,
    /// 机械原因（走查停点原因 / 骨架不符 / 定长断言失败 / 无模板）。
    pub reason: String,
    /// L1 档：`unmodeled` / `no_match` 的 proto 区整段未解释原字节。
    pub unmodeled_bytes: Option<Vec<u8>>,
    /// L2 档独立通道：结构事实（**默认关**，绝不并入 `payload.fields`）。
    pub unmodeled_wire: Option<UnmodeledWireFacts>,
}

impl LayoutDecode {
    /// 是否命中模板（`status == parsed`）。
    pub fn matched(&self) -> bool {
        self.status == STATUS_PARSED
    }
}

/// 契约 ③ 四步解码：查表 → 骨架校验 → 受限走查 → 尾块定界（不猜 / 不降级）。
///
/// - `payload` = TGCP header 之后的原文（含 trailer）；
/// - `proto_end` = payload 内 proto 区末端（E-06 口径 `len(plaintext) - header_len - 6`，
///   仅在 trailer 命中时采信，否则 = `len(payload)`）；
/// - `keep_tail_bytes` 控制 L1 字节归档（`tail_bytes` + `unmodeled_bytes`）；
/// - `keep_unmodeled_wire` 控制 L2 独立通道（结构事实，默认关）。
///
/// 与原版差异：`walk_proto` 的区间越界在 Python 侧抛 `IndexError`、本层**显式上抛**
/// `ProtocolWireError::WalkRangeOutOfBounds`（宿主在构造 `proto_end` 前须自判
/// `payload.len() >= TRAILER_TAIL_LEN`，见 `crypto::TRAILER_TAIL_LEN`）。
pub fn decode_payload(
    payload: &[u8],
    proto_end: usize,
    template: Option<&LayoutTemplate>,
    direction: Direction,
    msg_type: Option<u16>,
    keep_tail_bytes: bool,
    keep_unmodeled_wire: bool,
) -> Result<LayoutDecode, ProtocolWireError> {
    // Python `payload[:proto_end]` 对越界末端按截断处理（不抛）；此处同口径，避免 panic。
    let proto_slice_end = proto_end.min(payload.len());

    let Some(template) = template else {
        let reason = format!(
            "无模板（direction={}, msg_type={}）⇒ 原样留字节",
            direction.code(),
            msg_type_hex(msg_type)
        );
        // L2 结构事实：无模板时另做一次通用走查**仅登记骨架**（不赋语义、不替代解码，ADR-043 §C.4）
        let walk = if keep_unmodeled_wire {
            Some(walk_proto(payload, 0, proto_end)?)
        } else {
            None
        };
        return Ok(LayoutDecode {
            status: STATUS_UNMODELED,
            layout_id: None,
            fields: Vec::new(),
            values: Vec::new(),
            stop: None,
            tail_len: None,
            tail_sha256: None,
            tail_bytes: None,
            reason: reason.clone(),
            unmodeled_bytes: keep_tail_bytes.then(|| payload[..proto_slice_end].to_vec()),
            unmodeled_wire: walk.as_ref().map(|walk| unmodeled_wire_facts(walk, &reason)),
        });
    };

    let mut walk = walk_proto(payload, 0, proto_end)?;
    let sequence = field_sequence(&walk.fields);
    for (index, expected) in template.skeleton.iter().enumerate() {
        let actual = sequence.get(index);
        if actual != Some(expected) {
            let actual_text = match actual {
                Some((field_no, wire)) => format!("({field_no},{wire})"),
                None => "(缺)".to_string(),
            };
            let reason = format!(
                "骨架不符：位置{} 期望({},{}) 实得{actual_text}",
                index + 1,
                expected.0,
                expected.1
            );
            // `walk` 的字段/值随后被移入结果，故先取结构事实（L2 通道）
            let unmodeled_wire = keep_unmodeled_wire.then(|| unmodeled_wire_facts(&walk, &reason));
            return Ok(LayoutDecode {
                status: STATUS_NO_MATCH,
                layout_id: Some(template.layout_id()),
                fields: walk.fields,
                values: walk.values,
                stop: Some(walk.stop),
                tail_len: None,
                tail_sha256: None,
                tail_bytes: None,
                reason: reason.clone(),
                // no_match 亦无「已解释语义」⇒ 整段计入未解释原字节（同 unmodeled 口径，ADR-043 §C.4）
                unmodeled_bytes: keep_tail_bytes.then(|| payload[..proto_slice_end].to_vec()),
                unmodeled_wire,
            });
        }
    }

    let stop = walk.stop;
    let tail = &payload[stop..proto_end];
    let tail_len = tail.len();
    let tail_sha256 = sha256_hex(tail);
    let mut status = STATUS_PARSED;
    // 取走 reason（`walk` 随后并入结果），避免无谓 clone（L1-015）。
    let mut reason = std::mem::take(&mut walk.reason);
    let expected_fixed_len = if template.tail_is_fixed() {
        template.tail_fixed_len
    } else {
        None
    };
    if let Some(expected) = expected_fixed_len {
        if tail_len as u64 != u64::from(expected) {
            status = STATUS_NO_MATCH;
            reason = format!("定长断言失败：期望 {expected} 实得 {tail_len}");
        }
    }
    // `walk` 的字段/值随后被移入结果，故先取结构事实（L2 通道）
    let unmodeled_wire = (keep_unmodeled_wire && status == STATUS_NO_MATCH)
        .then(|| unmodeled_wire_facts(&walk, &reason));
    Ok(LayoutDecode {
        status,
        layout_id: Some(template.layout_id()),
        fields: walk.fields,
        values: walk.values,
        stop: Some(stop),
        tail_len: Some(tail_len),
        tail_sha256: Some(tail_sha256),
        tail_bytes: keep_tail_bytes.then(|| tail.to_vec()),
        reason: reason.clone(),
        unmodeled_bytes: (keep_tail_bytes && status == STATUS_NO_MATCH)
            .then(|| payload[..proto_slice_end].to_vec()),
        unmodeled_wire,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 合法样例（`s2c` / `msg_type = 0x0416`，骨架两位、尾块定长 0）。
    const SAMPLE: &str = r#"{
  "schema": "tgcp_layout_template/v1",
  "direction": "s2c",
  "msg_type": 1046,
  "skeleton": [[1, 0], [2, 2]],
  "skeleton_positions": 2,
  "tail": {"mode": "fixed", "fixed_len": 0},
  "evidence": {"sessions": {"s1": 3}, "pos_100pct": 2}
}"#;

    /// 命中骨架的 payload：field1 varint 0 + field2 LEN(1) 0xAA，长度 5。
    const HIT_PAYLOAD: &[u8] = &[0x08, 0x00, 0x12, 0x01, 0xAA];

    fn sample() -> LayoutTemplate {
        parse_template_json(SAMPLE, "s2c_0416.json").expect("样例模板须合法")
    }

    #[test]
    fn layout_id_is_lowercase_and_filename_matches() {
        assert_eq!(layout_id_for(Direction::S2c, 0x0416), "s2c_0416");
        assert_eq!(layout_id_for(Direction::C2s, 0x0690), "c2s_0690");
        assert_eq!(template_filename(Direction::S2c, 0x0416), "s2c_0416.json");
        assert_eq!(sample().layout_id(), "s2c_0416");
    }

    #[test]
    fn validate_accepts_sample_template() {
        let template = sample();
        assert_eq!(template.direction, Direction::S2c);
        assert_eq!(template.msg_type, 1046);
        assert_eq!(template.skeleton, vec![(1, 0), (2, 2)]);
        assert_eq!(template.skeleton_positions(), 2);
        assert!(template.tail_is_fixed());
        assert_eq!(template.tail_fixed_len, Some(0));
        assert_eq!(template.source, "s2c_0416.json");
    }

    #[test]
    fn validate_rejects_violations_with_python_parity_messages() {
        let cases: Vec<(String, &str)> = vec![
            (
                SAMPLE.replace("tgcp_layout_template/v1", "tgcp_layout_template/v2"),
                "schema 须为 'tgcp_layout_template/v1'",
            ),
            (
                SAMPLE.replace("\"direction\": \"s2c\"", "\"direction\": \"unknown\""),
                "direction 须为 s2c / c2s",
            ),
            (
                SAMPLE.replace("\"msg_type\": 1046", "\"msg_type\": 65536"),
                "msg_type 须为 0..65535 整数",
            ),
            (
                SAMPLE.replace("\"msg_type\": 1046", "\"msg_type\": true"),
                "msg_type 须为 0..65535 整数",
            ),
            (
                SAMPLE.replace("\"skeleton\": [[1, 0], [2, 2]]", "\"skeleton\": {}"),
                "skeleton 须为数组",
            ),
            (
                SAMPLE.replace("[1, 0], [2, 2]", "[1, 0, 9], [2, 2]"),
                "skeleton[0] 须为 [field_no, wire]",
            ),
            (
                SAMPLE.replace("[[1, 0], [2, 2]]", "[[0, 0], [2, 2]]"),
                "skeleton[0] field_no 须为 ≥1 整数",
            ),
            (
                SAMPLE.replace("[[1, 0], [2, 2]]", "[[1, 0], [2, 6]]"),
                "skeleton[1] wire 须为 0..5 整数",
            ),
            (
                SAMPLE.replace("\"skeleton_positions\": 2", "\"skeleton_positions\": 3"),
                "skeleton_positions 须等于 len(skeleton)=2",
            ),
            (
                SAMPLE.replace("\"mode\": \"fixed\"", "\"mode\": \"bogus\""),
                "tail.mode 须为 fixed / variable",
            ),
            (
                SAMPLE.replace("\"mode\": \"fixed\", \"fixed_len\": 0", "\"mode\": \"fixed\""),
                "tail.mode=fixed 须带非负整数 fixed_len",
            ),
            (
                SAMPLE.replace(
                    "\"mode\": \"fixed\", \"fixed_len\": 0",
                    "\"mode\": \"variable\", \"fixed_len\": 0",
                ),
                "tail.mode=variable 不得带 fixed_len",
            ),
            (
                SAMPLE.replace("{\"s1\": 3}", "{\"s1\": \"3\"}"),
                "evidence.sessions[s1] 须为非负整数",
            ),
            (
                SAMPLE.replace("\"pos_100pct\": 2", "\"pos_100pct\": 1"),
                "evidence.pos_100pct 须等于骨架长度 2",
            ),
        ];
        for (text, expected) in cases {
            let error = parse_template_json(&text, "s2c_0416.json")
                .expect_err(&format!("应被拒绝：{expected}"));
            assert_eq!(error.message, expected);
            assert_eq!(
                error.to_string(),
                format!("模板非法（s2c_0416.json）：{expected}")
            );
        }
    }

    #[test]
    fn validate_allows_variable_tail_without_fixed_len() {
        let text = SAMPLE.replace(
            "\"mode\": \"fixed\", \"fixed_len\": 0",
            "\"mode\": \"variable\"",
        );
        let template = parse_template_json(&text, "s2c_0416.json").expect("变长模式合法");
        assert!(!template.tail_is_fixed());
        assert_eq!(template.tail_fixed_len, None);
    }

    #[test]
    fn parse_reports_json_syntax_error_with_source() {
        let error = parse_template_json("{ not json", "c2s_0690.json").expect_err("须报语法错误");
        assert!(error.message.starts_with("JSON 解析失败 "));
        assert_eq!(error.source, "c2s_0690.json");
    }

    #[test]
    fn load_layouts_missing_directory_is_empty_table() {
        let missing = std::env::temp_dir().join("protocol_wire_no_such_layouts_dir");
        let table = load_layouts(&missing).expect("目录不存在须返回空表");
        assert!(table.is_empty());
        assert_eq!(table.get(Direction::S2c, Some(1046)), None);
        assert_eq!(table.get(Direction::S2c, None), None);
    }

    #[test]
    fn load_layouts_reads_files_and_checks_file_name() {
        let root = std::env::temp_dir().join(format!(
            "protocol_wire_layouts_{}_{:?}",
            std::process::id(),
            std::thread::current().id()
        ));
        std::fs::create_dir_all(&root).expect("建临时目录");
        std::fs::write(root.join("s2c_0416.json"), SAMPLE).expect("写模板");

        let table = load_layouts(&root).expect("加载须成功");
        assert_eq!(table.len(), 1);
        assert_eq!(table.ids(), vec!["s2c_0416".to_string()]);
        let template = table.get(Direction::S2c, Some(1046)).expect("查表命中");
        assert_eq!(template.skeleton, vec![(1, 0), (2, 2)]);
        assert_eq!(table.get(Direction::C2s, Some(1046)), None);

        // 文件名与内容不符（方向 / msg_type 不匹配）⇒ 拒绝，防张冠李戴。
        std::fs::write(root.join("s2c_0417.json"), SAMPLE).expect("写错名模板");
        let error = load_layouts(&root).expect_err("文件名不符须拒绝");
        assert_eq!(error.message, "文件名与内容不符，应为 s2c_0416.json");

        std::fs::remove_dir_all(&root).ok();
    }

    #[test]
    fn decode_no_template_is_unmodeled_and_keeps_bytes() {
        let decode = decode_payload(
            HIT_PAYLOAD,
            HIT_PAYLOAD.len(),
            None,
            Direction::S2c,
            Some(0x0416),
            true,
            false,
        )
        .expect("无模板不报错");
        assert_eq!(decode.status, STATUS_UNMODELED);
        assert_eq!(decode.layout_id, None);
        assert!(decode.fields.is_empty());
        assert_eq!(decode.stop, None);
        assert_eq!(
            decode.reason,
            "无模板（direction=s2c, msg_type=0x0416）⇒ 原样留字节"
        );
        assert_eq!(decode.unmodeled_bytes.as_deref(), Some(HIT_PAYLOAD));
        assert_eq!(decode.unmodeled_wire, None, "L2 默认关");
    }

    #[test]
    fn decode_no_template_hex_is_uppercase_and_missing_type_is_placeholder() {
        let decode =
            decode_payload(HIT_PAYLOAD, 5, None, Direction::C2s, None, false, false).unwrap();
        assert_eq!(decode.reason, "无模板（direction=c2s, msg_type=(无)）⇒ 原样留字节");
        assert_eq!(decode.unmodeled_bytes, None, "L1 关时不归档原字节");
    }

    #[test]
    fn decode_unmodeled_wire_guard_is_walk_presence() {
        let decode =
            decode_payload(HIT_PAYLOAD, 5, None, Direction::S2c, Some(0x0416), false, true).unwrap();
        let facts = decode.unmodeled_wire.expect("L2 开启须有结构事实");
        assert_eq!(facts.walk_stop, 5);
        assert_eq!(
            facts.wire_sequence,
            vec![
                WireSequenceItem { number: 1, wire: 0 },
                WireSequenceItem { number: 2, wire: 2 },
            ]
        );
        assert_eq!(facts.reason, decode.reason);
    }

    #[test]
    fn decode_skeleton_mismatch_is_no_match_with_walk_results() {
        // field2 用 varint（wire 0）而模板期望 LEN（wire 2）。
        let payload: &[u8] = &[0x08, 0x00, 0x10, 0x01];
        let template = sample();
        let decode = decode_payload(
            payload,
            payload.len(),
            Some(&template),
            Direction::S2c,
            Some(0x0416),
            true,
            true,
        )
        .unwrap();
        assert_eq!(decode.status, STATUS_NO_MATCH);
        assert_eq!(decode.layout_id.as_deref(), Some("s2c_0416"));
        assert_eq!(decode.reason, "骨架不符：位置2 期望(2,2) 实得(2,0)");
        assert_eq!(decode.stop, Some(4));
        assert_eq!(decode.tail_len, None);
        assert_eq!(decode.tail_sha256, None);
        assert_eq!(decode.unmodeled_bytes.as_deref(), Some(payload));
        let facts = decode.unmodeled_wire.expect("no_match + L2 开启须有结构事实");
        assert_eq!(facts.reason, decode.reason);
        assert_eq!(facts.wire_sequence.len(), 2);
    }

    #[test]
    fn decode_skeleton_mismatch_reports_missing_position() {
        let payload: &[u8] = &[0x08, 0x00];
        let template = sample();
        let decode = decode_payload(
            payload,
            payload.len(),
            Some(&template),
            Direction::S2c,
            Some(0x0416),
            false,
            false,
        )
        .unwrap();
        assert_eq!(decode.status, STATUS_NO_MATCH);
        assert_eq!(decode.reason, "骨架不符：位置2 期望(2,2) 实得(缺)");
        assert_eq!(decode.unmodeled_wire, None, "L2 关时不产结构事实");
    }

    #[test]
    fn decode_parsed_reports_tail_sha256_and_no_unmodeled_channel() {
        let template = sample();
        let decode = decode_payload(
            HIT_PAYLOAD,
            HIT_PAYLOAD.len(),
            Some(&template),
            Direction::S2c,
            Some(0x0416),
            true,
            true,
        )
        .unwrap();
        assert_eq!(decode.status, STATUS_PARSED);
        assert!(decode.matched());
        assert_eq!(decode.stop, Some(5));
        assert_eq!(decode.tail_len, Some(0));
        assert_eq!(decode.tail_bytes.as_deref(), Some(&[][..]));
        assert_eq!(
            decode.tail_sha256.as_deref(),
            Some("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855"),
            "空尾块 sha256 与 Python hashlib 同口径"
        );
        assert_eq!(
            decode.reason, "exact-end",
            "命中时 reason 取走查停点原因"
        );
        assert_eq!(decode.unmodeled_bytes, None);
        assert_eq!(decode.unmodeled_wire, None, "命中分支不产结构事实（守卫含 status）");
    }

    #[test]
    fn decode_fixed_tail_assertion_failure_is_no_match_with_tail_facts() {
        // 模板要求定长 2，实际尾块 0 ⇒ 断言失败，但尾块长度 / 指纹已如实算出。
        let template = {
            let text = SAMPLE.replace("\"fixed_len\": 0", "\"fixed_len\": 2");
            parse_template_json(&text, "s2c_0416.json").unwrap()
        };
        let decode = decode_payload(
            HIT_PAYLOAD,
            HIT_PAYLOAD.len(),
            Some(&template),
            Direction::S2c,
            Some(0x0416),
            true,
            true,
        )
        .unwrap();
        assert_eq!(decode.status, STATUS_NO_MATCH);
        assert_eq!(decode.reason, "定长断言失败：期望 2 实得 0");
        assert_eq!(decode.tail_len, Some(0));
        assert_eq!(decode.tail_sha256.as_deref().map(str::len), Some(64));
        assert_eq!(decode.unmodeled_bytes.as_deref(), Some(HIT_PAYLOAD));
        let facts = decode.unmodeled_wire.expect("定长失败亦属 no_match");
        assert_eq!(facts.reason, "定长断言失败：期望 2 实得 0");
    }

    #[test]
    fn decode_propagates_walk_range_error() {
        let template = sample();
        let error = decode_payload(
            HIT_PAYLOAD,
            HIT_PAYLOAD.len() + 1,
            Some(&template),
            Direction::S2c,
            Some(0x0416),
            false,
            false,
        )
        .expect_err("proto_end 越界须上抛");
        assert_eq!(
            error,
            ProtocolWireError::WalkRangeOutOfBounds {
                start: 0,
                end: HIT_PAYLOAD.len() + 1,
                len: HIT_PAYLOAD.len(),
            }
        );
    }

    #[test]
    fn hex_lower_matches_python_bytes_hex() {
        assert_eq!(hex_lower(&[0x00, 0x0f, 0xa5, 0xff]), "000fa5ff");
        assert_eq!(hex_lower(&[]), "");
    }
}
