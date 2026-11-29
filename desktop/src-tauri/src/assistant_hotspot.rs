//! 热点采集模式 · 批 1（ADR-355 / `docs/规划_热点采集模式_v1.md` §4~§5）。
//!
//! 【当前实际实现效果】
//! - `phone_hotspot("on"|"off"|"status")`：WinRT `NetworkOperatorTetheringManager` 开 / 关 / 查
//!   Windows 移动热点，读 SSID / 密码。开 / 关**不 await** `StartTetheringAsync()` 返回的异步
//!   操作（fire-and-forget + 轮询 `TetheringOperationalState`，24×500ms ≈ 12s，与同行已验证
//!   实现同构）；运行期失败一律落 `ok=false + error`（契约 §4，界面据此降级提示，规划 §3 E1）。
//! - `phone_hotspot_env()`：查「热点是否已开（本机存在 192.168.137.x 地址）/ 手机连了几台
//!   （邻居表 192.168.137.x，已滤广播与不可达）/ 该抓哪块网卡（默认路由出口 → 尽量映射为
//!   wpcap 设备名，供 `save_default_iface` 直接消费；映射不到时降级 Windows 适配器友好名）」。
//! - **不动解析链、不动采集循环**：本模块只提供「取流外壳」数据与开关（批 2 接线 UI 与采集源）。
//!
//! 【依赖前提】热点能力依赖系统无线网卡与驱动（WinRT tethering）；无 Wi-Fi / 策略禁用 ⇒
//! `phone_hotspot` 返回 `ok=false, error=hotspot_unsupported` 语义的错误正文（规划 §3 E2）。
//! 环境探测用 IP Helper（GetAdaptersAddresses / GetIpForwardTable2 / GetIpNetTable2），**不**
//! 依赖 Npcap；仅 wpcap 设备名映射一步是可选增强（Npcap 缺失时降级友好名，不判失败）。

use serde::Serialize;

/// ICS 固定网段前缀（Windows 移动热点 / Internet Connection Sharing 恒用 192.168.137.0/24）。
pub const ICS_SUBNET_PREFIX: &str = "192.168.137.";

// ── 降级原因契约值（规划 §4；与 TS `phoneHotspot.ts` 同名同义，批 2 消费）──
/// 热点未开启（热点模式下应先引导开热点）。
pub const DEGRADED_HOTSPOT_OFF: &str = "hotspot_off";
/// 热点已开但手机尚未连上来。
pub const DEGRADED_PHONE_NOT_CONNECTED: &str = "phone_not_connected";
/// 找不到 WAN 出口网卡（无法确定该抓哪块卡）。
pub const DEGRADED_NO_WAN_IFACE: &str = "no_wan_iface";
/// 本机不支持开热点（无无线网卡 / 驱动或策略不支持 WinRT tethering）。
pub const DEGRADED_HOTSPOT_UNSUPPORTED: &str = "hotspot_unsupported";

// ── 契约 DTO（规划 §4，字段名 camelCase 冻结，禁止各处造名）──

/// `phone_hotspot` 返回体。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhoneHotspotState {
    pub ok: bool,
    /// 回显请求动作：`"on"` / `"off"` / `"status"`。
    pub action: String,
    /// WinRT `TetheringOperationalState` 字面值（`"On"` / `"Off"` / `"InTransition"` / `"Unknown"`）。
    pub state: String,
    pub ssid: String,
    pub passphrase: String,
    /// 失败原因（成功时空串）。
    pub error: String,
}

/// 热点客户端（手机）条目。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhoneHotspotClient {
    pub ip: String,
    pub mac: String,
}

/// `phone_hotspot_env` 返回体。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PhoneHotspotEnv {
    pub ok: bool,
    /// 本机是否存在 192.168.137.x 地址（= 热点已在运行）。
    pub hotspot_active: bool,
    pub hotspot_ip: String,
    /// 该抓哪块网卡：优先 wpcap 设备名（`\Device\NPF_{GUID}`，可直接喂 `save_default_iface`），
    /// 降级时为 Windows 适配器友好名。
    pub wan_name: String,
    pub wan_ip: String,
    pub clients: Vec<PhoneHotspotClient>,
    pub error: String,
}

impl PhoneHotspotEnv {
    fn blank() -> Self {
        Self {
            ok: false,
            hotspot_active: false,
            hotspot_ip: String::new(),
            wan_name: String::new(),
            wan_ip: String::new(),
            clients: Vec::new(),
            error: String::new(),
        }
    }
}

// ── 动作解析（纯函数）──

/// 热点动作（契约字符串 → 枚举；非法输入 = 调用方编程错误，直接 Err）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum HotspotAction {
    On,
    Off,
    Status,
}

impl HotspotAction {
    pub fn as_str(self) -> &'static str {
        match self {
            HotspotAction::On => "on",
            HotspotAction::Off => "off",
            HotspotAction::Status => "status",
        }
    }
}

/// 解析契约动作字符串；仅接受 `"on"` / `"off"` / `"status"`（大小写不敏感）。
pub fn parse_action(s: &str) -> Result<HotspotAction, String> {
    match s.trim().to_ascii_lowercase().as_str() {
        "on" => Ok(HotspotAction::On),
        "off" => Ok(HotspotAction::Off),
        "status" => Ok(HotspotAction::Status),
        other => Err(format!(
            "未知热点动作：'{other}'（契约仅接受 on / off / status）"
        )),
    }
}

// ── 环境探测的纯逻辑（可单测；OS 收集层只产出行结构）──

/// 网卡行（GetAdaptersAddresses 收集产物）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct AdapterRow {
    /// 适配器 GUID 字符串（`AdapterName`，如 `a1b2...`，与 wpcap 设备名内 GUID 同源）。
    pub guid: String,
    pub friendly_name: String,
    /// 接口 LUID 值（路由 / 邻居表按它对齐）。
    pub luid: u64,
    /// 该卡持有的 IPv4 字符串列表。
    pub ipv4: Vec<String>,
}

/// 路由行（GetIpForwardTable2 收集产物）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RouteRow {
    /// 目的前缀长度（0 = 默认路由 0.0.0.0/0）。
    pub prefix_len: u8,
    pub interface_luid: u64,
    /// 路由跃点（MIB 的 `Metric` 字段；越小越优先）。
    pub metric: u32,
}

/// 邻居行（GetIpNetTable2 收集产物）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct NeighborRow {
    pub ip: String,
    /// `AA-BB-CC-DD-EE-FF` 形式；无物理地址时为空串。
    pub mac: String,
    /// 邻居状态 ≠ Unreachable（Npcap 邻居表会混不可达残条）。
    pub reachable: bool,
}

/// 默认路由出口行：`prefix_len == 0` 中 `metric` 最小者（并列取先出现）。
///
/// 实现效果：无默认路由 ⇒ `None`（调用方落 `no_wan_iface` 降级，不猜）。
pub fn pick_default_route(routes: &[RouteRow]) -> Option<&RouteRow> {
    routes
        .iter()
        .filter(|r| r.prefix_len == 0)
        .min_by_key(|r| r.metric)
}

/// 热点客户端过滤（对齐同行实测坑 + 规划 §3 S2）：
/// 只保留「192.168.137.x 且可达且有真实 MAC」的条目；滤掉：
/// - 广播地址（`192.168.137.255`）与组播（`224.*`）——邻居表会混这些，照原样显示会误报
///   「已连上 N 台」；
/// - 广播 MAC（`FF-FF-FF-FF-FF-FF`，兼容 `-` / `:` 两种分隔）与空 MAC；
/// - 不可达（Unreachable）残条。
pub fn filter_hotspot_clients(rows: &[NeighborRow]) -> Vec<PhoneHotspotClient> {
    rows.iter()
        .filter(|r| r.reachable)
        .filter(|r| r.ip.starts_with(ICS_SUBNET_PREFIX))
        .filter(|r| !r.ip.ends_with(".255") && !r.ip.starts_with("224."))
        .filter(|r| {
            let mac = r.mac.trim();
            if mac.is_empty() {
                return false;
            }
            let head = mac.replace(':', "-");
            !head.to_ascii_uppercase().starts_with("FF-FF-FF-FF-FF-FF")
        })
        .map(|r| PhoneHotspotClient {
            ip: r.ip.clone(),
            mac: r.mac.clone(),
        })
        .collect()
}

// ── WinRT / Win32 收集与执行层（不可单测，实机验证归批 3）──

/// 每线程 RoInitialize/RoUninitialize 配平守卫。
///
/// 实现效果：进入时 `RoInitialize(RO_INIT_MULTITHREADED)`；**调用成功**（含 S_FALSE）
/// 才在 Drop 里 `RoUninitialize` 配平（RPC_E_CHANGED_MODE = 线程已是 STA，不归我们配平）。
/// 初始化若真失败，后续 WinRT 调用会以 CO_E_NOTINITIALIZED 等形式把真实原因落进
/// `DTO.error`（L1-019：不在此处吞成语义成功）。
struct RoGuard {
    ours: bool,
}

impl RoGuard {
    fn init() -> Self {
        let rc = unsafe { windows::Win32::System::WinRT::RoInitialize(windows::Win32::System::WinRT::RO_INIT_MULTITHREADED) };
        Self { ours: rc.is_ok() }
    }
}

impl Drop for RoGuard {
    fn drop(&mut self) {
        if self.ours {
            unsafe { windows::Win32::System::WinRT::RoUninitialize() };
        }
    }
}

/// WinRT 错误 → 人话（区分「不支持热点」与其它失败，规划 §3 E1/E2）。
fn winrt_err(e: &windows::core::Error) -> String {
    let raw = e.to_string();
    if raw.contains("0x80070490") || raw.to_lowercase().contains("element not found") {
        // ERROR_NOT_FOUND：系统里没有可用 tethering 能力（无 Wi-Fi 网卡 / 驱动不支持）。
        return format!("{DEGRADED_HOTSPOT_UNSUPPORTED}：本机不支持移动热点（{raw}）");
    }
    raw
}

/// TetheringOperationalState → 契约字面值（纯映射）。
fn state_str(s: windows::Networking::NetworkOperators::TetheringOperationalState) -> String {
    use windows::Networking::NetworkOperators::TetheringOperationalState as S;
    match s {
        S::On => "On".to_string(),
        S::Off => "Off".to_string(),
        S::InTransition => "InTransition".to_string(),
        _ => "Unknown".to_string(),
    }
}

/// 开 / 关热点的轮询节奏：24 × 500ms ≈ 12s（对齐同行已验证实现）。
const POLL_TRIES: u32 = 24;
const POLL_INTERVAL_MS: u64 = 500;

type TetherMgr = windows::Networking::NetworkOperators::NetworkOperatorTetheringManager;

/// 取 tethering 管理器 + 当前 AP 配置（SSID / 密码）。
fn tethering_manager() -> Result<(TetherMgr, String, String), String> {
    use windows::Networking::Connectivity::NetworkInformation;
    use windows::Networking::NetworkOperators::NetworkOperatorTetheringManager;
    let profile = NetworkInformation::GetInternetConnectionProfile().map_err(|e| {
        format!("没有可共享的上网连接（先连上 WiFi 或插网线）：{}", winrt_err(&e))
    })?;
    let mgr = NetworkOperatorTetheringManager::CreateFromConnectionProfile(&profile)
        .map_err(|e| format!("创建热点管理器失败：{}", winrt_err(&e)))?;
    let (ssid, passphrase) = match mgr.GetCurrentAccessPointConfiguration() {
        Ok(cfg) => (
            cfg.Ssid().map(|s| s.to_string()).unwrap_or_default(),
            cfg.Passphrase().map(|s| s.to_string()).unwrap_or_default(),
        ),
        Err(e) => {
            log::warn!(target: "loy::assistant", "[hotspot] 读取热点配置失败（不影响开关）：{e}");
            (String::new(), String::new())
        }
    };
    Ok((mgr, ssid, passphrase))
}

fn read_state(mgr: &TetherMgr) -> Result<String, String> {
    mgr.TetheringOperationalState()
        .map(state_str)
        .map_err(|e| format!("读取热点状态失败：{}", winrt_err(&e)))
}

/// 执行一次热点动作（阻塞 ≤ ~12s；由 `phone_hotspot` 命令在 `spawn_blocking` 里调用）。
///
/// 实现效果：`on` = 已 On 则直返；否则 StartTetheringAsync（**丢弃返回的异步操作**，不
/// await——同行实测这是稳定路径）→ 轮询到 `On`；`off` 对称；`status` 只读。轮询超时落
/// `ok=false + error`，`state` 字段恒为**最终实测状态**。
pub fn run_tethering(action: HotspotAction) -> PhoneHotspotState {
    let mut st = PhoneHotspotState {
        ok: false,
        action: action.as_str().to_string(),
        state: String::new(),
        ssid: String::new(),
        passphrase: String::new(),
        error: String::new(),
    };
    let _ro = RoGuard::init();
    let (mgr, ssid, passphrase) = match tethering_manager() {
        Ok(v) => v,
        Err(e) => {
            st.error = e;
            return st;
        }
    };
    st.ssid = ssid;
    st.passphrase = passphrase;

    let cur = match read_state(&mgr) {
        Ok(s) => s,
        Err(e) => {
            st.error = e;
            return st;
        }
    };

    match action {
        HotspotAction::Status => {
            st.state = cur;
            st.ok = st.state == "On";
            return st;
        }
        HotspotAction::On => {
            if cur != "On" {
                // fire-and-forget：不 await 异步操作，改以轮询状态收敛（见函数注释）。
                let _ = mgr.StartTetheringAsync();
                for _ in 0..POLL_TRIES {
                    std::thread::sleep(std::time::Duration::from_millis(POLL_INTERVAL_MS));
                    match read_state(&mgr) {
                        Ok(s) if s == "On" => break,
                        Ok(_) => {}
                        Err(e) => {
                            st.error = e;
                            return st;
                        }
                    }
                }
            }
        }
        HotspotAction::Off => {
            if cur == "On" {
                let _ = mgr.StopTetheringAsync();
                for _ in 0..POLL_TRIES {
                    std::thread::sleep(std::time::Duration::from_millis(POLL_INTERVAL_MS));
                    match read_state(&mgr) {
                        Ok(s) if s != "On" => break,
                        Ok(_) => {}
                        Err(e) => {
                            st.error = e;
                            return st;
                        }
                    }
                }
            }
        }
    }

    match read_state(&mgr) {
        Ok(s) => st.state = s,
        Err(e) => {
            st.error = e;
            return st;
        }
    }
    st.ok = match action {
        HotspotAction::Off => st.state != "On",
        _ => st.state == "On",
    };
    if !st.ok && st.error.is_empty() {
        st.error = match action {
            HotspotAction::Off => "关闭热点超时（系统没有响应）".to_string(),
            _ => "开启热点超时（系统没有响应）".to_string(),
        };
    }
    log::info!(target: "loy::assistant", "[hotspot] {} → ok={} state={} ssid={}", action.as_str(), st.ok, st.state, st.ssid);
    st
}

// ── 环境探测（Win32 IP Helper 收集 + 纯函数）──

use windows::Win32::NetworkManagement::IpHelper::{
    FreeMibTable, GetAdaptersAddresses, GetIpForwardTable2, GetIpNetTable2, GAA_FLAG_INCLUDE_PREFIX,
    IP_ADAPTER_ADDRESSES_LH, MIB_IPFORWARD_TABLE2, MIB_IPNET_TABLE2,
};
use windows::Win32::Networking::WinSock::AF_INET;

/// `sockaddr_in` 里 IPv4 地址的字节偏移（family u16 + port u16 = 4），逐字节读避免 union 转置。
fn ipv4_from_sockaddr(p: *const u8) -> Option<String> {
    if p.is_null() {
        return None;
    }
    // SAFETY：调用方保证 p 指向有效 sockaddr（MIB 表 / 适配器地址链的内存在表释放前有效）。
    let b = unsafe { std::slice::from_raw_parts(p.add(4), 4) };
    Some(format!("{}.{}.{}.{}", b[0], b[1], b[2], b[3]))
}

fn collect_adapters() -> Result<Vec<AdapterRow>, String> {
    let mut size: u32 = 0;
    // SAFETY：首次调用仅为取缓冲区长度（ERROR_BUFFER_OVERFLOW 预期路径）。
    unsafe {
        GetAdaptersAddresses(
            AF_INET.0 as u32,
            GAA_FLAG_INCLUDE_PREFIX,
            None,
            None,
            &mut size,
        )
    };
    if size == 0 {
        return Err("GetAdaptersAddresses 未返回任何网卡".to_string());
    }
    let mut buf = vec![0u8; size as usize];
    // SAFETY：buf 大小 = 上一步实测 size；成功后按链表遍历并在返回前释放（表由系统分配）。
    let rc = unsafe {
        GetAdaptersAddresses(
            AF_INET.0 as u32,
            GAA_FLAG_INCLUDE_PREFIX,
            None,
            Some(buf.as_mut_ptr() as *mut IP_ADAPTER_ADDRESSES_LH),
            &mut size,
        )
    };
    if rc != 0 {
        return Err(format!("GetAdaptersAddresses 失败（rc={rc}）"));
    }
    let mut rows = Vec::new();
    let mut node = buf.as_ptr() as *const IP_ADAPTER_ADDRESSES_LH;
    while !node.is_null() {
        // SAFETY：node 沿系统填充的链表遍历，buf 在本函数内存续期间存活。
        let a = unsafe { &*node };
        let guid = unsafe {
            if a.AdapterName.is_null() {
                String::new()
            } else {
                std::ffi::CStr::from_ptr(a.AdapterName.0 as *const _)
                    .to_string_lossy()
                    .into_owned()
            }
        };
        let friendly_name = if a.FriendlyName.is_null() {
            String::new()
        } else {
            // SAFETY：FriendlyName 为系统拥有的 NUL 结尾宽字符串。
            unsafe { windows::core::PCWSTR(a.FriendlyName.0 as *const u16).to_string().unwrap_or_default() }
        };
        let mut ipv4 = Vec::new();
        let mut u = a.FirstUnicastAddress;
        while !u.is_null() {
            // SAFETY：单播地址链同属系统内存。
            let entry = unsafe { &*u };
            if let Some(ip) = ipv4_from_sockaddr(entry.Address.lpSockaddr as *const u8) {
                ipv4.push(ip);
            }
            u = entry.Next;
        }
        rows.push(AdapterRow {
            guid,
            friendly_name,
            // SAFETY：Luid 是 union 的 u64 视图（NET_LUID_LH），系统填充的适配器记录恒已初始化。
            luid: unsafe { a.Luid.Value },
            ipv4,
        });
        node = a.Next;
    }
    Ok(rows)
}

fn collect_routes() -> Result<Vec<RouteRow>, String> {
    let mut table: *mut MIB_IPFORWARD_TABLE2 = std::ptr::null_mut();
    // SAFETY：出参 table 由系统分配，成功后用 FreeMibTable 释放。
    let rc = unsafe { GetIpForwardTable2(AF_INET, &mut table) };
    if rc.0 != 0 {
        return Err(format!("GetIpForwardTable2 失败（rc={}）", rc.0));
    }
    let mut rows = Vec::new();
    if !table.is_null() {
        // SAFETY：table 为刚取得的有效 MIB 表。
        let t = unsafe { &*table };
        let base = std::ptr::addr_of!(t.Table)
            .cast::<windows::Win32::NetworkManagement::IpHelper::MIB_IPFORWARD_ROW2>();
        for i in 0..t.NumEntries as usize {
            // SAFETY：NumEntries 与内联数组长度一致。
            let r = unsafe { &*base.add(i) };
            rows.push(RouteRow {
                prefix_len: r.DestinationPrefix.PrefixLength,
                // SAFETY：InterfaceLuid 是 union 的 u64 视图（NET_LUID_LH），MIB 表行恒已初始化。
                interface_luid: unsafe { r.InterfaceLuid.Value },
                metric: r.Metric,
            });
        }
        // SAFETY：table 由 GetIpForwardTable2 分配且未释放过。
        unsafe { FreeMibTable(table.cast::<core::ffi::c_void>().cast_const()) };
    }
    Ok(rows)
}

fn collect_neighbors() -> Result<Vec<NeighborRow>, String> {
    let mut table: *mut MIB_IPNET_TABLE2 = std::ptr::null_mut();
    // SAFETY：出参 table 由系统分配，成功后用 FreeMibTable 释放。
    let rc = unsafe { GetIpNetTable2(AF_INET, &mut table) };
    if rc.0 != 0 {
        return Err(format!("GetIpNetTable2 失败（rc={}）", rc.0));
    }
    let mut rows = Vec::new();
    if !table.is_null() {
        // SAFETY：table 为刚取得的有效 MIB 表。
        let t = unsafe { &*table };
        let base = std::ptr::addr_of!(t.Table)
            .cast::<windows::Win32::NetworkManagement::IpHelper::MIB_IPNET_ROW2>();
        for i in 0..t.NumEntries as usize {
            // SAFETY：NumEntries 与内联数组长度一致。
            let r = unsafe { &*base.add(i) };
            // Address 是 SOCKADDR_INET union；AF_INET 表里恒为 IPv4 视图，按 sockaddr
            // 布局（family u16 + port u16 + addr 4B）取地址字节。
            let ip = ipv4_from_sockaddr(&r.Address as *const _ as *const u8).unwrap_or_default();
            let len = (r.PhysicalAddressLength as usize).min(8);
            let mac = if len == 0 {
                String::new()
            } else {
                r.PhysicalAddress[..len]
                    .iter()
                    .map(|b| format!("{b:02X}"))
                    .collect::<Vec<_>>()
                    .join("-")
            };
            rows.push(NeighborRow {
                ip,
                mac,
                reachable: r.State != windows::Win32::Networking::WinSock::NlnsUnreachable,
            });
        }
        // SAFETY：table 由 GetIpNetTable2 分配且未释放过。
        unsafe { FreeMibTable(table.cast::<core::ffi::c_void>().cast_const()) };
    }
    Ok(rows)
}

/// 热点环境探测（契约 §4 `phone_hotspot_env`）。
///
/// 实现效果：收集失败（IP Helper 异常）⇒ `ok=false + error`；收集成功即使「热点没开 /
/// 没有手机连上」也是 `ok=true`（那是环境**状态**，不是错误——由界面按 S1/S2 引导）。
/// `wan_name` 优先 wpcap 设备名（含 GUID 可直接写默认网卡），wpcap 不可用 / 匹配不到时
/// 降级 Windows 适配器友好名并留日志（不影响 ok）。
pub fn probe_hotspot_env() -> PhoneHotspotEnv {
    let mut env = PhoneHotspotEnv::blank();
    let adapters = match collect_adapters() {
        Ok(v) => v,
        Err(e) => {
            env.error = e;
            return env;
        }
    };
    let routes = match collect_routes() {
        Ok(v) => v,
        Err(e) => {
            env.error = e;
            return env;
        }
    };
    let neighbors = match collect_neighbors() {
        Ok(v) => v,
        Err(e) => {
            env.error = e;
            return env;
        }
    };

    // 热点是否已开：本机有 192.168.137.x 地址（ICS 网段）。
    for a in &adapters {
        if let Some(ip) = a.ipv4.iter().find(|ip| ip.starts_with(ICS_SUBNET_PREFIX)) {
            env.hotspot_active = true;
            env.hotspot_ip = ip.clone();
            break;
        }
    }

    // WAN 出口：默认路由（跃点最小）→ 按 LUID 对齐网卡。
    if let Some(route) = pick_default_route(&routes) {
        if let Some(a) = adapters.iter().find(|a| a.luid == route.interface_luid) {
            env.wan_ip = a.ipv4.first().cloned().unwrap_or_default();
            env.wan_name = wan_display_name(a);
        }
    }
    if env.wan_name.is_empty() {
        // 无默认路由 / 对齐不到网卡 ⇒ 由界面落 no_wan_iface 降级（不猜卡）。
        env.wan_name = String::new();
    }

    env.clients = filter_hotspot_clients(&neighbors);
    env.ok = true;
    env
}

/// WAN 网卡显示名：优先 wpcap 设备名（`\Device\NPF_{GUID}`，可直接喂 `save_default_iface`）。
fn wan_display_name(a: &AdapterRow) -> String {
    match crate::assistant_protocol_capture::list_ifaces() {
        Ok(list) => {
            if let Some(i) = crate::assistant_protocol_capture::find_iface_by_guid(&list, &a.guid) {
                return i.name.clone();
            }
            a.friendly_name.clone()
        }
        Err(e) => {
            log::warn!(target: "loy::assistant", "[hotspot] wpcap 网卡枚举不可用，wan_name 降级友好名：{e}");
            a.friendly_name.clone()
        }
    }
}

/// 默认路由出口适配器 GUID（热点模式选道提示；轻量：只查网卡 + 路由，不查邻居）。
///
/// 实现效果：`pick_default_route` 命中行的 LUID → 对齐网卡记录的 GUID 字符串；
/// 收集失败 / 无默认路由 / GUID 为空 ⇒ `None`（调用方回落既有排序，不猜）。
pub fn wan_hint_guid() -> Option<String> {
    let adapters = collect_adapters().ok()?;
    let routes = collect_routes().ok()?;
    let route = pick_default_route(&routes)?;
    adapters
        .iter()
        .find(|a| a.luid == route.interface_luid)
        .map(|a| a.guid.clone())
        .filter(|g| !g.is_empty())
}

// ── Tauri 命令（批 1 只挂命令与契约；UI 与采集接线归批 2）──

/// 开 / 关 / 查移动热点。阻塞 ≤ ~12s，故走 `spawn_blocking`（不占主线程）。
/// 运行期失败**不 Err**：按契约落 `ok=false + error`（界面据此降级）。
#[tauri::command]
pub async fn phone_hotspot(action: String) -> Result<PhoneHotspotState, String> {
    let act = parse_action(&action)?;
    let st = tauri::async_runtime::spawn_blocking(move || run_tethering(act))
        .await
        .map_err(|e| format!("热点任务异常：{e}"))?;
    Ok(st)
}

/// 热点环境探测（热点是否已开 / 手机连了几台 / 该抓哪块网卡）。同上，失败落 DTO。
#[tauri::command]
pub async fn phone_hotspot_env() -> Result<PhoneHotspotEnv, String> {
    let env = tauri::async_runtime::spawn_blocking(probe_hotspot_env)
        .await
        .map_err(|e| format!("热点探测任务异常：{e}"))?;
    Ok(env)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_action_accepts_contract_values_only() {
        assert_eq!(parse_action("on"), Ok(HotspotAction::On));
        assert_eq!(parse_action("OFF"), Ok(HotspotAction::Off));
        assert_eq!(parse_action(" Status "), Ok(HotspotAction::Status));
        assert!(parse_action("restart").is_err());
        assert!(parse_action("").is_err());
    }

    #[test]
    fn state_str_maps_winrt_enum() {
        use windows::Networking::NetworkOperators::TetheringOperationalState as S;
        assert_eq!(state_str(S::On), "On");
        assert_eq!(state_str(S::Off), "Off");
        assert_eq!(state_str(S::InTransition), "InTransition");
        assert_eq!(state_str(S::Unknown), "Unknown");
    }

    #[test]
    fn pick_default_route_prefers_smallest_metric() {
        let rows = vec![
            RouteRow { prefix_len: 0, interface_luid: 1, metric: 50 },
            RouteRow { prefix_len: 0, interface_luid: 2, metric: 25 },
            RouteRow { prefix_len: 24, interface_luid: 3, metric: 5 }, // 非默认路由不参与
        ];
        let best = pick_default_route(&rows).expect("应命中默认路由");
        assert_eq!(best.interface_luid, 2);
        assert_eq!(pick_default_route(&[]), None);
        assert_eq!(
            pick_default_route(&[RouteRow { prefix_len: 24, interface_luid: 9, metric: 1 }]),
            None
        );
    }

    #[test]
    fn filter_hotspot_clients_drops_broadcast_and_unreachable() {
        let rows = vec![
            // 真手机
            NeighborRow { ip: "192.168.137.25".into(), mac: "AA-BB-CC-DD-EE-FF".into(), reachable: true },
            // 广播地址（同行实测坑：.255 + FF MAC 会误报「已连上 2 台」）
            NeighborRow { ip: "192.168.137.255".into(), mac: "FF-FF-FF-FF-FF-FF".into(), reachable: true },
            // 组播
            NeighborRow { ip: "224.0.0.1".into(), mac: "01-00-5E-00-00-01".into(), reachable: true },
            // 不可达残条
            NeighborRow { ip: "192.168.137.30".into(), mac: "11-22-33-44-55-66".into(), reachable: false },
            // 空 MAC
            NeighborRow { ip: "192.168.137.31".into(), mac: String::new(), reachable: true },
            // 非热点网段
            NeighborRow { ip: "192.168.1.5".into(), mac: "AA-BB-CC-DD-EE-00".into(), reachable: true },
            // 另一台真手机（冒号分隔 MAC 也要过）
            NeighborRow { ip: "192.168.137.26".into(), mac: "aa:bb:cc:dd:ee:01".into(), reachable: true },
        ];
        let out = filter_hotspot_clients(&rows);
        let ips: Vec<_> = out.iter().map(|c| c.ip.as_str()).collect();
        assert_eq!(ips, vec!["192.168.137.25", "192.168.137.26"]);
    }

    #[test]
    fn filter_hotspot_clients_empty_input() {
        assert!(filter_hotspot_clients(&[]).is_empty());
    }
}
