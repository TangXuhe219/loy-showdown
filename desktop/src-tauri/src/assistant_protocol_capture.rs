//! 线 B2：Windows live 取流适配（Npcap `wpcap.dll` 动态加载 + 用户态三段递进过滤 + B2-2 解析流水线）。
//!
//! 规范依据：`temp_references/docs/悬浮助手_线B2_Windows_live取流适配_实施规范_20260918.md`；
//! 架构依据：ADR-043（Windows live 取流）D4/D6 —— **不引入 BPF**，一切过滤在用户态；
//! 移植来源：`tools/protocol/wpcap.py` / `tools/protocol/ifaces.py`（Python 开发机工具层按
//! L1-001 不进 `core/`；「取流前的平台适配」属 R-2a，落在本 crate）。
//!
//! 本模块边界（B2-2 已落地，2026-09-20；此前「外壳全活、解析挂空」边界作废）：
//! - **取流外壳**：DLL 动态加载 / `pcap_pkthdr` ABI 断言 / 设备枚举 / 默认网卡持久化 /
//!   用户态 TCP + 端口过滤 / 契约载荷与 capture 状态归一（B2-3）/ 采集会话（B2-4：
//!   进程级句柄 + 后台线程 + 状态迁移 + 三命令）；
//! - **解析流水线（B2-2，子模块 [`pipeline`]）**：命中段 → `FlowReassembler`（增量
//!   `snapshot`）→ BE21 切分 → `0x1002` 采钥 → `0x4013` 解密 → TGCP → `0x1316` 白名单
//!   事件（`lineup_whitelist`）+ `0x131a` 回合观测事件（`turn_observation`，E-15 观测量）。
//!   live 采集线程与离线回放测试（A3 对账）共用同一条流水线
//!   ——「live 壳换数据源，解析零分叉」（§B2-6）。
//!
//! 纪律（逐条对齐 Python 底座）：
//! - Npcap 缺失 ⇒ **显式环境错误 + 安装提示**，绝不静默兜底（L1-019）；
//! - `pcap_pkthdr` 布局是跨进程 ABI 假设 ⇒ 加载成功后**立即断言 16 字节**，
//!   宁可失败也不错位解析（L1-019）；
//! - `pcap_if.flags` 在 Windows Npcap 下**恒不填充**（连 `\Device\NPF_Loopback` 的 loopback
//!   位均为 0）⇒ 保留字段维持 ABI、**不消费**，不提供 up/running 形式标记（存在性 ≠ 能力）；
//! - 设备名匹配**精确**、禁子串 / 前缀模糊（选错网卡代价高）。
//!
//! 端口口径（`PROTOCOL_PORT`）：`8195` 为**实测归纳口径**（L1-019 近似债 · 2026-09-18
//! 用户裁定），**非权威文档**；已知偏差 = 服务端多端口 / 端口变更会漏包；收敛路径 = M1
//! 真机 live 实跑（分派总清单 T-1）校正；若出现 `key_missing` 且流量采集计数正常即触发重核。
//! 过滤语义 = **双向端口匹配**（对齐 `state/campaign_20260915_0710/_pcap_conns.py:68`）。
//!
//! 合规：✅ 符合 L1-001（平台依赖不入 core）、L1-012（状态文件 schema 版本化）、
//! L1-019（环境缺失 / ABI 不符 / 状态损坏显式报错 + 端口近似债登记）。

use std::ffi::{c_char, c_int, c_long, c_uint, c_void, CStr, CString};
use std::net::SocketAddr;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicI64, AtomicU32, AtomicU64, AtomicU8, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use libloading::Library;
use protocol_wire::{extract_tcp, TcpSegment, DLT_EN10MB, DLT_NULL, DLT_RAW};
use serde::Serialize;
use tauri::{AppHandle, Emitter, Manager};

/// ADR-365：一键日志包复用账本导出（`export_zip`）与构建版本戳（`current_info`），
/// 故模块可见性放宽到 crate 内（仍不对外）。
pub(crate) mod ledger;
mod census;
mod panel_replay;
mod pipeline;
#[cfg(test)]
mod replay_tests;
use census::ConnCensus;
use pipeline::ProtocolPipeline;

// ── Npcap / libpcap C API 常量（公开 ABI，非源码复制） ──
/// `pcap_findalldevs` / `pcap_open_live` 的 `errbuf` 尺寸。
const PCAP_ERRBUF_SIZE: usize = 256;

/// wpcap.dll 常见安装位置：Npcap 默认装到 `System32\Npcap\`；兼容模式安装会额外把
/// wpcap.dll 暴露到系统 PATH（此时按 DLL 名搜索即可）。
const WPCAP_CANDIDATES: [&str; 2] = [r"C:\Windows\System32\Npcap\wpcap.dll", "wpcap.dll"];

/// Npcap 缺失时的固定用户提示。
///
/// 2026-10-16（用户拍板）：桌面端提示指向**随包安装器**（`assets/third_party/npcap-installer.exe`，
/// 经 bundle.resources 随安装包分发，前端提示条「立即安装」直接拉起），官网链接保留兜底；
/// `tools/protocol/wpcap.py::NPCAP_INSTALL_HINT` 仍为官网下载口径（Python 开发机工具无随包
/// 安装器），两侧自此**有意分叉**，勿互相回抄。
const NPCAP_INSTALL_HINT: &str = "未找到数据组件。请先安装数据组件后重试——桌面端可点提示条「立即安装」运行随包安装器（安装时勾选兼容模式选项）。";

/// 随包 Npcap 安装器相对路径（与 tauri.conf.json `bundle.resources` 映射目标一致）。
const NPCAP_INSTALLER_REL: &str = "assets/third_party/npcap-installer.exe";

/// 修复辅助脚本相对路径（随包分发；由 [`assistant_repair_npcap`] 以提权方式执行）。
///
/// 脚本职责（2026-10-29 重写，实机事故结论）：等待本进程退出释放 `wpcap.dll` → 清理
/// 阻塞安装的旧 netcfg 组件（`netcfg -u`）→ 拉起**安装器 GUI**（公开版 Npcap 明确拒绝
/// `/S`，只有 OEM 版支持静默）→ 读回安装器退出码 → 做能力验证（服务 + 物理网卡）→
/// 写结果文件 → 自动重新拉起应用。
/// **必须随应用同版本分发**，勿单独外发（与 support 版 `tools/npcap_repair_engine.ps1`
/// 职责不同：那份面向任意机器只读诊断/显式清理，本份只做「本应用自身安装/修复」）。
const NPCAP_REPAIR_SCRIPT_REL: &str = "assets/third_party/npcap_self_repair.ps1";

/// `pcap_pkthdr` 期望尺寸：Windows `long` = 32 位 ⇒ timeval 8 + caplen 4 + len 4 = 16。
const PKTHDR_EXPECTED_SIZE: usize = 16;

/// 协议端口（**实测归纳口径 · L1-019 近似债**，见模块头注释；过滤为双向匹配）。
pub const PROTOCOL_PORT: u16 = 8195;

/// 支持的数据链路类型（ADR-043 §4.3 第 ① 段；与 `protocol-wire::flows` 同源常量）。
const SUPPORTED_DLT: [i32; 3] = [DLT_EN10MB, DLT_NULL, DLT_RAW];

// ── 默认网卡持久化（应用数据目录下 default_iface.json） ──
/// 状态文件 schema 版本（L1-012）。
const DEFAULT_IFACE_SCHEMA_VERSION: u32 = 1;
/// 状态文件字段名。
const DEFAULT_IFACE_FIELD: &str = "default_iface";
/// 状态文件名（落在 `app_data_dir()` 下）。
const DEFAULT_IFACE_FILE: &str = "default_iface.json";

// ── 采集会话参数（值逐字移植 `tools/protocol/capture.py:50-55`） ──
/// 流量采集快照长度：对局报文远小于此，足够容纳完整帧、避免截断破坏解析。
const DEFAULT_SNAPLEN: usize = 65536;
/// snaplen 上限校验（沿用 libpcap 上限，防损坏 / 异常值触发超大分配）。
const MAX_SNAPLEN: usize = 262144;
/// live 读超时（毫秒）：控制采集线程的退出响应延迟。
/// 【F-42 根治后角色变更（2026-10-16）】非阻塞模式成功时仅作为 `pcap_open_live`
/// 的驱动侧缓冲参数（读返回不再依赖它）；仅当 `pcap_setnonblock` 失败回退阻塞
/// 模式时，才恢复为「读返回周期 = 退出响应上限」的旧语义。
const DEFAULT_READ_TIMEOUT_MS: c_int = 1000;
/// F-42 根治（2026-10-16）：非阻塞采集轮询间隔（毫秒）。
///
/// 非阻塞下 `pcap_next_ex` 立即返回，空转需自旋间隔；2ms ≈ 500 次/秒检查——
/// 游戏协议包量为几十包/秒量级，CPU 成本可忽略，而停采/退出响应与批窗口
/// 从「读超时 1s 兜底」收紧到毫秒级。`pcap_setnonblock` 失败（回退阻塞）时
/// 本常量不参与（阻塞模式无 sleep）。
const READ_POLL_MS: u64 = 2;
/// 混杂模式开关：显式传 `1`（2026-09-18 用户裁定，对齐 Python 实测基线）。
const PROMISC: c_int = 1;

// ══════════════════════════════════════════════════════════════════════════
// 错误类型：环境类与运行时类严格分离（ADR-043 §3.4）
// ══════════════════════════════════════════════════════════════════════════

/// 环境类错误（面向用户、可自救）：Npcap 缺失 / 符号缺失 / ABI 不符 / 设备不存在 /
/// 状态文件损坏。
///
/// 与运行时 / 内部错误**不得混为一类**：本类型的 `to_string()` 可直接呈给用户
/// （如降级态的 `degradedReason`），不得承载面向日志的内部细节。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ProtocolEnvError(String);

impl ProtocolEnvError {
    /// `pub(crate)`（ADR-449）：采集 worker 模块构造同类错误（同一错误语义，不另建类型）。
    pub(crate) fn new(message: impl Into<String>) -> Self {
        Self(message.into())
    }

    /// 错误正文（供 UI / 日志直接消费）。
    pub fn message(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Display for ProtocolEnvError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ProtocolEnvError {}

// ══════════════════════════════════════════════════════════════════════════
// ctypes 结构体等价物（libpcap 公开 ABI；字段序 / 位宽逐字对齐 wpcap.py）
// ══════════════════════════════════════════════════════════════════════════

/// `pcap_addr`：字段序对齐 libpcap/WinPcap 公开头文件。
#[repr(C)]
struct PcapAddr {
    next: *mut PcapAddr,
    addr: *mut c_void,
    netmask: *mut c_void,
    broadaddr: *mut c_void,
    dstaddr: *mut c_void,
}

/// `pcap_if`：只取 `name` / `description` / `addresses`（`flags` 保留位宽，不消费）。
///
/// ⚠️ 字段序必须是 libpcap 头文件的 `next / name / description / addresses / flags`：
/// **`addresses` 在 `flags` 之前**。2026-11-03 实机 `dump_iface_classification` 抓出
/// 旧布局把 `flags` 放在 `addresses` 前面（当时两字段都没人读，错误一直没暴露），
/// 一旦消费地址链表就会读到 `flags` + 未初始化 padding ⇒ 野指针（misaligned deref abort）。
#[repr(C)]
struct PcapIf {
    next: *mut PcapIf,
    name: *const c_char,
    description: *const c_char,
    addresses: *mut PcapAddr,
    flags: c_uint,
}

/// `struct timeval`：Windows `long` = **32 位**，故两字段均为 `c_long`。
#[repr(C)]
struct Timeval {
    tv_sec: c_long,
    tv_usec: c_long,
}

/// `struct pcap_pkthdr`（`pcap_next_ex` 回填）。
#[repr(C)]
struct PcapPkthdr {
    ts: Timeval,
    /// 实际抓到的字节数（可能被 snaplen 截断）。
    caplen: c_uint,
    /// 线上原始长度（`len > caplen` ⇒ 截断帧，如实计数、不补齐）。
    len: c_uint,
}

/// `struct pcap_stat`（`pcap_stats` 回填；丢包如实上报）。
#[repr(C)]
struct PcapStat {
    ps_recv: c_uint,
    ps_drop: c_uint,
    ps_ifdrop: c_uint,
}

// ── 10 个 C API 函数指针类型（ADR-043 §3.1 全集 + F-42 breakloop + F-42 根治 setnonblock；无 BPF 相关符号） ──
type PcapFindAllDevs = unsafe extern "C" fn(*mut *mut PcapIf, *mut c_char) -> c_int;
type PcapFreeAllDevs = unsafe extern "C" fn(*mut PcapIf);
type PcapOpenLive =
    unsafe extern "C" fn(*const c_char, c_int, c_int, c_int, *mut c_char) -> *mut c_void;
type PcapNextEx = unsafe extern "C" fn(*mut c_void, *mut *mut PcapPkthdr, *mut *mut u8) -> c_int;
type PcapDataLink = unsafe extern "C" fn(*mut c_void) -> c_int;
type PcapStats = unsafe extern "C" fn(*mut c_void, *mut PcapStat) -> c_int;
type PcapGetErr = unsafe extern "C" fn(*mut c_void) -> *const c_char;
type PcapClose = unsafe extern "C" fn(*mut c_void);
/// F-42（2026-10-07）：`pcap_breakloop`——跨线程唤醒卡在阻塞读里的 `pcap_next_ex`
/// （libpcap 信号处理器级安全：只置标志/发取消信号，不碰句柄所有权，永不 close）。
type PcapBreakloop = unsafe extern "C" fn(*mut c_void);
/// F-42 根治（2026-10-16）：`pcap_setnonblock`——把句柄置非阻塞模式。
/// 非阻塞下 `pcap_next_ex` **立即返回**（无包 = 0），采集线程**永不驻留内核阻塞
/// 等待**——从机制上消除「驱动阻塞读卡死 ⇒ 线程不可销毁 ⇒ 进程内核僵尸」整类
/// 残留面（2026-10-16 六例实证）。失败（个别驱动不支持）⇒ 回退阻塞模式 +
/// 既有 breakloop 防线（代码零删除）。
type PcapSetNonblock = unsafe extern "C" fn(*mut c_void, c_int, *mut c_char) -> c_int;

/// 已加载的 wpcap 运行时：持有 DLL 句柄（进程生命周期内不释放）+ 10 个函数指针。
///
/// `Library` 自身 `Send + Sync`（libloading 显式实现），函数指针亦 `Send + Sync`，
/// 故本结构可安全置于 `static`。
struct WpcapApi {
    /// 持有 DLL 句柄，进程生命周期内不释放（`Drop` 时 `FreeLibrary`）。
    _lib: Library,
    find_all_devs: PcapFindAllDevs,
    free_all_devs: PcapFreeAllDevs,
    open_live: PcapOpenLive,
    next_ex: PcapNextEx,
    datalink: PcapDataLink,
    stats: PcapStats,
    geterr: PcapGetErr,
    close: PcapClose,
    /// F-42：跨线程唤醒阻塞读（stop 侧调用；详见类型注释）。
    breakloop: PcapBreakloop,
    /// F-42 根治：非阻塞模式开关（open 后调用；详见类型注释）。
    set_nonblock: PcapSetNonblock,
}

impl WpcapApi {
    /// 按候选路径顺序加载 wpcap.dll，声明 10 个符号并断言 pkthdr ABI。
    ///
    /// 任一候选成功即返回；全失败 ⇒ [`NPCAP_INSTALL_HINT`] + 最后一次加载错误。
    fn load() -> Result<Self, ProtocolEnvError> {
        let mut last_err: Option<libloading::Error> = None;
        let mut loaded: Option<Library> = None;
        for candidate in WPCAP_CANDIDATES {
            // SAFETY: 仅是加载 DLL 句柄；不执行其代码。句柄随 `Library` 生命周期管理。
            match unsafe { Library::new(candidate) } {
                Ok(lib) => {
                    loaded = Some(lib);
                    break;
                }
                Err(e) => last_err = Some(e),
            }
        }
        let lib = match loaded {
            Some(lib) => lib,
            None => {
                let detail = last_err
                    .map(|e| e.to_string())
                    .unwrap_or_else(|| "未知".to_string());
                return Err(ProtocolEnvError::new(format!(
                    "{NPCAP_INSTALL_HINT}（最后加载错误：{detail}）"
                )));
            }
        };

        // pkthdr ABI 断言：不符即平台假设错误 → 显式失败，禁止错位解析（L1-019）。
        let pkthdr_size = std::mem::size_of::<PcapPkthdr>();
        if pkthdr_size != PKTHDR_EXPECTED_SIZE {
            return Err(ProtocolEnvError::new(format!(
                "pcap_pkthdr 结构体 ABI 不符：期望 {PKTHDR_EXPECTED_SIZE} 字节，实际 {pkthdr_size} 字节（本模块按 Windows 32 位 long 假设）"
            )));
        }

        // SAFETY: 符号名取自 libpcap 公开 ABI；`get` 的生命周期绑定 `lib`，
        // 解引用即复制函数指针，指针值在该模块被卸载前始终有效——而本模块不卸载它。
        let api = unsafe {
            Self {
                find_all_devs: *lib
                    .get(b"pcap_findalldevs\0")
                    .map_err(|e| symbol_error("pcap_findalldevs", e))?,
                free_all_devs: *lib
                    .get(b"pcap_freealldevs\0")
                    .map_err(|e| symbol_error("pcap_freealldevs", e))?,
                open_live: *lib
                    .get(b"pcap_open_live\0")
                    .map_err(|e| symbol_error("pcap_open_live", e))?,
                next_ex: *lib
                    .get(b"pcap_next_ex\0")
                    .map_err(|e| symbol_error("pcap_next_ex", e))?,
                datalink: *lib
                    .get(b"pcap_datalink\0")
                    .map_err(|e| symbol_error("pcap_datalink", e))?,
                stats: *lib
                    .get(b"pcap_stats\0")
                    .map_err(|e| symbol_error("pcap_stats", e))?,
                geterr: *lib
                    .get(b"pcap_geterr\0")
                    .map_err(|e| symbol_error("pcap_geterr", e))?,
                close: *lib
                    .get(b"pcap_close\0")
                    .map_err(|e| symbol_error("pcap_close", e))?,
                breakloop: *lib
                    .get(b"pcap_breakloop\0")
                    .map_err(|e| symbol_error("pcap_breakloop", e))?,
                set_nonblock: *lib
                    .get(b"pcap_setnonblock\0")
                    .map_err(|e| symbol_error("pcap_setnonblock", e))?,
                _lib: lib,
            }
        };
        Ok(api)
    }
}

/// wpcap.dll 缺符号 ⇒ 环境类错误（通常为不兼容的 WinPcap / 版本混装）。
fn symbol_error(name: &str, e: libloading::Error) -> ProtocolEnvError {
    ProtocolEnvError::new(format!(
                "数据组件不兼容（缺少符号 {name}）：{e}"
    ))
}

/// 进程级 wpcap 运行时缓存（首次成功加载后复用；失败不缓存，每次如实报错）。
static WPCAP: OnceLock<WpcapApi> = OnceLock::new();

/// 取得（必要时加载）wpcap 运行时；失败抛 [`ProtocolEnvError`]。
fn wpcap() -> Result<&'static WpcapApi, ProtocolEnvError> {
    if let Some(api) = WPCAP.get() {
        return Ok(api);
    }
    let api = WpcapApi::load()?;
    Ok(WPCAP.get_or_init(|| api))
}

// ══════════════════════════════════════════════════════════════════════════
// 字符串解码（对齐 wpcap.py::decode_ansi）
// ══════════════════════════════════════════════════════════════════════════

/// 解码 wpcap 返回的字符串：设备名为 ASCII；描述可能为本地码页。
///
/// 三级降级：UTF-8 → 本地 ANSI 码页（`MultiByteToWideChar(CP_ACP)`，等价 Python
/// `b.decode("mbcs")`）→ 替换字符兜底。**任一级都不静默丢内容**（末级显式 U+FFFD）。
pub fn decode_ansi(bytes: &[u8]) -> String {
    if bytes.is_empty() {
        return String::new();
    }
    if let Ok(s) = std::str::from_utf8(bytes) {
        return s.to_string();
    }
    if let Some(s) = decode_acp(bytes) {
        return s;
    }
    String::from_utf8_lossy(bytes).into_owned()
}

/// 本地 ANSI 码页 → UTF-16 → UTF-8（`MultiByteToWideChar(CP_ACP, MB_ERR_INVALID_CHARS)`）。
///
/// 两段式：先以 `None` 探所需宽字符数，再填充。任一段返回 ≤ 0（非法字节序列）⇒ `None`，
/// 由调用方降级到替换字符（对齐 Python 的 `UnicodeDecodeError` 分支）。
fn decode_acp(bytes: &[u8]) -> Option<String> {
    use windows::Win32::Globalization::{
        MultiByteToWideChar, CP_ACP, MB_ERR_INVALID_CHARS,
    };

    // SAFETY: 只读入参切片 + 空出参（探长）；返回值为所需宽字符数。
    let needed = unsafe { MultiByteToWideChar(CP_ACP, MB_ERR_INVALID_CHARS, bytes, None) };
    if needed <= 0 {
        return None;
    }
    let mut buf = vec![0u16; needed as usize];
    // SAFETY: 出参切片长度与上一步探得的所需长度一致。
    let written = unsafe {
        MultiByteToWideChar(CP_ACP, MB_ERR_INVALID_CHARS, bytes, Some(&mut buf))
    };
    if written <= 0 {
        return None;
    }
    buf.truncate(written as usize);
    Some(String::from_utf16_lossy(&buf))
}

/// C 侧 NUL 结尾字符串 → 原始字节（空指针 ⇒ 空切片）。
///
/// # Safety
/// `p` 若非空，必须指向一个 NUL 结尾、在调用期间有效的 C 字符串。
unsafe fn cstr_bytes<'a>(p: *const c_char) -> &'a [u8] {
    if p.is_null() {
        return &[];
    }
    CStr::from_ptr(p).to_bytes()
}

// ══════════════════════════════════════════════════════════════════════════
// 设备枚举（E-02；对齐 ifaces.py::list_ifaces / find_iface）
// ══════════════════════════════════════════════════════════════════════════

/// 单个可流量采集网卡（`pcap_findalldevs` 单条结果）。
///
/// 说明：能出现在枚举结果中 = Npcap 枚举可见 = 可流量采集，故**不附加 up/running 标记**
/// （Windows Npcap 不填充 `flags`，见模块头注释）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Iface {
    /// 设备名原文，如 `\Device\NPF_{GUID}`（设置默认网卡须**精确匹配**）。
    pub name: String,
    /// 人类可读描述（实测可能为空串）。
    pub description: String,
    /// 是否持有可用 IPv4（非 `0.0.0.0`、非 `169.254/16` 链路本地）。
    ///
    /// 只作**选道排序偏好**，不作可用性判据：Npcap 不填地址时恒 `false`，
    /// 此时自动选道回落到枚举顺序（L1-019：不把「拿不到地址」当成「没联网」）。
    /// 用途 = 同一台机器上区分 Wi-Fi / 以太网：拔了网线的那块仍可枚举、仍能打开句柄，
    /// 但没有 IP ⇒ 选中必然 0 帧（2026-11-03 用户反馈：多网卡时自动选错）。
    pub has_ipv4: bool,
}

/// 枚举 Npcap 可见网卡（= 可流量采集网卡）；Npcap 不可用 ⇒ [`ProtocolEnvError`]。
///
/// 纪律：**绝不返回伪造的空列表**（`rc != 0` 时如实报错，L1-019）。
pub fn list_ifaces() -> Result<Vec<Iface>, ProtocolEnvError> {
    let api = wpcap()?;
    let mut head: *mut PcapIf = std::ptr::null_mut();
    let mut errbuf = [0 as c_char; PCAP_ERRBUF_SIZE];
    // SAFETY: `head` 为出参、`errbuf` 长度即 ABI 约定的 PCAP_ERRBUF_SIZE。
    let rc = unsafe { (api.find_all_devs)(&mut head, errbuf.as_mut_ptr()) };
    if rc != 0 {
        // SAFETY: 失败路径下 errbuf 由 wpcap 写入 NUL 结尾消息。
        let detail = unsafe { decode_ansi(cstr_bytes(errbuf.as_ptr())) };
        return Err(ProtocolEnvError::new(format!(
            "pcap_findalldevs 失败（rc={rc}）：{detail}"
        )));
    }

    let mut ifaces = Vec::new();
    let mut node = head;
    while !node.is_null() {
        // SAFETY: 链由 wpcap 分配；`node` 非空即有效，且在下方的 freealldevs 前一直存活。
        let info = unsafe { &*node };
        // SAFETY: `name` / `description` 为 wpcap 拥有的 NUL 结尾字符串，随链表一同释放。
        let (name, description) =
            unsafe { (decode_ansi(cstr_bytes(info.name)), decode_ansi(cstr_bytes(info.description))) };
        // 2026-11-03：地址链表此前只用于维持 ABI 偏移，现在用来判断「这块网卡真的在联网」。
        // 选道必须在「虚拟适配器」之外再排除「没有 IP 的网卡」——后者在 Wi-Fi↔以太网
        // 切换 / 拔网线后仍可枚举、仍能开句柄，但永远 0 帧。
        let mut has_ipv4 = false;
        let mut addr = info.addresses;
        while !addr.is_null() {
            // SAFETY: 地址链表由 wpcap 分配，`addr` 非空即有效，随链表一同释放。
            let entry = unsafe { &*addr };
            // SAFETY: `entry.addr` 同属 wpcap 链表（可能为空，函数内部判空）。
            if unsafe { sockaddr_is_usable_ipv4(entry.addr) } {
                has_ipv4 = true;
                break;
            }
            addr = entry.next;
        }
        ifaces.push(Iface { name, description, has_ipv4 });
        node = info.next;
    }

    // 与 Python 的 `finally` 同义：无论遍历是否提前结束都释放链表。
    // SAFETY: `head` 由 pcap_findalldevs 分配，此处未释放过，且不再使用。
    unsafe { (api.free_all_devs)(head) };
    Ok(ifaces)
}

/// `pcap_addr.addr` 指向的 `sockaddr` 是否为**可用 IPv4**。
///
/// 判据：`sa_family == AF_INET(2)` 且地址既非 `0.0.0.0` 也非 `169.254/16`
/// （APIPA = 网线没插 / 没拿到 DHCP 时 Windows 自给的链路本地地址）。
///
/// Windows `sockaddr_in` 布局：`{ u16 sin_family; u16 sin_port; u8 sin_addr[4]; u8 zero[8] }`
/// —— family 在偏移 0，地址在偏移 4（网络字节序，逐字节判断无需转换）。
/// `addr` 为空（Npcap 不填地址）⇒ 直接判否，绝不 deref 空指针。
///
/// # Safety
/// `sa` 必须是 wpcap 分配的有效 `sockaddr` 或空指针（本函数只做判空 + 定长读取）。
unsafe fn sockaddr_is_usable_ipv4(sa: *mut c_void) -> bool {
    if sa.is_null() {
        return false;
    }
    let family = std::ptr::read_unaligned(sa as *const u16);
    if family != 2 {
        // AF_INET6(23) / AF_LINK 等一律不参与排序（IPv6-only 机器仍回落到枚举顺序）。
        return false;
    }
    let octets = std::ptr::read_unaligned((sa as *const u8).add(4) as *const [u8; 4]);
    let unspecified = octets == [0, 0, 0, 0];
    let link_local = octets[0] == 169 && octets[1] == 254;
    !unspecified && !link_local
}

/// 按设备名**精确**查找（不做模糊匹配）；未找到返回 `None`。
pub fn find_iface(name: &str) -> Result<Option<Iface>, ProtocolEnvError> {
    Ok(list_ifaces()?.into_iter().find(|i| i.name == name))
}

/// DLT 数值 → 人类可读名（未知值如实标注 `unknown(n)`，不猜测，L1-019）。
pub fn dlt_name(dlt: i32) -> String {
    match dlt {
        DLT_NULL => "NULL(loopback)".to_string(),
        DLT_EN10MB => "EN10MB(以太网)".to_string(),
        DLT_RAW => "RAW(裸 IP)".to_string(),
        other => format!("unknown({other})"),
    }
}

/// DLT 支持性判定（ADR-043 §4.3 第 ① 段，起采时对句柄判定一次）。
///
/// 不支持 ⇒ 环境 / 配置类错误（**不猜测、不静默当成 IP 解析**）。
pub fn ensure_supported_dlt(dlt: i32) -> Result<(), ProtocolEnvError> {
    if SUPPORTED_DLT.contains(&dlt) {
        Ok(())
    } else {
        Err(ProtocolEnvError::new(format!(
            "不支持的数据链路类型：{}（本模块仅支持 EN10MB(1) / NULL(0) / RAW(101)）",
            dlt_name(dlt)
        )))
    }
}

// ══════════════════════════════════════════════════════════════════════════
// 默认网卡持久化（对齐 ifaces.py::load_default_iface / save_default_iface）
// ══════════════════════════════════════════════════════════════════════════

/// 默认网卡状态文件路径（`app_data_dir()/default_iface.json`）。
pub fn default_iface_path(app_data_dir: &Path) -> PathBuf {
    app_data_dir.join(DEFAULT_IFACE_FILE)
}

/// 读取并校验 default_iface.json 记录（本文件两个字段共用的读取路径）。
///
/// 文件不存在 ⇒ `Ok(None)`；损坏 / schema 不符 ⇒ [`ProtocolEnvError`]（**不静默当作
/// 未设置**，L1-019）。错误正文保持历史口径（与旧 `load_default_iface` 逐字一致）。
fn read_iface_record(
    app_data_dir: &Path,
) -> Result<Option<serde_json::Map<String, serde_json::Value>>, ProtocolEnvError> {
    let path = default_iface_path(app_data_dir);
    if !path.exists() {
        return Ok(None);
    }
    let corrupt = |detail: String| {
        ProtocolEnvError::new(format!(
            "默认网卡状态文件损坏：{}（{detail}）。可删除该文件后重新设置默认网卡。",
            path.display()
        ))
    };
    // 显式 UTF-8（git-safety 编码红线；对齐 Python `read_text(encoding="utf-8")`）。
    let text = std::fs::read_to_string(&path).map_err(|e| corrupt(e.to_string()))?;
    let raw: serde_json::Value = serde_json::from_str(&text).map_err(|e| corrupt(e.to_string()))?;

    let schema = raw.get("schema");
    if schema != Some(&serde_json::Value::from(DEFAULT_IFACE_SCHEMA_VERSION)) {
        return Err(ProtocolEnvError::new(format!(
            "默认网卡状态文件 schema 版本不匹配：期望 {DEFAULT_IFACE_SCHEMA_VERSION}，实际 {}（{}）",
            schema.map(|v| v.to_string()).unwrap_or_else(|| "null".to_string()),
            path.display()
        )));
    }
    Ok(raw.as_object().cloned())
}

/// 写回 default_iface.json（原子写：同目录 `*.tmp` + rename；显式 UTF-8；`indent=2` + 尾随换行）。
fn write_iface_record(
    app_data_dir: &Path,
    record: &serde_json::Map<String, serde_json::Value>,
) -> Result<(), ProtocolEnvError> {
    std::fs::create_dir_all(app_data_dir).map_err(|e| {
        ProtocolEnvError::new(format!(
            "无法创建应用数据目录：{}（{e}）",
            app_data_dir.display()
        ))
    })?;
    // 对齐 ifaces.py：`ensure_ascii=False` + `indent=2` + 尾随换行（serde_json 不转义非 ASCII）。
    let mut content = serde_json::to_string_pretty(record)
        .map_err(|e| ProtocolEnvError::new(format!("序列化默认网卡状态失败：{e}")))?;
    content.push('\n');
    let path = default_iface_path(app_data_dir);
    crate::atomic_write(&path, &content).map_err(ProtocolEnvError::new)
}

/// 读取默认网卡；未设置返回 `None`；文件损坏 / 版本不符 / 字段非法 ⇒ [`ProtocolEnvError`]
/// （**不静默当作未设置**，L1-019）。
pub fn load_default_iface(app_data_dir: &Path) -> Result<Option<String>, ProtocolEnvError> {
    let path = default_iface_path(app_data_dir);
    match read_iface_record(app_data_dir)? {
        None => Ok(None),
        Some(map) => match map.get(DEFAULT_IFACE_FIELD) {
            None | Some(serde_json::Value::Null) => Ok(None),
            Some(serde_json::Value::String(name)) if !name.is_empty() => Ok(Some(name.clone())),
            Some(_) => Err(ProtocolEnvError::new(format!(
                "默认网卡状态文件字段非法：{DEFAULT_IFACE_FIELD} 须为非空字符串或 null（{}）",
                path.display()
            ))),
        },
    }
}

/// 持久化默认网卡（原子写；**合并写**——保留同文件 `capture_mode` 等其它字段）。
///
/// 调用方：`assistant_protocol_set_iface`（用户手动切换）与 `resolve_capture_iface`
/// 的三处自动选择（自动选择同样写回，避免每次启动重算/重演）。
pub fn save_default_iface(app_data_dir: &Path, name: &str) -> Result<(), ProtocolEnvError> {
    let mut record = match read_iface_record(app_data_dir) {
        Ok(Some(map)) => map,
        Ok(None) => serde_json::Map::new(),
        Err(e) => {
            // 旧文件损坏：无法合并，按历史行为整记录重建（会丢 capture_mode）——留痕不静默。
            log::warn!("[protocol-capture] default_iface.json 损坏，本次整记录重建（capture_mode 回落 local）：{e}");
            serde_json::Map::new()
        }
    };
    record.insert(
        "schema".to_string(),
        serde_json::Value::from(DEFAULT_IFACE_SCHEMA_VERSION),
    );
    record.insert(
        DEFAULT_IFACE_FIELD.to_string(),
        serde_json::Value::from(name),
    );
    write_iface_record(app_data_dir, &record)
}

// ── 采集来源模式（ADR-355 契约 §4；随 default_iface.json 持久化，schema 不升版）──

/// 采集来源：本机游戏（默认；旧文件缺该字段即此值，向后兼容）。
pub const CAPTURE_MODE_LOCAL: &str = "local";
/// 采集来源：热点采集（手机流量经 ICS/NAT 从 WAN 网卡流出，规划 §2）。
pub const CAPTURE_MODE_PHONE: &str = "phone";
const CAPTURE_MODE_FIELD: &str = "capture_mode";

/// 读取采集来源模式：文件不存在 / 字段缺失 ⇒ `local`（向后兼容）；字段非法 ⇒ 错误（L1-019）。
pub fn load_capture_mode(app_data_dir: &Path) -> Result<String, ProtocolEnvError> {
    let path = default_iface_path(app_data_dir);
    match read_iface_record(app_data_dir)? {
        None => Ok(CAPTURE_MODE_LOCAL.to_string()),
        Some(map) => match map.get(CAPTURE_MODE_FIELD) {
            None | Some(serde_json::Value::Null) => Ok(CAPTURE_MODE_LOCAL.to_string()),
            Some(serde_json::Value::String(mode))
                if mode == CAPTURE_MODE_LOCAL || mode == CAPTURE_MODE_PHONE =>
            {
                Ok(mode.clone())
            }
            Some(_) => Err(ProtocolEnvError::new(format!(
                "默认网卡状态文件字段非法：{CAPTURE_MODE_FIELD} 须为 \"{CAPTURE_MODE_LOCAL}\" / \"{CAPTURE_MODE_PHONE}\"（{}）",
                path.display()
            ))),
        },
    }
}

/// 持久化采集来源模式（原子写；**合并写**——保留同文件默认网卡等其它字段）。
pub fn save_capture_mode(app_data_dir: &Path, mode: &str) -> Result<(), ProtocolEnvError> {
    if mode != CAPTURE_MODE_LOCAL && mode != CAPTURE_MODE_PHONE {
        return Err(ProtocolEnvError::new(format!(
            "采集来源模式非法：'{mode}'（契约仅接受 {CAPTURE_MODE_LOCAL} / {CAPTURE_MODE_PHONE}）"
        )));
    }
    let mut record = match read_iface_record(app_data_dir) {
        Ok(Some(map)) => map,
        Ok(None) => serde_json::Map::new(),
        Err(e) => {
            log::warn!("[protocol-capture] default_iface.json 损坏，本次整记录重建（默认网卡回落未设置）：{e}");
            serde_json::Map::new()
        }
    };
    record.insert(
        "schema".to_string(),
        serde_json::Value::from(DEFAULT_IFACE_SCHEMA_VERSION),
    );
    record.insert(
        CAPTURE_MODE_FIELD.to_string(),
        serde_json::Value::from(mode),
    );
    write_iface_record(app_data_dir, &record)
}

// ══════════════════════════════════════════════════════════════════════════
// 用户态三段递进过滤（ADR-043 §4.3；无 BPF）
// ══════════════════════════════════════════════════════════════════════════

/// 用户态单帧过滤结果（三段递进过滤的第 ③ 段产物）。
#[derive(Debug)]
pub enum FrameFilter {
    /// 命中：TCP 段且**双向**端口含 [`PROTOCOL_PORT`]（B2-2 起投递解析流水线）。
    Hit(Box<TcpSegment>),
    /// 非协议端口的 TCP 段（DBT-PROTO-083 连接普查用）：不投递解析流水线，
    /// 只按会话聚合帧数 / 字节 / 疑似 BE21 帧头——回答「对战流量是否走了别的连接」。
    OffPort(Box<TcpSegment>),
    /// 未命中（非 IPv4 / 非 TCP / IP 分片）——正常路径，不是错误。
    Miss,
    /// 解析失败（帧截断 / 头部非法 / DLT 不支持）——如实计数并留诊断样例（L1-019）。
    Malformed(String),
}

/// 单帧用户态过滤：① DLT 支持性由 [`ensure_supported_dlt`] 在起采时一次判定 →
/// ② 链路 / 网络 / 传输层解析（`protocol-wire::extract_tcp`，非 IPv4 / 非 TCP / 分片 ⇒ `Miss`）
/// → ③ 5-tuple 端口双向匹配（命中 ⇒ `Hit`；TCP 但端口不符 ⇒ `OffPort`，供连接普查）。
pub fn filter_frame(frame: &[u8], dlt: i32, ts_usec: u64) -> FrameFilter {
    match extract_tcp(frame, dlt, ts_usec) {
        Ok(Some(seg)) => {
            if seg.src_port == PROTOCOL_PORT || seg.dst_port == PROTOCOL_PORT {
                FrameFilter::Hit(Box::new(seg))
            } else {
                FrameFilter::OffPort(Box::new(seg))
            }
        }
        Ok(None) => FrameFilter::Miss,
        Err(e) => FrameFilter::Malformed(e.to_string()),
    }
}

// ══════════════════════════════════════════════════════════════════════════
// B2-3 契约生产段（单一真相源 = 分派总清单 §3.1，字段名逐字对齐、禁增删改）
// ══════════════════════════════════════════════════════════════════════════

/// 协议真值馈送事件名（B2 发 → B1 听）。
///
/// 命名说明：本 crate 其余事件常量用 `EV_*`（`assistant_overlay.rs`），此处按契约明文
/// **逐字** 取 `EVENT_PROTOCOL_FEED`——契约优先于本文件风格（总清单 §3.1）。
pub const EVENT_PROTOCOL_FEED: &str = "assistant://protocol-feed";

/// 协议→视觉即时触发事件（ADR-084）：关键数据类事件（回合动作 / 力竭 / 新局 / 结算 /
/// 白名单）到达即发一条轻量通知，前端据此立即触发一轮视觉 pulse（横幅 ROI 直采 + 差分
/// + OCR）与主轮询 kick——把「定时器等下一拍」换成「事件到了就去看」。
///
/// 协议侧只发通知**不抓帧**（采集解析模块不掺视觉执行）；载荷 = `{"reason": "turn"}`。
pub const EVENT_VISION_KICK: &str = "loy:assistant:vision-kick";

/// 载荷种类（总清单 §3.1）。`misalign_evidence`（verdict 形态）仍属不产——契约只发
/// **原始观测量**（§3.1bis 裁定），判定归 B1。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum ProtocolFeedKind {
    /// 白名单帧：`0x1316` 每次命中发一条（同一 run 内去重；B2-2 起由解析流水线产出）。
    LineupWhitelist,
    /// 回合观测帧：`0x131a` 回合计数变化时发一条（值级去重；E-15 协议侧证据观测量，
    /// PENDING-B2-3 解除条件①的运行期面。0x131a 双方各确认一次 ⇒ 重复值不发）。
    TurnObservation,
    /// 首发阵容帧：`0x3bc`（首发界面数据推送）内容变化时发一条——**首发界面打开时刻即发**，
    /// 早于 0x1316（确认首发）与用户点悬浮球的典型时刻（缺口台账 L-6 定论落地）。
    /// 我方 = f7×6 精灵名；敌方恒 `null`（f29 语义未定不猜，L1-019）。
    StarterLineup,
    /// 精灵阵亡帧：`0x1324` 表演流内嵌 dead_info（批 10 协议阵亡真值链，2026-09-22）。
    /// 仅携带 dead_info 的帧发（内容级去重）；`deaths_json` =
    /// `[{"casterId":..,"targetId":..,"deadType":..},...]`。id 簇 ↔ 侧别映射为显式假设
    /// （DBT-PROTO-011，`core/protocol-wire/src/faint.rs` 模块头「已知假设」）。
    PetFaint,
    /// 对局结算帧：`0x132c` f1.f6 结算码命中时发（ADR-081 协议终局判定——服务器权威
    /// 胜负/回合数/秒数；视觉结算画面降级为兜底）。`settle_json` =
    /// `{"resultCode":68,"resultName":"LOSE_HP","rounds":13,...}`。
    BattleSettle,
    /// capture 健康度迁移（**不含会话态**——会话感知归 B1 状态机，§B2-4）。
    Status,
    /// 本局身份判定（ADR-225 AD-1，2026-10-29）：`0x132c` 名单到达时按「锚点 × roster」定案，
    /// 每局至多一条。`identity_json` 携带 `mode`/`myPlayerId`/`needsBadgeProbe`/`sidePlayerIds`。
    ///
    /// 消费方 = ADR-221 三态机（`unknown → participate/spectate` 的协议证据位）与上传侧
    /// `myPlayerId`。**`mode=unknown` 不是失败**：它表示「本机锚点不在名单内，需角标裁决」，
    /// 消费方按未知处理（禁写身份、给简化面板），等 AD-2 裁决后热切换。
    IdentityVerdict,
    /// PVE 野怪展示字段（ADR-288 §八）：`0x1316` / `0x131a` 内容变化时发；`wild_units_json`
    /// 为 `protocol_wire::wild_encounter::wild_units_json` 产物，`[]` = 战斗结束或已无野怪。
    WildEncounter,
    /// 奉献层数累计（ADR-390）：`0x1324 et=2 buff_change` 累计值变化时发；
    /// `devotions_json` = `{"targets":[{"target":401,"devotions":{"power":1,...}}]}`。
    /// 侧别不在此处判定（簇↔侧由前端 roster/簇主证据映射，L1-019）。
    DevotionState,
    /// fallback_1316 兜底开局边界（ADR-468 D3/D4，2026-12-12）：官方移除 0x3bc 后，
    /// 0x1316 快照在「三语境 + 双轨守卫」下充当显示会话边界时发（每局至多一条）。
    /// `my_whitelist_json`/`enemy_whitelist_json` 携带本帧名单；TS 侧 `applyProtocolNewGameBoundary`
    /// 与 `starter_lineup` 共用边界漏斗，自动开局原因串区分来源。
    FallbackStarter,
}

/// `capture` 状态机取值（**严格三值**，总清单 §3.1）。
///
/// 子原因（Npcap 缺失 / 网卡打不开 / DLT 不支持，以及 B2-2 落地后的 `key_missing` /
/// `decrypt_fail`）**一律落 [`ProtocolFeedPayload::degraded_reason`]**，不得塞进本枚举取值
/// （规范 §B2-3 归一：原稿 `degraded(key_missing)` 形态作废）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum CaptureStatus {
    /// 句柄在采（进程级生命周期：仅显式 stop / 进程退出才停采）。
    Running,
    /// 未采（尚未起采 / 已显式停止）。
    Idle,
    /// 降级：环境或驱动持续故障 ⇒ **停发数据类事件、仅发 status**（B1 侧等同协议缺席，
    /// 视觉主源不倒置）。
    Degraded,
}

/// 野怪卡是否有内容（Rust 侧事实：采集管线见到野怪即置位，清空且无「上一只」才复位）。
///
/// 用途：`assistant_overlay::overlay_hide` 的**硬拦截**——战斗边界清屏（F-84）会把整窗隐藏，
/// 与野怪卡无关却会把卡一起压掉（实机「拖动/点击后浮窗消失」）。前端上报的标志若因构建陈旧
/// 或事件丢失失效，这里的事实仍然可靠（ADR-291 §九）。
pub static WILD_CARD_PRESENT: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// PVE 野怪卡功能开关（用户显式设置，默认开启；**只影响 PVE 野怪卡**，PVP 面板/悬浮行为不受影响）。
///
/// 关闭时不产出 `wild_encounter` 事件（不消耗、不渲染），PVP 链照常。
pub static WILD_CARD_ENABLED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(true);

/// 野怪卡快照缓存（current + previous）——前端挂载时查询，避免依赖 localStorage。
static PIPELINE_WILD: std::sync::Mutex<
    Option<(Vec<protocol_wire::wild_encounter::WildUnit>, Vec<protocol_wire::wild_encounter::WildUnit>)>,
> = std::sync::Mutex::new(None);

/// 管线每帧更新快照（与 feed 事件同源）。
pub fn store_wild_snapshot(
    current: &[protocol_wire::wild_encounter::WildUnit],
    previous: &[protocol_wire::wild_encounter::WildUnit],
) {
    if let Ok(mut guard) = PIPELINE_WILD.lock() {
        *guard = Some((current.to_vec(), previous.to_vec()));
    }
}

/// 当前野怪卡状态 `{"enabled":bool,"current":[..],"previous":[..]}`。
pub fn capture_wild_snapshot() -> String {
    let (current, previous) = PIPELINE_WILD
        .lock()
        .ok()
        .and_then(|g| g.clone())
        .unwrap_or_default();
    let enabled = WILD_CARD_ENABLED.load(std::sync::atomic::Ordering::Relaxed);
    let payload: serde_json::Value = serde_json::from_str(
        &protocol_wire::wild_encounter::wild_units_payload_json(&current, &previous),
    )
    .unwrap_or_else(|_| serde_json::json!({ "current": [], "previous": [] }));
    serde_json::json!({
        "enabled": enabled,
        "current": payload["current"].clone(),
        "previous": payload["previous"].clone(),
    })
    .to_string()
}

fn wild_card_enabled_path() -> std::path::PathBuf {
    crate::storage::data_dir().join("assistant_wild_card.json")
}

/// 读持久化的 PVE 野怪卡开关（缺失 ⇒ 默认开启）。
pub fn load_wild_card_enabled() -> bool {
    let enabled = std::fs::read_to_string(wild_card_enabled_path())
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
        .and_then(|v| v.get("enabled").and_then(|e| e.as_bool()))
        .unwrap_or(true);
    WILD_CARD_ENABLED.store(enabled, std::sync::atomic::Ordering::Relaxed);
    enabled
}

/// 当前野怪卡状态（`{"current":[..],"previous":[..],"enabled":bool}`）——前端挂载时拉取，
/// **单一真相源在 Rust**（不再用 localStorage 恢复，避免陈旧卡片/开关不同步）。
#[tauri::command]
pub async fn wild_card_state_json() -> Result<String, String> {
    let state = capture_wild_snapshot();
    Ok(state)
}

/// 读取 PVE 野怪卡开关。
#[tauri::command]
pub async fn assistant_get_wild_card_enabled() -> Result<bool, String> {
    Ok(WILD_CARD_ENABLED.load(std::sync::atomic::Ordering::Relaxed))
}

/// 设置 PVE 野怪卡开关（持久化；关闭即清空当前/上一只，避免残留）。
#[tauri::command]
pub async fn assistant_set_wild_card_enabled(
    app: tauri::AppHandle,
    enabled: bool,
) -> Result<bool, String> {
    WILD_CARD_ENABLED.store(enabled, std::sync::atomic::Ordering::Relaxed);
    let path = wild_card_enabled_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    std::fs::write(&path, serde_json::json!({ "enabled": enabled }).to_string())
        .map_err(|e| format!("写入野怪卡开关失败: {e}"))?;
    log::info!(target: "loy::assistant", "[wild] PVE 野怪卡开关 = {enabled}");
    // 广播给浮窗（开关影响文案与常驻表现），并立即按语义显隐。
    let _ = app.emit("loy:wild-card:enabled", enabled);
    // 开关直接控制**独立小窗**（不触碰透明 overlay，PVP 完全不受影响）。
    if enabled {
        let _ = crate::assistant_overlay::wildcard_window_show(app.clone()).await;
    } else {
        let _ = crate::assistant_overlay::wildcard_window_hide(app.clone()).await;
    }
    Ok(enabled)
}

/// `assistant://protocol-feed` 载荷（B1 接缝 `ProtocolFeedPayload` 的 Rust 侧同形）。
///
/// 字段缺省语义：`null` = **不可得**（禁止近似填充，L1-019）。逐条口径：
/// - `my_whitelist_json` / `enemy_whitelist_json`：`[["pet_name","form_name"],...]`，与 FFI
///   `set_recognition_whitelist` 入参同形（`core/ffi/src/lib.rs:8233` 测试锚）；空数组 = 合法
///   （识别到空阵容）；`null` = 本帧无可信真值（不注入，视觉照旧全量匹配）；
/// - `t_wall_usec`：协议帧墙钟，**仅由 `FlowChunk` 逐段反查**（flows.rs 纪律），禁止流级
///   first/last 近似（L1-019）；
/// - `turn_hint`：**协议侧回合原始观测量**（`0x131a` f2.f2 回合计数，`turn.rs` 提取）——
///   `turn_observation` 帧携带最新值；`lineup_whitelist` 帧携带当时已见的最新观测（可为
///   `null`）；`status` 帧恒 `null`。语义 = 原始观测非「引擎回合号」（对齐判定归 B1，
///   §3.1bis 裁定）；不可得 `null`，**禁猜**。
///
/// ⚠ **契约张力（待主控确认，登记于实施记录）**：总清单 §3.1 声明 `tWallUsec: number`（必需），
/// 而 `status` 类事件无协议帧 ⇒ 无合法帧钟。此处取 `Option<u64>`（序列化为 `null`）而非填 `0`
/// ——`0` 会被 B1 接缝 `applyProtocolFeed` 当作合法数值写入快照（伪造 1970 时间戳），
/// `null` 则在接缝侧被 `typeof !== 'number'` 正确忽略（该防御分支即为此留）。
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProtocolFeedPayload {
    pub kind: ProtocolFeedKind,
    pub my_whitelist_json: Option<String>,
    pub enemy_whitelist_json: Option<String>,
    pub t_wall_usec: Option<u64>,
    pub turn_hint: Option<u32>,
    /// 仅 `kind = LineupWhitelist` 时省略（契约中可选）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub status: Option<CaptureStatus>,
    /// 仅 `kind = Status` 时可能省略（`null` / 缺省同义：无降级）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub degraded_reason: Option<String>,
    /// 仅 `kind = PetFaint` 时携带（批 10）：`[{"casterId":..,"targetId":..,"deadType":..},...]`
    /// （`core/protocol-wire::faint::PerformDeaths::deaths_json` 产出）。其余 kind 省略。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub deaths_json: Option<String>,
    /// 仅 `kind = DevotionState` 时携带（ADR-390）：奉献累计（按承受方簇）。
    /// `{"targets":[{"target":401,"devotions":{"power":1,"combo":2}}, ...]}`；
    /// 其余 kind 省略。消费端用 roster/簇主证据把 target 映射到侧后求和。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub devotions_json: Option<String>,
    /// 仅 `kind = BattleSettle` 时携带（ADR-081）：
    /// `{"resultCode":..,"resultName":..,"rounds":..,"seconds":..,"isSurrender":..,
    ///   "escapeStyle":..,"battleId":..,"realPvp":..,"rankStars":[..]}`（`core::battle_roster::BattleRoster::settle_json`，
    ///   ADR-091 增 realPvp/rankStars——只增不改，既有消费端按需取键）。
    /// 其余 kind 省略。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub settle_json: Option<String>,
    /// 仅 `kind = IdentityVerdict` 时携带（ADR-225 AD-1）：
    /// `{"mode":"participate|spectate|unknown","myPlayerId":<u64|null>,"anchor":<u64|null>,
    ///   "needsBadgeProbe":<bool>,"sidePlayerIds":[..]}`。其余 kind 省略。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub identity_json: Option<String>,
    /// 仅 `kind = WildEncounter` 时携带（ADR-288 §八）；其余 kind 省略。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub wild_units_json: Option<String>,
    /// 仅 `kind = StarterLineup` 时携带（**`starter_detail/v1`，2026-11-08**）：
    /// 首发帧每只的 conf/等级/性格/个体种子/特性位/技能表/六维——随机位也可读。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub starter_detail_json: Option<String>,
    /// 仅 LineupWhitelist 时可能携带（enter_lineup/v1，2026-11-14 局12）：
    /// 0x1316 ZoneBattleEnterNotify 开局权威阵容——每只
    /// {petId,pos,confId,baseConfId,name,entered}（协议自带游戏真名与形态 conf）。
    /// 旧壳/无此帧 ⇒ 省略（消费端按无证据处理，不猜）。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub enter_lineup_json: Option<String>,
}

impl ProtocolFeedPayload {
    /// `lineup_whitelist` 载荷（B2-2 解析流水线 `0x1316` 命中时产出）。
    pub fn lineup_whitelist(
        my_whitelist_json: Option<String>,
        enemy_whitelist_json: Option<String>,
        t_wall_usec: u64,
        turn_hint: Option<u32>,
        enter_lineup_json: Option<String>,
    ) -> Self {
        Self {
            kind: ProtocolFeedKind::LineupWhitelist,
            my_whitelist_json,
            enemy_whitelist_json,
            t_wall_usec: Some(t_wall_usec),
            turn_hint,
            status: None,
            degraded_reason: None,
            deaths_json: None,
            devotions_json: None,
            settle_json: None,
            identity_json: None,
            wild_units_json: None,
            starter_detail_json: None,
            enter_lineup_json,
        }
    }

    /// `turn_observation` 载荷（E-15 观测量：`0x131a` 回合计数 + 帧钟）。
    ///
    /// 白名单恒 `None` = 本帧不注入（维持上一局名单，接缝既定语义）。
    pub fn turn_observation(turn: u32, t_wall_usec: u64) -> Self {
        Self {
            kind: ProtocolFeedKind::TurnObservation,
            my_whitelist_json: None,
            enemy_whitelist_json: None,
            t_wall_usec: Some(t_wall_usec),
            turn_hint: Some(turn),
            status: None,
            degraded_reason: None,
            deaths_json: None,
            devotions_json: None,
            settle_json: None,
            identity_json: None,
            wild_units_json: None,
            starter_detail_json: None,
            enter_lineup_json: None,
        }
    }

    /// `fallback_starter` 载荷（ADR-468 D3：0x3bc 移除后的 0x1316 兜底开局边界，
    /// 每局至多一条）。TS 侧与 `starter_lineup` 共用边界漏斗（`applyProtocolNewGameBoundary`），
    /// 差异仅在原因串与审计来源。
    pub fn fallback_starter(
        my_whitelist_json: Option<String>,
        enemy_whitelist_json: Option<String>,
        t_wall_usec: u64,
    ) -> Self {
        Self {
            kind: ProtocolFeedKind::FallbackStarter,
            my_whitelist_json,
            enemy_whitelist_json,
            t_wall_usec: Some(t_wall_usec),
            turn_hint: None,
            status: None,
            degraded_reason: None,
            deaths_json: None,
            devotions_json: None,
            settle_json: None,
            identity_json: None,
            wild_units_json: None,
            starter_detail_json: None,
            enter_lineup_json: None,
        }
    }

    /// `starter_lineup` 载荷（首发界面打开时刻的双方阵容，`0x3bc` f7×6 / f29 敌侧）。
    ///
    /// ADR-260 P0-3（2026-11-02）：敌侧名单随载荷下发——旧实现只发我方 ⇒ TS 白名单
    /// 「敌方=0 ⇒ 全图鉴匹配」，阵容识别把 圣水守护/神谕鲨 等名单外真名匹配进引擎
    /// 播种（速度线污染→幻影驱逐）。f29 非空时即为协议敌知识，直接入闭集；空（大师
    /// 以下不可见）保持 `None` 不猜。
    pub fn starter_lineup(
        my_whitelist_json: String,
        enemy_whitelist_json: Option<String>,
        t_wall_usec: u64,
        turn_hint: Option<u32>,
        starter_detail_json: Option<String>,
    ) -> Self {
        Self {
            kind: ProtocolFeedKind::StarterLineup,
            my_whitelist_json: Some(my_whitelist_json),
            enemy_whitelist_json,
            t_wall_usec: Some(t_wall_usec),
            turn_hint,
            status: None,
            degraded_reason: None,
            deaths_json: None,
            devotions_json: None,
            settle_json: None,
            identity_json: None,
            wild_units_json: None,
            starter_detail_json,
            enter_lineup_json: None,
        }
    }

    /// `pet_faint` 载荷（批 10：`0x1324` dead_info 数组 + 帧钟）。
    ///
    /// 白名单恒 `None`（本帧不注入名单）；`turn_hint` 携带当时已见最新回合观测（可为 `None`）。
    pub fn pet_faint(deaths_json: String, t_wall_usec: u64, turn_hint: Option<u32>) -> Self {
        Self {
            kind: ProtocolFeedKind::PetFaint,
            my_whitelist_json: None,
            enemy_whitelist_json: None,
            t_wall_usec: Some(t_wall_usec),
            turn_hint,
            status: None,
            degraded_reason: None,
            deaths_json: Some(deaths_json),
            devotions_json: None,
            settle_json: None,
            identity_json: None,
            wild_units_json: None,
            starter_detail_json: None,
            enter_lineup_json: None,
        }
    }

    /// `devotion_state` 载荷（ADR-390：`0x1324` 奉献累计变化时发）。
    ///
    /// 白名单恒 `None`（本帧不注入名单）；`turn_hint` 携带当时已见最新回合观测。
    /// `devotions_json` 的 target 是协议簇 id，**侧别由消费端按 roster/簇主证据映射**。
    pub fn devotion_state(
        devotions_json: String,
        t_wall_usec: u64,
        turn_hint: Option<u32>,
    ) -> Self {
        Self {
            kind: ProtocolFeedKind::DevotionState,
            my_whitelist_json: None,
            enemy_whitelist_json: None,
            t_wall_usec: Some(t_wall_usec),
            turn_hint,
            status: None,
            degraded_reason: None,
            deaths_json: None,
            devotions_json: Some(devotions_json),
            settle_json: None,
            identity_json: None,
            wild_units_json: None,
            starter_detail_json: None,
            enter_lineup_json: None,
        }
    }

    /// `battle_settle` 载荷（ADR-081：`0x132c` f1.f6 结算码命中时产出——协议终局判定的
    /// 权威信号源；名单缓存行为不变，同帧只多发本事件）。
    ///
    /// 白名单/回合提示恒 `None`（终局帧不改名单与回合观测，接缝既定语义）。
    /// `identity_verdict` 载荷（ADR-225 AD-1：本局身份判定）。
    ///
    /// `identity_json` 由 `assistant_identity_verdict::identity_feed_json` 产出，字段语义见该函数。
    pub fn identity_verdict(identity_json: String, t_wall_usec: Option<u64>) -> Self {
        Self {
            kind: ProtocolFeedKind::IdentityVerdict,
            my_whitelist_json: None,
            enemy_whitelist_json: None,
            t_wall_usec,
            turn_hint: None,
            status: None,
            degraded_reason: None,
            deaths_json: None,
            devotions_json: None,
            settle_json: None,
            identity_json: Some(identity_json),
            wild_units_json: None,
            starter_detail_json: None,
            enter_lineup_json: None,
        }
    }

    /// `wild_encounter` 载荷（ADR-288 §八：PVE 野怪展示字段，`[]` = 清空）。
    ///
    /// 白名单/回合提示恒 `None`：本事件不改名单与回合观测（接缝既定语义）。
    pub fn wild_encounter(wild_units_json: String, t_wall_usec: u64) -> Self {
        Self {
            kind: ProtocolFeedKind::WildEncounter,
            my_whitelist_json: None,
            enemy_whitelist_json: None,
            t_wall_usec: Some(t_wall_usec),
            turn_hint: None,
            status: None,
            degraded_reason: None,
            deaths_json: None,
            devotions_json: None,
            settle_json: None,
            identity_json: None,
            wild_units_json: Some(wild_units_json),
            starter_detail_json: None,
            enter_lineup_json: None,
        }
    }

    pub fn battle_settle(settle_json: String, t_wall_usec: u64) -> Self {
        Self {
            kind: ProtocolFeedKind::BattleSettle,
            my_whitelist_json: None,
            enemy_whitelist_json: None,
            t_wall_usec: Some(t_wall_usec),
            turn_hint: None,
            status: None,
            degraded_reason: None,
            deaths_json: None,
            devotions_json: None,
            settle_json: Some(settle_json),
            identity_json: None,
            wild_units_json: None,
            starter_detail_json: None,
            enter_lineup_json: None,
        }
    }

    /// `status` 载荷（capture 健康度迁移事件；外壳可观测）。
    ///
    /// 无协议帧 ⇒ 白名单与帧钟一律 `null`（B1 接缝对 `null` 白名单 = 维持上一局名单、
    /// 对非数值帧钟 = 不覆盖，均为既定语义）。
    pub fn status(status: CaptureStatus, degraded_reason: Option<String>) -> Self {
        Self {
            kind: ProtocolFeedKind::Status,
            my_whitelist_json: None,
            enemy_whitelist_json: None,
            t_wall_usec: None,
            turn_hint: None,
            status: Some(status),
            degraded_reason,
            deaths_json: None,
            devotions_json: None,
            settle_json: None,
            identity_json: None,
            wild_units_json: None,
            starter_detail_json: None,
            enter_lineup_json: None,
        }
    }
}

/// `capture` 状态机（B2-3 归一容器；消息发射由 B2-4 采集循环消费）。
///
/// 归属边界（§B2-4）：本状态**只表 capture 健康度**，不含会话态；**禁止**以
/// `EV_AUTO_STATE` / auto_loop 状态驱动句柄开关（那属展示层，绑定它 = 把不可控的登录
/// 握手时机绑到无关变化点，L1-016 自检不通过）。
#[derive(Debug, Clone)]
pub struct CaptureStatusState {
    status: CaptureStatus,
    degraded_reason: Option<String>,
}

impl CaptureStatusState {
    /// 初值 = `Idle`（尚未起采；`setup` 起采成功后迁 `Running`）。
    pub fn new() -> Self {
        Self {
            status: CaptureStatus::Idle,
            degraded_reason: None,
        }
    }

    pub fn current(&self) -> CaptureStatus {
        self.status
    }

    /// 降级子原因（环境类错误正文，面向用户；见 [`ProtocolEnvError`]）。
    pub fn degraded_reason(&self) -> Option<&str> {
        self.degraded_reason.as_deref()
    }

    /// 降级语义闸门（规范 §B2-3）：`degraded` ⇒ **停发数据类事件、仅发 status**。
    pub fn allows_data_events(&self) -> bool {
        self.status != CaptureStatus::Degraded
    }

    /// 状态迁移归一；返回 `true` = 发生迁移 ⇒ 调用方**仅在此刻**发一条 `status`
    /// （未迁移不发 = 「按状态迁移发」的节流实现，禁逐帧 / 逐段轰炸）。
    ///
    /// 归一规则：`Degraded` 时调用方须传环境错误正文（`ProtocolEnvError::message()`）；
    /// 非 `Degraded` 时**强制清空**子原因（防残留旧原因随状态误报）。
    pub fn transition_to(&mut self, next: CaptureStatus, reason: Option<String>) -> bool {
        let reason = if next == CaptureStatus::Degraded { reason } else { None };
        if self.status == next && self.degraded_reason == reason {
            return false;
        }
        self.status = next;
        self.degraded_reason = reason;
        true
    }

    /// 当前状态对应的 `status` 载荷（发事件前取用）。
    pub fn status_payload(&self) -> ProtocolFeedPayload {
        ProtocolFeedPayload::status(self.status, self.degraded_reason.clone())
    }
}

impl Default for CaptureStatusState {
    fn default() -> Self {
        Self::new()
    }
}

// ══════════════════════════════════════════════════════════════════════════
// B2-4 采集会话：LiveCapture 句柄 + 进程级单例 + 后台采集线程 + 三命令
//
// 生命周期裁定（ADR-043 §5.4 / 规范 §B2-4，2026-09-18）：**句柄 = 进程级**——App 启动即
// 自动起采，仅显式 stop / 进程退出停采；会话或 auto_loop 结束**不停采**（`0x1002` 会话
// 密钥每次登录仅出现一次，收窄窗口 = 重演 key_missing 根因）。会话感知归 B1 状态机，
// **禁止**以 `EV_AUTO_STATE` / auto_loop 状态驱动句柄开关（L1-016 自检）。
// ══════════════════════════════════════════════════════════════════════════

/// 退避重试初值 / 上限（开网卡失败 / 读取错误 / 网卡解析失败时按此自动重开）。
const REOPEN_BACKOFF_INITIAL: Duration = Duration::from_secs(2);
const REOPEN_BACKOFF_MAX: Duration = Duration::from_secs(30);
/// 退避等待的可中断切片（stop 响应延迟上限）。
const BACKOFF_SLICE: Duration = Duration::from_millis(100);
/// 周期统计日志间隔（契约 `status` 载荷无计数字段 ⇒ 统计仅落日志，供真机 M1 核对）。
const STATS_LOG_INTERVAL: Duration = Duration::from_secs(60);
/// ADR-264 D2：驱动统计（ps_recv/ps_drop/ps_ifdrop）刷新间隔。
///
/// 与 [`STATS_LOG_INTERVAL`] 解耦：日志 60s 够用，但**面板判「丢包/通道死」需要秒级新鲜度**
/// （FB-56 的 ps_recv=0 曾经只有日志可见）。`pcap_stats` 是只读 ioctl，不碰帧数据，5s 一次
/// 成本可忽略；刷新点放在读循环顶部（`next_borrowed` 借用 live 之前，避免 E0503）。
const PS_REFRESH_INTERVAL: Duration = Duration::from_secs(5);
/// ★ ADR-423 D2：能力矩阵缓存刷新间隔。
///
/// 为什么需要独立节奏：矩阵的 `elapsed`/`sinceLastTurn` 是**真实时间**事实——不刷新就永远
/// 冻结在「开局过渡态」（面板既不下结论也不放行军师）。1s 一次，代价 = 一次小 JSON 组装。
const CAPABILITY_REFRESH_INTERVAL: Duration = Duration::from_secs(1);

/// 当前墙钟微秒（与 pcap 帧钟 `ts_usec` 同量纲：epoch usec）。
fn now_usec() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_micros() as u64)
        .unwrap_or(0)
}

// ── B2-2 解析批处理参数（B2-2 原文设计：帧批量如 50ms/批） ──
/// 批处理窗口：命中段攒批后一次性入流水线（平衡解析开销与事件延迟）。
const BATCH_WINDOW: Duration = Duration::from_millis(50);
/// 批内命中段数上限（流量洪峰时提前刷批，防缓冲无界增长；命中段仅游戏流量，常态远低于此）。
const BATCH_MAX_SEGMENTS: usize = 1024;

/// D16② 兜底提示（ADR-043 §5.4 逐字；**通道 = 仅 Rust 日志**，2026-09-18 用户裁定②：
/// 不新增契约字段、不新增事件名）。
const GAME_CLIENT_RUNNING_HINT: &str = "检测到游戏客户端已在运行。若本次登录发生在本应用启动之前，本次采集可能拿不到会话密钥（登录握手只发生一次）。建议：完全退出客户端 → 保持本应用运行 → 重新启动客户端并登录。";

/// 单帧借用视图：数据指向 wpcap 内部缓冲（下次 `pcap_next_ex` 前有效）⇒ 不复制，
/// 热路径零分配（L1-015；99% 以上帧与本协议无关，逐帧复制即无谓堆分配）。
///
/// ADR-449：`RemoteCapture`（worker 进程）复用同一视图——data 指向主进程读缓冲，
/// 生命周期同样到下一次 `next_borrowed` 前。
pub(crate) struct FrameView<'a> {
    pub(crate) ts_usec: u64,
    pub(crate) data: &'a [u8],
}

/// live 流量采集句柄（移植 `tools/protocol/capture.py::LiveCapture`，错误文案逐字）。
///
/// 持有裸指针 ⇒ 非 `Send`：句柄只在采集线程内创建、使用与 Drop，绝不离线程。
///
/// `pub(crate)`（ADR-449 D1）：采集 worker 进程复用同一实现（同 crate 不同进程入口），
/// 禁止在 worker 里复制第二份 wpcap 绑定。
pub(crate) struct LiveCapture {
    api: &'static WpcapApi,
    handle: *mut c_void,
    /// 打开时的网卡名（诊断日志用）。
    pub(crate) iface: String,
    pub(crate) snaplen: usize,
    pub(crate) dlt: i32,
    /// F-42 根治（2026-10-16）：是否成功置非阻塞模式。
    /// true ⇒ 读循环 Ok(None) 分支 sleep [`READ_POLL_MS`]；false ⇒ 阻塞回退态
    /// （读超时 1s 自然醒 + breakloop 防线，与根治前行为一致）。
    pub(crate) nonblocking: bool,
}

impl LiveCapture {
    /// 打开 live 句柄：snaplen 校验 → `pcap_open_live` → `pcap_datalink` 支持性判定
    /// （不支持 ⇒ **先关句柄再报错**，绝不泄漏驱动句柄）。
    pub(crate) fn open(iface: &str, snaplen: usize) -> Result<Self, ProtocolEnvError> {
        if snaplen == 0 || snaplen > MAX_SNAPLEN {
            return Err(ProtocolEnvError::new(format!(
                "snaplen 超出合法范围 (0, {MAX_SNAPLEN}]：{snaplen}"
            )));
        }
        let api = wpcap()?;
        // 设备名形如 `\Device\NPF_{GUID}`（纯 ASCII；wpcap ABI 要求 NUL 结尾）。
        let ciface = CString::new(iface)
            .map_err(|_| ProtocolEnvError::new(format!("网卡名含 NUL 字节，非法：{iface}")))?;
        let mut errbuf = [0 as c_char; PCAP_ERRBUF_SIZE];
        // SAFETY: ciface 为 NUL 结尾字符串；errbuf 长度即 ABI 约定的 PCAP_ERRBUF_SIZE。
        let handle = unsafe {
            (api.open_live)(
                ciface.as_ptr(),
                snaplen as c_int,
                PROMISC,
                DEFAULT_READ_TIMEOUT_MS,
                errbuf.as_mut_ptr(),
            )
        };
        if handle.is_null() {
            // SAFETY: 失败路径下 errbuf 由 wpcap 写入 NUL 结尾消息。
            let msg = unsafe { decode_ansi(cstr_bytes(errbuf.as_ptr())) };
            return Err(ProtocolEnvError::new(format!(
                "打开网卡失败：'{iface}'（{msg}）。\
                 若 Npcap 安装时勾选了「Restrict Npcap driver's access to Administrators only」，\
                 请以管理员身份运行本工具。"
            )));
        }
        // SAFETY: handle 为 open_live 成功返回的有效句柄。
        let dlt = unsafe { (api.datalink)(handle) };
        if let Err(e) = ensure_supported_dlt(dlt) {
            // SAFETY: handle 有效且未释放过，此处关闭后不再使用。
            unsafe { (api.close)(handle) };
            return Err(e);
        }
        // F-42 根治（2026-10-16）：置非阻塞读。失败 ⇒ 回退阻塞模式（既有
        // 1s 读超时 + breakloop 防线原样生效），绝不因此打断起采（零删除）。
        let mut nb_errbuf = [0 as c_char; PCAP_ERRBUF_SIZE];
        // SAFETY: handle 有效；errbuf 长度即 ABI 约定 PCAP_ERRBUF_SIZE。
        let nb_rc = unsafe { (api.set_nonblock)(handle, 1, nb_errbuf.as_mut_ptr()) };
        let nonblocking = nb_rc == 0;
        if nonblocking {
            log::info!(
                "[protocol-capture] 已置非阻塞读模式（F-42 根治：采集线程不驻留内核阻塞等待；{READ_POLL_MS}ms 轮询）"
            );
        } else {
            // SAFETY: 失败路径下 errbuf 由 wpcap 写入 NUL 结尾消息。
            let msg = unsafe { decode_ansi(cstr_bytes(nb_errbuf.as_ptr())) };
            log::warn!(
                "[protocol-capture] pcap_setnonblock 失败（{msg}）——回退阻塞读模式（读超时 1s + breakloop 防线生效）"
            );
        }
        Ok(Self {
            api,
            handle,
            iface: iface.to_string(),
            snaplen,
            dlt,
            nonblocking,
        })
    }

    /// 读下一帧；`Ok(None)` = 无帧（live 正常现象，对齐 capture.py）。
    ///
    /// rc 四态：`0` 无帧（非阻塞=缓冲空立即返回 / 阻塞=读超时）/ `-2` 意外 EOF
    /// （live 不该出现）/ 其它非 `1` 读错 / `1` 得帧。
    fn next_borrowed(&mut self) -> Result<Option<FrameView<'_>>, ProtocolEnvError> {
        self.next_borrowed_impl()
    }

    /// ADR-449：worker 进程入口复用同一实现（`LiveCapture::open` + 本方法）。
    pub(crate) fn next_borrowed_impl(&mut self) -> Result<Option<FrameView<'_>>, ProtocolEnvError> {
        let mut hdr_p: *mut PcapPkthdr = std::ptr::null_mut();
        let mut data_p: *mut u8 = std::ptr::null_mut();
        // SAFETY: handle 有效；两个出参由 wpcap 回填，指向其内部缓冲（下次调用前有效）。
        let rc = unsafe { (self.api.next_ex)(self.handle, &mut hdr_p, &mut data_p) };
        if rc == 0 {
            return Ok(None);
        }
        if rc == -2 {
            return Err(ProtocolEnvError::new("数据读取句柄意外结束"));
        }
        if rc != 1 {
            // SAFETY: handle 有效；geterr 返回 wpcap 拥有的 NUL 结尾消息。
            let msg = unsafe { decode_ansi(cstr_bytes((self.api.geterr)(self.handle))) };
            return Err(ProtocolEnvError::new(format!(
                "数据读取出错（rc={rc}）：{msg}"
            )));
        }
        // SAFETY: rc == 1 ⇒ wpcap 已回填非空 hdr_p；hdr 指向 wpcap 内部缓冲。
        let hdr = unsafe { &*hdr_p };
        // SAFETY: data 前 caplen 字节由 wpcap 填充且在下次 next_ex 前有效。
        let data = unsafe { std::slice::from_raw_parts(data_p, hdr.caplen as usize) };
        // timeval 为有符号 32 位长；异常时钟下的负值钳 0，不回绕成巨大 u64（L1-019 不产出脏时间）。
        let ts_usec = ((hdr.ts.tv_sec as i64) * 1_000_000 + (hdr.ts.tv_usec as i64)).max(0) as u64;
        Ok(Some(FrameView { ts_usec, data }))
    }

    /// 驱动统计 `(recv, drop, ifdrop)`；驱动不支持 ⇒ 三个 `None`（对齐 capture.py，**不猜填 0**）。
    fn stats(&self) -> (Option<u32>, Option<u32>, Option<u32>) {
        self.stats_impl()
    }

    /// ADR-449：worker 进程入口复用同一实现。
    pub(crate) fn stats_impl(&self) -> (Option<u32>, Option<u32>, Option<u32>) {
        let mut ps = PcapStat {
            ps_recv: 0,
            ps_drop: 0,
            ps_ifdrop: 0,
        };
        // SAFETY: handle 有效；ps 为出参结构体。
        if unsafe { (self.api.stats)(self.handle, &mut ps) } != 0 {
            (None, None, None)
        } else {
            (
                Some(ps.ps_recv),
                Some(ps.ps_drop),
                Some(ps.ps_ifdrop),
            )
        }
    }
}

impl Drop for LiveCapture {
    fn drop(&mut self) {
        if !self.handle.is_null() {
            // SAFETY: handle 由 pcap_open_live 分配且未释放过，仅此处释放一次。
            unsafe { (self.api.close)(self.handle) };
            self.handle = std::ptr::null_mut();
        }
    }
}

/// 采集后端（ADR-449 D1）：默认 = 独立 worker 进程（`RemoteCapture`），
/// `LOY_CAPTURE_INPROC=1` 时回到进程内 `LiveCapture`（仅调试）。
///
/// 为什么需要这层枚举：`capture_thread_main` 的读循环/过滤/攒批/pipeline 全部保留，
/// 只把「碰 wpcap 的三个动作」（open / 读帧 / 读驱动统计）换成可跨进程的实现。
/// 取值语义与 `LiveCapture` 完全一致（`dlt`/`snaplen`/`nonblocking`/`stats`）。
enum CaptureBackend {
    Live(LiveCapture),
    Remote(crate::capture_worker::RemoteCapture),
}

impl CaptureBackend {
    fn open(iface: &str, snaplen: usize) -> Result<Self, ProtocolEnvError> {
        // 默认 worker；显式 `LOY_CAPTURE_INPROC=1` 才回退进程内（会重现僵尸，仅调试）。
        let inproc = std::env::var("LOY_CAPTURE_INPROC")
            .map(|v| v == "1" || v.eq_ignore_ascii_case("true"))
            .unwrap_or(false);
        if inproc {
            log::warn!(
                "[protocol-capture] LOY_CAPTURE_INPROC=1：进程内采集（调试模式，退出可能留僵尸，禁止用于发版）"
            );
            LiveCapture::open(iface, snaplen).map(Self::Live)
        } else {
            crate::capture_worker::RemoteCapture::open(iface, snaplen).map(Self::Remote)
        }
    }

    fn next_borrowed(&mut self) -> Result<Option<FrameView<'_>>, ProtocolEnvError> {
        match self {
            Self::Live(l) => l.next_borrowed(),
            Self::Remote(r) => r.next_borrowed(),
        }
    }

    fn stats(&self) -> (Option<u32>, Option<u32>, Option<u32>) {
        match self {
            Self::Live(l) => l.stats(),
            Self::Remote(r) => r.stats(),
        }
    }

    fn dlt(&self) -> i32 {
        match self {
            Self::Live(l) => l.dlt,
            Self::Remote(r) => r.dlt,
        }
    }

    fn snaplen(&self) -> usize {
        match self {
            Self::Live(l) => l.snaplen,
            Self::Remote(r) => r.snaplen,
        }
    }

    fn nonblocking(&self) -> bool {
        match self {
            Self::Live(l) => l.nonblocking,
            Self::Remote(r) => r.nonblocking,
        }
    }

    fn iface(&self) -> &str {
        match self {
            Self::Live(l) => &l.iface,
            Self::Remote(_) => "<worker>",
        }
    }

    /// breakloop 用句柄：Remote 恒 0（stop 侧改为 Terminate worker，不碰主进程 pcap）。
    fn live_handle(&self) -> usize {
        match self {
            Self::Live(l) => l.handle as usize,
            Self::Remote(_) => 0,
        }
    }

    /// worker pid（Live 模式 = None；停止/退出守护据此 Terminate）。
    fn worker_pid(&self) -> Option<u32> {
        match self {
            Self::Live(_) => None,
            Self::Remote(r) => Some(r.worker_pid),
        }
    }

    /// ADR-451 D4：worker 退出码（Live 模式恒 None）。
    fn exit_code(&self) -> Option<u32> {
        match self {
            Self::Live(_) => None,
            Self::Remote(r) => r.exit_code(),
        }
    }
}

// ── D16② 游戏客户端运行检测 ──────────────────────────────────────────────

/// 游戏客户端运行态三态（`Unknown` **不得静默当「未运行」**，ADR-043 §5.4 / W-8）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) enum ClientRunState {
    Running,
    NotRunning,
    Unknown,
}

/// 检测游戏客户端是否已有窗口在运行（D16② 兜底提示的检测机制）。
///
/// 复用 `capture_window_impl` 同款**三路匹配**（`app_name` / `title` 包含目标名 +
/// 进程映像基名包含目标名——第三路是 `app_name()` 返回中文 FileDescription 时的唯一
/// 命中路径，见 lib.rs 注）；**去 `is_minimized` / `is_focused` 过滤**——最小化的游戏
/// 仍是运行中、仍持有登录会话。xcap 调用经 [`crate::XCAP_LOCK`] 串行化。
/// W-8 欠账：目标进程名未真机实测，检测失败如实返回 [`ClientRunState::Unknown`]。
pub(crate) fn game_client_running(target: &str) -> ClientRunState {
    let needle = target.trim().to_lowercase();
    if needle.is_empty() {
        return ClientRunState::Unknown;
    }
    let _guard = crate::XCAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let windows = match xcap::Window::all() {
        Ok(w) => w,
        Err(e) => {
            log::warn!("[protocol-capture] 游戏客户端检测失败（窗口枚举错误）：{e}");
            return ClientRunState::Unknown;
        }
    };
    for w in windows {
        let app = w.app_name().unwrap_or_default().to_lowercase();
        let title = w.title().unwrap_or_default().to_lowercase();
        if app.contains(&needle) || title.contains(&needle) {
            return ClientRunState::Running;
        }
        if let Ok(pid) = w.pid() {
            if let Some(exe) = crate::process_exe_name(pid) {
                if exe.contains(&needle) {
                    return ClientRunState::Running;
                }
            }
        }
    }
    ClientRunState::NotRunning
}

// ── 会话单例与共享态 ─────────────────────────────────────────────────────

/// 采集线程与命令面共享的会话态。计数仅供诊断日志（契约 `status` 载荷无计数字段，
/// 禁增删改，总清单 §3.1）。
struct SessionShared {
    /// 停采标志（stop / 进程退出置位；线程每轮轮询）。
    stop: AtomicBool,
    /// 会话代次：线程收尾仅当代次仍是自己才做 Idle 迁移 + 发射（防 stop 后立刻 start
    /// 时，旧线程的收尾发射盖掉新会话的 Running）。
    gen: u64,
    total_frames: AtomicU64,
    hit_frames: AtomicU64,
    malformed_frames: AtomicU64,
    /// 2026-10-20 预检：本次会话是否已拿到会话密钥（`0x1002`）。
    key_ready: AtomicBool,
    /// 2026-10-31 预检：本次会话**曾经**采到过会话密钥。
    ///
    /// 与 [`Self::key_ready`] 的区别 = 「还没开游戏（预期）」vs「中途丢钥（故障）」：
    /// 后者必须提示重新登录，不能被 [`is_awaiting_login`] 误判成环境就绪。
    had_key: AtomicBool,
    /// 2026-10-20 预检：当前采集网卡名（open 成功后写入）。
    iface: Mutex<String>,
    /// 2026-10-20 预检：采集启动时游戏客户端是否已在运行（登录握手可能已错过）。
    game_running_at_start: AtomicBool,
    /// 最近一条畸形样例（同类只记首条，防日志轰炸）。
    last_malformed: Mutex<Option<String>>,
    /// V46.4 起采完成标志（「已起采」日志后置位）——看门狗判据：spawn 后 90s 仍未置位
    /// ⇒ 判定 open 挂起（npcap 偶发静默阻塞，07:53/11:55 两实例实锤：无日志无重试），
    /// 强制重拉新会话线程。
    started: AtomicBool,
    /// F-42：当前 live 句柄裸值（usize 传递；0 = 无存活句柄）。仅 stop 侧
    /// `pcap_breakloop` 唤醒用——永不从此指针 close/解引用（close 仍只在采集线程）。
    live_handle: AtomicUsize,
    /// F-42 审查修正（P1 · TOCTOU UAF，2026-10-07 只读审查发现）：breakloop 侧
    /// 「load 句柄 → 调用」与采集线程「清零 → pcap_close」可交错成 use-after-free
    ///（原「先清零后 close」Drop 序只防 stop-后-close，不防在飞调用）。以读锁覆盖
    /// 整段 load+call；守卫 Drop 取写锁后再清零 ⇒ 在飞 breakloop 必先返回、close
    /// 必后发生。锁只守这一小段，无长持锁路径（breakloop 本身微秒级置标志）。
    live_handle_gate: std::sync::RwLock<()>,
    /// ADR-264 D2：驱动统计快照（libpcap `pcap_stats`，每 [`PS_REFRESH_INTERVAL`] 刷新）。
    ///
    /// `-1` = 未知（驱动不支持 / 会话未起采），对齐 [`LiveCapture::stats`] 的 `None`——
    /// **不猜填 0**（0 与「未知」在面板上是两种诚实语义：0 = 确证零包，未知 = 无证据）。
    /// 用途：①`assistant_protocol_capture_stats` 下发丢包率；②BattleTruth 快照头
    /// `captureHealth`（FB-56/57「对账：无差异」的平凡真陷阱，L1-019 诚实降级）。
    ps_recv: AtomicI64,
    ps_drop: AtomicI64,
    ps_ifdrop: AtomicI64,
    /// DBT-PROTO-083 取证：全 TCP 会话普查（含非协议端口；见 [`census`]）。
    ///
    /// 采集线程每段更新；60s 统计日志、诊断命令与 BattleTruth 快照（黑匣子）读取。
    /// 只做观测，不参与解析（端口口径升级必须等实机取证坐实后走 ADR）。
    conn_census: Mutex<ConnCensus>,
    /// DBT-PROTO-083 取证：协议端口各单向流的帧类分布（流水线每批同步一次）。
    flow_census: Mutex<Vec<pipeline::FlowCensusEntry>>,
    /// ADR-449 D1：采集 worker 进程 pid（0 = 进程内模式/未起）。
    /// stop 侧据此 Terminate worker；主进程永不 join 采集线程。
    worker_pid: AtomicU32,
}

impl SessionShared {
    fn new(gen: u64) -> Self {
        Self {
            stop: AtomicBool::new(false),
            gen,
            total_frames: AtomicU64::new(0),
            hit_frames: AtomicU64::new(0),
            malformed_frames: AtomicU64::new(0),
            key_ready: AtomicBool::new(false),
            had_key: AtomicBool::new(false),
            iface: Mutex::new(String::new()),
            game_running_at_start: AtomicBool::new(false),
            last_malformed: Mutex::new(None),
            started: AtomicBool::new(false),
            live_handle: AtomicUsize::new(0),
            live_handle_gate: std::sync::RwLock::new(()),
            ps_recv: AtomicI64::new(-1),
            ps_drop: AtomicI64::new(-1),
            ps_ifdrop: AtomicI64::new(-1),
            conn_census: Mutex::new(ConnCensus::new()),
            flow_census: Mutex::new(Vec::new()),
            worker_pid: AtomicU32::new(0),
        }
    }

    /// 写入一次驱动统计（`None` ⇒ 记 -1 未知，语义见字段注释）。
    fn store_ps_stats(&self, recv: Option<u32>, drop: Option<u32>, ifdrop: Option<u32>) {
        let enc = |v: Option<u32>| v.map(i64::from).unwrap_or(-1);
        self.ps_recv.store(enc(recv), Ordering::Relaxed);
        self.ps_drop.store(enc(drop), Ordering::Relaxed);
        self.ps_ifdrop.store(enc(ifdrop), Ordering::Relaxed);
    }

    /// 读驱动统计（未知 ⇒ `None`，**不伪造 0**）。
    fn ps_stats(&self) -> (Option<u32>, Option<u32>, Option<u32>) {
        let dec = |a: &AtomicI64| {
            let v = a.load(Ordering::Relaxed);
            if v < 0 { None } else { Some(v as u32) }
        };
        (dec(&self.ps_recv), dec(&self.ps_drop), dec(&self.ps_ifdrop))
    }

    /// 同步流水线采钥状态；一旦采到过钥即记 `had_key`（区分「还没开游戏」与「中途丢钥」）。
    fn sync_key_ready(&self, ready: bool) {
        self.key_ready.store(ready, Ordering::Relaxed);
        if ready {
            self.had_key.store(true, Ordering::Relaxed);
        }
    }

    /// DBT-PROTO-083：喂一个 TCP 段到连接普查；首次在非协议端口发现疑似 BE21 帧头即告警。
    ///
    /// 告警是**一次性**（每会话）——它回答「对战流量是否走了别的连接/端口」，
    /// 出现即说明 `PROTOCOL_PORT` 单端口口径漏采，需按 DBT 收敛路径升级端口识别。
    fn census_observe(&self, seg: &TcpSegment) {
        let alert = {
            let mut census = self
                .conn_census
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            let outcome = census.observe(seg);
            if outcome.be21_first_hit {
                Some(census.be21_alert_line(seg))
            } else {
                None
            }
        };
        if let Some(line) = alert {
            log::warn!("[protocol-capture] {line}");
        }
    }

    /// 连接普查快照（黑匣子 / 诊断页读取；锁中毒时取回内部值，不丢观测）。
    fn conn_census_json(&self, top_n: usize) -> serde_json::Value {
        self.conn_census
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .snapshot_json(top_n)
    }

    /// 连接普查一行摘要（60s 统计日志；top-N 会话）。
    fn conn_census_summary(&self, top_n: usize) -> String {
        self.conn_census
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .summary_line(top_n)
    }

    /// 同步流水线的按流帧类分布（每批一次；量级 = 协议端口活跃流数，通常 1~3 条）。
    fn sync_flow_census(&self, entries: Vec<pipeline::FlowCensusEntry>) {
        let mut slot = self.flow_census.lock().unwrap_or_else(|e| e.into_inner());
        *slot = entries;
    }

    /// 按流帧类分布 JSON（黑匣子 / 诊断页读取）。
    fn flow_census_json(&self) -> serde_json::Value {
        let entries = self.flow_census.lock().unwrap_or_else(|e| e.into_inner());
        serde_json::Value::Array(
            entries
                .iter()
                .map(|e| {
                    let c = &e.counters;
                    serde_json::json!({
                        "src": SocketAddr::new(e.flow.src, e.flow.src_port).to_string(),
                        "dst": SocketAddr::new(e.flow.dst, e.flow.dst_port).to_string(),
                        "segments": c.segments,
                        "bytes": c.bytes,
                        "lineup": c.lineup,
                        "turn": c.turn,
                        "starter": c.starter,
                        "perform": c.perform,
                        "undecryptable": c.undecryptable,
                        "key": c.has_key,
                    })
                })
                .collect(),
        )
    }

    /// 按流帧类分布一行摘要（60s 统计日志）。
    fn flow_census_line(&self) -> String {
        let entries = self.flow_census.lock().unwrap_or_else(|e| e.into_inner());
        if entries.is_empty() {
            return "按流帧分布：无流".to_string();
        }
        let parts: Vec<String> = entries
            .iter()
            .take(8)
            .map(|e| {
                let c = &e.counters;
                format!(
                    "{}→{} 段={} 字节={} 1316={} 131a={} 3bc={} 1324={} 未解={}{}",
                    SocketAddr::new(e.flow.src, e.flow.src_port),
                    SocketAddr::new(e.flow.dst, e.flow.dst_port),
                    c.segments,
                    c.bytes,
                    c.lineup,
                    c.turn,
                    c.starter,
                    c.perform,
                    c.undecryptable,
                    if c.has_key { " 有钥" } else { "" }
                )
            })
            .collect();
        format!("按流帧分布：{}", parts.join("；"))
    }
}

/// 一条采集会话：后台线程句柄 + 共享态。句柄生命周期 = 进程级。
struct CaptureSession {
    thread: JoinHandle<()>,
    shared: Arc<SessionShared>,
}

/// F-42：live 句柄登记守卫（作用域结束拆除登记；写锁互斥在飞 breakloop 后再清零）。
struct LiveHandleGuard {
    shared: Arc<SessionShared>,
}

impl Drop for LiveHandleGuard {
    fn drop(&mut self) {
        // P1 修正：先取写锁（等齐所有在飞 breakloop 调用返回）再清零——此后 stop 侧
        // load 恒得 0，close（随后由 live 的 Drop 执行）不可能与 breakloop 并发。
        let _write = self
            .shared
            .live_handle_gate
            .write()
            .unwrap_or_else(|e| e.into_inner());
        self.shared.live_handle.store(0, Ordering::Release);
    }
}

/// F-42：对当前 live 句柄发 `pcap_breakloop`（无句柄 / wpcap 未加载 ⇒ 静默跳过）。
///
/// libpcap 语义：breakloop 只置停止标志（Windows 侧并发安全，与信号处理器同级），
/// 阻塞中的 `pcap_next_ex` 至迟在下一个读超时边界（1s）带 `PCAP_ERROR_BREAK` 返回。
/// 本函数**永不** close / 解引用该指针——句柄所有权仍只在采集线程。
fn breakloop_if_live(shared: &SessionShared) {
    // P1 修正：读锁覆盖整段 load+call——与守卫 Drop 的写锁互斥 ⇒ 句柄在调用期间
    // 不可能被清零/close（use-after-free 窗口闭合）。
    let _read = shared
        .live_handle_gate
        .read()
        .unwrap_or_else(|e| e.into_inner());
    let handle = shared.live_handle.load(Ordering::Acquire);
    if handle == 0 {
        return;
    }
    match wpcap() {
        Ok(api) => {
            // SAFETY: 非零值必为登记中的 live pcap_t（读锁持有期间不可能被拆除）；
            // breakloop 对有效性最小假设（置标志），与采集线程的 next_ex 并发是
            // libpcap 文档允许的唤醒模式。
            unsafe { (api.breakloop)(handle as *mut c_void) };
            log::info!("[protocol-capture] breakloop 已发（唤醒阻塞读，stop={})", shared.stop.load(Ordering::Acquire));
        }
        Err(_) => {
            // wpcap 加载失败 ⇒ 本就没有采集线程在跑，无事可做
        }
    }
}

/// F-42：置停采标志 + 唤醒可能卡在阻塞读里的采集线程。
///
/// 双发时序：立即一发（覆盖「恰在超时边界外」的阻塞）；1.5s 后补一发（覆盖 next_ex
/// 在首发与超时边界之间重入阻塞的窗口）。补发线程自判：句柄已清零（线程自清）即 no-op。
fn signal_stop(sess: &CaptureSession) {
    // ADR-449 D1：worker 模式 ⇒ 直接 Terminate worker（内核操作，主进程不 join、不依赖
    // breakloop）；worker 侧管道写失败即退出。进程内模式仍走下面的 breakloop 双发。
    let wp = sess.shared.worker_pid.load(Ordering::Acquire);
    if wp != 0 {
        terminate_process(wp);
        crate::exit_trace::trace_kv(
            "capture.stop",
            &[("mode", "worker".into()), ("worker_pid", wp.to_string())],
        );
    }
    sess.shared.stop.store(true, Ordering::Release);
    breakloop_if_live(&sess.shared);
    let shared = Arc::clone(&sess.shared);
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(1500));
        breakloop_if_live(&shared);
    });
}

/// ADR-449 D1：终止采集 worker（跨进程；失败静默——它只影响采集，不影响主进程退出）。
#[cfg(windows)]
fn terminate_process(pid: u32) {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
    unsafe {
        if let Ok(h) = OpenProcess(PROCESS_TERMINATE, false, pid) {
            let _ = TerminateProcess(h, 0);
            let _ = CloseHandle(h);
        }
    }
}

#[cfg(not(windows))]
fn terminate_process(_pid: u32) {}

/// F-42：有界 join——采集线程至多等 `grace_ms` 自清（读超时 1s + breakloop 唤醒余量）；
/// 超时 ⇒ 放弃等待并泄漏该线程。背景：2026-10-04 两例「进程不可终止」实锤 = npcap 读
/// 卡死在内核 ⇒ 同步 join 把停采/进程退出吊死，继而整进程被驱动持有的线程拖成不可
/// terminate 的挂起态。放弃 join 不等于修复驱动卡死（那层无用户态解），但保证**正常
/// 停采与退出路径不再被吊死**；泄漏线程随进程生命周期回收。
fn join_with_grace(thread: JoinHandle<()>, grace_ms: u64) -> bool {
    let deadline = Instant::now() + Duration::from_millis(grace_ms);
    while Instant::now() < deadline {
        if thread.is_finished() {
            let _ = thread.join();
            return true;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    log::error!(
        "[protocol-capture] 采集线程未在 {grace_ms}ms 内退出（驱动读卡死？）——脱离等待，句柄随进程回收；若进程之后仍不可终止，请重启电脑（F-42 已知残留面）"
    );
    false
}

/// 会话槽（`None` = 未起采 / 已停）。
static SESSION_SLOT: OnceLock<Mutex<Option<CaptureSession>>> = OnceLock::new();
/// capture 健康度状态机（独立于会话槽：`_status` 命令在无会话时也如实可读）。
static STATUS_STATE: OnceLock<Mutex<CaptureStatusState>> = OnceLock::new();
/// V17：最近一帧 `0x132c` 全量名单 JSON（pipeline 写入、记录窗命令读取；跨局覆盖）。
static ROSTER_CACHE: OnceLock<Mutex<String>> = OnceLock::new();

/// 协议名单读取（0x132c 全量名单 JSON；空串 = 快照未到）。
///
/// 2026-10-19：手动记录窗退役后，本读面仍被浮窗/主窗协议真值链（protocolTruthFeed）
/// 消费，故保留并改用中性命令名（原 `manual_log_roster`）。
#[tauri::command]
pub async fn assistant_protocol_roster() -> Result<String, String> {
    Ok(ROSTER_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone())
}

/// ADR-218 B5（2026-10-30）：**取走**上一局的 RTR 快照（`replayable_truth/v1`；take 语义
/// 防重传）。TS 结算收尾时调用：补 `mode` / `attribution` / `clientTimestamp` 后上传
/// `POST /battle-truth`。无快照（未开采集/空局）= `null`。
#[tauri::command]
pub async fn assistant_protocol_battle_truth_take() -> Result<Option<serde_json::Value>, String> {
    Ok(ledger::take_truth_snapshot())
}

/// pipeline 写入口（V17；roster_json 由 `BattleRoster::roster_json` 产出——含玩家名分组）。
pub fn store_roster_cache(roster_json: String) {
    ROSTER_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone_from(&roster_json);
}

/// V56（ADR-081③）：最近一帧 `0x3bc` 对手资料 JSON（`{"nickname":..,"uin":..}`；
/// 只含昵称与 uin——f92.f11 令牌类字段不出协议层，隐私红线）。空串 = 本会话未观测到。
static OPPONENT_PROFILE_CACHE: OnceLock<Mutex<String>> = OnceLock::new();

/// 对手资料读取（结算落库敌方名回填、ADR-080 侧别判定第三源用；跨局覆盖）。
#[tauri::command]
pub async fn assistant_opponent_profile() -> Result<String, String> {
    Ok(OPPONENT_PROFILE_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone())
}

/// 对手资料缓存写入时刻（帧钟 usec；ADR-454 D8：跨局旧值不得参与本局配对消除）。
static OPPONENT_PROFILE_AT_USEC: AtomicU64 = AtomicU64::new(0);

/// pipeline 写入口（V56；`OpponentProfile::profile_json` 产出）。
///
/// ADR-454 D8：同时记录本帧帧钟——`0x132c` 的配对消除只认「本局起点之后」写入的缓存。
pub fn store_opponent_profile_cache(profile_json: String, at_usec: u64) {
    OPPONENT_PROFILE_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone_from(&profile_json);
    OPPONENT_PROFILE_AT_USEC.store(at_usec, Ordering::Relaxed);
}

/// ADR-177 D3（2026-10-22）：从 0x3bc 对手资料块取 `roleId`（`f1.f2.f1`）。
///
/// 0x132c roster 的 `playerId`（f13）与 0x3bc 的 role id 同空间 ⇒ 对手 role id 命中
/// roster 两组之一时，另一组即我方。空缓存/损坏/0 ⇒ None（不猜）。
fn opponent_role_id_from_json(raw: &str) -> Option<u64> {
    if raw.trim().is_empty() {
        return None;
    }
    let v: serde_json::Value = serde_json::from_str(raw).ok()?;
    v.get("roleId").and_then(|r| r.as_u64()).filter(|id| *id > 0)
}

/// 对手 role id 的当前快照（采集线程内同步读取）。
///
/// ADR-454 D8：`min_usec` = 本局战斗起点（帧钟）。缓存写入时刻早于它 ⇒ 视为**上一局**
/// 的旧值，返回 None（换号/两号互打时旧缓存必然命中一侧，是整局判反源）。
pub(crate) fn opponent_profile_role_id(min_usec: Option<u64>) -> Option<u64> {
    let at = OPPONENT_PROFILE_AT_USEC.load(Ordering::Relaxed);
    if let Some(min) = min_usec.filter(|m| *m > 0) {
        if at < min {
            return None;
        }
    }
    let raw = OPPONENT_PROFILE_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    opponent_role_id_from_json(&raw)
}

/// ADR-177 D3：由「roster 的 playerId 分组 + 对手 role id」确定我方 playerId。
///
/// 规则（**只做对称消除，不猜**）：
/// - 去重后必须**恰两组**（`displayOnly` 已由调用方排除）；
/// - `opponent_role_id` 必须命中其中一组；
/// - 返回另一组；任一条不满足 ⇒ None（未判定，不写锚点）。
///
/// 依据：0x132c f13 与 0x3bc f1.f2.f1 同 id 空间（ADR-135 实证）；对手资料块缺失/
/// 敌方隐藏局（大师以下）时 role id 可能缺席 ⇒ 交给前端过渡桥或下一局，不伪造。
pub(crate) fn resolve_my_player_id(player_ids: &[u64], opponent_role_id: Option<u64>) -> Option<u64> {
    let mut groups: Vec<u64> = player_ids.iter().copied().filter(|id| *id > 0).collect();
    groups.sort_unstable();
    groups.dedup();
    if groups.len() != 2 {
        return None;
    }
    let opponent = opponent_role_id.filter(|id| *id > 0)?;
    match groups.iter().position(|id| *id == opponent) {
        Some(0) => Some(groups[1]),
        Some(1) => Some(groups[0]),
        _ => None,
    }
}

/// ADR-135 P1-b：单局时长摘要缓存（settle 时写；跨窗命令直拉，同 opponent profile 模式）。
/// 摘要含 DBT-PROTO-017 近似声明字段（`caveat` / `ref`）——**消费端禁剥除**。
static TIMING_SUMMARY_CACHE: OnceLock<Mutex<String>> = OnceLock::new();

/// 时长摘要读取（结算链随对局上报用；空串 = 本会话未产生摘要）。
#[tauri::command]
pub async fn assistant_timing_summary() -> Result<String, String> {
    Ok(TIMING_SUMMARY_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone())
}

/// pipeline 写入口（ADR-135 P1-b；`BattleTimingSummary::summary_json` 产出）。
pub fn store_timing_summary_cache(summary_json: String) {
    TIMING_SUMMARY_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone_from(&summary_json);
}

/// V18：首发/阵容白名单缓存（`[["名",""],...]` 双 JSON；记录窗 invoke 直拉——
/// 跨窗事件通道三次实锤不可靠，状态查询一律走命令）。
static SEED_CACHE: OnceLock<Mutex<(String, String)>> = OnceLock::new();

/// 本局纪元（2026-10-21，beta 实机跨局名单根因）。
///
/// **每次 0x3bc（新对局硬信号）自增**，随 `assistant_protocol_seed` 下发。前端据此做
/// **事件遗漏自愈**：点球晚于 0x3bc / 事件通道掉帧时，轮询发现纪元变化即同源复位，
/// 不再整局沿用上一局的名单/簇名/引擎身份。
///
/// 背景（2026-10-21 生产报错实证）：0x3bc 事件是 TS 侧唯一新局边界触发点；点球晚于
/// 0x3bc 时事件已错过 ⇒ 真值/引擎/簇名表停在上一局。技能面仍按**当前局**簇号从协议池
/// 取 ⇒ 用户看到「精灵变成从未出现过的（上一局）名字，但技能是对的」。
static SEED_EPOCH: AtomicU64 = AtomicU64::new(0);

/// 纪元来源（ADR-468 D1：**边界纪元与参战证据分离**）。
///
/// `starter` = 0x3bc（官方若恢复即主路径，ADR-221 参战正证）；`fallback_1316` = 0x1316
/// 兜底开局（0x3bc 被官方移除后的显示会话边界，**不声明参战**——观战流同样下发
/// 0x1316）；`turn_regression` = 回合号回退兜底（同为非参证来源）。TS
/// `noteEpochForViewMode` 仅认 `starter` 抬参战水位（ADR-221 D2 修订）。
pub(crate) const SEED_EPOCH_SRC_STARTER: u8 = 1;
pub(crate) const SEED_EPOCH_SRC_FALLBACK_1316: u8 = 2;
pub(crate) const SEED_EPOCH_SRC_TURN_REGRESSION: u8 = 3;

static SEED_EPOCH_SOURCE: AtomicU8 = AtomicU8::new(0);

/// 当前纪元来源（`"none"` = 进程内尚未抬过纪元）。
pub fn seed_epoch_source() -> &'static str {
    match SEED_EPOCH_SOURCE.load(Ordering::SeqCst) {
        SEED_EPOCH_SRC_STARTER => "starter",
        SEED_EPOCH_SRC_FALLBACK_1316 => "fallback_1316",
        SEED_EPOCH_SRC_TURN_REGRESSION => "turn_regression",
        _ => "none",
    }
}

fn set_seed_epoch_source(source: u8) {
    SEED_EPOCH_SOURCE.store(source, Ordering::SeqCst);
}

/// 本局开局敌方名单是否**不可见**（大师以下；2026-10-21 用户口径）。
///
/// 判定 = 0x3bc 的敌方白名单 < 6 只（大师以下对局内不可见）。前端据此走**逐只揭示**
/// 路径：开局只用占位槽，不代入任何历史/先验/视觉敌方名单；0x132c/0x131a 给一只
/// 填一只，技能随施放观测累积。大师以上（6 只可见）走原路径。
static ENEMY_HIDDEN_AT_START: AtomicBool = AtomicBool::new(false);

/// 当前对局纪元（0 = 进程内尚未见过任何 0x3bc）。
pub fn seed_epoch() -> u64 {
    SEED_EPOCH.load(Ordering::SeqCst)
}

/// 本局开局敌方是否不可见（见 [`ENEMY_HIDDEN_AT_START`]）。
pub fn enemy_hidden_at_start() -> bool {
    ENEMY_HIDDEN_AT_START.load(Ordering::SeqCst)
}

/// **新对局硬复位**（0x3bc 专用）：名单无条件替换为当前帧，纪元自增。
///
/// 与 [`store_seed_cache`] 的区别：本函数**不保留**任何旧值。必须如此——
/// 大师以下 0x3bc 的敌方白名单为**空**（对局内不可见），旧实现「条数多者胜」会让
/// 上一局的 6 只敌名单永远压过新局的 0 只 ⇒ 敌方名单整局是上一局、不随对局揭示、
/// 也不在局末清除（2026-10-21 beta 实机同批第二条）。
pub fn reset_seed_cache_for_new_battle(
    my_json: String,
    enemy_json: String,
    enemy_hidden: bool,
) -> u64 {
    reset_seed_cache_impl(my_json, enemy_json, enemy_hidden, SEED_EPOCH_SRC_STARTER)
}

/// **fallback_1316 兜底开局**（ADR-468 D3）：语义与 [`reset_seed_cache_for_new_battle`]
/// 完全一致（硬复位 + 纪元自增），仅纪元来源不同（`fallback_1316`，不声明参战）。
///
/// 触发条件与守卫在 `pipeline.rs::process_lineup`（三语境 + 双轨 + 每局一次）。
pub fn reset_seed_cache_for_fallback(
    my_json: String,
    enemy_json: String,
    enemy_hidden: bool,
) -> u64 {
    reset_seed_cache_impl(my_json, enemy_json, enemy_hidden, SEED_EPOCH_SRC_FALLBACK_1316)
}

fn reset_seed_cache_impl(my_json: String, enemy_json: String, enemy_hidden: bool, source: u8) -> u64 {
    let cell = SEED_CACHE.get_or_init(|| Mutex::new((String::new(), String::new())));
    {
        let mut guard = cell.lock().unwrap_or_else(|e| e.into_inner());
        *guard = (my_json, enemy_json);
    }
    ENEMY_HIDDEN_AT_START.store(enemy_hidden, Ordering::SeqCst);
    set_seed_epoch_source(source);
    SEED_EPOCH.fetch_add(1, Ordering::SeqCst) + 1
}

/// pipeline 写入口（0x1316 对局中名单；**同一对局内**的补全合并）。
///
/// **V23（2026-09-23 实机反馈「进对局后名单被清空只剩首发」）**：由覆盖改为**取更全者**——
/// 0x3bc（开局）给敌方 6 只，0x1316（对局中）敌方常仅 1 只（大师段特征），旧覆盖语义
/// 会用 1 只盖掉 6 只 ⇒ 记录窗 12 槽退化成 1 只。两侧各自按名单条数比较，多者胜。
///
/// 2026-10-21：**只在同一纪元内生效**——跨局残留由 [`reset_seed_cache_for_new_battle`]
/// 在每局 0x3bc 无条件清空，本函数不再有机会把上一局名单留在缓存里。
///
/// **2026-11-14（ADR-345 面板真值回放闸首跑抓到，账本
/// `ledger_1793265527182_312196_0`）**：0x3bc 被采集漏掉时（重启/晚挂采集，实测帧序首帧
/// 是 0x1346 宠物盒页而非 0x3bc），上一局的敌方 6 只经「多者胜」压过新局的 1 只 ⇒
/// 面板整局显示**上一个对手**。当时修法 = 「我方名单集合变化 ⇒ 判新局」硬复位。
///
/// ★ 2026-11-23（ADR-394 · B1，用户拍板「一局的开始 = 首发帧 0x3bc；结算只作辅助」）
/// **撤销上述「集合变化判新局」**——它被紧随其后登记的那条假设证伪了：实机账本
/// `ledger_1795414351827`，0x3bc 于 06:12:3x 给我方 6 只（正确），1 秒后 0x1316 只给
/// 4 只（少「小黑猫」「卡波」——**同一局内两种帧的名单口径不同**，并非换队）⇒
/// `6 != 4` 被判新局 ⇒ 纪元自增 + 全量复位，把刚抓到的正确开局数据抹掉 ⇒
/// `starterNames` 为空 ⇒ 身份判定只剩陈旧持久化值 ⇒ 我方精灵阵亡被判成敌方。
///
/// B1 边界分层（每局**只有一个**边界起点）：
/// - `0x3bc` 首发帧 = 唯一边界起点（[`reset_seed_cache_for_new_battle`]，纪元自增）；
/// - 回合号回退（[`note_turn_regression_new_game`]）= 仅 0x3bc 漏采时的兜底——回合号
///   局内单调是协议硬不变量，比「名单集合变化」强得多；且 `last_turn` 只在 0x3bc/采钥
///   清空、结算不清 ⇒ 0x3bc 漏采时它恰好保留上一局值，新局 turn=1 必然回退触发；
/// - `0x1316` = **同一局内的增量补全**（回到 V23「多者胜」合并），不再具备判新局资格。
///
/// ADR-345 修的「显示上一个对手」场景由回合号回退兜底继续覆盖（见上），不回归。
pub fn store_seed_cache(my_json: String, enemy_json: String) {
    let cell = SEED_CACHE.get_or_init(|| Mutex::new((String::new(), String::new())));
    let mut guard = cell.lock().unwrap_or_else(|e| e.into_inner());
    let (cur_my, cur_enemy) = &*guard;
    let my = if seed_name_count(&my_json) >= seed_name_count(cur_my) {
        my_json
    } else {
        cur_my.clone()
    };
    let enemy = if seed_name_count(&enemy_json) >= seed_name_count(cur_enemy) {
        enemy_json
    } else {
        cur_enemy.clone()
    };
    *guard = (my, enemy);
}

/// **无 0x3bc 新局兜底**（2026-11-14，ADR-345 批）：回合观测回退 = 新局强信号。
///
/// `0x131a` 回合计数局内单调（`battle_replay_gate` 的 A 类硬不变量）；`turn < last_turn`
/// 只可能是新局（上一局计数残留）。0x3bc 与 0x1316 都漏采时（比
/// [`store_seed_cache`] 的我方名单变化判据更坏的窗口），这是唯一的早期信号——
/// 在首个回合帧即清空上一局名单缓存并自增纪元（TS 侧纪元自愈随之复位），敌方面板
/// 回到「占位槽 + 逐回合揭示」的正轨。enemy_hidden 维持原值（本帧无名单可判）。
pub fn note_turn_regression_new_game(prev_turn: u32, turn: u32) {
    log::warn!(
        "[protocol-capture] 回合观测回退 {prev_turn}→{turn} ⇒ 判新局（0x3bc/0x1316 均漏采兜底）：清名单缓存 + 纪元自增"
    );
    clear_seed_cache();
    set_seed_epoch_source(SEED_EPOCH_SRC_TURN_REGRESSION);
    SEED_EPOCH.fetch_add(1, Ordering::SeqCst);
}

/// 清空名单缓存（**不改纪元**；结算边界专用）。
///
/// 与 [`reset_seed_cache_for_new_battle`] 的区别：不推进纪元、不改「敌方隐藏」标记——
/// 仅把名字置空。用途 = 结算后到下一局 0x3bc 之间的窗口：旧名单已失效（上局队伍），
/// 若用户在下一局首发帧之前点球，旧实现会用上局名单播种/上屏（"第二局带入第一局"）。
pub fn clear_seed_cache() {
    let cell = SEED_CACHE.get_or_init(|| Mutex::new((String::new(), String::new())));
    let mut guard = cell.lock().unwrap_or_else(|e| e.into_inner());
    *guard = (String::new(), String::new());
}

/// 白名单 JSON（`[["名","形态"],...]`）条数；解析失败按 0（不覆盖）。
fn seed_name_count(json: &str) -> usize {
    serde_json::from_str::<Vec<Vec<String>>>(json)
        .map(|v| v.len())
        .unwrap_or(0)
}

/// 测试锁：名单缓存 / 纪元 / enemy_hidden 是进程级静态量且无跨测试隔离——触碰它们的
/// 测试（本文件 `seed_cache_*` 与 `pipeline.rs` 的 fallback_1316 四用例）必须先取此锁
/// 串行（`cargo test` 默认并行，邻居的 `SEED_EPOCH.fetch_add` 会让 `seed_epoch()==epoch0`
/// 断言随机失败）。ADR-468 三审：自 tests 模块提升到模块级 `pub(crate)` + `#[cfg(test)]`，
/// 供 pipeline 测试跨模块取同一把锁。
#[cfg(test)]
pub(crate) static SEED_CACHE_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
#[cfg(test)]
pub(crate) fn seed_cache_test_lock() -> std::sync::MutexGuard<'static, ()> {
    SEED_CACHE_TEST_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}

/// V26：技能池缓存（0x131a f44 抽取产物；`[{"cluster":401,"skillIds":[...]}]`）。
static SKILL_POOLS_CACHE: OnceLock<Mutex<String>> = OnceLock::new();

/// pipeline 写入口（process_turn）。
pub fn store_skill_pools_cache(json: String) {
    SKILL_POOLS_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone_from(&json);
}

/// V28：共鸣魔法缓存（0x132c f35 解析产物；我方携带的魔法）。
static RESONANCE_CACHE: OnceLock<Mutex<String>> = OnceLock::new();

/// pipeline 写入口（process_battle_roster）。
pub fn store_resonance_cache(json: String) {
    RESONANCE_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone_from(&json);
}

/// V36：精灵详细数据缓存（0x0102 抽取；含六维 base/calc/bonus/total——个体反推素材）。
///
/// **ADR-112 §7.4 裁定（2026-10-14）**：0x0102 = 大世界 3 队×6 视角包，**PVP 对局不下发**
/// ⇒ 本缓存不作对局 totals 观测源（接线=PVP 恒空转，已明确退役防误导）。totals 信念观测
/// 的 PVP 真源 = 0x132c roster hpMax（`protocolTotalsQueue`，见 protocolTruthFeed）。本缓存
/// 留作大世界场景素材面（非对局）。
static CREATURES_CACHE: OnceLock<Mutex<String>> = OnceLock::new();

/// pipeline 写入口（process_creatures）。
pub fn store_creatures_cache(json: String) {
    CREATURES_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone_from(&json);
}

/// V35：回合动作缓存（0x130b/0x1322 抽取；`{"msgType","skillId","special",...}`）。
static BATTLE_ACTION_CACHE: OnceLock<Mutex<String>> = OnceLock::new();

/// pipeline 写入口（process_battle_action）。
pub fn store_battle_action_cache(json: String) {
    BATTLE_ACTION_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone_from(&json);
}

/// 最近一次回合动作（0x130b/0x1322；含换人识别）。
#[tauri::command]
pub async fn assistant_protocol_battle_action() -> Result<String, String> {
    Ok(BATTLE_ACTION_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone())
}

// ── 批 1（ADR-353）：实时决策采样 · 指令环 + 样本落盘 ────────────────────────

/// 0x1322/0x130b **决策指令环**（每条非空非残动作一行）。
///
/// 为什么不用 [BATTLE_ACTION_CACHE]：那是**单值覆盖缓存**（V60 注释明说错过率高，
/// 两条指令间隔小于轮询周期即丢），实时采样（decisionSampler.ts）要求「每条我方指令
/// 都送达」。写入端（pipeline `process_battle_action`）跳过 `sync_empty`（指令同步
/// 心跳）与 `incomplete`（残帧）——二者不是决策；**双侧都推**，我方判定（playerUin ==
/// myPlayerId）在 TS 侧做（Rust 不知道前端身份锚）。上限 256 条，溢出丢最旧并计数
/// （如实暴露，不静默）。
static DECISION_CMD_RING: OnceLock<Mutex<std::collections::VecDeque<String>>> = OnceLock::new();
/// 环溢出丢弃计数（drain 时随行返回，消费端可见）。
static DECISION_CMD_OVERFLOW: AtomicU64 = AtomicU64::new(0);

/// pipeline 写入口（process_battle_action）：`{"tWallUs":..,"action":{...}}` JSON 行。
pub fn push_decision_command(row_json: String) {
    let ring = DECISION_CMD_RING.get_or_init(|| Mutex::new(std::collections::VecDeque::new()));
    let mut g = ring.lock().unwrap_or_else(|e| e.into_inner());
    if g.len() >= 256 {
        g.pop_front();
        DECISION_CMD_OVERFLOW.fetch_add(1, Ordering::Relaxed);
    }
    g.push_back(row_json);
}

/// 结算边界清环（`assistant_capture_flush_game_caches` 同批；正常路径 drain 已清空，
/// 此处只防「结算后残留指令被下一局误消费」）。
pub fn clear_decision_command_ring() {
    let ring = DECISION_CMD_RING.get_or_init(|| Mutex::new(std::collections::VecDeque::new()));
    ring.lock().unwrap_or_else(|e| e.into_inner()).clear();
}

/// **取走并清空**决策指令环（TS 每轮消费一次；与 perform_events_drain 同模式）。
/// 返回 `{"rows":[...],"overflow":n}`；空环 = `{"rows":[],"overflow":n}`。
#[tauri::command]
pub async fn assistant_protocol_decision_commands_drain() -> Result<String, String> {
    let ring = DECISION_CMD_RING.get_or_init(|| Mutex::new(std::collections::VecDeque::new()));
    let mut g = ring.lock().unwrap_or_else(|e| e.into_inner());
    let rows: Vec<serde_json::Value> = g
        .drain(..)
        .filter_map(|line| serde_json::from_str(&line).ok())
        .collect();
    let overflow = DECISION_CMD_OVERFLOW.swap(0, Ordering::Relaxed);
    serde_json::to_string(&serde_json::json!({"rows": rows, "overflow": overflow}))
        .map_err(|e| format!("序列化失败：{e}"))
}

/// 决策样本单行体积上限（312 维 f64 base64 ≈ 3.4KB；候选行 + 元数据 ≪ 512KB。
/// 超限行拒收——防异常载荷把 JSONL 撑爆）。
const DECISION_SAMPLE_MAX_LINE: usize = 512 * 1024;

/// TS→磁盘：决策样本 JSONL 追加（`app_data_dir()/decision_samples.jsonl`，append-only）。
///
/// 行合法性闸（外部输入先验后写）：必须是 JSON 对象且
/// `schema == "realtime_decision_sample/v1"`；超长拒收。返回 `{"ok":true,"bytes":n}`。
#[tauri::command]
pub async fn decision_sample_append(
    app: tauri::AppHandle,
    line: String,
) -> Result<String, String> {
    let trimmed = line.trim().to_string();
    if trimmed.len() > DECISION_SAMPLE_MAX_LINE {
        return Err(format!(
            "样本行超限（{} > {} 字节），拒收",
            trimmed.len(),
            DECISION_SAMPLE_MAX_LINE
        ));
    }
    let parsed: serde_json::Value =
        serde_json::from_str(&trimmed).map_err(|e| format!("样本行不是合法 JSON：{e}"))?;
    if parsed.get("schema").and_then(|s| s.as_str()) != Some("realtime_decision_sample/v1") {
        return Err("样本行 schema 不是 realtime_decision_sample/v1，拒收".to_string());
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir 解析失败：{e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败：{e}"))?;
    let path = dir.join("decision_samples.jsonl");
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("打开 {} 失败：{e}", path.display()))?;
    let body = format!("{trimmed}\n");
    f.write_all(body.as_bytes())
        .map_err(|e| format!("写入失败：{e}"))?;
    serde_json::to_string(&serde_json::json!({"ok": true, "bytes": body.len()}))
        .map_err(|e| format!("序列化失败：{e}"))
}

/// 决策 trace 侧车单行体积上限（LLM 臂元数据 ≪ 256KB；超限拒收防异常载荷撑爆）。
const DECISION_TRACE_OVERLAY_MAX_LINE: usize = 256 * 1024;

/// TS→磁盘：`decision_trace_overlay/v1` 侧车 JSONL 追加（`app_data_dir()/decision_trace_overlays.jsonl`，
/// append-only；B 轨 B0 · ADR-530）。
///
/// 行合法性闸：JSON 对象 + `schema == "decision_trace_overlay/v1"` + 必填 join 键
/// `turn`（整数）与 `stateFingerprint`（非空字符串）；超长拒收。返回 `{"ok":true,"bytes":n}`。
#[tauri::command]
pub async fn decision_trace_append(
    app: tauri::AppHandle,
    line: String,
) -> Result<String, String> {
    let trimmed = line.trim().to_string();
    if trimmed.len() > DECISION_TRACE_OVERLAY_MAX_LINE {
        return Err(format!(
            "trace 侧车行超限（{} > {} 字节），拒收",
            trimmed.len(),
            DECISION_TRACE_OVERLAY_MAX_LINE
        ));
    }
    let parsed: serde_json::Value =
        serde_json::from_str(&trimmed).map_err(|e| format!("trace 侧车行不是合法 JSON：{e}"))?;
    if parsed.get("schema").and_then(|s| s.as_str()) != Some("decision_trace_overlay/v1") {
        return Err("trace 侧车行 schema 不是 decision_trace_overlay/v1，拒收".to_string());
    }
    if parsed.get("turn").and_then(|v| v.as_i64()).is_none() {
        return Err("trace 侧车行缺整数 turn，拒收".to_string());
    }
    if parsed
        .get("stateFingerprint")
        .and_then(|s| s.as_str())
        .map_or(true, |s| s.is_empty())
    {
        return Err("trace 侧车行缺非空 stateFingerprint，拒收".to_string());
    }
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir 解析失败：{e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败：{e}"))?;
    let path = dir.join("decision_trace_overlays.jsonl");
    use std::io::Write;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("打开 {} 失败：{e}", path.display()))?;
    let body = format!("{trimmed}\n");
    f.write_all(body.as_bytes())
        .map_err(|e| format!("写入失败：{e}"))?;
    serde_json::to_string(&serde_json::json!({"ok": true, "bytes": body.len()}))
        .map_err(|e| format!("序列化失败：{e}"))
}

/// 决策数据自动上传扫描单批上限（行数 / 字节；与 server 4MB/500 行上限留余量）。
const DECISION_UPLOAD_MAX_ROWS: usize = 120;
const DECISION_UPLOAD_MAX_BYTES: usize = 3 * 1024 * 1024;

#[derive(Debug, Clone, Copy, Default)]
struct DecisionUploadOffsets {
    samples: u64,
    overlays: u64,
}

fn decision_upload_state_path(dir: &Path) -> PathBuf {
    dir.join("decision_trace_upload_state.json")
}

fn load_decision_upload_offsets(dir: &Path) -> DecisionUploadOffsets {
    let p = decision_upload_state_path(dir);
    let Ok(raw) = std::fs::read_to_string(&p) else {
        return DecisionUploadOffsets::default();
    };
    let Ok(v) = serde_json::from_str::<serde_json::Value>(&raw) else {
        return DecisionUploadOffsets::default();
    };
    DecisionUploadOffsets {
        samples: v.get("samplesOffset").and_then(|x| x.as_u64()).unwrap_or(0),
        overlays: v.get("overlaysOffset").and_then(|x| x.as_u64()).unwrap_or(0),
    }
}

fn save_decision_upload_offsets(dir: &Path, off: DecisionUploadOffsets) -> Result<(), String> {
    let p = decision_upload_state_path(dir);
    let body = serde_json::to_string(&serde_json::json!({
        "samplesOffset": off.samples,
        "overlaysOffset": off.overlays,
    }))
    .map_err(|e| format!("序列化上传偏移失败：{e}"))?;
    let tmp = dir.join(".decision_trace_upload_state.json.tmp");
    std::fs::write(&tmp, body.as_bytes()).map_err(|e| format!("写上传偏移临时文件失败：{e}"))?;
    std::fs::rename(&tmp, &p).map_err(|e| format!("落盘上传偏移失败：{e}"))
}

/// 从 JSONL 文件 offset 起读取完整行（不跨越未写完的尾行），最多再填充 `remaining` 行；
/// 返回 (新 offset, 读取行数)。`is_sample=true` 时去掉顶层 `myPlayerId`（PII 最小化；
/// 服务端拒收 PII 键）；缺 sessionId 的行跳过但推进 offset（防单坏行卡死队列）。
fn scan_jsonl_for_upload(
    path: &Path,
    offset: u64,
    is_sample: bool,
    rows: &mut Vec<serde_json::Value>,
    bytes_acc: &mut usize,
) -> (u64, usize) {
    let Ok(meta) = std::fs::metadata(path) else {
        return (0, 0);
    };
    let len = meta.len();
    let start = if offset > len { 0 } else { offset };
    if start >= len {
        return (start, 0);
    }
    let Ok(bytes) = std::fs::read(path) else {
        return (start, 0);
    };
    let mut pos = start as usize;
    let mut next_offset = start as usize;
    let end = bytes.len();
    while pos < end && rows.len() < DECISION_UPLOAD_MAX_ROWS {
        let Some(rel_nl) = bytes[pos..].iter().position(|b| *b == b'\n') else {
            break; // 尾行尚未写完，下次再读
        };
        let line_end = pos + rel_nl;
        let line_bytes = &bytes[pos..line_end];
        let next_pos = line_end + 1;
        if rows.len() >= DECISION_UPLOAD_MAX_ROWS
            || *bytes_acc + line_bytes.len() > DECISION_UPLOAD_MAX_BYTES
        {
            if rows.is_empty() && line_bytes.len() > DECISION_UPLOAD_MAX_BYTES {
                // 单行超上限（异常/损坏行）：跳过并推进游标，避免整个队列永久卡死。
                pos = next_pos;
                next_offset = next_pos;
                continue;
            }
            break;
        }
        pos = next_pos;
        next_offset = next_pos;
        let line = String::from_utf8_lossy(line_bytes);
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let Ok(mut v) = serde_json::from_str::<serde_json::Value>(trimmed) else {
            continue;
        };
        let Some(obj) = v.as_object_mut() else {
            continue;
        };
        let schema = obj.get("schema").and_then(|s| s.as_str()).unwrap_or("");
        let expected = if is_sample {
            "realtime_decision_sample/v1"
        } else {
            "decision_trace_overlay/v1"
        };
        if schema != expected {
            continue;
        }
        let sid_ok = obj
            .get("sessionId")
            .and_then(|s| s.as_str())
            .map(|s| !s.trim().is_empty())
            .unwrap_or(false);
        if !sid_ok {
            continue;
        }
        if is_sample {
            obj.remove("myPlayerId");
        }
        *bytes_acc += line_bytes.len();
        rows.push(v);
    }
    (next_offset as u64, rows.len())
}

/// TS→磁盘：扫描本地决策样本/侧车中未上传的完整行（按 offset 游标；不修改本地文件）。
///
/// 返回 JSON 字符串 `{rows:[...], nextOffsets:{samples,overlays}, hasMore:bool}`。
/// 旧本地文件（升级前/晚到 LLM 侧车）从 offset=0 起自动补传；上传成功后调用 ack 推进游标。
#[tauri::command]
pub async fn decision_trace_upload_scan(app: tauri::AppHandle) -> Result<String, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir 解析失败：{e}"))?;
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建目录失败：{e}"))?;
    let off = load_decision_upload_offsets(&dir);
    let mut rows: Vec<serde_json::Value> = Vec::new();
    let mut bytes_acc = 0usize;
    let (next_samples, _) = scan_jsonl_for_upload(
        &dir.join("decision_samples.jsonl"),
        off.samples,
        true,
        &mut rows,
        &mut bytes_acc,
    );
    let (next_overlays, _) = scan_jsonl_for_upload(
        &dir.join("decision_trace_overlays.jsonl"),
        off.overlays,
        false,
        &mut rows,
        &mut bytes_acc,
    );
    let samples_len = std::fs::metadata(dir.join("decision_samples.jsonl"))
        .map(|m| m.len())
        .unwrap_or(0);
    let overlays_len = std::fs::metadata(dir.join("decision_trace_overlays.jsonl"))
        .map(|m| m.len())
        .unwrap_or(0);
    let has_more = next_samples < samples_len || next_overlays < overlays_len;
    serde_json::to_string(&serde_json::json!({
        "rows": rows,
        "nextOffsets": {
            "samples": next_samples,
            "overlays": next_overlays,
        },
        "hasMore": has_more,
        "rowCount": rows.len(),
    }))
    .map_err(|e| format!("序列化扫描结果失败：{e}"))
}

/// TS→磁盘：上传成功后推进游标（`payload` 为 JSON：`{"samplesOffset":n,"overlaysOffset":m}`）。
/// 单调前进（不允许回退）；游标只在上传成功后推进，失败保留待重试（服务端按内容 hash 幂等）。
#[tauri::command]
pub async fn decision_trace_upload_ack(app: tauri::AppHandle, payload: String) -> Result<String, String> {
    let v: serde_json::Value =
        serde_json::from_str(&payload).map_err(|e| format!("ack payload 不是合法 JSON：{e}"))?;
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| format!("app_data_dir 解析失败：{e}"))?;
    let cur = load_decision_upload_offsets(&dir);
    let next = DecisionUploadOffsets {
        samples: v
            .get("samplesOffset")
            .and_then(|x| x.as_u64())
            .unwrap_or(cur.samples)
            .max(cur.samples),
        overlays: v
            .get("overlaysOffset")
            .and_then(|x| x.as_u64())
            .unwrap_or(cur.overlays)
            .max(cur.overlays),
    };
    save_decision_upload_offsets(&dir, next)?;
    serde_json::to_string(&serde_json::json!({
        "ok": true,
        "samplesOffset": next.samples,
        "overlaysOffset": next.overlays,
    }))
    .map_err(|e| format!("序列化 ack 结果失败：{e}"))
}

// ── ADR-114 P3 · 对局 creature 形态级身份缓存（0x1316/0x131a → 开局形态级阵容）──

/// 单只对局 creature（协议抽取 + `form_conf` 种子联立标签）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BattleCreatureEntry {
    /// 实例稳定锚（跨 1316/131a/132c/1324 同值，簇绑定主锚，P0 取证 613/613）。
    pub entity_id: u64,
    /// ★ ADR-360（2026-11-19 局21 实机取证）：`state.f1` = **cluster_id**（1..=9 / 401..=409）。
    ///
    /// **揭示并槽/簇名回填的唯一主锚**（ADR-350 B / ADR-354 F1b 在 TS 侧按此字段绑定）。
    /// 旧契约漏了本字段 ⇒ TS `clusterId` 恒 undefined ⇒ 敌方揭示并入**整链静默失效**
    /// （局21：协议 6 只敌名全在 creature 帧里，面板整局只有 1 只；引擎 `lineup_unrevealed`
    /// 挂起 22 回合）。`None` = 旧帧无该字段。
    /// **禁止**用 entityId 段判定代替（敌方 entity 是裸实例 id，局17 实测会撞我方段）。
    pub cluster_id: Option<u64>,
    /// 形态级配置 id（= 132c f11 空间）。
    pub form_conf: u64,
    /// ADR-217：图鉴 conf（creature `.15` = 132c `f12` 空间 = pets.json `game_base_conf_id`）。
    /// **改名改不掉**，双方 0x1316 开局即带 ⇒ 前端命名链的第一优先键（`confToName/confToForm`）。
    pub conf_id: Option<u64>,
    /// 帧内名字（f3 = 画面呈现昵称——视觉校准真值，ADR-114 D3 口径：长期保留）。
    pub name: String,
    pub level: Option<u64>,
    /// ADR-338：**当前有效等级**（`state.f91`；战斗内等级真值——冥古龙降级逐档下移，
    /// 普通精灵恒 60）。`level`（f10）是基础等级，开局后不随战斗内变化。
    pub live_level: Option<u64>,
    pub types: Vec<u64>,
    /// 种子联立宠物名（物种名；`None` = 种子未命中/多义占位——消费端走名字回落）。
    pub pet_name: Option<String>,
    /// 种子联立形态名（仅多形态家族非 `None`——形态显示/白名单收紧用）。
    pub form_name: Option<String>,
    /// 动态技能栏（wrapper state f8/f73；愿力冲击变体命中此栏，P1 实测可见）。
    pub dynamic_skills: Vec<BattleDynamicSkill>,
    /// state.f35 `charging_skill_id`（蓄力技能 id；None = 无 state 块 / 未观测，
    /// Some(0) = 已观测且未蓄力）。
    pub charging_skill_id: Option<u64>,
    /// **在场**（f70 存在时只认 `is_entered`；`pos==1` 仅旧帧兜底）。
    pub on_field: bool,
    /// `state.f2` = **pos（场上位次）**：1 = 首发位、-1 = 场下（2026-11-01 官方 schema 校正）。
    pub pos: Option<i64>,
    /// `state.f70` = **is_entered**（官方在场布尔位）。
    pub is_entered: bool,
    /// `state.f70` 字段是否存在（区分「明确 false」与「旧帧无该字段」）。
    pub is_entered_known: bool,
    /// `state.f27` = enter_index（入场顺序）。
    pub enter_index: Option<u64>,
    /// `PetData.f7` nature（性格 id——**原始性格**；有效性格见 `effective_nature`）。
    pub nature: Option<u64>,
    /// `PetData.f56` changed_nature_pos（性格修改道具覆盖的 + 属性，非 PERCENT 1..=6；
    /// 0 = 无覆盖）。只己侧带（与 f14 同侧）；`None` = 旧帧/敌侧无该字段。
    pub nature_pos_attr: Option<u64>,
    /// `PetData.f57` changed_nature_neg（性格修改道具覆盖的 - 属性；语义同 f56）。
    pub nature_neg_attr: Option<u64>,
    /// **有效性格 id** = `nature + f56/f57` 覆盖（语义单源 = lineup-code
    /// `resolve_effective_nature_id`，经 `BattleCreature::effective_nature_id`）。
    /// 三字段齐才给值（敌侧无 f56/f57 ⇒ `None`，不拿原始 nature 冒充，L1-019）。
    pub effective_nature: Option<i32>,
    /// `PetData.f22` seed（个体种子）。
    pub seed: Option<u64>,
    /// `PetData.f13` ability 块存在性。
    pub has_ability: bool,
    /// `f13` ability 块原始字节（未解释；诊断 dump 用，见 DBT-PROTO-074）。
    pub ability_raw: Option<Vec<u8>>,
    /// `PetData.f12` skill 块存在性。
    pub has_skill: bool,
    /// 该宠自己的携带技能 id（PetData.f12 skill_data 里 is_equipped=true，按 pos 升序）。
    pub carried_skill_ids: Vec<u64>,
    /// 技能表全量 id（PetData.f12 全部条目，含未装备；首发帧口径）——ADR-405 D2。
    pub skill_pool_ids: Vec<u64>,
    /// `state.f6 battle_attr` 原始数组：`[1]`=最大HP、`[25]`=当前HP（已实测钉死）；
    /// `[2..=6]`=战斗内五维 `[atk, ma, def, md, speed]`（**己侧带**，含有效性格 ± 与部分
    /// 战斗内修正——474 局双视角按「f14 total + 有效性格」对拍 930/930=100%；敌侧单视角
    /// `[2..=6]` 恒 0 只有 `[1]` HP 上限）。其余下标语义仍未定，不消费。
    pub battle_attr: Vec<i64>,
    /// 血脉 id（creature `f47`；ADR-313 P1 实测**双方每只每帧 100%**）——ADR-405 D2。
    ///
    /// ⚠ 敌方血脉「可观测 ≠ 可呈现」（ADR-313 D5）：只允许进统计/语料/快照留痕，
    /// **禁止**写入面板/军师建议/解释文案。
    pub blood_id: Option<u64>,
    /// 血脉 id → 系别英文名（`lineup_code::tables` 单一真相源；None = 表外/无血脉）。
    pub blood_element: Option<&'static str>,
    /// 六维块（`PetData.f14`；**我方实测带、敌侧实测不带**）——ADR-405 D2 原样透传。
    ///
    /// 含 `talent`（个体值/天赋）与 `talent_add_value`：个体值的协议真值入口。
    pub stats: Option<Vec<BattleStatEntry>>,
}

/// 单维属性（`PetData.f14` 子块；ADR-405 D2）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BattleStatEntry {
    pub base: u64,
    pub calc: u64,
    pub bonus: u64,
    pub total: u64,
    /// 个体值/天赋（0 = 帧内无该字段）。
    pub talent: u64,
    /// 个体加成（可为负）。
    pub talent_add: i64,
}

/// 动态技能栏条目。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BattleDynamicSkill {
    pub skill_id: u64,
    pub slot: Option<u64>,
    /// ★ ADR-360：技能回合态（`PetSkillRoundData`）——**能耗显示真值的唯一来源**
    /// （ADR-357 按 `costEnergy` 覆盖号位板；旧契约漏字段 ⇒ 该功能静默失效）。
    /// `state` = f2 枚举原值（不解释）；`cost_energy` = f9「已计修正后的当前能耗」；
    /// `cd_round` = f28 剩余冷却；`cast_cnt` = f4 本场次数。
    pub state: Option<u64>,
    pub cost_energy: Option<u64>,
    pub cd_round: Option<u64>,
    pub cast_cnt: Option<u64>,
}

/// 合并视图：1316 写双侧名单；131a 增量更新敌方完整 6 只（每帧）+ 我方出战。
#[derive(Debug, Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BattleCreaturesState {
    pub my: Vec<BattleCreatureEntry>,
    pub enemy: Vec<BattleCreatureEntry>,
    pub my_on_field: Vec<BattleCreatureEntry>,
    pub updated_usec: Option<u64>,
    /// **A3 形态变更台账**（ADR-114 D2 口径：id 锚定不变，变更走事件记录）——同 entity_id
    /// 的 form_conf 变化（进化/退化/变身）按出现序追加；每局上限 64 条（超出丢最旧——
    /// 对局内形态变更远达不到该量级，超限即异常帧风暴，丢旧保新留痕）。
    pub form_changes: Vec<CreatureFormChange>,
}

/// 单条形态变更记录（A3）：entity 锚不变、形态配置 id 变化。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CreatureFormChange {
    pub entity_id: u64,
    pub from_form_conf: u64,
    pub to_form_conf: u64,
    /// 变更后种子标签（物种/形态名；未命中 = null——id 事实仍记录，L1-019）。
    pub pet_name: Option<String>,
    pub form_name: Option<String>,
    pub t_wall_usec: Option<u64>,
}

/// 台账容量上限（防异常帧风暴）。
const FORM_CHANGES_CAP: usize = 64;

/// 检测形态变更：incoming 中 entity_id 已在 current（我方∪敌方）且 form_conf 不同 ⇒ 记一条。
fn diff_form_changes(
    current: &BattleCreaturesState,
    incoming: &[BattleCreatureEntry],
    t_wall_usec: Option<u64>,
) -> Vec<CreatureFormChange> {
    let mut changes = Vec::new();
    for entry in incoming {
        let prev = current
            .my
            .iter()
            .chain(current.enemy.iter())
            .chain(current.my_on_field.iter())
            .find(|c| c.entity_id == entry.entity_id);
        if let Some(prev) = prev {
            // 2026-11-02（实机「爵士鹿首领化没记录」）：首领化/进化改的是 `conf_id`
            //（`PetData.f15` 3359→5020），`form_conf` 可能不变 ⇒ 旧判据漏记。
            // 两类变化都入台账（同 entity 锚，D2 口径不变）。
            let form_changed = prev.form_conf != entry.form_conf;
            let conf_changed = prev.conf_id != entry.conf_id && entry.conf_id.is_some();
            if form_changed || conf_changed {
                changes.push(CreatureFormChange {
                    entity_id: entry.entity_id,
                    from_form_conf: prev.form_conf,
                    to_form_conf: entry.form_conf,
                    pet_name: entry.pet_name.clone(),
                    form_name: entry.form_name.clone(),
                    t_wall_usec,
                });
            }
        }
    }
    changes
}

/// 台账追加（容量上限：超出丢最旧）。
fn push_form_changes(state: &mut BattleCreaturesState, changes: Vec<CreatureFormChange>) {
    if changes.is_empty() {
        return;
    }
    log::info!(
        "[protocol-capture] creature 形态变更（A3 台账）：{} 条（{:?}）",
        changes.len(),
        changes.iter().map(|c| (c.entity_id, c.from_form_conf, c.to_form_conf)).collect::<Vec<_>>()
    );
    state.form_changes.extend(changes);
    let overflow = state.form_changes.len().saturating_sub(FORM_CHANGES_CAP);
    if overflow > 0 {
        state.form_changes.drain(..overflow);
    }
}

static BATTLE_CREATURES_CACHE: OnceLock<Mutex<BattleCreaturesState>> = OnceLock::new();

/// 协议抽取结果 → 缓存条目（种子联立在此单点完成——L1-016 标签映射唯一真相源）。
///
/// ADR-217：`conf_id` 原样透传（图鉴 conf）；`pet_name/form_name` 仍由 `form_conf` 种子
/// 联立产出，仅作 **conf 反查失败时的兜底**——前端命名链以 `confId` 为第一优先。
pub(crate) fn battle_creature_entry(c: &protocol_wire::BattleCreature) -> BattleCreatureEntry {
    let meta = protocol_wire::form_conf_meta(c.form_conf);
    // 2026-11-02：`form_conf_seed` 只涵盖本仓流量采集见过的形态；未命中时按 `conf_id`
    // （`PetData.f15`，首领化/进化会变）查 pets.json 全量表兜底（575 条形态）。
    let conf_fallback = if meta.is_none() {
        c.conf_id.and_then(protocol_wire::pet_conf_name)
    } else {
        None
    };
    BattleCreatureEntry {
        entity_id: c.entity_id,
        cluster_id: c.cluster_id,
        form_conf: c.form_conf,
        conf_id: c.conf_id,
        name: c.name.clone(),
        level: c.level,
        live_level: c.live_level,
        types: c.types.clone(),
        pet_name: meta
            .and_then(|m| m.pet_name.clone())
            .or_else(|| conf_fallback.as_ref().map(|(p, _, _)| p.clone())),
        form_name: meta
            .and_then(|m| m.form_name.clone())
            .or_else(|| conf_fallback.as_ref().and_then(|(_, f, _)| f.clone())),
        dynamic_skills: c
            .dynamic_skills
            .iter()
            .map(|s| BattleDynamicSkill {
                skill_id: s.skill_id,
                slot: s.slot,
                state: s.state,
                cost_energy: s.cost_energy,
                cd_round: s.cd_round,
                cast_cnt: s.cast_cnt,
            })
            .collect(),
        charging_skill_id: c.charging_skill_id,
        on_field: c.on_field,
        pos: c.pos,
        is_entered: c.is_entered,
        is_entered_known: c.is_entered_known,
        enter_index: c.enter_index,
        nature: c.nature,
        nature_pos_attr: c.nature_pos_attr,
        nature_neg_attr: c.nature_neg_attr,
        effective_nature: c.effective_nature_id(),
        seed: c.seed,
        has_ability: c.has_ability,
        ability_raw: c.ability_raw.clone(),
        has_skill: c.has_skill,
        carried_skill_ids: c.carried_skill_ids.clone(),
        skill_pool_ids: c.skill_pool_ids.clone(),
        battle_attr: c.battle_attr.clone(),
        blood_id: c.blood_id,
        blood_element: c.blood_element,
        stats: c.stats.as_ref().map(|dims| {
            dims.iter()
                .map(|d| BattleStatEntry {
                    base: d.base,
                    calc: d.calc,
                    bonus: d.bonus,
                    total: d.total,
                    talent: d.talent,
                    talent_add: d.talent_add,
                })
                .collect()
        }),
    }
}

/// 1316 全量更新（双侧名单；敌侧抽取层已做 f6.6+f6.20 镜像去重）。
pub fn store_battle_creatures_lineup(
    my: &[protocol_wire::BattleCreature],
    enemy: &[protocol_wire::BattleCreature],
    t_wall_usec: Option<u64>,
) {
    let my_entries: Vec<BattleCreatureEntry> = my.iter().map(battle_creature_entry).collect();
    let enemy_entries: Vec<BattleCreatureEntry> = enemy.iter().map(battle_creature_entry).collect();
    let mut g = BATTLE_CREATURES_CACHE
        .get_or_init(|| Mutex::new(BattleCreaturesState::default()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let changes = diff_form_changes(&g, &my_entries, t_wall_usec)
        .into_iter()
        .chain(diff_form_changes(&g, &enemy_entries, t_wall_usec))
        .collect();
    // 出战位先算（`my_entries` 随后被 move 进 cache，不能再借用）。
    let on_field_my: Vec<BattleCreatureEntry> = my_entries
        .iter()
        .filter(|e| e.on_field)
        .cloned()
        .collect();
    g.my = my_entries;
    g.enemy = enemy_entries;
    // 2026-11-01（用户问「0 回合能不能拿到双方出场」）：0x1316 的 creature 块**同样带
    // `state.f2` 在场标记**（与 0x131a 同一 wrapper 结构），旧实现只存名单、把出战位丢掉
    // ⇒ 进入战斗到第一帧 0x131a 之间（实机 20~30s）面板只能显示「待判定」。
    // 现在：本帧若有 on_field=true 的 creature，直接记为出战位（无标记则保持旧值，不猜）。
    if !on_field_my.is_empty() {
        // 我方出战位（敌方由前端直接读 `enemy[]` 的 onField 判定，无需另存）。
        g.my_on_field = on_field_my;
    }
    g.updated_usec = t_wall_usec;
    push_form_changes(&mut g, changes);
}

/// 131a 增量更新（敌方完整 6 只每帧重发 ⇒ 直接替换；我方出战带动态技能栏）。
pub fn store_battle_creatures_round(
    enemy: &[protocol_wire::BattleCreature],
    my_on_field: &[protocol_wire::BattleCreature],
    t_wall_usec: Option<u64>,
) {
    let enemy_entries: Vec<BattleCreatureEntry> = enemy.iter().map(battle_creature_entry).collect();
    let on_field_entries: Vec<BattleCreatureEntry> =
        my_on_field.iter().map(battle_creature_entry).collect();
    let mut g = BATTLE_CREATURES_CACHE
        .get_or_init(|| Mutex::new(BattleCreaturesState::default()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let changes = diff_form_changes(&g, &enemy_entries, t_wall_usec)
        .into_iter()
        .chain(diff_form_changes(&g, &on_field_entries, t_wall_usec))
        .collect();
    if !enemy_entries.is_empty() {
        g.enemy = enemy_entries;
    }
    if !on_field_entries.is_empty() {
        g.my_on_field = on_field_entries;
    }
    g.updated_usec = t_wall_usec;
    push_form_changes(&mut g, changes);
}

/// **新对局清空**（0x3bc）：creature 身份（名字/形态/entity/onField）与形态变更台账同属
/// 「本局簇号」语义——簇 id 每局随机（1..6 / 401..406），跨局沿用会把上一局的名字/形态
/// 挂到本局簇上（2026-10-21 beta 实机：我方名单整局是上一局队伍）。
///
/// 旧实现只在 0x1316 到达时**非空替换**`my`/`my_on_field`：若新局 0x1316 晚到或只含一侧，
/// `my_on_field`（出战位）与 `my`（6 只形态名）会一直保留上一局值；而
/// `getProtocolLineupNames` 在「0x132c 未到、名单槽为昵称弱源」时**优先取 creature 形态名**
/// ⇒ 引擎播种/面板名单整份变成上一局队伍。
pub fn clear_battle_creatures_cache() {
    *BATTLE_CREATURES_CACHE
        .get_or_init(|| Mutex::new(BattleCreaturesState::default()))
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = BattleCreaturesState::default();
}

/// 白名单形态收紧（ADR-114 B2）：creature → `[["名","形态名"],...]` 对。
///
/// 形态名仅多形态家族非空（种子联立 `form_name`）；单形态/种子未命中/多义占位 = 空串
/// （识别侧语义「form 无精确命中 ⇒ 放行全部形态」——空串即维持现状，零收紧风险）。
/// 名字用帧内 f3（画面呈现昵称 = 视觉所见，D3 口径）。
pub(crate) fn creature_whitelist_pairs_json(creatures: &[protocol_wire::BattleCreature]) -> String {
    let pairs: Vec<(String, String)> = creatures
        .iter()
        // ★ ADR-356：无名块（敌名隐藏，f3 空）不得进白名单——空名会让识别侧
        // 「名→形态收紧」拿到空键（L1-019：无名 = 不收紧，不是收紧成空）。
        .filter(|c| !c.name.trim().is_empty())
        .map(|c| {
            let form = protocol_wire::form_conf_meta(c.form_conf)
                .and_then(|m| m.form_name.clone())
                .unwrap_or_default();
            (c.name.clone(), form)
        })
        .collect();
    serde_json::to_string(&pairs).unwrap_or_else(|_| "[]".to_string())
}

/// 本局 creature 形态级身份合并视图（0x1316/0x131a）。
#[tauri::command]
pub async fn assistant_protocol_battle_creatures() -> Result<String, String> {
    battle_creatures_snapshot_json().ok_or_else(|| "creature 缓存为空".to_string())
}

/// ADR-405 D3：**结算边界落账用**的同步快照（缓存清空前调用；`None` = 本局未采集到）。
///
/// 与 [`assistant_protocol_battle_creatures`] 同源（同一缓存、同一序列化），区别只是不过
/// `#[tauri::command]`/async——pipeline 在写账本事件时需要同步取值。
pub(crate) fn battle_creatures_snapshot_json() -> Option<String> {
    let g = BATTLE_CREATURES_CACHE
        .get_or_init(|| Mutex::new(BattleCreaturesState::default()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    if g.my.is_empty() && g.enemy.is_empty() {
        return None;
    }
    Some(serde_json::to_string(&*g).unwrap_or_else(|_| "{}".to_string()))
}

// ── ADR-295：精灵盒子（账号级全量收藏 + 盒子布局；**不随 0x3bc 清空**） ──
//
// 与对局域缓存（creature / 技能池 / roster）语义不同：精灵盒子是**账号级**数据——
// 换局、掉线重连、甚至完全不打架（只开背包 / 精灵盒子）都应保留。故本缓存在
// `assistant_capture_flush_game_caches` 里**不参与清空**，只由用户显式重置。

static PET_BOX_CACHE: OnceLock<Mutex<protocol_wire::PetBoxAccumulator>> = OnceLock::new();
/// 数据最后一次变化的墙钟（unix 秒）；0 = 尚未采到任何盒子数据。
static PET_BOX_LAST_CHANGE: AtomicU64 = AtomicU64::new(0);

fn pet_box_accumulator() -> &'static Mutex<protocol_wire::PetBoxAccumulator> {
    PET_BOX_CACHE.get_or_init(|| Mutex::new(protocol_wire::PetBoxAccumulator::new()))
}

/// pipeline 写入口：每帧投喂（形状扫描在 core 内完成；未命中不推进时间戳）。
///
/// 不按 `msg_type` 过滤——收藏列表在开背包 / 开盒子 / 换页等不同场景走不同消息号，
/// 形状判据本身就是最强的判别（见 `protocol_wire::pet_box` 模块头）。
pub fn store_pet_box_frame(
    payload: &[u8],
    t_wall_usec: Option<u64>,
    msg_type: Option<u16>,
) -> Option<(usize, usize, usize, Vec<u32>, (u64, u64), usize, bool)> {
    if payload.len() < 64 {
        return None;
    }
    let mut scan = protocol_wire::pet_box::scan_payload(payload);
    // ADR-295 §二·十一：背包编队只随 `0x0102`（结构化路径，与形状扫描并存）。
    if msg_type == Some(protocol_wire::CREATURE_MSG_TYPE) {
        scan.bag = protocol_wire::pet_box::extract_bag_teams(payload);
    }
    // ADR-295 §二·十二：放生确认（`0x01C5` 权威）→ 删除语义；正向收录抑制（僵尸精灵根治）。
    if let Some(released) = protocol_wire::pet_box::extract_released_gids(payload, msg_type) {
        scan.released = released;
        scan.pets.clear();
    }
    if scan.is_empty() {
        return None;
    }
    // 命中计数先取出（apply_scan 会消费 scan）——用于调用方日志/落盘定位。
    let gid_range = scan
        .pets
        .iter()
        .map(|pet| pet.gid)
        .fold(None::<(u64, u64)>, |acc, gid| match acc {
            None => Some((gid, gid)),
            Some((low, high)) => Some((low.min(gid), high.max(gid))),
        })
        .unwrap_or((0, 0));
    let counts = (
        scan.pets.len(),
        scan.boxes.len(),
        scan.profiles.len(),
        scan.debug_pet_fields.clone(),
        gid_range,
        0usize,
        false,
    );
    let changed = {
        let mut accumulator = pet_box_accumulator()
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        accumulator.apply_scan(scan)
    };
    if changed {
        let secs = t_wall_usec
            .map(|micros| micros / 1_000_000)
            .unwrap_or_else(|| chrono::Utc::now().timestamp().max(0) as u64);
        PET_BOX_LAST_CHANGE.store(secs.max(1), Ordering::Relaxed);
    }
    // 累积器当前总只数 + 编队是否已解出（诊断）。
    let (total, has_bag) = {
        let accumulator = pet_box_accumulator()
            .lock()
            .unwrap_or_else(|error| error.into_inner());
        (accumulator.pet_count(), accumulator.bag_ready())
    };
    let mut counts = counts;
    counts.5 = total;
    counts.6 = has_bag;
    Some(counts)
}

/// 当前累积器 → `PetBoxSnapshot v1` JSON（`captured_at` = 数据最后变化时刻，不是读的时刻）。
fn pet_box_snapshot_json() -> String {
    let accumulator = pet_box_accumulator()
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let captured_at = match PET_BOX_LAST_CHANGE.load(Ordering::Relaxed) {
        0 => String::new(),
        secs => chrono::DateTime::from_timestamp(secs as i64, 0)
            .map(|dt| dt.to_rfc3339())
            .unwrap_or_default(),
    };
    accumulator
        .finalize(&protocol_wire::SnapshotMeta {
            captured_at,
            platform: "windows".to_string(),
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            parser_rev: protocol_wire::CRATE_VERSION.to_string(),
        })
        .to_string()
}

/// 当前精灵盒子快照（实时累积器；空 = 本次进程还没采到盒子数据）。
#[tauri::command]
pub async fn assistant_protocol_pet_box() -> Result<String, String> {
    Ok(pet_box_snapshot_json())
}

/// 当前游戏账号档案（协议 `0x0102` `player.profile`）→ `{uid,name}`；未采到 ⇒ `null`。
///
/// 用途（ADR-333 D1「昵称协议唯一源」）：结算落库/身份卡的我方昵称此前只读
/// `assistant_own_identity.json`，而自动/角标写锚点时 `name` 恒为空 ⇒ 对局记录恒显示
/// 「我方队伍」。协议档案本来就带昵称（`PetBoxAccumulator.profile_name`），这里把它
/// 作为只读查询暴露出来，由前端在结算回填时**优先**采用。
///
/// 只回 uid + 昵称（不回 account：最小数据面，account 属敏感标识）。
#[tauri::command]
pub async fn assistant_own_profile() -> Result<Option<serde_json::Value>, String> {
    let accumulator = pet_box_accumulator()
        .lock()
        .unwrap_or_else(|error| error.into_inner());
    let Some(name) = accumulator.profile_name() else {
        return Ok(None);
    };
    Ok(Some(serde_json::json!({
        "uid": accumulator.game_uid(),
        "name": name,
    })))
}

/// 显式清空精灵盒子累积器（不影响对局域缓存）。
#[tauri::command]
pub async fn assistant_pet_box_reset() -> Result<(), String> {
    pet_box_accumulator()
        .lock()
        .unwrap_or_else(|error| error.into_inner())
        .clear();
    PET_BOX_LAST_CHANGE.store(0, Ordering::Relaxed);
    Ok(())
}

fn pet_box_dir() -> PathBuf {
    crate::storage::data_dir().join("pet_box")
}

/// 目录名只取 ASCII 数字：uid 来自协议帧（不可信输入），不得直接拼进路径。
fn pet_box_uid_dir_name(doc: &serde_json::Value) -> String {
    let raw = doc
        .get("game")
        .and_then(|game| game.get("uid"))
        .and_then(|value| value.as_str())
        .unwrap_or("");
    let digits: String = raw
        .chars()
        .filter(char::is_ascii_digit)
        .take(24)
        .collect();
    if digits.is_empty() {
        "unknown".to_string()
    } else {
        digits
    }
}

/// 只保留最近 `keep` 份（文件名 `snapshot-<时间戳>-<哈希8>.json`，字典序即时间序）。
fn prune_pet_box_dir(dir: &Path, keep: usize) {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return;
    };
    let mut files: Vec<PathBuf> = entries
        .filter_map(|entry| entry.ok())
        .map(|entry| entry.path())
        .filter(|path| path.extension().and_then(|ext| ext.to_str()) == Some("json"))
        .collect();
    files.sort();
    if files.len() > keep {
        for path in &files[..files.len() - keep] {
            let _ = std::fs::remove_file(path);
        }
    }
}

/// 落盘当前快照（按游戏账号分目录，最近 3 份滚动）。
///
/// 本地优先：即使没登录 / 不联网，盒子数据也在本机可看；上传是另一条可选链。
#[tauri::command]
pub async fn assistant_pet_box_save() -> Result<String, String> {
    crate::storage::ensure_writable()?;
    let json = pet_box_snapshot_json();
    let doc: serde_json::Value =
        serde_json::from_str(&json).map_err(|error| format!("快照序列化异常: {error}"))?;
    let dir = pet_box_dir().join(pet_box_uid_dir_name(&doc));
    std::fs::create_dir_all(&dir).map_err(|error| format!("创建盒子目录失败: {error}"))?;
    let hash = doc
        .get("content_hash")
        .and_then(|value| value.as_str())
        .unwrap_or("nohash");
    let short: String = hash.chars().take(8).collect();
    let stamp = chrono::Utc::now().format("%Y%m%dT%H%M%S").to_string();
    let path = dir.join(format!("snapshot-{stamp}-{short}.json"));
    {
        let _guard = crate::PERSISTENCE_LOCK
            .lock()
            .map_err(|error| format!("存储锁异常: {error}"))?;
        crate::atomic_write(&path, &json)?;
    }
    prune_pet_box_dir(&dir, 3);
    Ok(path.to_string_lossy().to_string())
}

/// 最近一份已落盘快照（无则 `None`）——重启应用后仍能看到上次采集结果。
#[tauri::command]
pub async fn assistant_pet_box_load() -> Result<Option<String>, String> {
    let root = pet_box_dir();
    let Ok(dirs) = std::fs::read_dir(&root) else {
        return Ok(None);
    };
    let mut newest: Option<(String, PathBuf)> = None;
    for dir in dirs.filter_map(|entry| entry.ok()) {
        let dir_path = dir.path();
        if !dir_path.is_dir() {
            continue;
        }
        let Ok(files) = std::fs::read_dir(&dir_path) else {
            continue;
        };
        for file in files.filter_map(|entry| entry.ok()) {
            let path = file.path();
            let Some(name) = path
                .file_name()
                .and_then(|name| name.to_str())
                .map(str::to_string)
            else {
                continue;
            };
            if !name.starts_with("snapshot-") || !name.ends_with(".json") {
                continue;
            }
            if newest
                .as_ref()
                .map(|(best, _)| name > *best)
                .unwrap_or(true)
            {
                newest = Some((name, path));
            }
        }
    }
    let Some((_, path)) = newest else {
        return Ok(None);
    };
    let text = std::fs::read_to_string(&path)
        .map_err(|error| format!("读取本地快照失败: {error}"))?;
    // 跨会话累积：把落盘快照并回实时累积器，避免「重启后只采到部分页就把完整快照覆盖成更小一份」。
    if let Ok(doc) = serde_json::from_str::<serde_json::Value>(&text) {
        let added = pet_box_accumulator()
            .lock()
            .unwrap_or_else(|error| error.into_inner())
            .merge_saved(&doc);
        if added > 0 {
            log::info!("[pet-box] 并回落盘快照：新增 {added} 条（跨会话累积）");
        }
    }
    Ok(Some(text))
}

// ── ADR-233：逐槽随机位元数据（0x1316 `pet_type`） ──

/// 本局逐槽随机位/属性缓存（`slots_json` 原文；空串 = 本局未观测）。
/// 与 creature 缓存同属「本局簇号」语义：0x3bc 新对局整份清空。
static BATTLE_INIT_SLOTS_CACHE: OnceLock<Mutex<String>> = OnceLock::new();

/// pipeline 写入口（`process_lineup`，每帧覆盖 = 取最新一局事实）。
pub fn store_battle_init_slots(slots: &protocol_wire::battle_init_slots::BattleInitSlots) {
    *BATTLE_INIT_SLOTS_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner()) =
        protocol_wire::battle_init_slots::slots_json(slots);
}

/// 新对局清空（0x3bc 同源；pet_id 每局重排，跨局沿用会把上局随机位挂到本局）。
pub fn clear_battle_init_slots_cache() {
    *BATTLE_INIT_SLOTS_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = String::new();
}

/// 本局逐槽元数据（`{"my":[{slot,petId,confId,baseConfId,name,petType,unitType}],"enemy":[...]}`）。
#[tauri::command]
pub async fn assistant_protocol_battle_init_slots() -> Result<String, String> {
    let g = BATTLE_INIT_SLOTS_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    Ok(g.clone())
}


/// V34：表演事件缓存（0x1324 抽取；`[{"et","skillId",...}]`——技能施放真值）。
static PERFORM_EVENTS_CACHE: OnceLock<Mutex<String>> = OnceLock::new();

/// pipeline 写入口（process_perform）。
///
/// 2026-10-20（F-183 实机「敌方第一个动作丢失 / 两个回合并进一个回合」根因）：
/// 旧实现**整串覆盖**为当帧事件；TS 每 3s 轮询，帧率远高于轮询 ⇒ 两帧之间的事件
/// 被后一帧覆盖丢失（实机 08:40:15 的敌方 7080130 在 08:40:20 已不可见，回合机等不到
/// 对侧行动，把下一回合并进来）。改为**滚动累积**：新帧 merge 进缓存、去重、上限 600 条；
/// `"[]"` = 边界清空（pipeline 仅在无事件/新局边界写空）。
/// 消费端（protocolTruthFeed）已有 seenCastKeys/seenSyncKeys/castReplayLastAt 去重，
/// 缓存重放不会重复上屏。
pub fn store_perform_events_cache(json: String) {
    let slot = PERFORM_EVENTS_CACHE.get_or_init(|| Mutex::new(String::new()));
    let mut cur = slot.lock().unwrap_or_else(|e| e.into_inner());
    let incoming: Vec<serde_json::Value> = serde_json::from_str(&json).unwrap_or_default();
    if incoming.is_empty() {
        // 边界清空（或空帧）——显式 `[]` 才清；空串按无操作。
        if json.trim() == "[]" {
            cur.clone_from(&json);
        }
        return;
    }
    let mut merged: Vec<serde_json::Value> = serde_json::from_str(&cur).unwrap_or_default();
    let mut seen: std::collections::HashSet<String> = merged
        .iter()
        .map(|v| serde_json::to_string(v).unwrap_or_default())
        .collect();
    for v in incoming {
        let key = serde_json::to_string(&v).unwrap_or_default();
        if seen.insert(key) {
            merged.push(v);
        }
    }
    const MAX_EVENTS: usize = 600;
    if merged.len() > MAX_EVENTS {
        merged.drain(0..merged.len() - MAX_EVENTS);
    }
    *cur = serde_json::to_string(&merged).unwrap_or_else(|_| "[]".to_string());
}

/// ★ ADR-423 D1：本局实际伤害账缓存（`damage_ledger::DamageLedger::to_json` 输出）。
///
/// 写入口 = pipeline `process_perform`（仅**有新增行**时刷新）；`""` = 无账/新局清空。
/// 消费方 = `assistant_protocol_damage_ledger`（浮窗技能格「上回合实际」的唯一数据源）。
static DAMAGE_LEDGER_CACHE: OnceLock<Mutex<String>> = OnceLock::new();

/// pipeline 写入口（process_perform / 新局清空）。
pub fn store_damage_ledger_cache(json: String) {
    DAMAGE_LEDGER_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone_from(&json);
}

/// ★ ADR-423 D2：能力矩阵缓存（`protocol_wire::capability::to_json` 输出）。
///
/// 写入口 = 采集读循环（1s 节奏刷新：`elapsed` 会随真实时间推进，须定期重算才不冻结
/// 在「过渡态」）；`""` = 未采/已停。
static CAPABILITY_CACHE: OnceLock<Mutex<String>> = OnceLock::new();

/// 采集线程写入口（能力矩阵快照）。
pub fn store_capability_cache(json: String) {
    CAPABILITY_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone_from(&json);
}

/// V31：共鸣魔法生效记录缓存（f44.f8 抽取；`[{"playerId","entityId","magicId"}]`）。
static MAGIC_USAGE_CACHE: OnceLock<Mutex<String>> = OnceLock::new();
/// pipeline 写入口（process_turn）。
pub fn store_magic_usage_cache(json: String) {
    MAGIC_USAGE_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone_from(&json);
}

/// ADR-198：协议 buff 状态账缓存（JSON；`buff_state::BuffLedger::to_json` 的输出）。
///
/// 协议 = 真值：每只精灵的 buff（层数 / 剩余回合 / 分类 / 隐藏）+ 特性 id/名 + 状态位。
/// 写入侧 = `pipeline::process_packet`（快照与增量应用后整串覆盖——账本本身有界，
/// 每只精灵的 entries ≤ 数十条，无需滚动累积）。
static BUFF_STATE_CACHE: OnceLock<Mutex<String>> = OnceLock::new();

/// pipeline 写入口（process_packet / 新局复位）。
pub fn store_buff_state_cache(json: String) {
    BUFF_STATE_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone_from(&json);
}

/// 协议 buff 状态账（JSON；ADR-198）。空账返回 `{"rev":1,"pets":[]}`。
#[tauri::command]
pub async fn assistant_protocol_buffs() -> Result<String, String> {
    let out = BUFF_STATE_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    Ok(if out.trim().is_empty() {
        "{\"rev\":1,\"pets\":[]}".to_string()
    } else {
        out
    })
}

/// 表演事件（技能施放/伤害/阵亡；0x1324）。
#[tauri::command]
pub async fn assistant_protocol_perform_events() -> Result<String, String> {    Ok(PERFORM_EVENTS_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone())
}

/// 2026-10-20（F-183）：**取走并清空**表演事件缓存（TS 每轮消费一次）。
/// 配合 `store_perform_events_cache` 的滚动累积：两次轮询之间的事件不会因整串覆盖
/// 丢失；消费后清空，旧事件不会在后续轮询中重放（避免跨回合重复行）。
#[tauri::command]
pub async fn assistant_protocol_perform_events_drain() -> Result<String, String> {
    let slot = PERFORM_EVENTS_CACHE.get_or_init(|| Mutex::new(String::new()));
    let mut g = slot.lock().unwrap_or_else(|e| e.into_inner());
    let out = g.clone();
    g.clear();
    Ok(if out.trim().is_empty() { "[]".to_string() } else { out })
}

/// 对局中共鸣魔法生效记录。
#[tauri::command]
pub async fn assistant_protocol_magic_usage() -> Result<String, String> {
    Ok(MAGIC_USAGE_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone())
}

/// ★ ADR-423 D1：本局实际伤害账（`et=4` → 施放级；浮窗技能格「上回合实际」数据源）。
///
/// 空账返回 `{"total":0,"rows":[],"latest":[]}`（不是空串——消费端可直接 JSON.parse）。
#[tauri::command]
pub async fn assistant_protocol_damage_ledger() -> Result<String, String> {
    let out = DAMAGE_LEDGER_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    Ok(if out.trim().is_empty() {
        "{\"total\":0,\"rows\":[],\"latest\":[]}".to_string()
    } else {
        out
    })
}

/// ★ ADR-423 D2：能力矩阵（模式 × 功能可用性 + 单一结论码）。
///
/// 未采/尚未刷新返回 `null`（消费端按「未知」处理，不得当「全部可用」）。
#[tauri::command]
pub async fn assistant_protocol_capability() -> Result<String, String> {
    let out = CAPABILITY_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    Ok(if out.trim().is_empty() { "null".to_string() } else { out })
}

/// 共鸣魔法**动作**缓存（`0x130c` magic_op/magic_op_info；与「携带」「回放观测」严格区分）。
///
/// 用户 2026-11-10 口径：共鸣是一次**独立操作**，动作流里应独立成行（不是某技能的附带）。
/// 写入侧 = `pipeline::process_packet`（每帧覆盖；列表按 (pet, skill) 去重）。
static RESONANCE_OP_CACHE: OnceLock<Mutex<String>> = OnceLock::new();

/// pipeline 写入口（0x130c 解析结果整串覆盖）。
pub fn store_resonance_ops_cache(json: String) {
    RESONANCE_OP_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone_from(&json);
}

/// 本局已观测到的共鸣魔法**动作**（JSON 数组；空 = 本局尚未用过）。
#[tauri::command]
pub async fn assistant_protocol_resonance_ops() -> Result<String, String> {
    Ok(RESONANCE_OP_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone())
}

/// 我方共鸣魔法（skillId/magicId）。
#[tauri::command]
pub async fn assistant_protocol_resonance() -> Result<String, String> {
    Ok(RESONANCE_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone())
}

/// 簇 id → 真实技能池。
#[tauri::command]
pub async fn assistant_protocol_skills() -> Result<String, String> {
    Ok(SKILL_POOLS_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone())
}

/// 首发名单（0x3bc/0x1316；`{"my": "...", "enemy": "...", "epoch": N}`）。
///
/// `epoch`（2026-10-21）：本局纪元，每次 0x3bc 自增。前端轮询发现纪元变化 ⇒ 同源复位
/// （事件漏接自愈）；`my`/`enemy` 的空串 = 本局**如实未知**（大师以下敌方），不再回填上一局。
#[tauri::command]
pub async fn assistant_protocol_seed() -> Result<String, String> {
    let (my, enemy) = SEED_CACHE
        .get_or_init(|| Mutex::new((String::new(), String::new())))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    Ok(serde_json::json!({
        "my": my,
        "enemy": enemy,
        "epoch": seed_epoch(),
        // ADR-468 D1：纪元来源（starter/fallback_1316/turn_regression/none）。
        // TS 仅认 `starter` 为参战正证（ADR-221 D2 修订）。
        "epochSource": seed_epoch_source(),
        // 大师以下开局敌方不可见 ⇒ 前端走「占位 + 逐只揭示」路径（不代历史/先验名单）。
        "enemyHidden": enemy_hidden_at_start(),
    })
    .to_string())
}

/// 本局纪元轻量读面（轮询 tick 用；不携带名单，避免每轮重复传输大 JSON）。
#[tauri::command]
pub async fn assistant_protocol_battle_epoch() -> Result<u64, String> {
    Ok(seed_epoch())
}

/// 最新回合计数缓存（`0x131a`；进程级，**跨窗单一真相源**）。
///
/// 背景（2026-09-24 实机）：浮窗回合头恒「回合 0」——前端 seam 的 `turnHint` 是窗口本地
/// 模块态（其事件监听只在主窗挂载），浮窗馈送读恒空。落 Rust 缓存后任意窗口读到同值
/// （「跨窗判定必须落 Rust 缓存」教训第三次踩中的收敛点）。
static TURN_HINT_CACHE: OnceLock<Mutex<Option<(u32, u64)>>> = OnceLock::new();

/// pipeline 写入口（process_turn，值级去重后调用）。
pub fn store_turn_hint_cache(turn: u32, t_wall_usec: u64) {
    TURN_HINT_CACHE
        .get_or_init(|| Mutex::new(None))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .replace((turn, t_wall_usec));
}

/// V60（F-30 上局残留根治）：新对局信号（0x3bc）⇒ 清回合观测缓存——上一局的 turnHint
/// 不再跨局存活（前端读 `{"turn":null}` 即回退 0，浮窗回合头不再显示上局回合数）。
pub fn clear_turn_hint_cache() {
    *TURN_HINT_CACHE
        .get_or_init(|| Mutex::new(None))
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = None;
}

/// 回合观测读取：`{"turn":N,"tWallUsec":T}`；未观测到 `{"turn":null}`。
#[tauri::command]
pub async fn assistant_protocol_turn_hint() -> Result<String, String> {
    let v = TURN_HINT_CACHE
        .get_or_init(|| Mutex::new(None))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    Ok(match v {
        Some((turn, t)) => serde_json::json!({ "turn": turn, "tWallUsec": t }).to_string(),
        None => serde_json::json!({ "turn": null }).to_string(),
    })
}

// ── ADR-213 · 协议开发者视图：全缓存快照（「解析器理解成什么」的单点读面）──────────

/// 缓存字符串 → 可嵌入返回体的 JSON（空串 = 本局尚未写入 ⇒ `null`，不伪装成空对象）。
fn cache_json_or_null(raw: &str) -> serde_json::Value {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return serde_json::Value::Null;
    }
    serde_json::from_str(trimmed)
        .unwrap_or_else(|_| serde_json::Value::String(trimmed.to_string()))
}

/// 全部协议解析缓存 + 采集状态 + 账本信息一次性快照（协议开发者窗「解析状态」面）。
///
/// 口径：
/// - 逐个复用既有读面命令（**单一实现**，不重写各缓存读取逻辑；L1-016），只在外面套一层
///   命名与 JSON 归一；
/// - `null` = 该缓存本局未被写入（如实未知，不填 `{}`/`[]` 假装空值——L1-019）；
/// - 只读旁路：不触发任何写入 / 清空 / 纪元推进。
#[tauri::command]
pub async fn assistant_protocol_dev_caches() -> Result<String, String> {
    // ADR-323：开发者模式未授权时不暴露任何解析缓存（窗口本不该存在，命令级防线）。
    if !crate::dev_gate::is_allowed() {
        return Err("开发者模式未授权".to_string());
    }
    let roster = assistant_protocol_roster().await.unwrap_or_default();
    let skills = assistant_protocol_skills().await.unwrap_or_default();
    let resonance = assistant_protocol_resonance().await.unwrap_or_default();
    let magic = assistant_protocol_magic_usage().await.unwrap_or_default();
    let perform = assistant_protocol_perform_events().await.unwrap_or_default();
    let action = assistant_protocol_battle_action().await.unwrap_or_default();
    let creatures = assistant_protocol_battle_creatures().await.unwrap_or_default();
    let buffs = assistant_protocol_buffs().await.unwrap_or_default();
    let turn_hint = assistant_protocol_turn_hint().await.unwrap_or_default();
    let seed = assistant_protocol_seed().await.unwrap_or_default();
    let opponent = assistant_opponent_profile().await.unwrap_or_default();
    let timing = assistant_timing_summary().await.unwrap_or_default();
    // 0x0102 六维缓存此前**无任何读面**（只写不读）——开发者视图是它唯一的观测口。
    let creatures_0x0102 = CREATURES_CACHE
        .get_or_init(|| Mutex::new(String::new()))
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let ledger = battle_ledger_info().await.unwrap_or_default();

    let mut caches = serde_json::Map::new();
    for (key, raw) in [
        ("roster", roster),
        ("skillPools", skills),
        ("resonance", resonance),
        ("magicUsage", magic),
        ("performEvents", perform),
        ("battleAction", action),
        ("battleCreatures", creatures),
        ("buffState", buffs),
        ("turnHint", turn_hint),
        ("seed", seed),
        ("opponentProfile", opponent),
        ("timingSummary", timing),
        ("creatures0x0102", creatures_0x0102),
    ] {
        caches.insert(key.to_string(), cache_json_or_null(&raw));
    }
    Ok(serde_json::json!({
        "caches": caches,
        "capture": serde_json::to_value(status_dto()).unwrap_or(serde_json::Value::Null),
        "ledger": cache_json_or_null(&ledger),
        // 纪元与开局敌方可见性（跨窗复位锚；与 assistant_protocol_seed 同源）。
        "epoch": seed_epoch(),
        // ADR-468 D1：纪元来源与 seed 同口径（dev 视图一致，防两窗口径分叉）。
        "epochSource": seed_epoch_source(),
        "enemyHiddenAtStart": enemy_hidden_at_start(),
    })
    .to_string())
}

// ── F-76b · 结算边界游戏缓存清空（2026-10-11 僵尸回灌根修）────────────────────

/// 清空 **feed 独占消费**的游戏缓存（仅结算边界调用）。
///
/// 根因（2026-10-11 用户局 16:49:33 实锤）：结算 reset 清的是 TS 侧去重态
/// （seenCastKeys/observedCasts/actionSeen），Rust 缓存仍持上一局载荷 ⇒ 3s 轮询把旧
/// 缓存当新数据复活——最重的是 perform 施放缓存重放出**幻影动作行**（「我方花衣蝶
/// 使用了【虫群】」，该秒捕获层零新帧）。清 perform/battleAction/turnHint 三个
/// **feed 独占**读面即断根。
///
/// **不清的缓存及其理由**（roster/seed/skill_pools/magic_usage/resonance）：
/// - 手动记录窗（ManualLogApp）局后仍读这五个缓存做自动回填（roster 名单/magic
///   共鸣→/resonance 魔法名/skills 技能表/seed 首发名）——清了断金标准记录链；
/// - 它们的结算后重消费只剩无害日志噪声（名单就绪/池累积行；面板与镜像链已在结算
///   收尾关闭，真值重建无显示面）。
/// 新局 0x3bc 路径禁清（0x3bc 不重发，清了杀掉刚入库的本局名单）；停止路径不清
/// （局中重启助手需接续本局——0x132c 同样不重发；且停止后轮询器已停）。
#[tauri::command]
pub async fn assistant_capture_flush_game_caches() -> Result<String, String> {
    store_perform_events_cache("[]".to_string());
    // ★ ADR-423 D1：实际伤害账是 feed 独占读面（结算后重放会显示上一局伤害）⇒ 同批清空。
    store_damage_ledger_cache(String::new());
    store_battle_action_cache("{}".to_string());
    clear_turn_hint_cache();
    // 批 1（ADR-353）：结算边界同步清决策指令环（防残留指令被下一局误消费）。
    clear_decision_command_ring();
    // 2026-10-21：结算即失效的还有**名单/身份**——旧实现保留 seed/creature「供记录窗局后
    // 回填」，但记录窗已退役（ADR-144），保留反而让「结算 → 下一局 0x3bc」窗口内的点球
    // 用上一局名单播种/上屏（实机「第二局还是上一局」）。此处只清名字，不推进纪元。
    clear_seed_cache();
    clear_battle_creatures_cache();
    log::info!(
        "[protocol-capture] 结算边界：feed 独占缓存已清（perform/battleAction/turnHint/seed/creature——幻影动作行 + 跨局名单根除；roster/pools/magic/resonance 保留供对账）"
    );
    Ok(r#"{"flushed":true}"#.to_string())
}

// ── F-76a · 人工修正持久化（技能名/归属自愈缓存落盘）─────────────────────────

/// 修正表落盘格式（BTreeMap 键序稳定便于 diff；`#[serde(default)]` 向后兼容增字段）。
///
/// ADR-210（2026-10-28）：新增 `skill_evidence`（名字修正的证据面 + tier）与
/// `pending_observations`（未收录施放的候选素材，未生效名）。旧文件缺这两个键 ⇒
/// `#[serde(default)]` 空表起步，读旧写新不会丢既有 `skill_names`/`attributions`。
#[derive(Default, serde::Serialize, serde::Deserialize)]
struct ManualCorrections {
    /// skillId → 正确技能名（F-52 名修正沉淀；跨局+跨重启存活）。
    #[serde(default)]
    skill_names: std::collections::BTreeMap<u32, String>,
    /// skillId → 归属修正（V42g 自愈缓存的落盘面）。
    #[serde(default)]
    attributions: std::collections::BTreeMap<u32, AttributionCorrection>,
    /// skillId → 名字修正的证据与层级（ADR-210 §3.3；tier = evidence | manual）。
    #[serde(default)]
    skill_evidence: std::collections::BTreeMap<u32, SkillNameEvidence>,
    /// 未收录技能施放的候选素材（ADR-210 §3.5；按 id 聚合，**不是生效名**）。
    #[serde(default)]
    pending_observations: std::collections::BTreeMap<u32, Vec<PendingObservation>>,
}

/// 一条技能名修正的证据面（ADR-210）。
#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct SkillNameEvidence {
    /// 人给出的名字（与 skill_names 同值，冗余便于单独读取对账）。
    name: String,
    /// `evidence` = 当刻横幅原文可复核（`skill_name_evidence_match` 命中）；
    /// `manual` = 无证据/证据不匹配（纯手打；不得作为上行聚合候选）。
    tier: String,
    /// 落盘时刻（本地时间串）。
    at: String,
    #[serde(default)]
    evidence: Option<BannerEvidenceRecord>,
}

/// 横幅证据原文（客户端在施放行推入时冻结，随修正上行——ADR-210 §3.2）。
#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
struct BannerEvidenceRecord {
    /// 「使出了」之后的尾段原文（含 OCR 噪声，未做名字猜测）。
    #[serde(default)]
    tail: String,
    /// 整条横幅原文。
    #[serde(default)]
    raw: String,
    /// 观测时刻（ms epoch，客户端时钟；入参键为 camelCase `observedAt`）。
    #[serde(default, rename = "observedAt")]
    observed_at: u64,
}

/// 未收录施放的候选素材（ADR-210 §3.5）。
#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct PendingObservation {
    tail: String,
    raw: String,
    /// 落盘时刻（本地时间串）。
    at: String,
    /// 协议回合号（0 = 未知）。
    #[serde(default)]
    round: u32,
}

/// 每个 id 保留的候选尾段上限 / 全表 id 上限（ADR-210 §3.5 容量闸）。
const PENDING_PER_ID_CAP: usize = 3;
const PENDING_IDS_CAP: usize = 200;
/// 证据原文长度闸（防脏帧把整行日志写进表）。
const EVIDENCE_TAIL_CAP: usize = 32;
const EVIDENCE_RAW_CAP: usize = 120;

#[derive(Clone, serde::Serialize, serde::Deserialize)]
struct AttributionCorrection {
    /// "my" | "enemy"（命令入参校验，非法即拒）。
    side: String,
    #[serde(default)]
    pet: String,
}

static MANUAL_CORRECTIONS: OnceLock<Mutex<ManualCorrections>> = OnceLock::new();

/// 落盘路径：`%LOCALAPPDATA%/com.loyshowdown.desktop/manual_corrections.json`
/// （与日志同基目录；env 缺失回退 temp——桌面端 Windows 目标恒有 LOCALAPPDATA）。
fn corrections_file() -> std::path::PathBuf {
    // ADR-182：跟随存储根（原先硬拼 LOCALAPPDATA，自定义位置后会与主数据分家）。
    crate::storage::local_dir().join("manual_corrections.json")
}

/// 修正表锁（惰性装载：缺文件=首次运行空表；坏文件=空表起步留痕，不覆写直至下次修正）。
fn corrections_lock() -> std::sync::MutexGuard<'static, ManualCorrections> {
    let cell = MANUAL_CORRECTIONS.get_or_init(|| {
        let loaded = match std::fs::read_to_string(corrections_file()) {
            Ok(txt) => match serde_json::from_str::<ManualCorrections>(&txt) {
                Ok(c) => Some(c),
                Err(e) => {
                    log::warn!("[manual-corrections] 修正表损坏（空表起步，下次修正时覆写）：{e}");
                    None
                }
            },
            Err(_) => None, // 首次运行无文件
        };
        Mutex::new(loaded.unwrap_or_default())
    });
    match cell.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

/// 落盘（路径入参化供单测；目录惰性创建）。
fn save_corrections_at(path: &std::path::Path, c: &ManualCorrections) -> Result<(), String> {
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("create_dir: {e}"))?;
    }
    let json = serde_json::to_string_pretty(c).map_err(|e| format!("encode: {e}"))?;
    std::fs::write(path, json).map_err(|e| format!("write: {e}"))
}

/// 消费端读取（invoke `manual_corrections_get`）：全量 JSON
/// `{"skillNames":{"7150151":"风墙"},"attributions":{"7050201":{"side":"my","pet":"…"}}}`。
#[tauri::command]
pub async fn manual_corrections_get() -> Result<String, String> {
    let c = corrections_lock();
    serde_json::to_string(&*c).map_err(|e| e.to_string())
}

/// 技能名修正落盘（invoke `manual_correction_set_skill_name`；TS `correctRoundAction` 沉淀点）。
///
/// ADR-210：`evidence_json` = 该行推入时冻结的横幅原文
/// `{"tail":"…","raw":"…","observedAt":<ms>}`（可空）。tier 由**写侧**用
/// [`skill_name_evidence_match`] 派生——证据可复核（`evidence`）或纯手打（`manual`），
/// 客户端无法自称 evidence（防脏数据把 tier 写高）。
#[tauri::command]
pub async fn manual_correction_set_skill_name(
    skill_id: u32,
    name: String,
    evidence_json: Option<String>,
) -> Result<String, String> {
    let name = name.trim().to_string();
    if skill_id == 0 || name.is_empty() {
        return Err("skillId/name 非法".into());
    }
    let evidence = parse_banner_evidence(evidence_json.as_deref());
    let tier = match &evidence {
        Some(e) if !e.tail.is_empty() && skill_name_evidence_match(&e.tail, &name) => "evidence",
        _ => "manual",
    };
    let stamp = alias_now_stamp();
    let mut c = corrections_lock();
    c.skill_names.insert(skill_id, name.clone());
    c.skill_evidence.insert(
        skill_id,
        SkillNameEvidence {
            name: name.clone(),
            tier: tier.to_string(),
            at: stamp.clone(),
            evidence: evidence.clone(),
        },
    );
    save_corrections_at(&corrections_file(), &c)?;
    drop(c);
    // CORR-RECOG-020（2026-10-12 用户口径「修正回写数据源，774 条随使用收敛」）：
    // 名字修正 = 一条对表定案 ⇒ 回写 skill_id_alias.json（best-effort；失败仅留痕，
    // 不阻断修正生效——运行时收敛由 manual_corrections 装载层兜底）。
    // ADR-210：同时写 provenance（tier/来源/证据尾段），供将来"可推翻"与审计。
    match skill_alias_resolve(skill_id, &name, Some((tier, &stamp, evidence.as_ref()))) {
        Ok(p) => log::info!(
            "[manual-corrections] 技能名修正落盘：#{skill_id} → 「{name}」（tier={tier}，别名表已定案 @ {p}）"
        ),
        Err(e) => log::warn!("[manual-corrections] 技能名修正落盘：#{skill_id} → 「{name}」（tier={tier}，别名表回写跳过：{e}）"),
    }
    Ok(format!(r#"{{"ok":true,"tier":"{tier}"}}"#))
}

/// 解析客户端证据载荷（容错：非法 JSON/缺字段 ⇒ None，不阻断修正）。
fn parse_banner_evidence(raw: Option<&str>) -> Option<BannerEvidenceRecord> {
    let txt = raw?.trim();
    if txt.is_empty() {
        return None;
    }
    let mut rec: BannerEvidenceRecord = serde_json::from_str(txt).ok()?;
    rec.tail = rec.tail.trim().chars().take(EVIDENCE_TAIL_CAP).collect();
    rec.raw = rec.raw.trim().chars().take(EVIDENCE_RAW_CAP).collect();
    if rec.tail.is_empty() && rec.raw.is_empty() {
        return None;
    }
    Some(rec)
}

/// 证据归一 / 字符级编辑距离 / 名字×尾段判定 = **跨端单一真相源**
/// `battle_protocol::banner_evidence`（ADR-211：桌面与 Android 共用同一规则，
/// 禁止两端各写一份——此处只做别名导入，删除本文件内的旧实现）。
use battle_protocol::banner_evidence::skill_name_evidence_match;

/// ADR-210 §3.5：未收录技能施放的候选素材落盘（invoke `manual_correction_note_observation`）。
///
/// 语义：**不是生效名**，只是"当时横幅这么写"的原料留存，用于度量一轮实机产出多少候选
/// 与将来离线挖掘。容量闸：每 id 最多 [`PENDING_PER_ID_CAP`] 条（按尾段去重），全表最多
/// [`PENDING_IDS_CAP`] 个 id（超出淘汰 at 最小的 id）。
#[tauri::command]
pub async fn manual_correction_note_observation(
    skill_id: u32,
    tail: String,
    raw: String,
    round: Option<u32>,
) -> Result<String, String> {
    let tail: String = tail.trim().chars().take(EVIDENCE_TAIL_CAP).collect();
    if skill_id == 0 || tail.is_empty() {
        return Err("skillId/tail 非法".into());
    }
    let raw: String = raw.trim().chars().take(EVIDENCE_RAW_CAP).collect();
    let round = round.unwrap_or(0);
    let mut c = corrections_lock();
    let bucket = c.pending_observations.entry(skill_id).or_default();
    if bucket.iter().any(|o| o.tail == tail) {
        return Ok(r#"{"status":"duplicate"}"#.to_string());
    }
    let stamp = alias_now_stamp();
    bucket.push(PendingObservation { tail, raw, at: stamp, round });
    // 每 id 保留最近 N 条（vec 顺序 = 追加序 ⇒ 淘汰最旧）。
    while bucket.len() > PENDING_PER_ID_CAP {
        bucket.remove(0);
    }
    // 全表 id 上限：淘汰最早观测的 id（按该 id 首条的 at 字典序，时间串可比较）。
    while c.pending_observations.len() > PENDING_IDS_CAP {
        let oldest = c
            .pending_observations
            .iter()
            .min_by_key(|(_, v)| v.first().map(|o| o.at.clone()).unwrap_or_default())
            .map(|(k, _)| *k);
        match oldest {
            Some(k) => {
                c.pending_observations.remove(&k);
            }
            None => break,
        }
    }
    save_corrections_at(&corrections_file(), &c)?;
    Ok(r#"{"status":"recorded"}"#.to_string())
}

/// 别名表定位：仓库内 web 数据表（gitignored 机器本地数据，运行时经 `/data/` fetch）。
/// 从 cwd 向上最多 8 级探测（仓库内运行命中）；找不到 = 安装态/仓库外 ⇒ 跳过回写。
fn alias_table_path() -> Option<PathBuf> {
    let rel: PathBuf = ["desktop", "web", "packages", "desktop-app", "public", "data", "skill_id_alias.json"]
        .iter()
        .collect();
    let mut dir = std::env::current_dir().ok()?;
    for _ in 0..8 {
        let cand = dir.join(&rel);
        if cand.is_file() {
            return Some(cand);
        }
        dir = dir.parent()?.to_path_buf();
    }
    None
}

/// 纯变换（可测）：一条名字修正 = 一条对表定案——
/// ① `unresolved`/`conflicts` 移出（V48 表完整性拦截随之解除）；
/// ② `overrides` 入条（表内 `_policy` 约定：人工认定后移入 overrides——覆盖 pak 并留痕，
///   生成器重建 `aliases = pak ∪ overrides` 时本条自然存活）；
/// ③ `aliases` 物化（运行时加载面读的是 aliases，立即生效无需等再生成）；
/// ④ `stats`/`updated` 收敛。
fn alias_resolve_merge(doc: &mut serde_json::Value, skill_id: u32, name: &str) {
    let key = skill_id.to_string();
    if let Some(o) = doc.get_mut("unresolved").and_then(|v| v.as_object_mut()) {
        o.remove(&key);
    }
    if let Some(o) = doc.get_mut("conflicts").and_then(|v| v.as_object_mut()) {
        o.remove(&key);
    }
    if let Some(o) = doc.get_mut("overrides").and_then(|v| v.as_object_mut()) {
        o.insert(key.clone(), name.into());
    } else if let Some(root) = doc.as_object_mut() {
        root.insert("overrides".into(), serde_json::json!({ key.clone(): name }));
    }
    if let Some(o) = doc.get_mut("aliases").and_then(|v| v.as_object_mut()) {
        o.insert(key.clone(), name.into());
    } else if let Some(root) = doc.as_object_mut() {
        root.insert("aliases".into(), serde_json::json!({ key.clone(): name }));
    }
    let n_unresolved = doc.get("unresolved").and_then(|v| v.as_object()).map(|o| o.len()).unwrap_or(0);
    let n_overrides = doc.get("overrides").and_then(|v| v.as_object()).map(|o| o.len()).unwrap_or(0);
    if let Some(stats) = doc.get_mut("stats").and_then(|v| v.as_object_mut()) {
        stats.insert("unresolved".into(), (n_unresolved as u64).into());
        stats.insert("overrides".into(), (n_overrides as u64).into());
    }
    if let Some(root) = doc.as_object_mut() {
        root.insert("updated".into(), alias_now_stamp().into());
    }
}

/// 别名表 updated 时间戳（无 chrono 依赖的最小 UTC 格式化，与表内既有格式一致）。
fn alias_now_stamp() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs() as i64)
        .unwrap_or(0);
    let days = secs.div_euclid(86_400);
    let tod = secs.rem_euclid(86_400);
    let (h, mi) = ((tod / 3600) as u32, ((tod % 3600) / 60) as u32);
    // Howard Hinnant civil_from_days（1970-01-01 ⇒ z = days + 719468）
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    let y = yoe + era * 400 + if m <= 2 { 1 } else { 0 };
    format!("{y:04}-{m:02}-{d:02} {h:02}:{mi:02}")
}

/// 名字定案回写（读-改-写别名表；返回落盘路径）。
///
/// ADR-210：`prov` = (tier, 时间戳, 证据) —— 追加 `provenance` 面（只增字段，扁平面不变）。
fn skill_alias_resolve(
    skill_id: u32,
    name: &str,
    prov: Option<(&str, &str, Option<&BannerEvidenceRecord>)>,
) -> Result<String, String> {
    let path = alias_table_path().ok_or_else(|| "别名表未定位（仓库外运行，跳过）".to_string())?;
    let txt = std::fs::read_to_string(&path).map_err(|e| format!("读失败: {e}"))?;
    let mut doc: serde_json::Value =
        serde_json::from_str(&txt).map_err(|e| format!("解析失败: {e}"))?;
    alias_resolve_merge(&mut doc, skill_id, name);
    if let Some((tier, at, ev)) = prov {
        let source = if tier == "observed" { "observed" } else { "manual" };
        alias_provenance_merge(&mut doc, skill_id, name, tier, source, at, ev);
    }
    let out = serde_json::to_string_pretty(&doc).map_err(|e| format!("序列化失败: {e}"))?;
    std::fs::write(&path, out).map_err(|e| format!("写失败: {e}"))?;
    Ok(path.display().to_string())
}

/// 别名表 `provenance` 面（ADR-210 §3.4，纯变换可测）：
/// `{id: {name, tier, source, at, tail?, raw?}}`——**并列新键**，不改 `aliases`/`overrides`
/// 结构（三端现有解析零改动）。同名重复修正覆盖更新（最新定案为准）。
fn alias_provenance_merge(
    doc: &mut serde_json::Value,
    skill_id: u32,
    name: &str,
    tier: &str,
    source: &str,
    at: &str,
    evidence: Option<&BannerEvidenceRecord>,
) {
    let key = skill_id.to_string();
    let mut entry = serde_json::json!({
        "name": name,
        "tier": tier,
        "source": source,
        "at": at,
    });
    if let (Some(ev), Some(obj)) = (evidence, entry.as_object_mut()) {
        if !ev.tail.is_empty() {
            obj.insert("tail".into(), ev.tail.clone().into());
        }
        if !ev.raw.is_empty() {
            obj.insert("raw".into(), ev.raw.clone().into());
        }
    }
    let Some(root) = doc.as_object_mut() else { return };
    let prov = root
        .entry("provenance")
        .or_insert_with(|| serde_json::json!({}));
    if !prov.is_object() {
        *prov = serde_json::json!({});
    }
    if let Some(map) = prov.as_object_mut() {
        map.insert(key, entry);
    }
}

/// CORR-RECOG-021（2026-10-12）：**观测定案**（自动挖掘源：横幅×施放/手动记录窗对位）
/// 写别名表——但带写侧闸（与人工修正分离）：
/// - id 未收录/待认定 ⇒ 允许定案（缺口填补）；
/// - id 已有名且**同名** ⇒ 确认（无需写）；
/// - id 已有名且**异名** ⇒ 拒绝（覆盖现表仅限人工修正通道 `manual_correction_set_skill_name`，
///   观测噪声不得推翻既有名——宁缺勿错）。
/// 返回 `{"status":"written|confirmed|skipped-conflict","existing":...}`。
#[tauri::command]
pub async fn skill_alias_observe(skill_id: u32, name: String) -> Result<String, String> {
    let name = name.trim().to_string();
    if skill_id == 0 || name.is_empty() {
        return Err("skillId/name 非法".into());
    }
    let path = alias_table_path().ok_or_else(|| "别名表未定位（仓库外运行，跳过）".to_string())?;
    let txt = std::fs::read_to_string(&path).map_err(|e| format!("读失败: {e}"))?;
    let mut doc: serde_json::Value =
        serde_json::from_str(&txt).map_err(|e| format!("解析失败: {e}"))?;
    let key = skill_id.to_string();
    let existing = doc
        .get("aliases")
        .and_then(|v| v.get(&key))
        .and_then(|v| v.as_str())
        .map(str::to_string)
        .or_else(|| {
            doc.get("overrides")
                .and_then(|v| v.get(&key))
                .and_then(|v| v.as_str())
                .map(str::to_string)
        });
    if let Some(cur) = existing {
        if cur == name {
            return Ok(format!(r#"{{"status":"confirmed","existing":"{cur}"}}"#));
        }
        return Ok(format!(
            r#"{{"status":"skipped-conflict","existing":"{cur}"}}"#
        ));
    }
    alias_resolve_merge(&mut doc, skill_id, &name);
    // ADR-210：观测通道也留 provenance（source=observed，tier=observed，无证据原文——
    // 观测名本身来自在册名匹配，不需要"候选"语义）。
    let stamp = alias_now_stamp();
    alias_provenance_merge(&mut doc, skill_id, &name, "observed", "observed", &stamp, None);
    let out = serde_json::to_string_pretty(&doc).map_err(|e| format!("序列化失败: {e}"))?;
    std::fs::write(&path, out).map_err(|e| format!("写失败: {e}"))?;
    log::info!(
        "[alias-observe] 观测定案：#{skill_id} → 「{name}」（缺口填补，覆盖现表仅限人工通道）"
    );
    Ok(r#"{"status":"written"}"#.to_string())
}

/// 归属修正落盘（invoke `manual_correction_set_attribution`；TS `setManualAttribution`/
/// `correctRoundAction` 侧别/精灵补丁沉淀点）。
#[tauri::command]
pub async fn manual_correction_set_attribution(
    skill_id: u32,
    side: String,
    pet: String,
) -> Result<String, String> {
    if skill_id == 0 || (side != "my" && side != "enemy") {
        return Err("skillId/side 非法".into());
    }
    let mut c = corrections_lock();
    c.attributions
        .insert(skill_id, AttributionCorrection { side, pet: pet.trim().to_string() });
    save_corrections_at(&corrections_file(), &c)?;
    log::info!("[manual-corrections] 归属修正落盘：#{skill_id}");
    Ok(r#"{"ok":true}"#.to_string())
}

/// 当前会话代次。
static CURRENT_GEN: AtomicU64 = AtomicU64::new(0);

/// ADR-451 D4：采集链路最近一次丢帧起点（epoch ms；0 = 未丢）。
/// 读错误分支置位，下一次 open 成功时结算 `[capture-gap] gap_ms` 并清零。
static LAST_CAPTURE_LOST_MS: AtomicU64 = AtomicU64::new(0);

/// epoch 毫秒（丢帧窗口计算用；与日志时间戳同源）。
fn now_ms_u64() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn session_slot() -> &'static Mutex<Option<CaptureSession>> {
    SESSION_SLOT.get_or_init(|| Mutex::new(None))
}

fn status_state() -> &'static Mutex<CaptureStatusState> {
    STATUS_STATE.get_or_init(|| Mutex::new(CaptureStatusState::new()))
}

/// 状态迁移 + 按迁移发事件（未迁移不发 = 节流；发射失败静默——无监听者是合法态）。
fn transition_and_emit(app: &AppHandle, next: CaptureStatus, reason: Option<String>) {
    let payload = {
        let mut st = status_state().lock().unwrap_or_else(|e| e.into_inner());
        if !st.transition_to(next, reason) {
            return;
        }
        st.status_payload()
    };
    let _ = app.emit(EVENT_PROTOCOL_FEED, payload);
}

// ── 起采网卡解析 ─────────────────────────────────────────────────────────

/// 起采网卡解析：`default_iface.json` 优先（文件损坏 ⇒ 显式降级**不回落**，L1-019）；
/// 未设置 / 已保存网卡失效 / 已保存网卡不可用时，按 [`pick_capture_iface`] 自动选择
/// **并写回默认**（ADR-043 §5.4：禁静默选一个就走）。
fn resolve_capture_iface(_app: &AppHandle) -> Result<String, String> {
    // ADR-182：跟随存储根。
    let dir = crate::storage::data_dir();
    // 采集来源模式（ADR-355 批 2）：phone 模式自动选道走 WAN 提示；读失败按 local 并留痕。
    let mode = load_capture_mode(&dir).unwrap_or_else(|e| {
        log::warn!("[protocol-capture] 读取 capture_mode 失败，按 local 选道：{e}");
        CAPTURE_MODE_LOCAL.to_string()
    });
    match load_default_iface(&dir) {
        Ok(Some(name)) => match find_iface(&name) {
            Ok(Some(found)) if is_capturable_iface(&found) => {
                // 已保存通道仍可流量采集，但可能已经「没有 IP」（Wi-Fi 断开 / 网线拔掉 /
                // 换到另一张网卡联网）——此时它仍能开句柄，但永远 0 帧。
                // 只要还有一块带 IP 的可流量采集网卡就自愈；全都没 IP 时保持原选择
                // （Npcap 不填地址 / 纯 IPv6 环境都会走到这里，不能因排序信息缺失改用户选择）。
                if found.has_ipv4 {
                    return Ok(name);
                }
                let list = match list_ifaces() {
                    Ok(list) => list,
                    Err(e) => return Err(e.message().to_string()),
                };
                match list.iter().find(|i| is_capturable_iface(i) && i.has_ipv4) {
                    Some(better) => {
                        let next = better.name.clone();
                        log::warn!(
                            "[protocol-capture] 已保存通道没有可用 IP（{}）：'{name}'，自动切换到有 IP 的可流量采集网卡 '{next}'（{}）（已写回默认）",
                            found.description,
                            better.description
                        );
                        save_default_iface_best_effort(&dir, &next);
                        Ok(next)
                    }
                    None => Ok(name),
                }
            }
            // 2026-10-30 实机：已保存的默认通道可能是虚拟适配器（Wi-Fi Direct /
            // Hyper-V / VPN 隧道）——它「能打开、但永远 0 帧」。这种情况必须自愈，
            // 否则用户重启后照样抓不到，还会误以为是组件没生效。
            Ok(Some(found)) => {
                let next = first_capture_iface_or_err(&mode)?;
                log::warn!(
                    "[protocol-capture] 已保存通道是虚拟/回环适配器（{}）：'{name}'，自动切换到 '{next}'（已写回默认）",
                    found.description
                );
                save_default_iface_best_effort(&dir, &next);
                Ok(next)
            }
            Ok(None) => {
                // V17（2026-09-23 第七局实锤）：适配器变更（Wi-Fi/以太网切换、驱动重装）
                // 会让 GUID 失效——旧回落取枚举首项，实测首项是 Loopback 且 Admin-only
                // 模式无权限 ⇒ 整局颗粒无收。改为：**跳过 loopback / 虚拟适配器选物理网卡**
                // + 自愈写回持久化（下次启动直接命中）。
                let next = first_capture_iface_or_err(&mode)?;
                log::warn!(
                    "[protocol-capture] 已保存默认网卡未在枚举中找到（适配器变更）：'{name}'，自动切换到 '{next}'（已写回默认）"
                );
                save_default_iface_best_effort(&dir, &next);
                Ok(next)
            }
            Err(e) => Err(e.message().to_string()),
        },
        Ok(None) => {
            // 2026-11-03 修（用户反馈「好几个用户都说网卡不对，不是应该自动吗」）：
            // 这里此前回落到**枚举首项**（无任何过滤）——Windows 上 Npcap 常把
            // `WAN Miniport (Network Monitor)` / `Wi-Fi Direct` 排在前面，于是全新安装
            // （还没有 default_iface.json）必然自动选中一块永不承载游戏流量的虚拟网卡，
            // 且不写回默认 ⇒ 每次重启重演。必须与其余分支同源：可流量采集 + 有 IP 优先。
            let next = first_capture_iface_or_err(&mode)?;
            log::warn!(
                "[protocol-capture] 未设置默认网卡，自动选择 '{next}'（物理网卡 / 有 IP 优先，已写回默认）"
            );
            save_default_iface_best_effort(&dir, &next);
            Ok(next)
        }
        Err(e) => Err(e.message().to_string()),
    }
}

/// 写回默认通道：失败只告警，不阻断本局采集（L1-019 不静默，但写盘失败 ≠ 采集失败）。
fn save_default_iface_best_effort(dir: &Path, name: &str) {
    if let Err(e) = save_default_iface(dir, name) {
        log::warn!("[protocol-capture] 网卡选择写回失败（不影响本局采集）：{e}");
    }
}

/// 自动选道入口（排序唯一实现见 [`pick_capture_iface`] / [`pick_capture_iface_with_wan_hint`]）。
///
/// 空枚举 / 全部是回环或虚拟适配器 ⇒ 显式错误（绝不伪造一个通道，L1-019）。
///
/// 模式感知（ADR-355 批 2）：`phone`（热点采集）时优先 WAN GUID 提示（手机流量经
/// ICS/NAT 从 WAN 出口流出）；提示缺失 / 命中虚拟卡回落既有排序。`local` 保持现行行为。
fn first_capture_iface_or_err(mode: &str) -> Result<String, String> {
    let ifaces = list_ifaces().map_err(|e| e.message().to_string())?;
    let picked = if mode == CAPTURE_MODE_PHONE {
        #[cfg(windows)]
        {
            let hint = crate::assistant_hotspot::wan_hint_guid();
            pick_capture_iface_with_wan_hint(&ifaces, hint.as_deref())
        }
        #[cfg(not(windows))]
        {
            pick_capture_iface(&ifaces)
        }
    } else {
        pick_capture_iface(&ifaces)
    };
    picked
        .map(|i| i.name.clone())
        .ok_or_else(|| "检测到的通道全部为本地回环/虚拟适配器（无可用数据通道）".to_string())
}

// ── 采集线程 ─────────────────────────────────────────────────────────────

/// 可中断退避等待（切片轮询 stop）；返回 `true` = 期间收到停采信号。
fn wait_backoff(shared: &SessionShared, total: Duration) -> bool {
    let mut waited = Duration::ZERO;
    while waited < total {
        if shared.stop.load(Ordering::Acquire) {
            return true;
        }
        std::thread::sleep(BACKOFF_SLICE);
        waited += BACKOFF_SLICE;
    }
    shared.stop.load(Ordering::Acquire)
}

/// 周期统计日志（真机 M1 / W-8 核对面；契约无计数字段 ⇒ 不入事件）。
///
/// ADR-264 D2：顺带把 `pcap_stats` 结果写入 [`SessionShared`]——日志仍 60s 一行，
/// 但**共享计数**由读循环按 [`PS_REFRESH_INTERVAL`] 独立刷新，面板/快照读到的不是 60s 旧值。
fn log_session_stats(live: &CaptureBackend, shared: &SessionShared, pipeline: &ProtocolPipeline) {
    let (recv, drop, ifdrop) = live.stats();
    shared.store_ps_stats(recv, drop, ifdrop);
    // ADR-449：worker 模式下 `live.iface()` 是占位 `<worker>`；真实网卡名在 shared.iface
    // （起采选卡时写入）。这里优先读共享值，空串才回落——否则统计日志丢失网卡名（不可判）。
    let iface = {
        let cur = shared
            .iface
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .clone();
        if cur.is_empty() {
            live.iface().to_string()
        } else {
            cur
        }
    };
    log::info!(
        "[protocol-capture] 统计 iface='{iface}' 总帧={} 命中={} 畸形={} ps_recv={recv:?} ps_drop={drop:?} ps_ifdrop={ifdrop:?} | {}",
        shared.total_frames.load(Ordering::Relaxed),
        shared.hit_frames.load(Ordering::Relaxed),
        shared.malformed_frames.load(Ordering::Relaxed),
        pipeline.stats_line(),
    );
    // DBT-PROTO-083 取证：连接普查 + 按流帧分布（回答「哪条连接 / 什么端口 / 各类帧多少」）。
    // 60s 一行，与上面的全局计数互补；非协议端口首次出现疑似协议帧时会即时 warn（见 census_observe）。
    log::info!("[protocol-capture] {}", shared.conn_census_summary(8));
    log::info!("[protocol-capture] {}", shared.flow_census_line());
}

/// capture 状态迁移（单次加锁完成迁移判定 + 降级闸门读取）；返回是否允许数据类事件。
///
/// 与 [`transition_and_emit`] 同语义（未迁移不发 = 节流），只是顺带把闸门值一并带出，
/// 供「先迁状态、再发数据载荷」的 B2-2 批处理路径使用。
fn apply_capture_status(app: &AppHandle, next: CaptureStatus, reason: Option<String>) -> bool {
    let (emit_payload, allows) = {
        let mut st = status_state().lock().unwrap_or_else(|e| e.into_inner());
        let migrated = st.transition_to(next, reason);
        let payload = if migrated { Some(st.status_payload()) } else { None };
        (payload, st.allows_data_events())
    };
    if let Some(payload) = emit_payload {
        let _ = app.emit(EVENT_PROTOCOL_FEED, payload);
    }
    allows
}

/// 刷一批命中段入解析流水线（B2-2）：产出数据类载荷 → 按 pipeline 推导迁移 capture 状态 →
/// 闸门放行才发射（degraded ⇒ 停发数据类事件、仅 status，§B2-3）。
fn flush_batch(
    app: &AppHandle,
    shared: &SessionShared,
    pipeline: &mut ProtocolPipeline,
    batch: &mut Vec<TcpSegment>,
    frames_in_batch: u64,
) {
    // ADR-306 W1：原始帧心跳（含解不出/未命中的帧——「帧在流」与「解出战报」是两件事）。
    channel_health_note_frames(frames_in_batch);
    let payloads = pipeline.ingest(batch);
    batch.clear();
    // DBT-PROTO-083：按流帧类分布同步到共享态（黑匣子 / 60s 日志读取；量级 = 活跃流数）。
    shared.sync_flow_census(pipeline.flow_census());
    // ADR-306 W1：解出的载荷喂给通道健康（对战族心跳 / 对局起止）。
    channel_health_feed_payloads(&payloads);
    let (next, reason) = pipeline.status_suggestion();
    let allows = apply_capture_status(app, next, reason);
    if allows {
        // ADR-084 vision-kick：本批出现关键数据类事件时合并发一条通知（去重、批级粒度——
        // 50ms 攒批窗口内多事件只 kick 一次；reason 取首个命中，前端 kick 动作与 reason
        // 无关只做「立即去看」）。LineupWhitelist 也 kick：白名单后到重推场景同受益。
        let kick_reason = payloads.iter().find_map(|p| match p.kind {
            ProtocolFeedKind::TurnObservation => Some("turn"),
            ProtocolFeedKind::PetFaint => Some("faint"),
            ProtocolFeedKind::StarterLineup => Some("starter"),
            ProtocolFeedKind::BattleSettle => Some("settle"),
            ProtocolFeedKind::LineupWhitelist => Some("whitelist"),
            // ADR-468：fallback_1316 兜底开局同样是「立即去看」级信号（面板边界已开）。
            ProtocolFeedKind::FallbackStarter => Some("fallback_starter"),
            // ADR-225 AD-1：身份判定到达 ⇒ 前端立即刷新模式三态机（观战/参战/未知）。
            ProtocolFeedKind::IdentityVerdict => Some("identity"),
            // ADR-288 §八：野怪卡只读展示，不驱动视觉识别。
            // ADR-390：奉献累计是协议派生展示数据，不驱动视觉识别。
            ProtocolFeedKind::WildEncounter
            | ProtocolFeedKind::Status
            | ProtocolFeedKind::DevotionState => None,
        });
        if let Some(reason) = kick_reason {
            let _ = app.emit(EVENT_VISION_KICK, serde_json::json!({ "reason": reason }));
        }
        for payload in payloads {
            // ADR-081 验收修正：发射失败不再吞——首局「已产出 battle_settle 但前端零到达」
            // 的断点定位依赖此处留痕。
            if let Err(e) = app.emit(EVENT_PROTOCOL_FEED, payload) {
                log::warn!("[protocol-capture] 载荷发射失败：{e}");
            }
        }
    }
}

/// 采集线程主循环：选网卡 → 开句柄 → 读帧攒批 → 解析流水线；错误 / 网卡变更按退避自动重开；
/// 持续失败 ⇒ `degraded`（**不杀线程、不静默**——退避重试本身即「仍在尝试」的可观测态，
/// 用户装 Npcap / 提权 / 插回网卡后自动恢复）。
///
/// B2-2：命中段按 [`BATCH_WINDOW`] 攒批入 [`ProtocolPipeline`]（live 与离线回放共用同一条
/// 流水线，§B2-6）；capture 状态由流水线推导（key 就绪 = running，key_missing /
/// decrypt_fail = degraded 子原因），capture 级故障（开网卡 / 读错误）仍走独立降级路径。
/// 流水线随线程存活（跨网卡重开保持重组与密钥状态）；stop 后新会话拉新线程 = 新流水线
/// （密钥待下次登录握手重采，§B2-4）。
fn capture_thread_main(app: AppHandle, shared: Arc<SessionShared>) {
    let my_gen = shared.gen;
    let mut backoff = REOPEN_BACKOFF_INITIAL;
    let mut pipeline = ProtocolPipeline::new();
    // 2026-10-20 预检：记录「采集启动时游戏是否已在运行」——游戏先登录会让 0x1002 会话密钥
    // 握手落在采集开始之前，之后即使帧命中也无法解密（纯视觉主因之一）。
    {
        let target = app
            .state::<crate::assistant_overlay::AssistantConfig>()
            .target_process();
        let running = matches!(game_client_running(&target), ClientRunState::Running);
        shared.game_running_at_start.store(running, Ordering::Relaxed);
    }
    // battle_ledger/v1：每局持久化账本（契约 docs/设计_战斗账本与分歧台账契约_v1.md）。
    // 采集线程独占 writer；跨线程只读 `ledger::current_info()`。
    // ADR-182：账本跟随存储根；只读降级时不挂 writer（避免在临时位置写出分叉账本）。
    if crate::storage::ensure_writable().is_ok() {
        let dir = crate::storage::data_dir();
        if let Err(e) = std::fs::create_dir_all(&dir) {
            log::warn!("[protocol-capture] 数据目录不可建，账本停写（不影响采集）：{e}");
        } else {
            pipeline.attach_ledger(dir.join("battle_ledger"));
            // ADR-472 D3：验证探针队列与账本同守卫（只读降级不启用，不写出分叉事实）
            crate::verify_probe_queue::init(&dir);
        }
    } else {
        log::warn!("[protocol-capture] 存储位置不可用（只读），账本停写（不影响采集）");
    }
    while !shared.stop.load(Ordering::Acquire) {
        // ① 选网卡（解析失败多为环境类：降级 + 退避重试，用户修复后自动恢复）
        let iface = match resolve_capture_iface(&app) {
            Ok(name) => name,
            Err(reason) => {
                transition_and_emit(&app, CaptureStatus::Degraded, Some(reason));
                if wait_backoff(&shared, backoff) {
                    break;
                }
                backoff = (backoff * 2).min(REOPEN_BACKOFF_MAX);
                continue;
            }
        };
        if let Ok(mut cur) = shared.iface.lock() {
            *cur = iface.clone();
        }
        // ② 开句柄（DLT 不支持 ⇒ 句柄已关，按环境错误降级）
        // ADR-449 D1：默认走 worker 进程（CaptureBackend::Remote），`LOY_CAPTURE_INPROC=1`
        // 才回到进程内 LiveCapture；读循环/过滤/攒批/pipeline 逻辑完全不变。
        let mut live = match CaptureBackend::open(&iface, DEFAULT_SNAPLEN) {
            Ok(live) => {
                backoff = REOPEN_BACKOFF_INITIAL;
                // 状态由流水线推导（首局登录前 = degraded(key_missing)，密钥就绪 = running）
                let (next, reason) = pipeline.status_suggestion();
                apply_capture_status(&app, next, reason);
                log::info!(
                    "[protocol-capture] 已起采 iface='{iface}' dlt={} snaplen={} promisc=1 key_ready={}",
                    dlt_name(live.dlt()),
                    live.snaplen(),
                    pipeline.key_ready()
                );
                shared.started.store(true, Ordering::Release);
                // ADR-306 W1：起采 = 通道健康进入在采态（此前一律 idle，不误报）。
                channel_health_set_started(true);
                // ADR-449 D1：登记 worker pid（stop/退出守护据此 Terminate；进程内模式 = 0）。
                if let Some(pid) = live.worker_pid() {
                    shared.worker_pid.store(pid, Ordering::Release);
                    crate::exit_trace::trace_kv(
                        "capture.worker_started",
                        &[("worker_pid", pid.to_string()), ("iface", iface.clone())],
                    );
                }
                // ADR-451 D4：上一轮丢过帧 ⇒ 结算中断窗口（期间回合帧可能缺失，面板据此降级）。
                let lost = LAST_CAPTURE_LOST_MS.swap(0, Ordering::AcqRel);
                if lost > 0 {
                    let gap_ms = now_ms_u64().saturating_sub(lost);
                    crate::exit_trace::trace_kv(
                        "capture.gap",
                        &[
                            ("gap_ms", gap_ms.to_string()),
                            ("iface", iface.clone()),
                            ("reason", "read_error_reopen".to_string()),
                        ],
                    );
                    log::warn!(
                        "[capture-gap] 采集中断 {gap_ms}ms 后恢复（worker 重开）——期间回合帧可能缺失，面板按缺失降级"
                    );
                }
                live
            }
            Err(e) => {
                transition_and_emit(&app, CaptureStatus::Degraded, Some(e.message().to_string()));
                log::warn!("[protocol-capture] 打开网卡失败，{} 秒后退避重试：{e}", backoff.as_secs());
                if wait_backoff(&shared, backoff) {
                    break;
                }
                backoff = (backoff * 2).min(REOPEN_BACKOFF_MAX);
                continue;
            }
        };
        // F-42：live 句柄登记（stop 侧 breakloop 唤醒用）。守卫声明在 live 之后 ⇒
        // 同作用域逆序 Drop：先清零登记、后 pcap_close——stop 侧永不可能 breakloop 一个
        // 已 close 的句柄（0 值短路）。
        shared.live_handle.store(live.live_handle(), Ordering::Release);
        let _live_guard = LiveHandleGuard {
            shared: Arc::clone(&shared),
        };
        // ③ 读循环：命中段攒批 → 流水线
        let mut last_stats = Instant::now();
        // ADR-264 D2：驱动统计独立节奏（不跟 60s 日志）——必须在 `next_borrowed` 借用 live
        // 之前读（FrameView 存活期间不能再借 live，E0503）。
        let mut last_ps_stats = Instant::now();
        // ★ ADR-423 D2：能力矩阵缓存刷新节奏（1s；`elapsed` 是真实时间事实）。
        let mut last_capability = Instant::now();
        let dlt = live.dlt(); // FrameView 借用 live 期间不得再读字段（E0503），先拷贝本会话不变量
        let mut batch: Vec<TcpSegment> = Vec::new();
        let mut batch_started: Option<Instant> = None;
        // ADR-306 W1：本批读到的原始帧数（批级喂给通道健康，避免每帧抢锁）。
        let mut batch_frames: u64 = 0;
        loop {
            if shared.stop.load(Ordering::Acquire) {
                break;
            }
            // ADR-264 D2：驱动统计刷新（只读 ioctl；放在借用 live 之前）
            if last_ps_stats.elapsed() >= PS_REFRESH_INTERVAL {
                last_ps_stats = Instant::now();
                let (recv, drop, ifdrop) = live.stats();
                shared.store_ps_stats(recv, drop, ifdrop);
            }
            // ★ ADR-423 D2：能力矩阵定期刷新（不依赖帧到达——「一直没帧」本身就是判定事实）。
            if last_capability.elapsed() >= CAPABILITY_REFRESH_INTERVAL {
                last_capability = Instant::now();
                store_capability_cache(pipeline.capability_json(Some(now_usec())));
            }
            // 批窗口到期先刷批（读超时 1s，事件延迟仍受 ~50ms 批窗口约束）
            if batch_started.is_some_and(|started| started.elapsed() >= BATCH_WINDOW) {
                flush_batch(&app, &shared, &mut pipeline, &mut batch, std::mem::take(&mut batch_frames));
                shared.sync_key_ready(pipeline.key_ready());
                batch_started = None;
            }
            match live.next_borrowed() {
                Ok(None) => {
                    // F-42 根治（2026-10-16）：非阻塞模式空转需自旋间隔；阻塞回退态
                    // 由驱动读超时（1s）自然让出，不 sleep——回退行为与根治前一致。
                    if live.nonblocking() {
                        std::thread::sleep(std::time::Duration::from_millis(READ_POLL_MS));
                    }
                    if last_stats.elapsed() >= STATS_LOG_INTERVAL {
                        last_stats = Instant::now();
                        log_session_stats(&live, &shared, &pipeline);
                    }
                }
                Ok(Some(frame)) => {
                    shared.total_frames.fetch_add(1, Ordering::Relaxed);
                    batch_frames += 1;
                    match filter_frame(frame.data, dlt, frame.ts_usec) {
                        FrameFilter::Hit(seg) => {
                            shared.hit_frames.fetch_add(1, Ordering::Relaxed);
                            // DBT-PROTO-083：协议端口段的会话层聚合（帧数 / 字节 / 途中加入）。
                            shared.census_observe(&seg);
                            if batch.is_empty() {
                                batch_started = Some(Instant::now());
                            }
                            batch.push(*seg);
                            if batch.len() >= BATCH_MAX_SEGMENTS {
                                flush_batch(&app, &shared, &mut pipeline, &mut batch, std::mem::take(&mut batch_frames));
                                shared.sync_key_ready(pipeline.key_ready());
                                batch_started = None;
                            }
                        }
                        FrameFilter::OffPort(seg) => {
                            // DBT-PROTO-083：非协议端口只做普查（不投递解析流水线）。
                            shared.census_observe(&seg);
                        }
                        FrameFilter::Miss => {}
                        FrameFilter::Malformed(e) => {
                            shared.malformed_frames.fetch_add(1, Ordering::Relaxed);
                            let mut last = shared
                                .last_malformed
                                .lock()
                                .unwrap_or_else(|e| e.into_inner());
                            if last.as_deref() != Some(e.as_str()) {
                                log::warn!("[protocol-capture] 畸形帧（新样例）：{e}");
                                *last = Some(e);
                            }
                        }
                    }
                }
                Err(e) => {
                    // F-42：stop 期间读中断（breakloop ⇒ rc=-2 PCAP_ERROR_BREAK，或驱动
                    // 在停采边界报错）⇒ 安静收尾退出，不降级、不退避重开。
                    if shared.stop.load(Ordering::Acquire) {
                        flush_batch(&app, &shared, &mut pipeline, &mut batch, std::mem::take(&mut batch_frames));
                        shared.sync_key_ready(pipeline.key_ready());
                        log::info!(
                            "[protocol-capture] 停采后读循环中断（{}）——退出读循环",
                            e.message()
                        );
                        break;
                    }
                    // 读错误前先刷掉已捕获攒批（数据有效），再降级退避重开
                    flush_batch(&app, &shared, &mut pipeline, &mut batch, std::mem::take(&mut batch_frames));
                    shared.sync_key_ready(pipeline.key_ready());
                    transition_and_emit(&app, CaptureStatus::Degraded, Some(e.message().to_string()));
                    // ADR-451 D4：记录丢帧起点（下一次 open 成功结算 gap）+ 带出 worker 退出码。
                    LAST_CAPTURE_LOST_MS.store(now_ms_u64(), Ordering::Release);
                    log::warn!(
                        "[protocol-capture] 读取错误，退避后自动重开：{e}（worker exit_code={:?}）",
                        live.exit_code()
                    );
                    break;
                }
            }
        }
        if shared.stop.load(Ordering::Acquire) {
            break;
        }
        // 读错误路径：句柄已由 live Drop 关闭，退避后重开
        if wait_backoff(&shared, backoff) {
            break;
        }
        backoff = REOPEN_BACKOFF_INITIAL;
    }
    // 收尾：仅当代次仍是自己（未被 stop 后的新会话顶替）才做 Idle 迁移 + 发射
    pipeline.finish_ledger("app_exit");
    if CURRENT_GEN.load(Ordering::Acquire) == my_gen {
        transition_and_emit(&app, CaptureStatus::Idle, None);
    }
    log::info!("[protocol-capture] 采集线程退出（gen={my_gen}）");
}

// ── start / stop / status（命令与 setup 自动起采共用的幂等实现） ─────────

/// start 共享实现。幂等：已有存活会话 ⇒ 直接成功；线程异常终止（panic）⇒ 重新拉起。
/// 开句柄在采集线程内做（open 可能秒级阻塞），本函数只做微秒级簿记。
async fn start_impl(app: AppHandle) -> Result<(), String> {
    spawn_session(app, false)
}

/// V46.4 起采看门狗：spawn 后 30/60/90s 三查 `started` 标志，均未置位 ⇒ 判定 open 挂起，
/// 强制重拉新会话（旧线程含阻塞 open 一并弃置——Arc 泄漏一个阻塞线程可接受，换回采集可用）。
fn spawn_capture_watchdog(app: AppHandle, shared: Arc<SessionShared>) {
    std::thread::Builder::new()
        .name("protocol-capture-sup".to_string())
        .spawn(move || {
            for waited in [30u64, 60, 90] {
                std::thread::sleep(std::time::Duration::from_secs(30));
                if shared.started.load(Ordering::Acquire) || shared.stop.load(Ordering::Acquire) {
                    return; // 正常起采 / 用户停止：看门狗退场
                }
                log::warn!(
                    "[protocol-capture] 起采 {waited}s 未完成（open 疑似挂起）——看门狗待命"
                );
            }
            if shared.started.load(Ordering::Acquire) || shared.stop.load(Ordering::Acquire) {
                return;
            }
            log::warn!(
                "[protocol-capture] 起采 90s 未完成 ⇒ 强制重拉新采集会话（07:53/11:55 两实例静默失明事故的根治）"
            );
            let app2 = app.clone();
            let _ = spawn_session(app2, true);
        })
        .map_err(|e| format!("拉起看门狗失败：{e}"))
        .ok();
}

/// 会话拉起内核（sync；`force=true` 绕过存活检查，供看门狗强制重拉）。
fn spawn_session(app: AppHandle, force: bool) -> Result<(), String> {
    let mut slot = session_slot().lock().unwrap_or_else(|e| e.into_inner());
    let old = slot.take();
    if let Some(sess) = old.as_ref() {
        if !force && !sess.thread.is_finished() {
            *slot = old; // 幂等：句柄进程级，重复 start 不重开
            return Ok(());
        }
        log::warn!("[protocol-capture] 既有采集线程已终止/挂起，重新拉起");
        // F-42：被顶替的旧线程同样发停采 + breakloop（含看门狗判 open 挂起强拉的场景），
        // 助其尽早自清，少一个卡在内核读里的悬挂线程。
        signal_stop(sess);
    }
    let gen = CURRENT_GEN.load(Ordering::Acquire) + 1;
    CURRENT_GEN.store(gen, Ordering::Release);
    let shared = Arc::new(SessionShared::new(gen));
    let thread_shared = Arc::clone(&shared);
    let watch_app = app.clone();
    let thread = std::thread::Builder::new()
        .name("protocol-capture".to_string())
        .spawn(move || capture_thread_main(app, thread_shared))
        .map_err(|e| format!("拉起采集线程失败：{e}"))?;
    spawn_capture_watchdog(watch_app, Arc::clone(&shared));
    *slot = Some(CaptureSession { thread, shared });
    Ok(())
}

/// stop 共享实现：置停采标志 + breakloop 唤醒（F-42）+ 有界等待线程自清。
/// join 放 blocking 池且**不持会话锁**（防阻塞并发 start / status）。
async fn stop_impl() -> Result<(), String> {
    let sess = {
        let mut slot = session_slot().lock().unwrap_or_else(|e| e.into_inner());
        slot.take()
    };
    if let Some(sess) = sess {
        signal_stop(&sess);
        let _ = tauri::async_runtime::spawn_blocking(move || {
            // 宽限 = 读超时 1s×2 + 唤醒余量；超时脱离（线程泄漏但停采命令必返）
            join_with_grace(sess.thread, 3000);
        })
        .await;
    }
    // ADR-306 W1：停采 ⇒ 健康回 idle（不再对「没在采」报警，也不留死横幅）。
    channel_health_set_started(false);
    // ★ ADR-423 D2：停采 ⇒ 能力矩阵回「未知」（陈旧矩阵会让面板误报模式/放行军师门槛）。
    store_capability_cache(String::new());
    Ok(())
}

/// battle_ledger/v1：当前/最近一局账本状态（反馈横幅、导出按钮用）。
///
/// 返回 JSON 字符串（前端 `JSON.parse`）：`{active,ledgerId,battleId,path,seq,rawCount,startedAt}`。
#[tauri::command]
pub async fn battle_ledger_info() -> Result<String, String> {
    serde_json::to_string(&ledger::current_info()).map_err(|e| format!("账本状态序列化失败：{e}"))
}

/// battle_ledger/v1：导出当前/最近一局账本到 `Downloads/LoyShowdown/ledger_exports/<ledgerId>/`。
///
/// 导出内容 = NDJSON + `raw/` + `manifest.json`。采集进行中也可导出（每行已 flush；
/// 最后一行可能截断，校验器会报坏尾行——这是如实状态，不静默修补）。
#[tauri::command]
pub async fn battle_ledger_export(app: AppHandle, ledger_id: Option<String>) -> Result<String, String> {
    let base = app
        .path()
        .download_dir()
        .unwrap_or_else(|_| crate::storage::data_dir());
    let dest = base.join("LoyShowdown").join("ledger_exports");
    ledger::export_current(&dest, ledger_id.as_deref())
}

/// DBT-DATA-043：服务端确认 `include_raw=true` 上传成功后，清理该局本地 raw/。
/// no-raw / 未确认 / 活跃局一律不删；返回摘要（不改变主上传结果）。
fn prune_ledger_raw_after_upload(ledger_id: &str, body: &str, include_raw: bool) -> Option<serde_json::Value> {
    if !include_raw {
        return None;
    }
    let cur = ledger::current_info();
    if cur.active && cur.ledger_id.as_deref() == Some(ledger_id) {
        log::info!("[ledger] DBT-DATA-043 跳过 raw 清理：ledger={ledger_id} 仍为活跃局");
        return Some(serde_json::json!({ "status": "skipped", "reason": "ledger_active" }));
    }
    let resp = serde_json::from_str::<serde_json::Value>(body).unwrap_or_else(|_| {
        serde_json::json!({ "raw": body.chars().take(300).collect::<String>() })
    });
    let root = crate::storage::data_dir().join("battle_ledger");
    match ledger::prune_raw_after_confirmed_upload(&root, ledger_id, &resp) {
        Ok(r) => {
            let files = r.get("removed_files").and_then(|v| v.as_u64()).unwrap_or(0);
            let bytes = r.get("removed_bytes").and_then(|v| v.as_u64()).unwrap_or(0);
            log::info!("[ledger] DBT-DATA-043 上传确认后清理 raw：ledger={ledger_id} files={files} bytes={bytes}");
            Some(serde_json::json!({
                "status": "pruned",
                "removedFiles": files,
                "removedBytes": bytes,
                "receipt": ledger::RAW_UPLOAD_RECEIPT_FILE,
            }))
        }
        Err(e) => {
            log::warn!("[ledger] DBT-DATA-043 raw 清理跳过：ledger={ledger_id} err={e}");
            Some(serde_json::json!({ "status": "error", "error": e }))
        }
    }
}

/// 2026-10-20 Beta 数据管道：导出 zip 并直传服务端 `/ledger-uploads`。
///
/// 默认包 = NDJSON + manifest + vision 截图；raw 协议帧只有 `include_raw=true` 才带
/// （raw 可能含会话令牌，默认不传）。服务端私有卷存储，仅 admin 列表/下载。
#[tauri::command]
pub async fn battle_ledger_upload(
    app: AppHandle,
    ledger_id: Option<String>,
    include_raw: Option<bool>,
    api_base: String,
    access_token: String,
    source: Option<String>,
) -> Result<String, String> {
    use reqwest::multipart::{Form, Part};

    let parsed = reqwest::Url::parse(&api_base).map_err(|e| format!("api_base 非法：{e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("api_base 只允许 http/https".to_string());
    }
    let base = app
        .path()
        .download_dir()
        .unwrap_or_else(|_| crate::storage::data_dir());
    let dest = base.join("LoyShowdown").join("ledger_upload_tmp");
    let zip = ledger::export_zip(&dest, ledger_id.as_deref(), include_raw.unwrap_or(false))?;
    let bytes = std::fs::read(&zip.path).map_err(|e| format!("读 zip 失败：{e}"))?;
    let info = ledger::current_info();
    let source_str = source.unwrap_or_else(|| "manual".to_string());
    let upload_kind = if matches!(source_str.as_str(), "report" | "report_settle" | "anomaly_auto") {
        "feedback"
    } else {
        "base"
    };
    let meta = serde_json::json!({
        "ledger_id": zip.ledger_id,
        "battle_id": zip.battle_id,
        "sha256": zip.sha256,
        "size": zip.size_bytes,
        "include_raw": zip.include_raw,
        "source": source_str,
        "upload_kind": upload_kind,
        "ledger_schema": ledger::LEDGER_SCHEMA,
        "ledger_started_at": info.started_at.clone(),
        "raw_redaction": "token_leaves_only",
        "identity_fields": "preserved",
        "app_version": env!("CARGO_PKG_VERSION"),
        "engine_rev": info.engine_rev,
        "data_rev": info.data_rev,
        "parser_rev": info.parser_rev,
        "files": zip.files,
    });
    let part = Part::bytes(bytes)
        .file_name(format!("{}.zip", zip.ledger_id))
        .mime_str("application/zip")
        .map_err(|e| format!("multipart 构造失败：{e}"))?;
    let form = Form::new()
        .part("archive", part)
        .text("meta", meta.to_string());
    let url = format!("{}/ledger-uploads", api_base.trim_end_matches('/'));
    let client = reqwest::Client::builder()
        .timeout(Duration::from_secs(180))
        .build()
        .map_err(|e| format!("HTTP 客户端失败：{e}"))?;
    let resp = client
        .post(&url)
        .bearer_auth(&access_token)
        .multipart(form)
        .send()
        .await
        .map_err(|e| format!("上传失败：{e}"))?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!("上传失败 HTTP {}：{}", status.as_u16(), body));
    }
    let raw_retention = prune_ledger_raw_after_upload(&zip.ledger_id, &body, zip.include_raw);
    Ok(serde_json::json!({
        "ok": true,
        "status": status.as_u16(),
        "ledgerId": zip.ledger_id,
        "battleId": zip.battle_id,
        "size": zip.size_bytes,
        "sha256": zip.sha256,
        "includeRaw": zip.include_raw,
        "files": zip.files,
        "rawRetention": raw_retention,
        "server": body,
    })
    .to_string())
}

/// 2026-10-18 Beta：结算/结果界面截屏 → 当前账本 `vision/` sidecar。
///
/// 存**全图**不解析：段位/分数识别尚未标定，标定后由 `tools/backfill_vision.py`
/// 按 `ledger_id` 回填。`ledger_id` 由结算时刻抓取并传回，账本已切下一局时拒绝挂载。
#[tauri::command]
pub async fn battle_ledger_capture_vision(
    stage: String,
    screen: String,
    process_name: Option<String>,
    ledger_id: Option<String>,
) -> Result<String, String> {
    let process = process_name.unwrap_or_else(|| "NRC-Win64-Shipping".to_string());
    let cap = tauri::async_runtime::spawn_blocking(move || {
        crate::capture_window_impl(&process, false, "ledger_vision")
    })
    .await
    .map_err(|e| format!("截图任务调度失败：{e}"))??;
    let result = ledger::write_vision_evidence(
        &stage,
        &screen,
        std::path::Path::new(&cap.path),
        cap.width,
        cap.height,
        "settle_auto",
        ledger_id.as_deref(),
    );
    match &result {
        Ok(_) => {
            // 已复制进账本目录；临时帧可删（失败保留供诊断）。
            let _ = std::fs::remove_file(&cap.path);
        }
        Err(e) => log::warn!("[battle-ledger] vision 截图挂载失败：{e}（临时帧保留 {}）", cap.path),
    }
    serde_json::to_string(&result?).map_err(|e| format!("vision 结果序列化失败：{e}"))
}

/// 把已有截图（手动采样/热键产物）挂到当前账本 `vision/` sidecar。
#[tauri::command]
pub async fn battle_ledger_attach_vision(
    path: String,
    stage: String,
    screen: String,
    width: Option<u32>,
    height: Option<u32>,
    ledger_id: Option<String>,
) -> Result<String, String> {
    let result = ledger::write_vision_evidence(
        &stage,
        &screen,
        std::path::Path::new(&path),
        width.unwrap_or(0),
        height.unwrap_or(0),
        "manual_attach",
        ledger_id.as_deref(),
    )?;
    serde_json::to_string(&result).map_err(|e| format!("vision 结果序列化失败：{e}"))
}

/// battle_ledger 视觉证据审计：当前账本截图数/待回填数/最近时间（Beta 验收 + 反馈）。
#[tauri::command]
pub async fn battle_ledger_vision_audit() -> Result<String, String> {
    serde_json::to_string(&ledger::vision_audit()).map_err(|e| format!("vision 审计序列化失败：{e}"))
}

/// 命令返回面：capture 健康度（与 `status` 事件载荷同义的去事件化形态）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaptureStatusDto {
    pub status: CaptureStatus,
    pub degraded_reason: Option<String>,
}

fn status_dto() -> CaptureStatusDto {
    let st = status_state().lock().unwrap_or_else(|e| e.into_inner());
    CaptureStatusDto {
        status: st.current(),
        degraded_reason: st.degraded_reason().map(str::to_string),
    }
}

/// 起采（幂等；句柄生命周期 = 进程级，重复调用不重开）。
#[tauri::command]
pub async fn assistant_protocol_capture_start(app: AppHandle) -> Result<CaptureStatusDto, String> {
    start_impl(app).await?;
    Ok(status_dto())
}

/// 停采（幂等；无会话时直接成功）。
#[tauri::command]
pub async fn assistant_protocol_capture_stop() -> Result<CaptureStatusDto, String> {
    stop_impl().await?;
    Ok(status_dto())
}

/// 读当前 capture 健康度。
#[tauri::command]
pub async fn assistant_protocol_capture_status() -> Result<CaptureStatusDto, String> {
    Ok(status_dto())
}

/// 轻量采集健康度（FB-56/57 面板诚实降级判定用，2026-11-03）。
///
/// 只读原子计数与状态快照，**无能力探测 / 网卡打开副作用**（区别于
/// `assistant_protocol_preflight`，后者含真实打开物理网卡的探测，不可周期轮询）。
/// `totalFrames == 0` 且游戏对局中 = 适配器零包（绑错网卡 / 驱动死，FB-56 实锤
/// ps_recv=0 持续 8h）——前端据此把「对账：无差异」替换为通道未建立提示
/// （两边全空的平凡真不是「一切正常」，L1-019 诚实降级）。
#[tauri::command]
pub async fn assistant_protocol_capture_stats(app: AppHandle) -> Result<String, String> {
    let dto = status_dto();
    let (started, total_frames, hit_frames, key_ready, iface, ps) = match session_shared() {
        Some(shared) => (
            shared.started.load(Ordering::Relaxed),
            shared.total_frames.load(Ordering::Relaxed),
            shared.hit_frames.load(Ordering::Relaxed),
            shared.key_ready.load(Ordering::Relaxed),
            shared.iface.lock().map(|s| s.clone()).unwrap_or_default(),
            shared.ps_stats(),
        ),
        None => (false, 0u64, 0u64, false, String::new(), (None, None, None)),
    };
    let target = app
        .state::<crate::assistant_overlay::AssistantConfig>()
        .target_process();
    let game_running = matches!(game_client_running(&target), ClientRunState::Running);
    // ADR-264 D2：psRecv/psDrop/psIfdrop 为 null = 驱动未知（不伪造 0）；psDrop>0 时
    // 面板把「对账：无差异」标注为「N 帧丢包内无差异」（平凡真不许冒充干净）。
    serde_json::to_string(&serde_json::json!({
        "status": dto.status,
        "degradedReason": dto.degraded_reason,
        "started": started,
        "totalFrames": total_frames,
        "hitFrames": hit_frames,
        "keyReady": key_ready,
        "gameRunning": game_running,
        "iface": iface,
        "psRecv": ps.0,
        "psDrop": ps.1,
        "psIfdrop": ps.2,
        // **ADR-306 W1**：通道健康三态（唯一实现 `protocol_wire::capture_health`）。
        // 与上面的原始计数互补：计数回答「收到多少」，本字段回答「该不该相信面板」。
        "channelHealth": serde_json::from_str::<serde_json::Value>(&channel_health_snapshot_json())
            .unwrap_or(serde_json::Value::Null),
    }))
    .map_err(|e| format!("采集健康度序列化失败：{e}"))
}

/// ADR-264 D2：采集健康度（快照头 `captureHealth` 的数据源，宿主层组装）。
///
/// 只含**进程内可即时读到**的计数（无 `AppHandle`、无网卡探测）：`ps_*` 为驱动统计
/// （-1/None = 未知）、`totalFrames`/`hitFrames` 为流水线计数、`started`/`keyReady` 为状态位。
/// 消费方：`battle_truth_state::snapshot_json` 把它并进 BattleTruth 快照（黑匣子与面板同源），
/// 以及 `assistant_protocol_capture_stats` 命令（前端轮询）。
pub(crate) fn capture_health_json() -> serde_json::Value {
    let Some(shared) = session_shared() else {
        return serde_json::json!({
            "psRecv": null,
            "psDrop": null,
            "psIfdrop": null,
            "totalFrames": 0u64,
            "hitFrames": 0u64,
            "started": false,
            "keyReady": false,
            "hadKey": false,
            "iface": "",
            // DBT-PROTO-083：无会话 = 无普查（不伪造空结果冒充「已观测且零连接」）。
            "connCensus": serde_json::Value::Null,
            "flowCensus": serde_json::Value::Array(Vec::new()),
        });
    };
    let ps = shared.ps_stats();
    serde_json::json!({
        "psRecv": ps.0,
        "psDrop": ps.1,
        "psIfdrop": ps.2,
        "totalFrames": shared.total_frames.load(Ordering::Relaxed),
        "hitFrames": shared.hit_frames.load(Ordering::Relaxed),
        "started": shared.started.load(Ordering::Relaxed),
        "keyReady": shared.key_ready.load(Ordering::Relaxed),
        "hadKey": shared.had_key.load(Ordering::Relaxed),
        "iface": shared.iface.lock().map(|s| s.clone()).unwrap_or_default(),
        // DBT-PROTO-083：连接普查（全 TCP 会话 + 非协议端口疑似协议帧）+ 按流帧类分布。
        // 黑匣子 / 诊断页与 60s 日志同源（同一份观测，不另算一份）。
        "connCensus": shared.conn_census_json(12),
        "flowCensus": shared.flow_census_json(),
    })
}

fn session_shared() -> Option<Arc<SessionShared>> {
    session_slot()
        .lock()
        .ok()
        .and_then(|g| g.as_ref().map(|s| Arc::clone(&s.shared)))
}

// ══════════════════════════════════════════════
//  ADR-306 W1：通道健康（唯一实现在 `protocol_wire::capture_health`）
// ══════════════════════════════════════════════
//
// 平台侧只做两件事：**喂事实**（帧数 / 解出的消息号 / 对局场景提示）与**渲染状态**。
// 判定逻辑与 Android FFI 是同一份 Rust 实现（L1-016）——旧版这里另有一份 TS 判定
// （`assistantCaptureHealth.ts` 的 totalFrames==0 分支），已降级为渲染层。

static CHANNEL_HEALTH: OnceLock<Mutex<protocol_wire::capture_health::CaptureHealth>> =
    OnceLock::new();

fn channel_health() -> &'static Mutex<protocol_wire::capture_health::CaptureHealth> {
    CHANNEL_HEALTH.get_or_init(|| Mutex::new(protocol_wire::capture_health::CaptureHealth::new()))
}

fn health_now_usec() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_micros() as u64)
        .unwrap_or(0)
}

/// 采集线程起停（停采 = 健康不适用，回 idle）。
pub(crate) fn channel_health_set_started(started: bool) {
    let mut h = channel_health().lock().unwrap_or_else(|e| e.into_inner());
    h.set_started(started, health_now_usec());
}

/// 本批读到的原始帧数（含解不出的帧）。
fn channel_health_note_frames(count: u64) {
    if count == 0 {
        return;
    }
    let mut h = channel_health().lock().unwrap_or_else(|e| e.into_inner());
    h.on_wire_frames(count, health_now_usec());
}

/// 解出的一条对战族消息（`ProtocolFeedKind → msg_type` 由下方 `feed_kind` 单点映射）。
fn channel_health_note_message(msg_type: u16) {
    let mut h = channel_health().lock().unwrap_or_else(|e| e.into_inner());
    h.on_protocol_message(msg_type, health_now_usec());
}

/// 协议确认对局起止（首发名单 / 回合 → 对局中；结算 → 结束）。
fn channel_health_set_battle_active(active: bool) {
    let mut h = channel_health().lock().unwrap_or_else(|e| e.into_inner());
    let now = health_now_usec();
    if active {
        h.set_battle_active(true);
    } else {
        h.on_battle_boundary(now);
    }
}

/// 本批载荷 → 健康喂送（`ProtocolFeedKind` 与协议消息号的唯一映射点）。
fn channel_health_feed_payloads(payloads: &[ProtocolFeedPayload]) {
    for p in payloads {
        let msg_type = match p.kind {
            ProtocolFeedKind::LineupWhitelist => protocol_wire::LINEUP_MSG_TYPE,
            // ADR-468：fallback_1316 源消息即 0x1316（心跳口径与 LineupWhitelist 同源）。
            ProtocolFeedKind::FallbackStarter => protocol_wire::LINEUP_MSG_TYPE,
            ProtocolFeedKind::TurnObservation => protocol_wire::TURN_MSG_TYPE,
            ProtocolFeedKind::StarterLineup => protocol_wire::STARTER_MSG_TYPE,
            ProtocolFeedKind::PetFaint => protocol_wire::PERFORM_MSG_TYPE,
            // ADR-390：奉献累计同源 0x1324（证明该协议消息在流，供通道健康心跳）。
            ProtocolFeedKind::DevotionState => protocol_wire::PERFORM_MSG_TYPE,
            ProtocolFeedKind::BattleSettle => protocol_wire::ROSTER_MSG_TYPE,
            // 身份裁决/野怪卡是派生载荷（可能来自非对战帧），不计心跳也不判漂移。
            ProtocolFeedKind::IdentityVerdict | ProtocolFeedKind::WildEncounter => continue,
            ProtocolFeedKind::Status => continue,
        };
        channel_health_note_message(msg_type);
        match p.kind {
            // ADR-468：fallback_1316 = 战斗边界（场景提示输入，非真值——与 starter 同位）。
            ProtocolFeedKind::StarterLineup | ProtocolFeedKind::FallbackStarter | ProtocolFeedKind::TurnObservation => {
                channel_health_set_battle_active(true)
            }
            ProtocolFeedKind::BattleSettle => channel_health_set_battle_active(false),
            _ => {}
        }
    }
}

/// 通道健康快照（`assistant_protocol_capture_stats` 的 `channelHealth` 字段）。
pub(crate) fn channel_health_snapshot_json() -> String {
    let mut h = channel_health().lock().unwrap_or_else(|e| e.into_inner());
    h.snapshot_json(health_now_usec())
}

/// **对局场景提示**（平台信号：视觉战斗帧 / 进程前台；ADR-306 W1 输入，**不是真值**）。
#[tauri::command]
pub async fn assistant_capture_scene(scene_battle: bool) -> Result<(), String> {
    let mut h = channel_health().lock().unwrap_or_else(|e| e.into_inner());
    let now = health_now_usec();
    if scene_battle {
        h.on_scene_battle(now);
    } else {
        h.clear_scene(now);
    }
    Ok(())
}

fn is_loopback_iface(i: &Iface) -> bool {
    let d = i.description.to_lowercase();
    i.name.contains("Loopback")
        || i.name.contains("loopback")
        || d.contains("loopback")
        || d.contains("環回")
        || d.contains("环回")
}

/// 虚拟/隧道适配器：**不会承载游戏流量**，选中它们必然「连上了但 0 条」。
///
/// 2026-10-30 实机事故：用户装好组件、已提权、顺序也对，但数据通道落在
/// `Microsoft Wi-Fi Direct Virtual Adapter` 上 ⇒ 累计 0 条、抓不到 0x1002 登录握手。
/// 旧判定只排除 loopback，虚拟适配器全部被当成"物理网卡"，这是缺陷。
///
/// 判定用描述关键词（`pcap_if.flags` 在 Npcap 下恒不填充，见模块头注释）。
fn is_virtual_iface(i: &Iface) -> bool {
    let d = i.description.to_lowercase();
    if is_loopback_iface(i) {
        return true;
    }
    // 常见虚拟/隧道适配器：Wi-Fi Direct、Hosted Network、TAP/Wintun、Hyper-V、
    // VMware/VirtualBox 宿主网络、Tailscale/ZeroTier、WAN Miniport（PPPoE/拨号栈，
    // 本机实测会被枚举出来但从不承载游戏流量）等。
    const VIRTUAL_MARKERS: [&str; 18] = [
        "wi-fi direct",
        "wifi direct",
        "hosted network",
        "virtual adapter",
        "virtual ethernet",
        "virtual wifi",
        "tap-windows",
        "wintun",
        "hyper-v",
        "vmware",
        "virtualbox",
        "tailscale",
        "wan miniport",
        "bluetooth",
        "zerotier",
        "loopback",
        "npcap",
        "bluetooth",
    ];
    VIRTUAL_MARKERS.iter().any(|m| d.contains(m))
        || i.name.to_lowercase().contains("npcap")
        || i.name.to_lowercase().contains("loopback")
}

/// 可作为游戏流量通道的候选（排除 loopback 与虚拟/隧道适配器）。
fn is_capturable_iface(i: &Iface) -> bool {
    !is_virtual_iface(i)
}

/// 自动选道排序（**唯一实现**：起采回落 / 保存通道自愈 / 预检建议共用）。
///
/// 优先级：可流量采集且有可用 IPv4 → 可流量采集（按枚举顺序）→ `None`。
///
/// 2026-11-03 用户反馈「好几个用户都说网卡不对、不是应该自动吗」的根因：
/// 没有保存默认网卡时（全新安装 / 换过存储根）此前走「枚举首项」——Windows 枚举
/// 常把 `WAN Miniport (Network Monitor)` / `Wi-Fi Direct` 排在最前，于是自动选中一块
/// 永远不承载游戏流量的虚拟网卡，且不写回 ⇒ 每次重启重演。
fn pick_capture_iface(ifaces: &[Iface]) -> Option<&Iface> {
    ifaces
        .iter()
        .find(|i| is_capturable_iface(i) && i.has_ipv4)
        .or_else(|| ifaces.iter().find(|i| is_capturable_iface(i)))
}

/// 按适配器 GUID 找 wpcap 设备（设备名形如 `\Device\NPF_{GUID}`；忽略大小写与花括号）。
///
/// 纯函数。用途：热点采集模式把「默认路由出口网卡」（IP Helper 的 GUID）映射回
/// 可喂 `save_default_iface` 的 wpcap 设备名（规划 §5.1）。
pub fn find_iface_by_guid<'a>(ifaces: &'a [Iface], guid: &str) -> Option<&'a Iface> {
    let want: String = guid
        .chars()
        .filter(|c| c.is_ascii_hexdigit())
        .flat_map(|c| c.to_lowercase())
        .collect();
    if want.is_empty() {
        return None;
    }
    ifaces.iter().find(|i| {
        let have: String = i
            .name
            .chars()
            .filter(|c| c.is_ascii_hexdigit())
            .flat_map(|c| c.to_lowercase())
            .collect();
        have.contains(&want)
    })
}

/// 热点采集模式选道（规划 §5.1「WAN GUID 提示」）。
///
/// 实现效果：`wan_guid` 命中**可流量采集**网卡 ⇒ 直接选它（手机流量经它 NAT 出去）；
/// 提示缺失 / 命中虚拟卡 / 对不上 ⇒ 回落 [`pick_capture_iface`]（既有唯一排序实现，
/// 不另起一套启发式）。批 2 起由采集接线消费；本机模式不走提示（保持现行行为，登记
/// 见 RM 条目「未做」）。
pub fn pick_capture_iface_with_wan_hint<'a>(
    ifaces: &'a [Iface],
    wan_guid: Option<&str>,
) -> Option<&'a Iface> {
    if let Some(g) = wan_guid {
        if let Some(i) = find_iface_by_guid(ifaces, g) {
            if is_capturable_iface(i) {
                return Some(i);
            }
        }
    }
    pick_capture_iface(ifaces)
}

// ══════════════════════════════════════════════════════════════════════════
// 数据组件能力判定（2026-10-29 实机事故后收敛）
// ══════════════════════════════════════════════════════════════════════════

/// 数据组件能力分层。
///
/// 旧判定 `wpcap().is_ok()` 只看 `wpcap.dll` 能否加载：驱动服务被删、只剩回环设备时
/// 仍然为 true（假绿），把用户引向「权限 / 登录顺序」。2026-10-28 本机事故即此形态
/// （服务缺失 + 只枚举到 `\Device\NPF_Loopback` + 安装器 `0x800700b7`）。
///
/// 新判定按**可用能力**分层，而不是按机制标志位：
/// DLL 可加载 → `npcap` 服务 RUNNING → 能枚举到非回环网卡 → 能真正打开句柄。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum NpcapCapability {
    /// 四项全过：采集链路可用。
    Ok,
    /// DLL 在但链路不完整（服务未运行 / 无物理网卡 / 打不开）——可原地修复。
    Repair,
    /// DLL 都不可加载（未安装或装坏）——需安装。
    Missing,
}

struct CapabilityReport {
    level: NpcapCapability,
    /// 面向用户的一句话原因（能力缺失时直接展示，不列机制清单）。
    detail: String,
    driver_service: bool,
    physical_ifaces: usize,
}

/// `sc query npcap` 是否 RUNNING（服务缺失 / 已停止 / 拒绝访问一律 false）。
///
/// 用 `sc.exe` 而非新增 `windows` crate feature：查询频率低（预检/启动各一次），
/// 且本地化输出里的状态词 `RUNNING` 是英文，判定稳定。
fn npcap_service_running() -> bool {
    let mut cmd = std::process::Command::new("sc.exe");
    cmd.args(["query", "npcap"]);
    // GUI 子系统下直接 spawn 控制台程序会弹一个黑框（用户可见的「奇怪窗口」闪几次）；
    // CREATE_NO_WINDOW 让子进程无控制台，调用方完全无感。
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x0800_0000);
    }
    let Ok(out) = cmd.output() else {
        return false;
    };
    out.status.success() && String::from_utf8_lossy(&out.stdout).contains("RUNNING")
}

/// 非回环网卡数量（Npcap 可见 = 可流量采集）。
fn physical_iface_count() -> usize {
    match list_ifaces() {
        Ok(list) => list.iter().filter(|i| is_capturable_iface(i)).count(),
        Err(_) => 0,
    }
}

/// 能力判定（顺序即诊断顺序；任一层不通过即停在该层，detail 说明原因）。
fn npcap_capability() -> CapabilityReport {
    if wpcap().is_err() {
        return CapabilityReport {
            level: NpcapCapability::Missing,
            detail: "数据组件未安装或无法加载（wpcap.dll 不可用）".to_string(),
            driver_service: false,
            physical_ifaces: 0,
        };
    }
    let driver_service = npcap_service_running();
    let physical_ifaces = physical_iface_count();
    if !driver_service {
        return CapabilityReport {
            level: NpcapCapability::Repair,
            detail: "数据组件驱动服务未运行（安装不完整，请点「修复数据组件」）".to_string(),
            driver_service,
            physical_ifaces,
        };
    }
    if physical_ifaces == 0 {
        return CapabilityReport {
            level: NpcapCapability::Repair,
            detail: "数据组件已加载，但找不到任何物理网卡（安装不完整；刚装完可先重启）".to_string(),
            driver_service,
            physical_ifaces,
        };
    }
    // 最后一步做真实打开探测：AdminOnly=1 / 驱动挂死 / 权限被拒都会在这里暴露，
    // 而不是等用户进对局才发现。采集已在跑时跳过（句柄已证明可打开，且避免重复开）。
    let capture_active = session_shared()
        .map(|s| s.started.load(Ordering::Acquire))
        .unwrap_or(false);
    if !capture_active {
        let first_physical = list_ifaces()
            .ok()
            .and_then(|list| list.into_iter().find(|i| is_capturable_iface(i)).map(|i| i.name));
        if let Some(name) = first_physical {
            if let Err(e) = LiveCapture::open(&name, DEFAULT_SNAPLEN) {
                return CapabilityReport {
                    level: NpcapCapability::Repair,
                    detail: format!("物理网卡可见但无法打开：{}", e.message()),
                    driver_service,
                    physical_ifaces,
                };
            }
        }
    }
    CapabilityReport {
        level: NpcapCapability::Ok,
        detail: "数据组件正常".to_string(),
        driver_service,
        physical_ifaces,
    }
}

/// 读回上次安装/修复的结果（脚本写 `npcap_repair_result.json`）。
///
/// 为什么需要：安装器是 GUI（公开版无静默），退出码只有脚本能拿到；不落盘的话，
/// 用户取消安装 / 安装器失败在界面上与「什么都没发生」无法区分。结果文件由脚本
/// 以 `-ResultPath` 指定，落在应用数据目录（随存储根迁移，ADR-182）。
fn last_repair_result() -> Option<serde_json::Value> {
    let path = crate::storage::data_dir().join("npcap_repair_result.json");
    let text = std::fs::read_to_string(path).ok()?;
    serde_json::from_str(&text).ok()
}

/// 待重启队列里是否存在「删除 npcap 驱动」的条目（失败安装的回滚残留）。
///
/// 2026-10-29 实机发现：失败的安装器会把
/// `*1!\??\C:\Windows\System32\drivers\npcap.sys` 写进 PendingFileRenameOperations。
/// 若此时机器已是健康安装，**下一次重启会把驱动删掉**，用户会误以为“又坏了”。
/// 预检把该状态显式暴露；修复脚本在验证健康后清除这些陈旧条目。
fn npcap_pending_delete() -> bool {
    use winreg::enums::{HKEY_LOCAL_MACHINE, KEY_READ};
    use winreg::RegKey;
    let hklm = RegKey::predef(HKEY_LOCAL_MACHINE);
    let Ok(key) = hklm.open_subkey_with_flags(
        r"SYSTEM\CurrentControlSet\Control\Session Manager",
        KEY_READ,
    ) else {
        return false;
    };
    let Ok(ops): Result<Vec<String>, _> = key.get_value("PendingFileRenameOperations") else {
        return false;
    };
    // PendingFileRenameOperations 是「源, 目标」成对的列表；删除操作的目串为空。
    let mut i = 0;
    while i < ops.len() {
        let src = ops[i].to_ascii_lowercase();
        let dst = ops.get(i + 1).map(|s| s.as_str()).unwrap_or("");
        let is_npcap = src.contains("npcap") || src.contains("npf.sys");
        let is_delete = src.starts_with("*1!") || dst.is_empty();
        if is_npcap && is_delete {
            return true;
        }
        i += 2;
    }
    false
}

/// 采集线程已起、只是还没等到游戏登录握手（`key_missing`）。
///
/// 2026-10-31 用户口径：数据组件与可流量采集网卡都正常时，用户不该看到
/// 「尚未捕获会话密钥（0x1002）」——那是**开启游戏前**的预期状态，不是环境故障。
/// 本判定只供预检/引导把该状态呈现为「已就绪，开启游戏后自动接入」，
/// 不改变采集状态机本身（`degraded` 仍按原语义停发数据类事件）。
fn is_awaiting_login(
    key_ready: bool,
    had_key: bool,
    status: CaptureStatus,
    reason: Option<&str>,
) -> bool {
    // `had_key` 必须为假：曾采到钥后又没有 = 中途丢钥（故障），不是「还没开游戏」。
    !key_ready
        && !had_key
        && status == CaptureStatus::Degraded
        && reason == Some(pipeline::KEY_MISSING_REASON)
}

/// 2026-10-20 预检：把「数据组件能力 / 采集状态 / 网卡 / 会话密钥 / 登录顺序」一次返回，
/// 供首页「悬浮战斗助手」入口弹窗使用（用户口径：入口先做环境检查，不要等纯视觉才发现）。
///
/// 2026-10-29：`capability` 取代「DLL 能加载 = 已安装」；`elevated` 仅作诊断信息保留，
/// **不再作为就绪条件**（Npcap 装成 `AdminOnly=0` 时运行时不需要管理员）。
///
/// 2026-10-31：新增 `awaitingLogin`——把「已起采、等游戏登录」从故障里摘出来，
/// 前端据此判定**环境就绪**（组件 + 网卡 + 读取线程），登录会话单独作为开启游戏后的自动项。
fn preflight_json(app: &AppHandle) -> Result<String, String> {
    let npcap_installed = cfg!(target_os = "windows") && wpcap().is_ok();
    #[cfg(target_os = "windows")]
    let elevated = unsafe { windows::Win32::UI::Shell::IsUserAnAdmin().as_bool() };
    #[cfg(not(target_os = "windows"))]
    let elevated = false;
    // 能力判定取代 DLL 假绿（2026-10-29）；失败时会尝试打开一块物理网卡，故放在预检
    // 的阻塞线程里（命令侧 spawn_blocking），不占 UI 线程。
    let capability = npcap_capability();

    let enumerated = list_ifaces().unwrap_or_default();
    // 2026-11-03：给出「自动会选哪块」，供前端在通道不可用时一键切换
    //（与起采回落同源，避免 UI 自己再写一套启发式）。
    let suggested_iface = pick_capture_iface(&enumerated)
        .map(|i| i.name.clone())
        .unwrap_or_default();
    let ifaces: Vec<serde_json::Value> = enumerated
        .into_iter()
        .map(|i| {
            serde_json::json!({
                "name": i.name,
                "description": i.description,
                "loopback": is_loopback_iface(&i),
                // virtual=true：Wi-Fi Direct / Hyper-V / VPN 隧道等，不承载游戏流量
                "virtual": is_virtual_iface(&i),
                "capturable": is_capturable_iface(&i),
                // hasIpv4=true：这块网卡持有可用 IPv4（未插网线 / 虚拟网卡通常为 false）
                "hasIpv4": i.has_ipv4,
            })
        })
        .collect();
    let target = app
        .state::<crate::assistant_overlay::AssistantConfig>()
        .target_process();
    let game_running = matches!(game_client_running(&target), ClientRunState::Running);
    let (selected_iface, total_frames, hit_frames, key_ready, had_key, game_running_at_start) =
        match session_shared() {
            Some(shared) => (
                shared.iface.lock().map(|s| s.clone()).unwrap_or_default(),
                shared.total_frames.load(Ordering::Relaxed),
                shared.hit_frames.load(Ordering::Relaxed),
                shared.key_ready.load(Ordering::Relaxed),
                shared.had_key.load(Ordering::Relaxed),
                shared.game_running_at_start.load(Ordering::Relaxed),
            ),
            None => (String::new(), 0, 0, false, false, false),
        };
    let default_iface = load_default_iface(&crate::storage::data_dir())
        .ok()
        .flatten()
        .unwrap_or_default();
    // 采集来源模式（ADR-355）：读失败按 local 呈现并留痕（预检是诊断面，不因单字段读失败整单报废）。
    let capture_mode = load_capture_mode(&crate::storage::data_dir()).unwrap_or_else(|e| {
        log::warn!("[protocol-capture] 读取 capture_mode 失败，按 local 呈现：{e}");
        CAPTURE_MODE_LOCAL.to_string()
    });
    let login_order_warning = game_running_at_start && !key_ready;
    let dto = status_dto();
    // 中途丢钥（曾采到、现在没有且原因为 key_missing）≠ 还没开游戏：
    // 前者必须提示重新登录，不能被当成环境就绪。其他降级（读错误等）不冒充丢钥。
    let key_lost = had_key
        && !key_ready
        && dto.degraded_reason.as_deref() == Some(pipeline::KEY_MISSING_REASON);
    let awaiting_login = is_awaiting_login(
        key_ready,
        had_key,
        dto.status,
        dto.degraded_reason.as_deref(),
    );
    serde_json::to_string(&serde_json::json!({
        // 兼容旧字段：仅表示 wpcap.dll 可加载（诊断用）；就绪判定一律看 capability。
        "npcapInstalled": npcap_installed,
        "capability": capability.level,
        "capabilityDetail": capability.detail,
        "driverService": capability.driver_service,
        "physicalIfaceCount": capability.physical_ifaces,
        "pendingNpcapDelete": npcap_pending_delete(),
        "lastRepair": last_repair_result(),
        "elevated": elevated,
        "status": dto.status,
        "degradedReason": dto.degraded_reason,
        "ifaces": ifaces,
        "selectedIface": selected_iface,
        "defaultIface": default_iface,
        // 采集来源模式："local"（本机游戏）/ "phone"（热点采集，手机流量经 WAN 网卡）
        "captureMode": capture_mode,
        // 通道不可用（虚拟/回环/无 IP）时前端一键切换的目标；空串 = 无可切换候选
        "suggestedIface": suggested_iface,
        "totalFrames": total_frames,
        "hitFrames": hit_frames,
        "keyReady": key_ready,
        // 已起采、只等游戏登录（key_missing 的预期态，不是环境故障）
        "awaitingLogin": awaiting_login,
        // 曾采到钥但当前没有（中途丢钥/换局失效）：必须重新登录，不是「还没开游戏」
        "keyLost": key_lost,
        "gameRunning": game_running,
        "gameRunningAtStart": game_running_at_start,
        "loginOrderWarning": login_order_warning,
        "targetProcess": target,
    }))
    .map_err(|e| format!("预检序列化失败：{e}"))
}

/// 预检快照（前端入口弹窗消费）。
///
/// 2026-10-29：内部含「真实打开一块物理网卡」的能力探测，放到阻塞线程执行，
/// 避免驱动异常时把 UI 线程/命令派发线程卡住。
#[tauri::command]
pub async fn assistant_protocol_preflight(app: AppHandle) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || preflight_json(&app))
        .await
        .map_err(|e| format!("预检调度失败：{e}"))?
}

/// 切换采集网卡（保存默认 + 停止旧会话 + 重新起采）。
///
/// 注意：重新起采会丢弃当前会话密钥；切换后需**完全退出游戏客户端并重新登录**，
/// 否则协议仍然无法解密（UI 必须显示该提示）。
#[tauri::command]
pub async fn assistant_protocol_set_iface(app: AppHandle, name: String) -> Result<String, String> {
    let ifaces = list_ifaces().map_err(|e| e.message().to_string())?;
    if !ifaces.iter().any(|i| i.name == name) {
        return Err(format!("数据通道不在可用列表：{name}"));
    }
    let dir = crate::storage::data_dir();
    stop_impl().await?;
    save_default_iface(&dir, &name).map_err(|e| e.message().to_string())?;
    start_impl(app.clone()).await?;
    tauri::async_runtime::spawn_blocking(move || preflight_json(&app))
        .await
        .map_err(|e| format!("预检调度失败：{e}"))?
}

/// 读取采集来源模式（`"local"` / `"phone"`；ADR-355 契约 §4）。
#[tauri::command]
pub async fn assistant_protocol_get_capture_mode() -> Result<String, String> {
    load_capture_mode(&crate::storage::data_dir()).map_err(|e| e.message().to_string())
}

/// 切换采集来源模式（ADR-355 D2 互斥单源）：`"local"` / `"phone"`。
///
/// 实现效果：保存 `capture_mode` 后**停止旧会话并重新起采**（与
/// [`assistant_protocol_set_iface`] 同语义：重起采丢弃当前会话密钥 ⇒ UI 必须提示
/// 完全退出游戏客户端并重新登录）。起采时的自动选道按模式分流（phone 走 WAN 提示）。
/// 非法 mode 值在 `save_capture_mode` 校验层拒收（契约仅接受 local / phone）。
///
/// `iface` 可选：热点向导「开始热点采集」时带上 WAN 网卡名（suggested/探测所得的
/// wpcap 设备名），一次重启同时落「模式 + 选卡」（避免双重启双丢钥窗口）；缺省只切模式。
#[tauri::command]
pub async fn assistant_protocol_set_capture_mode(
    app: AppHandle,
    mode: String,
    iface: Option<String>,
) -> Result<String, String> {
    let dir = crate::storage::data_dir();
    if let Some(name) = iface.as_deref() {
        // 先校验网卡存在，避免「模式已切、选卡落空」的半状态（L1-019：显式失败）。
        let ifaces = list_ifaces().map_err(|e| e.message().to_string())?;
        if !ifaces.iter().any(|i| i.name == name) {
            return Err(format!("数据通道不在可用列表：{name}"));
        }
    }
    stop_impl().await?;
    save_capture_mode(&dir, &mode).map_err(|e| e.message().to_string())?;
    if let Some(name) = iface.as_deref() {
        save_default_iface(&dir, name).map_err(|e| e.message().to_string())?;
    }
    start_impl(app.clone()).await?;
    tauri::async_runtime::spawn_blocking(move || preflight_json(&app))
        .await
        .map_err(|e| format!("预检调度失败：{e}"))?
}

/// 自动探测各网卡 1.2 秒内的帧数（不切换；UI 让用户确认后调 set_iface）。
///
/// 目的：多网卡/VPN/Tailscale 时自动找「有流量」的物理网卡；请在对局中执行，
/// 否则可能各网卡都接近 0。
#[tauri::command]
pub async fn assistant_protocol_probe_ifaces() -> Result<String, String> {
    let list = tauri::async_runtime::spawn_blocking(|| {
        let ifaces = list_ifaces().map_err(|e| e.message().to_string())?;
        let mut out = Vec::new();
        for iface in ifaces {
            if is_virtual_iface(&iface) {
                continue;
            }
            let mut frames = 0u64;
            let mut error: Option<String> = None;
            match LiveCapture::open(&iface.name, DEFAULT_SNAPLEN) {
                Ok(mut live) => {
                    let started = Instant::now();
                    while started.elapsed() < Duration::from_millis(1200) {
                        match live.next_borrowed() {
                            Ok(Some(_)) => frames += 1,
                            Ok(None) => std::thread::sleep(Duration::from_millis(READ_POLL_MS)),
                            Err(e) => {
                                error = Some(e.message().to_string());
                                break;
                            }
                        }
                    }
                }
                Err(e) => error = Some(e.message().to_string()),
            }
            out.push(serde_json::json!({
                "name": iface.name,
                "description": iface.description,
                "frames": frames,
                "error": error,
            }));
        }
        Ok::<_, String>(serde_json::Value::Array(out))
    })
    .await
    .map_err(|e| format!("网卡探测调度失败：{e}"))??;
    serde_json::to_string(&list).map_err(|e| format!("探测结果序列化失败：{e}"))
}

/// 以管理员身份重启当前应用（Npcap 默认只允许管理员流量采集；普通权限下采集会 Access denied）。
#[tauri::command]
pub fn assistant_relaunch_as_admin(app: AppHandle) -> Result<(), String> {
    #[cfg(not(target_os = "windows"))]
    return Err("仅 Windows 支持以管理员重启".to_string());
    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::Shell::ShellExecuteW;
        use windows::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
        let exe = std::env::current_exe().map_err(|e| format!("定位当前 exe 失败：{e}"))?;
        let wide: Vec<u16> = exe
            .to_string_lossy()
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let op: [u16; 6] = [0x72, 0x75, 0x6e, 0x61, 0x73, 0];
        let h = unsafe {
            ShellExecuteW(
                None,
                windows::core::PCWSTR(op.as_ptr()),
                windows::core::PCWSTR(wide.as_ptr()),
                windows::core::PCWSTR::null(),
                windows::core::PCWSTR::null(),
                SW_SHOWNORMAL,
            )
        };
        if h.0 as isize <= 32 {
            return Err(format!("提权启动失败（错误码 {}）", h.0 as isize));
        }
        // 闪退取证（2026-10-31）：这是**设计上的主动退出**（提权新实例接手）。
        // 若用户在 UAC 取消，进程已退且不会自动回来 —— 有这条 reason 才不会被误判成崩溃。
        // ADR-449 D2：提权重启也是退出入口 ⇒ 先 arm 守护。
        crate::exit_guard::arm("relaunch_as_admin");
        crate::crash_forensics::mark_exit(Some(0), "relaunch_as_admin");
        app.exit(0);
        Ok(())
    }
}

/// 启动期能力探测（2026-10-29 重定义）。
///
/// **不再**只看 `wpcap.dll` 能否加载：驱动服务被删 / 只剩回环设备时旧判定仍为 true
/// （假绿，2026-10-28 实机事故即此）。现口径 = 服务 RUNNING ＋ 至少一块非回环网卡
/// ＋ 能打开句柄；任一不满足即 false，前端据此露出修复入口，不再让用户猜“权限”。
#[tauri::command]
pub async fn assistant_npcap_installed() -> bool {
    tauri::async_runtime::spawn_blocking(|| npcap_capability().level == NpcapCapability::Ok)
        .await
        .unwrap_or(false)
}

/// 安装 / 修复数据组件的统一入口（2026-10-29 收敛）。
///
/// 为什么不再保留“静默安装”和“只打开安装器”两条路径：公开版 Npcap 安装器**明确拒绝
/// `/S`**（实机弹窗 “Silent installation is only supported in Npcap OEM”），而应用
/// 运行时持有 `wpcap.dll`、安装器覆盖它必失败。唯一可行且诚实的流程是：
/// 退出应用 → 提权脚本清理阻塞安装的旧 netcfg 组件 → 拉起安装器 GUI（用户点选）→
/// 脚本读回退出码并做能力验证 → 写结果文件 → 自动重开应用。
///
/// `mode` 仅用于日志与结果标注（install / repair），两条命令行为一致。
fn launch_npcap_repair(app: &AppHandle, mode: &str) -> Result<String, String> {
    #[cfg(not(target_os = "windows"))]
    {
        let _ = (app, mode);
        Err("数据组件安装/修复仅 Windows 平台可用".to_string())
    }

    #[cfg(target_os = "windows")]
    {
        use windows::Win32::UI::Shell::ShellExecuteW;

        let installer = crate::find_resource_file(app, NPCAP_INSTALLER_REL)
            .ok_or_else(|| format!("随包安装器缺失：{NPCAP_INSTALLER_REL}（请重新安装应用）"))?;
        let script = crate::find_resource_file(app, NPCAP_REPAIR_SCRIPT_REL)
            .ok_or_else(|| format!("修复脚本缺失：{NPCAP_REPAIR_SCRIPT_REL}（请重新安装应用）"))?;
        let exe = std::env::current_exe().map_err(|e| format!("定位当前 exe 失败：{e}"))?;
        let pid = std::process::id();
        let log_path = std::env::temp_dir().join("loy_npcap_self_repair.log");
        // 结果文件落在应用数据目录：脚本提权运行仍可写用户目录；随存储根迁移（ADR-182）。
        let result_path = crate::storage::data_dir().join("npcap_repair_result.json");
        // 清掉上次结果：否则本次还没跑完，界面就会展示上一轮的失败。
        let _ = std::fs::remove_file(&result_path);

        let args = format!(
            "-NoProfile -ExecutionPolicy Bypass -WindowStyle Hidden -File \"{}\" -Mode {} -WaitPid {} -Installer \"{}\" -AppExe \"{}\" -LogPath \"{}\" -ResultPath \"{}\"",
            script.display(),
            mode,
            pid,
            installer.display(),
            exe.display(),
            log_path.display(),
            result_path.display()
        );
        let file: Vec<u16> = "powershell.exe"
            .encode_utf16()
            .chain(std::iter::once(0))
            .collect();
        let params: Vec<u16> = args.encode_utf16().chain(std::iter::once(0)).collect();
        let op: [u16; 6] = [0x72, 0x75, 0x6e, 0x61, 0x73, 0]; // L"runas"

        // 先停采（尽量在退出前把采集线程收干净，避免句柄残留）。
        stop_capture_sync_best_effort();

        // SAFETY: file/params/op 均为本函数构造的 NUL 结尾 UTF-16 缓冲，调用期内有效。
        let h = unsafe {
            ShellExecuteW(
                None,
                windows::core::PCWSTR(op.as_ptr()),
                windows::core::PCWSTR(file.as_ptr()),
                windows::core::PCWSTR(params.as_ptr()),
                windows::core::PCWSTR::null(),
                // 提权脚本本体隐藏运行（脚本内部会以正常窗口拉起安装器 GUI）；
                // 用 SW_SHOWNORMAL 会让隐藏的 powershell 也闪一下黑框。
                windows::Win32::UI::WindowsAndMessaging::SW_HIDE,
            )
        };
        // 失败返回值 ≤ 32（SE_ERR_*）；> 32 成功。UAC 被用户取消同样是失败码。
        if h.0 as isize <= 32 {
            return Err(format!(
                "提权启动安装/修复脚本失败（错误码 {}）；如已取消 UAC 请重试",
                h.0 as isize
            ));
        }
        log::info!(
            "[protocol-capture] 已提权启动安装/修复脚本（mode={mode}，等待本进程退出后执行）：script={} installer={}",
            script.display(),
            installer.display()
        );
        // 让前端有机会收到返回后再退出（250ms 足够把 IPC 响应写回）。
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(250));
            // 闪退取证（2026-10-31）：主动退出（提权修复脚本接手）——先打标记再 exit，
            // 否则下次启动会把它读成「被外部终止」。
            crate::crash_forensics::mark_exit(Some(0), "npcap_repair");
            std::process::exit(0);
        });
        Ok(log_path.to_string_lossy().into_owned())
    }
}

/// 一键安装数据组件（提示条 / 预检按钮入口）。与 [`assistant_repair_npcap`] 同一流程：
/// 公开版安装器无静默，安装必然经过一次 UAC + 安装器向导。
#[tauri::command]
pub fn assistant_install_npcap(app: AppHandle) -> Result<String, String> {
    launch_npcap_repair(&app, "install")
}

/// 一键修复数据组件（能力缺失时的入口）。
///
/// 2026-10-29 起与安装同流程：先清理旧 netcfg 组件（`netcfg -u`，`0x800700b7` 的唯一
/// 正解），再走安装器 GUI，最后做能力验证；退出码与验证结果由脚本写入
/// `npcap_repair_result.json`，预检以 `lastRepair` 回显（不再“报成功”却不生效）。
#[tauri::command]
pub fn assistant_repair_npcap(app: AppHandle) -> Result<String, String> {
    launch_npcap_repair(&app, "repair")
}

/// 退出前尽力停采（不阻塞 UI；超时即放弃）。仅用于 [`assistant_repair_npcap`]。
#[cfg(target_os = "windows")]
fn stop_capture_sync_best_effort() {
    let sess = {
        let mut slot = session_slot().lock().unwrap_or_else(|e| e.into_inner());
        slot.take()
    };
    if let Some(sess) = sess {
        signal_stop(&sess);
        join_with_grace(sess.thread, 1500);
    }
}

/// 进程退出收口（`RunEvent::Exit` 调用）：停采 + breakloop 唤醒（F-42）+ 有界等待自清
/// （超时脱离，防退出被卡死的驱动读吊死），不留活句柄（ADR-043 §5.4「关闭应用即
/// pcap_close，不常驻、不留后台进程」）。
pub(crate) fn stop_for_exit() {    let sess = {
        let mut slot = session_slot().lock().unwrap_or_else(|e| e.into_inner());
        slot.take()
    };
    if let Some(sess) = sess {
        signal_stop(&sess);
        join_with_grace(sess.thread, 3000);
    }
}

/// `setup` 自动起采入口（ADR-043 §5.4：起采起点**不得依赖任何用户点击**）。
///
/// - 起采：spawn 到 async runtime（open 在采集线程内，秒级也不阻塞 setup）；失败已落
///   `degraded` 状态与日志，**不阻断应用启动**；
/// - D16②：探测线程判「游戏客户端已在运行」⇒ 兜底提示（**通道 = 仅 Rust 日志**，
///   2026-09-18 用户裁定②；探测线程化 = xcap 枚举需抢 `XCAP_LOCK` 且启动期看门狗 /
///   前台检测在竞争，setup 不得等待）。
pub(crate) fn autostart_at_setup(app: AppHandle) {
    let probe_app = app.clone();
    std::thread::spawn(move || {
        let target = probe_app
            .state::<crate::assistant_overlay::AssistantConfig>()
            .target_process();
        match game_client_running(&target) {
            ClientRunState::Running => log::warn!("[protocol-capture] {GAME_CLIENT_RUNNING_HINT}"),
            ClientRunState::Unknown => log::warn!(
                "[protocol-capture] 无法确认游戏客户端是否已在运行（W-8：目标进程名未真机实测，检测失败不作「未运行」假设）。{GAME_CLIENT_RUNNING_HINT}"
            ),
            ClientRunState::NotRunning => {}
        }
    });
    tauri::async_runtime::spawn(async move {
        if let Err(e) = start_impl(app).await {
            log::warn!("[protocol-capture] 自动起采失败：{e}");
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 名单缓存 / 纪元 / enemy_hidden 是**进程级静态量**，且无跨测试隔离。
    ///
    /// 触碰它们的测试（`seed_cache_*`）必须先取此锁串行：`cargo test` 默认并行，邻居在
    /// `reset_seed_cache_for_new_battle` 里的 `SEED_EPOCH.fetch_add` 会让本测试的
    /// `seed_epoch() == epoch0` 断言随机失败（flaky 比没有测试更贵）。


    /// ADR-264 D2 哨兵语义：`None`（驱动不支持/未起采）必须与「确证 0」可区分。
    ///
    /// 这条是面板诚实降级的根：把未知写成 0 会让「驱动读不到」伪装成「零丢包」，
    /// 于是「对账：无差异」又变成平凡真（L1-019 反例）。
    #[test]
    fn ps_stats_keeps_unknown_distinct_from_zero() {
        let shared = SessionShared::new(1);
        // 未起采：全未知
        assert_eq!(shared.ps_stats(), (None, None, None));
        // 确证零包：Some(0) ≠ None
        shared.store_ps_stats(Some(0), Some(0), Some(0));
        assert_eq!(shared.ps_stats(), (Some(0), Some(0), Some(0)));
        // 丢包：原样透传
        shared.store_ps_stats(Some(42), Some(3), None);
        assert_eq!(shared.ps_stats(), (Some(42), Some(3), None));
        // 驱动中途失联：回落到未知（不保留旧值冒充新鲜）
        shared.store_ps_stats(None, None, None);
        assert_eq!(shared.ps_stats(), (None, None, None));
    }

    /// 手动验证用（默认 ignore）：在本机打印 Npcap 枚举到的通道与被判定的类型。
    /// 运行：cargo test --lib dump_iface_classification -- --ignored --nocapture
    #[test]
    #[ignore]
    fn dump_iface_classification() {
        match list_ifaces() {
            Ok(list) => {
                for i in list {
                    println!(
                        "capturable={} virtual={} loopback={} has_ipv4={} | {} | {}",
                        is_capturable_iface(&i),
                        is_virtual_iface(&i),
                        is_loopback_iface(&i),
                        i.has_ipv4,
                        i.description,
                        i.name
                    );
                }
            }
            Err(e) => println!("list_ifaces failed: {}", e.message()),
        }
    }

    /// 2026-10-30 实机事故回归：数据通道落在 **虚拟适配器** 上会导致
    /// 「已连接但累计 0 条」且永远抓不到 0x1002 登录握手。
    /// 判据必须同时排除 loopback 与虚拟/隧道适配器，且不可误伤真实物理网卡。
    #[test]
    fn virtual_adapters_are_not_capturable() {
        let mk = |name: &str, desc: &str| Iface {
            name: name.to_string(),
            description: desc.to_string(),
            has_ipv4: false,
        };

        // 事故现场：Wi-Fi Direct 虚拟适配器被当成“物理网卡”选中
        let wifi_direct = mk(
            r"\Device\NPF_{103E29FC-98B2-46F4-AF39-4304DF7209B7}",
            "Microsoft Wi-Fi Direct Virtual Adapter",
        );
        assert!(is_virtual_iface(&wifi_direct), "Wi-Fi Direct 必须判为虚拟");
        assert!(!is_capturable_iface(&wifi_direct), "Wi-Fi Direct 不可作为通道");

        // 回环
        let loopback = mk(r"\Device\NPF_Loopback", "Npcap Loopback Adapter");
        assert!(is_virtual_iface(&loopback));
        assert!(!is_capturable_iface(&loopback));

        // 其它常见虚拟/隧道适配器
        for desc in [
            "Microsoft Hosted Network Virtual Adapter",
            "Hyper-V Virtual Ethernet Adapter",
            // 本机实测会被 Npcap 枚举，但属于拨号/PPPoE 虚拟栈，无游戏流量
            "WAN Miniport (IPv6)",
            "WAN Miniport (IP)",
            "WAN Miniport (Network Monitor)",
            "TAP-Windows Adapter V9",
            "Tailscale Tunnel",
            "VMware Virtual Ethernet Adapter for VMnet8",
        ] {
            let i = mk(r"\Device\NPF_{00000000-0000-0000-0000-000000000000}", desc);
            assert!(is_virtual_iface(&i), "应判为虚拟：{desc}");
        }

        // 真实物理网卡必须仍可用（不能误伤，否则用户永远选不到通道）
        for desc in [
            "Realtek Gaming 2.5GbE Family Controller",
            "Intel(R) Wi-Fi 6E AX211 160MHz",
        ] {
            let i = mk(r"\Device\NPF_{11111111-1111-1111-1111-111111111111}", desc);
            assert!(!is_virtual_iface(&i), "不应误伤物理网卡：{desc}");
            assert!(is_capturable_iface(&i));
        }
    }

    /// 2026-11-03 用户反馈回归：「全新安装怎么自动选到 WAN Miniport」。
    ///
    /// 自动选道必须与枚举顺序解耦：虚拟适配器（哪怕排在第一位）永不入选；
    /// 多块物理网卡里优先「有可用 IPv4」的那块（拔了网线的 Wi-Fi 仍能枚举、仍能开句柄，
    /// 但没有 IP ⇒ 选中必然 0 帧）。
    #[test]
    fn pick_capture_iface_skips_virtual_and_prefers_ipv4() {
        let mk = |name: &str, desc: &str, has_ipv4: bool| Iface {
            name: name.to_string(),
            description: desc.to_string(),
            has_ipv4,
        };
        // 事故现场枚举顺序：WAN Miniport 排第一，真实网卡在后面
        let wan = mk(
            r"\Device\NPF_{AAAAAAAA-0000-0000-0000-000000000001}",
            "WAN Miniport (Network Monitor)",
            false,
        );
        let eth_dead = mk(
            r"\Device\NPF_{AAAAAAAA-0000-0000-0000-000000000002}",
            "Realtek Gaming 2.5GbE Family Controller",
            false,
        );
        let wifi = mk(
            r"\Device\NPF_{AAAAAAAA-0000-0000-0000-000000000003}",
            "Intel(R) Wi-Fi 6E AX211 160MHz",
            true,
        );

        let list = [wan.clone(), eth_dead.clone(), wifi.clone()];
        assert_eq!(
            pick_capture_iface(&list).map(|i| i.name.as_str()),
            Some(wifi.name.as_str()),
            "应跳过虚拟网卡并优先有 IP 的物理网卡"
        );

        // 全都没有 IP（Npcap 不填地址 / 纯 IPv6）：回落第一块**物理**网卡，绝不选虚拟
        let no_ip = [wan.clone(), eth_dead.clone()];
        assert_eq!(
            pick_capture_iface(&no_ip).map(|i| i.name.as_str()),
            Some(eth_dead.name.as_str())
        );

        // 只有虚拟适配器 ⇒ 显式无候选（上层报「无可用数据通道」，不伪造）
        assert!(pick_capture_iface(&[wan]).is_none());
        assert!(pick_capture_iface(&[]).is_none());
    }

    // ── 热点采集模式批 1（ADR-355）：WAN GUID 提示选道 + capture_mode 持久化 ──

    fn mk_iface(name: &str, desc: &str, has_ipv4: bool) -> Iface {
        Iface {
            name: name.to_string(),
            description: desc.to_string(),
            has_ipv4,
        }
    }

    #[test]
    fn find_iface_by_guid_ignores_braces_case_and_separators() {
        let wifi = mk_iface(
            r"\Device\NPF_{BbBbBbbb-0000-0000-0000-0000000000AA}",
            "Intel Wi-Fi",
            true,
        );
        let list = [wifi];
        // 大小写 / 花括号 / 连字符差异都应命中（wpcap 设备名与 IP Helper GUID 同源不同格式）
        assert!(find_iface_by_guid(&list, "bbbbbbbb-0000-0000-0000-0000000000aa").is_some());
        assert!(find_iface_by_guid(&list, "{BBBBBBBB-0000-0000-0000-0000000000AA}").is_some());
        assert!(find_iface_by_guid(&list, "BBBBBBBB0000000000000000000000AA").is_some());
        // 对不上 / 空 GUID ⇒ None（不猜）
        assert!(find_iface_by_guid(&list, "11111111-2222-3333-4444-555555555555").is_none());
        assert!(find_iface_by_guid(&list, "").is_none());
    }

    #[test]
    fn wan_hint_picks_matching_iface_and_falls_back_safely() {
        let wan = mk_iface(
            r"\Device\NPF_{AAAAAAAA-0000-0000-0000-000000000001}",
            "WAN Miniport (Network Monitor)",
            false,
        );
        let wifi_direct = mk_iface(
            r"\Device\NPF_{AAAAAAAA-0000-0000-0000-000000000002}",
            "Microsoft Wi-Fi Direct Virtual Adapter",
            true,
        );
        let wifi = mk_iface(
            r"\Device\NPF_{AAAAAAAA-0000-0000-0000-000000000003}",
            "Intel(R) Wi-Fi 6E AX211 160MHz",
            true,
        );
        let list = [wan.clone(), wifi_direct.clone(), wifi.clone()];

        // 提示命中物理网卡 ⇒ 直接选它（即使枚举序在后）
        assert_eq!(
            pick_capture_iface_with_wan_hint(&list, Some("aaaaaaaa-0000-0000-0000-000000000003"))
                .map(|i| i.name.as_str()),
            Some(wifi.name.as_str())
        );
        // 提示命中**虚拟**卡（Wi-Fi Direct）⇒ 不采信，回落既有排序（物理 + 有 IP 优先）
        assert_eq!(
            pick_capture_iface_with_wan_hint(&list, Some("aaaaaaaa-0000-0000-0000-000000000002"))
                .map(|i| i.name.as_str()),
            Some(wifi.name.as_str())
        );
        // 提示缺失 / 对不上 ⇒ 回落既有排序
        assert_eq!(
            pick_capture_iface_with_wan_hint(&list, None).map(|i| i.name.as_str()),
            Some(wifi.name.as_str())
        );
        assert_eq!(
            pick_capture_iface_with_wan_hint(&list, Some("99999999-9999-9999-9999-999999999999"))
                .map(|i| i.name.as_str()),
            Some(wifi.name.as_str())
        );
    }

    /// capture_mode 与默认网卡**合并写**互不覆盖（ADR-355 契约 §4：旧文件缺字段 = local）。
    #[test]
    fn capture_mode_and_default_iface_merge_preserving() {
        let dir = std::env::temp_dir().join(format!(
            "loy_test_capture_mode_{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        // 全新目录：默认 local、无默认网卡
        assert_eq!(load_capture_mode(&dir).unwrap(), CAPTURE_MODE_LOCAL);
        assert_eq!(load_default_iface(&dir).unwrap(), None);

        // 旧格式文件（只有 schema + default_iface）⇒ 缺字段按 local 兼容
        save_default_iface(&dir, r"\Device\NPF_{TEST-0001}").unwrap();
        assert_eq!(load_capture_mode(&dir).unwrap(), CAPTURE_MODE_LOCAL);

        // 写 capture_mode 不丢默认网卡；写默认网卡不丢 capture_mode（合并写）
        save_capture_mode(&dir, CAPTURE_MODE_PHONE).unwrap();
        assert_eq!(
            load_default_iface(&dir).unwrap().as_deref(),
            Some(r"\Device\NPF_{TEST-0001}")
        );
        save_default_iface(&dir, r"\Device\NPF_{TEST-0002}").unwrap();
        assert_eq!(load_capture_mode(&dir).unwrap(), CAPTURE_MODE_PHONE);
        assert_eq!(
            load_default_iface(&dir).unwrap().as_deref(),
            Some(r"\Device\NPF_{TEST-0002}")
        );

        // 非法模式值：写侧拒收、读侧如实报错（L1-019 不静默回落）
        assert!(save_capture_mode(&dir, "mirror").is_err());
        std::fs::write(
            default_iface_path(&dir),
            format!(
                "{{\"schema\": {DEFAULT_IFACE_SCHEMA_VERSION}, \"{DEFAULT_IFACE_FIELD}\": \"x\", \"{CAPTURE_MODE_FIELD}\": \"mirror\"}}\n"
            ),
        )
        .unwrap();
        assert!(load_capture_mode(&dir).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }

    /// `pcap_addr.addr` → 可用 IPv4 判定（APIPA / 0.0.0.0 / IPv6 / 空指针都不算）。
    #[test]
    fn sockaddr_ipv4_filtering() {
        let check = |family: u8, octets: [u8; 4]| {
            let mut buf = [0u8; 16];
            buf[0] = family;
            buf[4..8].copy_from_slice(&octets);
            unsafe { sockaddr_is_usable_ipv4(buf.as_mut_ptr() as *mut c_void) }
        };
        assert!(check(2, [192, 168, 1, 20]), "正常内网 IPv4 应可用");
        assert!(!check(2, [0, 0, 0, 0]), "0.0.0.0 不可用");
        assert!(!check(2, [169, 254, 3, 9]), "APIPA(169.254/16) 不可用 = 没插网线");
        assert!(!check(23, [192, 168, 1, 20]), "AF_INET6 不参与排序");
        assert!(!unsafe { sockaddr_is_usable_ipv4(std::ptr::null_mut()) });
    }


    /// 2026-10-21（beta 实机「敌方整局是上一局、不随对局揭示」）：
    /// 新局硬复位必须**无条件**替换两份名单——尤其大师以下 0x3bc 敌方白名单为空时，
    /// 旧实现「条数多者胜」会让上一局 6 只敌名单永久压过新局 0 只。
    #[test]
    fn seed_cache_new_battle_reset_drops_previous_enemy_roster() {
        let _guard = seed_cache_test_lock();
        let my_v1 = r#"[["甲",""],["乙",""],["丙",""],["丁",""],["戊",""],["己",""]]"#;
        let enemy_v1 = r#"[["敌甲",""],["敌乙",""],["敌丙",""],["敌丁",""],["敌戊",""],["敌己",""]]"#;
        let epoch1 = reset_seed_cache_for_new_battle(my_v1.to_string(), enemy_v1.to_string(), false);
        // 新局：我方换队、敌方不可见（0x3bc 白名单为空）
        let my_v2 = r#"[["子",""],["丑",""],["寅",""],["卯",""],["辰",""],["巳",""]]"#;
        let epoch2 = reset_seed_cache_for_new_battle(my_v2.to_string(), String::new(), true);
        assert_eq!(epoch2, epoch1 + 1, "每个新局 0x3bc 必须推进纪元");
        assert!(enemy_hidden_at_start(), "敌方 <6 只 ⇒ 标记大师以下逐只揭示路径");
        {
            let guard = SEED_CACHE
                .get_or_init(|| Mutex::new((String::new(), String::new())))
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            assert_eq!(guard.0, my_v2, "我方名单 = 本局真值");
            assert_eq!(guard.1, "", "新局敌名单为空 ⇒ 如实空，禁止保留上一局 6 只");
        }
        // 同一局内 0x1316 只来 1 只敌名：仍按「取更全者」补齐（不覆盖已有 6 只的语义在本局内成立）
        store_seed_cache(my_v2.to_string(), r#"[["敌甲",""]]"#.to_string());
        {
            let guard = SEED_CACHE
                .get_or_init(|| Mutex::new((String::new(), String::new())))
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            assert_eq!(guard.1, r#"[["敌甲",""]]"#, "同局内 0x1316 可补空名单");
        }
        // 清理（静态缓存跨测试共享）
        reset_seed_cache_for_new_battle(String::new(), String::new(), false);
        assert!(!enemy_hidden_at_start());
    }

    /// ADR-394 · B1 回归（实机账本 `ledger_1795414351827`，2026-11-23）：
    /// 0x3bc 给我方 6 只，1 秒后 **同一局内** 0x1316 只给 4 只（少「小黑猫」「卡波」——
    /// 两种帧名单口径不同，并非换队）。旧实现把它判成新局 ⇒ 纪元自增 + 全量复位，
    /// 抹掉正确开局数据 ⇒ 身份判定只剩陈旧持久化值 ⇒ 我方精灵阵亡被判成敌方。
    ///
    /// B1 口径（用户拍板）：一局的开始 = 首发帧 0x3bc（唯一边界起点）；0x1316 只是
    /// 同局内增量补全。⇒ 纪元**不得**推进，名单**保留更全的** 6 只。
    #[test]
    fn seed_cache_same_battle_1316_shallower_roster_is_not_a_new_battle() {
        let _guard = seed_cache_test_lock();
        let my_3bc = r#"[["迪莫",""],["星尘虫",""],["恶魔红钻",""],["小黑猫",""],["卡波",""],["酷拉",""]]"#;
        let my_1316_4 =
            r#"[["迪莫",""],["星尘虫",""],["恶魔红钻",""],["酷拉",""]]"#;
        let enemy_1316_1 = r#"[["恶魔红钻",""]]"#;
        let epoch0 = reset_seed_cache_for_new_battle(my_3bc.to_string(), String::new(), true);
        assert_eq!(seed_epoch(), epoch0);
        assert!(enemy_hidden_at_start(), "0x3bc 敌方空 ⇒ 大师以下逐只揭示路径（本局真实态）");

        // 同局 0x1316：我方 4 只（集合≠6 只）、敌方 1 只。
        store_seed_cache(my_1316_4.to_string(), enemy_1316_1.to_string());
        assert_eq!(seed_epoch(), epoch0, "同局内 0x1316 不得推进纪元（B1：0x3bc 是唯一边界起点）");
        {
            let guard = SEED_CACHE
                .get_or_init(|| Mutex::new((String::new(), String::new())))
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            assert_eq!(guard.0, my_3bc, "我方名单保留 0x3bc 的 6 只（更全者），不被 4 只覆盖");
            assert_eq!(guard.1, enemy_1316_1, "敌方由空补为 1 只（增量补全仍生效）");
        }
        // enemy_hidden 是「开局」属性：只由 0x3bc / 硬复位改写，同局 0x1316 不改。
        assert!(enemy_hidden_at_start(), "同局 0x1316 不得改写开局「敌方隐藏」标记");

        // 清理（静态缓存跨测试共享）
        reset_seed_cache_for_new_battle(String::new(), String::new(), false);
    }

    /// ADR-394 · B1 边界起点：0x3bc 是唯一推进纪元的常规入口（每局恰一次）。
    /// 与上一条互补：证明「撤销 0x1316 判新局」后，真正的换局仍由 0x3bc 正确切分。
    #[test]
    fn seed_cache_new_battle_boundary_is_3bc_only() {
        let _guard = seed_cache_test_lock();
        reset_seed_cache_for_new_battle(
            r#"[["迪莫",""],["星尘虫",""],["恶魔红钻",""],["小黑猫",""],["卡波",""],["酷拉",""]]"#
                .to_string(),
            String::new(),
            true,
        );
        let epoch_game1 = seed_epoch();
        // 下一局 0x3bc：换队 + 敌方 6 只可见（大师以上）
        let epoch_game2 = reset_seed_cache_for_new_battle(
            r#"[["甲",""],["乙",""],["丙",""],["丁",""],["戊",""],["己",""]]"#.to_string(),
            r#"[["敌甲",""],["敌乙",""],["敌丙",""],["敌丁",""],["敌戊",""],["敌己",""]]"#
                .to_string(),
            false,
        );
        assert_eq!(epoch_game2, epoch_game1 + 1, "每局 0x3bc 恰推进一次纪元");
        assert!(!enemy_hidden_at_start());
        {
            let guard = SEED_CACHE
                .get_or_init(|| Mutex::new((String::new(), String::new())))
                .lock()
                .unwrap_or_else(|e| e.into_inner());
            assert!(guard.0.contains("甲") && !guard.0.contains("迪莫"), "新局我方名单整体替换");
            assert!(guard.1.contains("敌甲"), "新局敌方名单 = 本局真值");
        }
        // 清理（静态缓存跨测试共享）
        reset_seed_cache_for_new_battle(String::new(), String::new(), false);
    }

    /// ADR-114 A3 · 形态变更台账：同 entity_id 的 form_conf 变化记录一条，
    /// id 锚不变（D2 口径）；无变化/新 entity 不记；容量上限丢最旧。
    #[test]
    fn creature_form_change_ledger_records_only_real_changes() {
        let mk = |entity: u64, form_conf: u64, name: &str| protocol_wire::BattleCreature {
            entity_id: entity,
            form_conf,
            conf_id: None,
            name: name.to_string(),
            level: Some(60),
            types: vec![13],
            stats: None,
            dynamic_skills: Vec::new(),
            on_field: true,
            pos: Some(1),
            is_entered: true,
            is_entered_known: true,
            enter_index: Some(1),
            // ADR-338 state.f91 / RM-ARCH-007 state.f1：本夹具不关心，None = 帧内无。
            live_level: None,
            cluster_id: None,
            nature: None,
            nature_pos_attr: None,
            nature_neg_attr: None,
            seed: None,
            has_ability: false,
            ability_raw: None,
            has_skill: false,
            carried_skill_ids: Vec::new(),
            skill_pool_ids: Vec::new(),
            battle_attr: Vec::new(),
            blood_id: None,
            blood_element: None,
        };
        // 帧1（1316）：敌方两只入册。
        store_battle_creatures_lineup(
            &[mk(2181046780, 3118007, "椰浆布丁")],
            &[mk(723, 410286, "卡瓦重"), mk(640, 410067, "音速犬")],
            Some(1000),
        );
        // 帧2（131a）：卡瓦重 form_conf 变（进化模拟）+ 新 entity + 椰浆布丁不变。
        store_battle_creatures_round(
            &[
                mk(723, 3136001, "化蝶"),           // 变更：410286 → 3136001
                mk(640, 410067, "音速犬"),          // 不变
                mk(2785, 410162, "巨噬针鼹"),       // 新 entity（1316 敌侧残缺未见过）
            ],
            &[mk(2181046780, 3118007, "椰浆布丁")], // 不变
            Some(2000),
        );
        let g = BATTLE_CREATURES_CACHE
            .get_or_init(|| Mutex::new(BattleCreaturesState::default()))
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        assert_eq!(g.form_changes.len(), 1, "仅卡瓦重一条变更");
        let c = &g.form_changes[0];
        assert_eq!((c.entity_id, c.from_form_conf, c.to_form_conf), (723, 410286, 3136001));
        assert_eq!(c.t_wall_usec, Some(2000));
        // 台账独立于名单替换：enemy 已被帧2全量替换。
        assert_eq!(g.enemy.len(), 3);
        // 清理（静态缓存跨测试共享——末尾复位防污染其他用例）。
        drop(g);
        *BATTLE_CREATURES_CACHE
            .get_or_init(|| Mutex::new(BattleCreaturesState::default()))
            .lock()
            .unwrap_or_else(|e| e.into_inner()) = BattleCreaturesState::default();
    }

    /// CORR-RECOG-020：一条名字修正 = 一条对表定案——
    /// unresolved/conflicts 移出 + overrides 入条（生成器重建时存活）+ aliases 物化
    /// （运行时加载面立即生效）+ stats 收敛。
    #[test]
    fn alias_resolve_merge_moves_unresolved_to_overrides() {
        let mut doc = serde_json::json!({
            "updated": "2026-09-28 01:09",
            "stats": { "aliases": 904, "overrides": 0, "unresolved": 774 },
            "aliases": { "200002": "GM不死" },
            "overrides": {},
            "conflicts": { "3930": "冲突旧文" },
            "unresolved": { "3930": "观测到但 pak 表未收录——待人工认定", "5598": "另一条" }
        });
        alias_resolve_merge(&mut doc, 3930, "观测射击");
        // ① unresolved/conflicts 移出（V48 拦截解除）
        assert!(doc["unresolved"].get("3930").is_none());
        assert!(doc["unresolved"].get("5598").is_some());
        assert!(doc["conflicts"].get("3930").is_none());
        // ② overrides 入条 + ③ aliases 物化
        assert_eq!(doc["overrides"]["3930"], "观测射击");
        assert_eq!(doc["aliases"]["3930"], "观测射击");
        assert_eq!(doc["aliases"]["200002"], "GM不死"); // 既有条目不动
        // ④ stats 收敛（unresolved 774-1 / overrides 0+1；其余键不动）
        assert_eq!(doc["stats"]["unresolved"], 1);
        assert_eq!(doc["stats"]["overrides"], 1);
        assert_eq!(doc["stats"]["aliases"], 904);
        assert!(doc["updated"].as_str().unwrap() != "2026-09-28 01:09");
    }

    /// 冲突态 id（unresolved+conflicts 双挂）定案后两侧皆清。
    #[test]
    fn alias_resolve_merge_clears_both_pending_maps() {
        let mut doc = serde_json::json!({
            "unresolved": { "7130330": "虫蛊/振翅 冲突未消解" },
            "conflicts": { "7130330": "虫蛊/振翅" }
        });
        alias_resolve_merge(&mut doc, 7130330, "振翅");
        assert!(doc["unresolved"].as_object().unwrap().is_empty());
        assert!(doc["conflicts"].as_object().unwrap().is_empty());
        assert_eq!(doc["overrides"]["7130330"], "振翅");
    }

    // ── ADR-210：未收录技能名的证据绑定（纯函数 / 落盘兼容 / 别名表 provenance） ──

    /// 实机 2026-10-09 05:29:32 的三帧横幅尾段（OCR 噪声）必须能证明「加油」。
    #[test]
    fn skill_name_evidence_match_handles_ocr_noise() {
        assert!(skill_name_evidence_match("有4加油", "加油"));
        assert!(skill_name_evidence_match("會4加油！", "加油"));
        assert!(skill_name_evidence_match("有4加油", " 加油 ")); // 空白归一
        assert!(skill_name_evidence_match("有2效预防", "有效预防")); // 1 字噪声（删字）
        assert!(skill_name_evidence_match("加油", "加油"));
        // 反例：不得给错名发通行证。
        assert!(!skill_name_evidence_match("有4加油", "滚雪球"));
        assert!(!skill_name_evidence_match("滚雪球", "加油"));
        assert!(!skill_name_evidence_match("", "加油"));
        assert!(!skill_name_evidence_match("有4加油", ""));
        assert!(!skill_name_evidence_match("有4加油", "加油鸭鸭鸭")); // 长度差 > 2
    }

    /// 证据载荷解析：camelCase `observedAt`、长度闸、非法 JSON 一律 None（不阻断修正）。
    #[test]
    fn banner_evidence_payload_is_tolerant() {
        let ok = parse_banner_evidence(Some(
            r#"{"tail":"會4加油！","raw":"先距的加油蟹使出了會4加油！","observedAt":1759980572000}"#,
        ))
        .expect("合法载荷");
        assert_eq!(ok.tail, "會4加油！");
        assert_eq!(ok.observed_at, 1_759_980_572_000);
        assert!(parse_banner_evidence(Some("not-json")).is_none());
        assert!(parse_banner_evidence(Some("")).is_none());
        assert!(parse_banner_evidence(None).is_none());
        // 只带 raw 也算有效证据（tail 缺省）。
        assert!(parse_banner_evidence(Some(r#"{"raw":"x 使出了 y"}"#)).is_some());
        // 超长截断（防脏帧写爆表）。
        let long = format!(r#"{{"tail":"{}"}}"#, "长".repeat(80));
        assert_eq!(parse_banner_evidence(Some(&long)).unwrap().tail.chars().count(), 32);
    }

    /// 修正表新字段往返 + 旧文件（无 skill_evidence/pending_observations）兼容。
    #[test]
    fn manual_corrections_evidence_roundtrip_and_legacy_compat() {
        let dir = std::env::temp_dir().join(format!("loy_corr_ev_test_{}", std::process::id()));
        let path = dir.join("manual_corrections.json");
        let _ = std::fs::remove_file(&path);
        let mut c = ManualCorrections::default();
        c.skill_names.insert(7_160_380, "加油".to_string());
        c.skill_evidence.insert(
            7_160_380,
            SkillNameEvidence {
                name: "加油".to_string(),
                tier: "evidence".to_string(),
                at: "2026-10-28 21:00".to_string(),
                evidence: Some(BannerEvidenceRecord {
                    tail: "有4加油".to_string(),
                    raw: "先证的加油蟹使出了有4加油".to_string(),
                    observed_at: 1_759_980_572_000,
                }),
            },
        );
        c.pending_observations.entry(7_160_380).or_default().push(PendingObservation {
            tail: "有4加油".to_string(),
            raw: "先证的加油蟹使出了有4加油".to_string(),
            at: "2026-10-28 21:00".to_string(),
            round: 2,
        });
        save_corrections_at(&path, &c).expect("落盘成功");
        let loaded: ManualCorrections =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(loaded.skill_evidence.get(&7_160_380).unwrap().tier, "evidence");
        assert_eq!(
            loaded.skill_evidence.get(&7_160_380).unwrap().evidence.as_ref().unwrap().tail,
            "有4加油"
        );
        assert_eq!(loaded.pending_observations.get(&7_160_380).unwrap()[0].round, 2);
        // 旧格式（只有 skill_names/attributions）⇒ 新字段空表，不报错。
        let legacy: ManualCorrections =
            serde_json::from_str(r#"{"skill_names":{"7150151":"风墙"}}"#).unwrap();
        assert_eq!(legacy.skill_names.get(&7_150_151).map(String::as_str), Some("风墙"));
        assert!(legacy.skill_evidence.is_empty() && legacy.pending_observations.is_empty());
        let _ = std::fs::remove_file(&path);
    }

    /// provenance 是**并列新键**：不改扁平面（aliases/overrides），且同名重复定案覆盖更新。
    #[test]
    fn alias_provenance_is_additive_and_idempotent() {
        let mut doc = serde_json::json!({
            "aliases": { "200002": "GM不死" },
            "overrides": {},
            "stats": {}
        });
        alias_resolve_merge(&mut doc, 7_160_380, "加油");
        alias_provenance_merge(
            &mut doc,
            7_160_380,
            "加油",
            "evidence",
            "manual",
            "2026-10-28 21:00",
            Some(&BannerEvidenceRecord {
                tail: "有4加油".to_string(),
                raw: "先证的加油蟹使出了有4加油".to_string(),
                observed_at: 1,
            }),
        );
        // 扁平面不变（三端现有解析零改动）。
        assert_eq!(doc["aliases"]["7160380"], "加油");
        assert_eq!(doc["overrides"]["7160380"], "加油");
        assert_eq!(doc["aliases"]["200002"], "GM不死");
        // provenance 面带 tier/来源/证据。
        assert_eq!(doc["provenance"]["7160380"]["tier"], "evidence");
        assert_eq!(doc["provenance"]["7160380"]["source"], "manual");
        assert_eq!(doc["provenance"]["7160380"]["tail"], "有4加油");
        // 同名再定案（无证据 ⇒ manual）覆盖更新，不重复建键。
        alias_provenance_merge(&mut doc, 7_160_380, "加油", "manual", "manual", "2026-10-28 22:00", None);
        assert_eq!(doc["provenance"].as_object().unwrap().len(), 1);
        assert_eq!(doc["provenance"]["7160380"]["tier"], "manual");
        assert!(doc["provenance"]["7160380"].get("tail").is_none());
    }

    /// CORR-RECOG-021 写侧闸语义（观测 vs 人工通道分离）：
    /// 有名且异名 ⇒ 观测不得覆盖（skipped-conflict）——此语义在
    /// `skill_alias_observe` 的既有名分支，纯 JSON 判据在此单测固化。
    #[test]
    fn alias_observe_gate_semantics() {
        // 同名 ⇒ confirmed（无写）；异名 ⇒ skipped-conflict（无写）；
        // 无名 ⇒ 经 alias_resolve_merge 定案（缺口填补）。
        let doc = serde_json::json!({ "aliases": { "200002": "GM不死" } });
        let existing = doc["aliases"]["200002"].as_str().map(str::to_string);
        assert_eq!(existing.as_deref(), Some("GM不死"));
        let name_same = "GM不死";
        assert_eq!(existing.as_deref(), Some(name_same)); // → confirmed
        let name_diff = "别的名";
        assert_ne!(existing.as_deref(), Some(name_diff)); // → skipped-conflict
        let mut doc2 = serde_json::json!({ "unresolved": { "3930": "待认定" } });
        assert!(doc2["aliases"].get("3930").is_none()); // → 无名，走 merge
        alias_resolve_merge(&mut doc2, 3930, "观测射击");
        assert_eq!(doc2["aliases"]["3930"], "观测射击");
    }

    /// 事件名 = 契约单源（B1 接缝 `assistantProtocolSeam.ts` 监听同名）。
    #[test]
    fn event_name_matches_contract() {
        assert_eq!(EVENT_PROTOCOL_FEED, "assistant://protocol-feed");
    }

    /// `status` 载荷字段名逐字对齐总清单 §3.1（驼峰），且无 `evidence` 占位。
    #[test]
    fn status_payload_field_names_match_contract() {
        let payload = ProtocolFeedPayload::status(
            CaptureStatus::Degraded,
            Some("未找到数据组件".to_string()),
        );
        let v = serde_json::to_value(&payload).expect("serialize");
        assert_eq!(v["kind"], "status");
        assert_eq!(v["status"], "degraded");
        assert_eq!(v["degradedReason"], "未找到数据组件");
        // status 事件无协议帧 ⇒ 一律 null（禁伪造帧钟 / 禁 0 占位，L1-019）。
        assert!(v["myWhitelistJson"].is_null());
        assert!(v["enemyWhitelistJson"].is_null());
        assert!(v["tWallUsec"].is_null());
        assert!(v["turnHint"].is_null());
        // PENDING-B2-3：保留名不得出现。
        assert!(v.get("evidence").is_none());
    }

    /// `lineup_whitelist` 载荷不带 `status` / `degradedReason`（契约中可选）。
    /// 2026-11-14 补第 5 参（enterLineupJson，54e7ec5bf 局12 新增；本测试此前漏跟，
    /// cargo check 不编译 #[cfg(test)] 故未暴露——面板真值回放闸以 cargo test 编译时抓到）。
    #[test]
    fn lineup_payload_omits_status_fields() {
        let payload = ProtocolFeedPayload::lineup_whitelist(
            Some("[[\"甲\",\"乙\"]]".to_string()),
            None,
            1_700_000_000_000_000,
            None,
            None,
        );
        let v = serde_json::to_value(&payload).expect("serialize");
        assert_eq!(v["kind"], "lineup_whitelist");
        assert_eq!(v["myWhitelistJson"], "[[\"甲\",\"乙\"]]");
        assert!(v["enemyWhitelistJson"].is_null());
        assert_eq!(v["tWallUsec"], 1_700_000_000_000_000u64);
        assert!(v.get("status").is_none());
        assert!(v.get("degradedReason").is_none());
    }

    /// ADR-260 P0-3：`starter_lineup` 载荷携带敌侧名单（0x3bc f29 非空时）——
    /// TS 白名单即刻含敌侧闭集，阵容界面敌方头像不再全图鉴匹配。
    #[test]
    fn starter_payload_carries_enemy_whitelist_when_visible() {
        let visible = ProtocolFeedPayload::starter_lineup(
            "[[\"迪莫\"]]".to_string(),
            Some("[[\"水灵\"]]".to_string()),
            1_700_000_000_000_000,
            None,
            None,
        );
        let v = serde_json::to_value(&visible).expect("serialize");
        assert_eq!(v["kind"], "starter_lineup");
        assert_eq!(v["myWhitelistJson"], "[[\"迪莫\"]]");
        assert_eq!(v["enemyWhitelistJson"], "[[\"水灵\"]]");

        let hidden = ProtocolFeedPayload::starter_lineup(
            "[[\"迪莫\"]]".to_string(),
            None,
            1_700_000_000_000_000,
            None,
            None,
        );
        let h = serde_json::to_value(&hidden).expect("serialize");
        assert!(h["enemyWhitelistJson"].is_null(), "大师以下不可见 ⇒ None（不猜）");
    }

    /// 状态机归一：按迁移发（未迁移不发 = 节流）+ 非 degraded 强制清空子原因。
    #[test]
    fn status_state_normalizes_and_throttles() {
        let mut state = CaptureStatusState::new();
        assert_eq!(state.current(), CaptureStatus::Idle);
        assert!(state.allows_data_events());

        assert!(state.transition_to(CaptureStatus::Running, None));
        // 同态同因 ⇒ 不发（节流）。
        assert!(!state.transition_to(CaptureStatus::Running, None));

        assert!(state.transition_to(CaptureStatus::Degraded, Some("open failed".to_string())));
        assert_eq!(state.degraded_reason(), Some("open failed"));
        assert!(!state.allows_data_events());
        assert!(!state.transition_to(CaptureStatus::Degraded, Some("open failed".to_string())));
        // 同态异因 ⇒ 发（原因升级可观测）。
        assert!(state.transition_to(CaptureStatus::Degraded, Some("reopen failed".to_string())));

        // 回 Running ⇒ 强制清空子原因（防残留）。
        assert!(state.transition_to(CaptureStatus::Running, Some("残留原因".to_string())));
        assert_eq!(state.degraded_reason(), None);
        assert!(state.allows_data_events());
        assert!(state.status_payload().degraded_reason.is_none());
    }

    // ── F-76a：修正表落盘往返 + 坏文件容错 ────────────────────────────────────
    #[test]
    fn manual_corrections_roundtrip() {
        let dir = std::env::temp_dir().join(format!("loy_corr_test_{}", std::process::id()));
        let path = dir.join("manual_corrections.json");
        let _ = std::fs::remove_file(&path);
        let mut c = ManualCorrections::default();
        c.skill_names.insert(7_151_51, "风墙".to_string());
        c.attributions.insert(
            7_050_201,
            AttributionCorrection { side: "my".to_string(), pet: "雷光骑士".to_string() },
        );
        save_corrections_at(&path, &c).expect("落盘成功");
        let loaded: ManualCorrections =
            serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(loaded.skill_names.get(&7_151_51).map(String::as_str), Some("风墙"));
        assert_eq!(loaded.attributions.get(&7_050_201).unwrap().side, "my");
        assert_eq!(loaded.attributions.get(&7_050_201).unwrap().pet, "雷光骑士");
        let _ = std::fs::remove_file(&path);
    }

    #[test]
    fn corrupted_corrections_parses_to_default() {
        let m: ManualCorrections = serde_json::from_str("{oops").unwrap_or_default();
        assert!(m.skill_names.is_empty() && m.attributions.is_empty());
        // 旧格式（无新字段）serde default 兼容：空对象可解析。
        let m2: ManualCorrections = serde_json::from_str("{}").unwrap();
        assert!(m2.skill_names.is_empty());
    }

    // ── ADR-177 D3：身份解析纯函数（对手 role id 对称消除；不猜） ─────────────
    #[test]
    fn identity_resolver_uses_opponent_role_id_symmetric_elimination() {
        assert_eq!(resolve_my_player_id(&[100, 200], Some(200)), Some(100));
        assert_eq!(resolve_my_player_id(&[100, 200], Some(100)), Some(200));
        assert_eq!(resolve_my_player_id(&[100, 100, 200], Some(200)), Some(100));
        // 对手 id 不在两组内 / 缺失 / 组数非 2 / 含 0 ⇒ 不判定。
        assert_eq!(resolve_my_player_id(&[100, 200], Some(300)), None);
        assert_eq!(resolve_my_player_id(&[100, 200], None), None);
        assert_eq!(resolve_my_player_id(&[100], Some(100)), None);
        assert_eq!(resolve_my_player_id(&[0, 100], Some(100)), None);
        assert_eq!(resolve_my_player_id(&[100, 200, 300], Some(200)), None);
    }

    /// ADR-454 D8：对手 roleId 缓存只在**本局起点之后**有效（跨局旧值 = 判反源）。
    #[test]
    fn opponent_cache_is_scoped_to_current_battle() {
        store_opponent_profile_cache(r#"{"nickname":"x","roleId":907128850}"#.to_string(), 1_000);
        assert_eq!(
            opponent_profile_role_id(Some(2_000)),
            None,
            "缓存写入早于本局起点 ⇒ 视为上一局，不参与配对"
        );
        assert_eq!(opponent_profile_role_id(Some(1_000)), Some(907128850));
        assert_eq!(opponent_profile_role_id(None), Some(907128850));
    }

    #[test]
    fn opponent_role_id_parses_only_positive() {
        assert_eq!(
            opponent_role_id_from_json(r#"{"nickname":"x","roleId":907128850}"#),
            Some(907128850)
        );
        assert_eq!(opponent_role_id_from_json(r#"{"roleId":0}"#), None);
        assert_eq!(opponent_role_id_from_json(r#"{"nickname":"x"}"#), None);
        assert_eq!(opponent_role_id_from_json(""), None);
        assert_eq!(opponent_role_id_from_json("not-json"), None);
    }

    // ── 2026-10-31 引导口径：key_missing 是「等游戏登录」，不是环境故障 ─────────
    #[test]
    fn session_shared_remembers_key_was_once_ready() {
        let s = SessionShared::new(1);
        assert!(!s.key_ready.load(Ordering::Relaxed));
        assert!(!s.had_key.load(Ordering::Relaxed));
        s.sync_key_ready(true);
        assert!(s.key_ready.load(Ordering::Relaxed));
        assert!(s.had_key.load(Ordering::Relaxed));
        // 丢钥后 key_ready 回落，但「曾采到」必须保留（keyLost 判据）。
        s.sync_key_ready(false);
        assert!(!s.key_ready.load(Ordering::Relaxed));
        assert!(s.had_key.load(Ordering::Relaxed));
    }

    #[test]
    fn key_missing_is_awaiting_login_not_failure() {
        // 组件/网卡正常、游戏还没登录：从未采到钥 + 仅 key 缺席 ⇒ 等登录（环境已就绪）。
        assert!(is_awaiting_login(
            false,
            false,
            CaptureStatus::Degraded,
            Some(pipeline::KEY_MISSING_REASON)
        ));
        // 曾采到钥后又没有 = 中途丢钥（故障），不能当成「还没开游戏」。
        assert!(!is_awaiting_login(
            false,
            true,
            CaptureStatus::Degraded,
            Some(pipeline::KEY_MISSING_REASON)
        ));
        // 已采到钥 / 读取未启动 / 真实解密失败 都不是「等登录」。
        assert!(!is_awaiting_login(true, true, CaptureStatus::Running, None));
        assert!(!is_awaiting_login(false, false, CaptureStatus::Idle, None));
        assert!(!is_awaiting_login(
            false,
            false,
            CaptureStatus::Degraded,
            Some(pipeline::DECRYPT_FAIL_REASON)
        ));
        // 其他降级原因（数据组件/回环/开流失败）必须保持故障语义。
        assert!(!is_awaiting_login(
            false,
            false,
            CaptureStatus::Degraded,
            Some("数据组件不可用")
        ));
    }
}
