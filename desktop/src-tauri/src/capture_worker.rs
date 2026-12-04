//! 采集进程隔离（ADR-449 D1）。
//!
//! **背景**：Npcap 的读线程可能永久卡在内核（实机 4/4 僵尸均对应
//! 「采集线程未在 3000ms 内退出」）。只要采集线程还在主进程里，进程退出就必须等它，
//! 任何用户态兜底都救不了。本模块把 pcap 的 open/read/stats 搬到**可丢弃的子进程**：
//!
//! - worker（同 exe，`--capture-worker` 常量开关）：只开句柄、读帧、读驱动统计，
//!   帧经**命名管道**回主进程；不初始化 Tauri/WebView2。
//! - 主进程 `RemoteCapture`：与 `LiveCapture` 相同的读接口（`next_borrowed` / `stats` /
//!   `dlt` / `nonblocking`），采集线程骨架不变；停止 = `TerminateProcess(worker)`，
//!   **主进程永不 join worker**。worker 卡死时它自己变僵尸，但无 WebView2/profile，无害。
//!
//! **传参安全**：子进程命令行只有「当前 exe 的带引号绝对路径 + 常量开关」，不含任何
//! 变量/用户输入；网卡名 / snaplen 由主进程在管道连接后经 config 消息下发。管道名按
//! 「主进程 pid」推导：主进程用自身 pid，worker 用父进程 pid（Toolhelp 查）。
//!
//! 管道为双向字节流，双方消息格式一致：`[kind:u8][len:u32 LE][payload:len]`
//! - worker → 主：
//!   - 1 frame：payload = `ts_usec:u64 LE` + 原始帧字节
//!   - 2 stats：payload = 3 × `u32 LE`（`u32::MAX` = 驱动不支持/未知，不猜 0）
//!   - 3 log：payload = `level:u8`（0=info,1=warn,2=error）+ UTF-8 文本
//!   - 4 started：payload = `dlt:i32 LE` + `nonblocking:u8`
//! - 主 → worker：
//!   - 10 config：payload = `iface_len:u32 LE` + iface UTF-8 + `snaplen:u32 LE`
//!
//! 边界：
//! - 主进程用 `PeekNamedPipe` 轮询（非阻塞），每轮最多读一条消息；采集线程仍是「短读 + sleep」
//!   结构，退出标志检查节奏不变（`READ_POLL_MS`）。
//! - 回退开关 `LOY_CAPTURE_INPROC=1`：临时进程内采集（仅调试；该模式会重现僵尸，不用于发版）。
//! - 管道仅本机、`PIPE_REJECT_REMOTE_CLIENTS`；不带任何鉴权数据。

use std::io::{Read, Write};

use crate::assistant_protocol_capture::{FrameView, LiveCapture, ProtocolEnvError};

/// worker 模式常量开关（唯一子进程参数；无值）。
pub const WORKER_FLAG: &str = "--capture-worker";

const KIND_FRAME: u8 = 1;
const KIND_STATS: u8 = 2;
const KIND_LOG: u8 = 3;
const KIND_STARTED: u8 = 4;
const KIND_CONFIG: u8 = 10;

/// 上一次 open 遗留的 server 句柄（未进入 File 所有权前）。
///
/// 为什么需要：accept 超时/失败的路径会泄漏一个阻塞在 `ConnectNamedPipe` 的线程，
/// 它持有同名管道 ⇒ 下次 open 若从 seq=0 起会撞名，worker 还可能连到旧 server 上。
/// open 开始时先关闭它（让旧 accept 线程返回），保证新会话拿到干净管道。
static LAST_SERVER: std::sync::OnceLock<std::sync::Mutex<Option<usize>>> =
    std::sync::OnceLock::new();

fn last_server_slot() -> &'static std::sync::Mutex<Option<usize>> {
    LAST_SERVER.get_or_init(|| std::sync::Mutex::new(None))
}

/// 当前进程是否 worker 调用（main.rs 最早分支，避免任何 Tauri 初始化）。
pub fn is_worker_invocation() -> bool {
    std::env::args().any(|a| a == WORKER_FLAG)
}

// ── ADR-451 D4：worker 生命周期黑匣子（panic/exit 原因落盘） ──

/// worker 取证目录（与主进程日志同根；worker 不初始化 tauri-plugin-log，故单独写）。
fn log_dir() -> Option<std::path::PathBuf> {
    std::env::var("LOCALAPPDATA")
        .ok()
        .map(|p| std::path::PathBuf::from(p).join("com.loyshowdown.desktop").join("logs"))
}

fn append_log(file: &str, line: &str) {
    use std::io::Write;
    let Some(dir) = log_dir() else { return };
    let path = dir.join(file);
    let _ = std::fs::create_dir_all(&dir);
    if path.metadata().map(|m| m.len() > 1024 * 1024).unwrap_or(false) {
        let _ = std::fs::write(&path, b"");
    }
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(&path) {
        let _ = writeln!(f, "{line}");
    }
}

fn now_ms() -> u128 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0)
}

fn install_worker_panic_hook() {
    let prev = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let line = format!("[{}] pid={} panic={info}", now_ms(), std::process::id());
        append_log("worker_panic.log", &line);
        eprintln!("{line}");
        prev(info);
    }));
}

/// worker 唯一退出点：落盘 exit 原因后再退（panic 之外的路径都有 reason）。
fn worker_exit(code: i32, reason: &str) -> ! {
    append_log(
        "worker_exit.log",
        &format!("[{}] pid={} code={code} reason={reason}", now_ms(), std::process::id()),
    );
    std::process::exit(code)
}

/// 按主进程 pid 生成管道名（worker 端用父进程 pid 得到同名）。
#[cfg(windows)]
fn pipe_name_for(main_pid: u32, seq: u64) -> String {
    format!(r"\\.\pipe\loy-capture-{main_pid}-{seq}")
}

// ───────────────────────── worker 进程侧 ─────────────────────────

/// worker 入口（不返回）。
///
/// 失败路径：stderr（无控制台时丢失）+ 退出码；主进程侧会看到管道断开并降级重开。
pub fn run_worker() -> ! {
    // ADR-451 D4：worker 无 tauri-plugin-log，panic 必须落盘（此前崩溃零线索）。
    install_worker_panic_hook();
    #[cfg(not(windows))]
    {
        eprintln!("[capture-worker] 仅支持 Windows");
        worker_exit(2, "not_windows");
    }
    #[cfg(windows)]
    {
        // 父进程 pid = 主进程 pid；管道名由此推导（命令行/环境变量均不承载参数）。
        let main_pid = match parent_pid() {
            Some(p) => p,
            None => {
                eprintln!("[capture-worker] 无法确定父进程 pid");
                worker_exit(2, "parent_pid_unknown");
            }
        };
        // 同 pid 下 seq 由主进程递增；worker 逐个尝试连接。
        // 上限 32：进程内每次 RemoteCapture::open（含退避重开）都会 +1，8 次会耗尽；
        // 0.2s × 32 = 6.4s，覆盖主进程侧 10s accept 超时。
        let mut pipe = None;
        for seq in 0..32u64 {
            if let Ok(f) = connect_retry(
                &pipe_name_for(main_pid, seq),
                std::time::Duration::from_millis(200),
            ) {
                pipe = Some(f);
                break;
            }
        }
        let mut pipe = match pipe {
            Some(f) => f,
            None => {
                eprintln!("[capture-worker] 连接管道失败");
                worker_exit(3, "pipe_connect_failed");
            }
        };

        // 等 config（主进程连接后立即下发）。
        let cfg = match read_config(&mut pipe) {
            Ok(v) => v,
            Err(e) => {
                eprintln!("[capture-worker] 读取 config 失败：{e}");
                worker_exit(3, "config_read_failed");
            }
        };

        let mut live = match LiveCapture::open(&cfg.iface, cfg.snaplen) {
            Ok(v) => v,
            Err(e) => {
                let _ = send_log(&mut pipe, 2, &format!("打开网卡失败：{e}"));
                worker_exit(4, "pcap_open_failed");
            }
        };
        if send_started(&mut pipe, live.dlt, live.nonblocking).is_err() {
            worker_exit(0, "started_send_failed");
        }
        let _ = send_log(
            &mut pipe,
            0,
            &format!(
                "worker 已起采 iface='{}' dlt={} snaplen={} nonblocking={}",
                live.iface, live.dlt, live.snaplen, live.nonblocking
            ),
        );

        let mut last_stats = std::time::Instant::now();
        loop {
            match live.next_borrowed_impl() {
                Ok(Some(frame)) => {
                    if send_frame(&mut pipe, frame.ts_usec, frame.data).is_err() {
                        // 主进程已关闭管道/Terminate ⇒ 安静退出（不做任何清理动作）。
                        worker_exit(0, "pipe_closed");
                    }
                }
                Ok(None) => {
                    if live.nonblocking {
                        std::thread::sleep(std::time::Duration::from_millis(2));
                    }
                }
                Err(e) => {
                    let _ = send_log(&mut pipe, 1, &format!("读循环中断：{e}"));
                    worker_exit(5, "pcap_read_error");
                }
            }
            if last_stats.elapsed() >= std::time::Duration::from_secs(1) {
                last_stats = std::time::Instant::now();
                let (recv, drop, ifdrop) = live.stats_impl();
                let _ = send_stats(&mut pipe, recv, drop, ifdrop);
            }
        }
    }
}

#[cfg(windows)]
struct WorkerConfig {
    iface: String,
    snaplen: usize,
}

#[cfg(windows)]
fn read_config(pipe: &mut std::fs::File) -> std::io::Result<WorkerConfig> {
    let mut head = [0u8; 5];
    pipe.read_exact(&mut head)?;
    if head[0] != KIND_CONFIG {
        return Err(std::io::Error::other(format!(
            "期望 config，收到 kind={}",
            head[0]
        )));
    }
    let len = u32::from_le_bytes([head[1], head[2], head[3], head[4]]) as usize;
    if len < 8 || len > 8192 {
        return Err(std::io::Error::other("config 长度非法"));
    }
    let mut payload = vec![0u8; len];
    pipe.read_exact(&mut payload)?;
    let iface_len = u32::from_le_bytes(payload[..4].try_into().unwrap_or([0; 4])) as usize;
    if 4 + iface_len + 4 > payload.len() {
        return Err(std::io::Error::other("config iface 长度非法"));
    }
    let iface = String::from_utf8_lossy(&payload[4..4 + iface_len]).to_string();
    let snaplen = u32::from_le_bytes(
        payload[4 + iface_len..8 + iface_len]
            .try_into()
            .unwrap_or([0; 4]),
    ) as usize;
    Ok(WorkerConfig { iface, snaplen })
}

/// 父进程 pid（Toolhelp 快照查自身条目）。
#[cfg(windows)]
fn parent_pid() -> Option<u32> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    let me = std::process::id();
    unsafe {
        let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0).ok()?;
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut ok = Process32FirstW(snap, &mut entry).is_ok();
        let mut found = None;
        while ok {
            if entry.th32ProcessID == me {
                found = Some(entry.th32ParentProcessID);
                break;
            }
            ok = Process32NextW(snap, &mut entry).is_ok();
        }
        let _ = CloseHandle(snap);
        found
    }
}

// ───────────────────────── 管道编解码 ─────────────────────────

fn put_u32(buf: &mut Vec<u8>, v: u32) {
    buf.extend_from_slice(&v.to_le_bytes());
}
fn put_u64(buf: &mut Vec<u8>, v: u64) {
    buf.extend_from_slice(&v.to_le_bytes());
}

fn write_msg(out: &mut std::fs::File, kind: u8, payload: &[u8]) -> std::io::Result<()> {
    // 一次 write_all 写完整条消息：避免 header 与 payload 之间被调度切走后，主进程
    // `read_exact` 在管道上空等（主循环本应是非阻塞轮询）。
    let mut buf = Vec::with_capacity(5 + payload.len());
    buf.push(kind);
    put_u32(&mut buf, payload.len() as u32);
    buf.extend_from_slice(payload);
    out.write_all(&buf)?;
    out.flush()
}

fn send_frame(out: &mut std::fs::File, ts_usec: u64, data: &[u8]) -> std::io::Result<()> {
    let mut p = Vec::with_capacity(8 + data.len());
    put_u64(&mut p, ts_usec);
    p.extend_from_slice(data);
    write_msg(out, KIND_FRAME, &p)
}

fn send_stats(
    out: &mut std::fs::File,
    recv: Option<u32>,
    drop: Option<u32>,
    ifdrop: Option<u32>,
) -> std::io::Result<()> {
    let mut p = Vec::with_capacity(12);
    for v in [recv, drop, ifdrop] {
        put_u32(&mut p, v.unwrap_or(u32::MAX));
    }
    write_msg(out, KIND_STATS, &p)
}

fn send_log(out: &mut std::fs::File, level: u8, msg: &str) -> std::io::Result<()> {
    let mut p = Vec::with_capacity(1 + msg.len());
    p.push(level);
    p.extend_from_slice(msg.as_bytes());
    write_msg(out, KIND_LOG, &p)
}

fn send_started(out: &mut std::fs::File, dlt: i32, nonblocking: bool) -> std::io::Result<()> {
    let mut p = Vec::with_capacity(5);
    p.extend_from_slice(&dlt.to_le_bytes());
    p.push(u8::from(nonblocking));
    write_msg(out, KIND_STARTED, &p)
}

#[cfg(windows)]
fn send_config(out: &mut std::fs::File, iface: &str, snaplen: usize) -> std::io::Result<()> {
    let bytes = iface.as_bytes();
    let mut p = Vec::with_capacity(8 + bytes.len());
    put_u32(&mut p, bytes.len() as u32);
    p.extend_from_slice(bytes);
    put_u32(&mut p, snaplen as u32);
    write_msg(out, KIND_CONFIG, &p)
}

// ───────────────────────── 主进程侧 ─────────────────────────

/// `LiveCapture` 的跨进程替代：主进程只读管道，不碰 wpcap/Npcap 驱动。
///
/// `process` 为 worker 的进程句柄（CreateProcessW 返回）；`shutdown` 直接 Terminate，
/// 不等待（这是「主进程永不 join 采集线程」的落点）。
pub(crate) struct RemoteCapture {
    #[cfg(windows)]
    process: Option<windows::Win32::Foundation::HANDLE>,
    /// worker pid（主进程 stop/退出守护据此 Terminate）。
    #[cfg(windows)]
    pub(crate) worker_pid: u32,
    #[cfg(windows)]
    reader: std::fs::File,
    /// 最近一帧的 owned 缓冲（`next_borrowed` 返回借用视图）。
    buf: Vec<u8>,
    stats_cache: (Option<u32>, Option<u32>, Option<u32>),
    pub(crate) dlt: i32,
    pub(crate) snaplen: usize,
    pub(crate) nonblocking: bool,
}

impl RemoteCapture {
    /// 拉起 worker 并完成握手（阻塞；调用点 = 采集线程，与旧 `LiveCapture::open` 同位置）。
    pub(crate) fn open(iface: &str, snaplen: usize) -> Result<Self, ProtocolEnvError> {
        #[cfg(not(windows))]
        {
            let _ = (iface, snaplen);
            Err(ProtocolEnvError::new("采集 worker 仅支持 Windows"))
        }
        #[cfg(windows)]
        {
            // 先回收上一会话可能泄漏的 server 句柄（旧 accept 线程会随之返回）。
            if let Some(old) = last_server_slot()
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .take()
            {
                unsafe {
                    let _ =
                        windows::Win32::Foundation::CloseHandle(windows::Win32::Foundation::HANDLE(
                            old as *mut core::ffi::c_void,
                        ));
                }
                std::thread::sleep(std::time::Duration::from_millis(30));
            }
            // 管道名从 seq=0 起逐个尝试创建（失败=同名 server 仍存在）；
            // 不做全局递增——否则每次重开都换名，worker 端需要匹配的 seq 会无限增长。
            let mut server = None;
            let mut pipe_name = String::new();
            for seq in 0..32u64 {
                let name = pipe_name_for(std::process::id(), seq);
                match create_server(&name) {
                    Ok(h) => {
                        pipe_name = name;
                        server = Some(h);
                        break;
                    }
                    Err(_) => continue,
                }
            }
            let Some(server) = server else {
                return Err(ProtocolEnvError::new(
                    "创建采集管道失败（seq 0..32 全部被占用——上一会话可能泄漏了 accept 线程）",
                ));
            };
            // 登记（accept 成功后转 File 时清空；失败路径由本句柄 CloseHandle 后清空）。
            *last_server_slot().lock().unwrap_or_else(|e| e.into_inner()) =
                Some(server.0 as usize);

            let (worker_pid, process) = spawn_worker_process()?;

            // 等 worker 连接（带超时；worker 侧 5s 重试，主进程 10s 放弃）。
            let connected = match accept_server(server) {
                Ok(h) => {
                    // accept 成功后句柄已转交 File 所有权，登记随之清空（Drop 时由 File 关闭）。
                    *last_server_slot().lock().unwrap_or_else(|e| e.into_inner()) = None;
                    h
                }
                Err(e) => {
                    // 连接失败/超时：必须清掉 worker 与句柄，否则采集线程会挂在一个
                    // 永不连接的 accept 上（看门狗 force 重拉也救不回）。
                    *last_server_slot().lock().unwrap_or_else(|e| e.into_inner()) = None;
                    unsafe {
                        let _ = windows::Win32::System::Threading::TerminateProcess(process, 0);
                        let _ = windows::Win32::Foundation::CloseHandle(process);
                    }
                    return Err(e);
                }
            };
            let mut reader = unsafe {
                use std::os::windows::io::FromRawHandle;
                std::fs::File::from_raw_handle(connected.0)
            };
            // 下发 config（双向管道，worker 连上即读）。
            send_config(&mut reader, iface, snaplen)
                .map_err(|e| ProtocolEnvError::new(format!("下发 worker config 失败：{e}")))?;

            let mut this = Self {
                process: Some(process),
                worker_pid,
                reader,
                buf: Vec::new(),
                stats_cache: (None, None, None),
                dlt: -1,
                snaplen,
                nonblocking: false,
            };
            let deadline = std::time::Instant::now() + std::time::Duration::from_secs(120);
            loop {
                match this.read_message(true)? {
                    Some(WorkerMsg::Started { dlt, nonblocking }) => {
                        this.dlt = dlt;
                        this.nonblocking = nonblocking;
                        break;
                    }
                    Some(WorkerMsg::Log { level, msg }) => forward_log(level, &msg),
                    Some(_) => {}
                    None => {
                        if std::time::Instant::now() > deadline {
                            return Err(ProtocolEnvError::new(
                                "采集 worker 120s 未完成握手（open 挂起？）",
                            ));
                        }
                    }
                }
            }
            Ok(this)
        }
    }

    /// 读下一帧（非阻塞；无帧返回 None）。stats/log 消息在本函数内消费。
    #[cfg(windows)]
    pub(crate) fn next_borrowed(&mut self) -> Result<Option<FrameView<'_>>, ProtocolEnvError> {
        loop {
            match self.read_message(false)? {
                Some(WorkerMsg::Frame { ts_usec, data }) => {
                    self.buf.clear();
                    self.buf.extend_from_slice(&data);
                    return Ok(Some(FrameView {
                        ts_usec,
                        data: self.buf.as_slice(),
                    }));
                }
                Some(WorkerMsg::Stats { recv, drop, ifdrop }) => {
                    self.stats_cache = (recv, drop, ifdrop);
                }
                Some(WorkerMsg::Log { level, msg }) => forward_log(level, &msg),
                Some(WorkerMsg::Started { .. }) => {}
                None => return Ok(None),
            }
        }
    }

    /// 非 Windows 占位（实际不会被调用：open 已返回 Err）。
    #[cfg(not(windows))]
    pub(crate) fn next_borrowed(&mut self) -> Result<Option<FrameView<'_>>, ProtocolEnvError> {
        Err(ProtocolEnvError::new("采集 worker 仅支持 Windows"))
    }

    pub(crate) fn stats(&self) -> (Option<u32>, Option<u32>, Option<u32>) {
        self.stats_cache
    }

    /// ADR-451 D4：worker 退出码（`None` = 仍在运行/无句柄/非 Windows）。
    ///
    /// 管道断开时调用：`STILL_ACTIVE(259)` 视为未退出；其它值即 exit code，
    /// 与 worker 侧 `worker_exit.log` 的 reason 对照可判「崩溃/读错/被主进程关闭」。
    #[cfg(windows)]
    pub(crate) fn exit_code(&self) -> Option<u32> {
        use windows::Win32::Foundation::STILL_ACTIVE;
        use windows::Win32::System::Threading::GetExitCodeProcess;
        let h = self.process?;
        let mut code = 0u32;
        let ok = unsafe { GetExitCodeProcess(h, &mut code) }.is_ok();
        if ok && code == STILL_ACTIVE.0 as u32 {
            None
        } else if ok {
            Some(code)
        } else {
            None
        }
    }

    #[cfg(not(windows))]
    pub(crate) fn exit_code(&self) -> Option<u32> {
        None
    }

    /// 停采：Terminate worker（主进程不等管道/线程）。幂等。
    pub(crate) fn shutdown(&mut self) {
        #[cfg(windows)]
        if let Some(h) = self.process.take() {
            unsafe {
                let _ = windows::Win32::System::Threading::TerminateProcess(h, 0);
                let _ = windows::Win32::Foundation::CloseHandle(h);
            }
        }
    }

    /// 非阻塞读一条消息。`blocking=true` 时轮询等头（仅握手用）。
    #[cfg(windows)]
    fn read_message(&mut self, blocking: bool) -> Result<Option<WorkerMsg>, ProtocolEnvError> {
        let mut head = [0u8; 5];
        loop {
            let avail = match peek_available(&self.reader) {
                Ok(n) => n,
                Err(e) => {
                    return Err(ProtocolEnvError::new(format!(
                        "采集 worker 管道断开（{e}）——worker 已退出"
                    )))
                }
            };
            if avail < head.len() as u32 {
                if !blocking {
                    return Ok(None);
                }
                std::thread::sleep(std::time::Duration::from_millis(10));
                continue;
            }
            self.reader
                .read_exact(&mut head)
                .map_err(|e| ProtocolEnvError::new(format!("读管道头失败：{e}")))?;
            let kind = head[0];
            let len = u32::from_le_bytes([head[1], head[2], head[3], head[4]]) as usize;
            if len > self.snaplen + 8 + 4096 {
                return Err(ProtocolEnvError::new(format!(
                    "采集 worker 消息长度异常：{len}"
                )));
            }
            let mut payload = vec![0u8; len];
            if len > 0 {
                self.reader
                    .read_exact(&mut payload)
                    .map_err(|e| ProtocolEnvError::new(format!("读管道载荷失败：{e}")))?;
            }
            match kind {
                KIND_FRAME => {
                    if payload.len() < 8 {
                        return Err(ProtocolEnvError::new("frame 消息载荷过短"));
                    }
                    let ts = u64::from_le_bytes(payload[..8].try_into().unwrap_or([0; 8]));
                    return Ok(Some(WorkerMsg::Frame {
                        ts_usec: ts,
                        data: payload.split_off(8),
                    }));
                }
                KIND_STATS => {
                    if payload.len() < 12 {
                        return Err(ProtocolEnvError::new("stats 消息载荷过短"));
                    }
                    let get = |i: usize| {
                        let v = u32::from_le_bytes(
                            payload[i * 4..i * 4 + 4].try_into().unwrap_or([0; 4]),
                        );
                        if v == u32::MAX { None } else { Some(v) }
                    };
                    return Ok(Some(WorkerMsg::Stats {
                        recv: get(0),
                        drop: get(1),
                        ifdrop: get(2),
                    }));
                }
                KIND_LOG => {
                    let level = payload.first().copied().unwrap_or(0);
                    let msg = String::from_utf8_lossy(payload.get(1..).unwrap_or(&[])).to_string();
                    return Ok(Some(WorkerMsg::Log { level, msg }));
                }
                KIND_STARTED => {
                    if payload.len() < 5 {
                        return Err(ProtocolEnvError::new("started 消息载荷过短"));
                    }
                    let dlt = i32::from_le_bytes(payload[..4].try_into().unwrap_or([0; 4]));
                    return Ok(Some(WorkerMsg::Started {
                        dlt,
                        nonblocking: payload[4] != 0,
                    }));
                }
                other => {
                    return Err(ProtocolEnvError::new(format!("未知 worker 消息 kind={other}")))
                }
            }
        }
    }
}

impl Drop for RemoteCapture {
    fn drop(&mut self) {
        self.shutdown();
    }
}

enum WorkerMsg {
    Frame { ts_usec: u64, data: Vec<u8> },
    Stats { recv: Option<u32>, drop: Option<u32>, ifdrop: Option<u32> },
    Log { level: u8, msg: String },
    Started { dlt: i32, nonblocking: bool },
}

fn forward_log(level: u8, msg: &str) {
    match level {
        2 => log::error!("[protocol-capture][worker] {msg}"),
        1 => log::warn!("[protocol-capture][worker] {msg}"),
        _ => log::info!("[protocol-capture][worker] {msg}"),
    }
}

// ───────────────────────── Win32 进程/管道 ─────────────────────────

/// 拉起 worker：应用名 = 本进程 exe，命令行 = 带引号的同一路径 + 常量开关。
///
/// 安全边界：不含任何变量/用户输入——可执行路径取 `current_exe()`（本进程自身），
/// 其余参数固定；网卡名与 snaplen 走管道 config，不经过命令行。
#[cfg(windows)]
fn spawn_worker_process(
) -> Result<(u32, windows::Win32::Foundation::HANDLE), ProtocolEnvError> {
    use windows::core::{PCWSTR, PWSTR};
    use windows::Win32::System::Threading::{
        CreateProcessW, CREATE_NO_WINDOW, PROCESS_INFORMATION, STARTUPINFOW,
    };

    let exe = std::env::current_exe()
        .map_err(|e| ProtocolEnvError::new(format!("定位 worker exe 失败：{e}")))?;
    let quoted = format!("\"{}\" {}", exe.display(), WORKER_FLAG);
    let mut cmdline: Vec<u16> = quoted.encode_utf16().chain(std::iter::once(0)).collect();
    let mut si = STARTUPINFOW {
        cb: std::mem::size_of::<STARTUPINFOW>() as u32,
        ..Default::default()
    };
    let mut pi = PROCESS_INFORMATION::default();
    unsafe {
        CreateProcessW(
            PCWSTR::null(),
            Some(PWSTR(cmdline.as_mut_ptr())),
            None,
            None,
            false,
            CREATE_NO_WINDOW,
            None,
            PCWSTR::null(),
            &si,
            &mut pi,
        )
        .map_err(|e| ProtocolEnvError::new(format!("拉起采集 worker 失败：{e}")))?;
        let _ = windows::Win32::Foundation::CloseHandle(pi.hThread);
    }
    Ok((pi.dwProcessId, pi.hProcess))
}

#[cfg(windows)]
fn create_server(name: &str) -> std::io::Result<windows::Win32::Foundation::HANDLE> {
    use windows::core::HSTRING;
    use windows::Win32::Storage::FileSystem::{
        FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_ACCESS_DUPLEX,
    };
    use windows::Win32::System::Pipes::{
        CreateNamedPipeW, PIPE_READMODE_BYTE, PIPE_REJECT_REMOTE_CLIENTS, PIPE_TYPE_BYTE,
        PIPE_WAIT,
    };

    let hname = HSTRING::from(name);
    let mode = PIPE_ACCESS_DUPLEX | FILE_FLAG_FIRST_PIPE_INSTANCE;
    let pipe_mode = PIPE_TYPE_BYTE | PIPE_READMODE_BYTE | PIPE_WAIT | PIPE_REJECT_REMOTE_CLIENTS;
    let h = unsafe {
        CreateNamedPipeW(&hname, mode, pipe_mode, 1, 64 * 1024, 64 * 1024, 0, None)
    };
    if h.is_invalid() {
        return Err(std::io::Error::last_os_error());
    }
    Ok(h)
}

#[cfg(windows)]
fn accept_server(
    server: windows::Win32::Foundation::HANDLE,
) -> Result<windows::Win32::Foundation::HANDLE, ProtocolEnvError> {
    use windows::Win32::Foundation::ERROR_PIPE_CONNECTED;
    use windows::Win32::System::Pipes::ConnectNamedPipe;

    // `ConnectNamedPipe` 无超时参数：放到独立线程里等，主线程 10s 超时后 CloseHandle
    // 取消（worker 侧最多 5s 重试；两者都失败 ⇒ 返回 Err，由调用方清 worker）。
    let raw = server.0 as usize;
    let (tx, rx) = std::sync::mpsc::channel::<u8>();
    let spawned = std::thread::Builder::new()
        .name("pipe-accept".to_string())
        .spawn(move || {
            let h = windows::Win32::Foundation::HANDLE(raw as *mut core::ffi::c_void);
            let code = unsafe {
                match ConnectNamedPipe(h, None) {
                    Ok(()) => 0u8,
                    Err(e) if e.code() == ERROR_PIPE_CONNECTED.to_hresult() => 1u8,
                    Err(_) => 2u8,
                }
            };
            let _ = tx.send(code);
        });
    if spawned.is_err() {
        unsafe {
            let _ = windows::Win32::Foundation::CloseHandle(server);
        }
        return Err(ProtocolEnvError::new("启动 pipe-accept 线程失败"));
    }
    match rx.recv_timeout(std::time::Duration::from_secs(10)) {
        Ok(0) | Ok(1) => Ok(server),
        Ok(_) => {
            unsafe {
                let _ = windows::Win32::Foundation::CloseHandle(server);
            }
            Err(ProtocolEnvError::new("等待 worker 连接失败（ConnectNamedPipe 错误）"))
        }
        Err(_) => {
            // 超时：关闭 server 取消阻塞 accept；返回 Err，调用方 Terminate worker。
            unsafe {
                let _ = windows::Win32::Foundation::CloseHandle(server);
            }
            Err(ProtocolEnvError::new("等待 worker 连接超时（10s）"))
        }
    }
}

#[cfg(windows)]
fn peek_available(reader: &std::fs::File) -> std::io::Result<u32> {
    use std::os::windows::io::AsRawHandle;
    use windows::Win32::Foundation::HANDLE;
    use windows::Win32::System::Pipes::PeekNamedPipe;
    let h = HANDLE(reader.as_raw_handle());
    let mut avail = 0u32;
    unsafe {
        PeekNamedPipe(h, None, 0, None, Some(&mut avail), None)
            .map_err(|e| std::io::Error::other(e.to_string()))?;
    }
    Ok(avail)
}

#[cfg(windows)]
fn connect_retry(name: &str, timeout: std::time::Duration) -> std::io::Result<std::fs::File> {
    use std::os::windows::io::FromRawHandle;
    use windows::core::HSTRING;
    use windows::Win32::Foundation::{GENERIC_READ, GENERIC_WRITE};
    use windows::Win32::Storage::FileSystem::{
        CreateFileW, FILE_ATTRIBUTE_NORMAL, FILE_SHARE_NONE, OPEN_EXISTING,
    };

    let deadline = std::time::Instant::now() + timeout;
    let hname = HSTRING::from(name);
    loop {
        let h = unsafe {
            CreateFileW(
                &hname,
                GENERIC_READ.0 | GENERIC_WRITE.0,
                FILE_SHARE_NONE,
                None,
                OPEN_EXISTING,
                FILE_ATTRIBUTE_NORMAL,
                None,
            )
        };
        match h {
            Ok(h) => return Ok(unsafe { std::fs::File::from_raw_handle(h.0) }),
            Err(_) if std::time::Instant::now() < deadline => {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            Err(e) => return Err(std::io::Error::other(format!("CreateFileW 失败：{e}"))),
        }
    }
}

// ───────────────────────── 测试 ─────────────────────────

#[cfg(test)]
mod tests {
    use super::*;

    /// 编解码：frame 消息头 + 载荷往返（不依赖真实管道）。
    #[test]
    fn frame_message_layout() {
        let mut p = Vec::new();
        put_u64(&mut p, 123);
        p.extend_from_slice(&[9, 8, 7]);
        assert_eq!(p.len(), 11);
        assert_eq!(u64::from_le_bytes(p[..8].try_into().unwrap()), 123);
        assert_eq!(&p[8..], &[9, 8, 7]);
    }

    #[test]
    fn stats_max_means_unknown() {
        let v = u32::MAX;
        assert_eq!(if v == u32::MAX { None } else { Some(v) }, None::<u32>);
    }

    #[test]
    fn config_layout_roundtrip() {
        let mut p = Vec::new();
        put_u32(&mut p, 3);
        p.extend_from_slice(b"abc");
        put_u32(&mut p, 65535);
        assert_eq!(p.len(), 11);
        assert_eq!(u32::from_le_bytes(p[..4].try_into().unwrap()), 3);
        assert_eq!(&p[4..7], b"abc");
        assert_eq!(u32::from_le_bytes(p[7..11].try_into().unwrap()), 65535);
    }
}
