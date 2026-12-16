//! 数据包热更（Windows 端 · ADR-256 P3）
//!
//! 与 Android `DataPackageUpdater` 同语义：
//! `GET /api/data/active` → 比对版本 → 下载 `seed_rust.db` → sha256+size 校验 →
//! `.tmp` 原子落盘 → 目录换名 → 写状态文件。
//!
//! 真正生效由 `adopt_pending` 在**进程启动期（tauri setup）**优先采用热更库
//! （与 Android `PetRepository.ensureSeedDb` 同口径；`resolve_seed_db_path`
//! 委托同一决策点）。
//!
//! 三键语义（ADR-256 §4.2）：
//! - `hotfix_build_id`：**仅下载器**写（已下载就绪）
//! - `applied_build_id`：**仅启动解析**写（本进程实际采用）
//! - 二者不等且 `hotfix_build_id` 非空 ⇒ 待重启
//!
//! 2026-11-05 修订（CORR-RELEASE-011 重启风暴）：采用点必须在 **boot 期**执行——
//! 历史上只挂在命令期惰性调用（`resolve_form_identity`），「重启生效」永远赶不上
//! 启动即弹的重启提示，pending 恒不清 ⇒ 死循环（155 次/3.5 分钟实机实证）。
//! 另设防风暴闸（`apply_restart_guard`）作纵深防御：同一 build_id 连续重启达上限
//! 即拒绝，采用成功后清零。
//!
//! 安全约定：逐文件 sha256 + size 校验、`.tmp` 原子落盘、整包语义（任一失败整套作废）、
//! 任一步失败静默回退内置库，不阻断启动。

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::fs;
use std::path::PathBuf;
use tauri::{AppHandle, Manager};

/// 生产服务端基地址（与 lib.rs::DEFAULT_GATEWAY_SERVER_URL 同值）。
const SERVER_BASE: &str = "https://loyshowdown.com";
/// 桌面端只消费这一个数据文件（pets/skills 等 JSON 由 seed_rust.db 承载）。
const DB_FILE: &str = "seed_rust.db";
/// ADR-264 D4：可选先验包（`prior_bundle/v1`）——随数据包下发，**启动装载**为初始信念 prior。
/// 缺失合法（旧包/未产出）；存在则必须过 sha256+size 校验，失败即整包作废（保持原子语义）。
const PRIOR_FILE: &str = "prior.json";
const STATE_FILE: &str = "data_pack_state.json";
const HOTFIX_DIR: &str = "seed_hotfix";
/// 检查节流（与 Android 12h 同口径）。
const CHECK_INTERVAL_SECS: u64 = 12 * 60 * 60;
/// 防风暴闸上限：同一 build_id 允许的连续重启次数（1 次正常生效 + 1 次重试余量）。
const RESTART_GUARD_LIMIT: u32 = 2;

// ── 状态文件 ────────────────────────────────────────────────

#[derive(Default, Serialize, Deserialize, Clone)]
pub struct DataPackState {
    /// 已下载就绪的热更包 build_id（下载器写）。
    #[serde(default)]
    pub hotfix_build_id: String,
    /// 本进程实际采用的 build_id（启动解析写）。
    #[serde(default)]
    pub applied_build_id: String,
    /// 上次检查时间（unix 秒，节流用）。
    #[serde(default)]
    pub last_check_unix: u64,
    /// 防风暴闸：当前计数针对的 build_id（空 = 无计数）。
    #[serde(default)]
    pub restart_guard_build_id: String,
    /// 防风暴闸：该 build_id 已连续重启的次数。
    #[serde(default)]
    pub restart_guard_count: u32,
}

pub fn state_path(app: &AppHandle) -> Result<PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("取 app_data_dir 失败: {e}"))?;
    fs::create_dir_all(&dir).map_err(|e| format!("创建 app_data_dir 失败: {e}"))?;
    Ok(dir.join(STATE_FILE))
}

pub fn load_state(app: &AppHandle) -> DataPackState {
    let Ok(path) = state_path(app) else {
        return DataPackState::default();
    };
    let Ok(text) = fs::read_to_string(&path) else {
        return DataPackState::default();
    };
    serde_json::from_str(&text).unwrap_or_default()
}

fn save_state(app: &AppHandle, state: &DataPackState) -> Result<(), String> {
    let path = state_path(app)?;
    let text = serde_json::to_string_pretty(state).map_err(|e| format!("序列化状态失败: {e}"))?;
    fs::write(&path, text).map_err(|e| format!("写状态文件失败: {e}"))
}

/// 热更库路径（存在且非空才返回）。
pub fn hotfix_db_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.path().app_data_dir().ok()?.join(HOTFIX_DIR);
    let db = dir.join(DB_FILE);
    if db.exists() && db.metadata().map(|m| m.len() > 0).unwrap_or(false) {
        Some(db)
    } else {
        None
    }
}

/// ADR-264 D4：已应用数据包里的先验包路径（热更优先，其次随包内置）。
///
/// 只回**实际存在的文件**——先验包是可选成员，缺失不算错误（旧包无此文件即跳过）。
pub fn resolved_prior_path(app: &AppHandle) -> Option<PathBuf> {
    if hotfix_db_path(app).is_some() {
        let hotfix_dir = app.path().app_data_dir().ok()?.join(HOTFIX_DIR);
        let p = hotfix_dir.join(PRIOR_FILE);
        if p.exists() && p.metadata().map(|m| m.len() > 0).unwrap_or(false) {
            return Some(p);
        }
    }
    // 内置包（随安装包分发）：资源目录 assets/seed_data/prior.json
    let builtin = app
        .path()
        .resource_dir()
        .ok()?
        .join("assets")
        .join("seed_data")
        .join(PRIOR_FILE);
    if builtin.exists() && builtin.metadata().map(|m| m.len() > 0).unwrap_or(false) {
        Some(builtin)
    } else {
        None
    }
}

/// ADR-487 / DBT-AI-003 ①：把当前生效数据包的先验包文本交给 WebView wasm（主窗 + Worker 同源）。
///
/// 读取口径与原生 [`install_prior_from_pack`] 共用 [`resolved_prior_path`] 单点（热更包优先、
/// 其次随包内置 `assets/seed_data/prior.json`）：
/// - `Ok(Some(text))` = 找到并读到非空文本（由前端 wasm `install_prior_bundle` 解析/校验，
///   非法包被 wasm 拒绝并保留旧先验）；
/// - `Ok(None)` = 没有可用先验包（缺失/空文件是合法降级状态：wasm 采样按 `prior=None` 显式
///   报告 `skills:prior_missing_uniform_learnable` 等，不伪造先验）；
/// - `Err(msg)` = 文件存在但读取失败（前端记录原因并同样按缺失降级）。
#[tauri::command]
pub fn read_prior_bundle(app: AppHandle) -> Result<Option<String>, String> {
    read_prior_bundle_at(resolved_prior_path(&app))
}

/// [`read_prior_bundle`] 的纯核心（路径解析外置，便于单测；实际行为 = 读文本 + 空串视为缺失）。
fn read_prior_bundle_at(path: Option<PathBuf>) -> Result<Option<String>, String> {
    let Some(path) = path else {
        return Ok(None);
    };
    let raw = fs::read_to_string(&path)
        .map_err(|e| format!("读取先验包失败 {}: {e}", path.display()))?;
    if raw.trim().is_empty() {
        return Ok(None);
    }
    Ok(Some(raw))
}

/// ADR-264 D4：把当前生效数据包的先验包装进引擎 `PriorStore`（**每进程一次**）。
///
/// 语义边界（ADR-264 §五）：
/// - 只影响**初始信念 prior**（敌方性格/个体/技能面的先验分布），不改结算公式/特性语义
///   ——规则面仍编译在 Rust、由 `engine_rule_hash` 锁定（L1-018）；
/// - 装载失败只记日志、不阻断启动，旧先验（或内嵌 wiki 快照）继续服务；
/// - 时机 = 数据包 applied 解析（`resolve_seed_db_path`）；下载**不装载**（重启生效）。
pub fn install_prior_from_pack(app: &AppHandle) {
    use std::sync::OnceLock;
    static INSTALLED: OnceLock<()> = OnceLock::new();
    // 每进程只尝试一次：install_json 幂等，但 prior 体量不小，避免每回合重读。
    if INSTALLED.set(()).is_err() {
        return;
    }
    let Some(path) = resolved_prior_path(app) else {
        return;
    };
    let raw = match fs::read_to_string(&path) {
        Ok(t) => t,
        Err(e) => {
            eprintln!("[data_pack] 读取先验包失败（忽略）: {e}");
            return;
        }
    };
    let source = format!("data_pack:{}", path.display());
    match battle_ai::perception::belief::PriorStore::global().install_json(&raw, &source) {
        Ok(gen) => println!("[data_pack] 先验包装载成功 generation={gen} source={source}"),
        Err(e) => eprintln!("[data_pack] 先验包装载失败（保持旧先验）: {e}"),
    }
}

/// 记录「本进程已采用的版本」（仅启动解析调用，ADR-256 §4.2 约束）。
pub fn mark_applied(app: &AppHandle, build_id: &str) {
    let mut st = load_state(app);
    if !apply_mark_applied(&mut st, build_id) {
        return;
    }
    if let Err(e) = save_state(app, &st) {
        eprintln!("[data_pack] 记录 applied 失败（不影响启动）: {e}");
    }
}

/// `mark_applied` 的纯核心（可单测）：返回是否需要写盘（幂等）。
/// 采用成功顺带清零防风暴闸——下一次「待重启」恢复允许正常重启。
fn apply_mark_applied(state: &mut DataPackState, build_id: &str) -> bool {
    if state.applied_build_id == build_id && state.restart_guard_build_id.is_empty() {
        return false;
    }
    state.applied_build_id = build_id.to_string();
    state.restart_guard_build_id.clear();
    state.restart_guard_count = 0;
    true
}

fn clear_restart_guard(state: &mut DataPackState) {
    state.restart_guard_build_id.clear();
    state.restart_guard_count = 0;
}

/// 防风暴闸（纯函数，可单测；CORR-RELEASE-011 纵深防御）：同一 build_id 连续重启
/// 达 [`RESTART_GUARD_LIMIT`] 即拒绝并返回 Err，不消耗重启。结构上采用点已在
/// boot 期（`adopt_pending`），本闸只防未来同类「重启早于采用」回归把损害封顶。
/// build_id 变化（新包下载）自动重新计数。
pub fn apply_restart_guard(state: &mut DataPackState, build_id: &str) -> Result<(), String> {
    if state.restart_guard_build_id == build_id && state.restart_guard_count >= RESTART_GUARD_LIMIT
    {
        return Err(format!(
            "restart guard: build {build_id} 已连续重启 {} 次，暂停自动重启（待采用成功后重置）",
            state.restart_guard_count
        ));
    }
    if state.restart_guard_build_id == build_id {
        state.restart_guard_count += 1;
    } else {
        state.restart_guard_build_id = build_id.to_string();
        state.restart_guard_count = 1;
    }
    Ok(())
}

/// 防风暴闸落盘（供 `restart_for_data_pack` 调用）：对指定 build_id 计一次重启。
/// `Ok(())` = 放行（计数已落盘）；`Err` = 达上限拒绝（不写盘、不重启）。
pub fn bump_restart_guard(app: &AppHandle, build_id: &str) -> Result<(), String> {
    let mut state = load_state(app);
    apply_restart_guard(&mut state, build_id)?;
    if let Err(e) = save_state(app, &state) {
        // 计数落盘失败只降级为「本闸本次失效」，不阻断重启主链路
        eprintln!("[data_pack] 防风暴闸计数落盘失败（不影响重启）: {e}");
    }
    Ok(())
}

/// 启动期采用热更包（ADR-256 §4.2「applied 仅启动解析写」的唯一 boot 期落点）。
///
/// 判据 = 热更库存在且非空 && `hotfix_build_id` 非空（与命令期 `resolve_seed_db_path`
/// 的热更分支同一决策点，禁止复制判据，L1-016）；命中则 `mark_applied` + 装载先验包，
/// 返回热更库路径。2026-11-05 修订：本函数在 tauri setup 内调用——采用必须发生在
/// 任何窗口/前端加载之前，否则「重启生效」会退化为重启风暴（CORR-RELEASE-011）。
pub fn adopt_pending(app: &AppHandle) -> Option<PathBuf> {
    let db = hotfix_db_path(app)?;
    let state = load_state(app);
    if state.hotfix_build_id.is_empty() {
        return None;
    }
    mark_applied(app, &state.hotfix_build_id);
    install_prior_from_pack(app);
    Some(db)
}

/// 当前是否「已下载待重启」：hotfix 非空且 != applied。
pub fn pending_build_id(app: &AppHandle) -> Option<String> {
    let st = load_state(app);
    // 热更库不存在则视为无待生效数据（可能被手动清理）
    pending_from(&st, hotfix_db_path(app).is_some())
}

/// `pending_build_id` 的纯核心（可单测）。
pub fn pending_from(state: &DataPackState, hotfix_db_exists: bool) -> Option<String> {
    if state.hotfix_build_id.is_empty() || state.hotfix_build_id == state.applied_build_id {
        return None;
    }
    if !hotfix_db_exists {
        return None;
    }
    Some(state.hotfix_build_id.clone())
}

/// 内置数据包 build_id（读打包进 resources 的 manifest.json）。
pub fn builtin_build_id(app: &AppHandle) -> Option<String> {
    let dir = app.path().resource_dir().ok()?;
    let manifest = dir.join("assets").join("seed_data").join("manifest.json");
    let text = fs::read_to_string(manifest).ok()?;
    let v: serde_json::Value = serde_json::from_str(&text).ok()?;
    v.get("build_id")?.as_str().map(|s| s.to_string())
}

// ── 服务端响应 ──────────────────────────────────────────────

#[derive(Deserialize, Default)]
struct ActivePack {
    #[serde(default)]
    active: bool,
    #[serde(default)]
    version: String,
    #[serde(default)]
    data_build_id: String,
    #[serde(default)]
    download_base_url: String,
    #[serde(default)]
    files: Vec<FileEntry>,
}

#[derive(Deserialize, Clone, Default)]
struct FileEntry {
    /// 服务端清单字段名为 `filename`（与 Android DataPackageUpdater 同源契约，
    /// build_data_package.py 生成；禁止改读 `name`，否则整批清单匹配为空）。
    #[serde(default)]
    filename: String,
    #[serde(default)]
    sha256: String,
    #[serde(default)]
    size: i64,
}

/// 数据文件 URL（CDN 前缀优先，否则同源 `/api/data/files/{version}/{name}`）。
fn file_url(pack: &ActivePack, name: &str) -> String {
    let cdn = pack.download_base_url.trim_end_matches('/');
    if cdn.is_empty() {
        format!(
            "{}/api/data/files/{}/{}",
            SERVER_BASE.trim_end_matches('/'),
            pack.version,
            name
        )
    } else {
        format!("{}/data/{}/{}", cdn, pack.version, name)
    }
}

/// 下载 + size/sha256 双校验（整包语义：任一文件失败即整套作废）。
///
/// ADR-264 D4 抽成单点：种子库与可选先验包共用同一校验口径，禁止各自复制。
async fn fetch_checked(
    client: &reqwest::Client,
    url: &str,
    entry: &FileEntry,
) -> Result<Vec<u8>, String> {
    let resp = client
        .get(url)
        .send()
        .await
        .map_err(|e| format!("下载异常: {e}"))?;
    if !resp.status().is_success() {
        return Err(format!("HTTP {}", resp.status()));
    }
    let bytes = resp
        .bytes()
        .await
        .map_err(|e| format!("读取响应体失败: {e}"))?
        .to_vec();
    if entry.size >= 0 && bytes.len() as i64 != entry.size {
        return Err(format!("size 不符（期望 {} 实际 {}）", entry.size, bytes.len()));
    }
    if !entry.sha256.is_empty() {
        let mut hasher = Sha256::new();
        hasher.update(&bytes);
        let actual = format!("{:x}", hasher.finalize());
        if !actual.eq_ignore_ascii_case(&entry.sha256) {
            return Err("sha256 不符".to_string());
        }
    }
    Ok(bytes)
}

/// 检查并下载数据包。返回 `Ok(Some(build_id))` 表示「已就绪待重启」。
///
/// 静默容错：网络/校验/落盘任一失败都返回 `Ok(None)`（仅打日志），不阻断调用方。
pub async fn check_and_download(app: &AppHandle) -> Result<Option<String>, String> {
    let mut state = load_state(app);

    // 节流（12h）：避免每次启动都打服务端
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    if now.saturating_sub(state.last_check_unix) < CHECK_INTERVAL_SECS {
        return Ok(pending_build_id(app));
    }

    let client = reqwest::Client::builder()
        .timeout(std::time::Duration::from_secs(30))
        .build()
        .map_err(|e| format!("HTTP 客户端构建失败: {e}"))?;

    let url = format!("{}/api/data/active", SERVER_BASE.trim_end_matches('/'));
    let resp = match client
        .get(&url)
        .header("Accept", "application/json")
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            eprintln!("[data_pack] 查询失败（静默）: {e}");
            return Ok(pending_build_id(app));
        }
    };
    let pack: ActivePack = match resp.json().await {
        Ok(p) => p,
        Err(e) => {
            eprintln!("[data_pack] 响应解析失败（静默）: {e}");
            return Ok(pending_build_id(app));
        }
    };

    // 记录检查时间（无论后续是否下载，均计入节流）
    state.last_check_unix = now;
    let _ = save_state(app, &state);

    if !pack.active || pack.version.is_empty() || pack.data_build_id.is_empty() {
        return Ok(pending_build_id(app));
    }

    // 服务端版本 == 内置版本 ⇒ 新安装包已携带该数据，热更包作废（防旧热更库降级）
    if let Some(builtin) = builtin_build_id(app) {
        if builtin == pack.data_build_id {
            if let Some(dir) = app.path().app_data_dir().ok().map(|d| d.join(HOTFIX_DIR)) {
                let _ = fs::remove_dir_all(&dir);
            }
            state.hotfix_build_id.clear();
            clear_restart_guard(&mut state);
            let _ = save_state(app, &state);
            return Ok(None);
        }
    }

    // 已是最新（热更包即当前服务端版本）⇒ 无需下载
    if state.hotfix_build_id == pack.data_build_id && hotfix_db_path(app).is_some() {
        return Ok(pending_build_id(app));
    }

    // 只关心 seed_rust.db（硬成员）；prior.json 为可选成员，见下方同批校验。
    let Some(entry) = pack.files.iter().find(|f| f.filename == DB_FILE) else {
        eprintln!("[data_pack] 清单中无 {DB_FILE}，跳过");
        return Ok(pending_build_id(app));
    };

    let db_bytes = match fetch_checked(&client, &file_url(&pack, DB_FILE), entry).await {
        Ok(b) => b,
        Err(e) => {
            eprintln!("[data_pack] 种子库下载/校验失败（静默，保留旧包）: {e}");
            return Ok(pending_build_id(app));
        }
    };
    // ADR-264 D4：先验包为**可选**成员——清单里有就必须过校验（失败整包作废，保持原子性）；
    // 清单里没有 ⇒ 视为该版本不带先验（旧包/未产出），正常继续。
    let prior_bytes = match pack.files.iter().find(|f| f.filename == PRIOR_FILE) {
        Some(prior_entry) => match fetch_checked(&client, &file_url(&pack, PRIOR_FILE), prior_entry).await {
            Ok(b) => Some(b),
            Err(e) => {
                eprintln!("[data_pack] 先验包下载/校验失败（整包作废，保留旧包）: {e}");
                return Ok(pending_build_id(app));
            }
        },
        None => None,
    };

    // `.tmp` → 目录换名（原子替换，失败保留现状）
    let base_dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("取 app_data_dir 失败: {e}"))?;
    let staging = base_dir.join(format!("{HOTFIX_DIR}_staging"));
    let target = base_dir.join(HOTFIX_DIR);
    let _ = fs::remove_dir_all(&staging);
    if let Err(e) = fs::create_dir_all(&staging) {
        eprintln!("[data_pack] 创建 staging 失败（静默）: {e}");
        return Ok(pending_build_id(app));
    }
    /** 写单文件（`.tmp` → 正式名）——任一失败清 staging 并返回 false（整包作废）。 */
    fn write_staged(staging: &std::path::Path, name: &str, bytes: &[u8]) -> bool {
        let tmp = staging.join(format!("{name}.tmp"));
        let final_path = staging.join(name);
        if let Err(e) = fs::write(&tmp, bytes) {
            eprintln!("[data_pack] 写临时文件 {name} 失败（静默）: {e}");
            let _ = fs::remove_dir_all(staging);
            return false;
        }
        if fs::rename(&tmp, &final_path).is_err() {
            eprintln!("[data_pack] 临时文件 {name} 换名失败（静默）");
            let _ = fs::remove_dir_all(staging);
            return false;
        }
        true
    }
    if !write_staged(&staging, DB_FILE, &db_bytes) {
        return Ok(pending_build_id(app));
    }
    if let Some(prior) = prior_bytes.as_deref() {
        if !write_staged(&staging, PRIOR_FILE, prior) {
            return Ok(pending_build_id(app));
        }
    }
    let _ = fs::remove_dir_all(&target);
    if fs::rename(&staging, &target).is_err() {
        eprintln!("[data_pack] 目录换名失败（保留旧热更库）");
        return Ok(pending_build_id(app));
    }

    // 下载完成：写 hotfix 键（**不写 applied** —— 那是启动解析的职责）
    state.hotfix_build_id = pack.data_build_id.clone();
    if let Err(e) = save_state(app, &state) {
        eprintln!("[data_pack] 写状态失败（数据已落盘）: {e}");
    }
    println!(
        "[data_pack] 数据包已就绪 build={} v{}（seed {} 字节{}，下次启动或手动重启生效）",
        pack.data_build_id,
        pack.version,
        db_bytes.len(),
        prior_bytes
            .as_ref()
            .map(|b| format!(" + prior {} 字节", b.len()))
            .unwrap_or_default(),
    );
    Ok(Some(pack.data_build_id))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 旧状态文件（无防风暴闸字段）按 default 解析，判据不受影响（契约向后兼容）。
    #[test]
    fn legacy_state_tolerates_missing_guard_fields() {
        let legacy: DataPackState = serde_json::from_str(
            r#"{"hotfix_build_id":"a","applied_build_id":"b","last_check_unix":1}"#,
        )
        .unwrap();
        assert_eq!(legacy.restart_guard_count, 0);
        assert!(legacy.restart_guard_build_id.is_empty());
        assert_eq!(pending_from(&legacy, true), Some("a".to_string()));
    }

    #[test]
    fn pending_requires_distinct_nonempty_build_and_db() {
        let base = |hotfix: &str, applied: &str| DataPackState {
            hotfix_build_id: hotfix.to_string(),
            applied_build_id: applied.to_string(),
            ..Default::default()
        };
        // 空 hotfix / 相等（已采用）/ 热更库缺失 ⇒ 都不算待重启
        assert_eq!(pending_from(&base("", "x"), true), None);
        assert_eq!(pending_from(&base("same", "same"), true), None);
        assert_eq!(pending_from(&base("a", "b"), false), None);
        assert_eq!(pending_from(&base("a", "b"), true), Some("a".to_string()));
    }

    /// 重启风暴复现口径：闸允许前 2 次，第 3 次拒绝；采用成功后清零恢复放行。
    #[test]
    fn restart_guard_blocks_at_limit_and_resets_on_adopt() {
        let mut st = DataPackState {
            hotfix_build_id: "new".to_string(),
            applied_build_id: "old".to_string(),
            ..Default::default()
        };
        assert!(apply_restart_guard(&mut st, "new").is_ok());
        assert!(apply_restart_guard(&mut st, "new").is_ok());
        assert!(apply_restart_guard(&mut st, "new").is_err()); // 第 3 次拒绝
        assert_eq!(st.restart_guard_count, 2);

        // boot 期采用成功（applied 追平 hotfix）⇒ 闸清零，pending 清零
        assert!(apply_mark_applied(&mut st, "new"));
        assert!(st.restart_guard_build_id.is_empty());
        assert_eq!(st.restart_guard_count, 0);
        assert_eq!(pending_from(&st, true), None);
    }

    #[test]
    fn restart_guard_recounts_on_new_build() {
        let mut st = DataPackState::default();
        st.restart_guard_build_id = "old".to_string();
        st.restart_guard_count = RESTART_GUARD_LIMIT;
        // 新 build_id（新包下载）⇒ 重新计数，允许重启
        assert!(apply_restart_guard(&mut st, "fresh").is_ok());
        assert_eq!(st.restart_guard_build_id, "fresh");
        assert_eq!(st.restart_guard_count, 1);
    }

    #[test]
    fn mark_applied_is_idempotent_but_clears_guard() {
        // 已采用且无闸计数 ⇒ 不需要写盘
        let mut st = DataPackState {
            hotfix_build_id: "x".to_string(),
            applied_build_id: "x".to_string(),
            ..Default::default()
        };
        assert!(!apply_mark_applied(&mut st, "x"));
        // 已采用但闸有计数（重启后 boot 再跑一次采用）⇒ 仍要写盘清闸
        st.restart_guard_build_id = "x".to_string();
        st.restart_guard_count = 1;
        assert!(apply_mark_applied(&mut st, "x"));
        assert!(st.restart_guard_build_id.is_empty());
        assert_eq!(st.applied_build_id, "x");
    }

    /// ADR-487 / DBT-AI-003 ①：WebView wasm 先验通道的读取语义（缺失/空文件显式降级，不伪造）。
    #[test]
    fn read_prior_bundle_at_distinguishes_missing_empty_and_valid() {
        // 无路径（resolved_prior_path 返回 None：数据包无 prior.json）⇒ 缺失（Ok(None)）
        assert_eq!(read_prior_bundle_at(None).unwrap(), None);

        let dir = std::env::temp_dir();
        let base = format!("loy_prior_bundle_test_{}", std::process::id());
        let empty_path = dir.join(format!("{base}_empty.json"));
        fs::write(&empty_path, "  \n\t").unwrap();
        assert_eq!(read_prior_bundle_at(Some(empty_path.clone())).unwrap(), None);
        let _ = fs::remove_file(&empty_path);

        let valid_path = dir.join(format!("{base}_valid.json"));
        let body = r#"{"schema_version":"prior_bundle/v1"}"#;
        fs::write(&valid_path, body).unwrap();
        assert_eq!(
            read_prior_bundle_at(Some(valid_path.clone())).unwrap(),
            Some(body.to_string())
        );
        let _ = fs::remove_file(&valid_path);

        let missing_path = dir.join(format!("{base}_missing.json"));
        assert!(read_prior_bundle_at(Some(missing_path)).is_err());
    }
}
