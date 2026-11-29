//! 语料层 B：`battle_replay/v1`（**ADR-308 D1 / D7**）。
//!
//! ## 这个模块解决什么
//!
//! 闸 1（引擎/真值对拍）需要「协议侧到底说了什么」的可重放输入。存量服务器数据
//! 只有 `state_snapshot`（312 维**有损**编码），拿它当 golden 会把编码器自身的 bug
//! 固化成基线（ADR-308 §1.4）⇒ 语料只能从**采集端新录**。
//!
//! ## 语料单位是「解密后的协议消息」，不是链路原始帧
//!
//! 实现时确认的修正（ADR-308 §1.4 备注）：若存原始 TCP 帧，回放必须重跑
//! 重组 + 解密，且需要把**会话密钥**落盘（敏感、且跨会话失效）。因此这里存：
//!
//! - `plain_b64`：`parse_tgcp_header` 之前的**整段 TGCP 明文**（已解密、未做业务解释）；
//! - `msg_type`：明文头解析出的消息号（仅为索引/快速筛选，权威仍以明文为准）；
//! - `dir`：帧方向（engine 需要判「哪一侧是我方」，这是回放的必要输入）；
//! - `decrypt`：解密/形状判定结果（`shape_rejected` 与 `fail` 分开，口径同
//!   `protocol_verify::undecryptable`）。
//!
//! **存明文而非业务解析结果**的理由：解析规则会变，存解析结果等于存下当时的错误理解
//! （与 ADR-297「赛后不可重建先抓」同源）。
//!
//! ## 当前实际实现效果（勿误读）
//!
//! - 本模块**只做**：录制（有界环形缓冲）/ JSONL 序列化与解析 / 结构校验；
//! - **不做**：文件 IO、脱敏、上传、引擎回放、对拍判定（分别在 S0 调用点 / S1 工具 / S2）；
//! - 环形缓冲溢出时**丢最旧帧并计数**（`dropped`），不静默截断（L1-019）：
//!   该计数必须写入 `Meta.dropped`，校验器据此判定语料是否「已截断」。

use std::collections::{HashSet, VecDeque};
use std::hash::{Hash, Hasher};

use serde::{Deserialize, Serialize};

/// schema 标识（写进 `Meta.schema`；变更需升版本号，禁止同号改语义）。
pub const SCHEMA: &str = "battle_replay/v1";

/// 可容忍的包钟回退上限（微秒）。
///
/// `t_usec` = **承载该消息的包**的到达时刻，不是全局单调时钟：同一批里
/// c2s / s2c、多条 TCP 流的包会被交错解码，后解码的包可能携带更早的钟。
/// 实机 5 局统计：回退中位 38~87ms、最大 2.83s。
/// 因此小回退是**多流交错的正常现象**，只有跨越量级的回退才说明「两局被混进一份语料」。
pub const MAX_TOLERATED_TIME_REGRESSION_USEC: u64 = 60_000_000;

/// 录制来源。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    /// 自家真实对局（含 A5 实机证据）。
    RealMatch,
    /// 用户主动上报后转成的复现局。
    UserReport,
    /// 观战流（ADR-308 D6：只作覆盖面/保真语料，**禁止**进训练标签）。
    Spectate,
}

/// 保真等级：描述**流本身**的完整性，与 `Source` 不正交但不冲突。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum Fidelity {
    /// 全通道：本端完整解密流。
    #[serde(rename = "A")]
    A,
    /// 服务端压缩/聚合流（观战、部分中继）。
    #[serde(rename = "B")]
    B,
    /// 可能截断（用户上报、进程中途退出）。
    #[serde(rename = "C")]
    C,
}

/// 可信度分级（ADR-308 D5.3）：**golden 只能来自 `Trusted`**。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Trust {
    /// 人工复核过、协议自洽、同版本 ⇒ 可作闸 1 golden。
    Trusted,
    /// 自动采集、未复核 ⇒ 只作统计与覆盖面。
    Observed,
    /// 已知异常 / 跨版本 / 上报截断 ⇒ 只作混沌与回归复现。
    Suspect,
}

/// 单帧解密结果。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Decrypt {
    /// 解密成功（明文可用；`msg_type` 仍可能解析失败）。
    Ok,
    /// 长度/形状不符 ⇒ 判定「非密文」（口径同 `protocol_verify::undecryptable`）。
    ShapeRejected,
    /// 解密调用失败。
    Fail,
}

/// 帧方向：**复用**协议层既有枚举（不定义第二套，L1-016）。
pub use crate::direction::Direction;

/// 一条语料帧（JSONL 一行）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Frame {
    /// 单调递增序号（**允许有空洞**：环形缓冲丢头后从中间开始；但不允许重复/回退）。
    pub seq: u32,
    /// 到达时刻（设备时钟，微秒）。
    pub t_usec: u64,
    pub dir: Direction,
    /// 明文头解析出的消息号；`None` = 未解析出（不等于「没有消息」）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub msg_type: Option<u16>,
    pub decrypt: Decrypt,
    /// 整段 TGCP 明文的 base64；解密失败时为空并省略字段。
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub plain_b64: String,
    /// 结尾校验尾（trailer）是否命中。
    ///
    /// 回放需要用它与采集时**同一口径**裁掉 proto 区尾部 8 字节（`TRAILER_TAIL_LEN`）。
    /// 缺省 `None` = 该版本采集未记录（旧语料）；回放端只能降级为「整段/裁尾都试」
    /// 并**如实上报**降级次数（L1-019：近似必须可见）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub trailer_ok: Option<bool>,
}

impl Frame {
    /// 取明文原始字节（解密失败时为空）。
    ///
    /// 返回 `None` 表示 base64 非法——**不静默当作空**（坏语料必须能被发现）。
    pub fn plain_bytes(&self) -> Option<Vec<u8>> {
        if self.plain_b64.is_empty() {
            return Some(Vec::new());
        }
        use base64::Engine as _;
        base64::engine::general_purpose::STANDARD
            .decode(self.plain_b64.as_bytes())
            .ok()
    }
}

/// 有界录制器：采集端每解出一条消息就 `push_msg`，对局结束 `to_jsonl()` 落盘。
///
/// 溢出策略 = **丢最旧 + 计数**（`dropped`）。这保证长时间对局不会打满内存，
/// 同时让「语料被截断」这件事在 `Meta` 里可见。
#[derive(Debug, Clone)]
pub struct Recorder {
    capacity: usize,
    frames: VecDeque<Frame>,
    next_seq: u32,
    dropped: u64,
    /// 去重集：采集端每批会**重解历史帧**（增量重放基础设施），同一帧会再次进循环。
    /// 键 = (t_usec, 方向, 消息号, 明文)——到达时刻与内容都不变 ⇒ 判为同一帧。
    seen: HashSet<u64>,
    /// 去重集重建阈值（防极长局内存无界）。
    seen_capacity: usize,
}

impl Recorder {
    /// `capacity` = 保留的最大帧数。典型对局 1~3k 条消息，默认 20000 足够；
    /// 上限存在的意义是防异常长局打满内存（ADR-295 滑窗预算的同类教训）。
    pub fn new(capacity: usize) -> Self {
        let capacity = capacity.max(1);
        Self {
            capacity,
            frames: VecDeque::new(),
            next_seq: 0,
            dropped: 0,
            seen: HashSet::new(),
            seen_capacity: capacity.saturating_mul(8),
        }
    }

    /// 默认容量：20000 帧。
    pub fn with_default_capacity() -> Self {
        Self::new(20_000)
    }

    /// 记录一条**解密成功**的消息。
    pub fn push_msg(
        &mut self,
        t_usec: u64,
        dir: Direction,
        msg_type: Option<u16>,
        plaintext: &[u8],
    ) {
        self.push_msg_ex(t_usec, dir, msg_type, plaintext, None);
    }

    /// 记录一条解密成功的消息，并附带**采集时的 trailer 判定**。
    ///
    /// 新采集端应走这个入口：回放才能用与采集同一口径裁 proto 区
    /// （见 [`Frame::trailer_ok`]）。
    pub fn push_msg_ex(
        &mut self,
        t_usec: u64,
        dir: Direction,
        msg_type: Option<u16>,
        plaintext: &[u8],
        trailer_ok: Option<bool>,
    ) {
        use base64::Engine as _;
        let plain_b64 = base64::engine::general_purpose::STANDARD.encode(plaintext);
        self.push(Frame {
            seq: self.next_seq,
            t_usec,
            dir,
            msg_type,
            decrypt: Decrypt::Ok,
            plain_b64,
            trailer_ok,
        });
    }

    /// 记录一条**未解出**的帧（`ShapeRejected` / `Fail`）。
    ///
    /// 这类帧没有明文、也没有消息号——它们进语料的价值在于让闸 1 能区分
    /// 「协议没来」与「协议来了但解不开」。
    pub fn push_undecodable(&mut self, t_usec: u64, dir: Direction, decrypt: Decrypt) {
        debug_assert_ne!(decrypt, Decrypt::Ok, "未解出的帧不得标 Ok");
        self.push(Frame {
            seq: self.next_seq,
            t_usec,
            dir,
            msg_type: None,
            decrypt,
            plain_b64: String::new(),
            trailer_ok: None,
        });
    }

    fn push(&mut self, frame: Frame) {
        let key = frame_key(&frame);
        // 跨批重解：同一帧会被再次喂进来，必须去重（否则语料里每帧重复 N 次）。
        if !self.seen.insert(key) {
            return;
        }
        if self.frames.len() >= self.capacity {
            self.frames.pop_front();
            self.dropped += 1;
        }
        self.frames.push_back(frame);
        self.next_seq = self.next_seq.saturating_add(1);
        // 极长局保护：去重集超过阈值就按当前缓冲重建（理论上不会走到，
        // 但一旦走到不能静默涨内存）。
        if self.seen.len() > self.seen_capacity {
            self.seen = self.frames.iter().map(frame_key).collect();
        }
    }

    /// 当前缓冲内容（按录制顺序，seq 升序）。
    pub fn frames(&self) -> Vec<Frame> {
        self.frames.iter().cloned().collect()
    }

    /// 因溢出丢弃的帧数（必须写进 `Meta.dropped`）。
    pub fn dropped(&self) -> u64 {
        self.dropped
    }

    /// 当前帧数。
    pub fn len(&self) -> usize {
        self.frames.len()
    }

    pub fn is_empty(&self) -> bool {
        self.frames.is_empty()
    }

    /// 清空并重置序号（新对局开始时调用；`dropped` 一并归零）。
    pub fn reset(&mut self) {
        self.frames.clear();
        self.next_seq = 0;
        self.dropped = 0;
        self.seen.clear();
    }

    /// 序列化为 JSONL（一行一帧，`\n` 结尾）。
    pub fn to_jsonl(&self) -> String {
        frames_to_jsonl(&self.frames())
    }
}

/// 一帧的去重键（到达时刻 + 方向 + 消息号 + 明文）。
fn frame_key(frame: &Frame) -> u64 {
    let mut hasher = std::collections::hash_map::DefaultHasher::new();
    frame.t_usec.hash(&mut hasher);
    frame.dir.hash(&mut hasher);
    frame.msg_type.hash(&mut hasher);
    frame.plain_b64.hash(&mut hasher);
    hasher.finish()
}

/// 把任意帧切片序列化成 JSONL（平台侧「封存后落盘」用，不依赖 `Recorder` 生命周期）。
pub fn frames_to_jsonl(frames: &[Frame]) -> String {
    let mut out = String::with_capacity(frames.len() * 256);
    for frame in frames {
        // Frame 全字段可序列化，不会失败；万一是 None 也只会得到空串，
        // 校验阶段会当坏行报出来（不静默）。
        if let Ok(line) = serde_json::to_string(frame) {
            out.push_str(&line);
            out.push('\n');
        }
    }
    out
}

/// 每局 `meta`（= `corpus/index.jsonl` 的一行）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct Meta {
    pub schema: String,
    /// 内容标识（建议 `sha256:` + 前 32 位；**不是**账号 ID）。
    pub game_uid: String,
    pub source: Source,
    pub fidelity: Fidelity,
    pub trust: Trust,
    /// 闸 3 的真实侧 holdout：**禁止**进入任何训练 CSV 导出。
    pub holdout: bool,
    /// 归属：缺陷族 ID（D5.2 归属制）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub defect_id: Option<String>,
    /// 归属：覆盖矩阵格坐标（如 `mode=pvp_ranked/abnormal=lag`）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coverage_cell: Option<String>,
    /// 实际写入的帧数。
    pub frames: u32,
    /// 环形缓冲溢出丢弃的帧数（>0 ⇒ 语料已截断）。
    #[serde(default)]
    pub dropped: u64,
    /// 观测到的回合数（0 = 未知，不猜）。
    #[serde(default)]
    pub turns_observed: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub teams_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tier: Option<String>,
    /// 跨版本可比性锚（ADR-184 防混训纪律）：引擎规则指纹。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub engine_rule_hash: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_version: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub app_version: Option<String>,
    /// 采集开始时刻（RFC3339；仅用于归档排序，不参与判定）。
    pub started_at: String,
    /// 是否已完成入口脱敏（ADR-308 D8）。
    #[serde(default)]
    pub redacted: bool,
}

impl Meta {
    /// 是否有归属（D5.2：无归属的语料不进库）。
    pub fn has_attribution(&self) -> bool {
        self.defect_id.is_some() || self.coverage_cell.is_some()
    }

    /// 语料是否已被截断（溢出丢帧或显式标注 C 级）。
    pub fn is_truncated(&self) -> bool {
        self.dropped > 0 || self.fidelity == Fidelity::C
    }
}

/// 校验严重度。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Severity {
    /// 语料不可用（结构坏 / 语义矛盾）。
    Error,
    /// 可用但信息有损（回放时可比域会变少）。
    Warn,
}

/// 一条校验结论。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Violation {
    /// 机器可读原因码（`snake_case`，供闸门统计与 suppress 白名单）。
    pub code: &'static str,
    pub severity: Severity,
    pub detail: String,
}

impl Violation {
    fn error(code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            code,
            severity: Severity::Error,
            detail: detail.into(),
        }
    }

    fn warn(code: &'static str, detail: impl Into<String>) -> Self {
        Self {
            code,
            severity: Severity::Warn,
            detail: detail.into(),
        }
    }
}

/// 解析 JSONL（空行与 `#` 注释跳过；**坏行返回行号**，不静默丢弃）。
pub fn load_frames_jsonl(text: &str) -> Result<Vec<Frame>, (usize, String)> {
    let mut out = Vec::new();
    for (idx, line) in text.lines().enumerate() {
        let line = line.trim();
        if line.is_empty() || line.starts_with('#') {
            continue;
        }
        match serde_json::from_str::<Frame>(line) {
            Ok(frame) => out.push(frame),
            Err(e) => return Err((idx + 1, e.to_string())),
        }
    }
    Ok(out)
}

/// 解析 meta（单行 JSON）。
pub fn load_meta(text: &str) -> Result<Meta, String> {
    serde_json::from_str(text).map_err(|e| e.to_string())
}

/// 校验一局语料的结构自洽性。
///
/// 只判**结构**与**语义矛盾**，不判业务正确性（那是闸 1 的事）。
/// 归属缺失（D5.2）不在这里报错——采集时还不知道缺陷 ID，
/// 由索引工具（S1）在入库时强制。
pub fn validate(meta: &Meta, frames: &[Frame]) -> Vec<Violation> {
    let mut out = Vec::new();

    if meta.schema != SCHEMA {
        out.push(Violation::error(
            "schema_mismatch",
            format!("meta.schema={} 期望 {SCHEMA}", meta.schema),
        ));
    }
    if frames.is_empty() {
        out.push(Violation::error("empty_corpus", "语料没有任何帧"));
    }
    if meta.frames as usize != frames.len() {
        out.push(Violation::error(
            "frame_count_mismatch",
            format!("meta.frames={} 实际={}", meta.frames, frames.len()),
        ));
    }
    // 观战流按定义是服务端压缩/聚合流，标 A 会让闸 1 误以为拿到全通道。
    if meta.source == Source::Spectate && meta.fidelity == Fidelity::A {
        out.push(Violation::error(
            "spectate_with_fidelity_a",
            "观战流不得标 fidelity=A（服务端压缩流）",
        ));
    }
    if meta.trust == Trust::Trusted && !meta.has_attribution() {
        out.push(Violation::error(
            "trusted_without_attribution",
            "trusted 语料必须有 defect_id 或 coverage_cell",
        ));
    }

    let mut last_seq: Option<u32> = None;
    let mut last_t: Option<u64> = None;
    // 包钟回退**聚合**统计（逐条报会把一次正常交错刷成几十条噪声）。
    let mut regress_count: u64 = 0;
    let mut max_regress: u64 = 0;
    for (idx, frame) in frames.iter().enumerate() {
        // 序号允许空洞（环形缓冲丢头），但不允许重复/回退。
        if let Some(prev) = last_seq {
            if frame.seq <= prev {
                out.push(Violation::error(
                    "seq_not_increasing",
                    format!("第 {idx} 行 seq={} 未大于前一条 {prev}", frame.seq),
                ));
            }
        }
        last_seq = Some(frame.seq);

        // `t_usec` 是承载该消息的**包钟**：跨流/双向交错后不保证单调（实测中位 38~87ms）。
        // 因此小回退只计 Warn 并汇总；只有跨越量级的回退（>60s）才是 Error。
        if let Some(prev) = last_t {
            if frame.t_usec < prev {
                let delta = prev - frame.t_usec;
                regress_count += 1;
                max_regress = max_regress.max(delta);
            }
        }
        last_t = Some(frame.t_usec);

        match frame.decrypt {
            Decrypt::Ok => {
                if frame.plain_b64.is_empty() {
                    out.push(Violation::error(
                        "plaintext_missing_on_ok",
                        format!("第 {idx} 行 decrypt=ok 但明文为空"),
                    ));
                } else if frame.plain_bytes().is_none() {
                    out.push(Violation::error(
                        "base64_invalid",
                        format!("第 {idx} 行 plain_b64 非法 base64"),
                    ));
                }
                if frame.msg_type.is_none() {
                    // 明文在、但头没解出：语料可用，但闸 1 只能做「无消息号」的比较。
                    out.push(Violation::warn(
                        "msg_type_unparsed",
                        format!("第 {idx} 行 decrypt=ok 但 msg_type 缺失"),
                    ));
                }
            }
            Decrypt::ShapeRejected | Decrypt::Fail => {
                if !frame.plain_b64.is_empty() {
                    out.push(Violation::error(
                        "plaintext_present_on_fail",
                        format!("第 {idx} 行 decrypt={:?} 却带明文", frame.decrypt),
                    ));
                }
                if frame.msg_type.is_some() {
                    out.push(Violation::error(
                        "msg_type_on_fail",
                        format!("第 {idx} 行 decrypt={:?} 却带 msg_type", frame.decrypt),
                    ));
                }
            }
        }

        if frame.dir == Direction::Unknown {
            out.push(Violation::warn(
                "unknown_direction",
                format!("第 {idx} 行方向未知（回放可比域减少）"),
            ));
        }
    }

    if meta.dropped > 0 {
        out.push(Violation::warn(
            "corpus_truncated",
            format!("环形缓冲丢弃 {} 帧 ⇒ 语料已截断", meta.dropped),
        ));
    }

    if max_regress > MAX_TOLERATED_TIME_REGRESSION_USEC {
        out.push(Violation::error(
            "time_regression_too_large",
            format!(
                "最大包钟回退 {}ms 超过 {}s ⇒ 疑似多局混入同一份语料",
                max_regress / 1_000,
                MAX_TOLERATED_TIME_REGRESSION_USEC / 1_000_000
            ),
        ));
    } else if regress_count > 0 {
        out.push(Violation::warn(
            "time_regressed_across_flows",
            format!(
                "包钟回退 {regress_count} 次（最大 {}ms）——多流交错正常现象，顺序以 seq 为准",
                max_regress / 1_000
            ),
        ));
    }

    out
}

/// 是否存在 `Error` 级结论。
pub fn has_errors(violations: &[Violation]) -> bool {
    violations
        .iter()
        .any(|v| v.severity == Severity::Error)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ok_frame(seq: u32, t: u64) -> Frame {
        Frame {
            seq,
            t_usec: t,
            dir: Direction::S2c,
            msg_type: Some(0x1316),
            decrypt: Decrypt::Ok,
            plain_b64: "AAEC".to_string(),
            trailer_ok: None,
        }
    }

    fn meta(frames: u32) -> Meta {
        Meta {
            schema: SCHEMA.to_string(),
            game_uid: "sha256:deadbeef".to_string(),
            source: Source::RealMatch,
            fidelity: Fidelity::A,
            trust: Trust::Observed,
            holdout: false,
            defect_id: None,
            coverage_cell: Some("mode=pvp_ranked".to_string()),
            frames,
            dropped: 0,
            turns_observed: 0,
            teams_hash: None,
            tier: None,
            engine_rule_hash: None,
            data_version: None,
            app_version: None,
            started_at: "2026-11-07T00:00:00Z".to_string(),
            redacted: true,
        }
    }

    #[test]
    fn jsonl_roundtrip_preserves_frames() {
        let frames = vec![ok_frame(0, 100), ok_frame(1, 200)];
        let text = {
            let mut r = Recorder::new(10);
            for f in &frames {
                r.push_msg(f.t_usec, f.dir, f.msg_type, &[0, 1, 2]);
            }
            r.to_jsonl()
        };
        let parsed = load_frames_jsonl(&text).expect("roundtrip 必须可解析");
        assert_eq!(parsed.len(), 2);
        assert_eq!(parsed[0].seq, 0);
        assert_eq!(parsed[0].msg_type, Some(0x1316));
        assert_eq!(parsed[0].plain_bytes(), Some(vec![0, 1, 2]));
    }

    #[test]
    fn bad_line_reports_line_number() {
        let text = "{\"seq\":0,\"t_usec\":1,\"dir\":\"s2c\",\"decrypt\":\"shape_rejected\"}\nnot-json\n";
        let err = load_frames_jsonl(text).expect_err("坏行必须报错");
        assert_eq!(err.0, 2);
    }

    #[test]
    fn duplicate_frame_from_incremental_rescan_is_dropped() {
        // 采集端每批会重解历史帧：同 (t, dir, msg_type, 明文) 只应入语料一次。
        let mut r = Recorder::new(10);
        r.push_msg(100, Direction::S2c, Some(0x1316), b"payload");
        r.push_msg(100, Direction::S2c, Some(0x1316), b"payload");
        r.push_msg(200, Direction::S2c, Some(0x1316), b"payload");
        assert_eq!(r.len(), 2, "重复帧必须被去重，不同时刻的帧必须保留");
        assert_eq!(r.frames()[1].seq, 1);
    }

    #[test]
    fn ring_buffer_drops_oldest_and_counts() {
        let mut r = Recorder::new(3);
        for i in 0..5u64 {
            r.push_msg(i, Direction::S2c, Some(1), b"x");
        }
        assert_eq!(r.len(), 3);
        assert_eq!(r.dropped(), 2);
        let frames = r.frames();
        assert_eq!(frames.first().unwrap().seq, 2);
        assert_eq!(frames.last().unwrap().seq, 4);
    }

    #[test]
    fn reset_clears_seq_and_dropped() {
        let mut r = Recorder::new(2);
        for i in 0..4u64 {
            r.push_msg(i, Direction::S2c, Some(1), b"x");
        }
        r.reset();
        assert!(r.is_empty());
        assert_eq!(r.dropped(), 0);
        r.push_msg(99, Direction::C2s, Some(2), b"y");
        assert_eq!(r.frames()[0].seq, 0);
    }

    #[test]
    fn validate_rejects_seq_regression() {
        let frames = vec![ok_frame(2, 100), ok_frame(1, 200)];
        let v = validate(&meta(2), &frames);
        assert!(has_errors(&v), "seq 回退必须报错");
        assert!(v.iter().any(|x| x.code == "seq_not_increasing"));
    }

    #[test]
    fn validate_allows_seq_gaps() {
        // 环形缓冲丢头后 seq 从中间开始：允许空洞。
        let frames = vec![ok_frame(17, 100), ok_frame(18, 200)];
        let v = validate(&meta(2), &frames);
        assert!(!has_errors(&v), "空洞不应报错：{v:?}");
    }

    #[test]
    fn validate_tolerates_small_time_regression() {
        // 多流交错：后解码的包携带更早的包钟（实测中位 38~87ms）⇒ 只应有的 Warn。
        let frames = vec![ok_frame(0, 500_000), ok_frame(1, 499_900)];
        let v = validate(&meta(2), &frames);
        assert!(!has_errors(&v), "小回退不应判红：{v:?}");
        assert!(v.iter().any(|x| x.code == "time_regressed_across_flows"));
    }

    #[test]
    fn validate_rejects_huge_time_regression() {
        // 跨越分钟级的回退 ⇒ 疑似两局混入同一份语料。
        let frames = vec![ok_frame(0, 120_000_000), ok_frame(1, 1_000_000)];
        let v = validate(&meta(2), &frames);
        assert!(v.iter().any(|x| x.code == "time_regression_too_large"));
    }

    #[test]
    fn validate_rejects_plaintext_on_fail() {
        let frames = vec![Frame {
            seq: 0,
            t_usec: 1,
            dir: Direction::C2s,
            msg_type: None,
            decrypt: Decrypt::Fail,
            plain_b64: "AAEC".to_string(),
            trailer_ok: None,
        }];
        let v = validate(&meta(1), &frames);
        assert!(v.iter().any(|x| x.code == "plaintext_present_on_fail"));
    }

    #[test]
    fn validate_rejects_spectate_as_fidelity_a() {
        let mut m = meta(1);
        m.source = Source::Spectate;
        m.fidelity = Fidelity::A;
        let v = validate(&m, &[ok_frame(0, 1)]);
        assert!(v.iter().any(|x| x.code == "spectate_with_fidelity_a"));
    }

    #[test]
    fn validate_rejects_trusted_without_attribution() {
        let mut m = meta(1);
        m.trust = Trust::Trusted;
        m.coverage_cell = None;
        let v = validate(&m, &[ok_frame(0, 1)]);
        assert!(v.iter().any(|x| x.code == "trusted_without_attribution"));
    }

    #[test]
    fn validate_flags_truncation_as_warning_not_error() {
        let mut m = meta(1);
        m.dropped = 7;
        let v = validate(&m, &[ok_frame(0, 1)]);
        assert!(!has_errors(&v));
        assert!(v.iter().any(|x| x.code == "corpus_truncated"));
        assert!(m.is_truncated());
    }

    #[test]
    fn validate_flags_unparsed_msg_type_as_warning() {
        let mut f = ok_frame(0, 1);
        f.msg_type = None;
        let v = validate(&meta(1), &[f]);
        assert!(!has_errors(&v));
        assert!(v.iter().any(|x| x.code == "msg_type_unparsed"));
    }

    #[test]
    fn meta_json_roundtrip_keeps_optional_fields_absent() {
        let m = meta(3);
        let text = serde_json::to_string(&m).unwrap();
        // 未设置的 optional 字段不应出现在 JSON 里（索引文件要保持小）。
        assert!(!text.contains("defect_id"));
        assert!(!text.contains("tier"));
        let back: Meta = serde_json::from_str(&text).unwrap();
        assert_eq!(back, m);
    }
}
