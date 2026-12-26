//! per-battle 战斗账本 writer（契约 `battle_ledger/v1`）。
//!
//! 口径（`docs/设计_战斗账本与分歧台账契约_v1.md`）：
//! - **只追加**：每局一个 NDJSON + `raw/` 原始 proto 区；不覆盖、不滚动。
//! - **事实/解释分离**：raw 是协议真值；`event` 是当前解析器的解释（带 `parser_rev`）。
//! - **版本戳**：header 带 `engine_rev/data_rev/parser_rev`；缺版本的数据不得进训练金标准。
//! - **不猜**：帧钟缺失不写记录（不填 0）；解析失败保留 raw，不静默丢。
//!
//! 边界：本模块只做落盘与状态发布，不解释协议语义；解析仍在 `pipeline`。
//! 线程：writer 由采集线程独占；跨线程只读 [`current_info`]（状态快照）。
//!
//! 已知限制（v1）：
//! - `round_no` = 采集侧回合机真值（`0x131a` 最后观测 `turn`；尚无回合观测 ⇒ 0）。
//!   ADR-433 D5 前该字段恒 0（假值）；权威的「动作归属回合」仍由收束事件重建
//!   （`battle-server::truth_replay`），本字段只回答「这条事件发生在第几回合附近」。
//! - 不写 `snapshot` / `advice`：引擎投影与建议在主窗 wasm/TS 侧；后续由主窗补写或离线重放生成。
//! - `data_rev` 当前为 `seed_db@app-<版本>`：种子库随应用构建分发，暂以应用版本为代理；
//!   种子库热更独立于应用版本时应升级为真实数据版本戳。

use std::fs::{self, File};
use std::io::{BufWriter, Seek, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::Serialize;
use serde_json::{json, Map, Value};
use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

pub(crate) const LEDGER_SCHEMA: &str = "battle_ledger/v1";

/// 单帧 raw 上限（proto 区实测远小于此；异常帧直接截断并记 note，不撑爆磁盘）。
const MAX_RAW_BYTES: usize = 2 * 1024 * 1024;

/// 当前/最近一局的账本状态（Tauri 命令与前端反馈共用）。
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerInfo {
    pub active: bool,
    pub ledger_id: Option<String>,
    pub battle_id: Option<String>,
    pub path: Option<String>,
    pub seq: u64,
    pub raw_count: u32,
    pub started_at: Option<String>,
    /// ADR-172：报错聚类版本戳（与账本 header 同口径；无活跃局也返回当前构建值）。
    pub engine_rev: Option<String>,
    pub data_rev: Option<String>,
    pub parser_rev: Option<String>,
}

/// 账本 zip 上传包信息（`battle_ledger_export_zip` / `battle_ledger_upload` 回执）。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LedgerZipInfo {
    pub ledger_id: String,
    pub battle_id: Option<String>,
    pub path: String,
    pub size_bytes: u64,
    pub sha256: String,
    pub include_raw: bool,
    pub files: usize,
}

/// raw 引用（事件记录里的 `raw_ref`）。
#[derive(Clone, Debug)]
pub(crate) struct RawRef {
    pub raw_id: String,
    pub offset: u64,
    pub len: u64,
}

impl RawRef {
    fn to_json(&self) -> Value {
        json!({ "raw_id": self.raw_id, "offset": self.offset, "len": self.len })
    }
}

struct ActiveBattle {
    ledger_id: String,
    dir: PathBuf,
    writer: BufWriter<File>,
    seq: u64,
    raw_count: u32,
    battle_id: Option<String>,
    started_at: String,
    /// ADR-218 B3/D3（2026-10-30）：RTR 事件流（去 token 的解码事件子集；上限 = 服务端
    /// `MAX_EVENTS` 同界 4000，超出丢弃并标 `truncated`）。finish 时组装快照入 truth slot。
    truth_events: Vec<Value>,
    truth_truncated: bool,
    /// 本局 settle 记录值（write_settle 时克隆；快照用）。
    truth_settle: Option<Value>,
}

/// ADR-218 B3：RTR 快照 slot（采集线程独占 writer，跨线程按 cache-slot 惯例取走；
/// take 语义 = 一次一局，TS 结算时消费并上传 `POST /battle-truth`）。
static TRUTH_SLOT: OnceLock<Mutex<Option<Value>>> = OnceLock::new();

pub(crate) fn store_truth_snapshot(v: Value) {
    let slot = TRUTH_SLOT.get_or_init(|| Mutex::new(None));
    *slot.lock().unwrap_or_else(|e| e.into_inner()) = Some(v);
}

/// 取走上一局的 RTR 快照（无 = None；take 后置空，防重传）。
pub fn take_truth_snapshot() -> Option<Value> {
    let slot = TRUTH_SLOT.get_or_init(|| Mutex::new(None));
    slot.lock().unwrap_or_else(|e| e.into_inner()).take()
}

/// 账本 writer。`root` = `app_data_dir()/battle_ledger`。
pub(crate) struct LedgerWriter {
    root: PathBuf,
    active: Option<ActiveBattle>,
}

fn status_slot() -> &'static Mutex<LedgerInfo> {
    static SLOT: OnceLock<Mutex<LedgerInfo>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(LedgerInfo::default()))
}

/// 视觉证据 manifest 追加锁（结算立即/延迟截屏可能并发）。
static VISION_LOCK: Mutex<()> = Mutex::new(());

/// 视觉证据落盘结果（Tauri 命令返回给前端诊断）。
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisionResult {
    pub ledger_id: String,
    pub battle_id: Option<String>,
    pub raw_id: String,
    pub path: String,
    pub sha256: String,
    pub width: u32,
    pub height: u32,
    /// true = 同一 sha256+screen 已存在，未重复写盘。
    pub deduped: bool,
}

/// 当前账本状态（无锁快照；Tauri 命令 / 前端反馈读取）。
pub fn current_info() -> LedgerInfo {
    let mut info = status_slot().lock().unwrap_or_else(|e| e.into_inner()).clone();
    // ADR-172：即使本局尚未建账本，也返回当前构建版本戳——报错聚类必须有版本上下文
    //（不同构建的同一现象不能混为一个簇）。
    info.engine_rev
        .get_or_insert_with(|| format!("loy-showdown-desktop@{}", env!("CARGO_PKG_VERSION")));
    info.data_rev
        .get_or_insert_with(|| format!("seed_db@app-{}", env!("CARGO_PKG_VERSION")));
    info.parser_rev.get_or_insert_with(parser_rev);
    info
}

fn publish(info: LedgerInfo) {
    *status_slot().lock().unwrap_or_else(|e| e.into_inner()) = info;
}

fn publish_from(active: &ActiveBattle, is_active: bool) {
    publish(LedgerInfo {
        active: is_active,
        ledger_id: Some(active.ledger_id.clone()),
        battle_id: active.battle_id.clone(),
        path: Some(active.dir.join(format!("{}.ndjson", active.ledger_id)).to_string_lossy().to_string()),
        seq: active.seq,
        raw_count: active.raw_count,
        started_at: Some(active.started_at.clone()),
        engine_rev: Some(format!("loy-showdown-desktop@{}", env!("CARGO_PKG_VERSION"))),
        data_rev: Some(format!("seed_db@app-{}", env!("CARGO_PKG_VERSION"))),
        parser_rev: Some(parser_rev()),
    });
}

fn now_ms() -> u128 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn new_ledger_id() -> String {
    static SEQ: AtomicU64 = AtomicU64::new(0);
    let n = SEQ.fetch_add(1, Ordering::Relaxed);
    format!("ledger_{}_{}_{}", now_ms(), std::process::id(), n)
}

/// 解析器版本戳：crate 版本 + 应用构建版本（同 crate 多构建可区分）。
fn parser_rev() -> String {
    format!("protocol-wire@{}@app-{}", protocol_wire::CRATE_VERSION, env!("CARGO_PKG_VERSION"))
}

/// DBT-DATA-043：raw 上传确认回执文件名（放在 `battle_ledger/<ledger_id>/`）。
pub const RAW_UPLOAD_RECEIPT_FILE: &str = "raw_upload_receipt.json";

fn valid_ledger_id(ledger_id: &str) -> bool {
    !ledger_id.is_empty()
        && !ledger_id.contains("..")
        && !ledger_id.contains('/')
        && !ledger_id.contains('\\')
        && ledger_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

/// DBT-DATA-043：仅在服务端确认「本次上传含 raw」成功后，清理该局本地 `raw/*.bin`。
///
/// 口径：
/// - 调用前必须已有服务端 `accepted=true` 响应；本函数再次校验；
/// - 只删 `raw/` 下 `.bin`/`.tmp`，保留 NDJSON / vision / timeline / manifest；
/// - 删的是**已上传副本**，不是唯一副本；no-raw / 未确认 / 活跃局一律不调；
/// - 幂等：raw 已不存在仍写回执（removed_files=0）；回执原子落盘。
pub fn prune_raw_after_confirmed_upload(
    root: &Path,
    ledger_id: &str,
    server_response: &Value,
) -> Result<Value, String> {
    if !valid_ledger_id(ledger_id) {
        return Err(format!("非法 ledger_id：{ledger_id}"));
    }
    if server_response.get("accepted").and_then(|v| v.as_bool()) != Some(true) {
        return Err("服务端响应未确认 accepted=true，拒绝清理本地 raw".to_string());
    }
    let dir = root.join(ledger_id);
    if !dir.is_dir() {
        return Err(format!("账本目录不存在：{}", dir.display()));
    }
    let raw_dir = dir.join("raw");
    let raw_present_before = raw_dir.is_dir();
    let mut removed_files = 0u64;
    let mut removed_bytes = 0u64;
    let mut remove_errors: Vec<String> = Vec::new();
    if raw_present_before {
        match fs::read_dir(&raw_dir) {
            Ok(rd) => {
                for entry in rd.flatten() {
                    let path = entry.path();
                    let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
                    if !matches!(ext, "bin" | "tmp") {
                        continue;
                    }
                    let meta = match entry.metadata() {
                        Ok(m) => m,
                        Err(e) => {
                            remove_errors.push(format!("{}: {e}", path.display()));
                            continue;
                        }
                    };
                    if !meta.is_file() {
                        continue;
                    }
                    let len = meta.len();
                    match fs::remove_file(&path) {
                        Ok(()) => {
                            removed_files += 1;
                            removed_bytes += len;
                        }
                        Err(e) => remove_errors.push(format!("{}: {e}", path.display())),
                    }
                }
            }
            Err(e) => remove_errors.push(format!("{}: {e}", raw_dir.display())),
        }
        let _ = fs::remove_dir(&raw_dir);
    }
    let receipt = json!({
        "schema": "ledger_raw_upload_receipt/v1",
        "ledger_id": ledger_id,
        "uploaded_at": chrono::Utc::now().to_rfc3339(),
        "include_raw": true,
        "server_response": server_response,
        "raw_present_before": raw_present_before,
        "removed_files": removed_files,
        "removed_bytes": removed_bytes,
        "remove_errors": remove_errors,
        "preserved": ["ndjson", "manifest", "vision", "timeline"],
        "note": "仅在服务端确认 include_raw=true 上传成功后清理本地 raw；删的是已上传副本，不是唯一副本；NDJSON/vision/timeline 保留"
    });
    let receipt_path = dir.join(RAW_UPLOAD_RECEIPT_FILE);
    let tmp_path = dir.join(format!("{RAW_UPLOAD_RECEIPT_FILE}.tmp"));
    fs::write(&tmp_path, serde_json::to_string_pretty(&receipt).unwrap_or_default())
        .map_err(|e| format!("写 raw 上传回执失败 {}: {e}", tmp_path.display()))?;
    fs::rename(&tmp_path, &receipt_path)
        .map_err(|e| format!("回执 rename 失败 {}: {e}", receipt_path.display()))?;
    Ok(receipt)
}

/// DBT-DATA-043：本地 `battle_ledger` 目录总占用上限（默认 2 GiB；可用
/// `LOY_LEDGER_LOCAL_CAP_BYTES` 覆盖；0 = 不启用）。普通对局不上传 raw，本地按此上限
/// 淘汰最旧账本的 raw（保留 NDJSON/vision/timeline/manifest；最新一局受保护）。
pub const DEFAULT_LEDGER_LOCAL_CAP_BYTES: u64 = 2 * 1024 * 1024 * 1024;
/// 本地上限清理回执（写在被清理账本目录内）。
pub const RAW_LOCAL_CAP_RECEIPT_FILE: &str = "raw_retention.json";

pub fn ledger_local_cap_bytes() -> u64 {
    std::env::var("LOY_LEDGER_LOCAL_CAP_BYTES")
        .ok()
        .and_then(|s| s.trim().parse::<u64>().ok())
        .unwrap_or(DEFAULT_LEDGER_LOCAL_CAP_BYTES)
}

fn dir_size_bytes(path: &Path) -> u64 {
    let Ok(meta) = fs::symlink_metadata(path) else {
        return 0;
    };
    if meta.file_type().is_file() {
        return meta.len();
    }
    if !meta.file_type().is_dir() {
        return 0;
    }
    let mut total = 0u64;
    if let Ok(rd) = fs::read_dir(path) {
        for entry in rd.flatten() {
            total = total.saturating_add(dir_size_bytes(&entry.path()));
        }
    }
    total
}

/// DBT-DATA-043：强制本地账本上限；按（NDJSON mtime, ledger_id）从旧到新清理 raw/*.bin|tmp，
/// 直到总占用 <= cap_bytes 或没有可清理 raw；始终保护最新一局 + `protect_ledger_id`。
pub fn enforce_local_ledger_cap(
    root: &Path,
    cap_bytes: u64,
    protect_ledger_id: Option<&str>,
) -> Result<Value, String> {
    if cap_bytes == 0 {
        return Ok(json!({ "schema": "ledger_local_cap/v1", "enabled": false, "cap_bytes": 0 }));
    }
    if !root.is_dir() {
        return Ok(json!({
            "schema": "ledger_local_cap/v1", "enabled": true, "cap_bytes": cap_bytes,
            "before_bytes": 0, "after_bytes": 0, "pruned_ledgers": 0, "removed_files": 0, "removed_bytes": 0,
            "pruned_ids": [],
        }));
    }
    let mut rows: Vec<(PathBuf, String, SystemTime, u64)> = Vec::new();
    let mut total = 0u64;
    for entry in fs::read_dir(root).map_err(|e| format!("读账本根失败 {}: {e}", root.display()))?.flatten() {
        let Ok(ft) = entry.file_type() else { continue };
        if !ft.is_dir() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        // 只处理 ledger_* 目录，避免误伤 root 下其它目录（如 evidence_outbox）。
        if !name.starts_with("ledger_") || !valid_ledger_id(&name) {
            continue;
        }
        let path = entry.path();
        let size = dir_size_bytes(&path);
        total = total.saturating_add(size);
        // 用 NDJSON 的 mtime 排序（raw 清理会改目录 mtime，不能用作稳定时序/最新保护）。
        let ndjson_mtime = fs::metadata(path.join(format!("{name}.ndjson")))
            .and_then(|m| m.modified())
            .unwrap_or_else(|_| entry.metadata().and_then(|m| m.modified()).unwrap_or(UNIX_EPOCH));
        rows.push((path, name, ndjson_mtime, size));
    }
    let before = total;
    if rows.is_empty() || total <= cap_bytes {
        return Ok(json!({
            "schema": "ledger_local_cap/v1", "enabled": true, "cap_bytes": cap_bytes,
            "before_bytes": before, "after_bytes": total,
            "pruned_ledgers": 0, "removed_files": 0, "removed_bytes": 0, "pruned_ids": [],
        }));
    }
    rows.sort_by(|a, b| a.2.cmp(&b.2).then_with(|| a.1.cmp(&b.1)));
    let newest_id = rows.last().map(|r| r.1.clone());
    let mut pruned_ids: Vec<String> = Vec::new();
    let mut removed_files_total = 0u64;
    let mut removed_bytes_total = 0u64;
    let mut remove_errors: Vec<String> = Vec::new();
    for (dir, name, _mtime, _size) in rows {
        if total <= cap_bytes {
            break;
        }
        if name == newest_id.as_deref().unwrap_or("") || protect_ledger_id == Some(name.as_str()) {
            continue;
        }
        let raw_dir = dir.join("raw");
        if !raw_dir.is_dir() {
            continue;
        }
        let mut removed_files = 0u64;
        let mut removed_bytes = 0u64;
        if let Ok(rd) = fs::read_dir(&raw_dir) {
            for entry in rd.flatten() {
                let path = entry.path();
                let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("");
                if !matches!(ext, "bin" | "tmp") {
                    continue;
                }
                let Ok(meta) = entry.metadata() else { continue };
                if !meta.is_file() {
                    continue;
                }
                let len = meta.len();
                match fs::remove_file(&path) {
                    Ok(()) => {
                        removed_files += 1;
                        removed_bytes += len;
                    }
                    Err(e) => remove_errors.push(format!("{}: {e}", path.display())),
                }
            }
        }
        if removed_files == 0 {
            continue;
        }
        let _ = fs::remove_dir(&raw_dir);
        total = total.saturating_sub(removed_bytes);
        removed_files_total += removed_files;
        removed_bytes_total += removed_bytes;
        pruned_ids.push(name.clone());
        let receipt = json!({
            "schema": "ledger_raw_local_cap/v1",
            "reason": "local_cap",
            "pruned_at": chrono::Utc::now().to_rfc3339(),
            "cap_bytes": cap_bytes,
            "removed_files": removed_files,
            "removed_bytes": removed_bytes,
            "total_after_bytes": total,
            "preserved": ["ndjson", "vision", "timeline", "manifest"],
            "note": "本地账本总占用超过上限，按最旧优先清理 raw；仅本地保留策略，不代表已上传；NDJSON/vision/timeline 保留"
        });
        let rp = dir.join(RAW_LOCAL_CAP_RECEIPT_FILE);
        let tmp = dir.join(format!("{RAW_LOCAL_CAP_RECEIPT_FILE}.tmp"));
        if let Err(e) = fs::write(&tmp, serde_json::to_string_pretty(&receipt).unwrap_or_default())
            .and_then(|_| fs::rename(&tmp, &rp))
        {
            remove_errors.push(format!("回执写入失败 {}: {e}", rp.display()));
        }
    }
    Ok(json!({
        "schema": "ledger_local_cap/v1",
        "enabled": true,
        "cap_bytes": cap_bytes,
        "before_bytes": before,
        "after_bytes": total,
        "pruned_ledgers": pruned_ids.len(),
        "removed_files": removed_files_total,
        "removed_bytes": removed_bytes_total,
        "pruned_ids": pruned_ids,
        "remove_errors": remove_errors,
    }))
}

fn enforce_local_ledger_cap_best_effort(root: &Path, protect_ledger_id: Option<&str>) {
    let cap = ledger_local_cap_bytes();
    match enforce_local_ledger_cap(root, cap, protect_ledger_id) {
        Ok(r) => {
            let n = r.get("removed_files").and_then(|v| v.as_u64()).unwrap_or(0);
            if n > 0 {
                let bytes = r.get("removed_bytes").and_then(|v| v.as_u64()).unwrap_or(0);
                log::info!(
                    "[ledger] DBT-DATA-043 本地上限清理 raw：ledgers={} files={} bytes={} before={} after={} cap={}",
                    r.get("pruned_ledgers").and_then(|v| v.as_u64()).unwrap_or(0),
                    n,
                    bytes,
                    r.get("before_bytes").and_then(|v| v.as_u64()).unwrap_or(0),
                    r.get("after_bytes").and_then(|v| v.as_u64()).unwrap_or(0),
                    cap
                );
            }
        }
        Err(e) => log::warn!("[ledger] DBT-DATA-043 本地上限清理失败（不阻断对局）：{e}"),
    }
}

impl LedgerWriter {
    pub(crate) fn new(root: PathBuf) -> Self {
        let _ = fs::create_dir_all(&root);
        enforce_local_ledger_cap_best_effort(&root, None);
        Self { root, active: None }
    }

    /// 开新局：若已有活跃局，先以 `new_game` 收尾；再建新目录/文件与 header。
    pub(crate) fn start_new_battle(&mut self, t_wall_us: u64) -> Result<(), String> {
        if self.active.is_some() {
            self.finish("new_game");
        }
        let ledger_id = new_ledger_id();
        let dir = self.root.join(&ledger_id);
        fs::create_dir_all(dir.join("raw"))
            .map_err(|e| format!("创建账本目录失败 {}: {e}", dir.display()))?;
        let path = dir.join(format!("{ledger_id}.ndjson"));
        let file = File::create(&path).map_err(|e| format!("创建账本文件失败 {}: {e}", path.display()))?;
        let started_at = chrono::Utc::now().to_rfc3339();
        let mut active = ActiveBattle {
            ledger_id,
            dir,
            writer: BufWriter::new(file),
            seq: 0,
            raw_count: 0,
            battle_id: None,
            started_at,
            truth_events: Vec::new(),
            truth_truncated: false,
            truth_settle: None,
        };
        let header = json!({
            "schema": LEDGER_SCHEMA,
            "seq": 0,
            "kind": "header",
            "ledger_id": active.ledger_id.clone(),
            "t_wall_us": t_wall_us,
            "created_at": active.started_at.clone(),
            "platform": "windows",
            "app_version": env!("CARGO_PKG_VERSION"),
            "transport": "pcap",
            "raw_retention": "full",
            "rng_mode": "observed",
            "engine_rev": format!("loy-showdown-desktop@{}", env!("CARGO_PKG_VERSION")),
            "data_rev": format!("seed_db@app-{}", env!("CARGO_PKG_VERSION")),
            "parser_rev": parser_rev(),
            "model_rev": "n/a",
            "evidence_tier": "A",
            "capabilities": { "protocol": true, "vision": false, "manual": true },
            "roster": { "status": "partial", "my": [], "enemy": [] },
            "privacy": { "redaction_applied": true }
        });
        write_line(&mut active.writer, &header)?;
        active.seq = 1;
        active.writer.flush().map_err(|e| format!("header flush: {e}"))?;
        publish_from(&active, true);
        self.active = Some(active);
        Ok(())
    }

    fn ensure_started(&mut self, t_wall_us: u64) -> Result<(), String> {
        if self.active.is_none() {
            self.start_new_battle(t_wall_us)?;
        }
        Ok(())
    }

    /// 落一帧 raw proto 区，返回事件可引用的 `raw_ref`。
    pub(crate) fn write_raw(
        &mut self,
        msg_type: u16,
        direction: &str,
        t_wall_us: u64,
        bytes: &[u8],
    ) -> Result<RawRef, String> {
        self.ensure_started(t_wall_us)?;
        let (raw_ref, record) = {
            let active = self.active.as_mut().ok_or("ledger not active")?;
            active.raw_count += 1;
            let raw_id = format!("raw_{:04}", active.raw_count);
            let rel = format!("raw/{raw_id}.bin");
            let path = active.dir.join(&rel);
            let tmp = active.dir.join(format!("raw/{raw_id}.bin.tmp"));
            let truncated = bytes.len() > MAX_RAW_BYTES;
            let payload = if truncated { &bytes[..MAX_RAW_BYTES] } else { bytes };
            // 先写临时文件再 rename：导出/并发读不会看到半截 raw。
            fs::write(&tmp, payload).map_err(|e| format!("raw 写入失败 {}: {e}", tmp.display()))?;
            fs::rename(&tmp, &path).map_err(|e| format!("raw rename 失败 {}: {e}", path.display()))?;
            let digest = hex::encode(Sha256::digest(payload));
            let raw_ref = RawRef {
                raw_id: raw_id.clone(),
                offset: 0,
                len: payload.len() as u64,
            };
            let mut extra = Map::new();
            extra.insert("raw_id".into(), json!(raw_id));
            extra.insert("artifact_kind".into(), json!("proto_region"));
            extra.insert("path".into(), json!(rel));
            extra.insert("byte_len".into(), json!(payload.len()));
            extra.insert("sha256".into(), json!(digest));
            extra.insert("msg_type".into(), json!(msg_type));
            extra.insert("direction".into(), json!(direction));
            extra.insert("redaction".into(), json!("token_leaves_removed"));
            if truncated {
                extra.insert("note".into(), json!(format!("raw truncated from {}B", bytes.len())));
            }
            (raw_ref, extra)
        };
        self.write_record("raw", t_wall_us, record)?;
        Ok(raw_ref)
    }

    /// 写一条 L1 事件（解析器的解释，带 `parser_rev`）。
    ///
    /// ADR-218 D3（2026-10-30）：补 `msg_type` / `direction` 入事件记录与 RTR 事件流
    /// （此前 direction 只写在 raw 记录上——F1 审计缺口）；RTR 事件条目上限 4000
    /// （与服务端 `MAX_EVENTS` 同界），超出丢弃 + `truth_truncated` 置位。
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn write_event(
        &mut self,
        t_wall_us: u64,
        msg_type: u16,
        direction: &str,
        event_kind: &str,
        turn_hint: Option<u32>,
        raw_ref: &RawRef,
        payload: Value,
    ) -> Result<(), String> {
        self.ensure_started(t_wall_us)?;
        let mut extra = Map::new();
        extra.insert("event_kind".into(), json!(event_kind));
        // ADR-433 D5：round_no 取采集侧回合机真值（0x131a 最后观测 turn；本局尚无回合
        // 观测 ⇒ 0）。不再写恒 0 的假值；权威动作归属仍由收束事件重建。
        extra.insert("round_no".into(), json!(turn_hint.unwrap_or(0)));
        extra.insert("msg_type".into(), json!(format!("0x{msg_type:04x}")));
        extra.insert("direction".into(), json!(direction));
        if let Some(turn) = turn_hint {
            extra.insert("turn_hint".into(), json!(turn));
        }
        extra.insert("source".into(), json!("protocol"));
        extra.insert("confidence".into(), json!(1.0));
        extra.insert("parser_rev".into(), json!(parser_rev()));
        extra.insert("raw_ref".into(), raw_ref.to_json());
        extra.insert("payload".into(), payload.clone());
        if let Some(active) = self.active.as_mut() {
            if active.truth_events.len() < 4000 {
                let mut entry = Map::new();
                entry.insert("t_wall_us".into(), json!(t_wall_us));
                entry.insert("msg_type".into(), json!(format!("0x{msg_type:04x}")));
                entry.insert("direction".into(), json!(direction));
                entry.insert("event_kind".into(), json!(event_kind));
                // ADR-433 D5（补齐）：RTR 事件流与 ndjson 同口径带 round_no（0 = 尚无回合观测）。
                entry.insert("round_no".into(), json!(turn_hint.unwrap_or(0)));
                if let Some(turn) = turn_hint {
                    entry.insert("turn_hint".into(), json!(turn));
                }
                entry.insert("payload".into(), payload);
                active.truth_events.push(Value::Object(entry));
            } else {
                active.truth_truncated = true;
            }
        }
        self.write_record("event", t_wall_us, extra)
    }

    /// battle_id 晚到回填（0x132c 结算帧）。
    ///
    /// ADR-454 D9：同条写入身份事实（`myPlayerId / sideSource / participating / sides`），
    /// 复盘可直接机械判「本局侧别从哪来」；未判定字段如实 null（不补）。
    pub(crate) fn write_identity(
        &mut self,
        t_wall_us: u64,
        battle_id: &str,
        raw_ref: &RawRef,
        my_player_id: Option<u64>,
        side_source: Option<&str>,
        participating: bool,
        sides: &[u64],
    ) -> Result<(), String> {
        self.ensure_started(t_wall_us)?;
        if let Some(active) = self.active.as_mut() {
            active.battle_id = Some(battle_id.to_string());
        }
        let mut extra = Map::new();
        extra.insert("battle_id".into(), json!(battle_id));
        extra.insert("source".into(), json!("protocol"));
        extra.insert("raw_ref".into(), raw_ref.to_json());
        extra.insert("my_player_id".into(), json!(my_player_id));
        extra.insert("side_source".into(), json!(side_source));
        extra.insert("participating".into(), json!(participating));
        extra.insert("sides".into(), json!(sides));
        self.write_record("identity", t_wall_us, extra)
    }

    /// 结算记录（只在字段齐全时写 `settle`；否则由调用方写 `event` 兜底）。
    pub(crate) fn write_settle(&mut self, t_wall_us: u64, settle: &Value, raw_ref: &RawRef) -> Result<(), String> {
        self.ensure_started(t_wall_us)?;
        let result_code = settle.get("resultCode").and_then(|v| v.as_u64());
        let rounds = settle.get("rounds").and_then(|v| v.as_u64());
        let real_pvp = settle.get("realPvp").and_then(|v| v.as_bool());
        let (Some(result_code), Some(rounds), Some(real_pvp)) = (result_code, rounds, real_pvp) else {
            return Err("settle 字段不全（不补 0）".to_string());
        };
        let mut extra = Map::new();
        extra.insert("source".into(), json!("protocol"));
        extra.insert("raw_ref".into(), raw_ref.to_json());
        extra.insert("result_code".into(), json!(result_code));
        extra.insert("rounds".into(), json!(rounds));
        extra.insert("real_pvp".into(), json!(real_pvp));
        for (src, dst) in [("resultName", "result_name"), ("seconds", "seconds")] {
            if let Some(v) = settle.get(src) {
                if !v.is_null() {
                    extra.insert(dst.into(), v.clone());
                }
            }
        }
        if let Some(bid) = settle.get("battleId").and_then(|v| v.as_u64()) {
            extra.insert("final".into(), json!({ "battle_id": bid.to_string() }));
        }
        if let Some(active) = self.active.as_mut() {
            active.truth_settle = Some(settle.clone());
        }
        self.write_record("settle", t_wall_us, extra)
    }

    /// ADR-218 B3/D3：战斗收尾时组装 RTR 快照（去 token 的解码事件流 + settle；无 raw
    /// 字节无令牌）。battle_id 已知 = `gb_<id>`；未知（结算帧迟到/缺失）= ledger_id 占位
    /// （语义 = 「待回填」，服务端按模式兼容）。
    fn build_truth(active: &ActiveBattle) -> Value {
        let battle_uid = match &active.battle_id {
            Some(bid) => format!("gb_{bid}"),
            None => active.ledger_id.clone(),
        };
        let mut out = Map::new();
        out.insert("schema".into(), json!("replayable_truth/v1"));
        out.insert("battleUid".into(), json!(battle_uid));
        out.insert("sourceRev".into(), json!(parser_rev()));
        out.insert("events".into(), json!(active.truth_events));
        out.insert("truncated".into(), json!(active.truth_truncated));
        if let Some(settle) = &active.truth_settle {
            out.insert("settle".into(), settle.clone());
        }
        Value::Object(out)
    }

    /// 收尾：写 `end`、flush、关闭；幂等。finish 时组装 RTR 快照入 slot（ADR-218 B3）。
    pub(crate) fn finish(&mut self, reason: &str) {
        let Some(mut active) = self.active.take() else { return };
        let root = self.root.clone();
        let active_id = active.ledger_id.clone();
        // RTR 快照：只在确有事件时发布（空账本 = 没有可重放内容，不留空壳）。
        if !active.truth_events.is_empty() {
            store_truth_snapshot(Self::build_truth(&active));
        }
        let t = now_ms() as u64;
        let mut extra = Map::new();
        extra.insert("reason".into(), json!(reason));
        let _ = Self::write_record_on(&mut active, "end", t, extra);
        let _ = active.writer.flush();
        publish_from(&active, false);
        drop(active);
        enforce_local_ledger_cap_best_effort(&root, Some(&active_id));
    }

    fn write_record(&mut self, kind: &str, t_wall_us: u64, extra: Map<String, Value>) -> Result<(), String> {
        let active = self.active.as_mut().ok_or("ledger not active")?;
        Self::write_record_on(active, kind, t_wall_us, extra)
    }

    fn write_record_on(
        active: &mut ActiveBattle,
        kind: &str,
        t_wall_us: u64,
        extra: Map<String, Value>,
    ) -> Result<(), String> {
        let mut obj = Map::new();
        obj.insert("schema".into(), json!(LEDGER_SCHEMA));
        obj.insert("seq".into(), json!(active.seq));
        obj.insert("kind".into(), json!(kind));
        obj.insert("ledger_id".into(), json!(active.ledger_id));
        obj.insert("t_wall_us".into(), json!(t_wall_us));
        if let Some(bid) = &active.battle_id {
            obj.insert("battle_id".into(), json!(bid));
        }
        for (k, v) in extra {
            obj.insert(k, v);
        }
        write_line(&mut active.writer, &Value::Object(obj))?;
        active.seq += 1;
        active.writer.flush().map_err(|e| format!("ledger flush: {e}"))?;
        publish_from(active, true);
        Ok(())
    }
}

fn write_line(writer: &mut BufWriter<File>, value: &Value) -> Result<(), String> {
    serde_json::to_writer(&mut *writer, value).map_err(|e| format!("ledger json: {e}"))?;
    writer.write_all(b"\n").map_err(|e| format!("ledger write: {e}"))
}

/// 把一张**全屏截图**挂到当前/最近一局的视觉证据 sidecar：
/// `battle_ledger/<ledger_id>/vision/<raw_id>.<ext>` + `vision.ndjson`。
///
/// 口径（2026-10-18 用户裁定）：现在不解析段位/分数，只存原图与元数据；
/// 标定完成后由 `tools/backfill_vision.py` 按 `ledger_id` 回填，原始证据不改。
///
/// - `expected_ledger_id`：结算延迟截屏必须带结算时的 ledger_id；账本已切到下一局则拒绝，
///   防止把结果图挂到错误对局。
/// - 去重：同 `sha256 + screen` 只写一条（结算立即/延迟多张同图不重复占盘）。
/// - 存**全图**不存裁剪：当前未标定，裁剪可能直接丢证据；标定后重新定位区域。
#[allow(clippy::too_many_arguments)]
pub fn write_vision_evidence(
    stage: &str,
    screen: &str,
    source_path: &Path,
    width: u32,
    height: u32,
    source: &str,
    expected_ledger_id: Option<&str>,
) -> Result<VisionResult, String> {
    let info = current_info();
    let Some(ledger_path) = info.path.clone() else {
        return Err("暂无账本可挂载视觉证据（本进程尚未捕获对局）".to_string());
    };
    let Some(ledger_id) = info.ledger_id.clone() else {
        return Err("账本 id 缺失".to_string());
    };
    if let Some(expected) = expected_ledger_id {
        if expected != ledger_id {
            return Err(format!(
                "账本已切换（expected={expected} current={ledger_id}），拒绝把结果图挂到错误对局"
            ));
        }
    }
    let ledger_dir = PathBuf::from(&ledger_path)
        .parent()
        .ok_or_else(|| format!("账本路径无父目录：{ledger_path}"))?
        .to_path_buf();
    let vision_dir = ledger_dir.join("vision");
    fs::create_dir_all(&vision_dir)
        .map_err(|e| format!("创建 vision 目录失败 {}: {e}", vision_dir.display()))?;
    let bytes = fs::read(source_path)
        .map_err(|e| format!("读取截图失败 {}: {e}", source_path.display()))?;
    if bytes.is_empty() {
        return Err("截图为空（0 字节）".to_string());
    }
    let sha = hex::encode(Sha256::digest(&bytes));
    let manifest = vision_dir.join("vision.ndjson");

    let _guard = VISION_LOCK.lock().unwrap_or_else(|e| e.into_inner());

    // 同图去重：结算 0x132c 立即截 + 1.5/4/8s 延迟截，结果页静止时 sha 相同。
    if let Ok(text) = fs::read_to_string(&manifest) {
        for line in text.lines() {
            let Ok(v) = serde_json::from_str::<Value>(line) else {
                continue;
            };
            if v.get("sha256").and_then(Value::as_str) == Some(sha.as_str())
                && v.get("screen").and_then(Value::as_str) == Some(screen)
            {
                return Ok(VisionResult {
                    ledger_id,
                    battle_id: info.battle_id.clone(),
                    raw_id: v.get("raw_id").and_then(Value::as_str).unwrap_or("").to_string(),
                    path: v.get("path").and_then(Value::as_str).unwrap_or("").to_string(),
                    sha256: sha,
                    width: v.get("width").and_then(Value::as_u64).unwrap_or(width as u64) as u32,
                    height: v.get("height").and_then(Value::as_u64).unwrap_or(height as u64) as u32,
                    deduped: true,
                });
            }
        }
    }

    let ext = source_path
        .extension()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("jpg");
    let base = format!("vision_{}", now_ms());
    let mut raw_id = base.clone();
    let mut dest = vision_dir.join(format!("{raw_id}.{ext}"));
    let mut n = 0u32;
    while dest.exists() {
        n += 1;
        raw_id = format!("{base}_{n}");
        dest = vision_dir.join(format!("{raw_id}.{ext}"));
    }
    fs::write(&dest, &bytes).map_err(|e| format!("写截图失败 {}: {e}", dest.display()))?;
    let rel = format!("vision/{raw_id}.{ext}");
    let resolution = if width > 0 && height > 0 {
        format!("{width}x{height}")
    } else {
        "unknown".to_string()
    };
    let record = json!({
        "schema": "battle_ledger_vision/v1",
        "ledger_id": ledger_id.clone(),
        "battle_id": info.battle_id.clone(),
        "raw_id": raw_id.clone(),
        "captured_at": chrono::Utc::now().to_rfc3339(),
        "stage": stage,
        "screen": screen,
        "path": rel.clone(),
        "sha256": sha.clone(),
        "byte_len": bytes.len(),
        "width": width,
        "height": height,
        "resolution": resolution,
        "app_version": env!("CARGO_PKG_VERSION"),
        "engine_rev": format!("loy-showdown-desktop@{}", env!("CARGO_PKG_VERSION")),
        "parser_rev": parser_rev(),
        "source": source,
        "parse_status": "pending",
        "calibration_rev": Value::Null,
    });
    let mut f = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&manifest)
        .map_err(|e| format!("打开 vision.ndjson 失败 {}: {e}", manifest.display()))?;
    writeln!(f, "{}", record).map_err(|e| format!("写 vision.ndjson 失败: {e}"))?;
    f.flush().map_err(|e| format!("flush vision.ndjson 失败: {e}"))?;
    log::info!(
        "[battle-ledger] vision 已存：ledger={ledger_id} stage={stage} screen={screen} raw={raw_id} {width}x{height} {}B sha={}",
        bytes.len(),
        &sha[..sha.len().min(12)]
    );
    Ok(VisionResult {
        ledger_id,
        battle_id: info.battle_id,
        raw_id,
        path: rel,
        sha256: sha,
        width,
        height,
        deduped: false,
    })
}

/// 视觉证据 sidecar 审计（当前/最近一局；反馈与 Beta 验收用）。
#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VisionAudit {
    pub ledger_id: Option<String>,
    pub count: u32,
    pub pending: u32,
    pub latest_captured_at: Option<String>,
    pub manifest: Option<String>,
}

/// 读取当前账本的 `vision/vision.ndjson` 统计；无账本/无 manifest 返回零值（不报错）。
pub fn vision_audit() -> VisionAudit {
    let info = current_info();
    let Some(path) = info.path.clone() else {
        return VisionAudit::default();
    };
    let Some(ledger_dir) = PathBuf::from(&path).parent().map(Path::to_path_buf) else {
        return VisionAudit::default();
    };
    let manifest = ledger_dir.join("vision/vision.ndjson");
    let mut audit = VisionAudit {
        ledger_id: info.ledger_id,
        manifest: Some(manifest.to_string_lossy().to_string()),
        ..Default::default()
    };
    let Ok(text) = fs::read_to_string(&manifest) else {
        return audit;
    };
    for line in text.lines() {
        let Ok(v) = serde_json::from_str::<Value>(line) else {
            continue;
        };
        audit.count += 1;
        if v.get("parse_status").and_then(Value::as_str) == Some("pending") {
            audit.pending += 1;
        }
        if let Some(t) = v.get("captured_at").and_then(Value::as_str) {
            audit.latest_captured_at = Some(t.to_string());
        }
    }
    audit
}

/// 导出当前/最近一局账本到 `dest_root/<ledger_id>/`（NDJSON + raw + manifest）。
///
/// 采集进行中也可调用：writer 每行 flush，已写部分完整；最后一行可能截断，校验器会报坏尾行。
pub fn export_current(dest_root: &Path, expected_ledger_id: Option<&str>) -> Result<String, String> {
    let info = current_info();
    if let Some(expected) = expected_ledger_id {
        if info.ledger_id.as_deref() != Some(expected) {
            return Err(format!(
                "账本已切换（expected={expected} current={:?}），拒绝导出错误对局",
                info.ledger_id
            ));
        }
    }
    let Some(path) = info.path.as_ref() else {
        return Err("暂无账本可导出（本进程尚未捕获对局）".to_string());
    };
    let src = PathBuf::from(path);
    if !src.is_file() {
        return Err(format!("账本文件不存在：{}", src.display()));
    }
    let Some(ledger_id) = info.ledger_id.as_ref() else {
        return Err("账本 id 缺失".to_string());
    };
    let dest = dest_root.join(ledger_id);
    let raw_dest = dest.join("raw");
    fs::create_dir_all(&raw_dest).map_err(|e| format!("创建导出目录失败 {}: {e}", dest.display()))?;
    fs::copy(&src, dest.join(src.file_name().unwrap_or_default()))
        .map_err(|e| format!("复制账本失败: {e}"))?;
    if let Some(parent) = src.parent() {
        let raw_src = parent.join("raw");
        if raw_src.is_dir() {
            for entry in fs::read_dir(&raw_src).map_err(|e| format!("读 raw 目录失败: {e}"))? {
                let entry = entry.map_err(|e| format!("raw 条目失败: {e}"))?;
                if entry.path().is_file() {
                    fs::copy(entry.path(), raw_dest.join(entry.file_name()))
                        .map_err(|e| format!("复制 raw 失败: {e}"))?;
                }
            }
        }
        // 2026-10-18 Beta：视觉证据 sidecar 必须随反馈包导出（段位/分数截图在这里）。
        let vision_src = parent.join("vision");
        if vision_src.is_dir() {
            let vision_dest = dest.join("vision");
            fs::create_dir_all(&vision_dest).map_err(|e| format!("创建 vision 导出目录失败: {e}"))?;
            for entry in fs::read_dir(&vision_src).map_err(|e| format!("读 vision 目录失败: {e}"))? {
                let entry = entry.map_err(|e| format!("vision 条目失败: {e}"))?;
                if entry.path().is_file() {
                    fs::copy(entry.path(), vision_dest.join(entry.file_name()))
                        .map_err(|e| format!("复制 vision 失败: {e}"))?;
                }
            }
        }
    }
    let manifest = json!({
        "schema": LEDGER_SCHEMA,
        "exported_at": chrono::Utc::now().to_rfc3339(),
        "ledger": info,
        "includes": ["ndjson", "raw", "vision"],
        "note": "采集进行中导出时最后一行可能截断；校验用 python tools/validate_battle_ledger.py <ndjson>；视觉证据回填用 tools/backfill_vision.py"
    });
    fs::write(dest.join("manifest.json"), serde_json::to_string_pretty(&manifest).unwrap_or_default())
        .map_err(|e| format!("写 manifest 失败: {e}"))?;
    Ok(dest.to_string_lossy().to_string())
}

/// 递归把导出目录写入 zip（默认排除 `raw/`：raw 协议帧含令牌风险，只有 include_raw 才带）。
fn add_zip_dir<W: Write + Seek>(
    zip: &mut ZipWriter<W>,
    base: &Path,
    dir: &Path,
    include_raw: bool,
    files: &mut usize,
) -> Result<(), String> {
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o644);
    let entries = fs::read_dir(dir).map_err(|e| format!("读导出目录失败 {}: {e}", dir.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("导出目录条目失败: {e}"))?;
        let path = entry.path();
        if path.is_dir() {
            add_zip_dir(zip, base, &path, include_raw, files)?;
            continue;
        }
        let rel = path
            .strip_prefix(base)
            .map_err(|e| format!("相对路径失败: {e}"))?;
        let rel = rel.to_string_lossy().replace('\\', "/");
        if !include_raw && rel.starts_with("raw/") {
            continue;
        }
        zip.start_file(rel, options)
            .map_err(|e| format!("zip start_file 失败: {e}"))?;
        let mut f = File::open(&path).map_err(|e| format!("打开 {} 失败: {e}", path.display()))?;
        std::io::copy(&mut f, zip).map_err(|e| format!("写入 zip 失败: {e}"))?;
        *files += 1;
    }
    Ok(())
}

/// 导出最近/指定账本为 zip（默认 NDJSON + manifest + vision；`include_raw` 才含 raw 协议帧）。
///
/// 返回 zip 路径/sha256/size，供 `battle_ledger_upload` 直传服务端；不解析 zip 内容。
pub fn export_zip(
    dest_root: &Path,
    expected_ledger_id: Option<&str>,
    include_raw: bool,
) -> Result<LedgerZipInfo, String> {
    let export_dir = PathBuf::from(export_current(dest_root, expected_ledger_id)?);
    let info = current_info();
    let ledger_id = info
        .ledger_id
        .clone()
        .ok_or_else(|| "账本 id 缺失".to_string())?;
    fs::create_dir_all(dest_root).map_err(|e| format!("创建 zip 目录失败: {e}"))?;
    let zip_path = dest_root.join(format!("{ledger_id}.zip"));
    let _ = fs::remove_file(&zip_path);
    let file = File::create(&zip_path).map_err(|e| format!("创建 zip 失败: {e}"))?;
    let mut zip = ZipWriter::new(BufWriter::new(file));
    let options = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o644);
    let upload_meta = json!({
        "schema": "ledger_upload/v1",
        "ledger_id": ledger_id,
        "battle_id": info.battle_id,
        "include_raw": include_raw,
        "created_at": chrono::Utc::now().to_rfc3339(),
    });
    zip.start_file("upload_meta.json", options)
        .map_err(|e| format!("zip start_file 失败: {e}"))?;
    zip.write_all(upload_meta.to_string().as_bytes())
        .map_err(|e| format!("zip 写入 upload_meta 失败: {e}"))?;
    let mut files = 0usize;
    add_zip_dir(&mut zip, &export_dir, &export_dir, include_raw, &mut files)?;
    let mut writer = zip.finish().map_err(|e| format!("zip 收尾失败: {e}"))?;
    writer.flush().map_err(|e| format!("zip flush 失败: {e}"))?;
    drop(writer);
    let bytes = fs::read(&zip_path).map_err(|e| format!("读 zip 失败: {e}"))?;
    Ok(LedgerZipInfo {
        ledger_id,
        battle_id: info.battle_id,
        path: zip_path.to_string_lossy().to_string(),
        size_bytes: bytes.len() as u64,
        sha256: hex::encode(Sha256::digest(&bytes)),
        include_raw,
        files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `current_info()` 是进程级单例；测试并行时必须串行，否则互相覆盖状态。
    static TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    fn test_guard() -> std::sync::MutexGuard<'static, ()> {
        TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn temp_root(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("loy_ledger_test_{}_{}", name, now_ms()));
        let _ = fs::remove_dir_all(&dir);
        dir
    }

    #[test]
    fn writes_header_raw_event_and_end() {
        let _g = test_guard();
        let root = temp_root("basic");
        let mut w = LedgerWriter::new(root.clone());
        w.start_new_battle(1_788_152_125_329_000).unwrap();
        let raw = w.write_raw(0x1324, "s2c", 1_788_152_125_400_000, b"abc").unwrap();
        w.write_event(
            1_788_152_125_400_000,
            0x1324,
            "s2c",
            "perform",
            Some(3),
            &raw,
            json!({ "note": "test" }),
        )
        .unwrap();
        w.finish("settle");

        let info = current_info();
        assert!(!info.active);
        let path = PathBuf::from(info.path.unwrap());
        let text = fs::read_to_string(&path).unwrap();
        let lines: Vec<&str> = text.lines().collect();
        assert_eq!(lines.len(), 4, "header/raw/event/end");
        assert!(lines[0].contains("\"kind\":\"header\""));
        assert!(lines[1].contains("\"kind\":\"raw\""));
        assert!(lines[2].contains("\"kind\":\"event\""));
        assert!(lines[3].contains("\"kind\":\"end\""));
        assert!(path.parent().unwrap().join("raw/raw_0001.bin").is_file());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn export_zip_excludes_raw_by_default_and_includes_when_requested() {
        let _g = test_guard();
        let root = temp_root("zip_src");
        let mut w = LedgerWriter::new(root.clone());
        w.start_new_battle(1_788_152_125_329_000).unwrap();
        let raw = w.write_raw(0x1324, "s2c", 1_788_152_125_400_000, b"abc").unwrap();
        w.write_event(
            1_788_152_125_400_000,
            0x1324,
            "s2c",
            "perform",
            Some(3),
            &raw,
            json!({ "note": "zip test" }),
        )
        .unwrap();
        w.finish("settle");
        let ledger_id = current_info().ledger_id.unwrap();
        let out = temp_root("zip_out");

        let no_raw = export_zip(&out, Some(&ledger_id), false).unwrap();
        let mut ar = zip::ZipArchive::new(File::open(&no_raw.path).unwrap()).unwrap();
        let mut names: Vec<String> = (0..ar.len())
            .map(|i| ar.by_index(i).unwrap().name().to_string())
            .collect();
        assert!(names.iter().any(|n| n == "upload_meta.json"));
        assert!(names.iter().any(|n| n.ends_with(".ndjson")));
        assert!(!names.iter().any(|n| n.starts_with("raw/")));

        let with_raw = export_zip(&out, Some(&ledger_id), true).unwrap();
        let mut ar = zip::ZipArchive::new(File::open(&with_raw.path).unwrap()).unwrap();
        names = (0..ar.len())
            .map(|i| ar.by_index(i).unwrap().name().to_string())
            .collect();
        assert!(names.iter().any(|n| n.starts_with("raw/")));
        assert_ne!(no_raw.sha256, with_raw.sha256);
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(out);
    }

    #[test]
    fn raw_prune_after_confirmed_upload_preserves_ndjson_and_writes_receipt() {
        let _g = test_guard();
        let root = temp_root("raw_prune");
        let mut w = LedgerWriter::new(root.clone());
        w.start_new_battle(1).unwrap();
        let raw = w.write_raw(0x1324, "s2c", 2, b"abc").unwrap();
        w.write_event(2, 0x1324, "s2c", "perform", Some(1), &raw, json!({"k": 1})).unwrap();
        let ledger_id = current_info().ledger_id.clone().unwrap();
        w.finish("settle");
        let dir = root.join(&ledger_id);
        assert!(dir.join("raw/raw_0001.bin").is_file());
        assert!(dir.join(format!("{ledger_id}.ndjson")).is_file());

        // 未确认 accepted=true / 非法 id：拒绝且不删 raw
        assert!(prune_raw_after_confirmed_upload(&root, &ledger_id, &json!({"accepted": false})).is_err());
        assert!(dir.join("raw/raw_0001.bin").is_file());
        assert!(prune_raw_after_confirmed_upload(&root, "../evil", &json!({"accepted": true})).is_err());

        let rec = prune_raw_after_confirmed_upload(
            &root,
            &ledger_id,
            &json!({"accepted": true, "ledgerId": ledger_id, "sha256": "deadbeef"}),
        )
        .unwrap();
        assert_eq!(rec["removed_files"], 1);
        assert_eq!(rec["removed_bytes"], 3);
        assert!(!dir.join("raw/raw_0001.bin").exists());
        assert!(dir.join(format!("{ledger_id}.ndjson")).is_file(), "NDJSON 必须保留");
        assert!(dir.join(RAW_UPLOAD_RECEIPT_FILE).is_file(), "回执必须落盘");
        let receipt: Value =
            serde_json::from_str(&fs::read_to_string(dir.join(RAW_UPLOAD_RECEIPT_FILE)).unwrap()).unwrap();
        assert_eq!(receipt["schema"], "ledger_raw_upload_receipt/v1");
        assert_eq!(receipt["include_raw"], true);

        // 幂等：raw 已不存在时仍写回执、removed=0
        let rec2 = prune_raw_after_confirmed_upload(&root, &ledger_id, &json!({"accepted": true})).unwrap();
        assert_eq!(rec2["removed_files"], 0);
        assert_eq!(rec2["raw_present_before"], false);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn local_cap_prunes_oldest_raw_and_keeps_newest_ndjson() {
        let _g = test_guard();
        let root = temp_root("local_cap");
        fs::create_dir_all(&root).unwrap();
        let ids = ["ledger_1000_1_0", "ledger_2000_1_1", "ledger_3000_1_2"];
        for id in ids {
            let dir = root.join(id);
            fs::create_dir_all(dir.join("raw")).unwrap();
            fs::write(dir.join(format!("{id}.ndjson")), b"0123456789").unwrap();
            fs::write(dir.join("raw/raw_0001.bin"), vec![0u8; 1000]).unwrap();
        }
        // 3*(1000+10)=3030；cap=2100 -> 只淘汰最旧一局 raw（剩 2030 <= 2100）
        let rec = enforce_local_ledger_cap(&root, 2100, None).unwrap();
        assert_eq!(rec["pruned_ledgers"], 1);
        assert_eq!(rec["removed_files"], 1);
        assert_eq!(rec["removed_bytes"], 1000);
        assert_eq!(rec["pruned_ids"][0], "ledger_1000_1_0");
        assert!(!root.join(ids[0]).join("raw/raw_0001.bin").exists());
        assert!(root.join(ids[0]).join("ledger_1000_1_0.ndjson").is_file());
        assert!(root.join(ids[0]).join(RAW_LOCAL_CAP_RECEIPT_FILE).is_file());
        assert!(root.join(ids[1]).join("raw/raw_0001.bin").is_file());
        assert!(root.join(ids[2]).join("raw/raw_0001.bin").is_file());
        assert_eq!(rec["after_bytes"], 2030);

        // 极端 cap=1：只保护最新一局，其余 raw 清空
        let rec2 = enforce_local_ledger_cap(&root, 1, None).unwrap();
        assert_eq!(rec2["pruned_ledgers"], 1);
        assert!(!root.join(ids[1]).join("raw/raw_0001.bin").exists());
        assert!(root.join(ids[2]).join("raw/raw_0001.bin").is_file(), "最新一局 raw 必须受保护");
        let rec3 = enforce_local_ledger_cap(&root, 0, None).unwrap();
        assert_eq!(rec3["enabled"], false);
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn finish_is_idempotent() {
        let _g = test_guard();
        let root = temp_root("idempotent");
        let mut w = LedgerWriter::new(root.clone());
        w.start_new_battle(1).unwrap();
        w.finish("settle");
        w.finish("settle");
        let info = current_info();
        assert!(!info.active);
        let _ = fs::remove_dir_all(root);
    }

    /// ADR-218 B3/B5：RTR 快照组装——events 带 direction/msg_type、settle 入顶层、
    /// battle_uid = gb_<battleId>；take 语义（取走即空）。
    #[test]
    fn truth_snapshot_assembled_at_finish() {
        let _g = test_guard();
        let root = temp_root("truth");
        let mut w = LedgerWriter::new(root.clone());
        w.start_new_battle(1).unwrap();
        let rr = w.write_raw(0x1324, "s2c", 1_000, b"payload").unwrap();
        w.write_event(1_000, 0x1324, "s2c", "battle_action", Some(3), &rr, json!({"k": 1})).unwrap();
        // ADR-433 D5：无回合观测的事件 round_no = 0（不发明），有观测 = turn 原值。
        w.write_event(1_050, 0x131a, "s2c", "turn_observation", None, &rr, json!({"t": 1})).unwrap();
        w.write_identity(
            1_100,
            "123456789",
            &rr,
            Some(604_988_215),
            Some("badge"),
            true,
            &[604_988_215, 336_254_564],
        )
        .unwrap();
        w.write_settle(2_000, &json!({"resultCode": 66, "rounds": 3, "realPvp": true, "battleId": 123456789u64}), &rr).unwrap();
        w.finish("settle");
        let truth = take_truth_snapshot().expect("finish 后必有快照");
        assert_eq!(truth["schema"], "replayable_truth/v1");
        assert_eq!(truth["battleUid"], "gb_123456789");
        let ev = truth["events"].as_array().expect("events 数组");
        assert_eq!(ev.len(), 2);
        assert_eq!(ev[0]["direction"], "s2c", "D3：direction 必须在事件记录上");
        assert_eq!(ev[0]["msg_type"], "0x1324");
        assert_eq!(ev[0]["turn_hint"], 3);
        assert_eq!(
            ev[0]["round_no"], 3,
            "ADR-433 D5：round_no 取采集侧回合机真值（0x131a 最后观测 turn），不再恒 0"
        );
        assert_eq!(ev[1]["round_no"], 0, "无回合观测 ⇒ 0（不发明回合号）");
        assert!(truth["settle"]["resultCode"].as_i64() == Some(66), "settle 入顶层");
        let s = truth.to_string();
        assert!(!s.contains("token"), "无令牌（脱敏子集纪律）");
        // take 语义：取走即空。
        assert!(take_truth_snapshot().is_none());
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn export_copies_ndjson_and_raw() {
        let _g = test_guard();
        let root = temp_root("export_src");
        let dest = temp_root("export_dest");
        let mut w = LedgerWriter::new(root.clone());
        w.start_new_battle(1).unwrap();
        let _ = w.write_raw(0x131a, "s2c", 2, b"xyz").unwrap();
        let src = root.join("shot.jpg");
        fs::write(&src, b"fake-jpeg").unwrap();
        write_vision_evidence("settle", "battle_result", &src, 1920, 1080, "test", None).unwrap();
        w.finish("manual_stop");
        let out = export_current(&dest, None).unwrap();
        let out = PathBuf::from(out);
        assert!(out.join("manifest.json").is_file());
        assert!(out.join("raw/raw_0001.bin").is_file());
        assert!(out.join("vision/vision.ndjson").is_file());
        assert!(fs::read_dir(out.join("vision"))
            .unwrap()
            .flatten()
            .any(|e| e.file_name().to_string_lossy().ends_with(".jpg")));
        let _ = fs::remove_dir_all(root);
        let _ = fs::remove_dir_all(dest);
    }

    #[test]
    fn writes_identity_and_settle_records() {
        let _g = test_guard();
        let root = temp_root("settle");
        let mut w = LedgerWriter::new(root.clone());
        w.start_new_battle(10).unwrap();
        let raw = w.write_raw(0x132c, "s2c", 11, b"settle").unwrap();
        w.write_identity(
            11,
            "18118577236222415",
            &raw,
            Some(604_988_215),
            Some("explicit_1316"),
            true,
            &[604_988_215, 336_254_564],
        )
        .unwrap();
        w.write_settle(
            11,
            &json!({
                "resultCode": 66,
                "resultName": "WIN_HP",
                "rounds": 16,
                "seconds": 484,
                "realPvp": true,
                "battleId": 18118577236222415u64
            }),
            &raw,
        )
        .unwrap();
        w.finish("settle");

        let info = current_info();
        let text = fs::read_to_string(PathBuf::from(info.path.unwrap())).unwrap();
        assert!(text.contains("\"kind\":\"identity\""));
        assert!(text.contains("\"kind\":\"settle\""));
        assert!(text.contains("\"result_code\":66"));
        let _ = fs::remove_dir_all(root);
    }

    #[test]
    fn writes_vision_sidecar_and_dedupes_same_image() {
        let _g = test_guard();
        let root = temp_root("vision");
        let mut w = LedgerWriter::new(root.clone());
        w.start_new_battle(10).unwrap();
        let ledger_dir = PathBuf::from(current_info().path.unwrap())
            .parent()
            .unwrap()
            .to_path_buf();
        let src = root.join("shot.jpg");
        fs::write(&src, b"fake-jpeg-bytes").unwrap();

        let first = write_vision_evidence(
            "settle",
            "battle_result",
            &src,
            1920,
            1080,
            "test",
            None,
        )
        .unwrap();
        assert!(!first.deduped);
        assert!(ledger_dir.join(&first.path).is_file());

        let second = write_vision_evidence(
            "settle_delayed",
            "battle_result",
            &src,
            1920,
            1080,
            "test",
            Some(&first.ledger_id),
        )
        .unwrap();
        assert!(second.deduped);
        assert_eq!(second.raw_id, first.raw_id);

        let manifest = ledger_dir.join("vision/vision.ndjson");
        let text = fs::read_to_string(&manifest).unwrap();
        assert_eq!(text.lines().count(), 1, "同 sha+screen 只写一条");
        assert!(text.contains("\"parse_status\":\"pending\""));
        assert!(text.contains("\"stage\":\"settle\""));
        let _ = fs::remove_dir_all(root);
    }
}
