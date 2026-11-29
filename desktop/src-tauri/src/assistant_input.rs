//! 悬浮助手 · 目标窗口输入注入（批 11 第一阶段 2026-09-22：模拟点击 + Esc 键 +
//! dry_run 坐标换算；ADR-086 B1 2026-10-05：新增长按 `assistant_press_client` 与
//! 滚轮 `assistant_scroll_client`——首发随机精灵长按弹窗（阈值≈0.5s，按住 800ms
//! 留余量）与弹窗内闭环滚动（滚到底→回滚步进，格数由帧验证收敛）所需基元）。
//!
//! 用途边界（用户契约）：**点击用户自己的游戏客户端**查看首发精灵详情弹窗——
//! 输入只发向已定位的目标窗口客户区坐标，不做全局键鼠监听。
//!
//! 前置链路复用（L2-011 单点）：`frame_pool::find_target_hwnd`（窗口定位）与
//! `lib.rs::client_area_rect`（客户区屏幕物理像素矩形——PerMonitorV2 坐标系前提见其
//! 文档）。SendInput 要求目标前台：置前失败如实报错（occluder_at 诊断注释预告的链路）。
//!
//! 坐标契约：入参 `x_ratio`/`y_ratio` 为**客户区比例**（0.0-1.0，与区域标定
//! RegionRatio 同一空间）——不接收屏幕绝对像素（分辨率/窗口位置变化即失效，禁跨调用
//! 传递物理坐标，L1-016 隔离变化点）。换算：`origin + ratio * client_size`。
//!
//! dry_run：只做定位/置前检查/坐标换算并返回目标屏幕坐标，**不发输入**（供 TS 侧
//! 预检与无实机测试；契约规定批 11 弹窗识别回填待取证帧标定，dry_run 是标定工具）。
//!
//! 滚轮契约：`notches > 0` = 滚轮前推（内容上移/看更早内容），`< 0` = 下拉。每格
//! 发一个独立 WHEEL 事件（部分游戏按事件采样，合并大 delta 会丢步）；**一格对应
//! 多少像素不作契约**（跨分辨率/跨输入方式不同，ADR-086 AD-2 闭环靠帧验证收敛）。
//!
//! 合规：✅ 符合 L1-012（Tauri command 契约集中）、L1-019（失败如实，不静默重试）、
//! L2-008（单组件专注）、L2-015（unsafe 收敛于 SendInput 调用点，安全前提 = 结构体
//! 按 Win32 文档置零初始化、cbSize 正确）。

use serde::Serialize;
use windows::Win32::Foundation::HWND;
use windows::Win32::UI::Input::KeyboardAndMouse::{
    SendInput, INPUT, INPUT_KEYBOARD, INPUT_MOUSE, KEYBDINPUT, KEYBD_EVENT_FLAGS, KEYEVENTF_KEYUP,
    MOUSEEVENTF_ABSOLUTE, MOUSEEVENTF_LEFTDOWN, MOUSEEVENTF_LEFTUP, MOUSEEVENTF_MOVE,
    MOUSEEVENTF_WHEEL, MOUSEINPUT, VIRTUAL_KEY, VK_ESCAPE,
};
use windows::Win32::UI::WindowsAndMessaging::{
    GetForegroundWindow, IsIconic, SetForegroundWindow, ShowWindow, SW_RESTORE,
};

/// Win32 滚轮一格的标准 delta（WM_MOUSEWHEEL 契约常量）。
const WHEEL_DELTA: i32 = 120;

/// 点击/长按/滚轮命令共用结果（dry_run 与真发送同形，便于消费端统一呈现；
/// `clicked` 语义随命令为「已发送输入」）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClickResult {
    /// 是否真实发送了输入（false = dry_run）。
    pub clicked: bool,
    /// 目标屏幕物理像素坐标（换算产物；dry_run 供预检）。
    pub screen_x: i32,
    pub screen_y: i32,
    /// 客户区尺寸（诊断）。
    pub client_w: u32,
    pub client_h: u32,
    /// 置前动作说明（已置前/已恢复/失败原因）。
    pub foreground_note: String,
}

/// 客户区比例坐标 → 屏幕物理像素。
fn ratio_to_screen(
    hwnd: HWND,
    x_ratio: f64,
    y_ratio: f64,
) -> Result<(i32, i32, u32, u32), String> {
    let (ox, oy, w, h) = crate::client_area_rect(hwnd)?;
    if w == 0 || h == 0 {
        return Err("客户区尺寸为 0（窗口最小化或未就绪）".to_string());
    }
    let x = ox + (x_ratio.clamp(0.0, 1.0) * w as f64).round() as i32;
    let y = oy + (y_ratio.clamp(0.0, 1.0) * h as f64).round() as i32;
    Ok((x, y, w, h))
}

/// 命令公共前置：定位窗口 → 换算坐标 →（非 dry_run）置前。
fn prepare_target(
    needle: &str,
    x_ratio: f64,
    y_ratio: f64,
    dry_run: bool,
) -> Result<(HWND, i32, i32, u32, u32, String), String> {
    let hwnd = crate::frame_pool::find_target_hwnd(&needle.to_lowercase())
        .ok_or_else(|| format!("未找到目标窗口「{needle}」"))?;
    let (sx, sy, w, h) = ratio_to_screen(hwnd, x_ratio, y_ratio)?;
    let fg_note = if dry_run {
        "dry_run：未置前未点击".to_string()
    } else {
        bring_to_front(hwnd)?
    };
    Ok((hwnd, sx, sy, w, h, fg_note))
}

/// 置前目标窗口（最小化先恢复；SendInput 的前置要求）。
fn bring_to_front(hwnd: HWND) -> Result<String, String> {
    unsafe {
        if IsIconic(hwnd).as_bool() {
            let _ = ShowWindow(hwnd, SW_RESTORE);
        }
        if GetForegroundWindow() == hwnd {
            return Ok("已在前台".to_string());
        }
        if !SetForegroundWindow(hwnd).as_bool() {
            // 失败常见因：前台锁定（另一进程刚收输入）。如实上报，调用方可提示用户点一下游戏窗口。
            return Err("置前失败（系统前台锁定）——请先手动点一下游戏窗口再重试".to_string());
        }
    }
    Ok("已置前".to_string())
}

/// 屏幕物理像素 → SendInput 绝对坐标归一化（0-65535 虚拟屏）。
fn to_absolute(x: i32, y: i32) -> (i32, i32) {
    // 虚拟屏尺寸经 GetSystemMetrics(SM_CXSCREEN/SM_CYSCREEN) 取主屏（目标游戏通常主屏）。
    use windows::Win32::UI::WindowsAndMessaging::{
        GetSystemMetrics, SM_CXSCREEN, SM_CYSCREEN,
    };
    let (sw, sh) = unsafe { (GetSystemMetrics(SM_CXSCREEN), GetSystemMetrics(SM_CYSCREEN)) };
    if sw <= 0 || sh <= 0 {
        return (0, 0);
    }
    (
        (x as f64 / sw as f64 * 65535.0).round() as i32,
        (y as f64 / sh as f64 * 65535.0).round() as i32,
    )
}

/// 鼠标事件标志位（MOUSEEVENTF_* 组合）；别名仅为闭包/结构体字段类型可写（windows
/// crate 的类型别名是同型 u32 集合，取其共同承载类型）。
type MOUSE_EVENT_FLAGS_MARKER = windows::Win32::UI::Input::KeyboardAndMouse::MOUSE_EVENT_FLAGS;

/// 发送一串鼠标事件（每事件 = flags + mouseData；dx/dy 统一填绝对坐标——定位类
/// 事件用之，滚轮事件忽略之）。安全前提：INPUT 按 Win32 文档零初始化 + cbSize。
fn send_mouse_events(
    ax: i32,
    ay: i32,
    events: &[(MOUSE_EVENT_FLAGS_MARKER, u32)],
) -> Result<(), String> {
    let (dx, dy) = to_absolute(ax, ay);
    let inputs: Vec<INPUT> = events
        .iter()
        .map(|(flags, mouse_data)| {
            let mut input: INPUT = unsafe { std::mem::zeroed() };
            input.r#type = INPUT_MOUSE;
            input.Anonymous.mi = MOUSEINPUT {
                dx,
                dy,
                mouseData: *mouse_data,
                dwFlags: *flags,
                time: 0,
                dwExtraInfo: 0,
            };
            input
        })
        .collect();
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    if sent != inputs.len() as u32 {
        return Err(format!(
            "SendInput 未全发（sent={sent}/{}；UIPI/权限拒绝常见）",
            inputs.len()
        ));
    }
    Ok(())
}

/// 模拟一次左键单击（目标窗口客户区比例坐标）。
///
/// `dry_run = true` 只换算坐标不发输入（取证标定工具，见模块头）。
#[tauri::command]
#[cfg(windows)]
pub fn assistant_click_client(
    needle: String,
    x_ratio: f64,
    y_ratio: f64,
    dry_run: Option<bool>,
) -> Result<ClickResult, String> {
    let dry = dry_run.unwrap_or(false);
    let (_hwnd, sx, sy, w, h, fg_note) = prepare_target(&needle, x_ratio, y_ratio, dry)?;
    if dry {
        return Ok(ClickResult {
            clicked: false,
            screen_x: sx,
            screen_y: sy,
            client_w: w,
            client_h: h,
            foreground_note: fg_note,
        });
    }
    send_mouse_events(
        sx,
        sy,
        &[
            (MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_LEFTDOWN, 0),
            (MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_LEFTUP, 0),
        ],
    )?;
    Ok(ClickResult {
        clicked: true,
        screen_x: sx,
        screen_y: sy,
        client_w: w,
        client_h: h,
        foreground_note: fg_note,
    })
}

/// 模拟一次左键**长按**：按下 → 保持 `hold_ms` → 释放（ADR-086 B1）。
///
/// 首发随机精灵弹窗的游戏长按阈值 ≈0.5s（录屏两次实测 0.53/0.60s），调用方建议
/// `hold_ms = 800` 留余量。上限 10s 防呆（命令线程阻塞上限，超限如实报错）。
#[tauri::command]
#[cfg(windows)]
pub fn assistant_press_client(
    needle: String,
    x_ratio: f64,
    y_ratio: f64,
    hold_ms: u64,
    dry_run: Option<bool>,
) -> Result<ClickResult, String> {
    if hold_ms > 10_000 {
        return Err(format!("hold_ms={hold_ms} 超上限 10000（防呆）"));
    }
    let dry = dry_run.unwrap_or(false);
    let (_hwnd, sx, sy, w, h, fg_note) = prepare_target(&needle, x_ratio, y_ratio, dry)?;
    if dry {
        return Ok(ClickResult {
            clicked: false,
            screen_x: sx,
            screen_y: sy,
            client_w: w,
            client_h: h,
            foreground_note: fg_note,
        });
    }
    send_mouse_events(sx, sy, &[(MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_LEFTDOWN, 0)])?;
    // 按住期间光标钉在原位（无移动事件）；释放作为独立事件补发。
    std::thread::sleep(std::time::Duration::from_millis(hold_ms));
    send_mouse_events(sx, sy, &[(MOUSEEVENTF_ABSOLUTE | MOUSEEVENTF_LEFTUP, 0)])?;
    Ok(ClickResult {
        clicked: true,
        screen_x: sx,
        screen_y: sy,
        client_w: w,
        client_h: h,
        foreground_note: fg_note,
    })
}

/// 模拟滚轮滚动 `notches` 格（ADR-086 B1；先移动光标到目标点再滚——游戏内部
/// 命中测试以光标位置为准）。`notches > 0` = 前推（内容上移），`< 0` = 下拉；
/// 每格独立 WHEEL 事件（见模块头滚轮契约）。上限 ±50 格防呆。
#[tauri::command]
#[cfg(windows)]
pub fn assistant_scroll_client(
    needle: String,
    x_ratio: f64,
    y_ratio: f64,
    notches: i32,
    dry_run: Option<bool>,
) -> Result<ClickResult, String> {
    if notches.abs() > 50 {
        return Err(format!("notches={notches} 超上限 ±50（防呆）"));
    }
    let dry = dry_run.unwrap_or(false);
    let (_hwnd, sx, sy, w, h, fg_note) = prepare_target(&needle, x_ratio, y_ratio, dry)?;
    if dry {
        return Ok(ClickResult {
            clicked: false,
            screen_x: sx,
            screen_y: sy,
            client_w: w,
            client_h: h,
            foreground_note: fg_note,
        });
    }
    // 逐格事件（部分游戏按事件采样）；delta 符号 = Win32 滚轮契约（正=前推），
    // 负值按补码写入 u32 字段（WM_MOUSEWHEEL 语义不变）。
    let delta: u32 = if notches >= 0 { WHEEL_DELTA as u32 } else { (-WHEEL_DELTA) as u32 };
    let events: Vec<(MOUSE_EVENT_FLAGS_MARKER, u32)> = std::iter
        ::repeat_n((MOUSEEVENTF_WHEEL, delta), notches.unsigned_abs() as usize)
        .collect();
    // 首事件先落位（ABSOLUTE|MOVE），滚轮事件本身忽略 dx/dy。
    let mut all = vec![(MOUSEEVENTF_MOVE | MOUSEEVENTF_ABSOLUTE, 0)];
    all.extend(events);
    send_mouse_events(sx, sy, &all)?;
    Ok(ClickResult {
        clicked: true,
        screen_x: sx,
        screen_y: sy,
        client_w: w,
        client_h: h,
        foreground_note: fg_note,
    })
}

/// 模拟按一次 Esc（关闭游戏弹窗的通用手段；批 11 取证流程的收尾动作；ADR-086
/// AD-7 弹窗关闭双预案之一，待实机定案）。
#[tauri::command]
#[cfg(windows)]
pub fn assistant_send_escape(needle: String) -> Result<bool, String> {
    let hwnd = crate::frame_pool::find_target_hwnd(&needle.to_lowercase())
        .ok_or_else(|| format!("未找到目标窗口「{needle}」"))?;
    bring_to_front(hwnd)?;
    let mk_key = |flags: KEYBD_EVENT_FLAGS| {
        let mut input: INPUT = unsafe { std::mem::zeroed() };
        input.r#type = INPUT_KEYBOARD;
        input.Anonymous.ki = KEYBDINPUT {
            wVk: VIRTUAL_KEY(VK_ESCAPE.0),
            wScan: 0,
            dwFlags: flags,
            time: 0,
            dwExtraInfo: 0,
        };
        input
    };
    let inputs = [mk_key(KEYBD_EVENT_FLAGS(0)), mk_key(KEYEVENTF_KEYUP)];
    let sent = unsafe { SendInput(&inputs, std::mem::size_of::<INPUT>() as i32) };
    Ok(sent == 2)
}
