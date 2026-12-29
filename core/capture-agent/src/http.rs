//! ADR-226 AD-2：本机 HTTP 服务（契约端点 + 鉴权 + SSE 事件流）。
//!
//! 端点（与 ADR-226 §AD-2 逐条对应）：
//!
//! | 方法与路径 | 鉴权 | 作用 |
//! |---|---|---|
//! | `GET /v1/hello` | 公开 | 发现 + 版本/能力协商（含 `contract_version`） |
//! | `POST /v1/pairing/request` | 公开（仅本机可达） | 生成一次性配对码 + 6 位确认码 |
//! | `POST /v1/pairing/exchange` | 公开（仅本机可达） | 确认码交换 → 长期访问密钥 |
//! | `GET /v1/bootstrap` | Bearer | 全量快照（幂等） |
//! | `GET /v1/events` | Bearer | SSE 事件流（`?after=<seq>` 可续读） |
//!
//! **绑定地址**：默认 `127.0.0.1`（同机消费）。跨机（手机连 PC）需显式设
//! `LOY_AGENT_BIND=0.0.0.0`——此时配对双因子就成为唯一门槛，故强制要求配对
//! （`pairing_required=true`），且 agent 侧必须显示确认码。
//!
//! 版本协商（对齐拍板 P2 失配闸）：`hello` 与所有响应都带 `contract_version`；
//! 消费端发现不一致时应**显式提示「协议不兼容」并停用数据面**，而不是按旧字段读，
//! 本服务同时以 `contract_mismatch` code 主动拒绝不合版本的请求头（见 `x-contract-version`）。

use std::sync::Arc;

use axum::{
    extract::{Path, Query, State},
    http::{HeaderMap, StatusCode},
    response::{
        sse::{Event as SseEvent, KeepAlive, Sse},
        IntoResponse, Response,
    },
    routing::{get, post},
    Json, Router,
};
use futures_util::stream;
use serde::Deserialize;
use tokio::sync::Mutex;
use tower_http::cors::{Any, CorsLayer};

use crate::box_registry::{BoxConfig, BoxRegistry};
use crate::contract::{
    BootstrapResponse, ErrorResponse, HelloResponse, PairingExchangeRequest,
    PairingExchangeResponse, CONTRACT_VERSION,
};
use crate::pairing::{PairingStore, DEFAULT_PAIRING_TTL_SECS};
use crate::source::CaptureSource;
use protocol_wire::pet_box::SnapshotMeta;

/// 服务共享态。
pub struct AgentState {
    pub pairing: Mutex<PairingStore>,
    pub source: Arc<dyn CaptureSource>,
    /// 盒子面：多会话注册表（ADR-426）。采集线程与 HTTP 读面共用同一实例。
    pub boxes: Mutex<BoxRegistry>,
    /// 是否要求配对（默认 true：即使本机也走一次配对，避免"任何本机进程都能读采集真值"）。
    pub pairing_required: bool,
    /// 配对文件的落盘路径（独立盒子应用用；None = 纯内存，重启失效）。
    pub pairs_path: Option<std::path::PathBuf>,
    /// 盒子实时取流状态（None = 未配置采集；"running:<iface>" / "error:<原因>"）。
    pub box_capture: Mutex<Option<String>>,
    /// 取流侧已接受并投递的 TCP 段数（诊断：证明「盒子真的抓到了」）。
    pub capture_frames: std::sync::atomic::AtomicU64,
    /// 取流侧收到的原始链路层帧数（含解不出 TCP 的；用来区分「没抓到」与「抓到了但解析失败」）。
    pub capture_raw_frames: std::sync::atomic::AtomicU64,
    /// 采集运行态（由 /v1/box/capture/start|stop 控制；None = 未运行）。
    pub capture: Mutex<Option<crate::box_app::CaptureRuntime>>,
    /// 盒子数据目录（start/stop 把选择持久化回 loy-box.json 用）。
    pub data_dir: Option<std::path::PathBuf>,
    /// 第二屏对战面板：手机端推送的 panel_snapshot/v2（ADR-426 D3.5）。
    pub battle_panel: Mutex<Option<BattlePanelState>>,
    /// 中继运行态（ADR-587；None = 未布防）。
    pub relay: Mutex<Option<crate::box_app::RelayRuntime>>,
    /// 中继运行态摘要（box_health 用："armed:<iface>→<target>" / "error:<原因>" / None）。
    pub box_relay: Mutex<Option<String>>,
    /// 中继目标 IP（抓包 sink 分向计数的依据；布防期间 Some）。
    pub relay_target: std::sync::RwLock<Option<std::net::Ipv4Addr>>,
    /// 中继 c2s 段数（目标 → 服务器方向）。
    pub relay_c2s: std::sync::atomic::AtomicU64,
    /// 中继 s2c 段数（服务器 → 目标方向；只见 c2s 不见 s2c ⇒ 网关拦截）。
    pub relay_s2c: std::sync::atomic::AtomicU64,
    /// 解码成功帧数（中继状态面板：0 解码 ⇒ 密钥错过提示）。
    pub decode_decoded: std::sync::atomic::AtomicU64,
    /// 不可解密帧数（LiveDecoder 的累计值快照）。
    pub decode_undecryptable: std::sync::atomic::AtomicU64,
    /// 注入时钟（单测可控；生产 = SystemTime）。
    clock: fn() -> u64,
}

impl AgentState {
    pub fn new(source: Arc<dyn CaptureSource>, pairing_required: bool) -> Self {
        Self {
            pairing: Mutex::new(PairingStore::new()),
            source,
            boxes: Mutex::new(BoxRegistry::new(BoxConfig::default())),
            pairing_required,
            pairs_path: None,
            box_capture: Mutex::new(None),
            capture_frames: std::sync::atomic::AtomicU64::new(0),
            capture_raw_frames: std::sync::atomic::AtomicU64::new(0),
            capture: Mutex::new(None),
            data_dir: None,
            battle_panel: Mutex::new(None),
            relay: Mutex::new(None),
            box_relay: Mutex::new(None),
            relay_target: std::sync::RwLock::new(None),
            relay_c2s: std::sync::atomic::AtomicU64::new(0),
            relay_s2c: std::sync::atomic::AtomicU64::new(0),
            decode_decoded: std::sync::atomic::AtomicU64::new(0),
            decode_undecryptable: std::sync::atomic::AtomicU64::new(0),
            clock: now_secs,
        }
    }

    /// 指定盒子数据目录（start/stop 持久化配置用）。
    pub fn with_data_dir(mut self, dir: std::path::PathBuf) -> Self {
        self.data_dir = Some(dir);
        self
    }

    /// 指定配对文件路径（独立盒子应用启动时调用；消费 self 便于在 Arc::new 前配置）。
    pub fn with_pairs_path(mut self, path: std::path::PathBuf) -> Self {
        self.pairs_path = Some(path);
        self
    }

    fn now(&self) -> u64 {
        (self.clock)()
    }
}

/// 当前 unix 秒（生产时钟）。
pub fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 路由表（`main` 与集成测试共用同一份，防两处漂移）。
///
/// CORS：盒子读面要被**浏览器**（Web / Windows 壳 / iOS Safari）直连，故允许任意来源；
/// 真正的门是 Bearer 访问密钥（配对双因子换来的），不是 Origin——没有密钥时
/// 所有 /v1/* 仍返回 401（见 box_endpoints_require_auth）。
pub fn router(state: Arc<AgentState>) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([axum::http::Method::GET, axum::http::Method::POST])
        .allow_headers([
            axum::http::header::AUTHORIZATION,
            axum::http::header::CONTENT_TYPE,
            axum::http::HeaderName::from_static("x-contract-version"),
        ]);
    Router::new()
        // 独立盒子应用自带页面（无鉴权：页面本身不含数据，数据端点仍走 Bearer）
        .route("/", get(box_page))
        .route("/v1/hello", get(hello))
        .route("/v1/pairing/request", post(pairing_request))
        .route("/v1/pairing/exchange", post(pairing_exchange))
        // agent 侧页面轮询：手机发起配对时，PC 屏幕也要能立刻看到那个 6 位码。
        .route("/v1/pairing/pending", get(pairing_pending))
        .route("/v1/bootstrap", get(bootstrap))
        .route("/v1/events", get(events))
        // ADR-426 盒子面（只读；鉴权与契约头同主契约）
        .route("/v1/box/health", get(box_health))
        .route("/v1/box/sessions", get(box_sessions))
        .route("/v1/box/snapshots", get(box_snapshots))
        .route("/v1/box/snapshot/{uid}", get(box_snapshot))
        // 采集控制（写面：必须鉴权）
        .route("/v1/box/capture/ifaces", get(capture_ifaces))
        .route("/v1/box/capture/start", post(capture_start))
        .route("/v1/box/capture/stop", post(capture_stop))
        // ADR-587 盒子中继模式（写面：必须鉴权；状态读取同样走配对门槛）
        .route("/v1/box/relay/status", get(relay_status))
        .route("/v1/box/relay/arm", post(relay_arm))
        .route("/v1/box/relay/disarm", post(relay_disarm))
        // 第二屏对战面板（手机推 → 浏览器看）
        .route("/battle", get(battle_page))
        .route("/v1/battle/panel", get(battle_panel_get).post(battle_panel_push))
        .layer(cors)
        .with_state(state)
}

/// 盒子自带页面（独立应用不依赖主应用前端；将来可换成 web-app 构建产物）。
const BOX_UI_HTML: &str = include_str!("box_ui.html");
/// 第二屏对战面板页（手机推 panel_snapshot/v2，这里只渲染）。
const BATTLE_UI_HTML: &str = include_str!("battle_ui.html");

async fn battle_page() -> Response {
    (
        StatusCode::OK,
        [(axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8")],
        BATTLE_UI_HTML,
    )
        .into_response()
}

async fn box_page() -> Response {
    (
        StatusCode::OK,
        [(axum::http::header::CONTENT_TYPE, "text/html; charset=utf-8")],
        BOX_UI_HTML,
    )
        .into_response()
}

fn err_response(status: StatusCode, code: &str, message: impl Into<String>) -> Response {
    (status, Json(ErrorResponse::new(code, message))).into_response()
}

/// 版本协商：消费端可选带 `x-contract-version` 头；带了且不等 ⇒ 显式失配（不静默降级）。
fn check_contract_header(headers: &HeaderMap) -> Result<(), Response> {
    let Some(raw) = headers.get("x-contract-version").and_then(|v| v.to_str().ok()) else {
        return Ok(()); // 未声明 = 老消费端，按当前版本处理（只读端，可容忍）
    };
    let Ok(client) = raw.trim().parse::<u32>() else {
        return Err(err_response(
            StatusCode::BAD_REQUEST,
            "bad_request",
            format!("x-contract-version 非整数: {raw}"),
        ));
    };
    if client != CONTRACT_VERSION {
        return Err(err_response(
            StatusCode::CONFLICT,
            "contract_mismatch",
            format!(
                "契约版本不兼容：客户端 {client} / agent {CONTRACT_VERSION}（请升级到同版本）"
            ),
        ));
    }
    Ok(())
}

/// 从 `Authorization: Bearer <key>` 取密钥（大小写不敏感的 scheme）。
fn bearer_key(headers: &HeaderMap) -> Option<&str> {
    let raw = headers.get(axum::http::header::AUTHORIZATION)?.to_str().ok()?;
    let (scheme, key) = raw.split_once(' ')?;
    if !scheme.eq_ignore_ascii_case("bearer") {
        return None;
    }
    let key = key.trim();
    (!key.is_empty()).then_some(key)
}

async fn require_auth(state: &AgentState, headers: &HeaderMap) -> Result<(), Response> {
    let Some(key) = bearer_key(headers) else {
        return Err(err_response(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            "缺少 Authorization: Bearer <access_key>",
        ));
    };
    let store = state.pairing.lock().await;
    if store.authorize(key) {
        Ok(())
    } else {
        Err(err_response(
            StatusCode::UNAUTHORIZED,
            "unauthorized",
            "访问密钥无效或已撤销",
        ))
    }
}

async fn hello(State(state): State<Arc<AgentState>>, headers: HeaderMap) -> Response {
    if let Err(resp) = check_contract_header(&headers) {
        return resp;
    }
    let paired = state.pairing.lock().await.paired_clients();
    Json(HelloResponse {
        contract_version: CONTRACT_VERSION,
        agent_version: env!("CARGO_PKG_VERSION").to_string(),
        parser_rev: state.source.parser_rev(),
        pairing_required: state.pairing_required && paired == 0,
        paired_clients: paired,
        capture_state: state.source.state(),
    })
    .into_response()
}

async fn pairing_request(State(state): State<Arc<AgentState>>, headers: HeaderMap) -> Response {
    if let Err(resp) = check_contract_header(&headers) {
        return resp;
    }
    let mut store = state.pairing.lock().await;
    match store.request(state.now(), DEFAULT_PAIRING_TTL_SECS) {
        Ok(resp) => {
            // 确认码要显示在 agent 侧（PC 屏幕/托盘）——这里只打日志供 CLI 模式读取，
            // 图形壳接入时改为事件推给托盘气泡。
            tracing::info!(
                target: "loy::capture_agent",
                "配对请求：确认码 = {}（{}秒内有效）",
                resp.confirm_code,
                DEFAULT_PAIRING_TTL_SECS
            );
            // Windows 控制台按 GBK 渲染 UTF-8 中文会变乱码，中文日志里那串数字常被忽略；
            // 这里额外打一块纯 ASCII 横幅，保证「码」在任何编码下都一眼可见。
            println!(
                "\n========================================\n  PAIRING CODE: {}\n  (valid {}s, enter it on your phone)\n========================================\n",
                resp.confirm_code, DEFAULT_PAIRING_TTL_SECS
            );
            Json(resp).into_response()
        }
        Err(e) => (StatusCode::TOO_MANY_REQUESTS, Json(e)).into_response(),
    }
}

/// 当前待确认配对码（公开端点，与 `POST /v1/pairing/request` 同等可见性：
/// 能调到 request 的调用方本来就能从响应里拿到码，这里只是让**盒子自己的页面**也能显示）。
async fn pairing_pending(State(state): State<Arc<AgentState>>) -> Response {
    let pending = state.pairing.lock().await.pending_code(state.now());
    match pending {
        Some((confirm_code, expires_at)) => Json(serde_json::json!({
            "pending": true,
            "confirm_code": confirm_code,
            "expires_at": expires_at,
        }))
        .into_response(),
        None => Json(serde_json::json!({ "pending": false })).into_response(),
    }
}

async fn pairing_exchange(
    State(state): State<Arc<AgentState>>,
    headers: HeaderMap,
    Json(req): Json<PairingExchangeRequest>,
) -> Response {
    if let Err(resp) = check_contract_header(&headers) {
        return resp;
    }
    let mut store = state.pairing.lock().await;
    match store.exchange(&req, state.now()) {
        Ok(resp) => {
            tracing::info!(
                target: "loy::capture_agent",
                "配对成功：platform={:?}（已配对 {} 台）",
                req.client_platform,
                store.paired_clients()
            );
            // 独立盒子应用：配对成功即刻落盘（只写 SHA-256），重启后免重配。
            if let Some(path) = &state.pairs_path {
                let clients = store.export_clients();
                if let Err(error) = crate::box_app::save_pairs_file(path, &clients) {
                    tracing::warn!(target: "loy::box", "配对文件落盘失败：{error}");
                }
            }
            Json::<PairingExchangeResponse>(resp).into_response()
        }
        Err(e) => {
            let status = match e.code.as_str() {
                "pairing_expired" => StatusCode::GONE,
                "pairing_token_invalid" => StatusCode::NOT_FOUND,
                _ => StatusCode::BAD_REQUEST,
            };
            (status, Json(e)).into_response()
        }
    }
}

async fn bootstrap(State(state): State<Arc<AgentState>>, headers: HeaderMap) -> Response {
    if let Err(resp) = require_auth(&state, &headers).await {
        return resp;
    }
    if let Err(resp) = check_contract_header(&headers) {
        return resp;
    }
    Json::<BootstrapResponse>(state.source.bootstrap()).into_response()
}

/// `GET /v1/events?after=<seq>`：SSE 事件流。
///
/// `after` = 消费端已处理到的序号，agent 跳过 `seq <= after` 的事件（断线续读；
/// 由消费端持久化游标）。**lagged**（消费太慢被通道丢弃）时如实跳号——`seq` 空洞
/// 就是丢事件的可观测证据，不重编号、不伪造补齐（L1-019）。
#[derive(Deserialize)]
struct EventsQuery {
    after: Option<u64>,
}

async fn events(
    State(state): State<Arc<AgentState>>,
    headers: HeaderMap,
    Query(q): Query<EventsQuery>,
) -> Response {
    if let Err(resp) = require_auth(&state, &headers).await {
        return resp;
    }
    if let Err(resp) = check_contract_header(&headers) {
        return resp;
    }
    let after = q.after.unwrap_or(0);
    let rx = state.source.subscribe();
    let body = stream::unfold((rx, after), move |(mut rx, mut cursor)| async move {
        loop {
            match rx.recv().await {
                Ok(ev) => {
                    let seq = ev.seq.unwrap_or(0);
                    if seq <= cursor {
                        continue; // 续读：跳过已消费
                    }
                    cursor = seq;
                    let data = serde_json::to_string(&ev).unwrap_or_default();
                    let out = SseEvent::default().id(seq.to_string()).data(data);
                    return Some((Ok::<_, std::convert::Infallible>(out), (rx, cursor)));
                }
                Err(tokio::sync::broadcast::error::RecvError::Lagged(skipped)) => {
                    // 消费太慢：如实记录跳号，继续（不终止流——采集不该因消费者慢而中断）。
                    tracing::warn!(
                        target: "loy::capture_agent",
                        "事件流消费滞后，丢弃 {skipped} 条（seq 将出现空洞，消费端据此可知丢事件）"
                    );
                    continue;
                }
                Err(tokio::sync::broadcast::error::RecvError::Closed) => return None,
            }
        }
    });
    Sse::new(body)
        .keep_alive(KeepAlive::default())
        .into_response()
}

// ---- 盒子面（ADR-426 D4） ----------------------------------------------------
//
// 只读端点，鉴权与契约头同主契约（未配对不得裸看采集真值）。
// 快照原样复用 PetBoxSnapshot v1（ADR-295，schema_version 不变）；盒子只新增
// 会话/摘要两种列表面，不新造字段口径。

/// 第二屏对战面板的最新一份（手机端推送覆盖式；不落盘）。
pub struct BattlePanelState {
    pub panel: serde_json::Value,
    pub updated_at_ms: u64,
}

/// 盒子面响应统一带 schema 标识：消费端据此拒绝未知结构（不静默按旧字段读）。
const BOX_SCHEMA: &str = "loy-box/v1";

#[derive(serde::Serialize)]
struct BoxHealthResponse {
    schema: &'static str,
    contract_version: u32,
    agent_version: String,
    parser_rev: String,
    capture_state: crate::contract::CaptureStatus,
    /// 盒子实时取流：null = 未配置；running:<iface> / error:<原因>。
    box_capture: Option<String>,
    /// 中继运行态（ADR-587）：null = 未布防；arming / armed:<iface>→<target> / error:<原因>。
    box_relay: Option<String>,
    /// 取流侧已投递的 TCP 段数（0 = 还没有 8195 流量）。
    box_frames: u64,
    /// 取流侧收到的原始链路层帧数（与 box_frames 对照可区分「没抓到」/「抓到了但没解出」）。
    box_raw_frames: u64,
    #[serde(flatten)]
    stats: crate::box_registry::RegistryStats,
}

#[derive(serde::Serialize)]
struct BoxSessionsResponse {
    schema: &'static str,
    sessions: Vec<crate::box_registry::SessionInfo>,
}

#[derive(serde::Serialize)]
struct BoxSnapshotsResponse {
    schema: &'static str,
    snapshots: Vec<crate::box_registry::SnapshotSummary>,
}

/// 鉴权 + 契约版本头（与主契约同两道闸）。
async fn box_guard(state: &AgentState, headers: &HeaderMap) -> Result<(), Response> {
    require_auth(state, headers).await?;
    check_contract_header(headers)
}

fn platform_tag() -> &'static str {
    if cfg!(windows) {
        "windows"
    } else if cfg!(target_os = "android") {
        "android"
    } else {
        "linux"
    }
}

fn snapshot_meta(state: &AgentState, last_seen_ms: u64) -> SnapshotMeta {
    SnapshotMeta {
        // 采集时刻 = 数据最后变化时刻（不是读的时刻）；核心不读时钟，由这里注入。
        captured_at: crate::box_registry::rfc3339_from_ms(last_seen_ms),
        platform: platform_tag().to_string(),
        app_version: env!("CARGO_PKG_VERSION").to_string(),
        parser_rev: state.source.parser_rev(),
    }
}

async fn box_health(State(state): State<Arc<AgentState>>, headers: HeaderMap) -> Response {
    if let Err(resp) = box_guard(&state, &headers).await {
        return resp;
    }
    let stats = state.boxes.lock().await.stats();
    let box_capture = state.box_capture.lock().await.clone();
    let box_relay = state.box_relay.lock().await.clone();
    let box_frames = state.capture_frames.load(std::sync::atomic::Ordering::Relaxed);
    let box_raw_frames = state
        .capture_raw_frames
        .load(std::sync::atomic::Ordering::Relaxed);
    Json(BoxHealthResponse {
        schema: BOX_SCHEMA,
        contract_version: CONTRACT_VERSION,
        agent_version: env!("CARGO_PKG_VERSION").to_string(),
        parser_rev: state.source.parser_rev(),
        capture_state: state.source.state(),
        box_capture,
        box_relay,
        box_frames,
        box_raw_frames,
        stats,
    })
    .into_response()
}

async fn box_sessions(State(state): State<Arc<AgentState>>, headers: HeaderMap) -> Response {
    if let Err(resp) = box_guard(&state, &headers).await {
        return resp;
    }
    let sessions = state.boxes.lock().await.sessions();
    Json(BoxSessionsResponse {
        schema: BOX_SCHEMA,
        sessions,
    })
    .into_response()
}

async fn box_snapshots(State(state): State<Arc<AgentState>>, headers: HeaderMap) -> Response {
    if let Err(resp) = box_guard(&state, &headers).await {
        return resp;
    }
    let snapshots = state.boxes.lock().await.snapshot_summaries();
    Json(BoxSnapshotsResponse {
        schema: BOX_SCHEMA,
        snapshots,
    })
    .into_response()
}

/// GET /v1/box/snapshot/{uid}：某账号的 PetBoxSnapshot v1。
///
/// uid 不是数字 ⇒ 400 bad_request；该账号无数据 ⇒ 404 box_uid_not_found
/// （显式区分「参数错」与「没有这个账号」，不返回空快照冒充已采集）。
async fn box_snapshot(
    State(state): State<Arc<AgentState>>,
    headers: HeaderMap,
    Path(uid_raw): Path<String>,
) -> Response {
    if let Err(resp) = box_guard(&state, &headers).await {
        return resp;
    }
    let Ok(uid) = uid_raw.trim().parse::<u64>() else {
        return err_response(
            StatusCode::BAD_REQUEST,
            "bad_request",
            format!("uid 必须是十进制数字：{uid_raw}"),
        );
    };
    let registry = state.boxes.lock().await;
    let Some(summary) = registry
        .snapshot_summaries()
        .into_iter()
        .find(|summary| summary.uid == uid.to_string())
    else {
        return err_response(
            StatusCode::NOT_FOUND,
            "box_uid_not_found",
            format!("盒子内没有 uid={uid} 的数据（尚未采集或已重置）"),
        );
    };
    let meta = snapshot_meta(&state, summary.last_seen_ms);
    match registry.snapshot(uid, &meta) {
        Some(doc) => Json(doc).into_response(),
        None => err_response(
            StatusCode::NOT_FOUND,
            "box_uid_not_found",
            format!("盒子内没有 uid={uid} 的数据（尚未采集或已重置）"),
        ),
    }
}

// ---- 第二屏对战面板（ADR-426 D3.5）---------------------------------------

const PANEL_SCHEMA_V2: &str = "panel_snapshot/v2";

#[derive(serde::Serialize)]
struct BattlePanelResponse {
    schema: &'static str,
    panel: Option<serde_json::Value>,
    updated_at_ms: Option<u64>,
}

async fn battle_panel_get(State(state): State<Arc<AgentState>>, headers: HeaderMap) -> Response {
    if let Err(resp) = box_guard(&state, &headers).await {
        return resp;
    }
    let guard = state.battle_panel.lock().await;
    Json(BattlePanelResponse {
        schema: PANEL_SCHEMA_V2,
        panel: guard.as_ref().map(|state| state.panel.clone()),
        updated_at_ms: guard.as_ref().map(|state| state.updated_at_ms),
    })
    .into_response()
}

/// 手机端推送面板快照（覆盖式）。只收 panel_snapshot/v2——契约不符显式拒绝，
/// 不猜字段、不按 v1 兼容读（ADR-351 的 v2 已定义向后兼容由生产端负责）。
async fn battle_panel_push(
    State(state): State<Arc<AgentState>>,
    headers: HeaderMap,
    body: String,
) -> Response {
    if let Err(resp) = box_guard(&state, &headers).await {
        return resp;
    }
    let value: serde_json::Value = match serde_json::from_str(&body) {
        Ok(value) => value,
        Err(error) => {
            return err_response(
                StatusCode::BAD_REQUEST,
                "bad_request",
                format!("请求体必须是 JSON：{error}"),
            );
        }
    };
    if value.get("schema").and_then(|schema| schema.as_str()) != Some(PANEL_SCHEMA_V2) {
        return err_response(
            StatusCode::BAD_REQUEST,
            "unsupported_schema",
            format!("只接受 {PANEL_SCHEMA_V2} 面板快照"),
        );
    }
    let updated_at_ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|delta| delta.as_millis() as u64)
        .unwrap_or(0);
    *state.battle_panel.lock().await = Some(BattlePanelState { panel: value, updated_at_ms });
    Json(serde_json::json!({ "ok": true, "updated_at_ms": updated_at_ms })).into_response()
}

// ---- 采集控制（ADR-426：普通用户不再手改 JSON）------------------------------

#[derive(serde::Serialize)]
struct CaptureIfacesResponse {
    schema: &'static str,
    /// 当前运行中的网卡（None = 未采集）。
    current: Option<String>,
    ifaces: Vec<CaptureIface>,
}

#[derive(serde::Serialize)]
struct CaptureIface {
    name: String,
    description: String,
    selected: bool,
}

#[derive(Deserialize)]
struct CaptureStartRequest {
    iface: String,
}

async fn capture_ifaces(State(state): State<Arc<AgentState>>, headers: HeaderMap) -> Response {
    if let Err(resp) = box_guard(&state, &headers).await {
        return resp;
    }
    let current = {
        let runtime = state.capture.lock().await;
        runtime.as_ref().map(|runtime| runtime.iface.clone())
    };
    match crate::capture_win::list_ifaces() {
        Ok(list) => Json(CaptureIfacesResponse {
            schema: BOX_SCHEMA,
            current: current.clone(),
            ifaces: list
                .into_iter()
                .map(|iface| CaptureIface {
                    selected: current.as_deref() == Some(iface.name.as_str()),
                    name: iface.name,
                    description: iface.description,
                })
                .collect(),
        })
        .into_response(),
        Err(error) => err_response(
            StatusCode::SERVICE_UNAVAILABLE,
            "capture_unavailable",
            format!("无法枚举网卡：{error}"),
        ),
    }
}

async fn capture_start(
    State(state): State<Arc<AgentState>>,
    headers: HeaderMap,
    body: String,
) -> Response {
    // 先鉴权再解析 body：否则未配对请求会先拿到 415（暴露「这里有 JSON 端点」且顺序不对）。
    if let Err(resp) = box_guard(&state, &headers).await {
        return resp;
    }
    let req = match serde_json::from_str::<CaptureStartRequest>(&body) {
        Ok(req) => req,
        Err(error) => {
            return err_response(
                StatusCode::BAD_REQUEST,
                "bad_request",
                format!("请求体必须是 JSON：iface 字段；解析失败：{error}"),
            );
        }
    };
    match crate::box_app::start_capture_now(&state, req.iface, true).await {
        Ok(()) => {
            let current = state
                .capture
                .lock()
                .await
                .as_ref()
                .map(|runtime| runtime.iface.clone());
            Json(serde_json::json!({ "schema": BOX_SCHEMA, "box_capture": current.map(|iface| format!("running:{iface}")) }))
                .into_response()
        }
        Err(error) => err_response(StatusCode::BAD_REQUEST, "capture_unavailable", error),
    }
}

async fn capture_stop(State(state): State<Arc<AgentState>>, headers: HeaderMap) -> Response {
    if let Err(resp) = box_guard(&state, &headers).await {
        return resp;
    }
    crate::box_app::stop_capture(&state, true).await;
    Json(serde_json::json!({ "schema": BOX_SCHEMA, "box_capture": serde_json::Value::Null }))
        .into_response()
}

// ---- 盒子中继模式（ADR-587，规划 §4.2 契约）----------------------------------

async fn relay_status(State(state): State<Arc<AgentState>>, headers: HeaderMap) -> Response {
    if let Err(resp) = box_guard(&state, &headers).await {
        return resp;
    }
    let snapshot = crate::box_app::relay_snapshot(&state).await;
    let mut body = serde_json::to_value(&snapshot).unwrap_or(serde_json::Value::Null);
    if let Some(object) = body.as_object_mut() {
        object.insert("schema".to_string(), serde_json::json!(BOX_SCHEMA));
    }
    Json(body).into_response()
}

#[derive(Deserialize)]
struct RelayArmRequest {
    iface: String,
    target_ip: String,
}

async fn relay_arm(
    State(state): State<Arc<AgentState>>,
    headers: HeaderMap,
    body: String,
) -> Response {
    // 先鉴权再解析 body（与采集控制同口径）。
    if let Err(resp) = box_guard(&state, &headers).await {
        return resp;
    }
    let req = match serde_json::from_str::<RelayArmRequest>(&body) {
        Ok(req) => req,
        Err(error) => {
            return err_response(
                StatusCode::BAD_REQUEST,
                "bad_request",
                format!("请求体必须是 JSON：iface / target_ip 字段；解析失败：{error}"),
            );
        }
    };
    match crate::box_app::arm_relay(&state, req.iface, req.target_ip).await {
        Ok(()) => {
            let snapshot = crate::box_app::relay_snapshot(&state).await;
            let mut body = serde_json::to_value(&snapshot).unwrap_or(serde_json::Value::Null);
            if let Some(object) = body.as_object_mut() {
                object.insert("ok".to_string(), serde_json::json!(true));
                object.insert("schema".to_string(), serde_json::json!(BOX_SCHEMA));
            }
            Json(body).into_response()
        }
        Err((code, message)) => {
            let status = match code.as_str() {
                "relay_busy" => StatusCode::CONFLICT,
                "relay_arm_failed" => StatusCode::SERVICE_UNAVAILABLE,
                _ => StatusCode::BAD_REQUEST,
            };
            err_response(status, &code, message)
        }
    }
}

async fn relay_disarm(State(state): State<Arc<AgentState>>, headers: HeaderMap) -> Response {
    if let Err(resp) = box_guard(&state, &headers).await {
        return resp;
    }
    crate::box_app::disarm_relay(&state).await;
    Json(serde_json::json!({ "schema": BOX_SCHEMA, "ok": true })).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::source::StubSource;
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    fn app() -> (Router, Arc<StubSource>) {
        let src = Arc::new(StubSource::new());
        let state = Arc::new(AgentState::new(src.clone(), true));
        (router(state), src)
    }

    async fn body_json(resp: Response) -> serde_json::Value {
        let bytes = axum::body::to_bytes(resp.into_body(), 64 * 1024).await.unwrap();
        serde_json::from_slice(&bytes).unwrap_or(serde_json::Value::Null)
    }

    /// 完整链路：hello → request → exchange → bootstrap（含鉴权失败分支）。
    #[tokio::test]
    async fn full_pairing_then_authenticated_bootstrap() {
        let (app, _src) = app();

        // 1) hello：公开，报契约版本与配对要求。
        let resp = app
            .clone()
            .oneshot(Request::builder().uri("/v1/hello").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let hello = body_json(resp).await;
        assert_eq!(hello["contract_version"], CONTRACT_VERSION);
        assert_eq!(hello["pairing_required"], true);
        assert_eq!(hello["capture_state"], "idle");

        // 2) 未鉴权访问 bootstrap ⇒ 401 unauthorized（稳定 code）。
        let resp = app
            .clone()
            .oneshot(Request::builder().uri("/v1/bootstrap").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(body_json(resp).await["code"], "unauthorized");

        // 3) 发起配对。
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/pairing/request")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let pr = body_json(resp).await;
        let token = pr["pairing_token"].as_str().unwrap().to_string();
        let code = pr["confirm_code"].as_str().unwrap().to_string();

        // 4) 用确认码换密钥。
        let body = serde_json::json!({
            "pairing_token": token,
            "confirm_code": code,
            "client_platform": "windows",
        })
        .to_string();
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/pairing/exchange")
                    .header("content-type", "application/json")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let ex = body_json(resp).await;
        let key = ex["access_key"].as_str().unwrap().to_string();
        assert_eq!(key.len(), 64);

        // 5) 带密钥 ⇒ bootstrap 成功。
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/v1/bootstrap")
                    .header("authorization", format!("Bearer {key}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let boot = body_json(resp).await;
        assert_eq!(boot["contract_version"], CONTRACT_VERSION);
        assert_eq!(boot["capture_state"], "idle");
        assert_eq!(boot["event_seq"], 0);
    }

    /// 契约版本头不匹配 ⇒ 409 contract_mismatch（P2 失配闸的服务端落点）。
    #[tokio::test]
    async fn contract_mismatch_is_explicit() {
        let (app, _src) = app();
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/v1/hello")
                    .header("x-contract-version", "999")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::CONFLICT);
        let v = body_json(resp).await;
        assert_eq!(v["code"], "contract_mismatch");
        assert!(v["message"].as_str().unwrap().contains("999"));
    }

    /// 错确认码 ⇒ 400 pairing_code_mismatch；不存在 token ⇒ 404 pairing_token_invalid。
    #[tokio::test]
    async fn pairing_failures_map_to_distinct_codes() {
        let (app, _src) = app();
        let missing = serde_json::json!({"pairing_token":"nope","confirm_code":"000000"}).to_string();
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/pairing/exchange")
                    .header("content-type", "application/json")
                    .body(Body::from(missing))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        assert_eq!(body_json(resp).await["code"], "pairing_token_invalid");

        // 起一个真配对，用错码。
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/pairing/request")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let pr = body_json(resp).await;
        let token = pr["pairing_token"].as_str().unwrap().to_string();
        let code = pr["confirm_code"].as_str().unwrap();
        let wrong = if code == "000000" { "111111" } else { "000000" };
        let body = serde_json::json!({"pairing_token": token, "confirm_code": wrong}).to_string();
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/pairing/exchange")
                    .header("content-type", "application/json")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        assert_eq!(body_json(resp).await["code"], "pairing_code_mismatch");
    }

    /// 事件流鉴权同样生效（未配对不得裸看采集真值）。
    #[tokio::test]
    async fn events_requires_auth() {
        let (app, _src) = app();
        let resp = app
            .oneshot(Request::builder().uri("/v1/events").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    // ---- 盒子面（ADR-426 D4）------------------------------------------------

    use crate::box_registry::SessionKey;
    use protocol_wire::pet_box::{PayloadScan, PlayerProfile};
    use std::time::{Duration, UNIX_EPOCH};

    /// 走完整配对流程换长期密钥（盒子端点与主契约同鉴权）。
    async fn pair(app: &Router) -> String {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/pairing/request")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let pr = body_json(resp).await;
        let body = serde_json::json!({
            "pairing_token": pr["pairing_token"],
            "confirm_code": pr["confirm_code"],
            "client_platform": "windows",
        })
        .to_string();
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/pairing/exchange")
                    .header("content-type", "application/json")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        body_json(resp).await["access_key"]
            .as_str()
            .expect("配对应返回 access_key")
            .to_string()
    }

    fn test_session() -> SessionKey {
        SessionKey::new(
            "192.168.137.20:40100".parse().unwrap(),
            "10.0.0.1:8195".parse().unwrap(),
        )
    }

    fn profile_scan(uid: u64) -> PayloadScan {
        PayloadScan {
            profiles: vec![PlayerProfile {
                uid,
                account: format!("{uid:010}"),
                name: "tester".to_string(),
            }],
            ..PayloadScan::default()
        }
    }

    /// 采集控制是写面：未配对一律 401（不能只靠「本机」当权限）。
    #[tokio::test]
    async fn capture_endpoints_require_auth() {
        let (app, _src) = app();
        for (method, uri) in [
            ("GET", "/v1/box/capture/ifaces"),
            ("POST", "/v1/box/capture/start"),
            ("POST", "/v1/box/capture/stop"),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(uri)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::UNAUTHORIZED, "{uri}");
        }
    }

    /// 网卡不存在 => 400 capture_unavailable（可读原因），停止是幂等的。
    #[tokio::test]
    async fn capture_start_rejects_unknown_iface_and_stop_is_idempotent() {
        let (app, _src) = app();
        let key = pair(&app).await;
        let body = serde_json::json!({
            "iface": "\\Device\\NPF_{00000000-0000-0000-0000-000000000000}"
        })
        .to_string();
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/box/capture/start")
                    .header("authorization", format!("Bearer {key}"))
                    .header("content-type", "application/json")
                    .body(Body::from(body))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        assert_eq!(body_json(resp).await["code"], "capture_unavailable");

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/box/capture/stop")
                    .header("authorization", format!("Bearer {key}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
    }

    /// 枚举网卡：装了 Npcap => 200 + 数组；没装 => 503 + 稳定 code（两种都算如实）。
    #[tokio::test]
    async fn capture_ifaces_is_explicit_about_availability() {
        let (app, _src) = app();
        let key = pair(&app).await;
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/v1/box/capture/ifaces")
                    .header("authorization", format!("Bearer {key}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = resp.status();
        let body = body_json(resp).await;
        if status == StatusCode::OK {
            assert!(body["ifaces"].is_array());
        } else {
            assert_eq!(status, StatusCode::SERVICE_UNAVAILABLE);
            assert_eq!(body["code"], "capture_unavailable");
        }
    }

    /// 第二屏页面：公开可打开（只是壳），数据接口仍要 Bearer。
    #[tokio::test]
    async fn battle_page_is_served_without_auth() {
        let (app, _src) = app();
        let resp = app
            .oneshot(Request::builder().uri("/battle").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), 256 * 1024).await.unwrap();
        assert!(String::from_utf8_lossy(&bytes).contains("第二屏"));
    }

    /// 面板推送：必须鉴权；只收 panel_snapshot/v2；推完能读回。
    #[tokio::test]
    async fn battle_panel_push_and_get() {
        let (app, _src) = app();
        let key = pair(&app).await;
        let auth = format!("Bearer {key}");

        // 未鉴权
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/battle/panel")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        // 契约不符
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/battle/panel")
                    .header("authorization", auth.clone())
                    .body(Body::from(r#"{"schema":"panel_snapshot/v1"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        assert_eq!(body_json(resp).await["code"], "unsupported_schema");

        // 正常推送 + 读回
        let panel = serde_json::json!({
            "schema": "panel_snapshot/v2",
            "epoch": 3,
            "turn": { "value": 5, "source": "protocol", "reason": null },
            "my": { "slots": [] },
            "enemy": { "slots": [], "speedLine": { "value": "速 120", "source": "protocol", "reason": null } },
            "damageRatioLines": { "value": [{ "text": "敌 1: 35%" }], "source": "engine", "reason": null },
            "rounds": { "value": null, "source": "none", "reason": "rounds_unavailable" },
            "advisorLine": { "value": "先手压血线", "source": "engine", "reason": null },
            "gaps": ["enemy:1:identity_unavailable"]
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/battle/panel")
                    .header("authorization", auth.clone())
                    .body(Body::from(panel.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/v1/battle/panel")
                    .header("authorization", auth)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = body_json(resp).await;
        assert_eq!(body["schema"], "panel_snapshot/v2");
        assert_eq!(body["panel"]["epoch"], 3);
        assert_eq!(body["panel"]["advisorLine"]["value"], "先手压血线");
        assert!(body["updated_at_ms"].as_u64().unwrap_or(0) > 0);
    }

    /// 独立盒子应用自带页面：GET / 200 且不要求鉴权（页面只是壳，数据仍要密钥）。
    #[tokio::test]
    async fn box_page_is_served_without_auth() {
        let (app, _src) = app();
        let resp = app
            .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = axum::body::to_bytes(resp.into_body(), 256 * 1024).await.unwrap();
        let text = String::from_utf8_lossy(&bytes);
        assert!(text.contains("洛奕盒子"), "页面应含产品名");
        assert!(text.contains("/v1/pairing/request"), "页面应能发起配对");
    }

    /// 浏览器直连盒子需要 CORS 预检通过（门是 Bearer，不是 Origin）。
    #[tokio::test]
    async fn cors_preflight_is_allowed() {
        let (app, _src) = app();
        let resp = app
            .oneshot(
                Request::builder()
                    .method("OPTIONS")
                    .uri("/v1/box/sessions")
                    .header("origin", "http://192.168.137.9:5173")
                    .header("access-control-request-method", "GET")
                    .header("access-control-request-headers", "authorization")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(resp.status().is_success(), "预检应 2xx，实际 {}", resp.status());
        assert_eq!(
            resp.headers()
                .get("access-control-allow-origin")
                .and_then(|v| v.to_str().ok()),
            Some("*")
        );
    }

    /// 盒子端点未配对 ⇒ 401（与主契约同一道闸，不给后门）。
    #[tokio::test]
    async fn box_endpoints_require_auth() {
        let (app, _src) = app();
        for uri in ["/v1/box/health", "/v1/box/sessions", "/v1/box/snapshots", "/v1/box/snapshot/1"] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(body_json(resp).await["code"], "unauthorized", "{uri}");
        }
    }

    /// 采集侧写入注册表 ⇒ 三个只读端点看到同一份数据（会话/摘要/快照）。
    #[tokio::test]
    async fn box_snapshot_roundtrip() {
        let src = Arc::new(StubSource::new());
        let state = Arc::new(AgentState::new(src, true));
        let app = router(state.clone());

        // 采集线程的等价动作：一帧档案（宠物帧同理，这里只验身份与读面接线）。
        state
            .boxes
            .lock()
            .await
            .on_scan(
                test_session(),
                profile_scan(123456),
                UNIX_EPOCH + Duration::from_secs(1000),
            );

        let key = pair(&app).await;

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/v1/box/health")
                    .header("authorization", format!("Bearer {key}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let health = body_json(resp).await;
        assert_eq!(health["schema"], "loy-box/v1");
        assert_eq!(health["sessions"], 1);
        assert_eq!(health["bound_sessions"], 1);
        assert_eq!(health["uids"], 1);

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/v1/box/sessions")
                    .header("authorization", format!("Bearer {key}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let sessions = body_json(resp).await;
        assert_eq!(sessions["sessions"][0]["uid"], "123456");
        assert_eq!(sessions["sessions"][0]["bound"], true);

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/v1/box/snapshots")
                    .header("authorization", format!("Bearer {key}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let snapshots = body_json(resp).await;
        assert_eq!(snapshots["snapshots"][0]["uid"], "123456");
        assert_eq!(snapshots["snapshots"][0]["pet_count"], 0);

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/v1/box/snapshot/123456")
                    .header("authorization", format!("Bearer {key}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let doc = body_json(resp).await;
        assert_eq!(doc["schema_version"], 1);
        assert_eq!(doc["game"]["uid"], "123456");
        assert_eq!(doc["captured_at"], "1970-01-01T00:16:40Z");
    }

    /// 参数错与「没有这个账号」必须分开报（不拿空快照冒充已采集）。
    #[tokio::test]
    async fn box_snapshot_errors_are_explicit() {
        let (app, _src) = app();
        let key = pair(&app).await;

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/v1/box/snapshot/not-a-number")
                    .header("authorization", format!("Bearer {key}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        assert_eq!(body_json(resp).await["code"], "bad_request");

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/v1/box/snapshot/999999")
                    .header("authorization", format!("Bearer {key}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
        assert_eq!(body_json(resp).await["code"], "box_uid_not_found");
    }

    // ---- 盒子中继模式（ADR-587）--------------------------------------------

    /// 中继端点是写面/状态面：未配对一律 401（与盒子其余端点同闸，无后门）。
    #[tokio::test]
    async fn relay_endpoints_require_auth() {
        let (app, _src) = app();
        for (method, uri) in [
            ("GET", "/v1/box/relay/status"),
            ("POST", "/v1/box/relay/arm"),
            ("POST", "/v1/box/relay/disarm"),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method)
                        .uri(uri)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::UNAUTHORIZED, "{uri}");
            assert_eq!(body_json(resp).await["code"], "unauthorized", "{uri}");
        }
    }

    /// 布防请求先鉴权再解析 body：未配对的坏 body 也是 401（不暴露 400/415）。
    #[tokio::test]
    async fn relay_arm_auth_before_body() {
        let (app, _src) = app();
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/box/relay/arm")
                    .header("content-type", "application/json")
                    .body(Body::from("{ not json"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    }

    /// 状态端点契约形状：未布防时 armed=false、字段如实为空、候选为数组；撤防幂等。
    #[tokio::test]
    async fn relay_status_shape_and_disarm_idempotent() {
        let (app, _src) = app();
        let key = pair(&app).await;

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/v1/box/relay/status")
                    .header("authorization", format!("Bearer {key}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let status = body_json(resp).await;
        assert_eq!(status["schema"], "loy-box/v1");
        assert_eq!(status["armed"], false);
        assert_eq!(status["arming"], false);
        assert_eq!(status["forwarding"], false);
        assert_eq!(status["c2s_segments"], 0);
        assert_eq!(status["s2c_segments"], 0);
        assert!(status["candidates"].is_array(), "候选列表恒为数组（可为空）");
        assert_eq!(status["degraded_reason"], serde_json::Value::Null);

        // 坏 body（缺字段）⇒ 400 bad_request（已配对语境下才轮到解析）。
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/box/relay/arm")
                    .header("authorization", format!("Bearer {key}"))
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"iface":"x"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        assert_eq!(body_json(resp).await["code"], "bad_request");

        // 撤防幂等：未布防时撤防也 200 ok。
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/v1/box/relay/disarm")
                    .header("authorization", format!("Bearer {key}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(body_json(resp).await["ok"], true);
    }

    /// health 响应带 box_relay 字段（未布防 = null；加法兼容）。
    #[tokio::test]
    async fn box_health_exposes_relay_field() {
        let (app, _src) = app();
        let key = pair(&app).await;
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/v1/box/health")
                    .header("authorization", format!("Bearer {key}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let health = body_json(resp).await;
        assert_eq!(health["box_relay"], serde_json::Value::Null);
    }
}
