#![cfg(target_os = "android")]

//! 平台受限层：TUN tee + `tun2proxy` 转发（ADR-181 AD-1）。
//!
//! 为什么是 tee 而不是流级钩子：
//! - `tun2proxy 0.7.21` 的公开入口是 `run<D: AsyncRead + AsyncWrite>(device, ...)`；
//!   在设备外面包一层即可同时拿到 c2s（read）与 s2c（write）的裸 IP 包，
//!   **不需要改内核源码，也不需要它暴露流级回调**（ADR-046 AD-6 前提保持）。
//! - 采集口径与 PC 端同源（`DLT_RAW` 裸 IP → `protocol_wire::scan_frames`），
//!   ADR-046 AD-9 已证包级与流级重组结果逐字节一致，故不构成降级。

use std::io;
use std::pin::Pin;
use std::sync::{Arc, Mutex};
use std::task::{Context, Poll};
use std::time::Instant;

use tokio::io::{AsyncRead, AsyncWrite, ReadBuf};
use tun2proxy::CancellationToken;

use crate::tap::{PacketTap, RecordOutcome, TapBatch, TapConfig, TapDirection, TapStats};

/// 批次投递回调：返回 `false` 表示未接收（通道满/已关闭）⇒ 调用方按丢弃记账。
pub type Sink = Box<dyn FnMut(TapBatch) -> bool + Send + 'static>;

/// 与 Kotlin 侧共享的运行状态（采集线程写、UI 轮询读）。
#[derive(Clone, Default)]
pub struct SharedStatus {
    inner: Arc<Mutex<StatusInner>>,
}

#[derive(Default)]
struct StatusInner {
    stats: TapStats,
    exit: Option<String>,
    /// 采集线程退出时刻（从 `start()` 起算的毫秒）；`None` = 从未退出（或仍在跑）。
    exit_at_ms: Option<u128>,
    /// 停止诊断；`None` = 从未请求过停止。
    stop: Option<StopDiag>,
}

/// 停止诊断（2026-11-25 追加）。
///
/// 为什么需要：用户报「关掉悬浮助手后悬浮球没了，但状态栏 VPN 钥匙还在，重开再关才断」。
/// 这一路的失败点可能在四处——(1) 停止指令没到服务、(2) Rust `stop` 卡住、
/// (3) tun fd 关不掉、(4) 服务销毁了但内核/管道仍持有接口。Kotlin 侧只能看到自己的阶段，
/// 采集线程本身「有没有退出、等了多久」只有这里能答，因此把它记进共享状态，
/// 由平台的 `stats_json()` 一次性读走（不新增 UniFFI 类型，避免绑定与 `.so` 不同批）。
#[derive(Clone, Debug, Default)]
pub struct StopDiag {
    /// 停止请求时刻（从 `start()` 起算的毫秒）。
    pub requested_ms: u128,
    /// 取消后是否在界内等到采集线程退出（false = 已放弃 join，线程 detach）。
    pub joined: bool,
    /// `stop()` 总等待耗时（毫秒）。
    pub wait_ms: u128,
}

/// `stop()` 的返回：平台据此判断「线程是否真的退出」，并决定是否还要强拆 tun。
#[derive(Clone, Copy, Debug, Default)]
pub struct StopOutcome {
    /// 采集线程是否已退出（false = 超过等待上限仍未退出，线程仍在持有 tun/epoll 注册）。
    pub joined: bool,
    /// 从取消到返回的耗时（毫秒）。
    pub waited_ms: u128,
}

/// 停止诊断快照（Kotlin 侧可读，见 `stats_json` 的 `stop` 字段）。
#[derive(Clone, Debug)]
pub struct StopSnapshot {
    pub requested: bool,
    pub requested_ms: u128,
    pub joined: bool,
    pub wait_ms: u128,
    pub thread_exited: bool,
    pub exited_ms: Option<u128>,
}

impl SharedStatus {
    /// `(统计, 退出原因)`；`exit` 为 `None` 表示仍在运行。
    pub fn snapshot(&self) -> (TapStats, Option<String>) {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        (guard.stats, guard.exit.clone())
    }

    /// 停止诊断快照（未请求过停止时 `requested=false`）。
    pub fn stop_snapshot(&self) -> StopSnapshot {
        let guard = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        let (requested, requested_ms, joined, wait_ms) = match &guard.stop {
            Some(d) => (true, d.requested_ms, d.joined, d.wait_ms),
            None => (false, 0, false, 0),
        };
        StopSnapshot {
            requested,
            requested_ms,
            joined,
            wait_ms,
            thread_exited: guard.exit_at_ms.is_some(),
            exited_ms: guard.exit_at_ms,
        }
    }

    fn publish(&self, stats: TapStats) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.stats = stats;
        }
    }

    fn note_exit(&self, reason: String, at_ms: u128) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.exit = Some(reason);
            guard.exit_at_ms = Some(at_ms);
        }
    }

    fn note_stop_request(&self, requested_ms: u128) {
        if let Ok(mut guard) = self.inner.lock() {
            guard.stop = Some(StopDiag {
                requested_ms,
                // 默认「未完成」；join 结束后由 `note_stop_result` 覆盖。
                joined: false,
                wait_ms: 0,
            });
        }
    }

    fn note_stop_result(&self, joined: bool, wait_ms: u128) {
        if let Ok(mut guard) = self.inner.lock() {
            if let Some(diag) = guard.stop.as_mut() {
                diag.joined = joined;
                diag.wait_ms = wait_ms;
            }
        }
    }
}

/// 透传设备：读 = c2s、写 = s2c，逐包登记后原样转发。
struct TeeDevice<D> {
    inner: D,
    tap: PacketTap,
    started: Instant,
    sink: Sink,
    status: SharedStatus,
}

impl<D> TeeDevice<D> {
    fn new(inner: D, cfg: TapConfig, sink: Sink, status: SharedStatus) -> Self {
        Self {
            inner,
            tap: PacketTap::new(cfg),
            started: Instant::now(),
            sink,
            status,
        }
    }

    fn now_usec(&self) -> u64 {
        self.started.elapsed().as_micros() as u64
    }

    fn on_packet(&mut self, dir: TapDirection, bytes: &[u8]) {
        let ts = self.now_usec();
        if self.tap.record(dir, ts, bytes) == RecordOutcome::FlushNow {
            self.flush();
        }
    }

    /// 交出当前批次并发布统计。投递失败**不重试、不阻塞**（TUN 路径不可阻塞），只记账。
    fn flush(&mut self) {
        if let Some(mut batch) = self.tap.take_batch() {
            // 只在交出时补时刻：`take_batch` 返回后 sink 之前，TUN 线程已经继续，
            // 该时刻就是「本批在采集侧被压到什么时候」的事实值（诊断/延迟上界）。
            batch.flushed_at_usec = self.now_usec();
            let packets = batch.frames.len() as u64;
            let accepted = (self.sink)(batch);
            if !accepted {
                self.tap.note_dropped(packets);
            }
        }
        self.status.publish(self.tap.stats());
    }
}

impl<D: AsyncRead + Unpin> AsyncRead for TeeDevice<D> {
    fn poll_read(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &mut ReadBuf<'_>,
    ) -> Poll<io::Result<()>> {
        let me = self.get_mut();
        let before = buf.filled().len();
        let result = Pin::new(&mut me.inner).poll_read(cx, buf);
        if let Poll::Ready(Ok(())) = &result {
            let after = buf.filled().len();
            if after > before {
                me.on_packet(TapDirection::ClientToServer, &buf.filled()[before..]);
            }
        }
        result
    }
}

impl<D: AsyncWrite + Unpin> AsyncWrite for TeeDevice<D> {
    fn poll_write(
        self: Pin<&mut Self>,
        cx: &mut Context<'_>,
        buf: &[u8],
    ) -> Poll<io::Result<usize>> {
        let me = self.get_mut();
        let result = Pin::new(&mut me.inner).poll_write(cx, buf);
        if let Poll::Ready(Ok(written)) = &result {
            if *written > 0 {
                me.on_packet(TapDirection::ServerToClient, &buf[..*written]);
            }
        }
        result
    }

    fn poll_flush(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let me = self.get_mut();
        Pin::new(&mut me.inner).poll_flush(cx)
    }

    fn poll_shutdown(self: Pin<&mut Self>, cx: &mut Context<'_>) -> Poll<io::Result<()>> {
        let me = self.get_mut();
        Pin::new(&mut me.inner).poll_shutdown(cx)
    }
}

impl<D> Drop for TeeDevice<D> {
    fn drop(&mut self) {
        // 退出前务必交出尾批，否则最后一小段包会静默丢失（L1-019）
        self.flush();
    }
}

/// 采集线程句柄。
pub struct CaptureHandle {
    token: CancellationToken,
    status: SharedStatus,
    join: Mutex<Option<std::thread::JoinHandle<()>>>,
    /// 起采时刻（诊断时间戳基线）。
    started: Instant,
}

impl CaptureHandle {
    /// 停止时等待采集线程退出的上限。
    ///
    /// **必须有界**（2026-11-25 实机「球关了 VPN 还在」）：旧实现是无界 `join.join()`，
    /// 采集线程在 `tun2proxy` 退出路径卡住时，平台停止链路被一起拖住——Kotlin 侧只能靠
    /// 4s 看门狗兜底，期间 `stopSelf` 未发、tun 未拆 ⇒ 服务与 VPN 一起常驻。
    /// 取消信号正常 <200ms 生效；超界即**放弃 join**（句柄 drop = 线程 detach），
    /// 由平台先强拆 tun、再按「线程是否真的退出」记录诊断。
    const STOP_JOIN_TIMEOUT: std::time::Duration = std::time::Duration::from_millis(1_500);

    /// 停止采集；返回线程是否在界内退出（**不再无界等待**）。
    pub fn stop(&self) -> StopOutcome {
        let t0 = Instant::now();
        self.status
            .note_stop_request(self.started.elapsed().as_millis());
        self.token.cancel();
        let handle = {
            let mut guard = self.join.lock().unwrap_or_else(|e| e.into_inner());
            guard.take()
        };
        let mut joined = true;
        if let Some(join) = handle {
            while !join.is_finished() && t0.elapsed() < Self::STOP_JOIN_TIMEOUT {
                std::thread::sleep(std::time::Duration::from_millis(20));
            }
            joined = join.is_finished();
            if joined {
                let _ = join.join();
            }
            // 未退出：JoinHandle 在此 drop ⇒ 线程 detach。GPU 无关，但线程仍持有
            // tun fd 的 epoll 注册与会话 socket，平台必须知道这件事（joined=false）。
        }
        let waited_ms = t0.elapsed().as_millis();
        self.status.note_stop_result(joined, waited_ms);
        StopOutcome { joined, waited_ms }
    }

    /// 采集线程是否仍在运行（未退出）。
    pub fn is_running(&self) -> bool {
        match &*self.join.lock().unwrap_or_else(|e| e.into_inner()) {
            Some(join) => !join.is_finished(),
            // join 已被 stop() 取走：用退出时刻判定（None = 还没退出）。
            None => self.status.stop_snapshot().exited_ms.is_none(),
        }
    }

    pub fn status(&self) -> SharedStatus {
        self.status.clone()
    }
}

/// 启动捕获：接管 VpnService 的 TUN fd，经 `tun2proxy` 直连转发，同时逐包登记。
///
/// - `fd` 的所有权由 `close_fd_on_drop` 决定（Kotlin 传 `false` 时由 VpnService 负责关闭）；
/// - `mtu` 与 `VpnService.Builder.setMtu` 必须一致（用于设备缓冲与分片假设）；
/// - **不设置** `Args::tun_fd`：fd 已由本函数包装成设备，再交给内核会重复接管。
pub fn start(
    fd: i32,
    mtu: u16,
    close_fd_on_drop: bool,
    sink: Sink,
    cfg: TapConfig,
) -> Result<CaptureHandle, String> {
    if fd < 0 {
        return Err(format!("TUN fd 非法：{fd}"));
    }
    if mtu < 576 {
        return Err(format!("MTU 非法：{mtu}（应 ≥ 576）"));
    }

    let token = CancellationToken::new();
    let thread_token = token.clone();
    let status = SharedStatus::default();
    let thread_status = status.clone();
    let started = Instant::now();
    let thread_started = started;

    let join = std::thread::Builder::new()
        .name("loy-vpn-capture".to_string())
        .spawn(move || {
            let runtime = match tokio::runtime::Builder::new_current_thread()
                .enable_all()
                .build()
            {
                Ok(runtime) => runtime,
                Err(err) => {
                    thread_status.note_exit(
                        format!("tokio runtime 创建失败：{err}"),
                        thread_started.elapsed().as_millis(),
                    );
                    return;
                }
            };

            let tee_status = thread_status.clone();
            let result: Result<usize, String> = runtime.block_on(async move {
                let mut configuration = tun::Configuration::default();
                configuration
                    .raw_fd(fd)
                    .close_fd_on_drop(close_fd_on_drop)
                    .mtu(mtu);
                let device = tun::create_as_async(&configuration)
                    .map_err(|err| format!("TUN fd 接管失败：{err}"))?;
                let tee = TeeDevice::new(device, cfg, sink, tee_status);

                let mut args = tun2proxy::Args::default();
                let proxy = tun2proxy::ArgProxy::try_from("none")
                    .map_err(|err| format!("直连模式构造失败：{err}"))?;
                args.proxy(proxy);
                // Direct：DNS 原样转发（Virtual 会返回虚拟 IP，破坏游戏连接语义）
                args.dns(tun2proxy::ArgDns::Direct);

                tun2proxy::run(tee, mtu, args, thread_token)
                    .await
                    .map_err(|err| format!("tun2proxy 退出：{err}"))
            });

            // 2026-11-25 实测（ADR-410 复现批）：`block_on` 返回后采集线程还会卡在
            // **tokio runtime 析构**（等 `spawn_blocking` 的阻塞任务，典型是 DNS
            // getaddrinfo）——实测拖到 >1.5s，使 `CaptureHandle::stop` 的有界 join
            // 报 `joined=false`，Kotlin 只能陪等，用户看到「点了关闭 1.5~2s 后 VPN
            // 钥匙才消失」，于是再点一次。这里给析构设上界（超时即放弃剩余阻塞任务；
            // 采集设备已在上方 `run` 返回时 drop），把停止延迟压回亚秒级。
            // 耗时写进 exit 原因，下一次判读时能直接看出析构是否又变慢。
            let shutdown_started = Instant::now();
            runtime.shutdown_timeout(std::time::Duration::from_millis(300));
            let shutdown_ms = shutdown_started.elapsed().as_millis();

            match result {
                // 注意 ADR-046 AD-8：返回值是「取消瞬间在途会话数」，不是累计会话数
                Ok(sessions) => thread_status.note_exit(
                    format!("已停止（退出时在途会话数={sessions}，runtime 析构 {shutdown_ms}ms）"),
                    thread_started.elapsed().as_millis(),
                ),
                Err(reason) => thread_status.note_exit(
                    format!("{reason}（runtime 析构 {shutdown_ms}ms）"),
                    thread_started.elapsed().as_millis(),
                ),
            }
        })
        .map_err(|err| format!("采集线程创建失败：{err}"))?;

    Ok(CaptureHandle {
        token,
        status,
        join: Mutex::new(Some(join)),
        started,
    })
}
