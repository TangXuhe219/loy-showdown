//! ADR-223 D1 三次修订（2026-10-30）· 战场 HUD **原生分层渲染器**（无 WebView2）。
//!
//! ## 为什么不用 WebView2
//!
//! 实机三次复测（22:0x，DPI-aware 坐标 `3252,12 598x2149`）：透明浮窗 `vis=True`、
//! WebView2 子窗（`WRY_WEBVIEW`/`Chrome_WidgetWin_1`/`Intermediate D3D Window`）俱全，
//! 但**屏幕零像素**；已排除独立 profile、`shadow`、`--disable-gpu`、
//! `--disable-direct-composition`。同机**不透明**窗（技能池）与**原生分层**窗（悬浮球）
//! 均正常 ⇒ 透明 WebView2 合成在本机不可依赖。
//!
//! ## 架构（参考同行 `battle_hud_layout.json`：声明式树 + 自定义渲染器）
//!
//! 三层，各守单一真相：
//! 1. **布局/样式**：由前端算好（`hudLayout.ts`，坐标来自已标定 `regions_*.json`）；
//! 2. **渲染原语**：本文件只认 `panel` / `text` / `bar` 三种图元 + `#RRGGBB[AA]` 颜色，
//!    不做业务判断、不读业务数据（哑渲染器 ⇒ 双端可共用同一份布局描述）；
//! 3. **数据**：前端从 `battleState` 投影，文本已本地化（i18n 仍在 ts/tokens 单源）。
//!
//! 窗口形态：`WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW |
//! WS_EX_NOACTIVATE` + `UpdateLayeredWindow`（逐像素 alpha）——与悬浮球同族，本机已验证可靠。
//! 只读：整窗穿透，交互全部留在技能池独立窗与完整面板。
//!
//! ✅ L1-003（渲染不下沉业务）/ L2-018（复用既有标定与令牌）/ L1-016（布局单源）

#![cfg(windows)]

use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
use std::sync::{Mutex, OnceLock};

use serde_json::Value;
use windows::core::PCWSTR;
use windows::Win32::Foundation::{COLORREF, HWND, POINT, RECT, SIZE};
use windows::Win32::Graphics::Gdi::{
    CreateCompatibleDC, CreateDIBSection, CreateFontW, DeleteDC, DeleteObject, DrawTextW, GetDC,
    BLENDFUNCTION, HGDIOBJ,
    ReleaseDC, SelectObject, SetBkColor, SetBkMode, SetTextColor, BITMAPINFO, BITMAPINFOHEADER,
    BI_RGB, CLEARTYPE_QUALITY, CLIP_DEFAULT_PRECIS, DEFAULT_CHARSET, DEFAULT_PITCH, DIB_RGB_COLORS,
    FF_DONTCARE, FW_BOLD, FW_NORMAL, HDC, HFONT, OUT_TT_PRECIS, PROOF_QUALITY, TRANSPARENT,
    DT_LEFT, DT_SINGLELINE, DT_VCENTER, DT_END_ELLIPSIS, DT_CENTER,
};
use windows::Win32::UI::WindowsAndMessaging::{
    CreateWindowExW, DefWindowProcW, DestroyWindow, GetSystemMetrics, IsWindowVisible,
    RegisterClassW, SetWindowPos, ShowWindow, UpdateLayeredWindow, SWP_NOMOVE,
    HWND_TOPMOST, SM_CXSCREEN, SM_CYSCREEN, SWP_NOACTIVATE, SWP_NOSIZE, SWP_SHOWWINDOW,
    SW_HIDE, SW_SHOWNOACTIVATE, ULW_ALPHA, WNDCLASSW, WS_EX_LAYERED, WS_EX_NOACTIVATE,
    WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
};

const CLASS_NAME: &str = "LoyBattleHudNative";
const WINDOW_TITLE: &str = "战场 HUD（原生）";

static HWND_RAW: AtomicIsize = AtomicIsize::new(0);
static VISIBLE: AtomicBool = AtomicBool::new(false);
/// 最新快照（JSON 字符串；前端推送覆盖）。
static SNAPSHOT: OnceLock<Mutex<String>> = OnceLock::new();

fn snapshot() -> &'static Mutex<String> {
    SNAPSHOT.get_or_init(|| Mutex::new(String::new()))
}

fn hwnd() -> HWND {
    HWND(HWND_RAW.load(Ordering::Relaxed) as *mut core::ffi::c_void)
}

/// 颜色解析：`#RRGGBB` 或 `#RRGGBBAA`（alpha 缺省 255）。返回 `(r, g, b, a)`。
fn parse_color(s: &str, default: (u8, u8, u8, u8)) -> (u8, u8, u8, u8) {
    let t = s.trim().trim_start_matches('#');
    let hex = |i: usize| u8::from_str_radix(t.get(i..i + 2).unwrap_or(""), 16).ok();
    match (hex(0), hex(2), hex(4)) {
        (Some(r), Some(g), Some(b)) => (r, g, b, hex(6).unwrap_or(255)),
        _ => default,
    }
}

/// 预乘 alpha 写入（`UpdateLayeredWindow` 要求 premultiplied BGRA）。
fn put_px(buf: &mut [u8], w: i32, h: i32, x: i32, y: i32, rgba: (u8, u8, u8, u8)) {
    if x < 0 || y < 0 || x >= w || y >= h {
        return;
    }
    let (r, g, b, a) = rgba;
    let i = ((y * w + x) * 4) as usize;
    if i + 3 >= buf.len() {
        return;
    }
    let af = a as u32;
    // 预乘：c' = c * a / 255
    buf[i] = ((b as u32 * af + 127) / 255) as u8;
    buf[i + 1] = ((g as u32 * af + 127) / 255) as u8;
    buf[i + 2] = ((r as u32 * af + 127) / 255) as u8;
    buf[i + 3] = a;
}

/// 圆角矩形填充（逐像素；半径按 min(w,h)/2 钳制）。
fn fill_round_rect(
    buf: &mut [u8],
    w: i32,
    h: i32,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    radius: i32,
    rgba: (u8, u8, u8, u8),
) {
    if rw <= 0 || rh <= 0 {
        return;
    }
    let rad = radius.max(0).min(rw.min(rh) / 2);
    for py in 0..rh {
        for px in 0..rw {
            let mut inside = true;
            if rad > 0 {
                let cx = if px < rad {
                    Some(rad)
                } else if px >= rw - rad {
                    Some(rw - rad - 1)
                } else {
                    None
                };
                let cy = if py < rad {
                    Some(rad)
                } else if py >= rh - rad {
                    Some(rh - rad - 1)
                } else {
                    None
                };
                if let (Some(cx), Some(cy)) = (cx, cy) {
                    let dx = (px - cx) as f32;
                    let dy = (py - cy) as f32;
                    inside = dx * dx + dy * dy <= (rad as f32) * (rad as f32);
                }
            }
            if inside {
                put_px(buf, w, h, x + px, y + py, rgba);
            }
        }
    }
}

/// 圆角矩形描边（1px）。
fn stroke_round_rect(
    buf: &mut [u8],
    w: i32,
    h: i32,
    x: i32,
    y: i32,
    rw: i32,
    rh: i32,
    radius: i32,
    rgba: (u8, u8, u8, u8),
) {
    if rw <= 0 || rh <= 0 {
        return;
    }
    for px in 0..rw {
        put_px(buf, w, h, x + px, y, rgba);
        put_px(buf, w, h, x + px, y + rh - 1, rgba);
    }
    for py in 0..rh {
        put_px(buf, w, h, x, y + py, rgba);
        put_px(buf, w, h, x + rw - 1, y + py, rgba);
    }
    let _ = radius;
}

/// 文字绘制：GDI 先画到 `24bpp` 掩码（黑底白字），再把**覆盖率**合成进主缓冲。
///
/// 为什么两段式：GDI 不写 alpha 通道，直接画进 32bpp 缓冲会得到「实心块」；
/// 掩码 + 自行合成才能得到带抗锯齿的透明文字（ClearType 与 alpha 不兼容，用灰度 AA）。
struct TextMask {
    dc: HDC,
    bits: *mut u8,
    w: i32,
    h: i32,
}

impl TextMask {
    fn new(w: i32, h: i32) -> Option<Self> {
        unsafe {
            let dc = CreateCompatibleDC(None);
            let mut bi = BITMAPINFO::default();
            bi.bmiHeader = BITMAPINFOHEADER {
                biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
                biWidth: w,
                biHeight: -h, // 顶朝下
                biPlanes: 1,
                biBitCount: 24,
                biCompression: BI_RGB.0,
                ..Default::default()
            };
            let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
            let dib = CreateDIBSection(Some(dc), &bi, DIB_RGB_COLORS, &mut bits, None, 0).ok()?;
            SelectObject(dc, HGDIOBJ(dib.0));
            Some(Self { dc, bits: bits as *mut u8, w, h })
        }
    }

    /// 覆盖率采样（黑底白字 ⇒ 取任一通道即覆盖率）。
    fn coverage(&self, x: i32, y: i32) -> u8 {
        if x < 0 || y < 0 || x >= self.w || y >= self.h {
            return 0;
        }
        let i = ((y * self.w + x) * 3) as usize;
        unsafe { *self.bits.add(i) }
    }
}

impl Drop for TextMask {
    fn drop(&mut self) {
        unsafe {
            let _ = DeleteDC(self.dc);
        }
    }
}

fn draw_text(
    buf: &mut [u8],
    w: i32,
    h: i32,
    el: &Value,
) {
    let text = el["text"].as_str().unwrap_or("");
    if text.is_empty() {
        return;
    }
    let x = el["x"].as_i64().unwrap_or(0) as i32;
    let y = el["y"].as_i64().unwrap_or(0) as i32;
    let bw = el["w"].as_i64().unwrap_or(120) as i32;
    let bh = el["h"].as_i64().unwrap_or(16) as i32;
    let size = el["size"].as_i64().unwrap_or(12) as i32;
    let bold = el["bold"].as_bool().unwrap_or(false);
    let align = el["align"].as_str().unwrap_or("left");
    let color = parse_color(el["color"].as_str().unwrap_or("#d8e8dc"), (216, 232, 220, 255));
    let width = bw.max(4);
    let height = bh.max(size + 4);
    let Some(mask) = TextMask::new(width, height) else { return };

    unsafe {
        SetBkMode(mask.dc, TRANSPARENT);
        SetBkColor(mask.dc, COLORREF(0x00000000));
        SetTextColor(mask.dc, COLORREF(0x00FFFFFF));
        let face: Vec<u16> = "Microsoft YaHei UI\0".encode_utf16().collect();
        let font: HFONT = CreateFontW(
            -size,
            0,
            0,
            0,
            if bold { FW_BOLD.0 as i32 } else { FW_NORMAL.0 as i32 },
            0,
            0,
            0,
            DEFAULT_CHARSET,
            OUT_TT_PRECIS,
            CLIP_DEFAULT_PRECIS,
            PROOF_QUALITY,
            DEFAULT_PITCH.0 as u32 | FF_DONTCARE.0 as u32,
            PCWSTR(face.as_ptr()),
        );
        let old = SelectObject(mask.dc, HGDIOBJ(font.0));

        let mut buf16: Vec<u16> = text.encode_utf16().collect();
        // 掩码清黑（GDI 只写 RGB，清一次保证底为 0）
        for i in 0..(width * height * 3) as usize {
            *mask.bits.add(i) = 0;
        }
        let mut rect = RECT { left: 0, top: 0, right: width, bottom: height };
        let fmt = DT_SINGLELINE
            | DT_VCENTER
            | DT_END_ELLIPSIS
            | if align == "center" {
                DT_CENTER
            } else {
                DT_LEFT
            };
        let _ = DrawTextW(mask.dc, &mut buf16, &mut rect, fmt);

        // 覆盖率合成
        for py in 0..height {
            for px in 0..width {
                let cov = mask.coverage(px, py);
                if cov == 0 {
                    continue;
                }
                let a = (cov as u32 * color.3 as u32 / 255) as u8;
                put_px(buf, w, h, x + px, y + py, (color.0, color.1, color.2, a));
            }
        }
        let _ = SelectObject(mask.dc, HGDIOBJ(old.0));
        let _ = DeleteObject(HGDIOBJ(font.0));
    }
}

/// 把快照渲染进 32bpp 缓冲区（BGRA 预乘）。
fn render(snapshot_json: &str, w: i32, h: i32) -> Vec<u8> {
    let mut buf = vec![0u8; (w * h * 4) as usize];
    let Ok(v) = serde_json::from_str::<Value>(snapshot_json) else {
        return buf;
    };
    let design_w = v["w"].as_f64().unwrap_or(w as f64).max(1.0);
    let design_h = v["h"].as_f64().unwrap_or(h as f64).max(1.0);
    // 设计坐标 → 物理像素（窗口尺寸 / 设计基准）
    let sx = w as f64 / design_w;
    let sy = h as f64 / design_h;
    let sc = |val: Option<&Value>| -> i32 {
        (val.and_then(|x| x.as_f64()).unwrap_or(0.0) * sx).round() as i32
    };
    let sc_y = |val: Option<&Value>| -> i32 {
        (val.and_then(|x| x.as_f64()).unwrap_or(0.0) * sy).round() as i32
    };

    if let Some(items) = v["elements"].as_array() {
        // 先面板后文字（同层序：按数组顺序，前端负责先面板后文本）
        for el in items {
            match el["kind"].as_str().unwrap_or("") {
                "panel" => {
                    let x = sc(el.get("x"));
                    let y = sc_y(el.get("y"));
                    let pw = (sc(el.get("w"))).max(1);
                    let ph = (sc_y(el.get("h"))).max(1);
                    let radius = (sc(el.get("radius"))).max(0);
                    let bg = parse_color(el["bg"].as_str().unwrap_or("#0c1410e0"), (12, 20, 16, 224));
                    fill_round_rect(&mut buf, w, h, x, y, pw, ph, radius, bg);
                    if let Some(border) = el["border"].as_str() {
                        let bc = parse_color(border, (120, 200, 140, 96));
                        stroke_round_rect(&mut buf, w, h, x, y, pw, ph, radius, bc);
                    }
                }
                "text" => {
                    // 文字按物理像素字号缩放
                    let mut scaled = el.clone();
                    if let Some(sz) = el["size"].as_f64() {
                        scaled["size"] = Value::from((sz * sy).round().max(8.0) as i64);
                    }
                    scaled["x"] = Value::from(sc(el.get("x")));
                    scaled["y"] = Value::from(sc_y(el.get("y")));
                    scaled["w"] = Value::from((sc(el.get("w"))).max(20));
                    scaled["h"] = Value::from((sc_y(el.get("h"))).max(10));
                    draw_text(&mut buf, w, h, &scaled);
                }
                "bar" => {
                    // 进度条：底槽 + 填充（HP 用）
                    let x = sc(el.get("x"));
                    let y = sc_y(el.get("y"));
                    let pw = (sc(el.get("w"))).max(1);
                    let ph = (sc_y(el.get("h"))).max(1);
                    let radius = (sc(el.get("radius"))).max(0);
                    let track = parse_color(el["bg"].as_str().unwrap_or("#00000060"), (0, 0, 0, 96));
                    fill_round_rect(&mut buf, w, h, x, y, pw, ph, radius, track);
                    let pct = el["pct"].as_f64().unwrap_or(0.0).clamp(0.0, 1.0);
                    let fill = parse_color(el["fg"].as_str().unwrap_or("#6fcf83"), (111, 207, 131, 255));
                    let fw = ((pw as f64) * pct).round() as i32;
                    if fw > 0 {
                        fill_round_rect(&mut buf, w, h, x, y, fw, ph, radius.min(fw / 2), fill);
                    }
                }
                _ => {}
            }
        }
    }
    buf
}

unsafe extern "system" fn hud_wnd_proc(
    hwnd: HWND,
    msg: u32,
    wp: windows::Win32::Foundation::WPARAM,
    lp: windows::Win32::Foundation::LPARAM,
) -> windows::Win32::Foundation::LRESULT {
    // 纯展示窗：不处理任何消息，全部交给默认过程（穿透由 WS_EX_TRANSPARENT 保证）。
    DefWindowProcW(hwnd, msg, wp, lp)
}

/// 建窗（幂等）。返回 HWND（0 = 失败）。
fn ensure_window() -> HWND {
    let h = hwnd();
    if !h.0.is_null() {
        return h;
    }
    unsafe {
        let class: Vec<u16> = CLASS_NAME.encode_utf16().chain(std::iter::once(0)).collect();
        let wc = WNDCLASSW {
            style: Default::default(),
            lpfnWndProc: Some(hud_wnd_proc),
            cbClsExtra: 0,
            cbWndExtra: 0,
            hInstance: Default::default(),
            hIcon: Default::default(),
            hCursor: Default::default(),
            hbrBackground: Default::default(),
            lpszMenuName: PCWSTR::null(),
            lpszClassName: PCWSTR(class.as_ptr()),
        };
        let _ = RegisterClassW(&wc);
        let title: Vec<u16> = WINDOW_TITLE.encode_utf16().chain(std::iter::once(0)).collect();
        let sw = GetSystemMetrics(SM_CXSCREEN);
        let sh = GetSystemMetrics(SM_CYSCREEN);
        let ex = WS_EX_LAYERED | WS_EX_TRANSPARENT | WS_EX_TOPMOST | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE;
        let created = match CreateWindowExW(
            ex,
            PCWSTR(class.as_ptr()),
            PCWSTR(title.as_ptr()),
            WS_POPUP,
            0,
            0,
            sw,
            sh,
            None,
            None,
            None,
            None,
        ) {
            Ok(h) => h,
            Err(e) => {
                log::error!(target: "loy::assistant", "[hud-native] 建窗失败: {e}");
                return HWND::default();
            }
        };
        HWND_RAW.store(created.0 as isize, Ordering::Relaxed);
        created
    }
}

/// 渲染并提交到屏幕（`UpdateLayeredWindow` 逐像素 alpha）。
fn present() {
    let h = ensure_window();
    if h.0.is_null() {
        return;
    }
    let (mut w, mut hgt) = (0i32, 0i32);
    unsafe {
        let mut r = RECT::default();
        let _ = windows::Win32::UI::WindowsAndMessaging::GetWindowRect(h, &mut r);
        w = r.right - r.left;
        hgt = r.bottom - r.top;
    }
    if w <= 0 || hgt <= 0 {
        return;
    }
    let json = snapshot().lock().map(|s| s.clone()).unwrap_or_default();
    let pix = render(&json, w, hgt);
    unsafe {
        let screen = GetDC(None);
        let mem = CreateCompatibleDC(Some(screen));
        let mut bi = BITMAPINFO::default();
        bi.bmiHeader = BITMAPINFOHEADER {
            biSize: std::mem::size_of::<BITMAPINFOHEADER>() as u32,
            biWidth: w,
            biHeight: -hgt,
            biPlanes: 1,
            biBitCount: 32,
            biCompression: BI_RGB.0,
            ..Default::default()
        };
        let mut bits: *mut core::ffi::c_void = std::ptr::null_mut();
        if let Ok(dib) = CreateDIBSection(Some(mem), &bi, DIB_RGB_COLORS, &mut bits, None, 0) {
            std::ptr::copy_nonoverlapping(pix.as_ptr(), bits as *mut u8, pix.len());
            let old = SelectObject(mem, HGDIOBJ(dib.0));
            let mut pt_dst = POINT { x: 0, y: 0 };
            let mut r = RECT::default();
            let _ = windows::Win32::UI::WindowsAndMessaging::GetWindowRect(h, &mut r);
            pt_dst.x = r.left;
            pt_dst.y = r.top;
            let size = SIZE { cx: w, cy: hgt };
            let pt_src = POINT { x: 0, y: 0 };
            let blend = BLENDFUNCTION {
                BlendOp: 0, // AC_SRC_OVER
                BlendFlags: 0,
                SourceConstantAlpha: 255,
                AlphaFormat: 1, // AC_SRC_ALPHA
            };
            let _ = UpdateLayeredWindow(
                h,
                Some(screen),
                Some(&pt_dst),
                Some(&size),
                Some(mem),
                Some(&pt_src),
                COLORREF(0),
                Some(&blend),
                ULW_ALPHA,
            );
            SelectObject(mem, HGDIOBJ(old.0));
            let _ = DeleteObject(HGDIOBJ(dib.0));
        }
        let _ = DeleteDC(mem);
        ReleaseDC(None, screen);
    }
}

/// 显示/隐藏（`enabled=false` 仅隐藏，不销毁窗口——避免反复重建）。
///
/// 首次启用时拉起**跟随线程**：400ms 采样目标游戏窗口矩形 → 对齐（未找到窗口则不猜、
/// 保持原位），与 `overlay_follow_target` 同拍。
pub fn set_visible(app: &tauri::AppHandle, enabled: bool) {
    // 幂等闸：状态无变化直接返回（此前每拍 set_visible(false) 都落一条日志，
    // 把真实会话日志刷穿——「显示=false」2 秒一条的刷屏源）。
    if VISIBLE.load(Ordering::Relaxed) == enabled {
        return;
    }
    let h = ensure_window();
    if h.0.is_null() {
        return;
    }
    VISIBLE.store(enabled, Ordering::Relaxed);
    unsafe {
        let _ = ShowWindow(h, if enabled { SW_SHOWNOACTIVATE } else { SW_HIDE });
        if enabled {
            let _ = SetWindowPos(h, Some(HWND_TOPMOST), 0, 0, 0, 0, SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE | SWP_SHOWWINDOW);
            present();
        }
    }
    if enabled {
        ensure_follow_thread(app.clone());
    }
    log::info!(target: "loy::assistant", "[hud-native] 显示={enabled}");
}

/// 跟随线程（进程内只起一次）。
fn ensure_follow_thread(app: tauri::AppHandle) {
    static STARTED: AtomicBool = AtomicBool::new(false);
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        let mut last: Option<(i32, i32, u32, u32)> = None;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(400));
            if !VISIBLE.load(Ordering::Relaxed) {
                last = None;
                continue;
            }
            let Some(rect) = crate::assistant_overlay::target_window_rect(&app) else {
                continue;
            };
            if last == Some(rect) {
                continue;
            }
            last = Some(rect);
            set_rect(rect.0, rect.1, rect.2 as i32, rect.3 as i32);
            log::info!(
                target: "loy::assistant",
                "[hud-native] 对齐游戏窗口 ({},{}) {}x{}",
                rect.0, rect.1, rect.2, rect.3
            );
        }
    });
}

/// 把窗口对齐到目标矩形（物理像素；游戏窗口跟随调用）。
pub fn set_rect(x: i32, y: i32, w: i32, h: i32) {
    let hw = hwnd();
    if hw.0.is_null() || w <= 0 || h <= 0 {
        return;
    }
    unsafe {
        let _ = SetWindowPos(hw, Some(HWND_TOPMOST), x, y, w, h, SWP_NOACTIVATE);
    }
    if VISIBLE.load(Ordering::Relaxed) {
        present();
    }
}

pub fn is_visible() -> bool {
    let h = hwnd();
    !h.0.is_null() && unsafe { IsWindowVisible(h).as_bool() }
}

/// 前端推送快照 → 存 + 重绘。
pub fn push(snapshot_json: &str) {
    if let Ok(mut slot) = snapshot().lock() {
        *slot = snapshot_json.to_string();
    }
    if VISIBLE.load(Ordering::Relaxed) {
        present();
    }
}

pub fn destroy() {
    let h = hwnd();
    if !h.0.is_null() {
        unsafe {
            let _ = DestroyWindow(h);
        }
        HWND_RAW.store(0, Ordering::Relaxed);
    }
}
