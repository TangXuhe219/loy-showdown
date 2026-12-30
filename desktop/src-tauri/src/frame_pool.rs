//! 持久 WGC 帧池（批7 · 2026-09-22，<100ms 抓帧的最后一步）。
//!
//! xcap `capture_image()` 每次调用重建 WGC 会话（item+pool+session ~300ms）；本模块
//! 常驻三者（FreeThreaded 帧池，无回调线程），取帧 = `TryGetNextFrame`（~5-20ms）。
//! 失败安全：任何错误 → `capture_latest` 返回 None，调用方回退 xcap 旧路径。
//! 光标捕获关闭（SetIsCursorCaptureEnabled(false)，防光标入帧污染 OCR）。
//! 线程安全：所有访问经 POOL 互斥串行；COM 指针跨线程持有由 SendState 显式担保
//!（FreeThreaded 帧池本身支持多线程访问，锁内串行进一步收紧）。
use std::sync::Mutex;
use windows::core::{Interface, BOOL};
use windows::Graphics::Capture::{
    Direct3D11CaptureFramePool, GraphicsCaptureItem, GraphicsCaptureSession,
};
use windows::Graphics::DirectX::DirectXPixelFormat;
use windows::Graphics::DirectX::Direct3D11::IDirect3DDevice;
use windows::Graphics::DirectX::Direct3D11::IDirect3DSurface;
use windows::Graphics::SizeInt32;
use windows::Win32::Foundation::HWND;
use windows::Win32::Graphics::Direct3D::{D3D_DRIVER_TYPE, D3D_DRIVER_TYPE_HARDWARE, D3D_DRIVER_TYPE_WARP};
use windows::Win32::Graphics::Direct3D11::{
    D3D11CreateDevice, ID3D11Device, ID3D11Texture2D, D3D11_BOX, D3D11_CPU_ACCESS_READ,
    D3D11_CREATE_DEVICE_BGRA_SUPPORT, D3D11_CREATE_DEVICE_FLAG, D3D11_MAP_READ,
    D3D11_MAPPED_SUBRESOURCE, D3D11_SDK_VERSION, D3D11_TEXTURE2D_DESC, D3D11_USAGE_STAGING,
};
use windows::Win32::Graphics::Dxgi::Common::DXGI_FORMAT_B8G8R8A8_UNORM;
use windows::Win32::System::WinRT::Direct3D11::{
    CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess,
};
use windows::Win32::System::WinRT::Graphics::Capture::IGraphicsCaptureItemInterop;
use windows::Win32::UI::WindowsAndMessaging::{GetWindowTextW, IsWindowVisible};

/// 非游戏渲染窗口类名（小写）——一律不作为取帧目标。
///
/// ★ 2026-11-14 局15 取证：游戏 exe 会挂一个**控制台/宿主窗口**
/// （`ConsoleWindowClass` / `CASCADIA_HOSTING_WINDOW_CLASS`，标题或 exe 名可含
/// `NRC-Win64-Shipping`），客户区是 Windows 默认小尺寸——日志实测取帧尺寸只有
/// 640×480 / 800×600 / 1152×864，**从来没有 1920×1080**。局13 的「取客户区最大者」
/// 仍会选中它（主渲染窗口在受保护进程里，exe 名查询可能失败、标题也不含 needle），
/// 于是 `CalibrationGeometryMismatchError` 持续、横幅/对拍/视觉证据全链失效。
pub fn is_non_game_window_class(class_lower: &str) -> bool {
    matches!(
        class_lower,
        "consolewindowclass"
            | "cascadia_hosting_window_class"
            | "windows.ui.core.corewindow"
            | "applicationframeinputsinkwindow"
            | "ime"
    )
}

/// 窗口类名（小写；失败返回空串）。
pub fn window_class_of(hwnd: HWND) -> String {
    use windows::Win32::UI::WindowsAndMessaging::GetClassNameW;
    let mut buf = [0u16; 256];
    let n = unsafe { GetClassNameW(hwnd, &mut buf) };
    if n <= 0 {
        return String::new();
    }
    windows::core::HSTRING::from_wide(&buf[..n as usize])
        .to_string_lossy()
        .to_lowercase()
}


struct PoolState {
    hwnd: HWND,
    /// 建池（或上次 Recreate）时的目标尺寸——**仅尺寸变化才 Recreate**（每次调用
    /// 都 Recreate 会不断重置帧缓冲，TryGetNextFrame 永远等不到帧）。
    size_used: SizeInt32,
    device: ID3D11Device,
    rt_device: IDirect3DDevice,
    pool: Direct3D11CaptureFramePool,
    session: GraphicsCaptureSession,
    item: GraphicsCaptureItem,
}

/// COM 指针集跨线程持有（锁内串行访问；FreeThreaded 帧池 API 线程安全）。
struct SendState(PoolState);
unsafe impl Send for SendState {}

static POOL: Mutex<Option<SendState>> = Mutex::new(None);

/// 「画面识别」总开关（ADR-437 · 2026-12-01）。
///
/// `false` = 纯协议模式：本模块与 xcap 兜底路径一律拒绝取帧，且开关关闭的同一调用内
/// 释放常驻帧池——`GraphicsCaptureSession` 随 `PoolState` 析构而关闭，Windows 11 沿被
/// 采集窗口外沿画的**黄色「正在被采集」边框**随之消失。
///
/// 为什么闸设在这里（而不是只在前端）：WGC 采集入口分散在帧池 / xcap 兜底 / ROI 直采 /
/// 脉冲 watcher 四五条链，前端拦不干净（任何一条漏网都会把黄框重新点亮）。本模块是所有
/// 帧池路径的唯一收口点，xcap 兜底由 `lib.rs::capture_frame_pool_first` 同口径拦截（L1-016）。
static VISION_CAPTURE_ENABLED: std::sync::atomic::AtomicBool =
    std::sync::atomic::AtomicBool::new(true);

/// 当前是否允许读取游戏画面（缺省 true；设置页「画面识别」开关写入）。
pub fn vision_capture_enabled() -> bool {
    VISION_CAPTURE_ENABLED.load(std::sync::atomic::Ordering::Relaxed)
}

/// 设置画面识别总开关；关闭时立即释放采集会话（黄框随会话关闭消失）。
///
/// 注意：这里**不能**在持有 `POOL` 锁的路径里调用（`invalidate` 会再取同一把锁）——
/// 当前调用方只有设置命令与启动初始化，均在锁外。
pub fn set_vision_capture_enabled(enabled: bool) {
    VISION_CAPTURE_ENABLED.store(enabled, std::sync::atomic::Ordering::Relaxed);
    if !enabled {
        invalidate();
    }
}

fn create_d3d_device() -> Result<ID3D11Device, String> {
    unsafe {
        let mut device = None;
        let attempts: [(D3D_DRIVER_TYPE, D3D11_CREATE_DEVICE_FLAG); 3] = [
            (D3D_DRIVER_TYPE_HARDWARE, D3D11_CREATE_DEVICE_BGRA_SUPPORT),
            (
                D3D_DRIVER_TYPE_HARDWARE,
                D3D11_CREATE_DEVICE_FLAG(D3D11_CREATE_DEVICE_BGRA_SUPPORT.0 | 0x20),
            ),
            (D3D_DRIVER_TYPE_WARP, D3D11_CREATE_DEVICE_BGRA_SUPPORT),
        ];
        for (driver, flags) in attempts {
            if D3D11CreateDevice(
                None::<&windows::Win32::Graphics::Dxgi::IDXGIAdapter>,
                driver,
                windows::Win32::Foundation::HMODULE::default(),
                flags,
                None,
                D3D11_SDK_VERSION,
                Some(&mut device),
                None,
                None,
            )
            .is_ok()
            {
                if let Some(d) = device {
                    return Ok(d);
                }
            }
        }
        Err("帧池[D3D11CreateDevice 全档失败]".to_string())
    }
}

fn create_item(hwnd: HWND) -> Result<GraphicsCaptureItem, String> {
    unsafe {
        let interop: IGraphicsCaptureItemInterop =
            windows::core::factory::<GraphicsCaptureItem, IGraphicsCaptureItemInterop>()
                .map_err(|e| format!("帧池[interop]: {e}"))?;
        interop
            .CreateForWindow::<GraphicsCaptureItem>(hwnd)
            .map_err(|e| format!("帧池[CreateForWindow]: {e}"))
    }
}

fn build_pool(hwnd: HWND) -> Result<PoolState, String> {
    let d3d = create_d3d_device()?;
    let dxgi: windows::Win32::Graphics::Dxgi::IDXGIDevice = d3d
        .cast()
        .map_err(|e| format!("帧池[cast-dxgi]: {e}"))?;
    let inspectable = unsafe { CreateDirect3D11DeviceFromDXGIDevice(&dxgi) }
        .map_err(|e| format!("帧池[wrap-device]: {e}"))?;
    let rt_device: IDirect3DDevice = inspectable
        .cast()
        .map_err(|e| format!("帧池[cast-rt]: {e}"))?;
    let item = create_item(hwnd)?;
    let size = item.Size().map_err(|e| format!("帧池[Size]: {e}"))?;
    let pool = Direct3D11CaptureFramePool::CreateFreeThreaded(
        &rt_device,
        DirectXPixelFormat::B8G8R8A8UIntNormalized,
        2,
        size,
    )
    .map_err(|e| format!("帧池[CreateFreeThreaded]: {e}"))?;
    let session = pool
        .CreateCaptureSession(&item)
        .map_err(|e| format!("帧池[session]: {e}"))?;
    let _ = session.SetIsCursorCaptureEnabled(false);
    session
        .StartCapture()
        .map_err(|e| format!("帧池[Start]: {e}"))?;
    Ok(PoolState {
        hwnd,
        size_used: size,
        device: d3d,
        rt_device,
        pool,
        session,
        item,
    })
}

fn surface_to_texture(surface: &IDirect3DSurface) -> Result<ID3D11Texture2D, String> {
    let access: IDirect3DDxgiInterfaceAccess = surface
        .cast()
        .map_err(|e| format!("帧池[cast-surface]: {e}"))?;
    unsafe { access.GetInterface::<ID3D11Texture2D>() }.map_err(|e| format!("帧池[GetInterface]: {e}"))
}

fn frame_to_rgba(
    device: &ID3D11Device,
    surface: &IDirect3DSurface,
) -> Result<(Vec<u8>, u32, u32), String> {
    let tex = surface_to_texture(surface)?;
    let mut desc = D3D11_TEXTURE2D_DESC::default();
    unsafe { tex.GetDesc(&mut desc) };
    let (w, h) = (desc.Width, desc.Height);
    let staging_desc = D3D11_TEXTURE2D_DESC {
        Usage: D3D11_USAGE_STAGING,
        BindFlags: Default::default(),
        CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
        MiscFlags: Default::default(),
        Format: DXGI_FORMAT_B8G8R8A8_UNORM,
        Width: w,
        Height: h,
        MipLevels: 1,
        ArraySize: 1,
        SampleDesc: windows::Win32::Graphics::Dxgi::Common::DXGI_SAMPLE_DESC {
            Count: 1,
            Quality: 0,
        },
    };
    let mut staging = None;
    unsafe {
        device
            .CreateTexture2D(&staging_desc, None, Some(&mut staging))
            .map_err(|e| format!("帧池[staging]: {e}"))?;
    }
    let staging = staging.ok_or("帧池[staging-null]")?;
    let ctx = unsafe { device.GetImmediateContext() }
        .map_err(|e| format!("帧池[ctx]: {e}"))?;
    unsafe {
        windows::Win32::Graphics::Direct3D11::ID3D11DeviceContext::CopyResource(
            &ctx,
            &staging,
            &tex,
        );
        let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
        ctx.Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
            .map_err(|e| format!("帧池[Map]: {e}"))?;
        let row_bytes = w as usize * 4;
        let mut rgba = vec![0u8; row_bytes * h as usize];
        let src = std::slice::from_raw_parts(
            mapped.pData as *const u8,
            mapped.RowPitch as usize * h as usize,
        );
        // BGRA→RGBA：按行平铺写预分配缓冲（2026-12-30 音频卡顿缓解②）。旧实现逐像素
        // `extend_from_slice(&[b,g,r,a])`（每像素一次临时数组构造 + 追加），哨兵 200ms 档
        // 全帧（约 2.3M 像素）每拍白付一截 CPU；平铺循环无逐像素边界检查，可被编译器
        // 自动向量化。行为不变（含 RowPitch 行距兼容）。
        for (row, dst_row) in rgba.chunks_exact_mut(row_bytes).enumerate() {
            let src_row =
                &src[row * mapped.RowPitch as usize..row * mapped.RowPitch as usize + row_bytes];
            for (dst_px, src_px) in dst_row.chunks_exact_mut(4).zip(src_row.chunks_exact(4)) {
                dst_px[0] = src_px[2]; // B→R
                dst_px[1] = src_px[1]; // G 不动
                dst_px[2] = src_px[0]; // R→B
                dst_px[3] = src_px[3]; // A 不动
            }
        }
        ctx.Unmap(&staging, 0);
        Ok((rgba, w, h))
    }
}

/// 拿到帧后追加的「新帧稳定窗」：在此窗内若更新帧到达则持续取而代之（排空陈旧缓冲后
/// 保证返回的是当前画面）。30ms 对 ≥30fps 渲染窗口足够盖过一整个呈现周期；不再吃满
/// 上限等待——横幅高频通道/轮询链的短帧预算敏感（2026-10-13 用户口径）。
const NEW_FRAME_SETTLE_MS: u64 = 30;

/// 取目标窗口最新一帧（窗口外框全帧 RGBA）。任何失败返回 None（调用方回退 xcap）。
/// [wait_ms]：**首帧**等待上限（池冷启动/帧未就绪）；拿到帧后仅再等 [NEW_FRAME_SETTLE_MS]。
///
/// 2026-10-13 陈旧首帧修复（用户实锤「连按 3 次热键拿到的都是旧战斗画面，第 4 次才对」）：
/// 旧实现拿到等待窗内**第一帧**即返回——无会话消费帧池时，缓冲里躺着早前 Present 的
/// 陈旧帧（WGC 池最多缓冲 2 帧），首几次截图/识别会把旧画面当「新帧」吐出。现为
/// 「立即排空缓冲取最新 + 30ms 稳定窗等更新帧」：活跃窗口 ~40ms 内返回当帧；
/// 停渲染窗口回落已缓冲帧（与旧行为一致，不再更差）；延迟对短命横幅友好。
pub fn capture_latest(hwnd: HWND, wait_ms: u32) -> Option<(Vec<u8>, u32, u32)> {
    // ADR-437：画面识别关闭时连池都不建（建池 = 开 WGC 会话 = 点亮黄框）。
    if !vision_capture_enabled() {
        return None;
    }
    let mut guard = POOL.lock().ok()?;
    if !ensure_pool_locked(&mut guard, hwnd) {
        return None;
    }
    let state = &guard.as_ref()?.0;
    let hard_deadline = std::time::Instant::now() + std::time::Duration::from_millis(wait_ms as u64);
    let mut last_err = String::new();
    let mut newest: Option<(Vec<u8>, u32, u32)> = None;
    let mut settle_deadline: Option<std::time::Instant> = None;
    loop {
        match state.pool.TryGetNextFrame() {
            Ok(frame) => match frame.Surface() {
                Ok(surface) => match frame_to_rgba(&state.device, &surface) {
                    Ok(v) => {
                        drop(frame);
                        if newest.is_none() {
                            settle_deadline =
                                Some(std::time::Instant::now() + std::time::Duration::from_millis(NEW_FRAME_SETTLE_MS));
                        }
                        newest = Some(v);
                    }
                    Err(e) => last_err = e,
                },
                Err(e) => last_err = format!("Surface: {e}"),
            },
            Err(e) => last_err = format!("TryGetNextFrame: {e}"),
        }
        let now = std::time::Instant::now();
        if let Some(sd) = settle_deadline {
            if now >= sd {
                return newest;
            }
        }
        if now >= hard_deadline {
            if let Some(v) = newest {
                return Some(v);
            }
            if !last_err.is_empty() {
                eprintln!("[capture] 帧池取帧失败：{last_err}");
                log::warn!(target: "loy::assistant", "[capture] 帧池取帧失败：{last_err}");
            } else {
                eprintln!("[capture] 帧池取帧超时（{wait_ms}ms 无帧到达）");
            }
            return None;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}

/// 锁内确保池可用：懒建（首调/换窗）+ 尺寸变化才 Recreate（WGC 要求池与目标尺寸一致，
/// 无条件重建会饿死取帧）。false = 本轮放弃（调用方回退 xcap）。
/// 从 `capture_latest` 抽出（ADR-084：ROI 直采路径与全帧路径共用同一段池维护）。
fn ensure_pool_locked(
    guard: &mut std::sync::MutexGuard<'_, Option<SendState>>,
    hwnd: HWND,
) -> bool {
    let need_rebuild = match guard.as_ref() {
        None => true,
        Some(s) => s.0.hwnd != hwnd,
    };
    if need_rebuild {
        **guard = None;
        match build_pool(hwnd) {
            Ok(p) => **guard = Some(SendState(p)),
            Err(e) => {
                eprintln!("[capture] 帧池建立失败（回退 xcap）：{e}");
                log::warn!(target: "loy::assistant", "[capture] 帧池建立失败（回退 xcap）：{e}");
                return false;
            }
        }
    }
    let state = match guard.as_ref() {
        Some(s) => &s.0,
        None => return false,
    };
    if let Ok(cur) = state.item.Size() {
        if cur.Width != state.size_used.Width || cur.Height != state.size_used.Height {
            if state
                .pool
                .Recreate(
                    &state.rt_device,
                    DirectXPixelFormat::B8G8R8A8UIntNormalized,
                    2,
                    cur,
                )
                .is_err()
            {
                return false;
            }
            // 可变借用手写：直接重组 SendState（锁内独占）。
            let old = guard.take();
            if let Some(mut s) = old {
                s.0.size_used = cur;
                **guard = Some(s);
            }
        }
    }
    true
}

/// ROI 矩形（**全帧像素**坐标；由调用方从「客户区比例」换算而来——本模块不感知客户区）。
pub struct PxRect {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

/// 取最新一帧并**只读回指定 ROI**（ADR-084 横幅/变化检测通道）。
///
/// 与 `capture_latest` 的区别：全帧路径对整窗做 CPU Map 读回（2560×1440 ≈ 14MB 逐像素
/// 转换）；本函数对每个 ROI 建小 staging 纹理、GPU 侧 `CopySubresourceRegion` 拷贝后
/// 只 Map 小图（横幅 3 ROI ≈ 几十 KB），是高频变化检测能跑进毫秒预算的前提。
///
/// 返回 `(帧宽, 帧高, 各 ROI 图)`；ROI 越界/零面积 → 对应槽位 `None`（顺序与入参一致）；
/// 抓帧失败整体 `None`（调用方回退全帧路径）。ROI 图为 RGB（BGRA 已转）。
pub fn capture_rois_latest(
    hwnd: HWND,
    wait_ms: u32,
    rois: &[PxRect],
) -> Option<(u32, u32, Vec<Option<xcap::image::RgbImage>>)> {
    // ADR-437：画面识别关闭 → 不取帧（调用方按「本帧无图」降级，不建池）。
    if !vision_capture_enabled() {
        return None;
    }
    let mut guard = POOL.lock().ok()?;
    if !ensure_pool_locked(&mut guard, hwnd) {
        return None;
    }
    let state = &guard.as_ref()?.0;
    let hard_deadline = std::time::Instant::now() + std::time::Duration::from_millis(wait_ms as u64);
    let mut last_err = String::new();
    // 同 capture_latest 的陈旧首帧修复（2026-10-13）：排空缓冲 + 30ms 新帧稳定窗——
    // 横幅高频通道对短命横幅敏感，不吃满 wait_ms。
    let mut newest: Option<(u32, u32, Vec<Option<xcap::image::RgbImage>>)> = None;
    let mut settle_deadline: Option<std::time::Instant> = None;
    loop {
        match state.pool.TryGetNextFrame() {
            Ok(frame) => match frame.Surface() {
                Ok(surface) => match surface_to_texture(&surface) {
                    Ok(tex) => {
                        let out = texture_rois_to_rgb(&state.device, &tex, rois);
                        drop(frame);
                        drop(tex);
                        // ROI 读回失败（staging/Map 层面）——立即 None 让调用方走全帧
                        // 兜底路径（对齐旧语义：不重试下一帧，同帧内失败无恢复可能）。
                        let out = match out {
                            Some(v) => v,
                            None => return None,
                        };
                        if newest.is_none() {
                            settle_deadline =
                                Some(std::time::Instant::now() + std::time::Duration::from_millis(NEW_FRAME_SETTLE_MS));
                        }
                        newest = Some(out);
                    }
                    Err(e) => last_err = e,
                },
                Err(e) => last_err = format!("Surface: {e}"),
            },
            Err(e) => last_err = format!("TryGetNextFrame: {e}"),
        }
        let now = std::time::Instant::now();
        if let Some(sd) = settle_deadline {
            if now >= sd {
                return newest;
            }
        }
        if now >= hard_deadline {
            if let Some(out) = newest {
                return Some(out);
            }
            log::warn!(target: "loy::assistant", "[capture] ROI 取帧超时：{last_err}");
            return None;
        }
        std::thread::sleep(std::time::Duration::from_millis(5));
    }
}

/// 帧纹理 → 各 ROI 小图（每 ROI 独立 staging 拷贝 + Map 读回，BGRA→RGB）。
/// 任一 ROI 失败只置该槽 `None`，不影响其余 ROI。
fn texture_rois_to_rgb(
    device: &ID3D11Device,
    tex: &ID3D11Texture2D,
    rois: &[PxRect],
) -> Option<(u32, u32, Vec<Option<xcap::image::RgbImage>>)> {
    let mut desc = D3D11_TEXTURE2D_DESC::default();
    unsafe { tex.GetDesc(&mut desc) };
    let (fw, fh) = (desc.Width, desc.Height);
    let ctx = unsafe { device.GetImmediateContext() }.ok()?;
    let mut out = Vec::with_capacity(rois.len());
    for r in rois {
        // 夹回帧内（脏值防御，与 capture_window_regions_impl 同语义）。
        let x = (r.x as u64).min(u64::from(fw.saturating_sub(1))) as u32;
        let y = (r.y as u64).min(u64::from(fh.saturating_sub(1))) as u32;
        let w = r.w.min(fw.saturating_sub(x));
        let h = r.h.min(fh.saturating_sub(y));
        if w == 0 || h == 0 {
            out.push(None);
            continue;
        }
        let staging_desc = D3D11_TEXTURE2D_DESC {
            Usage: D3D11_USAGE_STAGING,
            BindFlags: Default::default(),
            CPUAccessFlags: D3D11_CPU_ACCESS_READ.0 as u32,
            MiscFlags: Default::default(),
            Format: DXGI_FORMAT_B8G8R8A8_UNORM,
            Width: w,
            Height: h,
            MipLevels: 1,
            ArraySize: 1,
            SampleDesc: windows::Win32::Graphics::Dxgi::Common::DXGI_SAMPLE_DESC {
                Count: 1,
                Quality: 0,
            },
        };
        let mut staging = None;
        let created = unsafe {
            device
                .CreateTexture2D(&staging_desc, None, Some(&mut staging))
                .is_ok()
        };
        let Some(staging) = staging else {
            out.push(None);
            continue;
        };
        if !created {
            out.push(None);
            continue;
        }
        let region = D3D11_BOX {
            left: x,
            top: y,
            front: 0,
            right: x + w,
            bottom: y + h,
            back: 1,
        };
        unsafe {
            windows::Win32::Graphics::Direct3D11::ID3D11DeviceContext::CopySubresourceRegion(
                &ctx, &staging, 0, 0, 0, 0, tex, 0, Some(&region),
            );
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            if ctx
                .Map(&staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped))
                .is_err()
            {
                out.push(None);
                continue;
            }
            let src = std::slice::from_raw_parts(
                mapped.pData as *const u8,
                mapped.RowPitch as usize * h as usize,
            );
            let mut rgb = Vec::with_capacity((w * h * 3) as usize);
            for row in 0..h as usize {
                let line = &src[row * mapped.RowPitch as usize
                    ..row * mapped.RowPitch as usize + w as usize * 4];
                for px in line.chunks_exact(4) {
                    rgb.extend_from_slice(&[px[2], px[1], px[0]]); // BGRA→RGB
                }
            }
            ctx.Unmap(&staging, 0);
            out.push(xcap::image::RgbImage::from_raw(w, h, rgb));
        }
    }
    Some((fw, fh, out))
}

/// 帧池失效通知（窗口关闭/进程退出；下次调用自动重建）。
pub fn invalidate() {
    if let Ok(mut g) = POOL.lock() {
        *g = None;
    }
}

/// 按标题/exe 基名定位目标 HWND（EnumWindows；与 lib.rs xcap 匹配同语义子集）。
pub fn find_target_hwnd(needle_lower: &str) -> Option<HWND> {
    use windows::Win32::UI::WindowsAndMessaging::EnumWindows;
    let mut ctx = Box::new(ENUM_CTX {
        needle: needle_lower.to_string(),
        hit: None,
        hit_area: 0,
        skipped_class: 0,
        hit_class: String::new(),
        hit_title: String::new(),
        hit_size: (0, 0),
    });
    let lparam = windows::Win32::Foundation::LPARAM(&mut *ctx as *mut _ as isize);
    unsafe {
        let _ = EnumWindows(Some(enum_windows_cb), lparam);
    }
    // 选窗诊断（30s 节流）：下次实机若仍取到小窗，这行会直接给出「选中谁、排除了谁」。
    {
        use std::sync::atomic::Ordering;
        let now = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let last = LAST_SELECT_DIAG_MS.load(Ordering::Relaxed);
        if now.saturating_sub(last) > 30_000 {
            LAST_SELECT_DIAG_MS.store(now, Ordering::Relaxed);
            if ctx.hit.is_some() {
                log::info!(
                    target: "loy::assistant",
                    "[capture] 目标窗口选择：needle={} 选中 class=\"{}\" title=\"{}\" 客户区={}x{}（排除非游戏类 {} 个）",
                    needle_lower,
                    ctx.hit_class,
                    ctx.hit_title.chars().take(40).collect::<String>(),
                    ctx.hit_size.0,
                    ctx.hit_size.1,
                    ctx.skipped_class,
                );
            } else if ctx.skipped_class > 0 {
                log::warn!(
                    target: "loy::assistant",
                    "[capture] 目标窗口选择：needle={} **无可用窗口**（命中的 {} 个全是控制台/宿主类）",
                    needle_lower,
                    ctx.skipped_class,
                );
            }
        }
    }
    ctx.hit
}

/// EnumWindows 回调上下文（经 LPARAM 传递；extern "system" fn 不能捕获环境）。
struct ENUM_CTX {
    needle: String,
    /// ★ 2026-11-14 局13 取证修正：**取客户区最大的匹配窗口**，不是第一个。
    /// 游戏同时存在启动器小窗（实测 640×480）与主窗口；旧实现「首个命中即停」抓到启动器
    /// ⇒ 截图恒 640×480 ⇒ `CalibrationGeometryMismatchError` 每 3s 一次（日志 3108 次、
    /// 自 11-08 起）⇒ **横幅 OCR / 视觉对拍 / 回合动态视觉证据全链失效**。
    hit: Option<HWND>,
    hit_area: i64,
    /// 局15：被「非游戏窗口类」排除的命中窗口数（控制台/宿主窗口）——诊断用。
    skipped_class: u32,
    /// 选中窗口的类名/标题/客户区尺寸（诊断用）。
    hit_class: String,
    hit_title: String,
    hit_size: (i32, i32),
}

/// 选择诊断节流（毫秒时间戳；避免每拍刷屏）。
static LAST_SELECT_DIAG_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

unsafe extern "system" fn enum_windows_cb(
    hwnd: HWND,
    lp: windows::Win32::Foundation::LPARAM,
) -> BOOL {
    let ctx = &mut *(lp.0 as *mut ENUM_CTX);
    if !IsWindowVisible(hwnd).as_bool() {
        return BOOL::from(true);
    }
    let class = window_class_of(hwnd);
    let mut title = [0u16; 512];
    let n = GetWindowTextW(hwnd, &mut title);
    let title = windows::core::HSTRING::from_wide(&title[..n.max(0) as usize])
        .to_string_lossy()
        .to_lowercase();
    let title_hit = title.contains(&ctx.needle);
    let mut exe_hit = false;
    if !title_hit {
        let mut pid = 0u32;
        windows::Win32::UI::WindowsAndMessaging::GetWindowThreadProcessId(hwnd, Some(&mut pid));
        if pid != 0 {
            if let Some(exe) = crate::process_exe_name(pid) {
                exe_hit = exe.contains(&ctx.needle);
            }
        }
    }
    if title_hit || exe_hit {
        // 控制台/宿主/IME 类窗口不是游戏渲染面（局15：它们才是 640×480 的来源）。
        if is_non_game_window_class(&class) {
            ctx.skipped_class = ctx.skipped_class.saturating_add(1);
            return BOOL::from(true);
        }
        // 客户区面积（退化/隐藏窗口返回 0 ⇒ 自然落选）。
        let mut rect = windows::Win32::Foundation::RECT::default();
        let area = if windows::Win32::UI::WindowsAndMessaging::GetClientRect(hwnd, &mut rect).is_ok() {
            i64::from(rect.right.saturating_sub(rect.left))
                * i64::from(rect.bottom.saturating_sub(rect.top))
        } else {
            0
        };
        if area > ctx.hit_area {
            ctx.hit_area = area;
            ctx.hit = Some(hwnd);
            ctx.hit_class = class;
            ctx.hit_title = title;
            ctx.hit_size = (rect.right - rect.left, rect.bottom - rect.top);
        }
    }
    // 始终继续枚举（取最大者），不再首个命中即停。
    BOOL::from(true)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 局15：控制台/宿主类窗口必须被排除（它们才是取帧 640×480 的来源）。
    #[test]
    fn console_and_host_classes_are_not_capture_targets() {
        for class in [
            "consolewindowclass",
            "cascadia_hosting_window_class",
            "windows.ui.core.corewindow",
            "applicationframeinputsinkwindow",
            "ime",
        ] {
            assert!(is_non_game_window_class(class), "{class} 应被排除");
        }
        // 游戏/常规窗口类不得误伤（UnrealWindow 为 UE4 渲染窗；Progman 供自检用）。
        for class in ["unrealwindow", "progman", "chrome_widgetwin_1", ""] {
            assert!(!is_non_game_window_class(class), "{class} 不应被排除");
        }
    }

    /// 诊断（ignored）：把当前目标窗口（游戏）帧落盘 PNG，供人工核对 ROI/窗口选择。
    ///
    /// 运行：`cargo test --manifest-path desktop/src-tauri/Cargo.toml --lib dump_target_frame -- --ignored --nocapture`
    /// 2026-11-15 新增：局16 用户以 4:3 小窗（640×480/426×320）游玩，需要实帧确认 ROI 迁移。
    #[test]
    #[ignore = "需要游戏窗口在场；仅诊断用（落盘 _tmp_game_frame.png）"]
    fn dump_target_frame() {
        use xcap::image::{ImageBuffer, Rgba};
        let hwnd = find_target_hwnd("nrc-win64-shipping").expect("未找到游戏窗口");
        let (rgba, w, h) = capture_latest(hwnd, 2000).expect("取帧失败");
        let img: ImageBuffer<Rgba<u8>, _> = ImageBuffer::from_raw(w, h, rgba).expect("尺寸不符");
        let path = std::path::PathBuf::from(r"D:\VScodeWorkspace\loy_showdown\_tmp_game_frame.png");
        img.save(&path).expect("保存失败");
        println!("[dump] 目标窗口 {w}x{h} → {}", path.display());
    }

    /// 端到端自检（批7）：目标 = Progman（桌面窗口，恒有 DWM 合成）→ 建池 → 取帧 →
    /// 尺寸/内容非全零。验证 WGC 全链路（interop/device/pool/session/Map 读回），
    /// 不依赖游戏在跑（游戏窗口同理恒有合成）。
    #[test]
    fn frame_pool_captures_own_window() {
        let hwnd = find_target_hwnd("program manager").expect("未找到桌面窗口（Program Manager）");
        let (rgba, w, h) =
            capture_latest(hwnd, 3000).expect("帧池取帧失败（WGC 全链路自检不过）");
        assert!(w >= 300 && h >= 200, "帧尺寸异常 {w}x{h}");
        assert_eq!(rgba.len(), (w * h * 4) as usize, "RGBA 长度异常");
        let nonzero = rgba.chunks_exact(4).any(|p| (p[0] | p[1] | p[2]) != 0);
        assert!(nonzero, "帧内容全零（Map 读回失败）");
    }
}
