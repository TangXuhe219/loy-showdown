//! 视觉对账调试浮窗（ADR-098 · 2026-10-11）。
//!
//! 形态：第 4 个窗口 `loy-vision-debug`，与战斗浮窗 / 手动记录窗 / 主窗完全解耦
//! （用户拍板：独立浮窗，零侵入现有面板——mirror 与 OverlayRoot 不动）。
//!
//! 架构口径（ADR-095）：主窗 = 唯一生产者（`assistantVisionTrace.ts` 采集 + 对账 diff
//! 在主窗 bundle）；本窗 = 纯视图。数据通道照记录窗先例（命令轮询，非事件广播）：
//! 落盘命令在此维护进程级尾缓存，调试窗 `vision_debug_tail` 拉取——打开即有历史、
//! 断连自然补帧、零广播污染、不接看门狗（调试窗轮询自愈）。

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::Mutex;

use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

/// 视觉对账调试窗 label（capabilities/default.json windows 数组须含它，
/// 否则新窗 invoke 报 not allowed——manual-log 十局空白事件通道的血泪根因）。
pub const VISION_DEBUG_LABEL: &str = "loy-vision-debug";
/// 调试窗初始宽度（左侧停靠、与记录窗（340 @ x=8）错位：x = 8+340+8）。
const VISION_DEBUG_WIDTH: f64 = 480.0;
/// 尾缓存行数上限（帧 60 + 横幅 30 的环形留存远小于此；600 行对一整局逐帧行也够）。
const TAIL_CAP: usize = 600;
/// JSONL 落盘轮转阈值（超出改名 `.old`，防长期运行无限增长；对齐日志 KeepAll 精神）。
const TRACE_ROTATE_BYTES: u64 = 20 * 1024 * 1024;

/// 进程级尾缓存：主窗写入（`assistant_log_vision_trace`）→ 调试窗拉取（`vision_debug_tail`）。
/// 行内容 = 校验过的原始 JSON 字符串（一行一个识别帧 / 横幅事件）。
static TRACE_TAIL: Mutex<VecDeque<String>> = Mutex::new(VecDeque::new());

fn trace_path(_app: &AppHandle) -> Result<PathBuf, String> {
    // ADR-182：跟随存储根（自定义位置时不再落 C 盘）。
    Ok(crate::storage::data_dir().join("assistant_vision_trace.jsonl"))
}

/// 超限轮转：`assistant_vision_trace.jsonl` → 同名 `.old`（Windows rename 不覆盖既有
/// 目标，先删旧 `.old`）。拆纯函数供单测（不依赖 AppHandle）。
fn rotate_if_oversized(path: &std::path::Path, max_bytes: u64) -> Result<(), String> {
    let Ok(meta) = std::fs::metadata(path) else {
        return Ok(()); // 文件不存在（首写）无需轮转
    };
    if meta.len() <= max_bytes {
        return Ok(());
    }
    let old = PathBuf::from(format!("{}.old", path.display()));
    let _ = std::fs::remove_file(&old);
    std::fs::rename(path, &old).map_err(|e| format!("轮转识别流日志失败: {e}"))
}

/// 构建视觉对账调试窗。
///
/// **建窗纪律（2026-10-11 实机翻车修订 / ADR-323 修订）**：窗由开发者模式授权后经
/// `dev_gate` 在**主线程**预建（`prebuild`，对齐 overlay/manual-log 实机验证路径）——
/// 此前首版为「懒建」：sync 命令（Tauri v2 同步命令在主线程执行）里 `run_on_main_thread`
/// 转交建窗，闭包在主线程同步 `build()` 运行中新 WebView2 窗口，实测可无限期挂起
/// ⇒ **主线程永久冻结**（悬浮球 wnd_proc / 窗口拖动 IPC / 一切 invoke 全部无响应，日志零痕迹）。
/// 懒建仅保留为 async 命令的自愈兜底（async 线程发起 `run_on_main_thread` = 官方逃生舱）。
fn build_vision_debug_window(app: &AppHandle) -> Result<WebviewWindow, String> {
    if let Some(w) = app.get_webview_window(VISION_DEBUG_LABEL) {
        return Ok(w);
    }
    let (logical_w, logical_h) = app
        .primary_monitor()
        .map_err(|e| format!("获取主显示器失败: {e}"))?
        .map(|m| {
            let size = m.size();
            let scale = m.scale_factor();
            (size.width as f64 / scale, size.height as f64 / scale)
        })
        .unwrap_or((1280.0, 800.0));
    let height = (logical_h - 16.0).min(820.0).max(420.0);
    let x = 356.0_f64.min((logical_w - VISION_DEBUG_WIDTH - 8.0).max(8.0));

    WebviewWindowBuilder::new(app, VISION_DEBUG_LABEL, WebviewUrl::App("vision-debug.html".into()))
        .title("视觉对账")
        .decorations(false)
        .transparent(false)
        .always_on_top(true)
        .skip_taskbar(true)
        .resizable(true)
        .shadow(false)
        // 不抢前台（用户对局中点开调试窗，不能把游戏顶下去）
        .focused(false)
        .visible(false)
        .inner_size(VISION_DEBUG_WIDTH, height)
        .position(x, 8.0)
        .disable_drag_drop_handler()
        // ADR-182：与主窗/浮窗共用同一个 WebView2 user data 目录（否则 profile 分裂）。
        .data_directory(crate::storage::webview_data_dir())
        .build()
        .map_err(|e| format!("创建视觉对账窗失败: {e}"))
        .map(|w| {
            // 建窗即装非客户区守卫（与浮窗同源，2026-10-28 白框残留根治批）：
            // 调试窗与浮窗同样 `.decorations(false)` + 每次 apply_diff 写回 WS_CAPTION，
            // 同一缺陷面必须一并收口（L2-010）。
            crate::assistant_overlay::install_nc_guard(VISION_DEBUG_LABEL, &w);
            crate::assistant_overlay::harden_window_frame(VISION_DEBUG_LABEL, &w);
            w
        })
}

/// 开发者模式授权后预建入口（由 `dev_gate` 经 `run_on_main_thread` 调用；
/// 失败仅留痕不阻断——show 时仍有 async 自愈）。
pub(crate) fn prebuild(app: &AppHandle) {
    if let Err(e) = build_vision_debug_window(app) {
        log::error!(target: "loy::assistant", "[vision-debug] 授权预建失败（show 时走 async 自愈）：{e}");
    }
}

/// 隐藏并销毁窗口（ADR-323 撤销路径；关闭事件被 lib.rs 拦截为「隐藏」，故用 destroy 真正
/// 释放 WebView2；窗不存在时幂等成功）。
pub(crate) fn hide_and_destroy(app: &AppHandle) {
    let Some(w) = app.get_webview_window(VISION_DEBUG_LABEL) else {
        return;
    };
    let _ = w.hide();
    let _ = w.destroy();
    log::info!(target: "loy::assistant", "[vision-debug] 开发者模式关闭：窗口已销毁");
}

/// 显示视觉对账调试窗（**async 命令**：跑 tokio 线程池，不占主线程；缺窗自愈走
/// `run_on_main_thread`——从非主线程发起 = V58 manual_log_show 同款逃生舱）。
#[tauri::command]
pub async fn vision_debug_show(app: AppHandle) -> Result<(), String> {
    if !crate::dev_gate::is_allowed() {
        return Err("开发者模式未授权".to_string());
    }
    log::info!(target: "loy::assistant", "[vision-debug] show 命令进入");
    if app.get_webview_window(VISION_DEBUG_LABEL).is_none() {
        let app2 = app.clone();
        app.run_on_main_thread(move || {
            if let Err(e) = build_vision_debug_window(&app2) {
                log::error!(target: "loy::assistant", "[vision-debug] 自愈建窗失败：{e}");
            }
        })
        .map_err(|e| format!("自愈建窗调度失败: {e}"))?;
        // 等主线程补建完成（上限 2s；主线程空闲 ⇒ 闭包可执行，通常首轮回见）。
        // 阻塞 sleep 而非 tokio::time：本 crate 无显式 tokio 依赖；调试命令低频，
        // 占用 worker 线程 ≤2s 可接受。
        for _ in 0..40 {
            if app.get_webview_window(VISION_DEBUG_LABEL).is_some() {
                break;
            }
            std::thread::sleep(std::time::Duration::from_millis(50));
        }
    }
    let w = app
        .get_webview_window(VISION_DEBUG_LABEL)
        .ok_or("视觉对账窗未创建（自愈失败）")?;
    w.set_always_on_top(true).map_err(|e| e.to_string())?;
    // 白框根治批（2026-10-22）：set_always_on_top / show / set_focus 全走 tao apply_diff
    // 写回 WS_CAPTION，显示前后与聚焦后各强制硬化 + 整窗重绘（与浮窗同口径）。
    crate::assistant_overlay::harden_window_frame_forced(VISION_DEBUG_LABEL, &w);
    w.show().map_err(|e| e.to_string())?;
    crate::assistant_overlay::harden_window_frame_forced(VISION_DEBUG_LABEL, &w);
    w.set_focus().map_err(|e| e.to_string())?;
    crate::assistant_overlay::harden_window_frame_forced(VISION_DEBUG_LABEL, &w);
    log::info!(target: "loy::assistant", "[vision-debug] show 完成");
    Ok(())
}

/// 隐藏视觉对账调试窗。
#[tauri::command]
pub async fn vision_debug_hide(app: AppHandle) -> Result<(), String> {
    let Some(w) = app.get_webview_window(VISION_DEBUG_LABEL) else {
        return Ok(()); // 窗不存在 = 本就隐藏，幂等成功
    };
    w.hide().map_err(|e| e.to_string())?;
    // hide() 同样经 tao apply_diff 写回 WS_CAPTION：不在此收口，下次 show 前窗口
    // 已带标题栏样式（与浮窗 overlay_hide 同口径）。
    crate::assistant_overlay::harden_window_frame(VISION_DEBUG_LABEL, &w);
    log::info!(target: "loy::assistant", "[vision-debug] hide 完成");
    Ok(())
}

/// 视觉识别流落盘 + 尾缓存（ADR-098：一行一个识别帧/横幅事件，双侧快照同行——
/// 离线单文件即可对账，即「对表样本」原料）。形状照 `assistant_log_preference`。
#[tauri::command]
pub fn assistant_log_vision_trace(_app: AppHandle, record_json: String) -> Result<String, String> {
    use std::io::Write;
    // 只读降级时拒绝写入（不在临时位置留下分叉的识别流）。
    crate::storage::ensure_writable()?;
    let v: serde_json::Value =
        serde_json::from_str(&record_json).map_err(|e| format!("识别流 JSON 非法: {e}"))?;
    let line = serde_json::to_string(&v).map_err(|e| format!("序列化失败: {e}"))?;

    let dir = crate::storage::data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建数据目录失败: {e}"))?;
    let path = dir.join("assistant_vision_trace.jsonl");
    rotate_if_oversized(&path, TRACE_ROTATE_BYTES)?;
    let mut f = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
        .map_err(|e| format!("打开识别流日志失败: {e}"))?;
    writeln!(f, "{line}").map_err(|e| format!("写入识别流日志失败: {e}"))?;

    push_tail(line);
    Ok(path.to_string_lossy().to_string())
}

/// 查询调试窗可见性（设置页开关初始态；窗不存在 = false）。
#[tauri::command]
pub fn vision_debug_visible(app: AppHandle) -> bool {
    if !crate::dev_gate::is_allowed() {
        return false;
    }
    app.get_webview_window(VISION_DEBUG_LABEL)
        .and_then(|w| w.is_visible().ok())
        .unwrap_or(false)
}

/// 调试窗拉取载荷（最新在后；前端按行 JSON.parse 自行分组渲染）。
#[derive(serde::Serialize)]
pub struct VisionDebugTail {
    /// 识别流落盘路径（调试窗标题栏展示，方便用户直接找文件）。
    pub path: String,
    pub lines: Vec<String>,
}

/// 调试窗拉取尾缓存（`vision_debug_tail` 命令的返回面）。
#[tauri::command]
pub fn vision_debug_tail(app: AppHandle) -> Result<VisionDebugTail, String> {
    if !crate::dev_gate::is_allowed() {
        return Err("开发者模式未授权".to_string());
    }
    let path = trace_path(&app)?.to_string_lossy().to_string();
    Ok(VisionDebugTail {
        path,
        lines: TRACE_TAIL
            .lock()
            .map(|q| q.iter().cloned().collect())
            .unwrap_or_default(),
    })
}

/// 尾缓存写入（cap 滚动；锁中毒时丢弃本行——调试通道不作硬依赖，识别链不被阻塞）。
fn push_tail(line: String) {
    if let Ok(mut q) = TRACE_TAIL.lock() {
        if q.len() >= TAIL_CAP {
            q.pop_front();
        }
        q.push_back(line);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tail_cache_caps_and_rolls() {
        // 直接驱动缓存本体：cap 之外最旧行被弹出（环形语义）。
        {
            let mut q = TRACE_TAIL.lock().unwrap();
            q.clear();
        }
        for i in 0..(TAIL_CAP + 25) {
            push_tail(format!("line-{i}"));
        }
        let q = TRACE_TAIL.lock().unwrap();
        assert_eq!(q.len(), TAIL_CAP);
        assert_eq!(q.front().unwrap(), "line-25");
        assert_eq!(q.back().unwrap().as_str(), &format!("line-{}", TAIL_CAP + 24));
    }

    #[test]
    fn rotate_naming_and_threshold() {
        let dir = std::env::temp_dir().join(format!(
            "loy_vision_debug_test_{}_{}",
            std::process::id(),
            line!()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("assistant_vision_trace.jsonl");
        std::fs::write(&path, vec![b'x'; 1024]).unwrap();

        // 阈值内不轮转。
        rotate_if_oversized(&path, 2048).unwrap();
        assert!(path.exists());

        // 超阈值轮转：原名消失、`.old` 承接旧内容（且二次轮转不因 `.old` 已存在而失败）。
        rotate_if_oversized(&path, 512).unwrap();
        assert!(!path.exists());
        let old = PathBuf::from(format!("{}.old", path.display()));
        assert_eq!(std::fs::metadata(&old).unwrap().len(), 1024);

        // 文件不存在（首写前）轮转为空操作。
        std::fs::remove_file(&old).unwrap();
        rotate_if_oversized(&path, 0).unwrap();

        std::fs::remove_dir_all(&dir).ok();
    }
}
