//! 悬浮球 · Win32 分层窗口 GDI 自绘（2026-09-21 第二版）。
//!
//! ## 演进史（为什么是现在这个形态）
//!
//! 1. **WebView2 球窗**（初版）：48px 的 webview。实机三连报「球后挂着一块没清干净的框」——
//!    合成面不透明白底/白闪，拖拽（OS 模态循环）后残留。结论：48px 挂件不该用浏览器画。
//! 2. **UpdateLayeredWindow 逐像素 alpha**（第一版自绘）：实机出现**黑角**（用户环境合成路径
//!    不按 per-pixel alpha 混合，alpha=0 直接上屏为黑）；补 COLORKEY 后黑角消失，但 ULW 位图
//!    与 SLWA 两套机制叠加 ⇒ 球变「纯图片」（点击/拖拽失效）。
//! 3. **本版 = 纯 GDI + COLORKEY 单一机制**（托盘图标同款，所有环境含 RDP 通用）：
//!    - 透明 = 「画成纯黑」的像素（`LWA_COLORKEY` key=纯黑 整片钥匙掉）；
//!    - 内容 = `StretchDIBits` 直画窗口 DC（GDI 路径，不经合成器）；
//!    - 命中 = colorkey 自动处理：黑像素点击穿透、球面像素接收鼠标 ⇒ 点击/拖拽天然可用。
//!
//! ## 交互口径（与历史球窗逐条对齐，禁改语义）
//!
//! - 单击（未运行）→ 开一局：目标客户端门禁 → `EV_AUTO_TOGGLE{intent:start}` + 即时截图链；
//! - 单击（运行中）→ `EV_END_CONFIRM`（浮窗弹「结束对局？」确认）；
//! - 双击 → `EV_OVERLAY_REOPEN`（复显战斗卡）；
//! - 拖动超过 [`DRAG_THRESHOLD`] 逻辑 px → 自实现移动（`SetCapture` + `SetWindowPos`）；
//! - 两态配色（灰=未运行 / 蓝=运行中）源自 `EV_AUTO_STATE`（主窗前端广播，Rust 侧订阅）。

#![cfg(windows)]

use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::{Mutex, OnceLock};

use tauri::{AppHandle, Emitter};
use windows::core::w;
use windows::Win32::Foundation::{COLORREF, HINSTANCE, HWND, LPARAM, LRESULT, POINT, RECT, WPARAM};
use windows::Win32::Graphics::Gdi::{
    GetDC, InvalidateRect, ReleaseDC, StretchDIBits, BITMAPINFO, BITMAPINFOHEADER, BI_RGB,
    DIB_RGB_COLORS, SRCCOPY,
};
use windows::Win32::UI::WindowsAndMessaging::{
    AppendMenuW, CreatePopupMenu, CreateWindowExW, DefWindowProcW, DestroyMenu, GetCursorPos,
    GetWindowRect, IsWindowVisible, LoadCursorW, PostMessageW, RegisterClassW,
    SetForegroundWindow, SetLayeredWindowAttributes, SetWindowPos, ShowWindow, TrackPopupMenu,
    CS_DBLCLKS, HTCLIENT, IDC_ARROW, LWA_COLORKEY, MF_GRAYED, MF_SEPARATOR, MF_STRING,
    SWP_NOACTIVATE, SWP_NOSIZE, SWP_NOZORDER, SW_HIDE, SW_SHOWNOACTIVATE, TPM_LEFTALIGN,
    TPM_RETURNCMD, TPM_RIGHTBUTTON, TPM_TOPALIGN, WM_LBUTTONDBLCLK, WM_LBUTTONDOWN, WM_LBUTTONUP,
    WM_MOUSEMOVE, WM_NCHITTEST, WM_NULL, WM_RBUTTONUP, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_POPUP,
};
use windows::Win32::UI::Input::KeyboardAndMouse::{ReleaseCapture, SetCapture};

use crate::assistant_overlay::{
    EV_AUTO_STATE, EV_AUTO_TOGGLE, EV_END_CONFIRM, EV_OVERLAY_BRIEF_NOTE, EV_OVERLAY_REOPEN,
    EV_TARGET_MISSING,
};

/// 球体逻辑尺寸（等于窗口尺寸，无额外留白）。
const BALL_SIZE: f64 = 48.0;
/// 停靠边距（逻辑 px）。
const BALL_MARGIN: f64 = 8.0;
/// 球心图标逻辑尺寸（对齐旧球 `BALL_ICON_SIZE = 32`）。
const BALL_ICON_SIZE: f64 = 32.0;
/// 拖动判定阈值（逻辑 px；对齐旧球 `BALL_DRAG_THRESHOLD = 10`）。
const DRAG_THRESHOLD: f64 = 10.0;
/// 窗口类名（建窗与诊断共用；`w!` 宏只吃字面量，故建窗处写字面量、这里留同值常量供日志引用）。
const CLASS_NAME: &str = "LoyAssistantBall";
/// COLORKEY：与渲染缓冲的「透明色」逐字节相同（见 [`render`]，透明像素 = 纯黑）。
const KEY_COLOR: COLORREF = COLORREF(0x00000000);
/// 球体图标（编译期内嵌；打包态 exe 无磁盘资产可取，前端 `public/ball_icon.png` 为唯一源）。
const BALL_ICON_PNG: &[u8] = include_bytes!("../../web/packages/desktop-app/public/ball_icon.png");

/// 运行态（`EV_AUTO_STATE` 驱动）。
static RUNNING: AtomicBool = AtomicBool::new(false);
/// 会话是否处于对局阶段（`phase == "battle"`；ADR-265 D2 四态之一）。
static PHASE_BATTLE: AtomicBool = AtomicBool::new(false);
/// 流量采集通道是否判定为死（`channelDead`；ADR-265 D2）。
static CHANNEL_DEAD: AtomicBool = AtomicBool::new(false);
/// 球窗 HWND（0 = 未创建）。
static HWND_RAW: AtomicIsize = AtomicIsize::new(0);
/// 主屏缩放（×1000 存整数）。
static SCALE_MILLI: AtomicIsize = AtomicIsize::new(1000);
/// AppHandle（`Arc` 泄漏持有：进程生命周期内有效，WndProc 取用）。
static APP_PTR: AtomicIsize = AtomicIsize::new(0);
/// 拖拽会话。
static DRAG: OnceLock<Mutex<DragState>> = OnceLock::new();

#[derive(Default, Clone, Copy)]
struct DragState {
    /// 是否处于按下状态（`WM_LBUTTONDOWN` 置位、`WM_LBUTTONUP` 清位）。
    pressed: bool,
    /// 是否已越过拖动阈值（越阈即拖动，不再算单击）。
    dragging: bool,
    start_cursor: POINT,
    start_win: POINT,
}

fn drag() -> &'static Mutex<DragState> {
    DRAG.get_or_init(|| Mutex::new(DragState::default()))
}

fn scale() -> f64 {
    SCALE_MILLI.load(Ordering::Relaxed) as f64 / 1000.0
}

fn side_px() -> i32 {
    (BALL_SIZE * scale()).round() as i32
}

fn hwnd() -> HWND {
    HWND(HWND_RAW.load(Ordering::Relaxed) as *mut core::ffi::c_void)
}

/// 主屏工作区（物理 px）：`(left, top, width, height)`（任务栏占用不计入可视桌面）。
fn work_area() -> (i32, i32, i32, i32) {
    use windows::Win32::UI::WindowsAndMessaging::{
        SystemParametersInfoW, SPI_GETWORKAREA, SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS,
    };
    let mut r = RECT::default();
    let ok = unsafe {
        SystemParametersInfoW(
            SPI_GETWORKAREA,
            0,
            Some(&mut r as *mut _ as *mut core::ffi::c_void),
            SYSTEM_PARAMETERS_INFO_UPDATE_FLAGS(0),
        )
    };
    if ok.is_err() || r.right <= r.left || r.bottom <= r.top {
        let (w, h) = unsafe {
            (
                windows::Win32::UI::WindowsAndMessaging::GetSystemMetrics(
                    windows::Win32::UI::WindowsAndMessaging::SM_CXSCREEN,
                ),
                windows::Win32::UI::WindowsAndMessaging::GetSystemMetrics(
                    windows::Win32::UI::WindowsAndMessaging::SM_CYSCREEN,
                ),
            )
        };
        return (0, 0, w, h);
    }
    (r.left, r.top, r.right - r.left, r.bottom - r.top)
}

/// 设计位（物理 px，窗口左上角）：工作区右侧停靠 + 40% 高。
fn home_pos() -> (i32, i32) {
    let (left, top, width, height) = work_area();
    let s = side_px();
    let margin = (BALL_MARGIN * scale()).round() as i32;
    let x = left + (width - s - margin).max(0);
    let y = top + ((height as f64 * 0.4).round() as i32)
        .clamp(margin, (height - s - margin).max(margin));
    (x, y)
}

/// 系统 DPI 缩放（取不到按 1.0）。
fn system_scale() -> f64 {
    use windows::Win32::UI::HiDpi::GetDpiForSystem;
    let dpi = unsafe { GetDpiForSystem() };
    if dpi == 0 {
        1.0
    } else {
        dpi as f64 / 96.0
    }
}

/// 创建球窗（setup 主线程；幂等）。
pub fn create_at_setup(app: &AppHandle) -> Result<(), String> {
    if HWND_RAW.load(Ordering::Relaxed) != 0 {
        return Ok(());
    }
    SCALE_MILLI.store((system_scale() * 1000.0).round() as isize, Ordering::Relaxed);
    // AppHandle 以「泄漏一份 Arc」的方式常驻（进程生命周期；WndProc 内 clone 使用）
    let leaked = Box::into_raw(Box::new(app.clone()));
    APP_PTR.store(leaked as isize, Ordering::Relaxed);

    let hinstance: HINSTANCE = unsafe {
        windows::Win32::System::LibraryLoader::GetModuleHandleW(None).map_err(|e| format!("取模块句柄失败：{e}"))?
    }
    .into();
    let wc = WNDCLASSW {
        style: CS_DBLCLKS,
        lpfnWndProc: Some(wnd_proc),
        hInstance: hinstance,
        hCursor: unsafe { LoadCursorW(None, IDC_ARROW) }.unwrap_or_default(),
        lpszClassName: w!("LoyAssistantBall"),
        ..Default::default()
    };
    // 类已存在（热重启）时注册失败=非致命，继续建窗
    unsafe { RegisterClassW(&wc) };

    let (x, y) = home_pos();
    let s = side_px();
    let h = unsafe {
        CreateWindowExW(
            WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_TOPMOST | WS_EX_NOACTIVATE,
            w!("LoyAssistantBall"),
            w!("战斗助手悬浮球"),
            WS_POPUP,
            x,
            y,
            s,
            s,
            None,
            None,
            Some(hinstance),
            None,
        )
    }
    .map_err(|e| format!("创建悬浮球窗口失败：{e}"))?;
    HWND_RAW.store(h.0 as isize, Ordering::Relaxed);
    // COLORKEY 一次设定即可（窗口生命周期内不变；透明 = 画成纯黑的像素，见模块头注释）
    let _ = unsafe { SetLayeredWindowAttributes(h, KEY_COLOR, 0, LWA_COLORKEY) };
    if crate::assistant_mode::read_record_mode(app) {
        // ADR-177 D4：记录模式只创建不显示（球窗隐藏，协议采集/上报照常）。
        log::info!(target: "loy::assistant", "[ball] 记录模式：球窗已创建但保持隐藏");
    } else if !crate::assistant_beta_gate::is_allowed() {
        // 2026-10-25 Beta 硬闸：资格未确认前只建窗不显示（前端启动闸通过后调 show()）。
        log::info!(target: "loy::assistant", "[ball] 内测资格未确认：球窗已创建但保持隐藏");
    } else {
        let _ = unsafe { ShowWindow(h, SW_SHOWNOACTIVATE) };
        repaint();
    }
    let (rx, ry, rw, rh) = rect();
    log::info!(
        target: "loy::assistant",
        "[ball] Win32 分层球窗已创建 class={CLASS_NAME} 设计位=({x},{y}) 实测矩形=({rx},{ry}) {rw}x{rh} 物理px scale={:.2}（自绘，无 WebView2 ⇒ 不可能出现白底）",
        scale()
    );
    Ok(())
}

/// 订阅 `EV_AUTO_STATE`（主窗前端广播）→ 四态换色重绘（ADR-265 D2）。
pub fn start_state_listener(app: &AppHandle) {
    use tauri::Listener;
    // 载荷双层编码：`{ json: "<AssistantAutoLoopState JSON 字符串>" }`——内层引号是**转义形态**
    // （`\"running\":true`），2026-09-21 实机首跑恒灰即此（首版用未转义 `contains("\"running\":true")`
    // 永不命中）。故先取 `json` 字符串字段再解析内层；解析失败回退转义子串判定（不静默，落日志）。
    app.listen(EV_AUTO_STATE, move |event| {
        let inner = serde_json::from_str::<serde_json::Value>(event.payload())
            .ok()
            .and_then(|v| v.get("json").and_then(|j| j.as_str()).map(str::to_owned))
            .and_then(|inner| serde_json::from_str::<serde_json::Value>(&inner).ok());
        let (running, in_battle, dead) = match inner {
            Some(v) => (
                v.get("running").and_then(|r| r.as_bool()).unwrap_or(false),
                v.get("phase")
                    .and_then(|p| p.as_str())
                    .map(|p| p == "battle")
                    .unwrap_or(false),
                v.get("channelDead").and_then(|d| d.as_bool()).unwrap_or(false),
            ),
            None => {
                // 结构不符回退：转义子串（向后兼容任何旧广播形态；缺 phase/health ⇒ 只有两态）
                let fallback = event.payload().contains("\\\"running\\\":true");
                log::warn!(
                    target: "loy::assistant",
                    "[ball] EV_AUTO_STATE 载荷结构不符（回退转义子串判定 running={fallback}）：{}",
                    &event.payload()[..event.payload().len().min(120)]
                );
                (fallback, false, false)
            }
        };
        let changed = running != RUNNING.load(Ordering::Relaxed)
            || in_battle != PHASE_BATTLE.load(Ordering::Relaxed)
            || dead != CHANNEL_DEAD.load(Ordering::Relaxed);
        if !changed {
            return;
        }
        RUNNING.store(running, Ordering::Relaxed);
        PHASE_BATTLE.store(in_battle, Ordering::Relaxed);
        CHANNEL_DEAD.store(dead, Ordering::Relaxed);
        log::info!(
            target: "loy::assistant",
            "[ball] 状态面更新：running={running} battle={in_battle} channelDead={dead}"
        );
        repaint();
    });
}

/// 渲染并上屏（GDI `StretchDIBits` 直画窗口 DC；失败只记日志，不 panic）。
pub fn repaint() {
    let h = hwnd();
    if h.0.is_null() {
        return;
    }
    let s = side_px();
    let buf = render(s, current_visual(), scale());
    unsafe {
        let hdc = GetDC(Some(h));
        if hdc.is_invalid() {
            log::warn!(target: "loy::assistant", "[ball] GetDC 失败");
            return;
        }
        let bmi = BITMAPINFO {
            bmiHeader: BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: s,
                biHeight: -s, // 自上而下
                biPlanes: 1,
                biBitCount: 32,
                biCompression: BI_RGB.0,
                ..Default::default()
            },
            ..Default::default()
        };
        let drawn = StretchDIBits(
            hdc,
            0,
            0,
            s,
            s,
            0,
            0,
            s,
            s,
            Some(buf.as_ptr() as *const core::ffi::c_void),
            &bmi,
            DIB_RGB_COLORS,
            SRCCOPY,
        );
        let _ = ReleaseDC(Some(h), hdc);
        if drawn == 0 {
            // GDI 偶发失败（会话切换等）：请求一次 WM_PAINT 兜底重画
            let _ = InvalidateRect(Some(h), None, false);
            log::warn!(target: "loy::assistant", "[ball] StretchDIBits 失败（已请求重画）");
        }
    }
}

fn window_pos(h: HWND) -> (i32, i32) {
    let mut r = RECT::default();
    unsafe {
        let _ = GetWindowRect(h, &mut r);
    }
    (r.left, r.top)
}

/// 球体视觉态（ADR-265 D2）：常驻入口必须在**不看面板**时也能区分「没开 / 开着 / 在打 / 通道坏」。
///
/// 判据单源 = `EV_AUTO_STATE`（主窗广播 `running / phase / channelDead`），本模块不自造状态。
#[derive(Clone, Copy, PartialEq, Eq)]
enum BallVisual {
    /// 未运行（灰）。
    Idle,
    /// 运行中但不在对局（蓝，首发/待机）。
    Running,
    /// 对局中（深蓝 + 白描边）。
    Battle,
    /// 通道异常（琥珀 + 深描边）；优先于其它态。
    Fault,
}

/// 当前视觉态（原子读，无锁）。
fn current_visual() -> BallVisual {
    // 未运行优先：停止后 `channelDead` 可能仍为上一次判定的残值，不得让球停在琥珀态。
    if !RUNNING.load(Ordering::Relaxed) {
        BallVisual::Idle
    } else if CHANNEL_DEAD.load(Ordering::Relaxed) {
        BallVisual::Fault
    } else if PHASE_BATTLE.load(Ordering::Relaxed) {
        BallVisual::Battle
    } else {
        BallVisual::Running
    }
}

/// 球体像素（BGRA；**colorkey 语义**）：透明像素必须精确等于纯黑（= [`KEY_COLOR`]）。
///
/// 显示合成 = 「颜色 × 覆盖率」（黑底预乘形态）：球体不透明区取旧盘面色的不透明近似，
/// 1px 反锯齿边向黑收敛（colorkey 只钥匙掉精确纯黑，反锯齿边保留为暗色过渡，无黑角）。
fn render(side: i32, visual: BallVisual, scale: f64) -> Vec<u8> {
    let mut buf = vec![0u8; (side * side * 4) as usize];
    let r = side as f32 / 2.0;
    let border = (2.0 * scale).round().max(1.0) as f32;
    // 四态配色（colorkey 模式无 per-pixel alpha，盘面取不透明近似：底色 × 255）
    let (base, edge) = match visual {
        BallVisual::Idle => ((91u32, 91u32, 91u32), (66u32, 66u32, 66u32)),
        BallVisual::Running => ((74, 144, 217), (255, 255, 255)),
        BallVisual::Battle => ((43, 108, 196), (255, 255, 255)),
        BallVisual::Fault => ((198, 136, 40), (94, 58, 8)),
    };
    for y in 0..side {
        for x in 0..side {
            let dx = x as f32 + 0.5 - r;
            let dy = y as f32 + 0.5 - r;
            let d = (dx * dx + dy * dy).sqrt();
            let cov = (r - d).clamp(0.0, 1.0); // 1px 反锯齿覆盖率
            if cov <= 0.0 {
                continue;
            }
            let (br, bg, bb) = if d > r - border { edge } else { base };
            let i = ((y * side + x) * 4) as usize;
            buf[i] = (bb as f32 * cov).round() as u8; // B（黑底预乘）
            buf[i + 1] = (bg as f32 * cov).round() as u8; // G
            buf[i + 2] = (br as f32 * cov).round() as u8; // R
            buf[i + 3] = 255;
        }
    }
    blit_icon(&mut buf, side, scale, visual);
    buf
}

/// 叠球心图标（source-over，预乘合成）。
///
/// 两态着色（对齐旧 WebView2 球的 `BALL_ICON_FILTER_ON/OFF`）：图标本体是**白色字形**
/// （`ball_icon.png` 非透明像素 ≈ 白/灰），运行态保持白色（浮在蓝盘上），未运行态压成
/// 浅灰（在灰盘上呈「熄灭」观感）。**不改色相**——旧实现直接叠原图时，把图里的彩色
/// 反锯齿边原样带进盘面，实机出现「白加红」的杂色观感（用户报告），此处按亮度单调映射。
fn blit_icon(buf: &mut [u8], side: i32, scale: f64, visual: BallVisual) {
    let icon_px = ((BALL_ICON_SIZE * scale).round() as i32).max(8).min(side);
    let Ok(img) = xcap::image::load_from_memory(BALL_ICON_PNG) else {
        log::warn!(target: "loy::assistant", "[ball] 图标解码失败（仅画底圆）");
        return;
    };
    let img = img.resize_exact(
        icon_px as u32,
        icon_px as u32,
        xcap::image::imageops::FilterType::Lanczos3,
    );
    let rgba = img.to_rgba8();
    // 着色目标（RGB）：仅未运行态压成浅灰；运行/对局/异常三态图标保持白色（色彩语义在盘面，
    // 图标只表达「亮/暗」——与旧球 filter 口径一致，避免图标色与盘面色互相干扰）。
    let idle = visual == BallVisual::Idle;
    let (tr, tg, tb) = if idle {
        (210.0f32, 210.0f32, 210.0f32)
    } else {
        (255.0f32, 255.0f32, 255.0f32)
    };
    // 未运行态整体再乘一个不透明度（旧球 ICON 未运行 filter 带明显降透明）
    let dim = if idle { 0.85f32 } else { 1.0 };
    let off = (side - icon_px) / 2;
    for iy in 0..icon_px {
        for ix in 0..icon_px {
            let p = rgba.get_pixel(ix as u32, iy as u32).0;
            // 以**原图亮度**作覆盖率（字形越亮越实），色相一律替换为目标色
            let lum = (p[0] as f32 * 0.299 + p[1] as f32 * 0.587 + p[2] as f32 * 0.114) / 255.0;
            let sa = (lum * (p[3] as f32 / 255.0)) * dim;
            if sa <= 0.01 {
                continue;
            }
            let (x, y) = (off + ix, off + iy);
            if x < 0 || y < 0 || x >= side || y >= side {
                continue;
            }
            let di = ((y * side + x) * 4) as usize;
            let src = [tr * sa, tg * sa, tb * sa]; // 预乘源
            for c in 0..3 {
                let dst = buf[di + c] as f32;
                buf[di + c] = (src[c] + dst * (1.0 - sa)).round().min(255.0) as u8;
            }
            let da = buf[di + 3] as f32 / 255.0;
            buf[di + 3] = ((sa + da * (1.0 - sa)) * 255.0).round().min(255.0) as u8;
        }
    }
}

/// 位置自愈：可见面积不足一半（越界 / 显示器变更）→ 回设计位。
pub fn heal_position() {
    let h = hwnd();
    if h.0.is_null() {
        return;
    }
    let (x, y) = window_pos(h);
    let s = side_px();
    let (left, top, w, hgt) = work_area();
    let ow = ((x + s).min(left + w) - x.max(left)).max(0);
    let oh = ((y + s).min(top + hgt) - y.max(top)).max(0);
    if (ow * oh) as f64 >= (s * s) as f64 * 0.5 {
        return;
    }
    let (hx, hy) = home_pos();
    unsafe {
        let _ = SetWindowPos(h, None, hx, hy, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
    }
    log::info!(target: "loy::assistant", "[ball] 位置自愈：({x},{y}) → ({hx},{hy})");
}

/// 单击动作（与旧球窗 `overlay_auto_loop` 三分支同语义）。
fn on_click(app: &AppHandle) {
    if RUNNING.load(Ordering::Relaxed) {
        log::info!(target: "loy::assistant", "[ball] 单击：运行中 → 结束确认");
        let _ = app.emit(EV_END_CONFIRM, ());
        return;
    }
    // 前置门禁（2026-09-21 用户口径）：游戏没开只提示，不开局、不识别
    if !crate::assistant_overlay::target_client_available(app) {
        log::info!(target: "loy::assistant", "[ball] 点球被拒：未检测到游戏客户端（只提示，不开局、不识别）");
        let _ = app.emit(EV_TARGET_MISSING, serde_json::json!({}));
        return;
    }
    // L-8 点球自举（2026-09-21；V58 修正 2026-10-03）：启停广播由主窗前端接听——
    // 隐藏/最小化的主窗照常收事件（多局实证），**不恢复到前台**；仅被关时重建。
    if !crate::ensure_main_window_alive(app) {
        log::info!(target: "loy::assistant", "[ball] 主窗刚重建，前端挂载中——请 2~3 秒后再次点球");
        let _ = app.emit(
            EV_OVERLAY_BRIEF_NOTE,
            serde_json::json!({ "text": "主窗口已恢复，请稍候 2~3 秒后再次点击悬浮球" }),
        );
        return;
    }
    log::info!(target: "loy::assistant", "[ball] 单击：未运行 → 开一局（start）");
    let _ = app.emit(EV_AUTO_TOGGLE, serde_json::json!({ "intent": "start" }));
    crate::assistant_overlay::trigger_ball_instant_capture(app);
}

/// 右键菜单项 id（0 = 不可点的状态行；TrackPopupMenu 返回 0 = 用户取消）。
const MENU_ID_STATUS: usize = 0;
const MENU_ID_OPEN_MAIN: usize = 1;
const MENU_ID_REOPEN: usize = 2;
const MENU_ID_STOP: usize = 3;
const MENU_ID_EXIT: usize = 4;

/// 右键菜单（ADR-265 D3）：球是**唯一常驻入口**，状态与「停止」必须在该入口可达。
///
/// 为什么用原生菜单：球窗是 Win32 分层窗（无 WebView2），无法承载 HTML 菜单；`TrackPopupMenu`
/// 在**当前消息循环**内跑模态取词（`TPM_RETURNCMD` 同步返回），菜单期间主线程短时阻塞属 Win32
/// 菜单标准行为（用户点击/取消即返回），不引入额外线程与状态机。
///
/// 状态行置灰但可读：球被拖到屏外/被遮挡时，「现在到底在不在打」仍从这里能看到。
fn show_context_menu(hwnd: HWND, app: &AppHandle) {
    let visual = current_visual();
    let menu = match unsafe { CreatePopupMenu() } {
        Ok(m) => m,
        Err(e) => {
            log::warn!(target: "loy::assistant", "[ball] 右键菜单创建失败: {e}");
            return;
        }
    };
    unsafe {
        let _ = AppendMenuW(
            menu,
            MF_STRING | MF_GRAYED,
            MENU_ID_STATUS,
            match visual {
                BallVisual::Idle => w!("状态：未运行"),
                BallVisual::Running => w!("状态：运行中（待开局）"),
                BallVisual::Battle => w!("状态：对局中"),
                BallVisual::Fault => w!("状态：通道异常（流量采集零数据）"),
            },
        );
        let _ = AppendMenuW(menu, MF_SEPARATOR, 0, windows::core::PCWSTR::null());
        let _ = AppendMenuW(menu, MF_STRING, MENU_ID_OPEN_MAIN, w!("打开主界面"));
        let _ = AppendMenuW(menu, MF_STRING, MENU_ID_REOPEN, w!("复显战斗浮窗"));
        // 未运行 = 没有可停的局 ⇒ 置灰（与前端 stop_only 幂等语义一致，灰态先于点击表达）
        let stop_flags = if RUNNING.load(Ordering::Relaxed) {
            MF_STRING
        } else {
            MF_STRING | MF_GRAYED
        };
        let _ = AppendMenuW(menu, stop_flags, MENU_ID_STOP, w!("停止本局"));
        let _ = AppendMenuW(menu, MF_SEPARATOR, 0, windows::core::PCWSTR::null());
        let _ = AppendMenuW(menu, MF_STRING, MENU_ID_EXIT, w!("退出应用"));
    }
    let mut pt = POINT::default();
    let _ = unsafe { GetCursorPos(&mut pt) };
    // 菜单前抢前台 + 菜单后投 WM_NULL：Win32 菜单在无前台窗口时的标准收尾（否则菜单可能不消失）
    let _ = unsafe { SetForegroundWindow(hwnd) };
    let cmd = unsafe {
        TrackPopupMenu(
            menu,
            TPM_LEFTALIGN | TPM_TOPALIGN | TPM_RETURNCMD | TPM_RIGHTBUTTON,
            pt.x,
            pt.y,
            None,
            hwnd,
            None,
        )
    };
    let _ = unsafe { DestroyMenu(menu) };
    unsafe {
        let _ = PostMessageW(Some(hwnd), WM_NULL, WPARAM(0), LPARAM(0));
    }
    match cmd.0 as usize {
        MENU_ID_OPEN_MAIN => {
            let existed = crate::open_main_window_and_focus(app);
            log::info!(
                target: "loy::assistant",
                "[ball] 右键菜单：打开主界面（{}）",
                if existed { "已存在" } else { "曾关闭→已重建" }
            );
        }
        MENU_ID_REOPEN => {
            let _ = app.emit(EV_OVERLAY_REOPEN, ());
            log::info!(target: "loy::assistant", "[ball] 右键菜单：复显战斗浮窗");
        }
        MENU_ID_STOP => {
            let _ = app.emit(EV_AUTO_TOGGLE, serde_json::json!({ "stop_only": true }));
            log::info!(target: "loy::assistant", "[ball] 右键菜单：停止本局（stop_only）");
        }
        MENU_ID_EXIT => {
            log::info!(target: "loy::assistant", "[ball] 右键菜单：退出应用");
            crate::crash_forensics::mark_exit(Some(0), "ball_menu_exit");
            app.exit(0);
        }
        _ => {}
    }
}

fn app_handle() -> Option<AppHandle> {
    let p = APP_PTR.load(Ordering::Relaxed);
    if p == 0 {
        return None;
    }
    // SAFETY: 指针来自 `Box::into_raw(Box::new(AppHandle))`，进程生命周期内不释放、只读 clone
    let handle: &AppHandle = unsafe { &*(p as *const AppHandle) };
    Some(handle.clone())
}

unsafe extern "system" fn wnd_proc(hwnd: HWND, msg: u32, wp: WPARAM, lp: LPARAM) -> LRESULT {
    match msg {
        WM_LBUTTONDOWN => {
            let mut cur = POINT::default();
            let _ = unsafe { GetCursorPos(&mut cur) };
            let (wx, wy) = window_pos(hwnd);
            if let Ok(mut st) = drag().lock() {
                *st = DragState {
                    pressed: true,
                    dragging: false,
                    start_cursor: cur,
                    start_win: POINT { x: wx, y: wy },
                };
            }
            unsafe { SetCapture(hwnd) };
            LRESULT(0)
        }
        WM_MOUSEMOVE => {
            let threshold = (DRAG_THRESHOLD * scale()).round() as i32;
            let mut target: Option<(i32, i32)> = None;
            if let Ok(mut st) = drag().lock() {
                if st.pressed {
                    let mut cur = POINT::default();
                    let _ = unsafe { GetCursorPos(&mut cur) };
                    let dx = cur.x - st.start_cursor.x;
                    let dy = cur.y - st.start_cursor.y;
                    if !st.dragging && dx.abs().max(dy.abs()) >= threshold {
                        st.dragging = true;
                    }
                    if st.dragging {
                        target = Some((st.start_win.x + dx, st.start_win.y + dy));
                    }
                }
            }
            if let Some((nx, ny)) = target {
                unsafe {
                    let _ = SetWindowPos(hwnd, None, nx, ny, 0, 0, SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE);
                }
                // GDI 内容随窗口移动（与 ULW 版不同，无需逐帧重提交）。
                repaint();
            }
            LRESULT(0)
        }
        WM_LBUTTONUP => {
            let dragged = drag().lock().map(|st| st.dragging).unwrap_or(false);
            if let Ok(mut st) = drag().lock() {
                st.pressed = false;
            }
            unsafe {
                let _ = ReleaseCapture();
            }
            if !dragged {
                if let Some(app) = app_handle() {
                    on_click(&app);
                }
            }
            LRESULT(0)
        }
        WM_LBUTTONDBLCLK => {
            if let Some(app) = app_handle() {
                log::info!(target: "loy::assistant", "[ball] 双击：复显浮窗战斗卡");
                let _ = app.emit(EV_OVERLAY_REOPEN, ());
            }
            LRESULT(0)
        }
        WM_RBUTTONUP => {
            // ADR-265 D3：右键 = 状态 + 出口（旧实现为空实现，球是「只能点、不能问」的入口）
            if let Some(app) = app_handle() {
                show_context_menu(hwnd, &app);
            }
            LRESULT(0)
        }
        WM_NCHITTEST => LRESULT(HTCLIENT as isize),
        _ => unsafe { DefWindowProcW(hwnd, msg, wp, lp) },
    }
}


/// 悬浮球是否可见（引导页步骤 3 取数面；2026-09-21 起球窗为 Win32 自绘，
/// 旧 `plugin:window|is_visible` 对其不可用 ⇒ 走本命令）。
#[tauri::command]
pub async fn assistant_ball_visible() -> Result<bool, String> {
    Ok(visible())
}

/// 球窗是否存在且可见（`assistant_ball_visible` 命令取数面；WebView2 时代的
/// `plugin:window|is_visible` 对 Win32 自绘窗不可用，改走本函数）。
pub fn visible() -> bool {
    let h = hwnd();
    if h.0.is_null() {
        return false;
    }
    unsafe { IsWindowVisible(h) }.as_bool()
}

/// 显式显示（`overlay_show_ball` 命令路径；幂等）。
///
/// 2026-10-25：Beta 硬闸在此收口——所有显示路径（启动/记录模式切回/浮窗命令）都经本函数，
/// 资格未确认时一律不显示（不报错，避免调用方把「未授权」当故障）。
pub fn show() {
    if !crate::assistant_beta_gate::is_allowed() {
        return;
    }
    let h = hwnd();
    if !h.0.is_null() {
        unsafe {
            let _ = ShowWindow(h, SW_SHOWNOACTIVATE);
        }
        repaint();
    }
}

/// 显式隐藏（ADR-177 D4 记录模式；幂等）。
pub fn hide() {
    let h = hwnd();
    if !h.0.is_null() {
        unsafe {
            let _ = ShowWindow(h, SW_HIDE);
        }
    }
}

/// 当前物理矩形（诊断用；`(x, y, w, h)`）。
pub fn rect() -> (i32, i32, i32, i32) {
    let h = hwnd();
    if h.0.is_null() {
        return (0, 0, 0, 0);
    }
    let (x, y) = window_pos(h);
    let s = side_px();
    (x, y, s, s)
}

