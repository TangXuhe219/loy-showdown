//! 悬浮战斗助手浮窗 + 全局热键（ADR-018 桌面落地，W7/E1）。
//!
//! 对照 Flutter 参考端 `lib/overlay/overlay_main_windows.dart` 的通道语义设计事件桥
//! （desktop_multi_window 双向通道 → Tauri 全局 event）：
//!
//! | Flutter 通道方法（主→浮窗） | Tauri 事件名                  | 载荷                |
//! |-----------------------------|-------------------------------|---------------------|
//! | pushBattleState/showBattleOverlay | `loy:overlay:battle-state` | `{ json }` 状态镜像 |
//! | hideBattleOverlay           | `loy:overlay:battle-hide`     | 无                  |
//! | showLineupPanel             | `loy:overlay:lineup-show`     | `{ json }` 面板载荷（state=loading/result/error/lead_analysis） |
//! | hideLineupPanel             | `loy:overlay:lineup-hide`     | 无                  |
//! | showWhoFirstPanel           | `loy:overlay:who-first-show`  | `{ json }` 击杀预判 `{myMayDie,enemyMayDie}` |
//! | hideWhoFirstPanel           | `loy:overlay:who-first-hide`  | 无                  |
//! | showBriefNote               | `loy:overlay:brief-note`      | `{ text }`（6s 自动消失） |
//! | setOverlayInputFocus        | （浮窗直接调 `overlay_request_focus` 命令） | — |
//! | （W38 7A-7 双通道统一）      | `overlay_push_battle_state` 命令 | `{ json }` 状态镜像（emit + show 一体） |
//!
//! | Flutter 通道方法（浮窗→主） | Tauri 事件名                | 载荷                |
//! |-----------------------------|-----------------------------|---------------------|
//! | userAction                  | `loy:overlay:user-action`   | `{ json }` 用户动作 |
//! | lineupConfirmed             | `loy:overlay:lineup-confirm` | `{ json }` LineupConfirmResult 形状 |
//! | lineupCanceled              | `loy:overlay:lineup-cancel` | 无                  |
//! | analyzeLineup               | `loy:overlay:lineup-analyze` | `{ json }` 编辑后 12 槽阵容 |
//! | whoFirstSelected            | `loy:overlay:who-first-selected` | `{ json }` `{myWentFirst,myDead,enemyDead,myHp,enemyHp}` |
//! | whoFirstClosed              | `loy:overlay:who-first-closed` | 无                |
//! | （requestInitialState）     | `loy:overlay:ready`         | 浮窗就绪，主窗重推最近状态 |
//!
//! 助手侧事件（Rust → 全部窗口）：
//! - `loy:assistant:capture`        热键截图成功（载荷 = DtoWindowCapture JSON）
//! - `loy:assistant:capture-error`  热键截图失败（`{ message }`）
//! - `loy:assistant:auto-toggle`    W51/9A-3 热键启停自动记录（每次按下广播，前端轮询循环消费）
//! - `loy:assistant:foreground`     W38 7A-6 前台检测（`{ active: bool }`；目标游戏或本应用
//!   进程获前台 = true，其余 = false；仅变化时发射，浮窗据此切屏隐藏/恢复）
//!
//! 浮窗看门狗（W38 7A-6，对齐 Flutter battle_overlay_channel.dart 5s/15s 语义）：
//! 浮窗/悬浮球 webview 每 5s 调 `overlay_heartbeat`，Rust 侧线程巡检——某窗口「曾上报过
//! 心跳 + 当前可见 + 静默超 15s」判定 webview 卡死 → `eval("location.reload()")` 热重启。
//! 不可见窗口的 JS 定时器被 WebView2 节流属正常静默，用 is_visible 守卫防误杀。
//!
//! 悬浮球（W38 7A-7 / 2026-09-16 对齐 Android 手动启停语义）：
//! 独立小窗 `assistant_ball`（48×48 置顶可拖拽）**常驻**（应用启动即显示，未运行态置灰），
//! 单击 = 开一局（循环未运行）/ 请求「结束对局？」确认（运行中）、双击 = 复显浮窗战斗卡。
//! 运行态由浮窗侧 `assistantAutoPoller` 经 `overlay_auto_state` 广播同步（灰/蓝两态）。
//!
//! 浮窗窗口属性（对齐 WindowsBattleOverlayApp + window_manager 语义）：
//! 透明 / 无边框 / 置顶 / 跳过任务栏 / 初始隐藏 / 右侧停靠（宽 384，高 max(420, 屏高-16)）；
//! 点击穿透经 `overlay_set_click_through` 可配（对齐 Flutter uiMode inactive=穿透）；
//! 可手动调整大小（ADR-101：宽高均可拖边调整，拖后自动量高停用，「恢复自适应」唤回）。
//!
//! 热键对齐 ADR-018：`RegisterHotKey` 语义改由 tauri-plugin-global-shortcut 提供，
//! 触发即调用与 `capture_window` 命令同源的截图管道，成功后广播 `loy:assistant:capture`。
//! 目标进程名由前端经 `set_assistant_target_process` 同步（localStorage 单一真相源在 JS 侧）。

use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use tauri::{
    AppHandle, Emitter, Manager, State, WebviewUrl, WebviewWindow,
    WebviewWindowBuilder,
};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, ShortcutState};

/// 浮窗窗口 label（capabilities/default.json 的 windows 数组须包含它）。
pub const OVERLAY_LABEL: &str = "overlay";
/// 悬浮球窗口 label（W38 7A-7；capabilities windows 数组须包含它）。
/// 浮窗**默认**宽度（逻辑像素）。
///
/// ADR-316 D2（2026-11-08）：384 → **520**。原 384 是 Flutter 竖长条的产物，
/// B 三页要装「6+6 头像 + 配置条 + 3×3 技能格 + 威胁条」，384 会全程折行。
/// 实际宽度由 [`SIZE_ARBITER`] 的 `width` 持有（可拖 + 持久化），本常量只作初值与兜底。
///
/// 2026-11-14 局12（用户三次反馈「技能挤在一起/信息不全」，并要求**横向拉宽**而非改竖排）：
/// 520 在 A 版左右双区下每侧仅 ~240px ⇒ 3 列每格 ~70px，图标+名字+伤害一行放不下
///（名字被压成 0 宽）。**改布局不如给宽度**：默认 520 → 760，可拖上限 720 → 1000。
/// 窄版（<480）仍由前端切窄布局（稿件契约 A7），不受影响。
///
/// ★ 2026-11-24（ADR-399，用户拍板「整页单列对的…整个窗口还可以再变窄」）：技能区由
/// 「我方|敌方 左右并排、每侧 2 列格」改为**上下排布、每块单列逐行、块内滚动** ⇒ 不再需要
/// 760 才能放下名字。默认 760 → **440**。可拖上下限（280 / 1000）不变，用户仍可自由拖。
/// 前端 `overlay.width.v2` 迁移会把当年被程序抬到 760 的偏好降回 440（见 OverlayRoot）。
/// 本常量只作建窗初值，与前端迁移目标同值，避免建窗 760 再被 JS 收窄的闪动。
/// ★ 2026-12-01（ADR-436 D2，用户拍板「两套 UI 适应不同宽高比 + 横宽头像单行/技能左右分列」）：
/// 默认建窗改为横宽形态 **760×500**（宽 ≥640 走横宽左右分栏，拖窄 <640 前端自动切窄竖单列）；
/// 可拖上限放宽至 1200、下限 340×280。前端 `overlay.width.v3` 迁移会把旧默认 440 升回 760，
/// 尊重用户自定义拖拽尺寸；建窗与前端迁移同值 760，防闪动。
const OVERLAY_WIDTH: f64 = 760.0;
/// 浮窗默认高度（逻辑像素，ADR-436 D2 横宽态默认高 500，不再初始拉成全屏高）。
const OVERLAY_HEIGHT_DEFAULT: f64 = 500.0;
/// 浮窗宽度可拖上限（逻辑像素；ADR-436 D2：2K 屏宽版拉宽需求 1000→1200）。
const OVERLAY_WIDTH_MAX: f64 = 1200.0;
/// 浮窗宽度可拖下限（= 建窗 `min_inner_size` 宽 340；<640 前端自动切窄竖单列）。
const OVERLAY_WIDTH_MIN: f64 = 340.0;
/// 浮窗最小高度（= 建窗 `min_inner_size` 高 280）。
const OVERLAY_MIN_HEIGHT: f64 = 280.0;
/// 悬浮球边长（逻辑像素，对齐参考端 FloatingBall 小载体）。
/// 悬浮球右侧停靠留白（逻辑像素；对齐浮窗 `logical_w - OVERLAY_WIDTH - 8.0` 的 8px 边距）。
/// 目标进程默认值（对齐 Flutter `TargetAppConfig.targetProcessName`）。
pub const DEFAULT_TARGET_PROCESS: &str = "NRC-Win64-Shipping";

// ── 事件名常量（与前端 assistantCapture.ts / assistantOverlayBridge.ts 保持一致） ──
pub const EV_CAPTURE: &str = "loy:assistant:capture";
pub const EV_CAPTURE_ERROR: &str = "loy:assistant:capture-error";
/// 点球被拒：目标游戏客户端未运行（前端渲染「请先启动游戏」提示；2026-09-21 用户口径
/// 「点球开始识别前若游戏没开，应先提示用户开游戏，而不是直接开始识别」）。
pub const EV_TARGET_MISSING: &str = "loy:assistant:target-missing";
/// 热键 / 悬浮球启停自动记录（W51/9A-3；前端 assistantAutoPoller.ts EV_ASSISTANT_AUTO_TOGGLE 消费）。
/// 载荷三态：`{ stop_only: true }` = 仅停止（悬浮球「结束对局」确认）；
/// `{ intent: "start" }` = 球单击「开一局」（显式意图，主窗侧幂等，见 `overlay_auto_loop` 注释）；
/// `{ stop_only: false }` / 空载荷 = 启停切换（全局热键）。
pub const EV_AUTO_TOGGLE: &str = "loy:assistant:auto-toggle";
pub const EV_BATTLE_STATE: &str = "loy:overlay:battle-state";
pub const EV_FOREGROUND: &str = "loy:assistant:foreground";
pub const EV_OVERLAY_REOPEN: &str = "loy:overlay:reopen";
/// 自动循环运行态广播（主窗 → 全部窗口；载荷 `{ json }` = AssistantAutoLoopState）。
/// 悬浮球据此两态换色（灰 = 未启动 / 蓝 = 进行中）并判定单击语义（开一局 / 结束确认）。
pub const EV_AUTO_STATE: &str = "loy:assistant:auto-state";
/// 球窗索取当前运行态（`overlay_auto_loop(action="query")` 广播；主窗监听到即回推 EV_AUTO_STATE）。
pub const EV_AUTO_QUERY: &str = "loy:assistant:auto-state-query";
/// 「结束对局？」确认弹窗（球窗单击 → Rust → 浮窗渲染，对齐 Android showEndBattleConfirm）。
pub const EV_END_CONFIRM: &str = "loy:overlay:end-confirm";
/// 短暂提示（6s 自动消失；前端 `showBriefNote` 同名事件——Rust 侧仅球窗 L-8 自举提示在用，
/// 字面值与 TS `assistantCapture.EV_OVERLAY_BRIEF_NOTE` 逐字一致，改其一须同步）。
pub const EV_OVERLAY_BRIEF_NOTE: &str = "loy:overlay:brief-note";
pub const EV_LINEUP_SHOW: &str = "loy:overlay:lineup-show";
pub const EV_LINEUP_HIDE: &str = "loy:overlay:lineup-hide";
pub const EV_WHO_FIRST_SHOW: &str = "loy:overlay:who-first-show";
pub const EV_WHO_FIRST_HIDE: &str = "loy:overlay:who-first-hide";
/// 浮窗尺寸模式广播（Rust → 浮窗，载荷 `{ auto: bool }`；ADR-101 D1 手动拖拽仲裁）。
/// `auto=false` = 用户拖边改过尺寸、自动量高停用；`auto=true` = 已「恢复自适应」。
/// 字面值与 TS `assistantCapture.EV_OVERLAY_SIZE_MODE` 逐字一致，改其一须同步。
pub const EV_SIZE_MODE: &str = "loy:overlay:size-mode";

// ── ADR-265 D1：浮窗投递可观测 ───────────────────────────────────────────────
//
// 背景：本模块历史 15 处 `deliver(&app, ...)` 把返回值全量丢弃 —— 浮窗未就绪 / 热重启窗口期
// 的载荷静默消失，事后只能靠「用户说没弹」推断。现统一经 [`deliver`]：成功/失败计数，
// 失败留痕（前 3 次逐条 + 每 50 次汇总），并暴露 `overlay_delivery_stats` 供诊断取证。
// 不做 outbox 重放：`EV_OVERLAY_READY` 已有主窗桥补帧（assistantOverlayBridge.ts），
// 再加一层会与既有补帧重复；本批只解决「丢包不可见」。

/// 投递成功计数（进程内累计；诊断用）。
static DELIVERY_OK: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// 投递失败计数（进程内累计）。
static DELIVERY_FAILED: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);
/// 最近一次失败原因（诊断用；空串 = 无失败）。
static DELIVERY_LAST_ERROR: Mutex<String> = Mutex::new(String::new());
/// 最近一次失败的事件名。
static DELIVERY_LAST_EVENT: Mutex<String> = Mutex::new(String::new());

/// 统一投递入口：失败**必留痕**（前 3 次逐条，之后每 50 次汇总，防日志刷屏）。
fn deliver<S: serde::Serialize + Clone>(app: &AppHandle, event: &str, payload: S) {
    use std::sync::atomic::Ordering as AOrd;
    match app.emit(event, payload) {
        Ok(()) => {
            DELIVERY_OK.fetch_add(1, AOrd::Relaxed);
        }
        Err(e) => {
            let n = DELIVERY_FAILED.fetch_add(1, AOrd::Relaxed) + 1;
            if let Ok(mut g) = DELIVERY_LAST_ERROR.lock() {
                *g = e.to_string();
            }
            if let Ok(mut g) = DELIVERY_LAST_EVENT.lock() {
                *g = event.to_string();
            }
            if n <= 3 || n % 50 == 0 {
                let ok = DELIVERY_OK.load(AOrd::Relaxed);
                log::warn!(
                    target: "loy::assistant",
                    "[overlay] 投递失败 #{n}（累计 ok={ok} failed={n}）event={event} err={e}"
                );
            }
        }
    }
}

/// 投递统计（只读；诊断面板/日志取证用）。ADR-265 D1。
#[tauri::command]
pub async fn overlay_delivery_stats() -> Result<String, String> {
    use std::sync::atomic::Ordering as AOrd;
    let ok = DELIVERY_OK.load(AOrd::Relaxed);
    let failed = DELIVERY_FAILED.load(AOrd::Relaxed);
    let last_error = DELIVERY_LAST_ERROR
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    let last_event = DELIVERY_LAST_EVENT
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default();
    Ok(serde_json::json!({
        "ok": ok,
        "failed": failed,
        "lastError": last_error,
        "lastEvent": last_event,
    })
    .to_string())
}

/// 助手运行时配置（JS 侧 localStorage 为单一真相源，启动/变更时经命令同步进来）。
#[derive(Default)]
pub struct AssistantConfig {
    /// 目标进程名（热键截图用；None 回落 [`DEFAULT_TARGET_PROCESS`]）。
    process_name: Mutex<Option<String>>,
    /// 当前已注册热键组合串（重注册前先注销，防残留全局热键占用，对齐 ADR-018）。
    #[allow(dead_code)]
    registered: Mutex<Option<String>>,
    /// 各 webview 窗口最近一次心跳（W38 7A-6 看门狗；label → Instant）。
    last_heartbeat: Mutex<HashMap<String, Instant>>,
    /// 关闭主窗行为（ADR-118 D6）：`"tray"`（默认，最小化到托盘）/ `"exit"`（退出应用）。
    /// 真相源在 JS 侧（localStorage + assistant.json 镜像），启动/变更时经
    /// [`set_assistant_close_behavior`] 同步进来；Rust 侧（`lib.rs#on_window_event`）只消费。
    close_behavior: Mutex<Option<String>>,
}

impl AssistantConfig {
    /// 当前目标进程名（None / 空串回落 [`DEFAULT_TARGET_PROCESS`]）。
    ///
    /// 可见性升 `pub(crate)`（B2 规范 §8.5(4) · D16② 兜底检测唯一 1 处 assistant_overlay
    /// 改动）：线 B2 起采时需判「游戏客户端是否已在运行」，目标名以本方法为单源，
    /// 禁在 B2 侧复制默认值常量。
    pub(crate) fn target_process(&self) -> String {
        self.process_name
            .lock()
            .ok()
            .and_then(|g| g.clone())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| DEFAULT_TARGET_PROCESS.to_string())
    }

    /// 当前关闭主窗行为（ADR-118 D6）：仅显式 `"exit"` 走退出应用分支，其余（未同步/非法值）
    /// 一律回落 `"tray"`——破坏性分支禁被未知值放行。
    pub(crate) fn close_behavior(&self) -> String {
        match self.close_behavior.lock().ok().and_then(|g| g.clone()) {
            Some(v) if v == "exit" => "exit".to_string(),
            _ => "tray".to_string(),
        }
    }
}

/// 前端同步「关闭主窗行为」（ADR-118 D6）：`tray`=最小化到托盘（默认）/ `exit`=退出应用。
/// 非法值一并归一为 `tray`（归一收口在本命令，`on_window_event` 只做二分消费）。
#[tauri::command]
pub async fn set_assistant_close_behavior(
    config: State<'_, AssistantConfig>,
    behavior: String,
) -> Result<(), String> {
    let normalized = if behavior.trim() == "exit" { "exit" } else { "tray" };
    if let Ok(mut g) = config.close_behavior.lock() {
        *g = Some(normalized.to_string());
    }
    log::info!(target: "loy::assistant", "[tray] 关闭主窗行为已同步：{normalized}");
    Ok(())
}

/// 前端同步目标进程名（localStorage 读取方，热键截图管道消费）。
#[tauri::command]
pub async fn set_assistant_target_process(
    config: State<'_, AssistantConfig>,
    name: String,
) -> Result<(), String> {
    if let Ok(mut g) = config.process_name.lock() {
        let trimmed = name.trim().to_string();
        *g = if trimmed.is_empty() { None } else { Some(trimmed) };
    }
    Ok(())
}

/// 前端同步热键设置（`enabled=false` 注销全部热键；变更实时重注册，对齐 ADR-018 设置项）。
///
/// `modifiers`：`ctrl`/`alt`/`shift`/`super` 任意组合；`key`：主键（如 `f9`/`1`/`q`）。
/// 默认 Ctrl+Shift+F9（ADR-018）。仅 Rust 侧注册，无 JS 插件 API 面暴露。
#[tauri::command]
pub async fn set_assistant_hotkey(
    app: AppHandle,
    enabled: bool,
    modifiers: Vec<String>,
    key: String,
) -> Result<(), String> {
    let gs = app.global_shortcut();
    // 先注销既有热键（含上次注册失败残留；未注册时忽略错误）
    let _ = gs.unregister_all();
    // ADR-213 / ADR-323：`unregister_all` 会连带清掉协议开发者热键（Ctrl+Shift+F12）——
    // 这里补回；`ensure_hotkey` 自身 gate-aware，只有 developerMode=staff 才真正注册。
    crate::protocol_dev::ensure_hotkey(&app);
    if !enabled {
        return Ok(());
    }
    let combo = normalize_combo(&modifiers, &key)?;
    // Pressed 触发一次（key-up 不重复触发，对齐 RegisterHotKey WM_HOTKEY 语义）。
    // 2026-10-13 用户口径「快捷键应该只截图不调起」：热键 = **仅单发截图**（对齐设置页
    // 「截图热键」文案）。原 W51/9A-3 的「启停自动记录」toggle 广播已移除——空载荷 toggle
    // 会把没点球的用户直接拽进自动循环（连续抓整帧落盘淹没手动截图 + 唤起记录窗/浮窗链）。
    // 开局/停止的唯一入口 = 悬浮球单击（intent:'start'，见 assistant_ball.rs）与
    // 「结束对局」确认（stop_only）；扫描页启停按钮直调 toggleAssistantAutoLoop 不受影响。
    gs.on_shortcut(combo.as_str(), |app, _shortcut, event| {
        if event.state() == ShortcutState::Pressed {
            // purpose=hotkey_shot（2026-10-13 用户口径「快捷键只截图不调起」第二段）：
            // 带 purpose 的帧被 lineupFlow 跳过（V50 既有语义）⇒ 热键帧不进首发识别管线、
            // 不推浮窗面板，仅落盘采样 + 广播；落盘文件名前缀 shot_（与自动会话帧区分）。
            handle_hotkey_capture_with_purpose(app, Some("hotkey_shot"));
        }
    })
    .map_err(|e| format!("注册热键 {combo} 失败: {e}"))?;
    Ok(())
}

/// 归一化组合键串（插件接受的 `ctrl+shift+f9` 形式），非法成分报错。
fn normalize_combo(modifiers: &[String], key: &str) -> Result<String, String> {
    let key_l = key.trim().to_lowercase();
    if key_l.is_empty() || !key_l.chars().all(|c| c.is_ascii_alphanumeric()) {
        return Err(format!("非法热键主键: {key}"));
    }
    let mut parts: Vec<&str> = Vec::new();
    for m in modifiers {
        let m_l = m.trim().to_lowercase();
        let normalized = match m_l.as_str() {
            "ctrl" | "control" | "cmdorctrl" => "ctrl",
            "alt" | "option" => "alt",
            "shift" => "shift",
            "super" | "meta" | "cmd" | "win" => "super",
            other => return Err(format!("非法热键修饰键: {other}")),
        };
        if !parts.contains(&normalized) {
            parts.push(normalized);
        }
    }
    if parts.is_empty() {
        return Err("热键至少需要一个修饰键（Ctrl/Alt/Shift/Super）".to_string());
    }
    parts.push(&key_l);
    Ok(parts.join("+"))
}

/// 立即截图并广播（与 `capture_window` 命令同源管道）。
///
/// 两个触发源共用：① 全局热键（ADR-018）；② 点球启动（2026-09-16 补的即时首发链）。
/// 两者都在「非主线程」上下文调用（热键回调线程 / `spawn_blocking` 池），
/// 不阻塞应用 UI；耗时进落盘日志供卡顿定位。
fn handle_hotkey_capture(app: &AppHandle) {
    handle_hotkey_capture_with_purpose(app, None);
}

/// `handle_hotkey_capture` 的带目的变体（V50 ↻ 手动刷新技能专用；2026-10-13 热键采样复用）。
///
/// purpose 会并入 `EV_CAPTURE` 载荷（`{...cap, purpose}`）；前端按 purpose 分流：
/// - `None`（点球即时链）：`assistantLineupFlow` 走首发识别管线（推面板）；
/// - `skills_refresh`（↻）：技能取样专用管线（不推/不换面板、不动会话状态）；
/// - `hotkey_shot`（全局热键，2026-10-13 用户口径「快捷键只截图不调起」）：**全线跳过**
///   （识别管线不消费），仅落盘采样；落盘文件名前缀 `shot_`（与自动会话帧 `window_` 区分）。
fn handle_hotkey_capture_with_purpose(app: &AppHandle, purpose: Option<&str>) {
    let name = app
        .try_state::<AssistantConfig>()
        .map(|c| c.target_process())
        .unwrap_or_else(|| DEFAULT_TARGET_PROCESS.to_string());
    let file_tag = if purpose == Some("hotkey_shot") { "shot" } else { "window" };
    let started = Instant::now();
    match crate::capture_window_impl(&name, true, file_tag) {
        Ok(cap) => {
            log::info!(
                target: "loy::assistant",
                "[capture] 即时截图成功 target={name} {}x{} 耗时={}ms purpose={:?}",
                cap.width,
                cap.height,
                started.elapsed().as_millis(),
                purpose
            );
            if let Ok(mut payload) = serde_json::to_value(&cap) {
                if let Some(p) = purpose {
                    if p == "skills_refresh" {
                        // V53 取证（用户 2026-09-29 点名：手动刷新时留截图证据，局后对照查
                        // 「提示不在技能界面但实际在」类判分争议）：复制当帧到独立取证文件
                        // （时间戳命名，保留全部，不滚动覆盖——磁盘换证据）。
                        let stamp = std::time::SystemTime::now()
                            .duration_since(std::time::UNIX_EPOCH)
                            .map(|d| d.as_secs())
                            .unwrap_or(0);
                        let dst = crate::storage::temp_dir().join(format!("loy_skills_refresh_{stamp}.jpg"));
                        match std::fs::copy(&cap.path, &dst) {
                            Ok(_) => log::info!(
                                target: "loy::assistant",
                                "[skills-refresh] 取证截图：{}x{} → {}（源 {}）",
                                cap.width,
                                cap.height,
                                dst.display(),
                                cap.path
                            ),
                            Err(e) => log::warn!(
                                target: "loy::assistant",
                                "[skills-refresh] 取证截图复制失败：{e}（源 {}）",
                                cap.path
                            ),
                        }
                    }
                    if let Some(obj) = payload.as_object_mut() {
                        obj.insert("purpose".to_string(), serde_json::json!(p));
                    }
                }
                deliver(&app, EV_CAPTURE, payload);
            }
        }
        Err(e) => {
            log::warn!(
                target: "loy::assistant",
                "[capture] 即时截图失败 target={name} 耗时={}ms err={e}",
                started.elapsed().as_millis()
            );
            deliver(&app, EV_CAPTURE_ERROR, serde_json::json!({ "message": e }));
        }
    }
}

/// 抹掉 tao 0.35.3 强加的原生窗口框（`WS_CAPTION` 等），并把窗口改为工具窗（不进任务栏 / Alt-Tab）。
///
/// 背景（2026-09-18 用户实跑反馈「浮窗 / 悬浮球外面套了一个壳子，像一块空白框」）：
/// tao 0.35.3 的 `to_window_styles()` **无条件** `style |= WS_CAPTION | WS_CLIPSIBLINGS | WS_SYSMENU`
/// （`window_state.rs:242-244`），`.decorations(false)` 只是不设 `MARKER_DECORATIONS`，
/// 真正的「无边框」全靠 `window_proc` 里 `WM_NCCALCSIZE` 返回 0 把客户区铺满整窗来**视觉盖住**标题栏
/// （`window.rs:1392-1420`）。
///
/// 2026-10-28 修正（此前的「主线程卡顿」归因**不成立**，勿再据此排查）：tao 那条
/// `WM_NCCALCSIZE` 只处理 **wParam=TRUE**，wParam=FALSE 落到 `DefWindowProc`，后者会按
/// 当时仍带 `WS_CAPTION` 的样式算出标题栏非客户区并把标题条**画进窗口表面**——这就是
/// 白框时隐时现、擦不掉的真正来源，与主线程是否响应无关。现已由
/// [`install_nc_guard`] 从源头掐断（双分支 + `WM_NCPAINT` 全拦），本函数的样式位收口
/// 降级为「少制造脏位」的辅助层。
///
/// 还有两条**必须覆盖**的路径：`set_always_on_top` / `set_ignore_cursor_events` 都经
/// `WindowState::set_window_flags` → `apply_diff` → `to_window_styles()` **重写全套样式位**，
/// 会把 `WS_CAPTION` 与 `WS_EX_ACCEPTFILES | WS_EX_WINDOWEDGE` 再装回去。
/// 故本函数①幂等（样式已干净即直接返回，无重复 `SetWindowPos`），②必须在每次显隐 / 改态的
/// **最后**调用（见 `show_overlay_window` / `overlay_set_click_through` / `overlay_show_ball`）。
///
/// 另清 `WS_EX_APPWINDOW`：`skip_taskbar(true)` 走的是 `ITaskbarList::DeleteTab`，
/// 拿 `WS_EX_APPWINDOW`（强制显示在任务栏）没办法；补 `WS_EX_TOOLWINDOW` 才算彻底退出任务栏 / Alt-Tab。
///
/// 2026-09-18 第二轮回访（用户反馈「悬浮球 / 浮窗还是能看到框 + 灰字残影」）：
/// 只清样式位**不足以根治**——`apply_diff:427 let (style, style_ex) = new.to_window_styles();`
/// 是**无条件**重写（`to_window_styles:243 style |= WS_CAPTION | WS_SYSMENU`），
/// 而 `show` / `hide` / `set_always_on_top` / `set_ignore_cursor_events` 全走这条路径 ⇒
/// 「清掉 → 下一次显隐又装回 → DWM 按 WS_CAPTION 画出白色标题栏 + 标题灰字」循环复现（用户图3）。
/// 故本函数改为**三层收口**：
/// ① DWM 窗口级策略关掉非客户区渲染（`DWMWA_NCRENDERING_POLICY = DWMNCRP_DISABLED`）——
///    与 `WS_CAPTION` 解耦：样式位再被写回，DWM 也不再绘制标题栏 / 系统边框 / 阴影；
/// ② Win11 圆角同样关掉（`DWMWA_WINDOW_CORNER_PREFERENCE = DWMWCP_DONOTROUND`），
///    否则四角仍会露出窗口背景色的圆角块（球体/浮窗边角「壳子」残留）；
/// ③ `SetWindowTextW` 清空标题——tao 建窗时写入的「战斗助手悬浮球 / 战斗助手浮窗」
///    一旦被 DWM 画进标题栏就是用户图3 里那行灰字残影；清空后纵有残留也不可见。
/// 最后 `RedrawWindow(INVALIDATE|ERASE|UPDATENOW)` 立即擦除已画上屏的标题栏像素
/// （不主动重绘时系统只在下次移动/缩放才擦，即用户看到的「壳子一直挂着」）。
///
/// 2026-09-18 第三轮回访：`ex2` 补清 `WS_EX_ACCEPTFILES`（`0x10`）。此前日志实证
/// `ex 0x00040118→0x00000098`，残留 `0x18` = `WS_EX_ACCEPTFILES | WS_EX_TOPMOST`，
/// 其中 `WS_EX_ACCEPTFILES` 由 tao `window_state.rs:244` 无条件写入且无处消费（浮窗已
/// `.disable_drag_drop_handler()`），属纯残留样式位 ⇒ 一并清除，使两窗样式位收敛到最小集。
///
/// 2026-09-18 第四轮回访（用户三轮后仍反馈「悬浮球 / 浮窗还是能看到框」）：
/// 日志实证样式位已收敛到只剩 `WS_CLIPSIBLINGS`（`0x04000000`），而该位对**顶层窗口无语义**
/// （只影响子窗口之间的裁剪），说明残余「框」不在客户区样式位、而在 DWM 组合器侧——
/// `DWMWA_NCRENDERING_POLICY = DWMNCRP_DISABLED` 停的只是「非客户区绘制」，
/// Win11 组合器仍会沿窗口外沿补一道 1px 描边（浅色主题下即肉眼可见的「壳子」）。
/// 故补第三道防线：`DWMWA_BORDER_COLOR = DWMWA_COLOR_NONE`（显式置「无边框色」）
/// + `DWMWA_VISIBLE_FRAME_BORDER_THICKNESS = 0`（可见框线厚度压 0）；
/// 并把无用的 `WS_CLIPSIBLINGS` 一并清除，使样式位真正收敛到 0。
///
/// 2026-10-13 实机探针定案（浮窗「拖边调大小」从未生效的根因）：样式位剥离**必须
/// 保留 `WS_THICKFRAME`（= `WS_SIZEBOX`）**。Tauri 运行时的无边框拖缩机制是挂在每个
/// Tauri 窗上的 `TAURI_DRAG_RESIZE_BORDERS` 子窗口（tauri-runtime-wry
/// `undecorated_resizing.rs`：外圈环形区做边缘命中、中间挖洞透传 WebView），其
/// `WM_NCHITTEST` 按**父窗样式位** `style & WS_SIZEBOX` 判定可缩放——该位被剥即整圈
/// 边缘退化 HTCLIENT，拖边全死。浮窗/对账窗每次显隐都跑本函数⇒被剥死；记录窗因
/// 窗口显示路径漏跑本函数（tao `apply_diff`→`to_window_styles` 反而装回该位）
/// 一直能拖，即 ADR-101 D2「harden 剥 WS_THICKFRAME 不影响（用户实证）」自相矛盾的真相。
/// 视觉去框不依赖样式位剥离——DWM 三道防线已足够（记录窗长期带 WS_CAPTION|WS_SIZEBOX
/// 运行且无「壳子」，实证）；本函数只清「无消费方」的样式位，见 [`HARDEN_STRIP_STYLE_MASK`]。
#[cfg(windows)]
pub(crate) fn harden_window_frame(label: &str, w: &WebviewWindow) {
    if let Ok(hwnd) = w.hwnd() {
        harden_hwnd(label, hwnd, false);
    }
}

/// 硬化 + **强制整窗重绘**（显示路径专用，2026-10-22 白框根治批）。
///
/// 与 [`harden_window_frame`] 的唯一差别是即使样式位已干净也重绘：白框不是
/// "样式没剥"，而是"像素已画上去、没被覆盖"（layered 窗口特性），所以每次
/// `show()` 前后都必须走这条，不能因"状态已干净"提前返回。
#[cfg(windows)]
pub(crate) fn harden_window_frame_forced(label: &str, w: &WebviewWindow) {
    if let Ok(hwnd) = w.hwnd() {
        harden_hwnd(label, hwnd, true);
    }
}

/// 非 Windows 占位（见上方同义说明；供 `cargo check` 跨平台通过）。
#[cfg(not(windows))]
pub(crate) fn harden_window_frame_forced(_label: &str, _w: &WebviewWindow) {}

/// `&WebviewWindow` 与 `&tauri::Window` 是不同类型（`lib.rs` 的 `on_window_event` 只给后者），
/// 但都能取到 HWND ⇒ 硬化内核收敛到 [`harden_hwnd`]，两条类型路径各留薄封装。
#[cfg(windows)]
pub(crate) fn harden_frame_of_window(label: &str, w: &tauri::Window) {
    if let Ok(hwnd) = w.hwnd() {
        harden_hwnd(label, hwnd, false);
    }
}

/// 非 Windows 目标占位（见上方同义说明；供 `cargo check` 跨平台通过）。
#[cfg(not(windows))]
pub(crate) fn harden_frame_of_window(_label: &str, _w: &tauri::Window) {}

/// 安装「非客户区守卫」（2026-10-28 白框残留根治批，见 ADR-180 修订附录 §七）。
///
/// 为什么 ADR-180（前置硬化 + show 后强制整窗重绘 + DWM 转场禁用 + 1s 对账）之后
/// **仍会残留白框**：tao 的 `WM_NCCALCSIZE` 只处理 **wParam=TRUE** 那一半
/// （`event_loop.rs:2128` —— `if wparam == WPARAM(0) || MARKER_DECORATIONS { DefSubclassProc }`），
/// **wParam=FALSE 直接交给 `DefWindowProc`**。而 tao `apply_diff` 每次 show/hide/置顶/
/// 穿透/聚焦/改尺寸/DPI 都会先写回 `WS_CAPTION` 再 `SWP_FRAMECHANGED`，这条路径会以
/// **wParam=FALSE** 触发 NC 计算 ⇒ `DefWindowProc` 按当时带 `WS_CAPTION` 的样式算出
/// 22 DIP 标题栏，并 `WM_NCPAINT` 把系统浅蓝渐变标题条**画进窗口表面**。事后 `harden`
/// 改的是样式位、重绘的是客户区，那 22 DIP 属于「非客户区」像素，`RedrawWindow` 擦不掉，
/// WebView2 子窗也仍按旧客户区定位 ⇒ 顶部白条常年挂着（2026-10-28 用户复现图：480×28
/// 浅蓝条 = 125% DPI 下浮窗逻辑宽 384 × 标题栏 22 DIP，右端色 `#D6E3F1` 与系统
/// `ColorizationColor` 浅色调一致，下沿还有标题栏分隔线）。
///
/// 修法 = **不跟 tao 抢时序，直接掐断绘制通道**：子类化窗口过程，
/// * `WM_NCCALCSIZE`：wParam=TRUE 维持 tao 语义（返回 0 = 客户区铺满整窗）；
///   **wParam=FALSE 也返回 0 并把客户区矩形填成整窗** ⇒ `DefWindowProc` 再也不会
///   按 `WS_CAPTION` 预留非客户区；
/// * `WM_NCPAINT` / `WM_NCUAHDRAWCAPTION` / `WM_NCUAHDRAWFRAME`（0x00AE/0x00AF，
///   主题化 NC 绘制的未公开消息）：一律返回 0，非客户区永不绘制；
/// * `WM_NCACTIVATE`：返回 TRUE（激活态切换不重画标题栏）；
/// * 其余消息 `DefSubclassProc` 原样转发（tao 的窗口过程照常工作）。
///
/// 与既有防线的关系：DWM 三道（NCRENDERING / BORDER_COLOR / 圆角）与显隐硬化**全部保留**
/// ——它们治的是「组合器描边 / 已合成残留像素」，本守卫治的是「标题栏被画出来的源头」，
/// 两层互补。样式位仍按 [`HARDEN_STRIP_STYLE_MASK`] 收敛（少制造脏位，但不作为唯一防线）。
#[cfg(windows)]
pub(crate) fn install_nc_guard(label: &str, w: &WebviewWindow) {
    // A/B 诊断：存在 D:/pak_unpack_test/no_guard 时跳过 NC 守卫（验证它是否导致整窗不合成）
    if std::path::Path::new(r"D:\pak_unpack_test
o_guard").exists() {
        log::warn!(target: "loy::assistant", "[overlay] {label}: NC 守卫已跳过（诊断开关）");
        return;
    }
    if let Ok(hwnd) = w.hwnd() {
        nc_guard::install(hwnd, label);
    }
}

/// 非 Windows 占位（本 crate 仅发 Windows，保留以让 `cargo check` 跨平台通过）。
#[cfg(not(windows))]
pub(crate) fn install_nc_guard(_label: &str, _w: &WebviewWindow) {}

/// 非客户区守卫的实现细节（见 [`install_nc_guard`] 的完整推导）。
#[cfg(windows)]
mod nc_guard {
    use windows::Win32::Foundation::{HWND, LPARAM, LRESULT, RECT, WPARAM};
    use windows::Win32::UI::Shell::{DefSubclassProc, SetWindowSubclass};
    use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;

    /// 子类化 id（同一 HWND 上唯一即可，无外部消费方）。
    const NC_GUARD_SUBCLASS_ID: usize = 0x4C53_4E43; // 'LSNC'

    const WM_NCCALCSIZE: u32 = 0x0083;
    const WM_NCPAINT: u32 = 0x0085;
    const WM_NCACTIVATE: u32 = 0x0086;
    /// 主题化非客户区绘制的未公开消息：只拦官方三条时，Aero 主题仍可能经这两条
    /// 把标题条画进窗口表面（经典「去标题栏」实现的标准拦法）。
    const WM_NCUAHDRAWCAPTION: u32 = 0x00AE;
    const WM_NCUAHDRAWFRAME: u32 = 0x00AF;

    unsafe extern "system" fn nc_guard_proc(
        hwnd: HWND,
        msg: u32,
        wparam: WPARAM,
        lparam: LPARAM,
        _subclass_id: usize,
        _ref_data: usize,
    ) -> LRESULT {
        match msg {
            WM_NCCALCSIZE => {
                if wparam.0 == 0 {
                    // wParam=FALSE：lParam 指向「待填写」的客户区矩形（屏幕坐标）。
                    // 填成整窗矩形 ⇒ 非客户区为零（tao 漏掉的正是这一半）。
                    let out = lparam.0 as *mut RECT;
                    if !out.is_null() {
                        let mut window_rect = RECT::default();
                        if GetWindowRect(hwnd, &mut window_rect).is_ok() {
                            *out = window_rect;
                        }
                    }
                    LRESULT(0)
                } else {
                    // wParam=TRUE：与 tao 非最大化路径等价——不修改 rgrc[0] 且返回 0
                    //（客户区铺满整窗）。浮窗/调试窗不进入最大化，无需工作区修正。
                    LRESULT(0)
                }
            }
            WM_NCPAINT | WM_NCUAHDRAWCAPTION | WM_NCUAHDRAWFRAME => LRESULT(0),
            WM_NCACTIVATE => LRESULT(1),
            _ => DefSubclassProc(hwnd, msg, wparam, lparam),
        }
    }

    pub(super) fn install(hwnd: HWND, label: &str) {
        let ok = unsafe { SetWindowSubclass(hwnd, Some(nc_guard_proc), NC_GUARD_SUBCLASS_ID, 0) };
        if ok.as_bool() {
            log::info!(
                target: "loy::assistant",
                "[overlay] 非客户区守卫已安装 {label}（WM_NCCALCSIZE 双分支 + WM_NCPAINT/NCUAHDRAW* 全拦 ⇒ 标题栏无绘制通道）"
            );
        } else {
            log::warn!(
                target: "loy::assistant",
                "[overlay] 非客户区守卫安装失败 {label}（回退 DWM 三道防线 + 显隐硬化，白框可能仍偶发）"
            );
        }
    }
}

/// [`harden_hwnd`] 样式位剥离集合（**刻意不含 `WS_THICKFRAME`**）。
///
/// `WS_THICKFRAME`（= `WS_SIZEBOX`）是 Tauri 无边框拖缩的判定依据：`TAURI_DRAG_RESIZE_BORDERS`
/// 子窗 `WM_NCHITTEST` 查父窗 `style & WS_SIZEBOX`，剥掉即整圈拖边退化 HTCLIENT 失效
///（2026-10-13 实机探针定案，详见 [`harden_window_frame`] 注释）。剥离它治的是不存在的
/// 视觉问题（去框由非客户区守卫 + DWM 三道防线承担），毁的是真实功能 ⇒ 硬约束，单测锁死
///（`harden_keeps_ws_thickframe`）。其余位（CAPTION/SYSMENU/MINIMIZEBOX/MAXIMIZEBOX）
/// 无任何消费方，剥与不剥视觉等价——保留剥离以维持样式位最小集。
///
/// **刻意不含 `WS_CLIPSIBLINGS`（2026-10-28 修）**：顶层窗口上该位只影响子窗口裁剪、
/// 无语义，但 `SetWindowPos(SWP_FRAMECHANGED)` 之后系统会把它补回来（实机日志：硬化写
/// `0x10040000`，下一次读回恒 `0x14040000`）。旧实现把它计入剥离 + 脏位集合 ⇒ 1s 对账
/// **每秒**判脏，触发「FRAMECHANGED + 整窗重绘」永久空转（2000 行日志内 813 条），
/// 纯耗 GPU/CPU 且刷爆日志。同理见 [`HARDEN_STRIP_EX_MASK`] 的 `WS_EX_WINDOWEDGE`。
#[cfg(windows)]
const HARDEN_STRIP_STYLE_MASK: u32 = windows::Win32::UI::WindowsAndMessaging::WS_CAPTION.0
    | windows::Win32::UI::WindowsAndMessaging::WS_SYSMENU.0
    | windows::Win32::UI::WindowsAndMessaging::WS_MINIMIZEBOX.0
    | windows::Win32::UI::WindowsAndMessaging::WS_MAXIMIZEBOX.0;

/// [`harden_hwnd`] 扩展样式位收口集合（必须清除的残留位），与
/// [`HARDEN_STRIP_STYLE_MASK`] 同位；`harden_hwnd` 与 1s 对账共用这一份真相源，防集合漂移。
///
/// `WS_EX_TOOLWINDOW` 是**必须存在**的位（不进任务栏 / Alt-Tab），不在此集合，由
/// [`dirty_style_bits`] 单独判「缺失」。
///
/// **刻意不含 `WS_EX_WINDOWEDGE`（2026-10-28 修）**：理由同 `WS_CLIPSIBLINGS`——
/// 系统在 `SWP_FRAMECHANGED` 后把它补回（实机 ex 恒读回 `0x000801A8`），计入脏位即造成
/// 1s 空转；它描述的「凸起边框」由非客户区守卫 + `DWMWA_BORDER_COLOR = NONE` 从源头消除。
#[cfg(windows)]
const HARDEN_STRIP_EX_MASK: u32 = windows::Win32::UI::WindowsAndMessaging::WS_EX_APPWINDOW.0
    | windows::Win32::UI::WindowsAndMessaging::WS_EX_CLIENTEDGE.0
    | windows::Win32::UI::WindowsAndMessaging::WS_EX_DLGMODALFRAME.0
    | windows::Win32::UI::WindowsAndMessaging::WS_EX_STATICEDGE.0
    | windows::Win32::UI::WindowsAndMessaging::WS_EX_ACCEPTFILES.0;

/// 强制整窗重绘（含子窗口 + 非客户区）。
///
/// 为什么不能只靠 `RedrawWindow`：浮窗是 **layered（逐像素 alpha）** 窗口，系统边框 /
/// 标题栏一旦被合成进窗口表面，单独 `RedrawWindow` **不会替换那圈像素**——2026-10-22
/// 实机取证：白框在屏幕上挂了 8 分钟，直到 `PrintWindow` 触发一次整窗渲染才消失。
/// `InvalidateRect` 标脏 + `RedrawWindow(UPDATENOW)` 立即重画 + `DwmFlush` 等合成落帧，
/// 三者齐用才能保证「擦状态」之后屏幕像素也真被覆盖。`RDW_FRAME` 把非客户区一并纳入
/// 更新区（2026-10-28 补）：硬化发生在「标题栏已被画出」之后时，残留像素正落在非客户区。
#[cfg(windows)]
unsafe fn force_full_repaint(hwnd: windows::Win32::Foundation::HWND) {
    use windows::Win32::Graphics::Dwm::DwmFlush;
    use windows::Win32::Graphics::Gdi::{
        InvalidateRect, RedrawWindow, RDW_ALLCHILDREN, RDW_ERASE, RDW_FRAME, RDW_INVALIDATE,
        RDW_UPDATENOW,
    };
    let _ = InvalidateRect(Some(hwnd), None, true);
    let _ = RedrawWindow(
        Some(hwnd),
        None,
        None,
        RDW_INVALIDATE | RDW_ERASE | RDW_UPDATENOW | RDW_ALLCHILDREN | RDW_FRAME,
    );
    let _ = DwmFlush();
}

/// 脏位提取（纯函数便于单测）：返回 `(style 脏位, ex 脏位)`，两个 `0` = 干净。
///
/// 语义与 [`harden_hwnd`] 的「剥离 + 补位」逐位一致，且共用
/// [`HARDEN_STRIP_STYLE_MASK`] / [`HARDEN_STRIP_EX_MASK`] 同一份常量（防两处集合漂移）。
/// 提取具体位而非 bool，是为了让 1s 对账日志能打印**真实**脏位——旧实现固定写
/// 「WS_CAPTION 等」，而实机每 1s 报脏其实是 CLIPSIBLINGS/WINDOWEDGE 被系统补回，
/// 误导了整整一轮排查（2026-10-28）。
#[cfg(windows)]
fn dirty_style_bits(style: u32, ex: u32) -> (u32, u32) {
    use windows::Win32::UI::WindowsAndMessaging::WS_EX_TOOLWINDOW;
    let style_dirty = style & HARDEN_STRIP_STYLE_MASK;
    let ex_dirty = (ex & HARDEN_STRIP_EX_MASK) | (WS_EX_TOOLWINDOW.0 & !ex);
    (style_dirty, ex_dirty)
}

/// 样式位是否需要重新硬化 = 存在任一脏位（生产侧看门狗直接读 [`dirty_style_bits`]，
/// 既判脏又拿去打日志，故此处只保留单测用的语义谓词）。
#[cfg(all(windows, test))]
fn style_bits_need_hardening(style: u32, ex: u32) -> bool {
    let (style_dirty, ex_dirty) = dirty_style_bits(style, ex);
    style_dirty != 0 || ex_dirty != 0
}


/// **layered 窗口铁律**（2026-10-30 实机定案）：对 `WS_EX_LAYERED` 窗口调用
/// `SetWindowLongW(GWL_EXSTYLE, …)` 会**丢弃**此前 `SetLayeredWindowAttributes` 设的
/// alpha/键色；不重新声明则窗口以 alpha=0 呈现 ⇒ 「窗口 vis=True、子窗齐全、DOM 已布局，
/// 但屏幕上零像素」（浮窗 invisible 的真因；1.0.25 无本套硬化故正常）。
///
/// 因此：**任何** EXSTYLE 写入之后，若窗口仍是 layered，必须重新声明 alpha=255。
#[cfg(windows)]
fn reassert_layered_alpha(hwnd: windows::Win32::Foundation::HWND, ex: u32) {
    use windows::Win32::Foundation::COLORREF;
    use windows::Win32::UI::WindowsAndMessaging::{
        SetLayeredWindowAttributes, LWA_ALPHA, WS_EX_LAYERED,
    };
    if ex & WS_EX_LAYERED.0 != 0 {
        // SAFETY: hwnd 来自本进程窗口；参数为常量（键色 0、alpha 255、仅 ALPHA 通道）。
        unsafe {
            let _ = SetLayeredWindowAttributes(hwnd, COLORREF(0), 255, LWA_ALPHA);
        }
    }
}

/// 硬化内核：只吃 HWND，与窗口类型解耦。
///
/// `force_repaint`：true = 即使样式位已干净也强制整窗重绘。**显示路径必须传 true**
/// ——白框是「状态已干净、像素没擦掉」的残留，early-return 跳过重绘正是它挂住的原因。
#[cfg(windows)]
fn harden_hwnd(label: &str, hwnd: windows::Win32::Foundation::HWND, force_repaint: bool) {
    use windows::core::PCWSTR;
    use windows::Win32::Graphics::Dwm::{
        DwmSetWindowAttribute, DWMWA_BORDER_COLOR, DWMWA_COLOR_NONE, DWMWA_NCRENDERING_POLICY,
        DWMWA_TRANSITIONS_FORCEDISABLED, DWMWA_VISIBLE_FRAME_BORDER_THICKNESS,
        DWMWA_WINDOW_CORNER_PREFERENCE, DWMWCP_DONOTROUND, DWMNCRP_DISABLED,
    };
    use windows::Win32::UI::WindowsAndMessaging::{
        GetWindowLongW, SetWindowLongW, SetWindowPos, SetWindowTextW, GWL_EXSTYLE, GWL_STYLE,
        SWP_FRAMECHANGED, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE, SWP_NOZORDER, WS_EX_TOOLWINDOW,
    };
    // A/B 诊断：存在 D:/pak_unpack_test/no_harden 时跳过全部硬化（样式位/DWM/重绘）
    if std::path::Path::new(r"D:\pak_unpack_test
o_harden").exists() {
        return;
    }
    // 空标题（含 NUL 终止）；局部变量保证指针在调用期间有效
    let empty_title: [u16; 1] = [0];
    unsafe {
        // ── ① / ②  DWM 非客户区渲染策略（每次调用都执行：与样式位无关，必须真正确保生效）
        // A/B 诊断开关：存在 D:/pak_unpack_test/no_dwm 时跳过全部 DWM 属性写入
        // （用于定位「透明窗口在 dev 下不呈现像素」是否由 NCRENDERING/BORDER/TRANSITIONS 引起）
        let skip_dwm = std::path::Path::new(r"D:\pak_unpack_test\no_dwm").exists();
        if !skip_dwm {

        let nc_off = DWMNCRP_DISABLED.0 as i32;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_NCRENDERING_POLICY,
            &nc_off as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<i32>() as u32,
        );
        let corner = DWMWCP_DONOTROUND.0 as i32;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_WINDOW_CORNER_PREFERENCE,
            &corner as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<i32>() as u32,
        );
        // ── ②b Win11 组合器描边（NCRENDERING 之外的第三道防线，用户「还是能看到框」的残余来源）
        //     这两条与样式位无关，同样每次调用都重申。
        let no_border = DWMWA_COLOR_NONE;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_BORDER_COLOR,
            &no_border as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        );
        // 注：DWMWA_VISIBLE_FRAME_BORDER_THICKNESS 在部分 Windows 版本上写入返回
        // E_INVALIDARG（本机 26200 实测 0/1/2 全被拒、读回恒为默认 2），属尽力而为；
        // 去框主防线是 NCRENDERING + BORDER_COLOR + 下面的转场禁用。
        let border_thickness: u32 = 0;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_VISIBLE_FRAME_BORDER_THICKNESS,
            &border_thickness as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<u32>() as u32,
        );
        // ── ②c DWM 转场禁用（2026-10-22 白框根治批）：show/hide 的系统转场会把窗口
        //     按"带标题栏的形态"抓一次快照并合成，快照在透明窗口上可能残留到下次整窗
        //     重绘（实机白框可挂数分钟）。禁用转场 = 不再产生这类快照。本机实测可写。
        let transitions_off: i32 = 1;
        let _ = DwmSetWindowAttribute(
            hwnd,
            DWMWA_TRANSITIONS_FORCEDISABLED,
            &transitions_off as *const _ as *const core::ffi::c_void,
            std::mem::size_of::<i32>() as u32,
        );
        // ── ③  清空窗口标题（灰字残影来源）
        let _ = SetWindowTextW(hwnd, PCWSTR(empty_title.as_ptr()));

        }

        // ── 样式位收口（幂等：已干净则跳过 SetWindowPos / RedrawWindow，避免无谓重绘）
        let style = GetWindowLongW(hwnd, GWL_STYLE) as u32;
        // 剥离集合见 HARDEN_STRIP_STYLE_MASK：无消费方的样式位一并清除，让 style 收敛
        // 到最小集；**WS_THICKFRAME 不在集合内**（无边框拖缩依赖，见该常量注释）。
        let style2 = style & !HARDEN_STRIP_STYLE_MASK;
        let ex = GetWindowLongW(hwnd, GWL_EXSTYLE) as u32;
        // WS_EX_ACCEPTFILES：tao 建窗时无条件写入（`window_state.rs:244`），本应用两窗都不消费文件拖放
        // （浮窗已 `.disable_drag_drop_handler()`；球窗只用 `startDragging` 原生拖窗，不经拖放通道）⇒
        // 纯残留样式位，一并清除，使两窗样式位收敛到最小集。
        // 收口集合见 HARDEN_STRIP_EX_MASK（与 1s 对账共用；刻意不含系统会补回的 WS_EX_WINDOWEDGE）。
        let ex2 = (ex | WS_EX_TOOLWINDOW.0) & !HARDEN_STRIP_EX_MASK;
        let changed = style2 != style || ex2 != ex;
        // 样式位干净 ≠ 屏幕像素干净：白框是「已合成进 layered 表面的残留」。非强制调用
        // 且状态无变化时保持零开销；显示路径传 force_repaint=true，必须重绘。
        if !changed && !force_repaint {
            return;
        }
        if changed {
            SetWindowLongW(hwnd, GWL_STYLE, style2 as i32);
            SetWindowLongW(hwnd, GWL_EXSTYLE, ex2 as i32);
            // 铁律：EXSTYLE 一变，layered 属性即失效 ⇒ 立刻重申 alpha（否则窗口全透不可见）
            reassert_layered_alpha(hwnd, ex2);
            // SWP_FRAMECHANGED 促使系统重算非客户区（非客户区守卫把客户区铺满整窗）：
            // 不带上它，样式位改完不会立即生效，标题栏仍残留到下次尺寸变化。
            let _ = SetWindowPos(
                hwnd,
                None,
                0,
                0,
                0,
                0,
                SWP_FRAMECHANGED | SWP_NOMOVE | SWP_NOSIZE | SWP_NOZORDER | SWP_NOACTIVATE,
            );
        }
        // 强制整窗重绘：擦掉已经画到屏幕上的标题栏 / 边框像素（含子窗口）。
        // layered 窗口上这步不可省——只改样式位不重绘，残留会一直挂到下次整窗渲染。
        force_full_repaint(hwnd);
        if changed {
            log::info!(
                target: "loy::assistant",
                "[overlay] 窗口样式硬化 {label}：style {style:#010X}→{style2:#010X}，ex {ex:#010X}→{ex2:#010X}（DWM 非客户区渲染已禁用 + 边框色已置 NONE + 转场已禁用 + 标题已清空 + 整窗重绘）"
            );
        } else {
            log::debug!(
                target: "loy::assistant",
                "[overlay] 窗口样式已干净，执行强制整窗重绘 {label}（清 layered 残留像素）"
            );
        }
    }
}

/// 非 Windows 目标占位（本 crate 仅面向 Windows 发布，保留空实现以便跨平台 `cargo check`）。
#[cfg(not(windows))]
fn harden_window_frame(_label: &str, _w: &WebviewWindow) {}


/// 在 setup() 主线程创建浮窗（初始隐藏）。
///
/// 为什么在 setup 建而非命令里懒创建：Windows 上从 async 命令线程调用
/// `WebviewWindowBuilder::build()` 会阻塞等待主线程事件循环，实测死锁
/// （invoke 永不返回）；setup 阶段主线程同步建窗是 Tauri 官方推荐姿势，
/// 命令只对既有窗口做 show/hide 等轻量操作。
pub fn create_overlay_at_setup(app: &AppHandle) -> Result<(), String> {
    // 2026-10-19 用户拍板：手动记录窗整体退役（前端入口/窗口/命令一并删除）。
    // 浮窗建窗失败只留痕，不阻塞应用启动。
    if let Err(e) = build_overlay_window(app) {
        log::error!(target: "loy::assistant", "[overlay] 浮窗建窗失败：{e}");
        return Err(e);
    }
    spawn_frame_watchdog(app.clone());
    Ok(())
}

/// 1s 样式对账兜底（2026-10-22 白框根治批；2026-10-28 收窄脏位集合）。
///
/// tao 在**任意** `apply_diff` 里都会把 `WS_CAPTION` 写回（show / hide / 置顶 / 穿透 /
/// 聚焦 / 尺寸 / DPI / 主题），未来新增的窗口操作路径很容易再漏一次 `harden`。这里每秒
/// 只读一次样式位（`GetWindowLong`），脏了才硬化 + 整窗重绘——常态零重绘、零焦点、零 IPC，
/// 只在异常路径兜底；窗口不存在（应用收尾）即退出。
///
/// 2026-10-28：脏位集合剔除 `WS_CLIPSIBLINGS` / `WS_EX_WINDOWEDGE`（系统在
/// `SWP_FRAMECHANGED` 后必补回，对顶层窗口无视觉语义）——旧集合使本线程**每秒**判脏，
/// 变成永久 1Hz 重绘空转。日志同时打印**实际**脏位，不再固定写「WS_CAPTION 等」。
#[cfg(windows)]
fn spawn_frame_watchdog(app: AppHandle) {
    std::thread::spawn(move || loop {
        std::thread::sleep(std::time::Duration::from_secs(1));
        let Some(w) = app.get_webview_window(OVERLAY_LABEL) else {
            return;
        };
        if !w.is_visible().unwrap_or(false) {
            continue;
        }
        if let Ok(hwnd) = w.hwnd() {
            use windows::Win32::UI::WindowsAndMessaging::{GetWindowLongW, GWL_EXSTYLE, GWL_STYLE};
            let style = unsafe { GetWindowLongW(hwnd, GWL_STYLE) } as u32;
            let ex = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32;
            let (style_dirty, ex_dirty) = dirty_style_bits(style, ex);
            if style_dirty != 0 || ex_dirty != 0 {
                log::warn!(
                    target: "loy::assistant",
                    "[overlay] 1s 对账：样式位被写回（style 脏位 {style_dirty:#010X} / ex 脏位 {ex_dirty:#010X}；当前 style {style:#010X} ex {ex:#010X}）→ 重新硬化 + 整窗重绘"
                );
                harden_window_frame_forced(OVERLAY_LABEL, &w);
            }
        }
    });
}

/// 非 Windows 占位（无 Win32 窗口，无需兜底）。
#[cfg(not(windows))]
fn spawn_frame_watchdog(_app: AppHandle) {}

/// 构建浮窗窗口（属性对齐 overlay_main_windows.dart）。
fn build_overlay_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(w) = app.get_webview_window(OVERLAY_LABEL) {
        return Ok(w);
    }
    // 屏幕逻辑尺寸：右侧停靠 + 高度钳制（对齐 _initWindow 的 physical/devicePixelRatio 换算）
    let (logical_w, logical_h) = app
        .primary_monitor()
        .map_err(|e| format!("获取主显示器失败: {e}"))?
        .map(|m| {
            let size = m.size();
            let scale = m.scale_factor();
            (size.width as f64 / scale, size.height as f64 / scale)
        })
        .unwrap_or((1280.0, 800.0));
    // ADR-436 D2：默认建窗采用横宽舒适尺寸（760×500），不再初始拉成全屏高；
    // 右上角留少量边距，避开游戏顶部栏与右侧按钮，且用户可任意移动与斜向缩放。
    let height = OVERLAY_HEIGHT_DEFAULT.min((logical_h - 16.0).max(OVERLAY_MIN_HEIGHT));
    let x = (logical_w - OVERLAY_WIDTH - 24.0).max(8.0);

    WebviewWindowBuilder::new(app, OVERLAY_LABEL, WebviewUrl::App("overlay.html".into()))
        .title("战斗助手浮窗")
        .decorations(false)
        .transparent(true)
        .always_on_top(true)
        .skip_taskbar(true)
        // ADR-101 D2 + ADR-436 D1：可手动调整大小。
        // 附记（ADR-436）：`.shadow(true)` + `nc_guard` 下 Tauri 拖缩子窗仅保顶边（only_top=true），
        // 四边与四角斜向缩放由前端 8 向热区 + 右下角抓手走 `startResizeDragging` 承接。
        .resizable(true)
        // 防拖到不可用的极小尺寸（宽度下限 340；高度保留 110 下限以支持「收起态」缩窗不吞游戏点击，
        // 展开态最小舒适高 280 由前端持久化与恢复逻辑保证）。
        .min_inner_size(OVERLAY_WIDTH_MIN, 110.0)
        // 2026-10-30 实验：透明无边框窗在本机出现「子窗齐全、窗口可见、屏幕零像素」。
        // 部分驱动/DWM 组合下 `shadow(false)` 会破坏透明窗合成 ⇒ 打开阴影（透传由
        // WebView2 透明背景保证，阴影只影响 DWM 边缘，不影响内部像素）。
        .shadow(true)
        .focused(false)
        .visible(false) // 初始隐藏，有内容推送时再显示（防空窗遮挡游戏）
        // **共享 WebView2 profile（ADR-182 恢复；2026-10-31 回退当天的独立拆分）**：
        // 独立拆分把浮窗的 localStorage 与主窗割裂 ⇒ 诊断 spool（🐞 上报）、petNameAliases、
        // 深度先验缓存全部丢失/失联——🐞 上报因拿不到 token 全部 401 卡本地（实机三表零新增）。
        // 当天拆分的动机「独立 profile 治零像素」已被证伪：零像素真凶是预览通道默认值反了
        //（见 debug_hud_preview_variant 修正），且 1.0.25 正式版（共享 profile）浮窗一直正常。
        // 卡片 HUD/技能池窗保持独立目录（惰性创建、无鉴权诉求）。
        // 独立 WebView2 profile（ADR-291 §十）：与主窗共享默认 profile 时，反复强杀开发期
        // 会让 profile 损坏/锁死——症状正是「JS 能跑、日志正常、窗口按内容尺寸、但整窗不呈现像素」
        // （HUD 窗早有同样经验，见其 `.data_directory(hud_webview)`）。浮窗独立一份，互不牵连。
        .data_directory(crate::storage::data_dir().join("overlay_webview"))
        .inner_size(OVERLAY_WIDTH, height)
        .position(x, 110.0)
        // 关闭 OS 级拖放处理器，避免吞掉 webview 内 HTML5 拖放事件（Windows 必需，同主窗）
        .disable_drag_drop_handler()
        .build()
        .map_err(|e| format!("创建浮窗失败: {e}"))
        .map(|w| {
            // 建窗即装非客户区守卫：**先**掐断标题栏绘制通道（WM_NCCALCSIZE 双分支），
            // 再硬化样式位。守卫必须在任何 show/尺寸/穿透操作之前就位，否则第一次
            // `apply_diff` 就有机会把标题条画进窗口表面（ADR-180 修订附录 §七）。
            install_nc_guard(OVERLAY_LABEL, &w);
            // 建窗即硬化：tao 建窗时写入的样式位含 WS_CAPTION（见 harden_window_frame 注释）
            harden_window_frame(OVERLAY_LABEL, &w);
            // ADR-101 D1：建窗即登记「我方 set_size 基准」——此后任何与基准不符的 Resized
            // 判为用户拖拽。基准须先于首个可能到达的 Resized 就位，否则首拖不被识别。
            if let (Ok(sz), Ok(scale)) = (w.inner_size(), w.scale_factor()) {
                if scale > 0.0 {
                    let mut st = SIZE_ARBITER.lock().unwrap();
                    st.auto = true;
                    st.last_auto = Some((sz.width as f64 / scale, sz.height as f64 / scale));
                }
            }
            w
        })
}

/// 显示浮窗（置顶重申，防被其他置顶窗盖住；恢复交互 expanded 语义）。
///
/// **窗口显隐唯一入口（2026-09-16 收敛）**：浮窗显隐只允许由浮窗前端
/// `OverlayRoot.syncWindow`（按 `anyVisible = 战斗卡|首发|谁先手|brief|结束确认` 联动）经本命令
/// 与 `overlay_hide` 驱动。此前各面板推送命令（`overlay_show_lineup_panel` /
/// `overlay_show_who_first_panel` / `overlay_push_battle_state` / `overlay_reopen_battle` /
/// `overlay_auto_loop end-confirm`）与 bridge 的 stray `overlay_show` 都各自无条件 show，
/// 与前端 syncWindow 的隐藏结论互相覆盖 ⇒ 首发面板刚推即被隐藏（症状：点球后无首发纠正页）。
#[tauri::command]
pub async fn overlay_show(app: AppHandle, passive: Option<bool>) -> Result<(), String> {
    // ADR-223 D1 二次修订（2026-10-30）：`passive=true` = HUD 分散叠层档。
    // 叠层必须**整窗穿透**，交互由 `hud_hit` 的矩形轮询接管；若沿用默认路径，
    // 每次状态推送都会把穿透位清成可交互（历史上「HUD 挡一片、点不到游戏」的根因）。
    let passive = passive.unwrap_or(false);
    if let Some(w) = app.get_webview_window(OVERLAY_LABEL) {
        let was_visible = w.is_visible().unwrap_or(false);
        show_overlay_window_with(&w, passive);
        nudge_present(&w);
        if !was_visible {
            log::info!(
                target: "loy::assistant",
                "[overlay] 窗口显隐联动 → 显示（前端 syncWindow；passive={passive}）"
            );
        }
        Ok(())
    } else {
        Err("浮窗未创建（应用启动时应已在 setup 阶段创建）".to_string())
    }
}

/// 浮窗显示共用体（置顶重申 + 恢复交互 + show）。
///
/// **2026-10-22 白框根治批（顺序是根因）**：tao 的 `apply_diff` 是
/// ① `ShowWindow` → ② `SetWindowLongW(全套样式，含 WS_CAPTION)` → ③
/// `SetWindowPos(SWP_FRAMECHANGED)`。也就是说 `set_always_on_top` / `set_ignore_cursor_events`
/// / `show` 每一次都会制造一个「**可见 + 带标题栏样式**」的窗口期；对 layered 窗口，
/// 之后只改样式位 + `RedrawWindow` 擦不掉已经合成进表面的边框像素（实机白框可挂数分钟）。
/// 故本轮改为：① 状态已满足就不调用（少制造窗口期）→ ② **显示前**先硬化 → ③ show →
/// ④ 再硬化并强制整窗重绘（`show()` 自身仍会写回 WS_CAPTION）。
fn show_overlay_window(w: &WebviewWindow) {
    show_overlay_window_with(w, false);
}

/// [`show_overlay_window`] 的带模式版本：`passive=true` 时**不碰点击穿透位**
/// （HUD 分散叠层的交互归 `hud_hit` 的矩形轮询，见 `overlay_show` 注释）。
fn show_overlay_window_with(w: &WebviewWindow, passive: bool) {
    // 2026-10-29 幂等闸：战斗状态每次推送都会经 syncWindow 重入本函数，窗口**已可见**
    // 时没有 show 转场、tao 不会走 apply_diff 重写样式位——③④ 的两次强制整窗重绘
    // （RedrawWindow UPDATENOW + DwmFlush×2，DwmFlush 同步等合成帧）属纯浪费，且在
    // 拖拽/动效进行中制造可感知抖动。强制重绘只服务于「不可见 → 可见」的真实转场；
    // 已可见期间若样式位被其他路径写脏，由 1s 样式对账看门狗兜底（同样强制重绘）。
    let already_visible = w.is_visible().unwrap_or(false);
    // ① 已置顶：直接 SetWindowPos(HWND_TOPMOST) 重申 z 序（保留原 set_always_on_top 的
    //    「防被其他置顶窗盖住」语义），但**不写样式位**；仅未置顶时才走 tao 路径。
    if is_topmost(w) {
        raise_topmost(w);
    } else {
        let _ = w.set_always_on_top(true);
    }
    if !passive {
        if is_click_through(w) {
            let _ = w.set_ignore_cursor_events(false);
        }
        // ② 点击穿透位显式收口（tao 的 set_ignore_cursor_events(false) 清不掉 WS_EX_TRANSPARENT，V45）
        set_click_through_ex(w, false);
    }
    if already_visible {
        return;
    }
    // ③ 显示**前**硬化：让窗口从一开始就不带 CAPTION 样式，避免"先画上再擦"。
    harden_window_frame_forced(OVERLAY_LABEL, w);
    let _ = w.show();
    // ④ 后置收口 + 强制整窗重绘（show 自身经 apply_diff 仍会写回 WS_CAPTION）。
    harden_window_frame_forced(OVERLAY_LABEL, w);
}

/// 在「已置顶」前提下把窗口重新抬到置顶层（z 序重申），**不改任何样式位**。
///
/// 原 `set_always_on_top(true)` 的实际收益就是「重申置顶 + 抬 z 序」，代价是 tao
/// `apply_diff` 全套样式重写（写回 `WS_CAPTION`）+ `SWP_FRAMECHANGED`。已置顶时直接
/// `SetWindowPos(HWND_TOPMOST)` 语义等效、零样式改动。
#[cfg(windows)]
fn raise_topmost(w: &WebviewWindow) {
    use windows::Win32::UI::WindowsAndMessaging::{
        SetWindowPos, HWND_TOPMOST, SWP_NOACTIVATE, SWP_NOMOVE, SWP_NOSIZE,
    };
    if let Ok(hwnd) = w.hwnd() {
        unsafe {
            let _ = SetWindowPos(
                hwnd,
                Some(HWND_TOPMOST),
                0,
                0,
                0,
                0,
                SWP_NOMOVE | SWP_NOSIZE | SWP_NOACTIVATE,
            );
        }
    }
}

/// 非 Windows 占位（无 Win32 置顶位可操作）。
#[cfg(not(windows))]
fn raise_topmost(_w: &WebviewWindow) {}

/// 当前是否已置顶（`WS_EX_TOPMOST`）。已置顶就不再调 `set_always_on_top`——该调用会触发
/// tao `apply_diff` 全套样式重写（写回 `WS_CAPTION`）并让 DWM 重算框架，是白框的来源之一。
#[cfg(windows)]
fn is_topmost(w: &WebviewWindow) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowLongW, GWL_EXSTYLE};
    const WS_EX_TOPMOST: i32 = 0x0000_0008;
    match w.hwnd() {
        Ok(hwnd) => (unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } & WS_EX_TOPMOST) != 0,
        Err(_) => false,
    }
}

/// 非 Windows 占位（恒 false = 保持原行为，照旧 `set_always_on_top`）。
#[cfg(not(windows))]
fn is_topmost(_w: &WebviewWindow) -> bool {
    false
}

/// 当前是否点击穿透（`WS_EX_TRANSPARENT`）。仅在真的穿透时才调
/// `set_ignore_cursor_events(false)`，避免无谓的样式重写。
#[cfg(windows)]
fn is_click_through(w: &WebviewWindow) -> bool {
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowLongW, GWL_EXSTYLE};
    const WS_EX_TRANSPARENT: i32 = 0x0000_0020;
    match w.hwnd() {
        Ok(hwnd) => (unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } & WS_EX_TRANSPARENT) != 0,
        Err(_) => false,
    }
}

/// 非 Windows 占位（恒 false）。
#[cfg(not(windows))]
fn is_click_through(_w: &WebviewWindow) -> bool {
    false
}

/// 点击穿透位的**显式**按位清/置（V45，2026-09-24 实机定案）。
///
/// tao 的 `set_ignore_cursor_events(false)` **不清 WS_EX_TRANSPARENT**（位一旦置上即锁死，
/// 实机 ex 恒 `0x…A8`：面板可见但整体点击穿透到底层应用、确认弹窗看得见点不着）。
/// 本helper按 GWL_EXSTYLE 直接清/置 0x20 位，保证穿透态与调用语义严格一致。
fn set_click_through_ex(w: &WebviewWindow, enabled: bool) {
    use windows::Win32::UI::WindowsAndMessaging::{GetWindowLongW, GWL_EXSTYLE};
    if let Ok(hwnd) = w.hwnd() {
        let ex = unsafe { GetWindowLongW(hwnd, GWL_EXSTYLE) } as u32;
        const WS_EX_TRANSPARENT: u32 = 0x0000_0020;
        let new_ex = if enabled { ex | WS_EX_TRANSPARENT } else { ex & !WS_EX_TRANSPARENT };
        if new_ex != ex {
            unsafe {
                use windows::Win32::UI::WindowsAndMessaging::SetWindowLongW;
                SetWindowLongW(hwnd, GWL_EXSTYLE, new_ex as i32);
            }
            // 同上：穿透位改动也是 EXSTYLE 写入 ⇒ 重申 layered alpha
            reassert_layered_alpha(hwnd, new_ex);
        }
    }
}

/// 显示后的**呈现微踢**：宽高各 +1px 再复原。
///
/// 背景（2026-10-30 实机）：HUD 档内容高恒为 ~16px，窗口尺寸在 show 前后不变 ⇒ WebView2 可能
/// 不产生新的呈现（实机表现为窗口 vis=True、DOM 已布局、屏幕零像素）。1.0.25 的面板每次出现
/// 都会因内容量高而改高度，故从未暴露该问题。这里在 show 之后强制一次尺寸变化促发重排/呈现，
/// 视觉无感（1px，立即复原）。
#[cfg(windows)]
fn nudge_present(w: &WebviewWindow) {
    if let Ok(size) = w.inner_size() {
        if size.width > 2 && size.height > 2 {
            let _ = w.set_size(tauri::PhysicalSize::new(size.width, size.height + 1));
            let _ = w.set_size(tauri::PhysicalSize::new(size.width, size.height));
        }
    }
}

#[cfg(not(windows))]
fn nudge_present(_w: &WebviewWindow) {}

/// ADR-223 D1 三次修订（2026-10-30）· **原生分层 HUD**：前端推送渲染快照。
///
/// 快照 = 已算好的布局与文本（`{w,h,elements:[{kind:panel|text|bar,...}]}`），
/// 颜色为 `#RRGGBB[AA]`。Rust 侧只做绘制，不读业务数据（哑渲染器，双端可共用同一份布局）。
#[tauri::command]
pub async fn hud_native_push(app: AppHandle, snapshot: String) -> Result<(), String> {
    #[cfg(windows)]
    {
        let _ = &app;
        crate::hud_native::push(&snapshot);
    }
    #[cfg(not(windows))]
    {
        let _ = (&app, snapshot);
    }
    Ok(())
}

/// ADR-223 D1 三次修订：原生 HUD 是否**对用户开放**。
///
/// 用户 2026-10-30 口径：「新 UI 最好不要呈现给用户，毕竟还没测试通过，还有很多要优化」。
/// ⇒ 默认关闭，只有本机存在 `%TEMP%/loy_hud_native_preview` 标记文件（开发/验证专用，
/// 与既有 `loy_hud_preview` 同族）才启用。用户侧设置行同步隐藏（见 SettingsPage）。
pub fn hud_native_allowed() -> bool {
    std::env::temp_dir().join("loy_hud_native_preview").exists()
}

/// 前端查询原生 HUD 是否可用（不可用 ⇒ 按完整面板运行，用户无感）。
#[tauri::command]
pub async fn hud_native_available() -> Result<bool, String> {
    Ok(hud_native_allowed())
}

/// 原生分层 HUD 显示/隐藏（HUD 档开启时显示；整窗穿透只读）。
#[tauri::command]
pub async fn hud_native_show(app: AppHandle, enabled: bool) -> Result<(), String> {
    // 未开放时一律不显示（双保险：前端已按 available 降级，这里再拦一道）
    if enabled && !hud_native_allowed() {
        return Ok(());
    }
    #[cfg(windows)]
    {
        crate::hud_native::set_visible(&app, enabled);
    }
    #[cfg(not(windows))]
    {
        let _ = (&app, enabled);
    }
    Ok(())
}

/// 浮窗「常驻显示」开关（用户显式设置，持久化到 `assistant_overlay_pin.json`）。
///
/// 语义：开启期间 `overlay_hide` 一律拒绝执行（除用户显式入口 `overlay_hide_force`），
/// 浮窗生命周期由用户控制，而不是由战斗边界/会话状态自动决定（ADR-291 §九）。
static OVERLAY_PINNED: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

fn overlay_pin_path() -> std::path::PathBuf {
    crate::storage::data_dir().join("assistant_overlay_pin.json")
}

/// 读持久化的常驻开关（缺失/损坏 ⇒ false，不猜）。
pub fn load_overlay_pinned() -> bool {
    let path = overlay_pin_path();
    let Ok(text) = std::fs::read_to_string(&path) else {
        return false;
    };
    let pinned = serde_json::from_str::<serde_json::Value>(&text)
        .ok()
        .and_then(|v| v.get("pinned").and_then(|p| p.as_bool()))
        .unwrap_or(false);
    OVERLAY_PINNED.store(pinned, std::sync::atomic::Ordering::Relaxed);
    pinned
}

/// 读取当前常驻开关。
#[tauri::command]
pub async fn assistant_get_overlay_pinned() -> Result<bool, String> {
    Ok(OVERLAY_PINNED.load(std::sync::atomic::Ordering::Relaxed))
}

/// 设置常驻开关（持久化；开启时立即显示浮窗）。
#[tauri::command]
pub async fn assistant_set_overlay_pinned(app: AppHandle, enabled: bool) -> Result<bool, String> {
    OVERLAY_PINNED.store(enabled, std::sync::atomic::Ordering::Relaxed);
    let path = overlay_pin_path();
    if let Some(parent) = path.parent() {
        let _ = std::fs::create_dir_all(parent);
    }
    let payload = serde_json::json!({ "pinned": enabled });
    std::fs::write(&path, payload.to_string()).map_err(|e| format!("写入常驻开关失败: {e}"))?;
    if enabled {
        let _ = overlay_show(app.clone(), None).await;
    } else {
        let _ = overlay_hide_force(app.clone()).await;
    }
    log::info!(target: "loy::assistant", "[overlay] 常驻开关 = {enabled}（持久化）");
    Ok(enabled)
}

/// PVE 野怪卡是否可见（`overlay_hide` 的拦截条件，ADR-291 §九）。
static WILD_CARD_ACTIVE: std::sync::atomic::AtomicBool = std::sync::atomic::AtomicBool::new(false);

/// 前端告知「野怪卡是否可见」（幂等；卡片隐藏后自动恢复既有隐藏语义）。
#[tauri::command]
pub async fn overlay_set_wild_card_active(active: bool) -> Result<(), String> {
    WILD_CARD_ACTIVE.store(active, std::sync::atomic::Ordering::Relaxed);
    log::info!(
        target: "loy::assistant",
        "[overlay] 野怪卡可见性 = {active}（可见期间隐藏请求被拦截）"
    );
    Ok(())
}

/// 强制隐藏浮窗（**绕过**野怪卡拦截）：只给用户显式入口用（托盘「隐藏浮窗」）。
///
/// 与 [`overlay_hide`] 的差别仅一处：不看 `WILD_CARD_ACTIVE / WILD_CARD_PRESENT`——
/// 用户的显式意图优先于「卡片可见期间不隐藏」的自动保护。
#[tauri::command]
pub async fn overlay_hide_force(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(OVERLAY_LABEL) {
        w.hide().map_err(|e| format!("隐藏浮窗失败: {e}"))?;
        harden_window_frame(OVERLAY_LABEL, &w);
        log::info!(target: "loy::assistant", "[overlay] 用户显式隐藏浮窗（托盘入口，忽略野怪卡拦截）");
    }
    Ok(())
}

/// 隐藏浮窗（全部面板均隐藏时由浮窗前端调用，语义对齐 `_maybeHideWindow`）。
#[tauri::command]
pub async fn overlay_hide(app: AppHandle) -> Result<(), String> {
    // ADR-291 §九：PVE 野怪卡可见期间拒绝隐藏——战斗边界清屏（F-84 hide 通道）与野怪卡无关，
    // 实机会把卡片一起压掉（「浮窗出现然后秒消失」）。卡片消失后前端复位本标志。
    // ADR-291 §十：PVE 卡已迁到独立不透明小窗（WILDCARD_LABEL），透明 overlay 的隐藏
    // 不再与 PVE 有任何耦合——这里保持 PVP 的既有语义不变（隔离诉求）。
    let wild_active = WILD_CARD_ACTIVE.load(std::sync::atomic::Ordering::Relaxed)
        || crate::assistant_protocol_capture::WILD_CARD_PRESENT.load(std::sync::atomic::Ordering::Relaxed);
    if wild_active {
        log::info!(
            target: "loy::assistant",
            "[overlay] 隐藏请求被野怪卡拦截（ADR-291：卡片可见期间不隐藏整窗）"
        );
        return Ok(());
    }
    if let Some(w) = app.get_webview_window(OVERLAY_LABEL) {
        let was_visible = w.is_visible().unwrap_or(false);
        w.hide().map_err(|e| format!("隐藏浮窗失败: {e}"))?;
        // hide() 同样经 tao apply_diff 重写样式位（写回 WS_CAPTION）；若不在此收口，
        // 下次 show 前的窗口已带标题栏样式，DWM 可能在显示的瞬间先画出白条再被硬化擦除（闪框）。
        harden_window_frame(OVERLAY_LABEL, &w);
        if was_visible {
            log::info!(target: "loy::assistant", "[overlay] 窗口显隐联动 → 隐藏（前端 syncWindow）");
        }
    }
    Ok(())
}

// ── ADR-223 D2（H-P0 修）：HUD 档「区域命中测试」─────────────────────────────
//
// 背景（用户 2026-10-29 实机）：「HUD 能调出浮窗但看不见，且明显遮挡、点不了下面的东西」。
// 看不见的根因是渲染闸（已修）；本段解决**遮挡**：HUD 是贴边块 + 大面积透明中心，
// 若整窗可交互，透明区会吞掉对游戏的所有点击。
//
// 方案 = 光标轮询 + 白名单矩形：前台 JS 把三块卡片/按钮的**物理像素**矩形推上来，
// 轮询线程每 40ms 取光标（屏幕→客户区）判断是否落在矩形内，据此按位置/清
// `WS_EX_TRANSPARENT`。矩形外 ⇒ 穿透给游戏；矩形内 ⇒ 接管点击。
// 只在 HUD 档启用（`overlay_set_hit_rects(enabled=false)` 即恢复整窗语义）。
#[cfg(windows)]
mod hud_hit {
    use std::sync::atomic::{AtomicBool, AtomicIsize, Ordering};
    use std::sync::Mutex;
    use tauri::Manager;
    use windows::Win32::Foundation::POINT;
    use windows::Win32::Graphics::Gdi::ScreenToClient;
    use windows::Win32::UI::WindowsAndMessaging::{
        GetCursorPos, GetWindowLongW, SetWindowLongW, GWL_EXSTYLE,
    };

    /// 是否启用区域命中（HUD 档 true）。
    static ENABLED: AtomicBool = AtomicBool::new(false);
    /// 目标窗口句柄（启用时登记；0 = 未登记）。
    static TARGET_HWND: AtomicIsize = AtomicIsize::new(0);
    /// 白名单矩形（物理像素，客户区坐标）：(x, y, w, h)。
    static RECTS: Mutex<Vec<(f64, f64, f64, f64)>> = Mutex::new(Vec::new());
    /// 轮询线程是否已启动（进程内只起一次）。
    static STARTED: AtomicBool = AtomicBool::new(false);
    /// HUD 交互修饰键（默认 VK_MENU=Alt；用户可在设置里改，见 overlay_set_interact_modifier）。
    static INTERACT_VK: std::sync::atomic::AtomicU16 = std::sync::atomic::AtomicU16::new(0x12);
    /// AppHandle（唯一路径：必须经 tao `set_ignore_cursor_events` 才能穿透 WebView2 子窗，
    /// 直接改父窗 WS_EX_TRANSPARENT 位对子窗无效 —— 2026-10-29 实机「HUD 不穿透」根因）。
    static APP: Mutex<Option<tauri::AppHandle>> = Mutex::new(None);

    const WS_EX_TRANSPARENT: u32 = 0x0000_0020;
    /// 轮询间隔：40ms（命中延迟 <1 帧操作感知；空转成本可忽略）。
    const TICK_MS: u64 = 40;

    /// 给 **父窗 + 全部子窗** 统一置/清 `WS_EX_TRANSPARENT`。
    ///
    /// 关键（2026-10-29 实机定案）：只给 tao 顶层窗置位不够——WebView2 的
    /// `Chrome_WidgetWin_*` 子窗覆盖客户区并继续接收鼠标，点击照旧被它吃掉。
    /// 必须 `EnumChildWindows` 遍历子树逐个置位，才真正穿透到底层应用。
    fn set_transparent_tree(hwnd: isize, transparent: bool) {
        use windows::core::BOOL;
        use windows::Win32::Foundation::{HWND, LPARAM, TRUE};
        use windows::Win32::UI::WindowsAndMessaging::{
            EnumChildWindows, GetWindowLongW, SetWindowLongW, GWL_EXSTYLE,
        };

        fn apply(h: HWND, transparent: bool) {
            let ex = unsafe { GetWindowLongW(h, GWL_EXSTYLE) } as u32;
            let want = if transparent { ex | WS_EX_TRANSPARENT } else { ex & !WS_EX_TRANSPARENT };
            if want != ex {
                unsafe { SetWindowLongW(h, GWL_EXSTYLE, want as i32) };
            }
        }

        unsafe extern "system" fn cb(h: HWND, lparam: LPARAM) -> BOOL {
            apply(h, lparam.0 != 0);
            TRUE // Windows 语义：非零 = 继续枚举
        }

        let parent = HWND(hwnd as *mut core::ffi::c_void);
        apply(parent, transparent);
        let flag = LPARAM(i32::from(transparent) as isize);
        // SAFETY: 回调只做 Get/SetWindowLongW（同线程窗口句柄），不持有跨线程引用。
        unsafe {
            let _ = EnumChildWindows(Some(parent), Some(cb), flag);
        }
    }

    fn set_transparent(transparent: bool) {
        let app = match APP.lock() {
            Ok(g) => g.clone(),
            Err(p) => p.into_inner().clone(),
        };
        let Some(app) = app else { return };
        if let Some(w) = app.get_webview_window(super::OVERLAY_LABEL) {
            if super::is_click_through(&w) == transparent {
                return; // 幂等：避免 40ms 轮询触发无谓样式重写/整窗重绘
            }
            // tao 路径（负责顶层窗样式与内部状态一致）+ 子窗树位操作（真正让点击落到底层）。
            let _ = w.set_ignore_cursor_events(transparent);
            if let Ok(hwnd) = w.hwnd() {
                set_transparent_tree(hwnd.0 as isize, transparent);
            }
            log::info!(
                target: "loy::assistant",
                "[overlay] HUD 命中测试：穿透={transparent}（光标{}卡片区，矩形 {} 个；父窗+子窗已同步）",
                if transparent { "离开" } else { "进入" },
                RECTS.lock().map(|g| g.len()).unwrap_or(0)
            );
        }
    }

    /// 窗口边框可抓取带（逻辑像素外的物理量示意）：`RESIZE_GRIP_PX` 内视为交互，
    /// 否则整窗穿透后**连窗口边缘都抓不住**（2026-10-29 复验：拉不了宽度）。
    const RESIZE_GRIP_PX: i32 = 10;

    /// 光标是否落在「交互区」。
    ///
    /// 坐标口径（2026-10-29 复验修正）：JS 侧 `getBoundingClientRect` 是 **CSS px**，
    /// 而 `ScreenToClient` 给的是**物理 px**——统一折算到 CSS px 再比较（此前 JS 侧乘
    /// dpr、Rust 侧按物理比较，等于双重缩放，矩形被放大后覆盖整窗 ⇒ 永远「在区内」
    /// ⇒ 从不穿透）。
    fn cursor_inside(hwnd: isize) -> bool {
        use windows::Win32::Foundation::HWND;
        use windows::Win32::UI::HiDpi::GetDpiForWindow;
        use windows::Win32::UI::WindowsAndMessaging::GetClientRect;
        let h = HWND(hwnd as *mut core::ffi::c_void);
        let mut pt = POINT::default();
        if unsafe { GetCursorPos(&mut pt) }.is_err() {
            return false;
        }
        if !unsafe { ScreenToClient(h, &mut pt) }.as_bool() {
            return false;
        }
        let dpi = unsafe { GetDpiForWindow(h) };
        let scale = if dpi == 0 { 1.0 } else { dpi as f64 / 96.0 };
        let cx = pt.x as f64 / scale;
        let cy = pt.y as f64 / scale;
        // 边框抓取带：贴边 10px（CSS）内保持交互，否则穿透后拉不了窗口。
        // 零尺寸守卫：GetClientRect 失败/返回空时**不**套用抓取带（否则 pt>=-10 恒真）。
        let mut rect = windows::Win32::Foundation::RECT::default();
        let got = unsafe { GetClientRect(h, &mut rect) }.is_ok()
            && rect.right > rect.left
            && rect.bottom > rect.top;
        if got {
            let r = RESIZE_GRIP_PX as f64;
            let width = (rect.right - rect.left) as f64 / scale;
            let height = (rect.bottom - rect.top) as f64 / scale;
            if cx <= r || cy <= r || cx >= width - r || cy >= height - r {
                return true;
            }
        }
        let rects = match RECTS.lock() {
            Ok(g) => g,
            Err(p) => p.into_inner(),
        };
        rects.iter().any(|(x, y, w, h)| {
            let (x, y, w, h) = (*x as f64, *y as f64, *w as f64, *h as f64);
            cx >= x && cx <= x + w && cy >= y && cy <= y + h
        })
    }

    fn ensure_thread() {
        if STARTED.swap(true, Ordering::SeqCst) {
            return;
        }
        std::thread::spawn(|| loop {
            std::thread::sleep(std::time::Duration::from_millis(TICK_MS));
            if !ENABLED.load(Ordering::Relaxed) {
                continue;
            }
            let hwnd = TARGET_HWND.load(Ordering::Relaxed);
            if hwnd == 0 {
                continue;
            }
            // 交互条件 = 光标在卡片矩形内 **或** 用户按住 Alt。
            // Alt 手势（2026-10-29 用户认可）：HUD 平时整窗穿透、零误伤；想看/滚技能池时
            // 按住 Alt 临时接管交互——穿透态下 WebView 收不到键盘事件，故全局检测。
            let vk = INTERACT_VK.load(Ordering::Relaxed) as i32;
            let key_down = unsafe {
                use windows::Win32::UI::Input::KeyboardAndMouse::GetAsyncKeyState;
                (GetAsyncKeyState(vk) as u16 & 0x8000) != 0
            };
            set_transparent(!(key_down || cursor_inside(hwnd)));
        });
    }

    /// 设定 HUD 交互修饰键（虚拟键码，如 0x12=Alt / 0x11=Ctrl / 0x10=Shift）。
    pub(crate) fn set_interact_vk(vk: u16) {
        INTERACT_VK.store(vk, Ordering::Relaxed);
    }

    /// 设置白名单矩形（物理像素、客户区坐标）。`enabled=false` = 停用并恢复整窗不穿透。
    pub(crate) fn set_rects(
        app: tauri::AppHandle,
        hwnd: isize,
        rects: Vec<(f64, f64, f64, f64)>,
        enabled: bool,
    ) {
        if let Ok(mut g) = APP.lock() {
            *g = Some(app);
        }
        if let Ok(mut g) = RECTS.lock() {
            *g = rects;
        }
        TARGET_HWND.store(hwnd, Ordering::Relaxed);
        let changed = ENABLED.swap(enabled, Ordering::Relaxed) != enabled;
        if changed {
            log::info!(
                target: "loy::assistant",
                "[overlay] HUD 命中测试：enabled={enabled} 矩形 {} 个 hwnd={hwnd} 首矩形={:?}",
                RECTS.lock().map(|g| g.len()).unwrap_or(0),
                RECTS.lock().ok().and_then(|g| g.first().copied())
            );
        }
        ensure_thread();
        if !enabled {
            // 停用时恢复「整窗可交互」——调用方（完整面板档）随后按既有 syncWindow 语义
            // 决定是否再置穿透，这里只负责不把 HUD 的残留穿透态带出去。
            set_transparent(false);
        }
    }
}

/// ADR-223：设定 HUD 档命中白名单（物理像素客户区矩形，`[x, y, w, h]`）。
///
/// `enabled=false` ⇒ 立即停止区域命中并整窗恢复可交互（完整面板档/关闭 HUD 时调用）。
/// 非 Windows 平台为空实现（穿透能力本身是 Windows 专属）。
#[tauri::command]
pub async fn overlay_set_hit_rects(
    app: AppHandle,
    rects: Vec<[f64; 4]>,
    enabled: bool,
) -> Result<(), String> {
    #[cfg(windows)]
    {
        if let Some(w) = app.get_webview_window(OVERLAY_LABEL) {
            if let Ok(hwnd) = w.hwnd() {
                let css: Vec<(f64, f64, f64, f64)> = rects
                    .iter()
                    .filter(|r| r[2] > 0.0 && r[3] > 0.0)
                    .map(|r| (r[0], r[1], r[2], r[3]))
                    .collect();
                hud_hit::set_rects(app.clone(), hwnd.0 as isize, css, enabled);
            }
        }
        Ok(())
    }
    #[cfg(not(windows))]
    {
        let _ = (app, rects, enabled);
        Ok(())
    }
}

/// ADR-223 内部验证开关：存在 `%TEMP%/loy_hud_preview` 时返回 true。
///
/// 用途 = **release 构建下验证 HUD 渲染**（release 关闭了 `import.meta.env.DEV` 的预览，
/// 而 dev 浮窗在本机不呈现像素）。只在**本机存在该文件**时生效，出厂用户不可能触发；
/// 不新增任何 UI 入口（R4/安全面最小）。
#[tauri::command]
pub async fn debug_hud_preview_enabled() -> Result<bool, String> {
    Ok(std::env::temp_dir().join("loy_hud_preview").exists())
}

/// ADR-223 内部验证：读 `%TEMP%/loy_hud_preview` 的**内容**作为预览档位。
///
/// 取值：`hud`（缺省）/ `spectate` / `edge` / `full`（显示完整面板档，用于对照
/// 「浮窗是否能画出非 HUD 内容」）。空文件或读取失败按 `hud`。
#[tauri::command]
pub async fn debug_hud_preview_variant() -> Result<String, String> {
    let p = std::env::temp_dir().join("loy_hud_preview");
    // **文件不存在 = 预览关闭**（2026-10-30 真凶修正）：此前「不存在/读取失败」也回落
    // `"hud"`，等于 release 每次启动都开预览——注入 mock、翻档 hud、丢弃真实载荷
    // （「开机弹面板/数据不刷新/开局零面板」皆此）。只有文件**确实存在**才给档位；
    // 存在但内容空/未识别 = 默认 hud 档。
    match std::fs::read_to_string(&p) {
        Err(_) => Ok(String::new()),
        Ok(raw) => {
            let v = raw.trim().to_ascii_lowercase();
            Ok(if v.is_empty() { "hud".to_string() } else { v })
        }
    }
}

/// ADR-223：设定 HUD 交互修饰键（虚拟键码；0 = 禁用按住交互）。
#[tauri::command]
pub async fn overlay_set_interact_modifier(vk: u16) -> Result<(), String> {
    #[cfg(windows)]
    hud_hit::set_interact_vk(vk);
    #[cfg(not(windows))]
    let _ = vk;
    log::info!(target: "loy::assistant", "[overlay] HUD 交互修饰键 → vk=0x{vk:02X}");
    Ok(())
}

/// ADR-223：探测某虚拟键作为**全局热键**是否已被其它应用占用。
///
/// 做法 = 用 `RegisterHotKey` 试注册（MOD_NOREPEAT），成功即立刻注销并返回 true。
/// 说明：本功能用的是「按住修饰键」的全局轮询（`GetAsyncKeyState`），本身不注册热键、
/// 不会与其它应用真正冲突；此探测只用于**提示**用户该键是否已被别处占用（例如 Alt+Tab
/// 类组合或输入法），供其自行换键。
#[tauri::command]
pub async fn overlay_probe_modifier(vk: u16) -> Result<bool, String> {
    #[cfg(windows)]
    {
        use windows::Win32::UI::Input::KeyboardAndMouse::{
            RegisterHotKey, UnregisterHotKey, HOT_KEY_MODIFIERS, MOD_NOREPEAT,
        };
        let id = 0x4C59i32; // 'LY'，进程内唯一
        let ok = unsafe { RegisterHotKey(None, id, MOD_NOREPEAT, vk as u32).is_ok() };
        if ok {
            unsafe {
                let _ = UnregisterHotKey(None, id);
            }
        }
        Ok(ok)
    }
    #[cfg(not(windows))]
    {
        let _ = vk;
        Ok(true)
    }
}

/// 点击穿透开关（对齐 Flutter `uiMode`：inactive=穿透到底层游戏，expanded=可交互）。
#[tauri::command]
pub async fn overlay_set_click_through(app: AppHandle, enabled: bool) -> Result<(), String> {    if let Some(w) = app.get_webview_window(OVERLAY_LABEL) {
        // 2026-10-29 幂等闸：战斗状态每次推送都重入本命令，穿透位已与目标一致时直接
        // 返回——无条件走 tao set_ignore_cursor_events 会触发 apply_diff 全套样式重写
        // （SWP_FRAMECHANGED）+ 兜底硬化整窗重绘，在交互/拖拽中制造无谓窗口期。
        if is_click_through(&w) == enabled {
            return Ok(());
        }
        w.set_ignore_cursor_events(enabled)
            .map_err(|e| format!("设置点击穿透失败: {e}"))?;
        // V45：tao 清不掉 WS_EX_TRANSPARENT（见 set_click_through_ex 注释）⇒ 显式按位收口。
        set_click_through_ex(&w, enabled);
        // 切穿透同样会触发 tao apply_diff 重写样式位（CAPTION 复现），此处兜底硬化。
        harden_window_frame(OVERLAY_LABEL, &w);
    }
    Ok(())
}

/// 浮窗尺寸仲裁状态（ADR-101 D1：「用户手动调整优先」裁决点）。
///
/// - `auto`：true = 自动量高（内容高→窗口高，宽恒 [`OVERLAY_WIDTH`]）；false = 手动
///   （用户拖拽过边缘，自动量高停用，直到「恢复自适应」）。
/// - `last_auto`：最近一次**我方** `set_size` 的逻辑尺寸基准 (w, h)。`Resized` 事件
///   尺寸与基准比对——超容差即判为用户拖拽（判定见 [`is_user_resize`]）。
///
/// 仲裁放 Rust 单点（L1-016）：前端量高是 JS→Rust 异步链，靠前端自觉停发无法挡住
/// 「拖拽瞬间已发出的旧 invoke 覆盖手动尺寸」竞态；命令入口查本状态即可物理隔断。
struct SizeArbiter {
    auto: bool,
    /// 当前窗口逻辑宽（ADR-316 D2）。自动量高只改高度，宽度以本字段为准——
    /// 用户拖过宽度后，后续 `overlay_resize_height` 不能把宽打回默认值。
    width: f64,
    /// **HUD 全屏锁定**（ADR-223 D1 二次修订）：跟随游戏窗口期间由
    /// [`overlay_follow_target`] 的轮询线程独占几何，自动量高与拖拽判定一律让位。
    /// 缺了它，`BattleHud` 的 `ResizeObserver → overlay_resize_height` 会在下一拍把
    /// 铺满游戏的透明层缩回内容高（历史上分散叠层「只剩一条」即此）。
    locked: bool,
    last_auto: Option<(f64, f64)>,
}
static SIZE_ARBITER: Mutex<SizeArbiter> = Mutex::new(SizeArbiter {
    auto: true,
    width: OVERLAY_WIDTH,
    locked: false,
    last_auto: None,
});

/// 尺寸基准比对容差（逻辑 px）：LogicalSize↔物理往返换算的取整误差在 1px 内，1.5 防 DPI 误判。
const SIZE_MATCH_TOL: f64 = 1.5;

/// 「用户拖拽」判定（ADR-101 D1，纯函数便于单测）：`Resized` 尺寸 ≠ 最近一次我方
/// `set_size` 基准（超容差）= 外部改动。无基准（`None`）不判——建窗/首帧自身尺寸
/// 变化不属用户拖拽，须等首次 `set_size` 登记基准后才启用判定。
fn is_user_resize(last_auto: Option<(f64, f64)>, actual: (f64, f64), tol: f64) -> bool {
    match last_auto {
        None => false,
        Some((w, h)) => (actual.0 - w).abs() > tol || (actual.1 - h).abs() > tol,
    }
}

/// `Resized` 事件进仲裁：判为用户拖拽则停用自动量高。返回是否发生 auto→manual 翻转
/// （幂等：手动态后的后续 Resized 不再翻转/广播）。
fn arbiter_on_resized(actual: (f64, f64)) -> bool {
    let mut st = SIZE_ARBITER.lock().unwrap();
    if st.locked {
        // 全屏跟随后台线程在改尺寸：登记为新基准，**不判用户拖拽**（否则一开 HUD
        // 就被判成手动档，后续跟随全被 auto=false 拦掉）。
        st.last_auto = Some(actual);
        return false;
    }
    // ADR-316 D2：**每次** Resized 都记宽度（手动态也一样）——否则用户第二次拖宽不记录，
    // 之后「恢复自适应」会把宽打回第一次拖的值。宽度与「是否判为拖拽」是两件事。
    let w = actual.0.clamp(OVERLAY_WIDTH_MIN, OVERLAY_WIDTH_MAX);
    if (w - st.width).abs() > SIZE_MATCH_TOL {
        st.width = w;
    }
    if !st.auto || !is_user_resize(st.last_auto, actual, SIZE_MATCH_TOL) {
        return false;
    }
    st.auto = false;
    true
}

/// 右停靠浮窗改宽后的 **x 钳制**（纯函数，可单测）。返回窗口应处的逻辑 x。
///
/// ## 为什么需要（2026-11-26 实机「窗口到屏幕外」）
///
/// 建窗按**默认宽** [`OVERLAY_WIDTH`] 算 x（`logical_w - 440 - 8`），之后前端按**用户保存宽度**
/// （最长 [`OVERLAY_WIDTH_MAX`]）调 `overlay_set_width`——旧实现只 `set_size`、不动位置 ⇒
/// 多出来的宽度全部越过屏幕右缘（面板右侧的缺口语、来源短签、底部「收起」tab 被裁）。
///
/// 口径：**保位置、只钳溢出**——用户的 x 保留（可自由拖到别处），只有当 `x + width` 会越过
/// 显示器右缘（留 `margin` 边距）时才左移；窗口比显示器还宽时贴左缘（至少左上可见可拖）。
pub fn clamp_overlay_x(mon_left: f64, mon_right: f64, width: f64, margin: f64, cur_x: f64) -> f64 {
    let max_x = (mon_right - width - margin).max(mon_left);
    cur_x.min(max_x).max(mon_left)
}

/// 当前窗口所在显示器（逻辑坐标左右缘；拿不到 ⇒ None）。
fn overlay_monitor_bounds(w: &tauri::WebviewWindow) -> Option<(f64, f64)> {
    let m = w.current_monitor().ok().flatten()?;
    let scale = m.scale_factor();
    if scale <= 0.0 {
        return None;
    }
    let pos = m.position();
    let size = m.size();
    let left = pos.x as f64 / scale;
    let right = (pos.x as f64 + size.width as f64) / scale;
    Some((left, right))
}

/// 改宽/改高后把窗口拉回屏内（只钳溢出，见 [`clamp_overlay_x`]）。
fn keep_overlay_on_screen(w: &tauri::WebviewWindow, width: f64) {
    let Some((left, right)) = overlay_monitor_bounds(w) else {
        return;
    };
    let scale = w.scale_factor().unwrap_or(1.0);
    if scale <= 0.0 {
        return;
    }
    let Ok(p) = w.outer_position() else {
        return;
    };
    let cur_x = p.x as f64 / scale;
    let cur_y = p.y as f64 / scale;
    let x = clamp_overlay_x(left, right, width, 8.0, cur_x);
    if (x - cur_x).abs() < 0.5 {
        return;
    }
    let _ = w.set_position(tauri::LogicalPosition::new(x, cur_y));
    log::info!(
        target: "loy::assistant",
        "[overlay] 改宽后钳回屏内：x {cur_x:.0} → {x:.0}（宽 {width:.0} · 显示器 {left:.0}~{right:.0}）"
    );
}

/// 设定浮窗宽度（ADR-316 D2；前端把持久化宽度在建窗后回灌）。
///
/// 只改宽度（高度不动）：宽度是**用户偏好**，高度属内容（由自动量高/手动模式管）。
/// 钳制 [`OVERLAY_WIDTH_MIN`, `OVERLAY_WIDTH_MAX`]；同时更新仲裁基准，避免这次
/// 程序性的 `set_size` 被误判成用户拖拽而把自动量高关掉。
#[tauri::command]
pub async fn overlay_set_width(app: AppHandle, width: f64) -> Result<f64, String> {
    let w = app
        .get_webview_window(OVERLAY_LABEL)
        .ok_or_else(|| "浮窗不存在".to_string())?;
    let clamped = width.clamp(OVERLAY_WIDTH_MIN, OVERLAY_WIDTH_MAX);
    let cur = w
        .inner_size()
        .ok()
        .map(|sz| {
            let scale = w.scale_factor().unwrap_or(1.0);
            if scale > 0.0 {
                sz.height as f64 / scale
            } else {
                sz.height as f64
            }
        })
        .unwrap_or(600.0);
    {
        let mut st = SIZE_ARBITER.lock().unwrap();
        st.width = clamped;
        st.last_auto = Some((clamped, cur));
    }
    w.set_size(tauri::LogicalSize::new(clamped, cur))
        .map_err(|e| format!("调整浮窗宽度失败: {e}"))?;
    // ★ 2026-11-26：改宽后必须重新钳位置——建窗 x 按默认宽算，变宽只 set_size 会把右侧推出屏。
    keep_overlay_on_screen(&w, clamped);
    harden_window_frame(OVERLAY_LABEL, &w);
    Ok(clamped)
}

/// 同时设定浮窗宽与高（ADR-436 D2：持久化宽+高恢复，支持用户斜向拖拽后的形态记忆）。
///
/// 同步更新 `SIZE_ARBITER` 基准与可选 `manual` 标志，避免本次程序性恢复触发误判，
/// 且当 `manual=Some(true)` 时保持用户手拖尺寸不被自动量高链覆盖。
#[tauri::command]
pub async fn overlay_set_size(
    app: AppHandle,
    width: f64,
    height: f64,
    manual: Option<bool>,
) -> Result<(f64, f64), String> {
    let w = app
        .get_webview_window(OVERLAY_LABEL)
        .ok_or_else(|| "浮窗不存在".to_string())?;
    let max_h = w
        .current_monitor()
        .ok()
        .flatten()
        .map(|m| (m.size().height as f64 / m.scale_factor()) - 16.0)
        .unwrap_or(1000.0)
        .max(OVERLAY_MIN_HEIGHT);
    let clamped_w = width.clamp(OVERLAY_WIDTH_MIN, OVERLAY_WIDTH_MAX);
    // 允许收起态缩到 110px 不吞游戏点击（展开态由前端传 ≥ OVERLAY_MIN_HEIGHT）。
    let clamped_h = height.clamp(110.0, max_h);
    {
        let mut st = SIZE_ARBITER.lock().unwrap();
        st.width = clamped_w;
        if let Some(m) = manual {
            st.auto = !m;
        }
        st.last_auto = Some((clamped_w, clamped_h));
    }
    w.set_size(tauri::LogicalSize::new(clamped_w, clamped_h))
        .map_err(|e| format!("调整浮窗尺寸失败: {e}"))?;
    keep_overlay_on_screen(&w, clamped_w);
    harden_window_frame(OVERLAY_LABEL, &w);
    if let Some(m) = manual {
        let _ = w.emit(EV_SIZE_MODE, serde_json::json!({ "auto": !m }));
    }
    Ok((clamped_w, clamped_h))
}

/// 浮窗 `Resized` 仲裁入口（`lib.rs` 的 `on_window_event` 转发；ADR-101 D1）。
/// 判为用户拖拽 → 自动量高停用 + 广播 [`EV_SIZE_MODE`]（前端据此放开内部分区上限、
/// 显示「恢复自适应」按钮）。
pub fn on_overlay_resized(window: &tauri::Window, physical: (u32, u32)) {
    // 2026-10-29 最大化自愈闸：拖拽区双击会触发 drag.js 的 internal_toggle_maximize——
    // 拖拽区改 "deep" 后命中面扩到整行文本，双击概率大增。浮窗形态固定（宽恒 384、高随
    // 内容），一旦最大化 = 全屏置顶 + 无边框无还原按钮 + 自动量高停用，用户会被卡死。
    // Resized 即刻还原并留痕（还原后尺寸仲裁可能已判手动，左下「恢复自适应」可收回）。
    if window.is_maximized().unwrap_or(false) {
        let _ = window.unmaximize();
        log::warn!(
            target: "loy::assistant",
            "[overlay] 浮窗被最大化（拖拽区双击）→ 已自动还原（浮窗形态禁最大化，若需调大小请拖边缘）"
        );
    }
    let scale = window.scale_factor().unwrap_or(1.0);
    if scale <= 0.0 {
        return;
    }
    let actual = (physical.0 as f64 / scale, physical.1 as f64 / scale);
    if arbiter_on_resized(actual) {
        log::info!(
            target: "loy::assistant",
            "[overlay] 手动调整大小（{actual:?} ≠ set_size 基准）→ 自动量高停用（ADR-101 D1）"
        );
        let _ = window.emit(EV_SIZE_MODE, serde_json::json!({ "auto": false }));
    }
}

/// 「恢复自适应」（ADR-101 D1）：回自动量高，并**立即**按前端传入的内容高重设窗口
/// （宽回 [`OVERLAY_WIDTH`] + 高度随内容收放的原设计形态）。单命令原子完成
/// 「开自动 + 基准登记 + set_size」，避免两命令间的竞态窗口。
#[tauri::command]
pub async fn overlay_resume_auto_size(app: AppHandle, height: f64) -> Result<(), String> {
    let w = app
        .get_webview_window(OVERLAY_LABEL)
        .ok_or_else(|| "浮窗不存在".to_string())?;
    let max_h = w
        .current_monitor()
        .ok()
        .flatten()
        .map(|m| (m.size().height as f64 / m.scale_factor()) - 16.0)
        .unwrap_or(f64::MAX);
    let clamped = height.max(120.0).min(max_h);
    let width = {
        let mut st = SIZE_ARBITER.lock().unwrap();
        st.auto = true;
        st.locked = false;
        st.last_auto = Some((st.width, clamped));
        st.width
    };
    w.set_size(tauri::LogicalSize::new(width, clamped))
        .map_err(|e| format!("调整浮窗高度失败: {e}"))?;
    // ★ 2026-11-26：宽度来自仲裁值（可能是用户拖宽的宽值），同样要钳回屏内。
    keep_overlay_on_screen(&w, width);
    harden_window_frame(OVERLAY_LABEL, &w);
    let _ = w.emit(EV_SIZE_MODE, serde_json::json!({ "auto": true }));
    Ok(())
}

/// 浮窗高度随内容（2026-09-24 改A，实机缺陷驱动）。
///
/// 缺陷：建窗即「右缘全高列」（`max(420, logical_h-16)`），面板只占顶部一小块时
/// 面板以下的**空区仍整列吞鼠标**——对局中点游戏右缘 UI 命中浮窗空区、右缘停靠的
/// 悬浮球被列盖死（窗口探针实证：球心 `WindowFromPoint` 命中浮窗 WebView2 子窗口）。
/// 修法：前端 `OverlayRoot` 用 ResizeObserver 量内容根高（逻辑 px）→ 本命令**只改高度**
/// （x/y/层级/宽度不动，内容顶对齐）。钳制 [120, 屏高-16]，防 0/负值与超屏。
///
/// ADR-101 D1 仲裁：手动模式（用户拖拽过）下本命令一律跳过，用户尺寸优先。
#[tauri::command]
pub async fn overlay_resize_height(app: AppHandle, height: f64) -> Result<(), String> {
    let w = app
        .get_webview_window(OVERLAY_LABEL)
        .ok_or_else(|| "浮窗不存在".to_string())?;
    let max_h = w
        .current_monitor()
        .ok()
        .flatten()
        .map(|m| (m.size().height as f64 / m.scale_factor()) - 16.0)
        .unwrap_or(f64::MAX);
    let clamped = height.max(120.0).min(max_h);
    let width;
    {
        let mut st = SIZE_ARBITER.lock().unwrap();
        // 全屏锁定：几何归 FOLLOW 线程，内容量高一律不生效（ADR-223 D1 二次修订）。
        if st.locked {
            return Ok(());
        }
        if !st.auto {
            // 手动模式：自动量高停用（防「拖拽瞬间已发出的旧 invoke」覆盖用户尺寸）。
            return Ok(());
        }
        // 基准先行登记再 set_size：随后本方 Resized 与基准相符 ⇒ 不判用户拖拽。
        st.last_auto = Some((st.width, clamped));
        width = st.width;
    }
    w.set_size(tauri::LogicalSize::new(width, clamped))
        .map_err(|e| format!("调整浮窗高度失败: {e}"))?;
    // set_size 经 tao apply_diff 可能重写样式位（CAPTION 复现），与 hide/穿透同口径兜底硬化。
    harden_window_frame(OVERLAY_LABEL, &w);
    Ok(())
}

/// 浮窗请求焦点（对齐 `setOverlayInputFocus(true)`：点击浮窗输入区时主引擎通知聚焦）。
#[tauri::command]
pub async fn overlay_request_focus(app: AppHandle) -> Result<(), String> {
    let w = app
        .get_webview_window(OVERLAY_LABEL)
        .ok_or_else(|| "浮窗未创建".to_string())?;
    // 不在此处 show：窗口显隐已收敛为浮窗前端 `OverlayRoot.syncWindow` 单一真相源
    // （2026-09-16；无条件 show 会与 syncWindow 的隐藏结论互相覆盖）。
    // set_focus() 会经 tao apply_diff（FOCUSABLE 切换 WS_EX_NOACTIVATE）重写全套样式位，
    // 把 WS_CAPTION 装回去 ⇒ 每次聚焦后必须收口，否则点击浮窗即复现「壳子」。
    w.set_focus().map_err(|e| format!("浮窗聚焦失败: {e}"))?;
    harden_window_frame(OVERLAY_LABEL, &w);
    Ok(())
}

/// 显示首发选择面板（对齐 `showLineupPanel`：推送载荷；窗口显隐交浮窗前端收敛）。
///
/// `json` 为面板载荷 JSON 串，四态：
/// `{"state":"loading"}` / `{"state":"result",...12 槽阵容}` /
/// `{"state":"error","message":...}` / `{"state":"lead_analysis","analysisText":...}`。
#[tauri::command]
pub async fn overlay_show_lineup_panel(app: AppHandle, json: String) -> Result<(), String> {
    deliver(&app, EV_LINEUP_SHOW, serde_json::json!({ "json": json }));
    Ok(())
}

/// 隐藏首发选择面板（窗口整体显隐由浮窗前端按「全部面板均隐藏」收敛）。
#[tauri::command]
pub async fn overlay_hide_lineup_panel(app: AppHandle) -> Result<(), String> {
    deliver(&app, EV_LINEUP_HIDE, ());
    Ok(())
}

/// 显示谁先手弹窗（对齐 `showWhoFirstPanel`：载荷 = `{myMayDie,enemyMayDie}` 击杀预判）。
#[tauri::command]
pub async fn overlay_show_who_first_panel(app: AppHandle, json: String) -> Result<(), String> {
    deliver(&app, EV_WHO_FIRST_SHOW, serde_json::json!({ "json": json }));
    Ok(())
}

/// 隐藏谁先手弹窗。
#[tauri::command]
pub async fn overlay_hide_who_first_panel(app: AppHandle) -> Result<(), String> {
    deliver(&app, EV_WHO_FIRST_HIDE, ());
    Ok(())
}

// ── W38 7A-6/7A-7：看门狗心跳 + 前台检测 + 推送双通道统一 + 悬浮球 ──

/// 浮窗/悬浮球 webview 心跳上报（5s 一次；看门狗静默超 [`WATCHDOG_STALE`] 且窗口可见 → 热重启）。
#[tauri::command]
pub async fn overlay_heartbeat(window: WebviewWindow, config: State<'_, AssistantConfig>) -> Result<(), String> {
    if let Ok(mut g) = config.last_heartbeat.lock() {
        g.insert(window.label().to_string(), Instant::now());
    }
    Ok(())
}

/// 推送战斗状态镜像到浮窗（7A-7 双通道统一：emit 载荷；窗口显隐交浮窗前端收敛）。
#[tauri::command]
pub async fn overlay_push_battle_state(app: AppHandle, json: String) -> Result<(), String> {
    deliver(&app, EV_BATTLE_STATE, serde_json::json!({ "json": json }));
    Ok(())
}

/// 点球即时应答链（2026-09-16 缺陷修复，对齐 Android `FloatingBallService.onBallClick()`）。
///
/// Android 点球 = 立即 `captureScreen()` → `recognizeFromScreenshot(bitmap)`，首发识别页
/// **当帧**出现；Windows 此前只广播启停事件，首发面板必须等自动轮询自己凑够
/// SceneVoter 3 票（哨兵档 200ms/轮，且静态画面会被 dHash 跳帧整链跳过 ⇒ 可能永不凑齐），
/// 用户观感即「点球后没有像 Android 那样出现首发识别页面」。
/// 此处按 Android 语义补一次「立即截图 + 立即识别」：走与热键同源的截图管道广播
/// `EV_CAPTURE`，浮窗侧 `assistantLineupFlow` 收帧即推 loading 面板并直接识别
/// （该链不经 SceneVoter / dHash 门禁，故首帧即出结果）。
pub(crate) fn trigger_ball_instant_capture(app: &AppHandle) {
    log::info!(
        target: "loy::assistant",
        "[ball] 点球启动：广播启停 + 立即截图识别（补首发即时链）"
    );
    let app_capture = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || handle_hotkey_capture(&app_capture));
}

/// 手动刷新场上技能识别（V49，用户 2026-09-27：预估随换人自动识别不准时需要手动修正入口）。
///
/// V50（2026-09-28 实机反馈修正）：复用热键全链会把整个面板都刷掉。改为带
/// `purpose=skills_refresh` 的截图广播 → 前端走**技能取样专用管线**（只识别技能区 +
/// 回写我方出战技能 + brief note 反馈，不推/不换任何面板、不动会话状态）。
#[tauri::command]
pub async fn overlay_refresh_skills(app: AppHandle) -> Result<(), String> {
    log::info!(
        target: "loy::assistant",
        "[skills-refresh] 手动刷新：立即截图（purpose=skills_refresh）→ 技能区识别（不动面板/会话）"
    );
    let app_capture = app.clone();
    let _ = tauri::async_runtime::spawn_blocking(move || {
        handle_hotkey_capture_with_purpose(&app_capture, Some("skills_refresh"))
    });
    Ok(())
}

/// 目标游戏窗口的物理屏幕矩形 `(x, y, w, h)`（ADR-223 B：HUD 跟随游戏窗口）。
///
/// 复用既有 xcap 窗口枚举与同一匹配口径（app 名 / 标题 / exe 名，见 `game_client_running`）；
/// 未找到或最小化（宽或高 < 100）返回 None —— 不猜、不返回假矩形。
#[cfg(windows)]
pub(crate) fn target_window_rect(app: &AppHandle) -> Option<(i32, i32, u32, u32)> {
    let needle = app
        .try_state::<AssistantConfig>()
        .map(|c| c.target_process())
        .unwrap_or_else(|| DEFAULT_TARGET_PROCESS.to_string())
        .trim()
        .to_lowercase();
    if needle.is_empty() {
        return None;
    }
    let _guard = crate::XCAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let windows = xcap::Window::all().ok()?;
    for w in windows {
        let matched = w
            .app_name()
            .map(|a| a.to_lowercase().contains(&needle))
            .unwrap_or(false)
            || w.title()
                .map(|t| t.to_lowercase().contains(&needle))
                .unwrap_or(false)
            || w.pid()
                .ok()
                .and_then(crate::process_exe_name)
                .map(|e| e.contains(&needle))
                .unwrap_or(false);
        if !matched {
            continue;
        }
        let (x, y) = (w.x().ok()?, w.y().ok()?);
        let (wd, ht) = (w.width().ok()?, w.height().ok()?);
        if wd < 100 || ht < 100 {
            continue;
        }
        return Some((x, y, wd, ht));
    }
    None
}

#[cfg(not(windows))]
pub(crate) fn target_window_rect(_app: &AppHandle) -> Option<(i32, i32, u32, u32)> {
    None
}

/// ADR-223 D1 **二次修订**（2026-10-30 真机后用户拍板）：HUD 回到**全屏透明分散叠层**，
/// 本常量窗口降级为「敌方技能池」独立可交互小窗（`overlay.html?panel=skillpool`）。
///
/// 沿革：10-30 上午曾把整个 HUD 改成这一扇不透明卡片窗，因为当时认为全屏透明层
/// 「零像素」不可修。真机后确认两件事：①一个不透明窗口在物理上只能是一个矩形，
/// 无法像同类工具那样把信息分散贴到游戏 UI 上；②零像素根因是 WebView2 profile 坏态，
/// 且发现 `build_overlay_window` 里独立 profile 被共享 profile 覆盖（修复后才真正隔离）。
/// ⇒ 透明叠层恢复为 HUD 主形态；本窗只保留「要滚动/可交互」的技能池。
pub const HUD_LABEL: &str = "hud";
/// 卡片 HUD 小窗默认尺寸（1.0.25 既有形态；新 UI 未开放时的用户可见档）。
const HUD_W: f64 = 384.0;
const HUD_H: f64 = 600.0;
/// 技能池小窗默认尺寸（新 UI 组成，仅 `loy_hud_native_preview` 开放时使用）。
const SKILLPOOL_W: f64 = 264.0;
const SKILLPOOL_H: f64 = 460.0;
/// 技能池窗相对游戏窗口锚点的边距。
const HUD_MARGIN: i32 = 8;

/// 显示（首次则创建）**敌方技能池**独立小窗，并按标定锚点贴到敌方血条右侧。
#[tauri::command]
pub async fn hud_window_show(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(HUD_LABEL) {
        position_hud_window(&app, &w);
        show_overlay_window(&w);
        nudge_present(&w);
        return Ok(());
    }
    let w = WebviewWindowBuilder::new(
        &app,
        HUD_LABEL,
        WebviewUrl::App("overlay.html?panel=hud".into()),
    )
    .title("战场 HUD")
    .inner_size(HUD_W, HUD_H)
    .min_inner_size(300.0, 360.0)
    .decorations(false)
    // 不透明小卡（技能池需要可读背景与滚动；全屏叠层只承载只读信息块）
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(true)
    .resizable(true)
    .focused(false)
    .visible(false)
    // 独立 WebView2 profile：默认 profile 在开发期被反复强杀后可能损坏/锁死，
    // 表现为 webview 能跑到 JS（日志正常）但整窗不呈现像素。每窗一个目录。
    .data_directory(crate::storage::data_dir().join("hud_webview"))
    .build()
    .map_err(|e| format!("创建 HUD 小窗失败: {e}"))?;
    // **NC 守卫必须在建窗的 GUI 线程安装**：`SetWindowSubclass` 线程亲和，在 async
    // 命令线程直接调用必失败（真机日志「非客户区守卫安装失败 hud」= 白框根因）。
    // 转交主线程执行；硬化同样放主线程，避免跨线程写窗口样式位。
    {
        let w_main = w.clone();
        let _ = app.run_on_main_thread(move || {
            install_nc_guard(HUD_LABEL, &w_main);
            harden_window_frame_forced(HUD_LABEL, &w_main);
        });
    }
    // 逻辑像素显式定尺寸（`inner_size` 在某些 DPI 组合下会按物理像素解释，实测出 300x552）
    let _ = w.set_size(tauri::Size::Logical(tauri::LogicalSize::new(HUD_W, HUD_H)));
    position_hud_window(&app, &w);
    show_overlay_window(&w);
    nudge_present(&w);
    log::info!(
        target: "loy::assistant",
        "[overlay] HUD 卡片小窗已创建（不透明 {}x{}）",
        HUD_W,
        HUD_H
    );
    Ok(())
}

/// PVE 野怪卡独立窗口标签（与 HUD 同款：**不透明**小窗，独立 WebView profile）。
///
/// 为什么不用透明 overlay（ADR-291 §十）：实机确认透明 overlay 的 webview 在本机会出现
/// 「JS 跑到、尺寸按内容算、但整窗不呈现像素」，而 HUD/技能池这类不透明小窗一直正常。
/// PVE 卡内容简单，用同款窗口即可获得「常驻 + 可拖 + 能画」。
pub const WILDCARD_LABEL: &str = "wildcard";
const WILDCARD_W: f64 = 384.0;
const WILDCARD_H: f64 = 460.0;
/// 高度下界（标题条 + 一个折叠行 / 当前卡）；上限仍是 [`WILDCARD_H`] = 旧固定高。
const WILDCARD_H_MIN: f64 = 120.0;

/// 显示（或创建）PVE 野怪卡小窗。
#[tauri::command]
pub async fn wildcard_window_show(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(WILDCARD_LABEL) {
        show_overlay_window(&w);
        nudge_present(&w);
        return Ok(());
    }
    let w = WebviewWindowBuilder::new(
        &app,
        WILDCARD_LABEL,
        WebviewUrl::App("overlay.html?panel=wildcard".into()),
    )
    .title("PVE 野怪卡")
    .inner_size(WILDCARD_W, WILDCARD_H)
    .decorations(false)
    .always_on_top(true)
    .skip_taskbar(true)
    .shadow(true)
    // 固定尺寸（用户 2026-11-07 口径：呈现形态就是两块固定区，不需要调整大小；
    // 去掉 resizable 同时消除顶部/边缘的缩放热区——之前「只能拖顶部调整大小」的
    // 缩放边框干扰也一并消失，拖动把手成为唯一交互）。
    .resizable(false)
    .focused(false)
    .visible(false)
    .data_directory(crate::storage::data_dir().join("wildcard_webview"))
    .build()
    .map_err(|e| format!("创建 PVE 野怪卡小窗失败: {e}"))?;
    {
        let w_main = w.clone();
        let _ = app.run_on_main_thread(move || {
            install_nc_guard(WILDCARD_LABEL, &w_main);
            harden_window_frame_forced(WILDCARD_LABEL, &w_main);
        });
    }
    // 默认落在主屏右上（不遮挡游戏中央）；用户可拖标题行移动。
    if let Ok(Some(monitor)) = w.current_monitor() {
        let size = w.outer_size().unwrap_or(tauri::PhysicalSize::new(WILDCARD_W as u32, WILDCARD_H as u32));
        let pos = monitor.position();
        let msize = monitor.size();
        let x = pos.x + msize.width as i32 - size.width as i32 - 24;
        let y = pos.y + 80;
        let _ = w.set_position(tauri::PhysicalPosition::new(x, y));
    }
    show_overlay_window(&w);
    nudge_present(&w);
    log::info!(target: "loy::assistant", "[overlay] PVE 野怪卡小窗已创建（不透明 {WILDCARD_W}x{WILDCARD_H}）");
    Ok(())
}

/// PVE 卡窗口高度随内容（ADR-291 §十二，2026-11-10「上一只默认折叠」配套）。
///
/// 为什么必须成对：窗口是 `resizable(false)` 的 384×460，只把内容折叠起来不缩窗 ⇒
/// 折叠只是留白，屏幕占用一点没少。前端用 ResizeObserver 量内容区自然高
/// （`scrollHeight`，被裁切时仍是自然高）→ 本命令**只改高度**：宽 / 位置 / 层级不动，
/// 内容顶对齐。
///
/// 钳制 [`WILDCARD_H_MIN`, `WILDCARD_H`]：上限 = 旧固定高，展开时与老形态等大；
/// 超出部分由前端内容区 `overflowY: auto` 滚动。非有限值 / ≤0 直接忽略
/// （防布局抖动时写入 0 高把窗口收成一条）。
#[tauri::command]
pub async fn wildcard_resize_height(app: AppHandle, height: f64) -> Result<(), String> {
    let w = app
        .get_webview_window(WILDCARD_LABEL)
        .ok_or_else(|| "PVE 野怪卡小窗不存在".to_string())?;
    if !height.is_finite() || height <= 0.0 {
        return Ok(());
    }
    let clamped = height.clamp(WILDCARD_H_MIN, WILDCARD_H);
    w.set_size(tauri::LogicalSize::new(WILDCARD_W, clamped))
        .map_err(|e| format!("调整 PVE 野怪卡高度失败: {e}"))?;
    // set_size 经 tao apply_diff 可能重写样式位（CAPTION 复现），与 hide/穿透同口径兜底硬化。
    harden_window_frame_forced(WILDCARD_LABEL, &w);
    Ok(())
}

/// 隐藏 PVE 野怪卡小窗（开关关闭时）。
#[tauri::command]
pub async fn wildcard_window_hide(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(WILDCARD_LABEL) {
        let _ = w.hide();
    }
    Ok(())
}

/// 隐藏技能池小窗（切回完整面板 / 退出 HUD 档）。
#[tauri::command]
pub async fn hud_window_hide(app: AppHandle) -> Result<(), String> {
    if let Some(w) = app.get_webview_window(HUD_LABEL) {
        let _ = w.hide();
    }
    Ok(())
}

/// 战斗 HUD 锚点（**编译期内嵌** `assets/config/calibration_geometry.json` 的 `anchors_2_33.battle`）。
///
/// 为什么内嵌而非运行期读盘：该文件是「用户实测标定」的唯一真相源（L1-016），内嵌保证值与
/// 仓库一致、不依赖运行时资源布局；标定更新时重新编译即生效（与种子库热更不同——这是
/// 屏幕几何常量，不是可热更数据）。
const CALIBRATION_GEOMETRY: &str = include_str!("../../../assets/config/calibration_geometry.json");

/// 取 `(ally_cx, enemy_cx, cy)`（宽/高比例）。解析失败回落 2_33 桶的已知值并留痕。
fn battle_anchor_ratios() -> (f64, f64, f64) {
    let fallback = (0.08005_f64, 0.8057_f64, 0.0578_f64);
    let Ok(v) = serde_json::from_str::<serde_json::Value>(CALIBRATION_GEOMETRY) else {
        log::warn!(target: "loy::assistant", "[overlay] 标定文件解析失败，HUD 锚定回落内置值");
        return fallback;
    };
    let b = &v["anchors_2_33"]["battle"];
    (
        b["ally_cx"].as_f64().unwrap_or(fallback.0),
        b["enemy_cx"].as_f64().unwrap_or(fallback.1),
        b["cy"].as_f64().unwrap_or(fallback.2),
    )
}

/// 把 HUD 小窗放到游戏窗口**敌方血条右侧**（按标定锚点换算；未找到游戏窗口时保持原位，不猜）。

fn position_hud_window(app: &AppHandle, w: &WebviewWindow) {
    let Some((gx, gy, gw, gh)) = target_window_rect(app) else {
        return;
    };
    let scale = w.scale_factor().unwrap_or(1.0);
    // 尺寸取**窗口实际值**（不再用编译期常量）：同一函数同时服务技能池窗，
    // 两窗尺寸不同，用常量会把定位算错。
    let (ww, hh) = w
        .outer_size()
        .map(|s| (s.width as i32, s.height as i32))
        .unwrap_or(((SKILLPOOL_W * scale) as i32, (SKILLPOOL_H * scale) as i32));
    let (_ally_cx, enemy_cx, cy) = battle_anchor_ratios();
    // 敌方血条锚点（游戏客户区比例 → 物理像素）：HUD 贴在它**右侧**并略下移，
    // 避开游戏自身的敌方 HP 条与右侧技能按钮；放不下时回落到窗口右缘内缩。
    let enemy_x = gx + (gw as f64 * enemy_cx) as i32;
    let anchor_y = gy + (gh as f64 * cy) as i32;
    let x = (enemy_x + HUD_MARGIN).min(gx + gw as i32 - ww - HUD_MARGIN).max(gx + HUD_MARGIN);
    let y = (anchor_y + HUD_MARGIN).min(gy + gh as i32 - hh).max(gy + HUD_MARGIN);
    let _ = w.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(x, y)));
}

/// ADR-223 B：HUD 档「跟随游戏窗口」开关（浮窗位置/尺寸对齐目标游戏窗口）。
///
/// 为什么在 Rust：位置跟随需要每帧级的窗口矩形采样（xcap），放前端会拉满 IPC 且抖动；
/// 这里一个 400ms 轮询线程即可，且变化时才调用 `set_position/set_size`（幂等，不抖窗）。
#[tauri::command]
pub async fn overlay_follow_target(app: AppHandle, enabled: bool) -> Result<(), String> {
    use std::sync::atomic::{AtomicBool, Ordering};
    static FOLLOW: AtomicBool = AtomicBool::new(false);
    static STARTED: AtomicBool = AtomicBool::new(false);
    FOLLOW.store(enabled, Ordering::Relaxed);
    // 全屏锁定开关（ADR-223 D1 二次修订）：开启期间窗口几何由下方轮询线程独占，
    // 自动量高/拖拽判定让位；关闭即恢复内容量高档。
    {
        let mut st = SIZE_ARBITER.lock().unwrap();
        st.locked = enabled;
        if enabled {
            st.auto = false;
        } else {
            st.auto = true;
            st.last_auto = None;
        }
    }
    if !enabled {
        log::info!(target: "loy::assistant", "[overlay] HUD 跟随游戏窗口：关闭");
        return Ok(());
    }
    if STARTED.swap(true, Ordering::SeqCst) {
        log::info!(target: "loy::assistant", "[overlay] HUD 跟随游戏窗口：开启（线程已在跑）");
        return Ok(());
    }
    log::info!(target: "loy::assistant", "[overlay] HUD 跟随游戏窗口：开启");
    std::thread::spawn(move || {
        let mut last: Option<(i32, i32, u32, u32)> = None;
        loop {
            std::thread::sleep(std::time::Duration::from_millis(400));
            if !FOLLOW.load(Ordering::Relaxed) {
                last = None;
                continue;
            }
            let Some(rect) = target_window_rect(&app) else { continue };
            if last == Some(rect) {
                continue;
            }
            last = Some(rect);
            if let Some(w) = app.get_webview_window(OVERLAY_LABEL) {
                let _ = w.set_position(tauri::Position::Physical(tauri::PhysicalPosition::new(
                    rect.0, rect.1,
                )));
                let _ = w.set_size(tauri::Size::Physical(tauri::PhysicalSize::new(rect.2, rect.3)));
                log::info!(
                    target: "loy::assistant",
                    "[overlay] HUD 跟随游戏窗口：对齐 ({},{}) {}x{}",
                    rect.0, rect.1, rect.2, rect.3
                );
            }
        }
    });
    Ok(())
}

/// 目标游戏客户端是否「可以开局」（点球前门禁，2026-09-21 用户口径）。
///
/// 口径：`Running` ⇒ 放行；`NotRunning` ⇒ 拒绝并提示「请先启动游戏」；`Unknown`（窗口枚举失败等）
/// ⇒ **放行**——检测不出来不等于没开（W-8 诚实未知原则），让后续截图链按自己的错误路径报错，
/// 避免把「检测不可用」误判成「游戏没开」而挡住正常使用。
#[cfg(windows)]
pub(crate) fn target_client_available(app: &AppHandle) -> bool {
    let target = app
        .try_state::<AssistantConfig>()
        .map(|c| c.target_process())
        .unwrap_or_else(|| DEFAULT_TARGET_PROCESS.to_string());
    !matches!(
        crate::assistant_protocol_capture::game_client_running(&target),
        crate::assistant_protocol_capture::ClientRunState::NotRunning
    )
}

#[cfg(not(windows))]
pub(crate) fn target_client_available(_app: &AppHandle) -> bool {
    true
}

/// 悬浮球 → 请求启停自动记录 / 结束确认（复用热键同一条 `EV_AUTO_TOGGLE` 通道，前端 assistantAutoPoller 消费）。
///
/// 与 Android 悬浮球 `onBallClick()` 同语义（单击 = 开一局 / 对局中再点 = 结束确认）：
/// - `action = "start"`：球单击「开一局」（球窗本地态判定「未运行」时）——**显式意图，非盲切**。
///   球窗运行态由 `EV_AUTO_STATE` 广播下发，可能与主窗真态脱节（广播丢失 / 球窗看门狗热重启后
///   `query` 未回推）；旧口径下此处发 `toggle`，主窗见 `running=true` 即转入停止路径 ⇒
///   `stopAssistantAutoLoop` → `session.inBattle` 时 `settleBattle('draw')` ⇒ 用户实测
///   「对局到一半悬浮球自动退出了对局，明明对局还没结束」（2026-09-18；日志 2026-09-16
///   23:01 / 23:03 两次现网复现）。故改为下发显式 intent，由主窗幂等处理（已在运行则忽略）。
/// - `action = "toggle"`（缺省）：启停切换。仅全局热键使用（热键无本地态，不存在脱节）。
/// - `action = "stop"`：仅停止。供「结束对局」确认按钮使用，避免循环已自动收尾时被 toggle 误启动。
/// - `action = "end-confirm"`：请求浮窗弹「结束对局？」确认（对齐 `showEndBattleConfirm`；
///   球窗仅 48×48 容不下弹窗，故交由浮窗渲染）。
/// - `action = "query"`：球窗挂载 / 看门狗热重启后索取当前运行态（广播 `EV_AUTO_QUERY`，
///   主窗监听到即回推 `EV_AUTO_STATE`），防球色与实际循环态脱节。
///
/// 球窗与主窗 JS 上下文不共享，故必须经 Rust 事件中转（同 `overlay_reopen_battle` 形态）。
#[tauri::command]
pub async fn overlay_auto_loop(app: AppHandle, action: Option<String>) -> Result<(), String> {
    match action.as_deref() {
        Some("stop") => {
            deliver(&app, EV_AUTO_TOGGLE, serde_json::json!({ "stop_only": true }));
        }
        Some("end-confirm") => {
            deliver(&app, EV_END_CONFIRM, ());
        }
        Some("query") => {
            deliver(&app, EV_AUTO_QUERY, ());
        }
        Some("start") => {
            // 前置门禁（2026-09-21 用户口径）：游戏客户端没开就别「开一局」——只提示用户先开游戏，
            // 不发启停、不做即时截图（否则用户看到的是一次注定失败的识别 + 一串截图错误）。
            if !target_client_available(&app) {
                log::info!(
                    target: "loy::assistant",
                    "[ball] 点球被拒：未检测到游戏客户端窗口（只提示，不开局、不识别）"
                );
                deliver(&app, EV_TARGET_MISSING, serde_json::json!({}));
                return Ok(());
            }
            deliver(&app, EV_AUTO_TOGGLE, serde_json::json!({ "intent": "start" }));
            trigger_ball_instant_capture(&app);
        }
        _ => {
            deliver(&app, EV_AUTO_TOGGLE, serde_json::json!({ "stop_only": false }));
            trigger_ball_instant_capture(&app);
        }
    }
    Ok(())
}

/// 前端悬浮助手诊断埋点 → 落盘日志（2026-09-16 用户裁定「新增 tauri-plugin-log 落盘」）。
///
/// 背景：球窗 / 浮窗 / 主窗三个 webview 的 `console.*` 只在各自 DevTools 可见，关窗即丢，
/// 「点球无首发面板 / 卡顿」类问题事后无法追溯。前端经本命令把关键节点（点球、首轮截图、
/// 场景判定、首发面板推送）写入 Rust 日志，与 xcap / OCR 的后端日志同档落盘：
/// Windows `%LOCALAPPDATA%\com.loyshowdown.desktop\logs\assistant.log`。
#[tauri::command]
pub async fn assistant_diag_log(
    scope: String,
    message: String,
    level: Option<String>,
) -> Result<(), String> {
    // ADR-433 D5：前端故障态可按级别落盘（此前全链 INFO，「真故障」无法按级别筛）。
    if level.as_deref() == Some("warn") {
        log::warn!(target: "loy::assistant", "[{scope}] {message}");
    } else {
        log::info!(target: "loy::assistant", "[{scope}] {message}");
    }
    Ok(())
}

// ── ADR-449 D4：WebView 就绪自检（白屏可观测化） ──

/// 主窗是否上报过「前端已执行」（前端入口挂载时调 `assistant_webview_ready`）。
static WEBVIEW_READY_MAIN: AtomicBool = AtomicBool::new(false);
/// 浮窗是否上报过「前端已执行」。
static WEBVIEW_READY_OVERLAY: AtomicBool = AtomicBool::new(false);

/// 前端入口就绪上报（只写状态与 trace，不承载业务）。
///
/// 为什么需要：WebView 导航失败时停在 `about:blank`，Rust 侧没有直接读 URL 的稳定 API
/// （Tauri 抽象不暴露 ICoreWebView2::get_Source）；前端能执行 ⇒ 一定不是 blank。
/// 15s 自检据此判定白屏并留痕 + reload 一次（ADR-449 D4）。
#[tauri::command]
pub async fn assistant_webview_ready(label: String) {
    match label.as_str() {
        "main" => WEBVIEW_READY_MAIN.store(true, Ordering::SeqCst),
        "overlay" => WEBVIEW_READY_OVERLAY.store(true, Ordering::SeqCst),
        _ => {}
    }
    crate::exit_trace::trace_kv("webview_ready", &[("label", label.clone())]);
    log::info!(target: "loy::assistant", "[webview-audit] 前端就绪：label={label}");
}

/// ADR-449 D2：前端触发的退出入口（应用内更新安装）arm 退出守护。
///
/// 背景：`update.downloadAndInstall` 在 Windows 上「拉起安装器后进程退出」，退出发生在
/// updater 插件内部，不经过 tray/close_behavior 入口；采集卡内核时同样会僵尸。
/// 前端在调用安装前先 invoke 本命令（只 arm，不改 updater 行为）。
#[tauri::command]
pub async fn assistant_arm_exit_guard(source: String) {
    crate::exit_guard::arm(if source.trim().is_empty() { "frontend" } else { source.trim() });
}

/// 启动 15s 自检：未上报就绪的窗口 ⇒ trace + WARN + 触发一次 `location.reload()`。
///
/// 边界：只做一次（不循环重载，避免坏包反复刷）；只 reload 不退出（用户仍可看日志）。
pub fn spawn_webview_readiness_audit(app: tauri::AppHandle) {
    std::thread::spawn(move || {
        std::thread::sleep(std::time::Duration::from_secs(15));
        let checks = [
            ("main", WEBVIEW_READY_MAIN.load(Ordering::SeqCst)),
            ("overlay", WEBVIEW_READY_OVERLAY.load(Ordering::SeqCst)),
        ];
        for (label, ready) in checks {
            crate::exit_trace::trace_kv(
                "webview_audit",
                &[("label", label.to_string()), ("ready", ready.to_string())],
            );
            if ready {
                continue;
            }
            log::warn!(
                target: "loy::assistant",
                "[webview-audit] label={label} 15s 未上报就绪 ⇒ 疑似 about:blank/白屏，触发一次 reload（ADR-449 D4）"
            );
            if let Some(w) = app.get_webview_window(label) {
                let _ = w.eval("location.reload()");
            }
        }
    });
}

/// 2026-10-18 用户口径：浮窗「🐞报错」快照 → 独立文件。
///
/// 背景：用户看到「应该显示却没显示」时需要把**当下这点**的面板显示态 + 回合动作 +
/// 推算/状态栏 + 主窗协议真值/引擎快照整体留档（日志行过大且混在其他行里难取）。
/// 落 `%TEMP%\loy_showdown_reports\issue_<epoch-ms>.json`，返回路径供前端提示。
#[tauri::command]
pub async fn assistant_report_issue(payload_json: String) -> Result<String, String> {
    use std::time::{SystemTime, UNIX_EPOCH};
    let dir = crate::storage::temp_dir().join("loy_showdown_reports");
    std::fs::create_dir_all(&dir).map_err(|e| format!("mkdir {}: {e}", dir.display()))?;
    let ts = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let path = dir.join(format!("issue_{ts}.json"));
    std::fs::write(&path, payload_json).map_err(|e| format!("write {}: {e}", path.display()))?;
    Ok(path.to_string_lossy().to_string())
}

/// 主窗广播自动循环运行态（载荷 `{ json }` = AssistantAutoLoopState）。
///
/// 经 Rust `app.emit` fan-out 覆盖全部窗口（main / overlay / assistant_ball），
/// 与 `overlay_push_battle_state` 同形态；球窗为独立 webview 不共享 JS 上下文，故不走前端 emit。
#[tauri::command]
pub async fn overlay_auto_state(app: AppHandle, json: String) -> Result<(), String> {
    deliver(&app, EV_AUTO_STATE, serde_json::json!({ "json": json }));
    Ok(())
}

/// 点击悬浮球 → 复显浮窗战斗卡（球为常驻，此处不再收球）。
///
/// 除窗口操作外广播 `loy:overlay:reopen`：浮窗前端收到后置「用户强制复显」标记，
/// 越过前台门禁渲染战斗卡（用户点球即明确意图，即使游戏此刻不在前台）。
#[tauri::command]
pub async fn overlay_reopen_battle(app: AppHandle) -> Result<(), String> {
    deliver(&app, EV_OVERLAY_REOPEN, ());
    Ok(())
}

/// 显示悬浮球（幂等；引导页第 3 步「显示悬浮球」调用）。
///
/// 球窗在应用启动时已由 `create_ball_at_setup` 常驻建立，本命令作两级兜底：
/// ①**位置自愈**（[`heal_ball_position`]）——球被误拖出屏外 / 显示器变更后坐标失效时复位到设计位；
/// ②重申置顶（防被其他置顶窗盖住）+ show。窗口未创建时返回错误（不应发生，
/// 且不在此处重建——建窗须在 setup 主线程，避免与浮窗同类的跨线程死锁）。
#[tauri::command]
pub async fn overlay_show_ball(app: AppHandle) -> Result<(), String> {
    // 2026-09-21：球窗已改为 Win32 分层自绘（见 `assistant_ball`），此处只做「显示 + 位置自愈」
    // 两级兜底；WebView2 球窗形态下线（其合成白底是用户连续三轮报告的「没清干净的框」）。
    let _ = &app;
    #[cfg(windows)]
    {
        crate::assistant_ball::heal_position();
        crate::assistant_ball::show();
    }
    Ok(())
}

/// 看门狗静默阈值：心跳（5s 一次，经 IPC 上报）超过该时长未刷新才判「卡死」。
///
/// 2026-09-18 由 15s 放宽到 30s：心跳 `invoke` 与其它命令共用主线程派发通道，主线程被
/// 截图（WGC 单张 1.5–3.5s）/ OCR 占用时心跳**必然**迟到，属正常排队而非卡死。
const WATCHDOG_STALE: Duration = Duration::from_secs(30);
/// 同一窗口两次热重启的最小间隔；冷却期内的静默只记日志、不下发 reload。
const WATCHDOG_RELOAD_COOLDOWN: Duration = Duration::from_secs(60);
/// 冷却期外累计热重启上限，达到即停止自动重启并升级告警（F9 错误上限，禁止错误自旋）。
const WATCHDOG_MAX_RELOADS: u32 = 3;
/// 计数衰减：距上次重启已稳定超过该时长 → 视为历史卡死已自愈，重启计数清零。
const WATCHDOG_DECAY: Duration = Duration::from_secs(300);

/// 启动浮窗看门狗线程（幂等）：曾心跳过 + 当前可见 + 静默 > [`WATCHDOG_STALE`] → eval 热重启该 webview。
///
/// 对齐 Flutter battle_overlay_channel.dart「每 5s 心跳，原生看门狗超时热重启引擎」，并叠加
/// 冷却 / 上限退避。不可见窗口定时器被 WebView2 节流属正常静默，用 `is_visible` 守卫防误杀；
/// 重启前先清心跳记录，配合 [`WATCHDOG_RELOAD_COOLDOWN`] 防同一卡死窗口被循环 reload。
///
/// 2026-09-18 用户实跑反馈「应用无响应」→ 日志取证结论：原实现「静默 15s 即 reload」既无冷却
/// 也无上限，会与心跳排队互相激发成 **reload 风暴**（日志实证 2026-09-17 21:57–22:00 本地，
/// `[overlay] 浮窗根挂载` 每 2–6s 成对重复十余轮）。风暴自持机制：
/// 主线程被截图 / OCR 占用 → `overlay_heartbeat` 在 IPC 上排队 → 心跳延迟自然超阈值 →
/// 看门狗误判卡死 → `eval("location.reload()")` 同样排队 → 主线程一恢复就把这条**迟到的**
/// reload 执行掉 → webview 重建、前端重新挂载（`OverlayRoot` 挂载即补一次心跳 + `startAssistantLineupFlow`）→
/// 重建后的首帧往往又撞上繁忙主线程 → 再次误判 → 再 reload。原「reload 前先清心跳」的防护
/// 被「前端挂载即上报」当场抵消，故必须引入冷却与上限。
pub fn start_overlay_watchdog(app: AppHandle) {
    static STARTED: AtomicBool = AtomicBool::new(false);
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    // 单窗口的重启节流状态（仅看门狗线程持有，不污染 AssistantConfig）。
    struct Recovery {
        last_reload: Option<Instant>,
        reloads: u32,
    }
    std::thread::spawn(move || {
        let mut recovery: HashMap<String, Recovery> = HashMap::new();
        loop {
            std::thread::sleep(Duration::from_secs(5));
            let config = match app.try_state::<AssistantConfig>() {
                Some(c) => c,
                None => continue,
            };
            let stale: Vec<String> = match config.last_heartbeat.lock() {
                Ok(g) => g
                    .iter()
                    .filter(|(_, t)| t.elapsed() > WATCHDOG_STALE)
                    .map(|(label, _)| label.clone())
                    .collect(),
                Err(_) => continue,
            };
            for label in stale {
                // 先清心跳：防同一卡死窗口在下一轮巡检被重复判定（真正的防循环靠下方冷却）。
                if let Ok(mut g) = config.last_heartbeat.lock() {
                    g.remove(&label);
                }
                let rec = recovery.entry(label.clone()).or_insert(Recovery {
                    last_reload: None,
                    reloads: 0,
                });
                if let Some(t) = rec.last_reload {
                    let since = t.elapsed();
                    if since > WATCHDOG_DECAY {
                        rec.reloads = 0; // 已长期稳定，历史计数不再作为上限依据
                    }
                    if since < WATCHDOG_RELOAD_COOLDOWN {
                        log::warn!(
                            target: "loy::assistant",
                            "[overlay] 看门狗：{label} 静默超 {}s，但距上次热重启仅 {:.0}s（冷却 {}s），本轮不重启",
                            WATCHDOG_STALE.as_secs(),
                            since.as_secs_f32(),
                            WATCHDOG_RELOAD_COOLDOWN.as_secs()
                        );
                        continue;
                    }
                }
                if rec.reloads >= WATCHDOG_MAX_RELOADS {
                    log::error!(
                        target: "loy::assistant",
                        "[overlay] 看门狗：{label} 累计热重启 {} 次后仍静默，停止自动重启（需人工排查该 webview）",
                        rec.reloads
                    );
                    continue;
                }
                if let Some(w) = app.get_webview_window(&label) {
                    if matches!(w.is_visible(), Ok(true)) {
                        match w.eval("location.reload()") {
                            Ok(()) => {
                                rec.reloads += 1;
                                rec.last_reload = Some(Instant::now());
                                log::warn!(
                                    target: "loy::assistant",
                                    "[overlay] 看门狗：{label} 静默超 {}s，热重启（第 {} / {} 次）",
                                    WATCHDOG_STALE.as_secs(),
                                    rec.reloads,
                                    WATCHDOG_MAX_RELOADS
                                );
                            }
                            Err(e) => log::error!(
                                target: "loy::assistant",
                                "[overlay] 看门狗：{label} 热重启下发失败：{e}"
                            ),
                        }
                    }
                }
            }
        }
    });
}

/// 启动前台检测线程（幂等，W38 7A-6 切屏隐藏）：每 2s 轮询焦点窗口归属，
/// 「目标游戏进程 或 本应用进程」持有焦点 → active=true，否则 false；仅变化时广播。
///
/// 浮窗前端监听 `loy:assistant:foreground` 做窗口显隐（本地对局的「游戏」就是本应用，
/// 故本应用前台亦算活跃，不误隐浮窗）。
pub fn start_foreground_detector(app: AppHandle) {
    static STARTED: AtomicBool = AtomicBool::new(false);
    if STARTED.swap(true, Ordering::SeqCst) {
        return;
    }
    std::thread::spawn(move || {
        let mut last: Option<(bool, bool)> = None;
        loop {
            std::thread::sleep(Duration::from_secs(2));
            let target = app
                .try_state::<AssistantConfig>()
                .map(|c| c.target_process())
                .unwrap_or_else(|| DEFAULT_TARGET_PROCESS.to_string());
            let (game_active, own_active) = foreground_state(&target);
            let active = game_active || own_active;
            if Some((active, game_active)) != last {
                last = Some((active, game_active));
                // 实机可观测（2026-09-21）：前台态是「战斗卡是否显示」的唯一门禁
                // （`OverlayRoot.battleCardVisible` 的 `fgActive !== false`），此前无留痕 ⇒
                // 「整局不弹浮窗」无法与「推送链断裂」区分，故与识别链同源落盘。
                // 2026-11-20：`gameActive` 与 `active` 分开——前者只认游戏窗口，供「协议静默
                // 自动收尾」门禁（用户在本应用打字 ≠ 游戏在前台）。
                log::info!(
                    target: "loy::assistant",
                    "[overlay] 前台检测 active={active} gameActive={game_active}（目标={target}）"
                );
                deliver(
                    &app,
                    EV_FOREGROUND,
                    serde_json::json!({ "active": active, "gameActive": game_active }),
                );
            }
        }
    });
}

/// 焦点窗口是否命中目标游戏或本应用（**三路匹配**，与 `capture_window_impl` 同源同序）。
///
/// **三路缺一不可**（2026-09-21 实机缺陷修正）：本作 `app_name()`（FileDescription）与窗口
/// 标题都返回中文显示名「洛克王国：世界」，**不含**默认目标进程名 `NRC-Win64-Shipping`
/// （`process_exe_name` 文档同款实测：仅比对 app_name + title 时按默认名永远匹配不到该窗口）。
/// 只看前两路 ⇒ 本函数恒 `false` ⇒ `EV_ASSISTANT_FOREGROUND` 恒 `active=false` ⇒ 浮窗
/// `OverlayRoot.battleCardVisible` 的 `fgActive !== false` 门禁把**战斗卡整局压掉**——实机现象
/// 即「首发面板会弹、进入对局后浮窗一直不出现」（首发面板无前台门禁，故不受影响）。
fn foreground_matches_target(target: &str) -> bool {
    let (game, own) = foreground_state(target);
    game || own
}

/// 2026-11-20（用户「游戏不在焦点在打字，对局被自动收尾」）：**只看游戏窗口**的焦点判定。
///
/// 为什么需要第二个函数：`foreground_matches_target` 把本应用也算 active（浮窗要跟本应用
/// 的本地对局/聊天显示），但「协议静默 5 分钟自动收尾」不能把「用户在本应用里打字」当成
/// 游戏还在前台。否则挂机/长文输入 5 分钟就被误判离局。本函数不匹配 own_l。
fn foreground_game_focused(target: &str) -> bool {
    foreground_state(target).0
}

/// 一次窗口枚举同时给出 `(游戏命中, 本应用命中)`——避免每 2s 轮询跑两遍 xcap。
fn foreground_state(target: &str) -> (bool, bool) {
    use xcap::Window;
    // 与截图链路真·同源串行化（2026-09-16 修正）：此前这里是**同名的函数内独立 static**，
    // 与 `capture_window_impl` 的锁互不相干，前台检测仍可与截图并发进 xcap。
    let _guard = crate::XCAP_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let target_l = target.trim().to_lowercase();
    let own_l = std::env::current_exe()
        .ok()
        .and_then(|p| p.file_stem().map(|s| s.to_string_lossy().to_lowercase()))
        .unwrap_or_default();
    // 双向 contains 容忍 exe / 进程名 / 显示名差异；空串不参与（防「空名命中一切」误判）
    let hit = |cand: &str, needle: &str| -> bool {
        if cand.is_empty() || needle.is_empty() {
            return false;
        }
        cand.contains(needle) || needle.contains(cand)
    };
    let windows = match Window::all() {
        Ok(w) => w,
        Err(_) => return (false, false),
    };
    let mut game = false;
    let mut own = false;
    // 任一焦点窗命中即算活跃（不因首个焦点窗是第三方而提前否决，防 cloaked 系统窗抢报 focused）
    for w in windows {
        if !w.is_focused().unwrap_or(false) {
            continue;
        }
        let app = w.app_name().unwrap_or_default().trim().to_lowercase();
        let title = w.title().unwrap_or_default().trim().to_lowercase();
        #[cfg(windows)]
        let exe = w
            .pid()
            .ok()
            .map(|pid| crate::process_exe_name(pid).unwrap_or_default())
            .unwrap_or_default();
        #[cfg(not(windows))]
        let exe = String::new();
        for cand in [app.as_str(), title.as_str(), exe.as_str()] {
            if hit(cand, &target_l) {
                game = true;
            }
            if hit(cand, &own_l) {
                own = true;
            }
        }
        if game && own {
            break;
        }
    }
    (game, own)
}

#[cfg(test)]
mod tests {
    use super::is_user_resize;
    use super::clamp_overlay_x;

    /// ★ 2026-11-26 实机：建窗 x 按默认宽 440 算（1706−440−8=1258），用户保存宽 780 ⇒
    /// 旧实现只 set_size ⇒ 右缘 1258+780=2038 越过 1706（面板右侧被裁）。钳制后左移。
    #[test]
    fn wide_overlay_is_pulled_back_on_screen() {
        assert!((clamp_overlay_x(0.0, 1706.0, 780.0, 8.0, 1258.0) - 918.0).abs() < 0.5);
    }

    /// 不溢出时不移动（尊重用户自己拖的位置）。
    #[test]
    fn overlay_x_kept_when_no_overflow() {
        assert!((clamp_overlay_x(0.0, 1706.0, 440.0, 8.0, 1258.0) - 1258.0).abs() < 0.5);
        // 用户主动拖到左边：保留。
        assert!((clamp_overlay_x(0.0, 1706.0, 440.0, 8.0, 100.0) - 100.0).abs() < 0.5);
    }

    /// 窗口比显示器还宽 / 位置为负：贴左缘（至少左上可见可拖）。
    #[test]
    fn overlay_x_clamped_to_left_edge() {
        assert!((clamp_overlay_x(0.0, 1706.0, 2000.0, 8.0, 500.0) - 0.0).abs() < 0.5);
        assert!((clamp_overlay_x(0.0, 1706.0, 780.0, 8.0, -40.0) - 0.0).abs() < 0.5);
    }

    /// 用户拖拽（尺寸超容差偏离我方 set_size 基准）须被识别。
    #[test]
    fn user_resize_detected_when_size_differs() {
        assert!(is_user_resize(Some((384.0, 600.0)), (384.0, 800.0), 1.5));
        assert!(is_user_resize(Some((384.0, 600.0)), (500.0, 600.0), 1.5));
        assert!(is_user_resize(Some((384.0, 600.0)), (300.0, 400.0), 1.5));
    }

    /// 我方 set_size 的 Resized（含换算取整误差）不得误判为用户拖拽。
    #[test]
    fn own_set_size_within_tolerance_not_user_resize() {
        assert!(!is_user_resize(Some((384.0, 600.0)), (384.0, 600.0), 1.5));
        assert!(!is_user_resize(Some((384.0, 600.0)), (384.2, 600.7), 1.5));
        assert!(!is_user_resize(Some((384.0, 600.0)), (383.0, 599.0), 1.5));
    }

    /// 无基准（建窗/首帧自身尺寸变化）不启用判定，防首拖前误停自动量高。
    #[test]
    fn no_baseline_never_flags_user_resize() {
        assert!(!is_user_resize(None, (999.0, 999.0), 1.5));
    }

    /// harden 样式剥离不得动 `WS_THICKFRAME`（= `WS_SIZEBOX`）：Tauri 无边框拖缩
    ///（`TAURI_DRAG_RESIZE_BORDERS` 子窗）按父窗该位判定可缩放，剥掉即整圈拖边失效
    ///（2026-10-13 实机探针定案；曾致浮窗/对账窗「拖边调大小」从未生效）。
    #[cfg(windows)]
    #[test]
    fn harden_keeps_ws_thickframe() {
        use windows::Win32::UI::WindowsAndMessaging::WS_THICKFRAME;
        assert_eq!(super::HARDEN_STRIP_STYLE_MASK & WS_THICKFRAME.0, 0);
    }

    /// 1s 对账的脏位判定须与 harden 的「剥离 + 补位」集合逐位一致：
    /// 硬化后的最小集判干净；CAPTION / ACCEPTFILES / 缺 TOOLWINDOW 判脏。
    ///
    /// 2026-10-28：`WS_CLIPSIBLINGS` / `WS_EX_WINDOWEDGE` **必须判干净**——系统在
    /// `SWP_FRAMECHANGED` 后会把它们补回（实机稳态 style `0x14040000` / ex `0x000801A8`），
    /// 旧实现把它们算作脏位 ⇒ 1s 对账每秒重绘空转。本测试即该回归的锁。
    #[cfg(windows)]
    #[test]
    fn style_bits_need_hardening_matches_harden_masks() {
        use windows::Win32::UI::WindowsAndMessaging::{
            WS_CAPTION, WS_CLIPSIBLINGS, WS_EX_ACCEPTFILES, WS_EX_APPWINDOW, WS_EX_TOOLWINDOW,
            WS_EX_WINDOWEDGE,
        };
        // 实机稳态（2026-10-28 探针实测）：VISIBLE|CLIPSIBLINGS|THICKFRAME
        // + LAYERED|WINDOWEDGE|TOOLWINDOW|TRANSPARENT|TOPMOST
        let clean_style = 0x1404_0000u32;
        let clean_ex = 0x0008_01A8u32;
        assert!(!super::style_bits_need_hardening(clean_style, clean_ex));
        // 系统补回的两位置必须视为中性（否则 1s 空转回归）
        assert_eq!(
            super::dirty_style_bits(clean_style | WS_CLIPSIBLINGS.0, clean_ex),
            (0, 0)
        );
        assert_eq!(
            super::dirty_style_bits(clean_style, clean_ex | WS_EX_WINDOWEDGE.0),
            (0, 0)
        );
        // 真脏位仍必须报出来
        assert!(super::style_bits_need_hardening(
            clean_style | WS_CAPTION.0,
            clean_ex
        ));
        assert!(super::style_bits_need_hardening(
            clean_style,
            clean_ex | WS_EX_ACCEPTFILES.0
        ));
        assert!(super::style_bits_need_hardening(
            clean_style,
            clean_ex | WS_EX_APPWINDOW.0
        ));
        assert!(super::style_bits_need_hardening(
            clean_style,
            clean_ex & !WS_EX_TOOLWINDOW.0
        ));
        // 脏位提取须给出具体位（1s 日志证据面）
        assert_eq!(
            super::dirty_style_bits(clean_style | WS_CAPTION.0, clean_ex),
            (WS_CAPTION.0, 0)
        );
    }
}