//! Windows 实时取流（Npcap wpcap.dll 动态加载）—— 盒子专用最小实现。
//!
//! 为什么动态加载而不是链接 pcap crate：ADR-219 的教训是「驱动/库缺失不能让整个应用起不来」；
//! 这里只在真正要采集时才 LoadLibrary，缺 Npcap 时返回可读错误（不 panic）。
//!
//! 与主应用的关系（L1-016 临时债，已登记）：desktop/src-tauri 里有一套更完整的 wpcap 适配
//! （设备描述 ANSI 解码、非阻塞自旋、breakloop 等）。盒子这一份只覆盖「枚举 + 8195 过滤 +
//! 收帧」，收敛路径 = 抽出 capture-win crate 两处共用（RM-BOX-003 前完成）。在那之前
//! 两边不得各自扩展行为（新行为先落到 protocol-wire 或本文件并同步主应用）。
//!
//! 边界：只产原始链路层帧 + 到达时刻，不解析 TCP（交给 protocol-wire::extract_tcp）。

#![allow(non_snake_case)]

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Arc;

/// 单帧回调：链路层帧 + 到达时刻（微秒）+ 该网卡的 DLT（链路层类型，回环网卡不是以太网）。
pub type FrameSink = Box<dyn FnMut(&[u8], u64, i32) + Send>;

/// 可流量采集网卡。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct IfaceInfo {
    pub name: String,
    pub description: String,
}

#[cfg(not(windows))]
pub fn list_ifaces() -> Result<Vec<IfaceInfo>, String> {
    Err("实时取流仅支持 Windows（Npcap）".to_string())
}

#[cfg(not(windows))]
pub fn start_capture(_iface: &str, _sink: FrameSink) -> Result<CaptureHandle, String> {
    Err("实时取流仅支持 Windows（Npcap）".to_string())
}

#[cfg(not(windows))]
pub struct CaptureHandle {
    stop: Arc<AtomicBool>,
}

#[cfg(not(windows))]
impl CaptureHandle {
    pub fn stop(&self) {
        self.stop.store(true, Ordering::SeqCst);
    }
}

#[cfg(windows)]
pub use windows_impl::*;

#[cfg(windows)]
mod windows_impl {
    use super::*;
    use std::ffi::{c_char, c_int, c_void, CStr, CString};
    use std::ptr;
    use std::thread::JoinHandle;

    type PcapT = *mut c_void;

    /// pcap 句柄的 Send 包装：句柄归属唯一采集线程，跨线程只做「移交所有权」。
    struct OwnedHandle(PcapT);
    // SAFETY: pcap_t 的读写都在唯一采集线程内串行进行（open/next_ex/close 同线程），
    // 这里只是把所有权从创建线程移交到采集线程，不存在并发访问。
    unsafe impl Send for OwnedHandle {}

    /// 函数指针集合：全部是 extern "C" fn（本身就是 Send/Sync），显式实现是为了让
    /// 采集线程闭包的可捕获类型明确（避免 rustc 对含裸指针签名的 fn 指针误判）。
    unsafe impl Send for Api {}
    unsafe impl Sync for Api {}

    /// Windows 的 struct timeval 用 32 位 long（不是 Linux 的 64 位 time_t）——
    /// 按 64 位读会把时间戳读成垃圾值并触发乘法溢出（实测 panic）。
    #[repr(C)]
    struct Timeval {
        tv_sec: i32,
        tv_usec: i32,
    }

    #[repr(C)]
    struct PcapPkthdr {
        ts: Timeval,
        caplen: u32,
        len: u32,
    }

    #[repr(C)]
    struct PcapIf {
        next: *mut PcapIf,
        name: *mut c_char,
        description: *mut c_char,
        addresses: *mut c_void,
        flags: u32,
    }

    #[repr(C)]
    struct BpfProgram {
        bf_len: u32,
        bf_insns: *mut c_void,
    }

    const PCAP_ERRBUF_SIZE: usize = 256;

    struct Api {
        findalldevs:
            unsafe extern "C" fn(*mut *mut PcapIf, *mut c_char) -> c_int,
        freealldevs: unsafe extern "C" fn(*mut PcapIf),
        open_live: unsafe extern "C" fn(*const c_char, c_int, c_int, c_int, *mut c_char) -> PcapT,
        compile: unsafe extern "C" fn(
            PcapT,
            *mut BpfProgram,
            *const c_char,
            c_int,
            u32,
        ) -> c_int,
        setfilter: unsafe extern "C" fn(PcapT, *mut BpfProgram) -> c_int,
        freecode: unsafe extern "C" fn(*mut BpfProgram),
        datalink: unsafe extern "C" fn(PcapT) -> c_int,
        next_ex: unsafe extern "C" fn(PcapT, *mut *mut PcapPkthdr, *mut *const u8) -> c_int,
        close: unsafe extern "C" fn(PcapT),
        geterr: unsafe extern "C" fn(PcapT) -> *const c_char,
    }

    fn load() -> Result<(&'static libloading::Library, Api), String> {
        // Npcap 默认装到 System32\Npcap；兼容模式会把 wpcap.dll 暴露到 PATH。
        let candidates = [r"C:\Windows\System32\Npcap\wpcap.dll", "wpcap.dll"];
        let mut last_error = String::from("未找到数据组件（Npcap）");
        for candidate in candidates {
            // SAFETY: 加载系统/随包安装的公开 DLL；符号布局按官方 C 头手写，调用前逐个取址。
            unsafe {
                let lib = match libloading::Library::new(candidate) {
                    Ok(lib) => lib,
                    Err(error) => {
                        last_error = format!("加载 {candidate} 失败：{error}");
                        continue;
                    }
                };
                let api = Api {
                    findalldevs: *lib.get(b"pcap_findalldevs\0").map_err(|e| e.to_string())?,
                    freealldevs: *lib.get(b"pcap_freealldevs\0").map_err(|e| e.to_string())?,
                    open_live: *lib.get(b"pcap_open_live\0").map_err(|e| e.to_string())?,
                    compile: *lib.get(b"pcap_compile\0").map_err(|e| e.to_string())?,
                    setfilter: *lib.get(b"pcap_setfilter\0").map_err(|e| e.to_string())?,
                    freecode: *lib.get(b"pcap_freecode\0").map_err(|e| e.to_string())?,
                    datalink: *lib.get(b"pcap_datalink\0").map_err(|e| e.to_string())?,
                    next_ex: *lib.get(b"pcap_next_ex\0").map_err(|e| e.to_string())?,
                    close: *lib.get(b"pcap_close\0").map_err(|e| e.to_string())?,
                    geterr: *lib.get(b"pcap_geterr\0").map_err(|e| e.to_string())?,
                };
                return Ok((Box::leak(Box::new(lib)), api));
            }
        }
        Err(last_error)
    }

    /// Npcap 的 errbuf 是系统 ANSI 码页（中文系统多为 GBK）——按 UTF-8 读会得到替换字符。
    /// 与其把乱码抛给用户，不如显式说明「原文无法解码」，并给出可操作提示。
    fn readable_error(text: &str) -> String {
        if text.contains('�') {
            "（Npcap 错误原文非 UTF-8，已省略）".to_string()
        } else {
            text.to_string()
        }
    }

    fn errbuf_text(buf: &[c_char]) -> String {
        // SAFETY: buf 是本地零初始化数组，findalldevs/open_live 写入 NUL 结尾串。
        unsafe {
            CStr::from_ptr(buf.as_ptr())
                .to_string_lossy()
                .trim()
                .to_string()
        }
    }

    pub fn list_ifaces() -> Result<Vec<IfaceInfo>, String> {
        let (_lib, api) = load()?;
        let mut head: *mut PcapIf = ptr::null_mut();
        let mut errbuf = [0 as c_char; PCAP_ERRBUF_SIZE];
        // SAFETY: 按 ddlib ABI 调用；head 由 freealldevs 释放。
        let rc = unsafe { (api.findalldevs)(&mut head, errbuf.as_mut_ptr()) };
        if rc != 0 {
            return Err(format!("枚举网卡失败：{}", errbuf_text(&errbuf)));
        }
        let mut out = Vec::new();
        let mut cursor = head;
        while !cursor.is_null() {
            // SAFETY: pcap_if 链表节点在 freealldevs 前有效。
            unsafe {
                let item = &*cursor;
                let name = if item.name.is_null() {
                    String::new()
                } else {
                    CStr::from_ptr(item.name).to_string_lossy().to_string()
                };
                let description = if item.description.is_null() {
                    String::new()
                } else {
                    CStr::from_ptr(item.description).to_string_lossy().to_string()
                };
                out.push(IfaceInfo { name, description });
                cursor = item.next;
            }
        }
        // SAFETY: head 仍由本函数持有，未释放过。
        unsafe { (api.freealldevs)(head) };
        Ok(out)
    }

    pub struct CaptureHandle {
        stop: Arc<AtomicBool>,
        join: Option<JoinHandle<()>>,
    }

    impl CaptureHandle {
        pub fn stop(&mut self) {
            self.stop.store(true, Ordering::SeqCst);
            if let Some(join) = self.join.take() {
                let _ = join.join();
            }
        }
    }

    impl Drop for CaptureHandle {
        fn drop(&mut self) {
            self.stop();
        }
    }

/// 采集线程主体（独立函数：把「跨线程所有权」集中在一处，便于审查 Send 边界）。
fn capture_loop(owned: OwnedHandle, api: Api, mut sink: FrameSink, stop: Arc<AtomicBool>) {
    let handle = owned.0;
    // 回环网卡是 DLT_NULL、部分虚拟网卡是 DLT_RAW——不能一律按以太网解（否则 0 帧）。
    let dlt = unsafe { (api.datalink)(handle) };
    while !stop.load(Ordering::SeqCst) {
        let mut header: *mut PcapPkthdr = ptr::null_mut();
        let mut data: *const u8 = ptr::null();
        // SAFETY: handle 在本线程内有效，close 在循环退出后。
        let rc = unsafe { (api.next_ex)(handle, &mut header, &mut data) };
        if rc == 0 {
            continue; // 超时：回到停止标志检查
        }
        if rc < 0 {
            break; // -1 读错误 / -2 breakloop
        }
        if header.is_null() || data.is_null() {
            continue;
        }
        // SAFETY: header 指向 pcap 内部结构，仅在下次 next_ex 前有效。
        let (caplen, ts) = unsafe {
            let h = &*header;
            let sec = h.ts.tv_sec.max(0) as u64;
            let usec = h.ts.tv_usec.max(0) as u64;
            (h.caplen as usize, sec.saturating_mul(1_000_000).saturating_add(usec))
        };
        // SAFETY: 数据缓冲长度 caplen，由 pcap 保证。
        let frame = unsafe { std::slice::from_raw_parts(data, caplen) };
        sink(frame, ts, dlt);
    }
    // SAFETY: 循环结束，句柄由本线程关闭。
    unsafe { (api.close)(handle) };
}

    pub fn start_capture(iface: &str, mut sink: FrameSink) -> Result<CaptureHandle, String> {
        let (_lib, api) = load()?;
        let device = CString::new(iface).map_err(|e| format!("网卡名非法：{e}"))?;
        let mut errbuf = [0 as c_char; PCAP_ERRBUF_SIZE];
        // 65535 snaplen / 混杂 1 / 100ms 超时：超时让停止标志最多延迟 100ms 生效。
        // SAFETY: 设备名是本地 CString，句柄由本线程 close。
        let handle = unsafe {
            (api.open_live)(device.as_ptr(), 65_535, 1, 100, errbuf.as_mut_ptr())
        };
        if handle.is_null() {
            return Err(format!(
                "打开网卡失败：{}（盒子需以管理员身份运行；请确认网卡仍存在）",
                readable_error(&errbuf_text(&errbuf))
            ));
        }
        // BPF 过滤：只收 8195，避免整网卡流量进用户态（与主应用口径一致）。
        let filter = CString::new("tcp port 8195").expect("常量过滤器");
        let mut program = BpfProgram { bf_len: 0, bf_insns: ptr::null_mut() };
        // SAFETY: handle 有效；program 由 freecode 释放。
        unsafe {
            if (api.compile)(handle, &mut program, filter.as_ptr(), 1, 0) != 0 {
                let message = CStr::from_ptr((api.geterr)(handle)).to_string_lossy().to_string();
                (api.close)(handle);
                return Err(format!("编译过滤器失败：{message}"));
            }
            let rc = (api.setfilter)(handle, &mut program);
            (api.freecode)(&mut program);
            if rc != 0 {
                let message = CStr::from_ptr((api.geterr)(handle)).to_string_lossy().to_string();
                (api.close)(handle);
                return Err(format!("设置过滤器失败：{message}"));
            }
        }

        let owned = OwnedHandle(handle);
        let stop = Arc::new(AtomicBool::new(false));
        let stop_flag = stop.clone();
        let join = std::thread::Builder::new()
            .name("loy-box-capture".to_string())
            .spawn(move || {
                // 采集线程 panic 不能静默：否则盒子一直显示 running 却再也抓不到包。
                let outcome = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                    capture_loop(owned, api, sink, stop_flag)
                }));
                if outcome.is_err() {
                    tracing::error!(
                        target: "loy::box",
                        "采集线程异常退出（panic）：请重启盒子；若持续发生请反馈日志"
                    );
                }
            })
            .map_err(|error| format!("启动采集线程失败：{error}"))?;

        Ok(CaptureHandle { stop, join: Some(join) })
    }
}


#[cfg(test)]
mod tests {
    use super::*;

    /// 无 Npcap 时应返回可读错误而不是 panic（CI 常见：没装数据组件）。
    #[test]
    fn list_ifaces_never_panics() {
        match list_ifaces() {
            Ok(list) => {
                assert!(list.iter().all(|iface| !iface.name.is_empty()));
            }
            Err(message) => assert!(!message.is_empty()),
        }
    }
}