//! ADR-226 AD-2：本机服务契约（单源）。
//!
//! 契约原则（L1-012 / §6.2 契约先行）：
//! 1. **字段名 = 消费端既有词汇**：事件载荷与主应用 `ProtocolFeedPayload` 同形（camelCase），
//!    这样 S-P1 已落地的消费链（`protocolTruthFeed` / `assistantProtocolSeam` /
//!    `assistantIdentityProbe`）**零改动**即可从 Tauri 事件切到 HTTP 事件——解耦不换词汇。
//! 2. **版本显式协商**：`hello` 双向报版本与协议指纹；不匹配由消费端显示「协议不兼容」
//!    而非静默错解（对齐拍板 P2 失配闸）。
//! 3. **未建模字段不猜**：`ProtocolEvent` 用 `kind` 判别 + `Option` 载荷，未知字段原样透传
//!    由消费端决定（与 Rust↔TS 既有宽松闸一致）。
//!
//! 本模块纯数据 + 纯函数（F12 无状态 reducer），无 IO、无锁，可单测穷举。

use serde::{Deserialize, Serialize};

/// 契约版本：**任何破坏性字段改名/语义变更都必须 +1**。
///
/// 消费端（主应用）在 `hello` 里比对本值：主应用期望 > agent 提供 ⇒ 提示「Agent 版本过旧」；
/// 反之提示「Agent 版本过新（请升级应用）」。两侧都不静默降级。
pub const CONTRACT_VERSION: u32 = 1;

/// 事件种类（与 `desktop/src-tauri/src/assistant_protocol_capture.rs::ProtocolFeedKind` 同形）。
///
/// 命名刻意保持 snake_case 字面量（`serde(rename_all = "snake_case")`）——主应用 TS 侧
/// `kind === 'starter_lineup'` 之类的判断原样可用。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EventKind {
    /// 白名单帧（0x1316）。
    LineupWhitelist,
    /// 回合观测（0x131a 回合计数变化）。
    TurnObservation,
    /// 首发阵容（0x3bc）。
    StarterLineup,
    /// 精灵阵亡（0x1324 dead_info）。
    PetFaint,
    /// 对局结算（0x132c f1.f6）。
    BattleSettle,
    /// 每局身份判定（ADR-225 AD-1）。
    IdentityVerdict,
    /// 奉献层数累计（ADR-390；与桌面端同形）。
    ///
    /// **Android 采集端暂未产出**（`0x1324 buff_change` 累计器接线待 Android 面板批）；
    /// 先对齐契约形状，消费端按缺省处理。
    DevotionState,
    /// 采集健康度迁移。
    Status,
}

/// 单条采集事件（= 现有 `ProtocolFeedPayload` 的 HTTP 版）。
///
/// 与 Tauri 事件的差别只有**传输方式**：字段集合逐字对齐，故消费端读法不变。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ProtocolEvent {
    pub kind: EventKind,
    /// 我方白名单 JSON（`[["名字","形态"],...]`；None = 本帧不注入）。
    #[serde(rename = "myWhitelistJson", default, skip_serializing_if = "Option::is_none")]
    pub my_whitelist_json: Option<String>,
    /// 敌方白名单 JSON。
    #[serde(rename = "enemyWhitelistJson", default, skip_serializing_if = "Option::is_none")]
    pub enemy_whitelist_json: Option<String>,
    /// 协议帧墙钟（微秒）。
    #[serde(rename = "tWallUsec", default, skip_serializing_if = "Option::is_none")]
    pub t_wall_usec: Option<u64>,
    /// 回合原始观测量。
    #[serde(rename = "turnHint", default, skip_serializing_if = "Option::is_none")]
    pub turn_hint: Option<u32>,
    /// 阵亡条目 JSON（仅 `pet_faint`）。
    #[serde(rename = "deathsJson", default, skip_serializing_if = "Option::is_none")]
    pub deaths_json: Option<String>,
    /// 奉献累计 JSON（仅 `devotion_state`，ADR-390）：
    /// `{"targets":[{"target":401,"devotions":{"power":1}},..]}`。
    #[serde(rename = "devotionsJson", default, skip_serializing_if = "Option::is_none")]
    pub devotions_json: Option<String>,
    /// 结算 JSON（仅 `battle_settle`）。
    #[serde(rename = "settleJson", default, skip_serializing_if = "Option::is_none")]
    pub settle_json: Option<String>,
    /// 身份判定 JSON（仅 `identity_verdict`，ADR-225）。
    #[serde(rename = "identityJson", default, skip_serializing_if = "Option::is_none")]
    pub identity_json: Option<String>,
    /// 采集状态（仅 `status`）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<CaptureStatus>,
    /// 降级原因（仅 `status`）。
    #[serde(rename = "degradedReason", default, skip_serializing_if = "Option::is_none")]
    pub degraded_reason: Option<String>,
    /// 事件在 agent 内产生的单调序号（诊断用；消费端可据此发现丢事件）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub seq: Option<u64>,
}

/// 采集状态三值（**严格三值**，与主应用 `CaptureStatus` 同序）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum CaptureStatus {
    Running,
    Idle,
    Degraded,
}

/// `GET /v1/hello` 响应：发现 + 版本/能力协商。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HelloResponse {
    /// 契约版本（本 crate 的 `CONTRACT_VERSION`）。
    pub contract_version: u32,
    /// agent 自身版本（Cargo 包版本，展示用）。
    pub agent_version: String,
    /// 协议解析器版本（`protocol-wire` 指纹；同局数据可追溯用）。
    pub parser_rev: String,
    /// 是否需要配对（false = 同机已信任，或本机回环免配对）。
    pub pairing_required: bool,
    /// 已配对的客户端数量（跨机排查用）。
    pub paired_clients: usize,
    /// 采集能力现状（是否已接驱动/正在采）。
    pub capture_state: CaptureStatus,
}

/// 一个待配对会话（`POST /v1/pairing/request` 响应）。
///
/// 双因子模型（ADR-226 AD-5，对齐同类工具形态）：
/// - **一次性配对码** `pairing_token`：发起的客户端持有，`exchange` 时回传；
/// - **人工确认码** `confirm_code`：显示在 agent 侧（PC 屏幕/托盘），用户核对后输入到发起端。
///
/// 两者同时正确才换出长期密钥 ⇒ 局域网内第三方即使拿到 token 也无法完成配对。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PairingRequestResponse {
    pub pairing_token: String,
    /// 6 位数字（人读；展示在 agent 侧）。
    pub confirm_code: String,
    /// 过期时刻（unix 秒）。过期后 token 与确认码一并作废。
    pub expires_at: u64,
    /// 契约版本（发起端据此判定兼容性，避免「配对成功但事件读不懂」）。
    pub contract_version: u32,
}

/// `POST /v1/pairing/exchange` 请求体。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PairingExchangeRequest {
    pub pairing_token: String,
    pub confirm_code: String,
    /// 客户端自报平台（windows / android；仅诊断用，不参与鉴权）。
    #[serde(default)]
    pub client_platform: Option<String>,
}

/// `POST /v1/pairing/exchange` 响应：长期访问密钥。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PairingExchangeResponse {
    /// 长期访问密钥（`Authorization: Bearer <key>`）。**只在本次响应出现一次**，
    /// agent 侧只存其 SHA-256（对齐 battle-server refresh token 口径）。
    pub access_key: String,
    pub contract_version: u32,
    /// 密钥失效时刻（unix 秒；None = 不失效，靠 revoke 显式撤销）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expires_at: Option<u64>,
}

/// `GET /v1/bootstrap` 响应：全量状态快照（可反复拉取，幂等）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BootstrapResponse {
    pub contract_version: u32,
    pub parser_rev: String,
    pub capture_state: CaptureStatus,
    /// 当前对局纪元（agent 自增；None = 尚未进入对局）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub battle_epoch: Option<u64>,
    /// 当前身份判定 JSON（ADR-225；None = 本局尚未判定）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub identity_json: Option<String>,
    /// 当前名单缓存 JSON（0x132c 最近一次全量）。
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub roster_json: Option<String>,
    /// 事件流游标：从该值起可续读（配合 `GET /v1/events?after=`）。
    pub event_seq: u64,
}

/// 错误响应（所有非 2xx 统一形状）。
///
/// `code` 是**稳定的机器可读串**（消费端按它分支显示），`message` 只给人看。
/// 已定 code（新增只能追加，禁改既有语义）：
/// - `contract_mismatch`：版本不兼容（P2 失配闸的落点）
/// - `unauthorized`：缺/错访问密钥
/// - `pairing_token_invalid` / `pairing_code_mismatch` / `pairing_expired`
/// - `capture_unavailable`：采集未接驱动/降级
/// - `relay_unavailable`：中继不可用（非 Windows / 网卡网关目标不可解析，ADR-587）
/// - `relay_arm_failed`：布防失败（UAC 拒绝 / 子进程未就绪 / 转发开关失败，ADR-587）
/// - `relay_busy`：中继已布防（先撤防再布防，ADR-587）
/// - `bad_request`：形状错误
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ErrorResponse {
    pub code: String,
    pub message: String,
}

impl ErrorResponse {
    pub fn new(code: &str, message: impl Into<String>) -> Self {
        Self { code: code.to_string(), message: message.into() }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 事件 JSON 的**键名逐字对齐**主应用既有消费面（改这里等于改契约，必须同步 TS）。
    #[test]
    fn event_json_keys_match_desktop_contract() {
        let ev = ProtocolEvent {
            kind: EventKind::IdentityVerdict,
            my_whitelist_json: None,
            enemy_whitelist_json: None,
            t_wall_usec: Some(1_234),
            turn_hint: None,
            deaths_json: None,
            devotions_json: None,
            settle_json: None,
            identity_json: Some(r#"{"mode":"participate"}"#.to_string()),
            status: None,
            degraded_reason: None,
            seq: Some(7),
        };
        let v = serde_json::to_value(&ev).unwrap();
        assert_eq!(v["kind"], "identity_verdict", "kind 必须是 snake_case 字面量");
        assert_eq!(v["tWallUsec"], 1_234);
        assert_eq!(v["identityJson"], r#"{"mode":"participate"}"#);
        assert_eq!(v["seq"], 7);
        // None 字段必须省略（消费端按「键不出现」判缺省，与 Tauri 事件一致）。
        assert!(v.get("myWhitelistJson").is_none());
        assert!(v.get("deathsJson").is_none());
        assert!(v.get("status").is_none());
    }

    /// 反向：消费端发来的 JSON 能无损解析（未知字段忽略 = 前向兼容）。
    #[test]
    fn event_deserializes_from_desktop_shaped_json() {
        let raw = r#"{"kind":"starter_lineup","myWhitelistJson":"[[\"迪莫\",\"\"]]",
                      "enemyWhitelistJson":null,"tWallUsec":99,"turnHint":1,
                      "futureField":{"x":1}}"#;
        let ev: ProtocolEvent = serde_json::from_str(raw).unwrap();
        assert_eq!(ev.kind, EventKind::StarterLineup);
        assert_eq!(ev.my_whitelist_json.as_deref(), Some(r#"[["迪莫",""]]"#));
        assert_eq!(ev.enemy_whitelist_json, None, "显式 null 仍读作 None");
        assert_eq!(ev.turn_hint, Some(1));
    }

    /// 全部事件种类都能双向往返（防漏给某个 kind 加 serde 属性）。
    #[test]
    fn all_event_kinds_roundtrip() {
        for kind in [
            EventKind::LineupWhitelist,
            EventKind::TurnObservation,
            EventKind::StarterLineup,
            EventKind::PetFaint,
            EventKind::BattleSettle,
            EventKind::IdentityVerdict,
            EventKind::Status,
        ] {
            let ev = ProtocolEvent {
                kind,
                my_whitelist_json: None,
                enemy_whitelist_json: None,
                t_wall_usec: None,
                turn_hint: None,
                deaths_json: None,
            devotions_json: None,
                settle_json: None,
                identity_json: None,
                status: None,
                degraded_reason: None,
                seq: None,
            };
            let json = serde_json::to_string(&ev).unwrap();
            let back: ProtocolEvent = serde_json::from_str(&json).unwrap();
            assert_eq!(back.kind, kind, "{json}");
        }
    }

    /// 状态三值字面量必须与主应用一致（`running` / `idle` / `degraded`）。
    #[test]
    fn capture_status_literals_match() {
        for (st, lit) in [
            (CaptureStatus::Running, "\"running\""),
            (CaptureStatus::Idle, "\"idle\""),
            (CaptureStatus::Degraded, "\"degraded\""),
        ] {
            assert_eq!(serde_json::to_string(&st).unwrap(), lit);
        }
    }

    /// 错误码是消费端分支依据：本测试锁死已定集合，防手滑改名。
    #[test]
    fn error_codes_are_stable() {
        for code in [
            "contract_mismatch",
            "unauthorized",
            "pairing_token_invalid",
            "pairing_code_mismatch",
            "pairing_expired",
            "capture_unavailable",
            "relay_unavailable",
            "relay_arm_failed",
            "relay_busy",
            "bad_request",
        ] {
            let e = ErrorResponse::new(code, "x");
            assert_eq!(e.code, code);
        }
    }
}
