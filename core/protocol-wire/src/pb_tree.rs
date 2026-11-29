//! 通用 protobuf 字段树（**调试视图专用**，ADR-213）。
//!
//! ---------------------------------------------------------------------------
//! 职责边界（只呈现，不解释）
//! ---------------------------------------------------------------------------
//!
//! 消费方只有「协议开发者视图」窗（`desktop/src-tauri/src/protocol_dev.rs`）：
//! 把一帧 proto 区的**字段边界**展开成可折叠树，供人肉眼走查。三条硬纪律：
//!
//! 1. **不参与任何解析决策**——本模块的返回值不回写缓存、不产事件、不被 `pipeline` 读；
//!    它只回答「这串字节按 protobuf wire 规则能切出哪些字段」，**不回答字段语义**。
//! 2. **复用 `wire_walk` 唯一实现**（L1-016）：切字段一律经 [`walk_proto`]，本模块不重写
//!    varint / 长度前缀 / group 配平逻辑。
//! 3. **启发式必须自证**（L1-019）：length-delimited 值究竟是「嵌套子消息」「文本」还是
//!    「二进制」，是按可打印性 + 走查是否恰好收尾**推断**出来的，故嵌套节点一律带
//!    `heuristic: true`；UI 必须标注「推断」，不得当契约语义呈现。
//!
//! 停点 / 预算一律如实上报：`ok=false` 附机械原因（与 `wire_walk` 同字符串），
//! `truncated=true` 表示节点预算耗尽（**不是**解析失败）。
//!
//! 合规：✅ 符合 L1-019（近似显式标注不静默）、L1-001/L1-002（纯逻辑层零平台依赖）、
//! L2-011（不复制 wire 走查）、L2-015（无 `unwrap` 裸奔）。

use serde_json::{json, Map, Value};

use crate::wire_walk::{walk_proto, WireValue};

/// 默认最大嵌套深度（子消息递归层数；超出即停止下钻，字节以 hex 呈现）。
pub const DEFAULT_MAX_DEPTH: usize = 8;
/// 默认节点预算（一条帧展开的字段总数上限；超出置 `truncated`）。
///
/// 取值依据：实测最大常规帧 `0x1316` ≈ 13KB，展开后字段量级在千级；4000 足以覆盖整帧，
/// 同时保证单次命令返回体积可控（点击才计算，不随采集热路径增长）。
pub const DEFAULT_MAX_NODES: usize = 4000;
/// 文本呈现上限（字符）：超长文本截断并标注 `textTruncated`（防一条横幅原文撑爆返回体）。
pub const MAX_TEXT_CHARS: usize = 320;
/// 二进制呈现上限（字节）：hex 只展示前缀，其余仅给总长。
pub const MAX_HEX_BYTES: usize = 96;

/// 展开一帧字节（`[0, data.len())`）。
pub fn dump(data: &[u8]) -> Value {
    dump_limited(data, DEFAULT_MAX_DEPTH, DEFAULT_MAX_NODES)
}

/// 带深度/节点预算的展开（ADR-323：流内浅层展开用 `max_depth=2 / max_nodes≈80`，
/// 帧页完整对照用默认上限）。两个上限都至少为 1，防调用方传 0 得到空树。
pub fn dump_limited(data: &[u8], max_depth: usize, max_nodes: usize) -> Value {
    dump_range_limited(data, 0, data.len(), max_depth, max_nodes)
}

/// 展开 `[start, end)` 区间（默认上限；保留给既有测试/调用方）。
pub fn dump_range(data: &[u8], start: usize, end: usize) -> Value {
    dump_range_limited(data, start, end, DEFAULT_MAX_DEPTH, DEFAULT_MAX_NODES)
}

/// 展开 `[start, end)` 区间（显式预算）。
///
/// 参数越界不 panic：`start > end` 或 `end > data.len()` 一律通过 `error` 字段如实报错
/// （本函数只服务调试视图，不定义错误类型——调用方无分支处理需求）。
pub fn dump_range_limited(
    data: &[u8],
    start: usize,
    end: usize,
    max_depth: usize,
    max_nodes: usize,
) -> Value {
    if start > end || end > data.len() {
        return json!({
            "ok": false,
            "error": format!("区间越界: start={start} end={end} len={}", data.len()),
            "fields": [],
        });
    }
    let mut b = Builder {
        max_depth: max_depth.max(1),
        max_nodes: max_nodes.max(1),
        nodes: 0,
        truncated: false,
    };
    // 顶层 base = 0：`walk_proto(data, start, end)` 返回的 tag_pos 已相对 `data`（绝对）。
    let body = b.walk(data, start, end, 0, 0);
    let mut out = body;
    if let Some(obj) = out.as_object_mut() {
        obj.insert("length".to_string(), json!(end - start));
        obj.insert("truncated".to_string(), json!(b.truncated));
    }
    out
}

struct Builder {
    max_depth: usize,
    max_nodes: usize,
    /// 已产出字段节点数（预算计数）。
    nodes: usize,
    truncated: bool,
}

impl Builder {
    /// 走查 `[start, end)` 并把字段转成 JSON 节点。
    ///
    /// `base` = 本区间起点在**整帧字节**中的绝对偏移。顶层为 0（`walk_proto` 的 tag_pos
    /// 已相对 `data` 绝对）；嵌套子消息为父字段的 valueOffset，从而让所有层级 `offset`
    /// 都与 hexdump 同坐标系（ADR-323 修正：旧实现子消息从 0 重走，offset 是相对的）。
    ///
    /// 返回 `{ok, reason, stop, consumed, fields}`——`reason` 直接沿用 `wire_walk` 的机械
    /// 原因字符串（`exact-end` = 恰好收尾），不另造词表。
    fn walk(&mut self, data: &[u8], start: usize, end: usize, depth: usize, base: usize) -> Value {
        let result = match walk_proto(data, start, end) {
            Ok(r) => r,
            Err(e) => {
                return json!({
                    "ok": false,
                    "error": format!("走查失败: {e}"),
                    "fields": [],
                })
            }
        };
        let mut fields: Vec<Value> = Vec::with_capacity(result.fields.len());
        for (idx, (field_no, wire, tag_pos, span)) in result.fields.iter().enumerate() {
            if self.nodes >= self.max_nodes {
                self.truncated = true;
                break;
            }
            self.nodes += 1;
            let value = result.values.get(idx);
            // tag 的 varint 实际字节数（按原字节读，兼容非规范编码；不用 field_no 反算）。
            let tag_len = tag_varint_len(data, *tag_pos, end);
            fields.push(self.field_node(*field_no, *wire, *tag_pos, *span, tag_len, value, depth, base));
        }
        json!({
            "ok": result.exact(),
            "reason": result.reason,
            "stop": result.stop,
            // 已消费字节（相对本区间起点）。
            "consumed": result.stop.saturating_sub(start),
            "fields": fields,
        })
    }

    /// 单字段节点。`tag_pos`/`span` 为相对本区间起点的偏移；`offset` 输出为 `base + tag_pos`
    /// （整帧绝对位置），`valueOffset` 为值载荷起点（跳过 tag 与长度前缀），供 UI 精确框选
    /// 值字节并与 hexdump 行号对齐（不参与解析）。
    fn field_node(
        &mut self,
        field_no: u32,
        wire: u8,
        tag_pos: usize,
        span: usize,
        tag_len: usize,
        value: Option<&WireValue>,
        depth: usize,
        base: usize,
    ) -> Value {
        let offset = base + tag_pos;
        let mut node = Map::new();
        node.insert("no".to_string(), json!(field_no));
        node.insert("wire".to_string(), json!(wire));
        node.insert("offset".to_string(), json!(offset));
        node.insert("size".to_string(), json!(span));
        match value {
            None => {
                node.insert("kind".to_string(), json!("unknown"));
            }
            Some(WireValue::Group) => {
                node.insert("kind".to_string(), json!("group"));
            }
            Some(WireValue::Varint(v)) => {
                node.insert("kind".to_string(), json!("varint"));
                // 超 u64 的 varint 只能以字符串保真（JSON number 会丢精度）。
                node.insert("value".to_string(), json!(v.to_string()));
                node.insert("valueOffset".to_string(), json!(offset + tag_len));
                node.insert("valueSize".to_string(), json!(span.saturating_sub(tag_len)));
            }
            Some(WireValue::Bytes(bytes)) => {
                // 值区间 = 字段跨度去掉 tag 与长度前缀（用原值长度反推，与
                // `wire_walk::redact_children` 同一公式；固定 32/64 位同样成立）。
                let value_offset = offset + span.saturating_sub(bytes.len());
                node.insert("valueOffset".to_string(), json!(value_offset));
                node.insert("valueSize".to_string(), json!(bytes.len()));
                self.fill_bytes_node(
                    &mut node,
                    bytes,
                    depth,
                    wire == 2,
                    value_offset,
                );
            }
        }
        Value::Object(node)
    }

    /// length-delimited / 定长字节的呈现分类：文本 → 嵌套子消息（启发式）→ 二进制。
    fn fill_bytes_node(
        &mut self,
        node: &mut Map<String, Value>,
        bytes: &[u8],
        depth: usize,
        len_delimited: bool,
        value_offset: usize,
    ) {
        node.insert("bytes".to_string(), json!(bytes.len()));
        // ① 全可打印（含中文/换行/制表）⇒ 按文本呈现：最常见的「名字 / 描述」落点。
        if !bytes.is_empty() && is_textual(bytes) {
            let text = String::from_utf8_lossy(bytes);
            let chars: Vec<char> = text.chars().collect();
            let clipped: String = chars.iter().take(MAX_TEXT_CHARS).collect();
            node.insert("kind".to_string(), json!("text"));
            node.insert("text".to_string(), json!(clipped));
            if chars.len() > MAX_TEXT_CHARS {
                node.insert("textTruncated".to_string(), json!(true));
            }
            return;
        }
        // ② 能按 protobuf 恰好走完 ⇒ **推断**为嵌套子消息（必须自证 heuristic）。
        if len_delimited && bytes.len() >= 2 && depth < self.max_depth {
            if let Ok(inner) = walk_proto(bytes, 0, bytes.len()) {
                if inner.exact() && !inner.fields.is_empty() {
                    // base = 子消息载荷起点 ⇒ 子字段 offset 也是整帧绝对偏移。
                    let child = self.walk(bytes, 0, bytes.len(), depth + 1, value_offset);
                    node.insert("kind".to_string(), json!("message"));
                    node.insert("heuristic".to_string(), json!(true));
                    if let Some(obj) = child.as_object() {
                        for key in ["ok", "reason", "stop", "consumed", "fields"] {
                            if let Some(v) = obj.get(key) {
                                node.insert(key.to_string(), v.clone());
                            }
                        }
                    }
                    return;
                }
            }
        }
        // ③ 其余一律原始字节（不猜语义）。
        node.insert("kind".to_string(), json!("bytes"));
        if len_delimited && depth >= self.max_depth && bytes.len() >= 2 {
            node.insert("depthLimit".to_string(), json!(true));
        }
        let shown = bytes.len().min(MAX_HEX_BYTES);
        node.insert("hex".to_string(), json!(hex_lower(&bytes[..shown])));
        if bytes.len() > shown {
            node.insert("hexTruncated".to_string(), json!(true));
        }
    }
}

/// tag varint 的实际字节数（1..=10；按原字节读到首个无 continuation 位，兼容非规范编码）。
fn tag_varint_len(data: &[u8], start: usize, end: usize) -> usize {
    let mut i = start;
    while i < end {
        let b = data[i];
        i += 1;
        if b & 0x80 == 0 {
            break;
        }
    }
    (i - start).max(1)
}

/// 全字节是否可当文本呈现：UTF-8 合法且无不可打印控制字符（换行/制表/回车放行）。
fn is_textual(bytes: &[u8]) -> bool {
    let Ok(text) = std::str::from_utf8(bytes) else {
        return false;
    };
    text.chars()
        .all(|c| matches!(c, '\n' | '\r' | '\t') || !c.is_control())
}

/// 小写十六进制（与 `layout::hex_lower` 同形，但本模块不依赖遥测布局表，故本地实现）。
fn hex_lower(bytes: &[u8]) -> String {
    const HEX: &[u8; 16] = b"0123456789abcdef";
    let mut out = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        out.push(HEX[(b >> 4) as usize] as char);
        out.push(HEX[(b & 0x0f) as usize] as char);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn first_field(v: &Value) -> &Value {
        &v["fields"][0]
    }

    #[test]
    fn varint_field_keeps_exact_value() {
        // 0x08 = field 1 / wire 0；0x96 0x01 = 150
        let v = dump(&[0x08, 0x96, 0x01]);
        assert_eq!(v["ok"], json!(true));
        assert_eq!(v["reason"], json!("exact-end"));
        let f = first_field(&v);
        assert_eq!(f["no"], json!(1));
        assert_eq!(f["wire"], json!(0));
        assert_eq!(f["kind"], json!("varint"));
        assert_eq!(f["value"], json!("150"));
    }

    #[test]
    fn text_field_renders_as_text() {
        // 0x0a = field 1 / wire 2；len=3；"abc"
        let v = dump(&[0x0a, 0x03, b'a', b'b', b'c']);
        let f = first_field(&v);
        assert_eq!(f["kind"], json!("text"));
        assert_eq!(f["text"], json!("abc"));
    }

    #[test]
    fn cjk_text_is_text_not_message() {
        // 中文名（3 字节 UTF-8 × 2）也必须按文本呈现，不能被误判成子消息。
        let name = "迪莫".as_bytes();
        let mut bytes = vec![0x0a, name.len() as u8];
        bytes.extend_from_slice(name);
        let v = dump(&bytes);
        let f = first_field(&v);
        assert_eq!(f["kind"], json!("text"));
        assert_eq!(f["text"], json!("迪莫"));
    }

    #[test]
    fn nested_message_is_flagged_heuristic() {
        // 0x12 = field 2 / wire 2；len=4：[0x08 0x01 0x10 0x02]
        let v = dump(&[0x12, 0x04, 0x08, 0x01, 0x10, 0x02]);
        let f = first_field(&v);
        assert_eq!(f["kind"], json!("message"));
        assert_eq!(f["heuristic"], json!(true));
        let inner = &f["fields"];
        assert_eq!(inner[0]["no"], json!(1));
        assert_eq!(inner[0]["value"], json!("1"));
        assert_eq!(inner[1]["no"], json!(2));
        assert_eq!(inner[1]["value"], json!("2"));
    }

    /// ADR-323：嵌套子消息内的字段 offset 必须是**整帧绝对偏移**（旧实现从子消息 0 起算，
    /// 上屏后会与 hexdump 错位）。
    #[test]
    fn nested_offsets_are_frame_absolute() {
        let v = dump(&[0x12, 0x04, 0x08, 0x01, 0x10, 0x02]);
        let parent = first_field(&v);
        assert_eq!(parent["offset"], json!(0));
        assert_eq!(parent["size"], json!(6));
        assert_eq!(parent["valueOffset"], json!(2), "tag(1)+len(1) 之后才是子消息载荷");
        assert_eq!(parent["valueSize"], json!(4));

        let inner = &parent["fields"];
        assert_eq!(inner[0]["offset"], json!(2));
        assert_eq!(inner[0]["valueOffset"], json!(3));
        assert_eq!(inner[0]["valueSize"], json!(1));
        assert_eq!(inner[1]["offset"], json!(4));
        assert_eq!(inner[1]["valueOffset"], json!(5));
        assert_eq!(inner[1]["valueSize"], json!(1));
    }

    /// 值偏移必须跳过 tag 与长度前缀（UI 用它精确框选「值」字节）。
    #[test]
    fn value_offset_skips_tag_and_length_prefix() {
        // varint: tag(1B) + value(2B) 的多字节 varint。
        let v = dump(&[0x08, 0x96, 0x01]);
        let f = first_field(&v);
        assert_eq!(f["offset"], json!(0));
        assert_eq!(f["size"], json!(3));
        assert_eq!(f["valueOffset"], json!(1));
        assert_eq!(f["valueSize"], json!(2));

        // text: tag(1B) + len(1B) + "abc"。
        let v = dump(&[0x0a, 0x03, b'a', b'b', b'c']);
        let f = first_field(&v);
        assert_eq!(f["offset"], json!(0));
        assert_eq!(f["size"], json!(5));
        assert_eq!(f["valueOffset"], json!(2));
        assert_eq!(f["valueSize"], json!(3));
    }

    #[test]
    fn dump_limited_caps_nodes_but_keeps_offsets() {
        let v = dump_limited(&[0x08, 0x01, 0x10, 0x02], DEFAULT_MAX_DEPTH, 1);
        assert_eq!(v["truncated"], json!(true));
        assert_eq!(v["fields"].as_array().map(|a| a.len()), Some(1));
        assert_eq!(v["fields"][0]["offset"], json!(0));
    }

    /// 非规范 tag（0x88 0x00 = field 1/wire 0 的两字节写法）也按**原字节**算 tag 长度，
    /// 不能按 `(field_no<<3)|wire` 反算成 1 字节（L1-019：位置不能近似）。
    #[test]
    fn non_canonical_tag_keeps_value_offset_exact() {
        let v = dump(&[0x88, 0x00, 0x01]);
        let f = first_field(&v);
        assert_eq!(f["no"], json!(1));
        assert_eq!(f["wire"], json!(0));
        assert_eq!(f["offset"], json!(0));
        assert_eq!(f["size"], json!(3));
        assert_eq!(f["valueOffset"], json!(2));
        assert_eq!(f["valueSize"], json!(1));
    }

    #[test]
    fn truncated_input_reports_reason_without_panic() {
        // 只有 tag、缺 varint 值 ⇒ 0 字段 + 机械原因（不是 panic、不是补默认值）。
        let v = dump(&[0x08]);
        assert_eq!(v["ok"], json!(false));
        assert_eq!(v["fields"], json!([]));
        assert!(v["reason"].as_str().unwrap_or("").contains("截断"));
    }

    #[test]
    fn out_of_range_request_is_reported() {
        let v = dump_range(&[0x08, 0x01], 1, 9);
        assert_eq!(v["ok"], json!(false));
        assert!(v["error"].as_str().unwrap_or("").contains("越界"));
    }

    #[test]
    fn node_budget_truncates_instead_of_exploding() {
        // 2000 个 varint 字段 × 每字段 2 字节 ⇒ 超出 4000 节点预算时置 truncated（不失败）。
        let mut bytes = Vec::new();
        for i in 0..2000u32 {
            bytes.push(0x08);
            bytes.push((i % 0x7f) as u8);
        }
        let v = dump(&bytes);
        assert_eq!(v["ok"], json!(true));
        assert_eq!(v["truncated"], json!(false));
        // 嵌套字段各占 2 个节点（外层 1 + 子消息 1）⇒ 2500 组压过 4000 预算，置 truncated。
        let nested: Vec<u8> = (0..2500).flat_map(|_| [0x0a, 0x02, 0x08, 0x01]).collect();
        let v2 = dump(&nested);
        assert_eq!(v2["truncated"], json!(true));
    }
}
