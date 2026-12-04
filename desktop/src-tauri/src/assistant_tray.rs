//! 系统托盘驻留（ADR-118）：托盘图标 + 右键菜单（打开主窗口 / 开机自启 / 退出应用）。
//!
//! 背景（ADR-118 §1）：此前无托盘——关主窗后进程不退（浮窗窗/悬浮球/协议采集线程/全局
//! 热键仍在），且没有任何可见入口，只能任务管理器杀（用户「残留进程没法清除」）。本模块
//! 提供：①常驻托盘图标（双击=打开主窗，右键=菜单）；②退出应用走 `app.exit(0)` ⇒
//! `RunEvent::Exit → stop_for_exit()` 既有清理链（pcap 释放，不留采集僵尸）。
//!
//! 关闭主窗行为（`closeBehavior`，ADR-118 D6 默认「最小化到托盘」）的**分支判定在
//! `lib.rs#on_window_event`**；本模块只提供托盘侧入口与「首次最小化」一次性提示
//! （`maybe_show_tray_hint`，D7）。
//!
//! 开机自启（D5）：真相源 = `HKCU\Software\Microsoft\Windows\CurrentVersion\Run` 注册表值
//! （托盘勾选与设置页开关共用；任一侧变更后回写勾选态）。边界：MSIX 打包形态下注册表 Run
//! 键受虚拟化限制，需换 StartupTask API（ADR-118 §5 已登记，本批按便携 exe 形态实现）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use tauri::menu::{CheckMenuItem, CheckMenuItemBuilder, MenuBuilder, MenuItemBuilder};
use tauri::tray::{MouseButton, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Emitter, Manager};

/// 托盘稳定 id（进程内唯一；`--multi-instance` 双开时为两个进程各一枚图标，属预期）。
pub const TRAY_ID: &str = "loy-assistant-tray";
const MENU_ID_OPEN_MAIN: &str = "tray_open_main";
const MENU_ID_STOP_BATTLE: &str = "tray_stop_battle";
const MENU_ID_AUTOSTART: &str = "tray_autostart";
const MENU_ID_EXIT: &str = "tray_exit";
/// 只开关浮窗（不退出程序，不影响流量采集）。
const MENU_ID_TOGGLE_OVERLAY: &str = "tray_toggle_overlay";

/// 托盘 tooltip：常驻「双击打开」指引（D7 「常驻提示面」——一次性弹窗之外的兜底指引）。
const TRAY_TOOLTIP: &str = "Loy Showdown · 双击打开主窗口，右键更多";

/// 注册表 Run 键路径 / 值名（开机自启）。
const RUN_KEY_PATH: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
const AUTOSTART_VALUE_NAME: &str = "LoyShowdownAssistant";

/// 托盘运行时句柄（manage 到 App 上）。
pub struct TrayHandles {
    /// 自启勾选项句柄（设置页与托盘双入口共用；变更后回写勾选态）。
    autostart_item: Mutex<Option<CheckMenuItem<tauri::Wry>>>,
    /// 「首次最小化到托盘」一次性提示闸（**每次运行**首次，D7 口径；进程内 AtomicBool）。
    hint_shown: AtomicBool,
}

impl Default for TrayHandles {
    fn default() -> Self {
        Self {
            autostart_item: Mutex::new(None),
            hint_shown: AtomicBool::new(false),
        }
    }
}

// ─────────────────────────────────────────────────────────────────────────────
// 开机自启（注册表）
// ─────────────────────────────────────────────────────────────────────────────

/// 当前 exe 的启动命令行（带引号防路径含空格）+ 一次 log 方便排障。
fn exe_command_line() -> Result<String, String> {
    let exe = std::env::current_exe().map_err(|e| format!("取当前程序路径失败: {e}"))?;
    Ok(format!("\"{}\"", exe.display()))
}

/// 读注册表：开机自启是否已启用（值存在且非空即视为启用，校验路径归属不在本命令口径内）。
pub fn is_autostart_enabled() -> bool {
    winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .open_subkey(RUN_KEY_PATH)
        .and_then(|k| k.get_value::<String, _>(AUTOSTART_VALUE_NAME))
        .map(|v| !v.trim().is_empty())
        .unwrap_or(false)
}

/// 写注册表（启用=写当前 exe 路径；禁用=删值，值不存在视同成功）。返回落库后的实际状态。
fn set_autostart(enabled: bool) -> Result<bool, String> {
    let key = winreg::RegKey::predef(winreg::enums::HKEY_CURRENT_USER)
        .open_subkey_with_flags(
            RUN_KEY_PATH,
            winreg::enums::KEY_READ | winreg::enums::KEY_WRITE,
        )
        .map_err(|e| format!("打开注册表 Run 键失败: {e}"))?;
    if enabled {
        let cmd = exe_command_line()?;
        key.set_value(AUTOSTART_VALUE_NAME, &cmd)
            .map_err(|e| format!("写入开机自启失败: {e}"))?;
        log::info!(target: "loy::assistant", "[tray] 开机自启已启用：{cmd}");
    } else {
        match key.delete_value(AUTOSTART_VALUE_NAME) {
            Ok(()) => log::info!(target: "loy::assistant", "[tray] 开机自启已关闭"),
            Err(e) => {
                // 值本就不存在（NotFound）视同关闭成功；其余错误如实上报。
                let msg = e.to_string();
                if !msg.contains("os error 2") {
                    return Err(format!("删除开机自启失败: {e}"));
                }
            }
        }
    }
    Ok(is_autostart_enabled())
}

/// 回写托盘勾选态（供托盘点击与设置页两个入口调用）。
fn sync_autostart_check(app: &AppHandle, checked: bool) {
    if let Some(handles) = app.try_state::<TrayHandles>() {
        if let Ok(guard) = handles.autostart_item.lock() {
            if let Some(item) = guard.as_ref() {
                if let Err(e) = item.set_checked(checked) {
                    log::warn!(target: "loy::assistant", "[tray] 回写自启勾选态失败: {e}");
                }
            }
        }
    }
}

/// 设置页读开机自启（真相源=注册表，非本地存储）。
#[tauri::command]
pub fn assistant_get_autostart() -> Result<bool, String> {
    Ok(is_autostart_enabled())
}

/// 设置页写开机自启；返回落库后的实际状态（供前端回读校准）。
#[tauri::command]
pub fn assistant_set_autostart(app: AppHandle, enabled: bool) -> Result<bool, String> {
    let actual = set_autostart(enabled)?;
    sync_autostart_check(&app, actual);
    Ok(actual)
}

// ─────────────────────────────────────────────────────────────────────────────
// 关闭到托盘的一次性提示（D7）
// ─────────────────────────────────────────────────────────────────────────────

/// 「每次运行首次最小化到托盘」弹一次信息框（D7）。重复调用 no-op。
///
/// 用非阻塞 `show(callback)`：不阻塞窗口事件回调；关窗后进程仍在跑，弹窗独立存活。
pub fn maybe_show_tray_hint(app: &AppHandle) {
    let Some(handles) = app.try_state::<TrayHandles>() else {
        return;
    };
    if handles.hint_shown.swap(true, Ordering::SeqCst) {
        return;
    }
    use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
    app.dialog()
        .message(
            "窗口已最小化到系统托盘，程序继续在后台运行（对局记录/识别不受影响）。\n\n\
             · 双击右下角托盘图标：重新打开本窗口\n\
             · 右键托盘图标：退出应用 / 设置开机自启\n\n\
             （此提示每次启动仅出现一次；可在「设置 → 悬浮战斗助手」把关闭行为改为「退出应用」）",
        )
        .title("Loy Showdown · 仍在后台运行")
        .kind(MessageDialogKind::Info)
        .show(|_| {});
}

// ─────────────────────────────────────────────────────────────────────────────
// 托盘创建与事件
// ─────────────────────────────────────────────────────────────────────────────

/// setup 建托盘（主线程）。失败返回 Err 由调用方留痕、**不阻断启动**。
///
/// 图标 = `default_window_icon()`（tauri.conf.json bundle.icon 内嵌图标，运行时免解码：
/// 无需 image-png/image-ico feature）。菜单三项最小集（D4）；左键不弹菜单（留给双击开窗）。
pub fn create_at_setup(app: &AppHandle) -> Result<(), String> {
    let open_main = MenuItemBuilder::with_id(MENU_ID_OPEN_MAIN, "打开主窗口")
        .build(app)
        .map_err(|e| format!("建托盘菜单项（打开主窗口）失败: {e}"))?;
    // ADR-265 D4：冗余出口——球被拖出屏/遮挡、主窗已关时，仍能一步止损，不必「开主窗→找停止」。
    let stop_battle = MenuItemBuilder::with_id(MENU_ID_STOP_BATTLE, "停止本局")
        .build(app)
        .map_err(|e| format!("建托盘菜单项（停止本局）失败: {e}"))?;
    let autostart = CheckMenuItemBuilder::with_id(MENU_ID_AUTOSTART, "开机自启")
        .checked(is_autostart_enabled())
        .build(app)
        .map_err(|e| format!("建托盘菜单项（开机自启）失败: {e}"))?;
    let exit = MenuItemBuilder::with_id(MENU_ID_EXIT, "退出应用")
        .build(app)
        .map_err(|e| format!("建托盘菜单项（退出应用）失败: {e}"))?;
    let menu = MenuBuilder::new(app)
        .items(&[&open_main, &stop_battle, &autostart, &exit])
        .build()
        .map_err(|e| format!("建托盘菜单失败: {e}"))?;
    let icon = app
        .default_window_icon()
        .cloned()
        .ok_or_else(|| "缺少默认窗口图标（bundle.icon 未配置？）——托盘不可用".to_string())?;

    let tray = TrayIconBuilder::with_id(TRAY_ID)
        .icon(icon)
        .tooltip(TRAY_TOOLTIP)
        .menu(&menu)
        // 左键不弹菜单：双击（`TrayIconEvent::DoubleClick`）留给「打开主窗口」；右键 = 菜单。
        .show_menu_on_left_click(false)
        .on_menu_event(|app, event| match event.id().as_ref() {
            MENU_ID_OPEN_MAIN => {
                let existed = crate::open_main_window_and_focus(app);
                log::info!(
                    target: "loy::assistant",
                    "[tray] 菜单：打开主窗口（{}）",
                    if existed { "已存在" } else { "曾关闭→已重建" }
                );
            }
            MENU_ID_STOP_BATTLE => {
                // 与悬浮球右键/结束确认同事件同语义（前端 stop_only 分支幂等）：
                // 未运行时是无害 no-op，故不做托盘侧运行态跟踪（避免第二本账）。
                let _ = app.emit(
                    crate::assistant_overlay::EV_AUTO_TOGGLE,
                    serde_json::json!({ "stop_only": true }),
                );
                log::info!(target: "loy::assistant", "[tray] 菜单：停止本局（stop_only）");
            }
            MENU_ID_AUTOSTART => {
                // muda 勾选项**不自动翻转**：读注册表当前态→取反→落库→回写勾选（真相源=注册表）。
                let next = !is_autostart_enabled();
                match set_autostart(next) {
                    Ok(actual) => sync_autostart_check(app, actual),
                    Err(e) => log::warn!(target: "loy::assistant", "[tray] 切换开机自启失败: {e}"),
                }
            }
            MENU_ID_TOGGLE_OVERLAY => {
                let app = app.clone();
                tauri::async_runtime::spawn(async move {
                    let visible = app
                        .get_webview_window(crate::assistant_overlay::OVERLAY_LABEL)
                        .and_then(|w| w.is_visible().ok())
                        .unwrap_or(false);
                    if visible {
                        let _ = crate::assistant_overlay::overlay_hide_force(app.clone()).await;
                        log::info!(target: "loy::assistant", "[tray] 菜单：隐藏浮窗（流量采集继续）");
                    } else {
                        let _ = crate::assistant_overlay::overlay_show(app.clone(), None).await;
                        log::info!(target: "loy::assistant", "[tray] 菜单：显示浮窗");
                    }
                });
            }
            MENU_ID_EXIT => {
                log::info!(target: "loy::assistant", "[tray] 菜单：退出应用");
                // ADR-449 D2：退出守护在**入口**立即 arm（不依赖 RunEvent::Exit——
                // 实测 Exit 里的 8s 兜底会被 ExitProcess 一并终止，4 个月 0 次触发）。
                crate::exit_guard::arm("tray");
                // 闪退取证（2026-10-31）：先打正常退出标记，再走既有退出清理链
                // （RunEvent::Exit → stop_for_exit 释放 pcap，不留采集僵尸）。
                crate::crash_forensics::mark_exit(Some(0), "tray_exit");
                app.exit(0);
            }
            _ => {}
        })
        .on_tray_icon_event(|tray, event| {
            if let TrayIconEvent::DoubleClick {
                button: MouseButton::Left,
                ..
            } = event
            {
                let app = tray.app_handle();
                let existed = crate::open_main_window_and_focus(app);
                log::info!(
                    target: "loy::assistant",
                    "[tray] 双击托盘：打开主窗口（{}）",
                    if existed { "已存在" } else { "曾关闭→已重建" }
                );
            }
        })
        .build(app)
        .map_err(|e| format!("创建系统托盘失败: {e}"))?;

    app.manage(TrayHandles {
        autostart_item: Mutex::new(Some(autostart)),
        hint_shown: AtomicBool::new(false),
    });
    // 托盘持有 TrayIcon：句柄存进 App 状态（drop 即图标消失，故必须持有）。
    app.manage(tray);
    log::info!(target: "loy::assistant", "[tray] 系统托盘已就绪（ADR-118：双击开窗/右键菜单）");
    Ok(())
}
