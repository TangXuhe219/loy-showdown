//! 洛奕盒子：独立应用壳（ADR-426 D1/D2）。
//!
//! 定位：盒子是独立安装、独立进程、独立数据目录的应用，与主应用 loy_showdown 隔离——
//! 不共用进程、不共用端口、不共用数据目录；主应用卸载/重装都不影响盒子，反之亦然。
//! 采集引擎仍是 capture-agent 的同一套 crate（解析单点，L1-016），这里只做「壳」：
//! 配置、数据目录、配对持久化、静态页托管、启动诊断。
//!
//! 数据目录（可用 LOY_BOX_DATA_DIR 覆盖，便于便携版/测试）：
//! - Windows: %APPDATA%\loy-box
//! - macOS:   ~/Library/Application Support/loy-box
//! - Linux:   $XDG_DATA_HOME/loy-box 或 ~/.local/share/loy-box
//!
//! 文件：
//! - loy-box.json   应用配置（端口/绑定/是否开浏览器）
//! - pairing.json   已配对客户端（只存密钥 SHA-256，不存明文）
//!
//! 合规：符合 L1-016（复用 Agent 契约与解析）、L1-019（配置/配对文件损坏显式降级为默认并告警）、
//! L2-015（错误处理不 panic）。

use std::path::{Path, PathBuf};
use std::sync::Arc;

use serde::{Deserialize, Serialize};

use crate::contract::CONTRACT_VERSION;
use crate::http::{self, AgentState};
use crate::pairing::PersistedClient;
use crate::source::StubSource;
use crate::{DEFAULT_BIND, DEFAULT_PORT};

/// 产品名（页面标题 / 托盘 / 日志统一用这个）。
pub const APP_NAME: &str = "洛奕盒子";
/// 数据目录名（与主应用完全不同的目录，保证隔离）。
pub const DATA_DIR_NAME: &str = "loy-box";
pub const CONFIG_FILE: &str = "loy-box.json";
pub const PAIRS_FILE: &str = "pairing.json";

/// 盒子应用配置（loy-box.json）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BoxAppConfig {
    /// 配置 schema 版本（将来字段变更时据此迁移，不静默按旧结构读）。
    pub version: u32,
    pub port: u16,
    pub bind: String,
    /// 是否允许局域网访问（等价于 bind 非 127.0.0.1；保留显式字段便于 UI 开关）。
    pub allow_lan: bool,
    /// 启动后自动打开浏览器（默认开：普通用户不认地址栏）。
    pub open_browser: bool,
    /// 实时取流网卡（None = 不采集：只提供读面与离线回放）。
    #[serde(default)]
    pub capture_iface: Option<String>,
    /// 中继上次布防网卡（ADR-587；仅作记忆便于复选，重启**不**自动布防——网络路径变更不得静默发生）。
    #[serde(default)]
    pub relay_iface: Option<String>,
    /// 中继上次布防目标 IP（同上，仅记忆）。
    #[serde(default)]
    pub relay_target_ip: Option<String>,
}

impl Default for BoxAppConfig {
    fn default() -> Self {
        Self {
            version: 1,
            port: DEFAULT_PORT,
            bind: DEFAULT_BIND.to_string(),
            allow_lan: false,
            open_browser: true,
            capture_iface: None,
            relay_iface: None,
            relay_target_ip: None,
        }
    }
}

impl BoxAppConfig {
    /// 生效绑定地址：allow_lan 时强制 0.0.0.0（两者不一致会让用户以为开了其实没开）。
    pub fn effective_bind(&self) -> &str {
        if self.allow_lan {
            "0.0.0.0"
        } else {
            self.bind.as_str()
        }
    }

    pub fn page_url(&self) -> String {
        format!("http://127.0.0.1:{}/", self.port)
    }
}

/// 盒子数据目录（环境变量优先，便于便携版与单测）。
pub fn data_dir() -> PathBuf {
    if let Ok(raw) = std::env::var("LOY_BOX_DATA_DIR") {
        let trimmed = raw.trim();
        if !trimmed.is_empty() {
            return PathBuf::from(trimmed);
        }
    }
    if cfg!(windows) {
        if let Ok(appdata) = std::env::var("APPDATA") {
            return PathBuf::from(appdata).join(DATA_DIR_NAME);
        }
    } else if cfg!(target_os = "macos") {
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home)
                .join("Library")
                .join("Application Support")
                .join(DATA_DIR_NAME);
        }
    } else {
        if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
            let trimmed = xdg.trim();
            if !trimmed.is_empty() {
                return PathBuf::from(trimmed).join(DATA_DIR_NAME);
            }
        }
        if let Ok(home) = std::env::var("HOME") {
            return PathBuf::from(home).join(".local").join("share").join(DATA_DIR_NAME);
        }
    }
    // 最后兜底：当前目录下的 .loy-box（仍然不碰主应用目录）。
    PathBuf::from(".loy-box")
}

/// 读配置：缺失/损坏 ⇒ 默认值（不阻断启动），由调用方决定是否提示。
pub fn load_config(dir: &Path) -> BoxAppConfig {
    let path = dir.join(CONFIG_FILE);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return BoxAppConfig::default();
    };
    match serde_json::from_str::<BoxAppConfig>(&text) {
        Ok(config) if config.version == 1 => config,
        Ok(config) => {
            tracing::warn!(
                target: "loy::box",
                "配置版本 {} 不受支持（本版本只认 1），已按默认值启动：{}",
                config.version,
                path.display()
            );
            BoxAppConfig::default()
        }
        Err(error) => {
            tracing::warn!(
                target: "loy::box",
                "配置无法解析（{error}），已按默认值启动：{}",
                path.display()
            );
            BoxAppConfig::default()
        }
    }
}

/// 写配置（原子替换：先写 tmp 再 rename，避免半截文件）。
pub fn save_config(dir: &Path, config: &BoxAppConfig) -> std::io::Result<()> {
    std::fs::create_dir_all(dir)?;
    let path = dir.join(CONFIG_FILE);
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(config)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, &path)
}

pub fn pairs_path(dir: &Path) -> PathBuf {
    dir.join(PAIRS_FILE)
}

/// 读已配对客户端（缺失 ⇒ 空；损坏 ⇒ 空 + 告警，用户重新配对即可，不冒充「已配对」）。
pub fn load_pairs(dir: &Path) -> Vec<PersistedClient> {
    let path = pairs_path(dir);
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Vec::new();
    };
    match serde_json::from_str::<Vec<PersistedClient>>(&text) {
        Ok(clients) => clients,
        Err(error) => {
            tracing::warn!(
                target: "loy::box",
                "配对文件无法解析（{error}），按未配对启动：{}",
                path.display()
            );
            Vec::new()
        }
    }
}

/// 写已配对客户端到指定文件（原子替换；只含 SHA-256，泄露文件也无法还原可用密钥）。
pub fn save_pairs_file(path: &Path, clients: &[PersistedClient]) -> std::io::Result<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(clients)
        .map_err(|error| std::io::Error::new(std::io::ErrorKind::InvalidData, error))?;
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, path)
}

/// 写已配对客户端（数据目录口径）。
pub fn save_pairs(dir: &Path, clients: &[PersistedClient]) -> std::io::Result<()> {
    save_pairs_file(&pairs_path(dir), clients)
}

/// 启动独立盒子服务（阻塞）。
pub async fn serve(config: BoxAppConfig, dir: PathBuf) -> std::io::Result<()> {
    std::fs::create_dir_all(&dir)?;
    // 首次启动落一份默认配置，便于用户直接改端口（已存在则不覆盖用户文件）。
    if !dir.join(CONFIG_FILE).exists() {
        if let Err(error) = save_config(&dir, &config) {
            tracing::warn!(target: "loy::box", "写入默认配置失败：{error}");
        }
    }

    let source = Arc::new(StubSource::new());
    let state = Arc::new(
        AgentState::new(source, true)
            .with_pairs_path(pairs_path(&dir))
            .with_data_dir(dir.clone()),
    );
    {
        let pairs = load_pairs(&dir);
        if !pairs.is_empty() {
            let mut store = state.pairing.lock().await;
            let imported = store.import_clients(pairs);
            tracing::info!(target: "loy::box", "已恢复 {imported} 个已配对客户端（重启后无需重新配对）");
        }
    }

    if let Some(iface) = config.capture_iface.clone() {
        // 启动时按配置自动开采集（失败不阻断服务：状态会显示 error:原因，页面可换网卡重试）。
        let _ = start_capture_now(&state, iface, false).await;
    }

    let app = http::router(state);
    let bind = config.effective_bind().to_string();
    let addr = format!("{bind}:{}", config.port);
    let listener = match tokio::net::TcpListener::bind(&addr).await {
        Ok(listener) => listener,
        Err(error) => {
            match error.kind() {
                std::io::ErrorKind::PermissionDenied => tracing::error!(
                    target: "loy::box",
                    "端口 {} 无法绑定：系统拒绝（Windows 常因该端口落在 Hyper-V/WSL 保留区间）。\
                     请修改 {} 里的 port",
                    config.port,
                    dir.join(CONFIG_FILE).display()
                ),
                std::io::ErrorKind::AddrInUse => tracing::error!(
                    target: "loy::box",
                    "端口 {} 已被占用（可能已有一个盒子的实例在运行）",
                    config.port
                ),
                _ => {}
            }
            return Err(error);
        }
    };

    tracing::info!(
        target: "loy::box",
        "{APP_NAME} v{} 已启动：{}（契约 v{}，数据目录 {}，局域网 {}）",
        env!("CARGO_PKG_VERSION"),
        config.page_url(),
        CONTRACT_VERSION,
        dir.display(),
        if config.allow_lan { "已允许" } else { "仅本机" }
    );
    if config.open_browser {
        open_browser(&config.page_url());
    }
    axum::serve(listener, app).await
}

/// 采集运行态（由 /v1/box/capture/start|stop 控制）。
pub struct CaptureRuntime {
    pub iface: String,
    /// 采集线程句柄：stop 时取走并 drop（Drop 会停线程并 join，sink 随之释放，解码任务自然退出）。
    handle: std::sync::Arc<std::sync::Mutex<Option<crate::capture_win::CaptureHandle>>>,
    /// 解码任务（线程结束后通道关闭 => 任务退出；不 abort，避免丢最后几帧）。
    _task: tokio::task::JoinHandle<()>,
}

/// 启动实时取流（幂等：已在跑则先停再起）。persist = 是否把选择写回 loy-box.json。
///
/// 采集线程与 async 运行时通过有界通道交接：网卡热路径只做「解链路层 + 判端口 + 投递」，
/// 解码与写入注册表在 async 侧串行做（同一注册表只被一处写，天然无锁竞争）。
pub async fn start_capture_now(
    state: &Arc<AgentState>,
    iface: String,
    persist: bool,
) -> Result<(), String> {
    if iface.trim().is_empty() {
        return Err("网卡名不能为空".to_string());
    }
    stop_capture(state, false).await;
    use protocol_wire::flows::extract_tcp;

    let (tx, rx) = tokio::sync::mpsc::channel::<protocol_wire::flows::TcpSegment>(4096);
    let mut rx = rx;
    // 计数放 state 里，供 /v1/box/health 观察「到底抓没抓到」。
    let counter_state = state.clone();
    let sink: crate::capture_win::FrameSink = Box::new(move |frame, ts, dlt| {
        counter_state
            .capture_raw_frames
            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
        if let Ok(Some(segment)) = extract_tcp(frame, dlt, ts) {
            if segment.src_port == crate::box_registry::GAME_PORT
                || segment.dst_port == crate::box_registry::GAME_PORT
            {
                // 中继分向计数（ADR-587）：布防期间按目标 IP 分类 c2s/s2c——
                // 是 relay_gateway_blocking / relay_no_traffic 两个降级原因的判据数据源。
                let target = counter_state
                    .relay_target
                    .read()
                    .ok()
                    .and_then(|slot| *slot);
                if let Some(target) = target {
                    let v4 = std::net::IpAddr::V4(target);
                    if segment.src == v4 {
                        counter_state
                            .relay_c2s
                            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    } else if segment.dst == v4 {
                        counter_state
                            .relay_s2c
                            .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                    }
                }
                // 通道满 = 解码侧跟不上：丢段（后续帧仍是完整形状，不拼半帧），不阻塞采集线程。
                if tx.try_send(segment).is_ok() {
                    counter_state
                        .capture_frames
                        .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                }
            }
        }
    });

    let handle = match crate::capture_win::start_capture(&iface, sink) {
        Ok(handle) => handle,
        Err(error) => {
            *state.box_capture.lock().await = Some(format!("error:{error}"));
            tracing::error!(target: "loy::box", "实时取流启动失败：{error}");
            return Err(error);
        }
    };
    *state.box_capture.lock().await = Some(format!("running:{iface}"));
    tracing::info!(
        target: "loy::box",
        "实时取流已启动（{iface}，过滤器 tcp port 8195）——请从登录界面重新进入游戏，才能采到 0x1002 密钥"
    );

    let task_state = state.clone();
    let task = tokio::spawn(async move {
        let mut decoder = protocol_wire::live_decode::LiveDecoder::new();
        while let Some(segment) = rx.recv().await {
            for frame in decoder.on_segment(segment) {
                // 解码成功计数（中继状态面板用：0 解码 + 高不可解密 ⇒ 密钥错过，提示先布防再进游戏）。
                task_state
                    .decode_decoded
                    .fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                task_state
                    .boxes
                    .lock()
                    .await
                    .on_decoded(&frame, std::time::SystemTime::now());
            }
            task_state.decode_undecryptable.store(
                decoder.undecryptable_count(),
                std::sync::atomic::Ordering::Relaxed,
            );
        }
    });
    let slot = std::sync::Arc::new(std::sync::Mutex::new(Some(handle)));
    *state.capture.lock().await = Some(CaptureRuntime {
        iface: iface.clone(),
        handle: slot,
        _task: task,
    });
    if persist {
        persist_capture_choice(state, Some(iface)).await;
    }
    Ok(())
}

/// 停止实时取流（幂等）。persist = 是否把「不采集」写回 loy-box.json。
pub async fn stop_capture(state: &Arc<AgentState>, persist: bool) {
    let runtime = { state.capture.lock().await.take() };
    if let Some(runtime) = runtime {
        if let Ok(mut guard) = runtime.handle.lock() {
            // Drop 采集句柄 => 停线程 + join => sink 释放 => 通道关闭 => 解码任务自然退出。
            drop(guard.take());
        }
        *state.box_capture.lock().await = None;
        tracing::info!(target: "loy::box", "实时取流已停止（{}）", runtime.iface);
    }
    if persist {
        persist_capture_choice(state, None).await;
    }
}

/// 把采集选择写回配置（失败只告警：不影响当前进程的采集状态）。
async fn persist_capture_choice(state: &Arc<AgentState>, iface: Option<String>) {
    let Some(dir) = state.data_dir.clone() else {
        return;
    };
    let mut config = load_config(&dir);
    config.capture_iface = iface;
    if let Err(error) = save_config(&dir, &config) {
        tracing::warn!(target: "loy::box", "采集选择写盘失败：{error}");
    }
}

// ---- 盒子中继模式（ADR-587）--------------------------------------------------

/// 中继运行态（由 /v1/box/relay/arm|disarm 控制；None = 未布防）。
#[derive(Debug, Clone)]
pub struct RelayRuntime {
    pub iface: String,
    pub target_ip: String,
    /// 布防就绪时刻（毫秒）——降级原因推导的计时起点。
    pub armed_at_ms: u64,
    /// 布防子进程 PID（0 = 未知；存活监测与心跳判死双确认用）。
    pub child_pid: u32,
}

/// 布防（ADR-587）：预检 → UAC 提权拉起布防子进程 → 等就绪 → 登记运行态 → 取流跟随中继网卡。
///
/// 返回 Err((错误码契约值, 人读原因))；错误码 = `bad_request` / `relay_busy` /
/// `relay_unavailable` / `relay_arm_failed`（规划 §4.2，禁止现场造名）。
pub async fn arm_relay(
    state: &Arc<AgentState>,
    iface: String,
    target_ip: String,
) -> Result<(), (String, String)> {
    let target: std::net::Ipv4Addr = target_ip
        .trim()
        .parse()
        .map_err(|error| ("bad_request".to_string(), format!("目标 IP 非法：{error}")))?;
    let target_text = target.to_string();
    if iface.trim().is_empty() {
        return Err(("bad_request".to_string(), "网卡名不能为空".to_string()));
    }
    {
        let relay = state.relay.lock().await;
        if relay.is_some() {
            return Err(("relay_busy".to_string(), "中继已布防；请先撤防再重新布防".to_string()));
        }
    }

    // 布防前置预检（无需管理员）：确认网卡/网关/目标都可解析。失败即快速失败，不弹 UAC。
    #[cfg(windows)]
    if let Err(fail) = crate::relay_win::imp::discover_relay_plan(&iface, target) {
        let code = match fail.reason {
            Some(crate::relay_win::REASON_NO_GATEWAY) | Some(crate::relay_win::REASON_NO_TARGET) => {
                "relay_unavailable"
            }
            _ => "relay_unavailable",
        };
        return Err((code.to_string(), fail.message));
    }
    #[cfg(not(windows))]
    {
        let _ = (&iface, &target);
        return Err((
            "relay_unavailable".to_string(),
            "盒子中继模式仅支持 Windows（ADR-587）".to_string(),
        ));
    }

    let Some(dir) = state.data_dir.clone() else {
        return Err((
            "relay_unavailable".to_string(),
            "盒子数据目录未知（无法承载中继状态文件）".to_string(),
        ));
    };
    // 清残留：旧控制命令（避免子进程一启动就读到旧撤防）、旧心跳与旧恢复报告。
    crate::relay_win::clear_control(&dir);
    let _ = std::fs::remove_file(crate::relay_win::status_path(&dir));
    let _ = std::fs::remove_file(crate::relay_win::watch_report_path(&dir));

    // UAC 提权拉起布防子进程（单次 UAC；拒绝/失败 ⇒ relay_arm_failed）。
    let params = crate::relay_win::build_arm_command_line(&dir, &iface, &target_text, std::process::id());
    let exe = std::env::current_exe()
        .map_err(|error| ("relay_arm_failed".to_string(), format!("无法定位盒子可执行文件：{error}")))?;
    let child_pid = crate::relay_win::imp::spawn_elevated_arm(&exe, &params)
        .map_err(|message| ("relay_arm_failed".to_string(), message))?;

    // 等就绪（ShellExecuteExW 已随 UAC 应答返回；15s 覆盖子进程发现+转发+首轮投毒）。
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(15);
    let ready = loop {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        match crate::relay_win::read_status(&dir) {
            Some(status) if status.state == "armed" => break Ok(status),
            Some(status) if status.state == "failed" || status.state == "exited" => {
                let message = status
                    .last_error
                    .clone()
                    .unwrap_or_else(|| "布防子进程报告失败".to_string());
                let code = if status.degraded_reason.as_deref()
                    == Some(crate::relay_win::REASON_FORWARD_DENIED)
                {
                    "relay_arm_failed"
                } else {
                    "relay_unavailable"
                };
                break Err((code.to_string(), message));
            }
            _ => {}
        }
        if std::time::Instant::now() >= deadline {
            break Err((
                "relay_arm_failed".to_string(),
                "布防子进程未在时限内就绪（可重试；反复失败请反馈日志）".to_string(),
            ));
        }
    };
    ready?;

    // 登记运行态：计数清零 + 目标登记（取流 sink 按它分向计数）+ 布防时刻。
    {
        let mut relay = state.relay.lock().await;
        *relay = Some(RelayRuntime {
            iface: iface.clone(),
            target_ip: target_text.clone(),
            armed_at_ms: crate::relay_win::now_ms(),
            child_pid,
        });
    }
    if let Ok(mut slot) = state.relay_target.write() {
        *slot = Some(target);
    }
    state
        .relay_c2s
        .store(0, std::sync::atomic::Ordering::Relaxed);
    state
        .relay_s2c
        .store(0, std::sync::atomic::Ordering::Relaxed);
    *state.box_relay.lock().await = Some(format!("armed:{iface}→{target_text}"));

    // 取流必须在中继网卡上跑（流量物理经过那里）；已在则不动（L1-016：不改既有采集语义）。
    let capture_iface = {
        let runtime = state.capture.lock().await;
        runtime.as_ref().map(|runtime| runtime.iface.clone())
    };
    if capture_iface.as_deref() != Some(iface.as_str()) {
        if let Err(error) = start_capture_now(state, iface.clone(), true).await {
            tracing::warn!(
                target: "loy::box",
                "中继布防后取流切换失败：{error}（中继继续；请手动选择网卡 {iface}）"
            );
        }
    }
    persist_relay_choice(state, Some(iface.clone()), Some(target_text.clone())).await;

    // 心跳监视任务（子进程猝死 ⇒ 父进程侧恢复兜底；撤防后随 runtime=None 自然退出）。
    let monitor_state = state.clone();
    tokio::spawn(relay_monitor_task(monitor_state));
    tracing::info!(
        target: "loy::box",
        "中继布防完成：{iface} ← {target_text}（子进程 pid={child_pid}）——请先布防再进游戏"
    );
    Ok(())
}

/// 心跳监视任务：每 2s 查一次——子进程心跳停跳（>5s）或 pid 已死 ⇒ 父进程侧恢复 + 清运行态。
async fn relay_monitor_task(state: Arc<AgentState>) {
    let Some(dir) = state.data_dir.clone() else {
        return;
    };
    loop {
        tokio::time::sleep(std::time::Duration::from_secs(2)).await;
        let runtime = { state.relay.lock().await.clone() };
        let Some(runtime) = runtime else {
            break; // 已撤防/已被前一个监视任务清掉
        };
        let status = crate::relay_win::read_status(&dir);
        let now = crate::relay_win::now_ms();
        let heartbeat_stale = match &status {
            Some(status) => {
                status.state != "exited" && status.state != "failed"
                    && now.saturating_sub(status.ts_ms) > crate::relay_win::HEARTBEAT_STALE_MS
            }
            None => false, // 还没有首帧心跳（就绪窗口内）：不判死
        };
        let pid_dead = runtime.child_pid != 0
            && crate::relay_win::imp::ProcessWatch::open_parent(Some(runtime.child_pid)).is_dead()
            && heartbeat_stale_or_missing(&status);
        if heartbeat_stale || pid_dead {
            tracing::warn!(
                target: "loy::box",
                "布防子进程疑似已死（心跳停跳={heartbeat_stale} pid_dead={pid_dead}）——执行父进程侧恢复"
            );
            let sent = tokio::task::spawn_blocking(move || crate::relay_win::parent_restore(&dir))
                .await
                .unwrap_or(0);
            {
                let mut relay = state.relay.lock().await;
                if relay.as_ref().map(|r| r.iface.clone()) == Some(runtime.iface.clone()) {
                    *relay = None;
                }
            }
            if let Ok(mut slot) = state.relay_target.write() {
                *slot = None;
            }
            *state.box_relay.lock().await = Some(format!(
                "error:布防子进程已退出（父进程侧恢复发送 {sent} 帧；详情看恢复报告）"
            ));
            break;
        }
    }
}

/// 心跳停跳或缺失（缺失仅在 pid 已死时才算死证据：就绪窗口内状态文件可能还没写首帧）。
fn heartbeat_stale_or_missing(status: &Option<crate::relay_win::RelayStatusFile>) -> bool {
    match status {
        Some(status) => status.state != "exited" && status.state != "failed",
        None => true,
    }
}

/// 撤防（幂等）：写控制命令 → 等子进程优雅退出（≤8s）→ 未退出则父进程侧补恢复。
pub async fn disarm_relay(state: &Arc<AgentState>) {
    let runtime = { state.relay.lock().await.take() };
    if let Ok(mut slot) = state.relay_target.write() {
        *slot = None;
    }
    *state.box_relay.lock().await = None;
    let Some(dir) = state.data_dir.clone() else {
        return;
    };
    if runtime.is_none() {
        // 残留清理（上次异常布防可能留下控制命令）。
        crate::relay_win::clear_control(&dir);
        return;
    }
    crate::relay_win::write_disarm_control(&dir);
    let deadline = std::time::Instant::now() + std::time::Duration::from_secs(8);
    loop {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;
        match crate::relay_win::read_status(&dir) {
            Some(status) if status.state == "exited" || status.state == "failed" => break,
            _ => {}
        }
        if std::time::Instant::now() >= deadline {
            break;
        }
    }
    let exited = match crate::relay_win::read_status(&dir) {
        Some(status) => status.state == "exited" || status.state == "failed",
        None => false,
    };
    if !exited {
        tracing::warn!(
            target: "loy::box",
            "布防子进程未在时限内确认撤防——父进程侧补发纠正帧（best effort）"
        );
        let restore_dir = dir.clone();
        tokio::task::spawn_blocking(move || crate::relay_win::parent_restore(&restore_dir))
            .await
            .ok();
    }
    crate::relay_win::clear_control(&dir);
    tracing::info!(target: "loy::box", "中继已撤防（取流保持运行）");
}

/// 中继状态快照（/v1/box/relay/status 的数据来源；规划 §4.2 契约形状）。
#[derive(Debug, Clone, serde::Serialize)]
pub struct RelayStatusSnapshot {
    pub armed: bool,
    pub arming: bool,
    pub iface: Option<String>,
    pub target_ip: Option<String>,
    pub gateway_ip: Option<String>,
    pub gateway_mac: Option<String>,
    pub target_mac: Option<String>,
    pub forwarding: bool,
    pub last_error: Option<String>,
    pub degraded_reason: Option<String>,
    pub c2s_segments: u64,
    pub s2c_segments: u64,
    pub decoded_frames: u64,
    pub undecryptable_frames: u64,
    pub candidates: Vec<crate::relay_win::NeighborCandidate>,
}

pub async fn relay_snapshot(state: &Arc<AgentState>) -> RelayStatusSnapshot {
    let runtime = { state.relay.lock().await.clone() };
    let status = state
        .data_dir
        .as_deref()
        .and_then(crate::relay_win::read_status);
    let arming = runtime.is_none()
        && status
            .as_ref()
            .map(|status| status.state == "arming")
            .unwrap_or(false);
    let (c2s, s2c) = (
        state.relay_c2s.load(std::sync::atomic::Ordering::Relaxed),
        state.relay_s2c.load(std::sync::atomic::Ordering::Relaxed),
    );
    // 降级原因：运行态存活时按计数推导（E4/E5）；子进程报告的失败原因直接透传。
    let degraded_reason = if let Some(runtime) = &runtime {
        let elapsed_secs = crate::relay_win::now_ms()
            .saturating_sub(runtime.armed_at_ms)
            / 1000;
        crate::relay_win::derive_relay_reason(elapsed_secs, c2s, s2c).map(str::to_string)
    } else {
        status
            .as_ref()
            .and_then(|status| status.degraded_reason.clone())
    };
    let last_error = status.as_ref().and_then(|status| status.last_error.clone());
    let candidates = if cfg!(windows) {
        crate::relay_win::imp::arp_neighbors()
    } else {
        Vec::new()
    };
    RelayStatusSnapshot {
        armed: runtime.is_some(),
        arming,
        iface: runtime.as_ref().map(|r| r.iface.clone()).or(status.as_ref().map(|s| s.iface.clone())),
        target_ip: runtime.as_ref().map(|r| r.target_ip.clone()).or(status.as_ref().map(|s| s.target_ip.clone())),
        gateway_ip: status.as_ref().map(|s| s.gateway_ip.clone()),
        gateway_mac: status.as_ref().map(|s| s.gateway_mac.clone()),
        target_mac: status.as_ref().map(|s| s.target_mac.clone()),
        forwarding: status.as_ref().map(|s| s.forwarding).unwrap_or(false),
        last_error,
        degraded_reason,
        c2s_segments: c2s,
        s2c_segments: s2c,
        decoded_frames: state
            .decode_decoded
            .load(std::sync::atomic::Ordering::Relaxed),
        undecryptable_frames: state
            .decode_undecryptable
            .load(std::sync::atomic::Ordering::Relaxed),
        candidates,
    }
}

/// 把中继布防记忆写回配置（仅复选便利；重启不自动布防，ADR-587 D4）。
async fn persist_relay_choice(
    state: &Arc<AgentState>,
    iface: Option<String>,
    target_ip: Option<String>,
) {
    let Some(dir) = state.data_dir.clone() else {
        return;
    };
    let mut config = load_config(&dir);
    config.relay_iface = iface;
    config.relay_target_ip = target_ip;
    if let Err(error) = save_config(&dir, &config) {
        tracing::warn!(target: "loy::box", "中继布防记忆写盘失败：{error}");
    }
}

fn open_browser(url: &str) {
    #[cfg(target_os = "windows")]
    let program = "cmd";
    #[cfg(target_os = "windows")]
    let args = ["/C", "start", "", url];
    #[cfg(target_os = "macos")]
    let program = "open";
    #[cfg(target_os = "macos")]
    let args = [url];
    #[cfg(all(unix, not(target_os = "macos")))]
    let program = "xdg-open";
    #[cfg(all(unix, not(target_os = "macos")))]
    let args = [url];

    if let Err(error) = std::process::Command::new(program).args(args).spawn() {
        tracing::warn!(target: "loy::box", "打开浏览器失败（{error}），请手动访问 {url}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::contract::PairingExchangeRequest;
    use crate::pairing::{PairingStore, DEFAULT_PAIRING_TTL_SECS};

    fn temp_dir(tag: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("loy-box-test-{tag}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).expect("建临时目录");
        dir
    }

    #[test]
    fn default_config_is_local_only_and_matches_default_port() {
        let config = BoxAppConfig::default();
        assert_eq!(config.port, DEFAULT_PORT);
        assert_eq!(config.effective_bind(), "127.0.0.1");
        assert!(!config.allow_lan);
        assert!(config.open_browser);
    }

    #[test]
    fn allow_lan_overrides_bind() {
        let config = BoxAppConfig { allow_lan: true, ..BoxAppConfig::default() };
        assert_eq!(config.effective_bind(), "0.0.0.0");
    }

    #[test]
    fn config_roundtrip_and_corruption_falls_back_to_default() {
        let dir = temp_dir("cfg");
        let mut config = BoxAppConfig::default();
        config.port = 50001;
        save_config(&dir, &config).expect("写配置");
        assert_eq!(load_config(&dir), config);

        std::fs::write(dir.join(CONFIG_FILE), "{ not json").expect("写坏文件");
        assert_eq!(load_config(&dir), BoxAppConfig::default(), "坏配置按默认启动，不阻断");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn paired_clients_survive_restart_via_hash_file() {
        let dir = temp_dir("pairs");
        let mut store = PairingStore::new();
        let request = store.request(1000, DEFAULT_PAIRING_TTL_SECS).expect("配对请求");
        let exchange = store
            .exchange(
                &PairingExchangeRequest {
                    pairing_token: request.pairing_token,
                    confirm_code: request.confirm_code,
                    client_platform: Some("web".to_string()),
                },
                1001,
            )
            .expect("配对交换");
        let key = exchange.access_key;

        save_pairs(&dir, &store.export_clients()).expect("写配对文件");
        let text = std::fs::read_to_string(pairs_path(&dir)).expect("读配对文件");
        assert!(!text.contains(&key), "配对文件不得包含明文密钥");

        let mut restored = PairingStore::new();
        assert_eq!(restored.import_clients(load_pairs(&dir)), 1);
        assert!(restored.authorize(&key), "重启后旧密钥仍可用");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn data_dir_honours_env_override() {
        std::env::set_var("LOY_BOX_DATA_DIR", "tmp-loy-box-dir");
        assert_eq!(data_dir(), PathBuf::from("tmp-loy-box-dir"));
        std::env::remove_var("LOY_BOX_DATA_DIR");
    }
}
