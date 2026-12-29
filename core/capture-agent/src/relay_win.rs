//! 盒子中继模式引擎（ADR-587）：同网 ARP 引流 + L3 透明转发，Windows 盒子抓同 Wi-Fi 手机流量。
//!
//! 职责边界（L1-016）：本模块只负责「取流外壳」——把目标设备的流量**物理引到**盒子网卡上；
//! 帧到了网卡之后的一切（8195 过滤、重组、采钥、解密、注册表）都走既有链路，本模块零参与。
//!
//! 三层结构：
//! 1. **纯函数层**（跨平台可测）：ARP 帧构造、投毒/纠正帧组、计数→降级原因推导、
//!    状态/控制文件读写、子进程参数解析；
//! 2. **Windows 平台层**（`imp`）：网卡/网关/目标发现（GetAdaptersAddresses + SendARP）、
//!    IP 转发开关（Get/SetIpInterfaceEntry）、UAC 提权拉起布防子进程（ShellExecuteExW runas）、
//!    进程存活监测（OpenProcess/WaitForSingleObject）、ARP 邻居表候选（GetIpNetTable）；
//! 3. **进程编排层**：`loy-box relay-arm`（提权布防子进程，单次 UAC）。兜底 = **双活互探**：
//!    - 布防子进程监测盒子父进程死亡 ⇒ 自动撤防（纠正 ARP + 关转发）再退出；
//!    - 盒子父进程监测布防子进程心跳（`relay_status.json` 的 ts 停跳 > 5s ⇒ 视为子进程
//!      已死）⇒ 父进程侧连发纠正 ARP（Npcap 默认安装形态允许非提权发帧；admin-only
//!      安装形态发不出去，如实记录为降级——等 ARP 缓存自然过期恢复）。
//!
//! 安全边界（ADR-587 D4）：只发 ARP 语义帧与开关本机转发，**不改包、不注入应用层、
//! 不终结连接**；只在用户显式布防期间生效；撤防恢复原状；不上传任何数据。
//!
//! 进程间接口（规划 §4.5，文件 IPC，全部落在盒子数据目录）：
//! - `relay_status.json`：布防子进程心跳写（~1s），盒子主进程读；
//! - `relay_control.json`：盒子主进程写撤防命令，布防子进程 ~200ms 轮询。

use std::net::Ipv4Addr;
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

pub mod imp;

/// 状态/控制文件名（全部落在盒子数据目录内）。
pub const RELAY_STATUS_FILE: &str = "relay_status.json";
pub const RELAY_CONTROL_FILE: &str = "relay_control.json";
/// 布防子进程心跳停跳判死的阈值（毫秒）：超过视为子进程已死，父进程侧执行恢复兜底。
pub const HEARTBEAT_STALE_MS: u64 = 5000;

/// 降级原因契约值（ADR-587 D6 / 规划 §4.4，禁止现场造名）。
pub const REASON_NO_GATEWAY: &str = "relay_no_gateway";
pub const REASON_NO_TARGET: &str = "relay_no_target";
pub const REASON_FORWARD_DENIED: &str = "relay_forward_denied";
pub const REASON_GATEWAY_BLOCKING: &str = "relay_gateway_blocking";
pub const REASON_NO_TRAFFIC: &str = "relay_no_traffic";

/// 计数判据阈值：布防就绪后，只见 c2s 不见 s2c 持续超过该秒数 ⇒ 网关拦截（规划 §4.4）。
pub const GATEWAY_BLOCKING_AFTER_SECS: u64 = 20;
/// 布防就绪后完全无流量持续超过该秒数 ⇒ 无流量（目标错/游戏没开/IPv6）。
pub const NO_TRAFFIC_AFTER_SECS: u64 = 60;
/// 投毒周期（毫秒）：连续补毒抑制 ARP 缓存回跳（手机端 ARP 缓存刷新/ICMP redirect 竞争窗口）。
pub const POISON_INTERVAL_MS: u64 = 1000;
/// 主循环 tick（毫秒）：控制文件与父进程存活检查的粒度。
pub const TICK_MS: u64 = 200;
/// 撤防时的纠正帧连发次数（每对之间间隔 RESTORE_GAP_MS）。
pub const RESTORE_BURST: u32 = 5;
pub const RESTORE_GAP_MS: u64 = 200;

pub fn status_path(dir: &Path) -> PathBuf {
    dir.join(RELAY_STATUS_FILE)
}
pub fn control_path(dir: &Path) -> PathBuf {
    dir.join(RELAY_CONTROL_FILE)
}

/// 中继计划：一次布防涉及的全部拓扑事实（发现产物；投毒/纠正帧都由它派生）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RelayPlan {
    /// wpcap 设备名（如 `\Device\NPF_{GUID}`）。
    pub iface: String,
    /// 盒子自身网卡 MAC（以太网帧源；保持链路层真实，只改 ARP 应用语义）。
    pub box_mac: [u8; 6],
    pub gateway_ip: Ipv4Addr,
    pub gateway_mac: [u8; 6],
    /// 目标设备（手机）IP。
    pub target_ip: Ipv4Addr,
    pub target_mac: [u8; 6],
}

/// 失败信息：`reason` 是降级原因契约值（None = 不属于契约降级，只有人读 message）。
#[derive(Debug, Clone)]
pub struct RelayFail {
    pub reason: Option<&'static str>,
    pub message: String,
}

impl RelayFail {
    pub fn new(reason: Option<&'static str>, message: impl Into<String>) -> Self {
        Self { reason, message: message.into() }
    }
}

/// 构造一帧 ARP 回应（Ethernet 头 + ARP 载荷，42 字节，以太网 IPv4 标准形状）。
///
/// 语义：向「`target_mac` 这块网卡」宣告——`sender_ip` 位于 `sender_mac`。
/// `eth_src` 是真实出口网卡 MAC（投毒时 = 盒子 MAC；纠正时也是盒子 MAC，
/// 但 ARP 载荷里的 sender_mac 换回真实属主）。
pub fn build_arp_reply(
    eth_src: &[u8; 6],
    sender_ip: Ipv4Addr,
    sender_mac: &[u8; 6],
    target_ip: Ipv4Addr,
    target_mac: &[u8; 6],
) -> [u8; 42] {
    let mut f = [0u8; 42];
    // Ethernet：目的 MAC | 源 MAC | 类型 ARP
    f[0..6].copy_from_slice(target_mac);
    f[6..12].copy_from_slice(eth_src);
    f[12..14].copy_from_slice(&[0x08, 0x06]);
    // ARP：硬件类型以太网 | 协议类型 IPv4 | 硬件长 6 | 协议长 4 | 操作 = 回应
    f[14..16].copy_from_slice(&[0x00, 0x01]);
    f[16..18].copy_from_slice(&[0x08, 0x00]);
    f[18] = 6;
    f[19] = 4;
    f[20..22].copy_from_slice(&[0x00, 0x02]);
    f[22..28].copy_from_slice(sender_mac);
    f[28..32].copy_from_slice(&sender_ip.octets());
    f[32..38].copy_from_slice(target_mac);
    f[38..42].copy_from_slice(&target_ip.octets());
    f
}

/// 投毒帧组（布防期间周期发送，ADR-587 D1）：
/// 1) 对手机：宣告「网关 IP 在盒子 MAC」（手机→服务器的流量上盒子）；
/// 2) 对网关：宣告「手机 IP 在盒子 MAC」（服务器→手机的回程流量上盒子）。
pub fn poison_frames(plan: &RelayPlan) -> [[u8; 42]; 2] {
    [
        build_arp_reply(&plan.box_mac, plan.gateway_ip, &plan.box_mac, plan.target_ip, &plan.target_mac),
        build_arp_reply(&plan.box_mac, plan.target_ip, &plan.box_mac, plan.gateway_ip, &plan.gateway_mac),
    ]
}

/// 纠正帧组（撤防/看护兜底用）：把 ARP 语义换回真实属主 MAC。
pub fn restore_frames(plan: &RelayPlan) -> [[u8; 42]; 2] {
    [
        build_arp_reply(&plan.box_mac, plan.gateway_ip, &plan.gateway_mac, plan.target_ip, &plan.target_mac),
        build_arp_reply(&plan.box_mac, plan.target_ip, &plan.target_mac, plan.gateway_ip, &plan.gateway_mac),
    ]
}

/// 计数 → 降级原因推导（纯函数；http 状态端点与单测共用同一口径，规划 §4.4）。
///
/// - 完全无流量（c2s==0）持续超过 [`NO_TRAFFIC_AFTER_SECS`] ⇒ `relay_no_traffic`；
/// - 只见 c2s 不见 s2c（网关方向吞了转发）持续超过 [`GATEWAY_BLOCKING_AFTER_SECS`] ⇒
///   `relay_gateway_blocking`；
/// - 双向都有流量 ⇒ None（正常）。
pub fn derive_relay_reason(elapsed_secs: u64, c2s: u64, s2c: u64) -> Option<&'static str> {
    if c2s == 0 {
        (elapsed_secs >= NO_TRAFFIC_AFTER_SECS).then_some(REASON_NO_TRAFFIC)
    } else if s2c == 0 {
        (elapsed_secs >= GATEWAY_BLOCKING_AFTER_SECS).then_some(REASON_GATEWAY_BLOCKING)
    } else {
        None
    }
}

/// MAC 格式化（小写冒号分隔）与解析（状态文件与子进程参数都按这个串传递）。
pub fn fmt_mac(mac: &[u8; 6]) -> String {
    mac.iter().map(|b| format!("{b:02x}")).collect::<Vec<_>>().join(":")
}

pub fn parse_mac(text: &str) -> Result<[u8; 6], String> {
    let parts: Vec<&str> = text.trim().split(':').collect();
    if parts.len() != 6 {
        return Err(format!("MAC 格式非法（应为 xx:xx:xx:xx:xx:xx）：{text}"));
    }
    let mut mac = [0u8; 6];
    for (slot, part) in mac.iter_mut().zip(parts) {
        *slot = u8::from_str_radix(part, 16).map_err(|e| format!("MAC 字节非法：{part}（{e}）"))?;
    }
    Ok(mac)
}

pub fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 布防子进程心跳状态（`relay_status.json`；规划 §4.5）。
#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
pub struct RelayStatusFile {
    /// "arming" | "armed" | "disarming" | "failed" | "exited"
    pub state: String,
    pub iface: String,
    pub target_ip: String,
    pub gateway_ip: String,
    pub gateway_mac: String,
    pub target_mac: String,
    pub forwarding: bool,
    pub poison_sent: u64,
    #[serde(default)]
    pub degraded_reason: Option<String>,
    #[serde(default)]
    pub last_error: Option<String>,
    pub ts_ms: u64,
}

impl RelayStatusFile {
    fn from_plan(plan: &RelayPlan) -> Self {
        Self {
            state: "arming".to_string(),
            iface: plan.iface.clone(),
            target_ip: plan.target_ip.to_string(),
            gateway_ip: plan.gateway_ip.to_string(),
            gateway_mac: fmt_mac(&plan.gateway_mac),
            target_mac: fmt_mac(&plan.target_mac),
            forwarding: false,
            poison_sent: 0,
            degraded_reason: None,
            last_error: None,
            ts_ms: now_ms(),
        }
    }
}

/// 看护兜底的纠正报告（父进程侧恢复后写；留证与 UI 诊断用）。
#[derive(Debug, Clone, Serialize, Deserialize, Default)]
pub struct WatchReport {
    pub restored: bool,
    pub frames_sent: u64,
    #[serde(default)]
    pub reason: Option<String>,
    pub ts_ms: u64,
}

/// 撤防控制命令（`relay_control.json`；盒子主进程写，布防子进程轮询）。
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RelayControl {
    pub cmd: String,
}

pub fn read_status(dir: &Path) -> Option<RelayStatusFile> {
    let text = std::fs::read_to_string(status_path(dir)).ok()?;
    serde_json::from_str(&text).ok()
}

/// 原子写 JSON（先 tmp 再 rename，避免读到半截——心跳每秒写，读方是异步的）。
fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent).map_err(|e| format!("建目录失败：{e}"))?;
    }
    let tmp = path.with_extension("json.tmp");
    let text = serde_json::to_string_pretty(value)
        .map_err(|e| format!("序列化失败：{e}"))?;
    std::fs::write(&tmp, text).map_err(|e| format!("写文件失败：{e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("替换文件失败：{e}"))
}

pub fn write_status(dir: &Path, status: &RelayStatusFile) {
    if let Err(error) = write_json_atomic(&status_path(dir), status) {
        tracing::warn!(target: "loy::box", "中继状态心跳写盘失败：{error}");
    }
}

pub fn read_watch_report(dir: &Path) -> Option<WatchReport> {
    let text = std::fs::read_to_string(watch_report_path(dir)).ok()?;
    serde_json::from_str(&text).ok()
}

pub fn watch_report_path(dir: &Path) -> PathBuf {
    dir.join("relay_watch.json")
}

pub fn clear_control(dir: &Path) {
    let _ = std::fs::remove_file(control_path(dir));
}

pub fn write_disarm_control(dir: &Path) {
    if let Err(error) = write_json_atomic(&control_path(dir), &RelayControl { cmd: "disarm".to_string() }) {
        tracing::warn!(target: "loy::box", "撤防命令写盘失败：{error}");
    }
}

fn read_disarm_control(dir: &Path) -> bool {
    let Ok(text) = std::fs::read_to_string(control_path(dir)) else {
        return false;
    };
    serde_json::from_str::<RelayControl>(&text)
        .map(|c| c.cmd == "disarm")
        .unwrap_or(false)
}

/// 子进程参数（`--key value` 形式；data 目录可能含空格——由 OS argv 层保证单值，不需要再切分）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ArmArgs {
    pub data_dir: PathBuf,
    pub iface: String,
    pub target_ip: Ipv4Addr,
    /// 盒子主进程 PID（布防子进程监测其死亡 ⇒ 自动撤防）。
    pub parent_pid: Option<u32>,
}

/// 解析 `relay-arm` 子命令参数（纯函数可测；未知键显式报错，不静默忽略）。
pub fn parse_arm_args<I: Iterator<Item = String>>(mut args: I) -> Result<ArmArgs, String> {
    let mut data_dir: Option<PathBuf> = None;
    let mut iface: Option<String> = None;
    let mut target_ip: Option<Ipv4Addr> = None;
    let mut parent_pid: Option<u32> = None;
    while let Some(key) = args.next() {
        let value = args.next().ok_or_else(|| format!("参数 {key} 缺少值"))?;
        match key.as_str() {
            "--data-dir" => data_dir = Some(PathBuf::from(value)),
            "--iface" => iface = Some(value),
            "--target" => target_ip = Some(value.parse().map_err(|e| format!("目标 IP 非法：{e}"))?),
            "--parent" => parent_pid = Some(value.parse().map_err(|e| format!("父 PID 非法：{e}"))?),
            other => return Err(format!("未知参数：{other}")),
        }
    }
    Ok(ArmArgs {
        data_dir: data_dir.ok_or("缺少 --data-dir")?,
        iface: iface.ok_or("缺少 --iface")?,
        target_ip: target_ip.ok_or("缺少 --target")?,
        parent_pid,
    })
}

/// 从心跳状态重建中继计划（父进程侧恢复兜底用；MAC/IP 都是状态文件里的字符串）。
pub fn reconstruct_plan_from_status(status: &RelayStatusFile) -> Result<RelayPlan, String> {
    Ok(RelayPlan {
        iface: status.iface.clone(),
        box_mac: imp::box_mac_of_iface(&status.iface).unwrap_or([0u8; 6]),
        gateway_ip: status
            .gateway_ip
            .parse()
            .map_err(|e| format!("状态文件网关 IP 非法：{e}"))?,
        gateway_mac: parse_mac(&status.gateway_mac)?,
        target_ip: status
            .target_ip
            .parse()
            .map_err(|e| format!("状态文件目标 IP 非法：{e}"))?,
        target_mac: parse_mac(&status.target_mac)?,
    })
}

/// 父进程侧恢复兜底（布防子进程猝死时由盒子主进程调用）：连发纠正帧 ×[`RESTORE_BURST`]。
///
/// 依据 = 心跳状态文件里的拓扑事实（MAC/IP）。返回实际发出的帧数（0 = 发送失败，
/// 调用方如实记录为「恢复未完成，等 ARP 缓存过期」），并留恢复报告（诊断/UI 用）。
pub fn parent_restore(dir: &Path) -> u64 {
    let Some(status) = read_status(dir) else {
        tracing::warn!(target: "loy::box", "父进程恢复：无心跳状态可依据（跳过）");
        return 0;
    };
    let plan = match reconstruct_plan_from_status(&status) {
        Ok(plan) => plan,
        Err(error) => {
            tracing::warn!(target: "loy::box", "父进程恢复：状态文件不可用（{error}）");
            return 0;
        }
    };
    let send = match crate::capture_win::SendHandle::open(&plan.iface) {
        Ok(send) => send,
        Err(error) => {
            tracing::warn!(target: "loy::box", "父进程恢复：打开网卡失败（{error}）");
            write_watch_report(
                &watch_report_path(dir),
                &WatchReport {
                    restored: false,
                    frames_sent: 0,
                    reason: Some(error),
                    ts_ms: now_ms(),
                },
            );
            return 0;
        }
    };
    let restore = restore_frames(&plan);
    let mut sent = 0u64;
    for _ in 0..RESTORE_BURST {
        for frame in &restore {
            if send.send(frame).is_ok() {
                sent += 1;
            }
        }
        std::thread::sleep(std::time::Duration::from_millis(RESTORE_GAP_MS));
    }
    let restored = sent > 0;
    tracing::info!(
        target: "loy::box",
        "父进程恢复：布防子进程心跳停跳，纠正帧发送 {sent} 帧（restored={restored}）"
    );
    write_watch_report(
        &watch_report_path(dir),
        &WatchReport {
            restored,
            frames_sent: sent,
            reason: if restored {
                None
            } else {
                Some("纠正帧未能发出（Npcap admin-only 安装形态非提权发不了帧；等 ARP 缓存过期恢复）".to_string())
            },
            ts_ms: now_ms(),
        },
    );
    sent
}

fn write_watch_report<T: Serialize>(path: &Path, value: &T) {
    if let Err(error) = write_json_atomic(path, value) {
        tracing::warn!(target: "loy::box", "恢复报告写盘失败：{error}");
    }
}

/// ARP 邻居候选（UI 目标选择用；跨平台形状一致，非 Windows 返回空）。
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
pub struct NeighborCandidate {
    pub ip: String,
    pub mac: String,
}

// ---- 布防子进程（relay-arm）：主流程跨平台形状一致，平台细节在 imp ------------------

/// 布防子进程入口：发现 → 开转发 → 投毒循环 → 撤防/自动兜底。
/// 返回进程退出码（0 = 正常撤防）。
pub fn run_arm_child(args: ArmArgs) -> i32 {
    let dir = args.data_dir.clone();
    let plan = match imp::discover_relay_plan(&args.iface, args.target_ip) {
        Ok(plan) => plan,
        Err(fail) => {
            tracing::warn!(target: "loy::box", "中继发现失败：{}", fail.message);
            let mut status = RelayStatusFile::default();
            status.state = "failed".to_string();
            status.iface = args.iface.clone();
            status.target_ip = args.target_ip.to_string();
            status.degraded_reason = fail.reason.map(|r| r.to_string());
            status.last_error = Some(fail.message.clone());
            status.ts_ms = now_ms();
            write_status(&dir, &status);
            return 1;
        }
    };

    // 先写 arming（盒子主进程靠它展示「布防中」）。
    let mut status = RelayStatusFile::from_plan(&plan);
    write_status(&dir, &status);

    // 开转发（需要管理员；失败 = relay_forward_denied，未投毒即退出，无半布防状态）。
    let prev_forwarding = match imp::set_forwarding_on(&plan.iface, true) {
        Ok(prev) => prev,
        Err(error) => {
            tracing::warn!(target: "loy::box", "开启 IP 转发失败：{error}");
            status.state = "failed".to_string();
            status.degraded_reason = Some(REASON_FORWARD_DENIED.to_string());
            status.last_error = Some(error);
            status.ts_ms = now_ms();
            write_status(&dir, &status);
            return 1;
        }
    };
    status.forwarding = true;
    write_status(&dir, &status);

    let send = match crate::capture_win::SendHandle::open(&plan.iface) {
        Ok(send) => send,
        Err(error) => {
            let _ = imp::set_forwarding_on(&plan.iface, prev_forwarding);
            status.state = "failed".to_string();
            status.forwarding = false;
            status.last_error = Some(error);
            status.ts_ms = now_ms();
            write_status(&dir, &status);
            return 1;
        }
    };

    // 首轮投毒 ×2（立即生效）；两轮全失败 = 网卡不可注帧 ⇒ 撤防退出（不留半布防）。
    let poison = poison_frames(&plan);
    let mut ok_count = 0usize;
    for frame in &poison {
        if send.send(frame).is_ok() {
            ok_count += 1;
        }
    }
    for frame in &poison {
        if send.send(frame).is_ok() {
            ok_count += 1;
        }
    }
    if ok_count == 0 {
        let _ = imp::set_forwarding_on(&plan.iface, prev_forwarding);
        status.state = "failed".to_string();
        status.forwarding = false;
        status.last_error = Some("ARP 帧注入失败（网卡拒绝发送）".to_string());
        status.ts_ms = now_ms();
        write_status(&dir, &status);
        return 1;
    }
    status.poison_sent += ok_count as u64;
    status.state = "armed".to_string();
    status.ts_ms = now_ms();
    write_status(&dir, &status);
    tracing::info!(
        target: "loy::box",
        "中继已布防：{} ←ARP→ {}（网关 {}）；请先布防再进游戏（密钥只在会话握手携带）",
        plan.target_ip,
        plan.iface,
        plan.gateway_ip
    );

    // 主循环：200ms tick——控制文件/父进程存活每 tick 查，投毒与心跳每 5 tick（~1s）。
    let parent = imp::ProcessWatch::open_parent(args.parent_pid);
    let mut ticks: u64 = 0;
    let mut poison_fails: u32 = 0;
    // 每条退出路径都会先赋值再 break（延迟初始化）。
    let mut disarm_reason;
    loop {
        std::thread::sleep(std::time::Duration::from_millis(TICK_MS));
        ticks += 1;
        if read_disarm_control(&dir) {
            disarm_reason = "收到撤防命令".to_string();
            break;
        }
        if parent.is_dead() {
            disarm_reason = "盒子主进程已退出（自动撤防兜底）".to_string();
            break;
        }
        if ticks % (POISON_INTERVAL_MS / TICK_MS) == 0 {
            let mut ok = 0u64;
            for frame in &poison {
                if send.send(frame).is_ok() {
                    ok += 1;
                }
            }
            if ok == 0 {
                // 连续 3 轮注不出去（~3s）：网卡状态变了（禁用/驱动重启）⇒ 撤防兜底，不硬撑；
                // 单轮偶发失败不撤（避免误杀正常布防）。
                poison_fails += 1;
                if poison_fails >= 3 {
                    disarm_reason = "ARP 帧注入连续失败（网卡状态变化？）".to_string();
                    break;
                }
                status.last_error = Some("ARP 帧注入失败（重试中）".to_string());
            } else {
                poison_fails = 0;
                status.poison_sent += ok;
                status.last_error = None;
            }
            // 心跳 ~1s 一次（写盘太频无益；盒子主进程以 5s 停跳判死亡）。
            status.ts_ms = now_ms();
            write_status(&dir, &status);
        }
    }

    // 撤防：纠正帧连发 + 关转发 + 写 exited。纠正帧不做（才）是黑洞，所以无条件走完。
    status.state = "disarming".to_string();
    status.ts_ms = now_ms();
    write_status(&dir, &status);
    let restore = restore_frames(&plan);
    for _ in 0..RESTORE_BURST {
        for frame in &restore {
            let _ = send.send(frame);
        }
        std::thread::sleep(std::time::Duration::from_millis(RESTORE_GAP_MS));
    }
    if let Err(error) = imp::set_forwarding_on(&plan.iface, prev_forwarding) {
        tracing::warn!(target: "loy::box", "恢复 IP 转发失败（不影响撤防后的 ARP 纠正）：{error}");
    }
    status.forwarding = false;
    status.state = "exited".to_string();
    status.last_error = Some(disarm_reason);
    status.ts_ms = now_ms();
    write_status(&dir, &status);
    tracing::info!(target: "loy::box", "中继已撤防（纠正帧 ×{RESTORE_BURST} 已发）");
    0
}


/// 布防子进程的命令行参数串（盒子主进程拼，经 UAC 提权启动；data 目录加引号防空格切分）。
pub fn build_arm_command_line(data_dir: &Path, iface: &str, target_ip: &str, parent_pid: u32) -> String {
    format!(
        "relay-arm --data-dir \"{}\" --iface {} --target {} --parent {}",
        data_dir.display(),
        iface,
        target_ip,
        parent_pid
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    fn plan() -> RelayPlan {
        RelayPlan {
            iface: r"\Device\NPF_{11111111-2222-3333-4444-555555555555}".to_string(),
            box_mac: [0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff],
            gateway_ip: "192.168.1.1".parse().unwrap(),
            gateway_mac: [0x11, 0x22, 0x33, 0x44, 0x55, 0x66],
            target_ip: "192.168.1.50".parse().unwrap(),
            target_mac: [0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc],
        }
    }

    #[test]
    fn arp_reply_frame_has_exact_ethernet_and_arp_layout() {
        let f = build_arp_reply(
            &[0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff],
            "192.168.1.1".parse().unwrap(),
            &[0x11, 0x22, 0x33, 0x44, 0x55, 0x66],
            "192.168.1.50".parse().unwrap(),
            &[0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc],
        );
        assert_eq!(f.len(), 42);
        // 以太网头：目的 | 源 | ARP 类型
        assert_eq!(&f[0..6], &[0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc]);
        assert_eq!(&f[6..12], &[0xaa, 0xbb, 0xcc, 0xdd, 0xee, 0xff]);
        assert_eq!(&f[12..14], &[0x08, 0x06]);
        // ARP 头：硬件类型 1 | 协议类型 IPv4 | 硬件长 6 | 协议长 4 | 操作 = 回应(2)
        assert_eq!(&f[14..16], &[0x00, 0x01]);
        assert_eq!(&f[16..18], &[0x08, 0x00]);
        assert_eq!(f[18], 6);
        assert_eq!(f[19], 4);
        assert_eq!(&f[20..22], &[0x00, 0x02]);
        // ARP 载荷：发送方 MAC/IP | 目标 MAC/IP
        assert_eq!(&f[22..28], &[0x11, 0x22, 0x33, 0x44, 0x55, 0x66]);
        assert_eq!(&f[28..32], &"192.168.1.1".parse::<Ipv4Addr>().unwrap().octets());
        assert_eq!(&f[32..38], &[0x77, 0x88, 0x99, 0xaa, 0xbb, 0xcc]);
        assert_eq!(&f[38..42], &"192.168.1.50".parse::<Ipv4Addr>().unwrap().octets());
    }

    #[test]
    fn poison_frames_spoof_both_directions_with_box_mac() {
        let [to_target, to_gateway] = poison_frames(&plan());
        // 对手机：ARP 语义 = 网关 IP 在盒子 MAC；目的 MAC = 手机。
        assert_eq!(&to_target[0..6], &plan().target_mac);
        assert_eq!(&to_target[22..28], &plan().box_mac, "发送方 MAC 必须是盒子（冒充网关）");
        assert_eq!(&to_target[28..32], &plan().gateway_ip.octets());
        // 对网关：ARP 语义 = 手机 IP 在盒子 MAC；目的 MAC = 网关。
        assert_eq!(&to_gateway[0..6], &plan().gateway_mac);
        assert_eq!(&to_gateway[22..28], &plan().box_mac, "发送方 MAC 必须是盒子（冒充手机）");
        assert_eq!(&to_gateway[28..32], &plan().target_ip.octets());
    }

    #[test]
    fn restore_frames_put_real_owner_macs_back() {
        let [to_target, to_gateway] = restore_frames(&plan());
        // 对手机：网关 IP 回到网关真 MAC。
        assert_eq!(&to_target[22..28], &plan().gateway_mac);
        assert_eq!(&to_target[28..32], &plan().gateway_ip.octets());
        // 对网关：手机 IP 回到手机真 MAC。
        assert_eq!(&to_gateway[22..28], &plan().target_mac);
        assert_eq!(&to_gateway[28..32], &plan().target_ip.octets());
        // 以太网源保持盒子 MAC（帧确实从盒子网卡发出）。
        assert_eq!(&to_target[6..12], &plan().box_mac);
    }

    #[test]
    fn derive_relay_reason_matches_thresholds() {
        assert_eq!(derive_relay_reason(10, 0, 0), None, "无流量未达阈值 = 暂不判");
        assert_eq!(derive_relay_reason(NO_TRAFFIC_AFTER_SECS, 0, 0), Some(REASON_NO_TRAFFIC));
        assert_eq!(derive_relay_reason(10, 100, 0), None, "c2s 已见但 s2c 未达阈值");
        assert_eq!(
            derive_relay_reason(GATEWAY_BLOCKING_AFTER_SECS, 100, 0),
            Some(REASON_GATEWAY_BLOCKING)
        );
        assert_eq!(derive_relay_reason(999, 100, 200), None, "双向都有流量 = 正常");
    }

    #[test]
    fn mac_format_roundtrip_and_rejects_garbage() {
        let mac = [0x0a, 0x1b, 0x2c, 0x0d, 0x4e, 0x5f];
        let text = fmt_mac(&mac);
        assert_eq!(text, "0a:1b:2c:0d:4e:5f");
        assert_eq!(parse_mac(&text).unwrap(), mac);
        assert!(parse_mac("zz:1b:2c:0d:4e:5f").is_err());
        assert!(parse_mac("0a-1b-2c-0d-4e-5f").is_err(), "只接受冒号分隔（与状态文件口径一致）");
    }

    #[test]
    fn arm_args_roundtrip() {
        let args = parse_arm_args(
            [
                "--data-dir", "D:\\tmp dir\\loy-box",
                "--iface", "\\Device\\NPF_{11111111-2222-3333-4444-555555555555}",
                "--target", "192.168.1.50",
                "--parent", "4321",
            ]
            .into_iter()
            .map(str::to_string),
        )
        .unwrap();
        assert_eq!(args.data_dir, PathBuf::from("D:\\tmp dir\\loy-box"));
        assert_eq!(args.target_ip, "192.168.1.50".parse::<Ipv4Addr>().unwrap());
        assert_eq!(args.parent_pid, Some(4321));

        let line = build_arm_command_line(&args.data_dir, &args.iface, "192.168.1.50", 4321);
        assert!(line.starts_with("relay-arm --data-dir \"D:\\tmp dir\\loy-box\""), "数据目录含空格必须加引号");
        assert!(parse_arm_args(["--iface", "x"].into_iter().map(str::to_string)).is_err());
        assert!(parse_arm_args(["--bogus", "x"].into_iter().map(str::to_string)).is_err(), "未知参数显式报错");
    }

    #[test]
    fn reconstruct_plan_from_status_parses_strings() {
        let mut status = RelayStatusFile::from_plan(&plan());
        status.state = "armed".to_string();
        let back = reconstruct_plan_from_status(&status).expect("合法状态应可重建计划");
        assert_eq!(back.gateway_ip, plan().gateway_ip);
        assert_eq!(back.gateway_mac, plan().gateway_mac);
        assert_eq!(back.target_ip, plan().target_ip);
        assert_eq!(back.target_mac, plan().target_mac);
        let mut bad = status.clone();
        bad.target_mac = "nope".to_string();
        assert!(reconstruct_plan_from_status(&bad).is_err(), "状态文件损坏显式报错，不静默");
    }

    #[test]
    fn status_file_roundtrip_keeps_optional_fields() {
        let dir = std::env::temp_dir().join(format!("loy-relay-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        let mut status = RelayStatusFile::from_plan(&plan());
        status.state = "armed".to_string();
        status.forwarding = true;
        status.poison_sent = 42;
        write_status(&dir, &status);
        let back = read_status(&dir).expect("状态文件应可读回");
        assert_eq!(back, status);
        assert!(back.degraded_reason.is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }
}
