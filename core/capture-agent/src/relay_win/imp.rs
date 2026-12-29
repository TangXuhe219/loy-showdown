//! 中继引擎平台层（ADR-587）：Windows 实现与非 Windows 诚实占位。
//!
//! 所有 unsafe 都收敛在本文件，并逐条注释安全前提（L2-015）。
//! 非 Windows 平台：全部返回显式失败/空值——中继端点在非 Windows 上如实报
//! `relay_unavailable`，不假装可用（L1-019）。
//!
//! 唯一的进程操作 = 经 UAC（ShellExecuteExW "runas"）拉起布防子进程；
//! 没有任何命令行拼接式子进程 spawn（参数由 `build_arm_command_line` 以引号规约组装）。
//! windows crate 版本 = 0.62（与 desktop/src-tauri 同主版本；以下签名按 0.62 实测对齐）。

use super::{fmt_mac, NeighborCandidate, RelayFail, RelayPlan, REASON_NO_GATEWAY, REASON_NO_TARGET};
use std::net::Ipv4Addr;
use std::path::Path;

// ---------------------------------------------------------------------------
// Windows 实现
// ---------------------------------------------------------------------------

#[cfg(windows)]
pub use windows_impl::*;

#[cfg(windows)]
mod windows_impl {
    use super::*;
    use windows::core::{HRESULT, HSTRING, PSTR, PWSTR};
    use windows::Win32::Foundation::{CloseHandle, ERROR_CANCELLED, HANDLE, WAIT_OBJECT_0};
    use windows::Win32::NetworkManagement::IpHelper::{
        GetAdaptersAddresses, GetBestRoute, GetIpInterfaceEntry, GetIpNetTable, SendARP,
        SetIpInterfaceEntry, GAA_FLAG_INCLUDE_GATEWAYS, IP_ADAPTER_ADDRESSES_LH,
        IP_ADAPTER_UNICAST_ADDRESS_LH, MIB_IPFORWARDROW, MIB_IPINTERFACE_ROW, MIB_IPNETTABLE,
    };
    use windows::Win32::Networking::WinSock::{AF_INET, SOCKADDR_IN};
    use windows::Win32::System::Threading::{
        GetProcessId, OpenProcess, WaitForSingleObject, PROCESS_SYNCHRONIZE,
    };
    use windows::Win32::UI::Shell::{
        ShellExecuteExW, SEE_MASK_NOASYNC, SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW,
    };
    use windows::Win32::UI::WindowsAndMessaging::SW_HIDE;

    /// 从 wpcap 设备名（`\Device\NPF_{GUID}`）提取 GUID 串（含花括号）。
    fn guid_from_iface(device_name: &str) -> Option<String> {
        let start = device_name.find('{')?;
        let end = device_name[start..].find('}')? + start;
        Some(device_name[start..=end].to_string())
    }

    /// 遍历本机 IPv4 适配器（GetAdaptersAddresses 官方形态：先取缓冲大小再取数据）。
    ///
    /// 返回 None = 系统调用失败（与「没有匹配适配器」区分）。
    fn with_adapters<T>(
        mut consume: impl FnMut(*mut IP_ADAPTER_ADDRESSES_LH) -> Option<T>,
    ) -> Option<T> {
        let mut size: u32 = 16 * 1024;
        let family = AF_INET.0 as u32;
        for _ in 0..4 {
            let mut buffer = vec![0u8; size as usize];
            let head = buffer.as_mut_ptr() as *mut IP_ADAPTER_ADDRESSES_LH;
            // SAFETY: head 指向 size 字节的本地缓冲；sizepointer 供系统回写所需大小。
            let rc = unsafe {
                GetAdaptersAddresses(
                    family,
                    GAA_FLAG_INCLUDE_GATEWAYS,
                    None,
                    Some(head),
                    &mut size,
                )
            };
            if rc == 0 {
                return consume(head);
            }
            if rc != 122 {
                // 122 = ERROR_BUFFER_OVERFLOW（缓冲不够，翻倍重试）；其余错误不再重试。
                return None;
            }
            if size <= buffer.len() as u32 {
                return None; // 系统没有给出更大的需求值：防自旋
            }
        }
        None
    }

    /// 按设备名找适配器指针（GUID 匹配为主；设备名无 GUID 时按友好名兜底）。
    fn find_adapter(device_name: &str) -> Option<*mut IP_ADAPTER_ADDRESSES_LH> {
        let guid = guid_from_iface(device_name);
        with_adapters(|mut cursor| {
            // SAFETY: 链表节点由系统填充，遍历在缓冲存续期内进行。
            unsafe {
                while !cursor.is_null() {
                    let adapter = &*cursor;
                    let mut matched = false;
                    match &guid {
                        Some(guid_text) => {
                            let ansi: PSTR = adapter.AdapterName;
                            if !ansi.is_null() {
                                let name = std::ffi::CStr::from_ptr(ansi.as_ptr().cast())
                                    .to_string_lossy()
                                    .to_string();
                                matched = name.contains(guid_text);
                            }
                        }
                        None => {
                            let wide: PWSTR = adapter.FriendlyName;
                            if !wide.is_null() {
                                let len = wide_len(wide);
                                let text = String::from_utf16_lossy(std::slice::from_raw_parts(
                                    wide.as_ptr(),
                                    len,
                                ));
                                matched = text == device_name;
                            }
                        }
                    }
                    if matched {
                        return Some(cursor);
                    }
                    cursor = adapter.Next;
                }
                None
            }
        })
    }

    /// UTF-16 串长度（PWSTR 无自带长度；按 0 结尾计，防御上限 4096）。
    ///
    /// SAFETY: 指针来自系统分配的适配器结构，串以 NUL 结尾（官方契约）。
    unsafe fn wide_len(text_ptr: PWSTR) -> usize {
        let mut len = 0usize;
        while *text_ptr.as_ptr().add(len) != 0 {
            len += 1;
            if len > 4096 {
                break;
            }
        }
        len
    }

    /// SOCKADDR（系统填充）→ IPv4（仅当族为 AF_INET）。
    ///
    /// SAFETY: 调用方保证 sa 指向合法 SOCKADDR（长度 ≥ SOCKADDR_IN 才可信，官方网关/单播均满足）。
    unsafe fn sockaddr_to_v4(sa: *mut windows::Win32::Networking::WinSock::SOCKADDR) -> Option<Ipv4Addr> {
        if sa.is_null() || (*sa).sa_family != AF_INET {
            return None;
        }
        let sin = &*(sa as *const SOCKADDR_IN);
        // S_addr 是网络序 u32；to_ne_bytes 按内存原样取回四字节（LE 机器成立）。
        Some(Ipv4Addr::from(sin.sin_addr.S_un.S_addr.to_ne_bytes()))
    }

    /// 适配器上第一个 IPv4 网关（GAA_FLAG_INCLUDE_GATEWAYS 保证填充）。
    fn first_gateway_v4(adapter: &IP_ADAPTER_ADDRESSES_LH) -> Option<Ipv4Addr> {
        // SAFETY: 网关链表由系统填充；节点在适配器缓冲存续期内有效。
        unsafe {
            let mut cursor = adapter.FirstGatewayAddress;
            while !cursor.is_null() {
                let node = &*cursor;
                if let Some(ip) = sockaddr_to_v4(node.Address.lpSockaddr) {
                    return Some(ip);
                }
                cursor = node.Next;
            }
            None
        }
    }

    /// SendARP 解析 IP 的 MAC（阻塞系统调用，毫秒级）。
    ///
    /// `src_hint` = 本机出口 IP（中继网卡的单播地址）：SendARP 无接口参数，
    /// 多网卡机器上不指定源 IP 会按全局最优路由选卡，可能选到虚拟网卡而解析失败
    /// （2026-12-29 实机冒烟实证：12 张网卡机器上网关解析报 67）——指定源 IP 即绑定到
    /// 拥有该地址的网卡。解析失败再回退查 ARP 邻居表（网关通常已在缓存里）。
    fn send_arp_blocking(ip: Ipv4Addr, src_hint: Option<Ipv4Addr>) -> Result<[u8; 6], String> {
        let mut mac_words = [0u32; 2]; // 8 字节，够放 6 字节 MAC
        let mut mac_len = 6u32;
        let src_raw = src_hint.map(|src| u32::from_ne_bytes(src.octets())).unwrap_or(0);
        // SAFETY: 缓冲与长度指针都指向本地变量；IPAddr 按网络序传（from_ne_bytes 取内存序）。
        let rc = unsafe {
            SendARP(u32::from_ne_bytes(ip.octets()), src_raw, mac_words.as_mut_ptr().cast(), &mut mac_len)
        };
        if rc != 0 {
            return Err(format!("ARP 解析 {ip} 失败（错误码 {rc}）"));
        }
        let bytes: Vec<u8> = mac_words.iter().flat_map(|v| v.to_ne_bytes()).collect();
        if (mac_len as usize).min(6) < 6 {
            return Err(format!("ARP 解析 {ip} 返回 MAC 长度不足（{mac_len} 字节）"));
        }
        let mut mac = [0u8; 6];
        mac.copy_from_slice(&bytes[..6]);
        Ok(mac)
    }

    /// 该适配器上的第一个单播 IPv4（SendARP 的源 IP 提示；也是它在局域网里的身份）。
    fn adapter_unicast_v4(adapter: &IP_ADAPTER_ADDRESSES_LH) -> Option<Ipv4Addr> {
        // SAFETY: 单播链表由系统填充；节点在适配器缓冲存续期内有效。
        unsafe {
            let mut uni = adapter.FirstUnicastAddress;
            while !uni.is_null() {
                if let Some(ip) = sockaddr_to_v4((*uni).Address.lpSockaddr) {
                    return Some(ip);
                }
                uni = (*uni).Next;
            }
            None
        }
    }

    /// 从 ARP 邻居表查 MAC（SendARP 失败时的兜底；网关通常常驻缓存）。
    fn mac_from_neighbor_table(ip: Ipv4Addr) -> Option<[u8; 6]> {
        let raw = u32::from_ne_bytes(ip.octets());
        let rows = arp_neighbor_rows();
        rows.into_iter().find(|(candidate, _)| *candidate == raw).map(|(_, mac)| mac)
    }

    /// 发现中继计划：适配器 → 盒 MAC → 网关 IP/MAC → 目标 MAC。
    pub fn discover_relay_plan(
        device_name: &str,
        target_ip: Ipv4Addr,
    ) -> Result<RelayPlan, RelayFail> {
        let adapter_ptr = find_adapter(device_name).ok_or_else(|| {
            RelayFail::new(None, format!("未找到与网卡匹配的适配器：{device_name}"))
        })?;
        // SAFETY: find_adapter 返回的指针在适配器缓冲存续期内有效（with_adapters 未释放）。
        let adapter = unsafe { &*adapter_ptr };
        if adapter.PhysicalAddressLength < 6 {
            return Err(RelayFail::new(
                None,
                format!("适配器 MAC 信息缺失（长度 {}）", adapter.PhysicalAddressLength),
            ));
        }
        let mut box_mac = [0u8; 6];
        box_mac.copy_from_slice(&adapter.PhysicalAddress[..6]);
        let gateway_ip = first_gateway_v4(adapter).ok_or_else(|| {
            RelayFail::new(Some(REASON_NO_GATEWAY), "该网卡没有 IPv4 网关（未连网或网口异常）")
        })?;
        // ARP 解析绑定到中继网卡（源 IP 提示），失败回退邻居表——多网卡机器必须如此，
        // 否则 SendARP 全局选卡可能落在虚拟网卡上（实机冒烟 2026-12-29 实证）。
        let src_hint = adapter_unicast_v4(adapter);
        let resolve = |ip: Ipv4Addr| match send_arp_blocking(ip, src_hint) {
            Ok(mac) => Ok(mac),
            Err(arp_error) => match mac_from_neighbor_table(ip) {
                Some(mac) => Ok(mac),
                None => Err(arp_error),
            },
        };
        let gateway_mac = resolve(gateway_ip)
            .map_err(|e| RelayFail::new(Some(REASON_NO_GATEWAY), e))?;
        let target_mac = resolve(target_ip).map_err(|e| {
            RelayFail::new(
                Some(REASON_NO_TARGET),
                format!("目标 {target_ip} 无法解析 MAC（关机 / 休眠 / 不在同一网段）：{e}"),
            )
        })?;
        Ok(RelayPlan {
            iface: device_name.to_string(),
            box_mac,
            gateway_ip,
            gateway_mac,
            target_ip,
            target_mac,
        })
    }

    /// 查询某网卡的盒 MAC（父进程侧恢复兜底重建计划用；查询失败 = None，调用方如实降级）。
    pub fn box_mac_of_iface(device_name: &str) -> Option<[u8; 6]> {
        let adapter_ptr = find_adapter(device_name)?;
        // SAFETY: 指针在适配器缓冲存续期内有效。
        let adapter = unsafe { &*adapter_ptr };
        if adapter.PhysicalAddressLength < 6 {
            return None;
        }
        let mut mac = [0u8; 6];
        mac.copy_from_slice(&adapter.PhysicalAddress[..6]);
        Some(mac)
    }

    /// 开/关中继网卡的 IPv4 转发；返回原值（撤防时恢复）。
    ///
    /// SAFETY: 行结构按官方契约「先填 Family/InterfaceIndex 再 Get，改 ForwardingEnabled 再 Set」。
    pub fn set_forwarding_on(device_name: &str, enable: bool) -> Result<bool, String> {
        let adapter_ptr =
            find_adapter(device_name).ok_or_else(|| format!("未找到网卡：{device_name}"))?;
        // SAFETY: 指针在适配器缓冲存续期内有效；IfIndex 在 Anonymous1 联合里（Alignment 分支共享内存）。
        let interface_index = unsafe { (&*adapter_ptr).Anonymous1.Anonymous.IfIndex };
        let mut row = MIB_IPINTERFACE_ROW::default();
        row.Family = AF_INET;
        row.InterfaceIndex = interface_index;
        let rc = unsafe { GetIpInterfaceEntry(&mut row) };
        if rc.0 != 0 {
            return Err(format!("读取接口转发配置失败（错误码 {}）", rc.0));
        }
        let previous = row.ForwardingEnabled;
        row.ForwardingEnabled = enable;
        let rc = unsafe { SetIpInterfaceEntry(&mut row) };
        if rc.0 != 0 {
            return Err(format!(
                "设置 IP 转发失败（错误码 {}）：需要管理员权限，或被安全策略拦截",
                rc.0
            ));
        }
        Ok(previous)
    }

    /// 盒子父进程存活监测句柄：只在「拿得到句柄且已退出」时报 dead（不误判）。
    pub struct ProcessWatch {
        handle: Option<HANDLE>,
    }

    impl ProcessWatch {
        pub fn open_parent(pid: Option<u32>) -> Self {
            let handle = pid.and_then(|pid| {
                // SAFETY: 句柄只用于 WaitForSingleObject 存活查询，用完 CloseHandle。
                match unsafe { OpenProcess(PROCESS_SYNCHRONIZE, false, pid) } {
                    Ok(handle) => Some(handle),
                    Err(_) => None,
                }
            });
            Self { handle }
        }

        pub fn is_dead(&self) -> bool {
            match self.handle {
                None => false,
                Some(process_handle) => {
                    unsafe { WaitForSingleObject(process_handle, 0) == WAIT_OBJECT_0 }
                }
            }
        }
    }

    impl Drop for ProcessWatch {
        fn drop(&mut self) {
            if let Some(process_handle) = self.handle {
                // SAFETY: 本结构独占该句柄。
                unsafe {
                    let _ = CloseHandle(process_handle);
                }
            }
        }
    }

    /// 经 UAC 提权拉起布防子进程；返回子进程 PID（拿不到 = 0，靠状态文件兜底）。
    ///
    /// 用户拒绝 UAC（ERROR_CANCELLED）与启动失败都归调用方映射 `relay_arm_failed`。
    /// 参数串由 `build_arm_command_line` 组装（引号规约 + 受控字段），本函数不拼接内容。
    pub fn spawn_elevated_arm(exe_path: &Path, params: &str) -> Result<u32, String> {
        let file = HSTRING::from(exe_path.as_os_str());
        let verb = HSTRING::from("runas");
        let args = HSTRING::from(params);
        let mut sei = SHELLEXECUTEINFOW::default();
        sei.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
        sei.fMask = SEE_MASK_NOASYNC | SEE_MASK_NOCLOSEPROCESS;
        sei.lpVerb = windows::core::PCWSTR::from_raw(verb.as_ptr());
        sei.lpFile = windows::core::PCWSTR::from_raw(file.as_ptr());
        sei.lpParameters = windows::core::PCWSTR::from_raw(args.as_ptr());
        sei.nShow = SW_HIDE.0;
        // SAFETY: sei 的 PCWSTR 都指向上方 HSTRING（调用期间存活）；fMask 请求了进程句柄。
        if let Err(error) = unsafe { ShellExecuteExW(&mut sei) } {
            let hint = if error.code() == HRESULT::from_win32(ERROR_CANCELLED.0) {
                "用户取消了管理员授权"
            } else {
                "提权启动失败（授权被拒或策略拦截）"
            };
            return Err(format!("{hint}（{error}）"));
        }
        // SAFETY: NOCLOSEPROCESS 时 hProcess 归调用方；取 PID 后立即关闭。
        let pid = unsafe {
            if sei.hProcess.is_invalid() {
                0
            } else {
                let process_pid = GetProcessId(sei.hProcess);
                let _ = CloseHandle(sei.hProcess);
                process_pid
            }
        };
        Ok(pid)
    }

    /// 读 ARP 邻居表原始行（(网络序 IP 原值, MAC)；SendARP 兜底与候选列表共用）。
    ///
    /// 表读失败/系统错误都给空列表（调用方各自降级：候选列表显示空、MAC 解析走原错误）。
    fn arp_neighbor_rows() -> Vec<(u32, [u8; 6])> {
        let mut size: u32 = 0;
        // SAFETY: 首次调用仅取所需缓冲大小（table 传 None）。
        let rc = unsafe { GetIpNetTable(None, &mut size, false) };
        if rc != 0 && rc != 122 {
            return Vec::new(); // 122 = ERROR_INSUFFICIENT_BUFFER（预期）；其余错误给空列表
        }
        if size == 0 {
            return Vec::new();
        }
        let mut buffer = vec![0u8; size as usize];
        let table = buffer.as_mut_ptr() as *mut MIB_IPNETTABLE;
        // SAFETY: table 指向 size 字节本地缓冲；行数组按 dwNumEntries 读取。
        let rc = unsafe { GetIpNetTable(Some(table), &mut size, false) };
        if rc != 0 {
            return Vec::new();
        }
        let (count, first_row) = unsafe {
            let net_table = &*table;
            (net_table.dwNumEntries as usize, net_table.table.as_ptr())
        };
        let mut out: Vec<(u32, [u8; 6])> = Vec::new();
        // SAFETY: 行由系统填充；按 dwNumEntries 上限遍历（缓冲足够容纳）。
        for index in 0..count {
            let row = unsafe { &*first_row.add(index) };
            // SAFETY: dwType 在匿名联合里；联合另一分支是枚举别名，读 u32 形安全。
            let entry_type = unsafe { row.Anonymous.dwType };
            if row.dwPhysAddrLen < 6 || row.dwAddr == 0 || entry_type == 2 {
                continue; // 无 MAC / 空 IP / invalid 表项
            }
            let take = (row.dwPhysAddrLen as usize).min(6).min(row.bPhysAddr.len());
            if take < 6 {
                continue;
            }
            let mut mac = [0u8; 6];
            mac.copy_from_slice(&row.bPhysAddr[..take]);
            if mac == [0u8; 6] {
                continue;
            }
            out.push((row.dwAddr, mac));
        }
        out
    }

    /// ARP 邻居表候选（UI 目标选择）。排除本机 IP 与无效表项。
    pub fn arp_neighbors() -> Vec<NeighborCandidate> {
        let self_ips = local_ipv4s();
        let mut out: Vec<NeighborCandidate> = arp_neighbor_rows()
            .into_iter()
            .map(|(raw_addr, mac)| {
                let ip = Ipv4Addr::from(raw_addr.to_ne_bytes());
                NeighborCandidate { ip: ip.to_string(), mac: fmt_mac(&mac) }
            })
            .filter(|candidate| {
                // 排除本机 IP 与全零 MAC（文本比较即可：候选量小）。
                candidate.mac != "00:00:00:00:00:00"
                    && self_ips.iter().all(|self_ip| self_ip.to_string() != candidate.ip)
            })
            .collect();
        out.sort_by(|a, b| a.ip.cmp(&b.ip));
        out.dedup_by(|a, b| a.ip == b.ip);
        out
    }

    /// 本机全部 IPv4（排除邻居候选中的自己）。
    fn local_ipv4s() -> Vec<Ipv4Addr> {
        let mut collected: Vec<Ipv4Addr> = Vec::new();
        with_adapters(|mut cursor| {
            // SAFETY: 链表遍历在缓冲存续期内进行。
            unsafe {
                while !cursor.is_null() {
                    let adapter = &*cursor;
                    let mut uni: *mut IP_ADAPTER_UNICAST_ADDRESS_LH = adapter.FirstUnicastAddress;
                    while !uni.is_null() {
                        if let Some(ip) = sockaddr_to_v4((*uni).Address.lpSockaddr) {
                            collected.push(ip);
                        }
                        uni = (*uni).Next;
                    }
                    cursor = adapter.Next;
                }
            }
            Some(())
        });
        collected
    }

    /// 备用：默认路由下一跳（现实现用适配器网关，更贴中继网卡；多网卡排查时用）。
    #[allow(dead_code)]
    fn default_route_next_hop() -> Option<(Ipv4Addr, u32)> {
        let mut row = MIB_IPFORWARDROW::default();
        // SAFETY: 行结构由系统填充；目标 0.0.0.0 = 默认路由。
        let rc = unsafe { GetBestRoute(0, None, &mut row) };
        if rc != 0 {
            return None;
        }
        Some((Ipv4Addr::from(row.dwForwardNextHop.to_ne_bytes()), row.dwForwardIfIndex))
    }
}

// ---------------------------------------------------------------------------
// 非 Windows 占位（诚实失败，不假装可用）
// ---------------------------------------------------------------------------

#[cfg(not(windows))]
pub fn discover_relay_plan(_iface: &str, _target_ip: Ipv4Addr) -> Result<RelayPlan, RelayFail> {
    Err(RelayFail::new(None, "盒子中继模式仅支持 Windows（ADR-587）"))
}

#[cfg(not(windows))]
pub fn box_mac_of_iface(_iface: &str) -> Option<[u8; 6]> {
    None
}

#[cfg(not(windows))]
pub fn set_forwarding_on(_iface: &str, _enable: bool) -> Result<bool, String> {
    Err("盒子中继模式仅支持 Windows（ADR-587）".to_string())
}

#[cfg(not(windows))]
pub struct ProcessWatch;

#[cfg(not(windows))]
impl ProcessWatch {
    pub fn open_parent(_pid: Option<u32>) -> Self {
        Self
    }

    pub fn is_dead(&self) -> bool {
        false
    }
}

#[cfg(not(windows))]
pub fn spawn_elevated_arm(_exe: &Path, _params: &str) -> Result<u32, String> {
    Err("盒子中继模式仅支持 Windows（ADR-587）".to_string())
}

#[cfg(not(windows))]
pub fn arp_neighbors() -> Vec<NeighborCandidate> {
    Vec::new()
}
