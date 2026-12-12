//! 助手运行模式（ADR-177 D4 · beta 最小版）：`assist`（默认）与 `record`（仅记录）。
//!
//! 持久化落 `app_data/assistant_mode.json`，**setup 阶段读取**（决定悬浮球初始可见性）；
//! 前端设置页写入后立即生效（球显隐 + JS 启动闸），无需重启。
//!
//! 口径：
//! - `recordMode: true` = 记录模式：悬浮球隐藏、局内识别/截图轮询不启动；协议采集、
//!   账本、PVP 上报、账本导出/上传照常；
//! - `autoStartMode: true`（ADR-214，缺省）= 自动开局：0x3bc 到达且首发 12 槽我方 6 只呈现后
//!   自动起会话（等价点球），false = 手动开局（既有点球入口，行为完全等于旧版本）；
//!   **ADR-468（2026-12-12）扩展**：官方移除首发帧（DBT-PROTO-095）后，`fallback_starter`
//!   （阵容帧兜底开局边界，三语境 + 双轨守卫，详见 ADR-468）同样触发自动开局，原因串区分来源；
//! - 缺文件/损坏/缺键 ⇒ `recordMode=false`（assist）、`autoStartMode=true`（用户口径：
//!   默认就要自动）。
//!
//! 两个键**同文件**：写入一律「读-合并-写」，禁止整份覆盖（旧实现 `write_record_mode`
//! 直接写 `{recordMode}`，加键后会把另一键抹掉）。
//!
//! ✅ L2-004（解析纯函数可单测）/ L1-019（缺省不猜）/ L1-016（单点持久化）

use std::path::PathBuf;

use tauri::AppHandle;

const MODE_FILENAME: &str = "assistant_mode.json";

fn mode_path(_app: &AppHandle) -> Result<PathBuf, String> {
    // ADR-182：跟随存储根。
    let dir = crate::storage::data_dir();
    std::fs::create_dir_all(&dir).map_err(|e| format!("无法创建应用数据目录: {e}"))?;
    Ok(dir.join(MODE_FILENAME))
}

/// 解析模式文件；缺键/损坏/非 bool ⇒ false（assist）。
pub(crate) fn parse_record_mode(content: &str) -> bool {
    parse_bool_key(content, "recordMode").unwrap_or(false)
}

/// 解析自动开局开关；缺键/损坏/非 bool ⇒ **true**（ADR-214 用户口径：默认自动）。
pub(crate) fn parse_auto_start_mode(content: &str) -> bool {
    parse_bool_key(content, "autoStartMode").unwrap_or(true)
}

/// 取布尔键（`None` = 文件损坏或键缺失/类型不符，交给调用方决定缺省）。
fn parse_bool_key(content: &str, key: &str) -> Option<bool> {
    serde_json::from_str::<serde_json::Value>(content)
        .ok()
        .and_then(|v| v.get(key).and_then(|b| b.as_bool()))
}

fn value_bool(v: &serde_json::Value, key: &str) -> Option<bool> {
    v.get(key).and_then(|b| b.as_bool())
}

/// 读取整个模式文件（失败 ⇒ 空对象：写入时等价「从零建」）。
fn read_mode_json(app: &AppHandle) -> serde_json::Value {
    mode_path(app)
        .ok()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|content| serde_json::from_str::<serde_json::Value>(&content).ok())
        .filter(|v| v.is_object())
        .unwrap_or_else(|| serde_json::json!({}))
}

/// 读取记录模式（setup 与命令共用）。
pub(crate) fn read_record_mode(app: &AppHandle) -> bool {
    value_bool(&read_mode_json(app), "recordMode").unwrap_or(false)
}

/// 读取自动开局开关（命令/设置页共用）。
pub(crate) fn read_auto_start_mode(app: &AppHandle) -> bool {
    value_bool(&read_mode_json(app), "autoStartMode").unwrap_or(true)
}

/// 解析「画面识别」总开关；缺键/损坏/非 bool ⇒ **true**（默认开，与既有行为一致）。
///
/// 语义（ADR-437）：`false` = 纯协议模式——助手不再读取游戏画面（WGC/xcap 全部拒绝），
/// 采集会话随之下线（Windows 11 的黄色「正在被采集」边框消失），横幅识别 / 首发识别 /
/// 换人按钮判定 / 小头像采样全部不可用；协议采集、账本、统计上报不受影响。
pub(crate) fn parse_vision_capture_enabled(content: &str) -> bool {
    parse_bool_key(content, "visionCaptureEnabled").unwrap_or(true)
}

/// 读取画面识别总开关（setup 初始化执行侧闸 + 设置页回显共用）。
pub(crate) fn read_vision_capture_enabled(app: &AppHandle) -> bool {
    value_bool(&read_mode_json(app), "visionCaptureEnabled").unwrap_or(true)
}

/// 写单个键（读-合并-写，保留同文件其他键；atomic_write 防半截文件）。
///
/// 读-合并-写**整体**在 `PERSISTENCE_LOCK` 内（本文件四个写入口同此）：锁外读会读到对方写入前的
/// 旧内容，两个窗口同时写同文件的不同键时，后写的会把先写的键吞掉。
fn write_bool_key(app: &AppHandle, key: &str, value: bool) -> Result<(), String> {
    crate::storage::ensure_writable()?;
    let path = mode_path(app)?;
    let _guard = crate::PERSISTENCE_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut obj = read_mode_json(app);
    obj[key] = serde_json::Value::Bool(value);
    crate::atomic_write(&path, &obj.to_string())
}

/// 写入记录模式（与身份锚点/closeBehavior 同款：PERSISTENCE_LOCK + atomic_write）。
pub(crate) fn write_record_mode(app: &AppHandle, enabled: bool) -> Result<(), String> {
    write_bool_key(app, "recordMode", enabled)
}

/// 写入自动开局开关（ADR-214）。
pub(crate) fn write_auto_start_mode(app: &AppHandle, enabled: bool) -> Result<(), String> {
    write_bool_key(app, "autoStartMode", enabled)
}

/// 写入画面识别总开关（ADR-437；读-合并-写保留同文件其他键）。
pub(crate) fn write_vision_capture_enabled(app: &AppHandle, enabled: bool) -> Result<(), String> {
    write_bool_key(app, "visionCaptureEnabled", enabled)
}

// ── 面板形态（ADR-223 D1 二次修订 · 2026-10-30）───────────────────────────────
//
// `hud` = 全屏分散叠层（信息块贴游戏 UI）+ 敌方技能池独立窗；`full` = 既有三页完整面板。
//
// 为什么下沉到 Rust（而不是继续放 localStorage）：三个 WebView2 profile 已经各自隔离
//（主窗 `webview_data_dir` / 浮窗 `overlay_webview` / 技能池 `skillpool_webview`），
// localStorage 在三个 profile 里是三份独立副本 ⇒ 设置页改了 HUD 不跟、重启回旧档。
// 与 recordMode/autoStartMode 同文件（读-合并-写），保持单点持久化（L1-016）。

pub(crate) const PANEL_FORM_HUD: &str = "hud";
pub(crate) const PANEL_FORM_FULL: &str = "full";

/// 解析面板形态；缺键/损坏/未知值 ⇒ `full`（沿用前端既有缺省：HUD 稳定前不抢默认）。
pub(crate) fn parse_panel_form(content: &str) -> String {
    match serde_json::from_str::<serde_json::Value>(content)
        .ok()
        .and_then(|v| v.get("panelForm").and_then(|s| s.as_str()).map(str::to_string))
        .as_deref()
    {
        Some(PANEL_FORM_HUD) => PANEL_FORM_HUD.to_string(),
        _ => PANEL_FORM_FULL.to_string(),
    }
}

/// 读取面板形态（Rust 单源）。
pub(crate) fn read_panel_form(app: &AppHandle) -> String {
    mode_path(app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .map(|c| parse_panel_form(&c))
        .unwrap_or_else(|| PANEL_FORM_FULL.to_string())
}

/// 写入面板形态（读-合并-写，保留同文件其他键）。
pub(crate) fn write_panel_form(app: &AppHandle, form: &str) -> Result<(), String> {
    let normalized = if form == PANEL_FORM_HUD {
        PANEL_FORM_HUD
    } else {
        PANEL_FORM_FULL
    };
    crate::storage::ensure_writable()?;
    let path = mode_path(app)?;
    let _guard = crate::PERSISTENCE_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut obj = read_mode_json(app);
    obj["panelForm"] = serde_json::Value::String(normalized.to_string());
    crate::atomic_write(&path, &obj.to_string())
}

/// 读当前面板形态（三个 webview 启动时都走这里，保证同一份真相）。
#[tauri::command]
pub async fn assistant_panel_form_get(app: AppHandle) -> Result<String, String> {
    Ok(read_panel_form(&app))
}

/// 写面板形态 + 广播给所有窗（跨 profile，localStorage 做不到）。
#[tauri::command]
pub async fn assistant_panel_form_set(
    app: AppHandle,
    form: String,
    source: Option<String>,
) -> Result<(), String> {
    write_panel_form(&app, &form)?;
    let normalized = read_panel_form(&app);
    let payload = serde_json::json!({
        "form": normalized,
        "source": source.unwrap_or_else(|| "rust".to_string()),
        "preview": false,
    });
    use tauri::Emitter;
    // 事件名与前端 `EV_ASSISTANT_PANEL_FORM`（assistantCapture.ts）保持一致
    let _ = app.emit("loy:assistant:panel-form", payload);
    Ok(())
}

// ── 浮窗字号百分比（ADR-436 D3 · 2026-12-01）──────────────────────────────────
//
// 用户滑块档位（80% ~ 150%，默认 100%，叠加在按屏幕分辨率自适应的默认字号基准上）。
// 与 panelForm 同原因下沉 Rust 单源：主窗与浮窗分属独立 WebView2 profile，
// 不共享 localStorage；写入同文件 `assistant_mode.json`（读-合并-写）并广播事件实时同步。

pub(crate) const OVERLAY_FONT_SCALE_DEFAULT: u32 = 100;
pub(crate) const OVERLAY_FONT_SCALE_MIN: u32 = 80;
pub(crate) const OVERLAY_FONT_SCALE_MAX: u32 = 150;

/// 钳制浮窗字号百分比到合法范围 [80, 150]。
pub(crate) fn clamp_overlay_font_scale(scale: u32) -> u32 {
    scale.clamp(OVERLAY_FONT_SCALE_MIN, OVERLAY_FONT_SCALE_MAX)
}

/// 解析浮窗字号百分比；缺键/损坏/非数值 ⇒ 100。
pub(crate) fn parse_overlay_font_scale(content: &str) -> u32 {
    serde_json::from_str::<serde_json::Value>(content)
        .ok()
        .and_then(|v| v.get("overlayFontScale").and_then(|n| n.as_u64()))
        .map(|n| clamp_overlay_font_scale(n.min(u32::MAX as u64) as u32))
        .unwrap_or(OVERLAY_FONT_SCALE_DEFAULT)
}

/// 读取浮窗字号百分比（Rust 单源）。
pub(crate) fn read_overlay_font_scale(app: &AppHandle) -> u32 {
    mode_path(app)
        .ok()
        .and_then(|p| std::fs::read_to_string(p).ok())
        .map(|c| parse_overlay_font_scale(&c))
        .unwrap_or(OVERLAY_FONT_SCALE_DEFAULT)
}

/// 写入浮窗字号百分比（读-合并-写，保留同文件其他键）。
pub(crate) fn write_overlay_font_scale(app: &AppHandle, scale: u32) -> Result<u32, String> {
    let clamped = clamp_overlay_font_scale(scale);
    crate::storage::ensure_writable()?;
    let path = mode_path(app)?;
    let _guard = crate::PERSISTENCE_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut obj = read_mode_json(app);
    obj["overlayFontScale"] = serde_json::Value::Number(serde_json::Number::from(clamped));
    crate::atomic_write(&path, &obj.to_string())?;
    Ok(clamped)
}

/// 读浮窗字号百分比（主窗设置页与浮窗启动时同读，保证跨 profile 一致）。
#[tauri::command]
pub async fn assistant_overlay_font_scale_get(app: AppHandle) -> Result<u32, String> {
    Ok(read_overlay_font_scale(&app))
}

/// 写浮窗字号百分比 + 广播给全部窗口（前端 `EV_OVERLAY_FONT_SCALE` 消费）。
#[tauri::command]
pub async fn assistant_overlay_font_scale_set(app: AppHandle, scale: u32) -> Result<u32, String> {
    let clamped = write_overlay_font_scale(&app, scale)?;
    use tauri::Emitter;
    let _ = app.emit(
        "loy:assistant:overlay-font-scale",
        serde_json::json!({ "scale": clamped }),
    );
    Ok(clamped)
}

// ── AI 军师档位（ADR-071 D1 · 2026-12-08，#75）───────────────────────────────
//
// 三档：`local`（纯本地，默认）/ `explain`（本地决策 + LLM 讲解）/ `deep`（LLM 深度参与）。
// 与 panelForm 同原因下沉 Rust 单源：主窗与浮窗分属独立 WebView2 profile，不共享 localStorage；
// 档位此前只存 localStorage ⇒ 设置页选的档位浮窗看不到。写入同文件 `assistant_mode.json`
// （读-合并-写）并广播事件实时同步。
// 文件里没有这个键 = 用户从没在桌面端选过：缺省规则仍只在 `web-app/src/core/advisorMode.ts`
// 的 `readAdvisorMode`，各窗照它走——不在升级时把缺省值固化成一条显式记录。

/// 合法档位（闭集，顺序即设置页的展示顺序）。
pub(crate) const ADVISOR_MODES: [&str; 3] = ["local", "explain", "deep"];

/// 归一档位；不是三档之一 ⇒ None。
pub(crate) fn normalize_advisor_mode(mode: &str) -> Option<&'static str> {
    ADVISOR_MODES.iter().copied().find(|m| *m == mode)
}

/// 解析档位；缺键 / 损坏 / 非三档之一 ⇒ None（= 没选过）。
pub(crate) fn parse_advisor_mode(content: &str) -> Option<&'static str> {
    let value = serde_json::from_str::<serde_json::Value>(content).ok()?;
    normalize_advisor_mode(value.get("advisorMode")?.as_str()?)
}

/// 读取档位（Rust 单源）；读不到文件 ⇒ None。
pub(crate) fn read_advisor_mode(app: &AppHandle) -> Option<&'static str> {
    mode_path(app)
        .ok()
        .and_then(|path| std::fs::read_to_string(path).ok())
        .and_then(|content| parse_advisor_mode(&content))
}

/// 写入档位（读-合并-写，保留同文件其他键）；非三档之一的值拒绝、不落盘。
pub(crate) fn write_advisor_mode(app: &AppHandle, mode: &str) -> Result<&'static str, String> {
    let normalized =
        normalize_advisor_mode(mode).ok_or_else(|| format!("非法的军师档位: {mode}"))?;
    crate::storage::ensure_writable()?;
    let path = mode_path(app)?;
    let _guard = crate::PERSISTENCE_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let mut obj = read_mode_json(app);
    obj["advisorMode"] = serde_json::Value::String(normalized.to_string());
    crate::atomic_write(&path, &obj.to_string())?;
    Ok(normalized)
}

/// 读档位（主窗与浮窗启动时同读，保证跨 profile 一致）；None = 没选过。
#[tauri::command]
pub async fn assistant_advisor_mode_get(app: AppHandle) -> Result<Option<String>, String> {
    Ok(read_advisor_mode(&app).map(str::to_string))
}

/// 写档位 + 广播给全部窗口（前端 `advisorModeHost.ts` 的 `EV_ASSISTANT_ADVISOR_MODE` 消费）。
/// 返回落盘后的值。
#[tauri::command]
pub async fn assistant_advisor_mode_set(app: AppHandle, mode: String) -> Result<String, String> {
    let normalized = write_advisor_mode(&app, &mode)?;
    use tauri::Emitter;
    let _ = app.emit(
        "loy:assistant:advisor-mode",
        serde_json::json!({ "mode": normalized }),
    );
    Ok(normalized.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_record_mode_defaults_false_on_missing_or_bad() {
        assert!(!parse_record_mode(""));
        assert!(!parse_record_mode("not-json"));
        assert!(!parse_record_mode("{}"));
        assert!(!parse_record_mode(r#"{"recordMode":"yes"}"#));
        assert!(!parse_record_mode(r#"{"recordMode":false}"#));
        assert!(parse_record_mode(r#"{"recordMode":true}"#));
    }

    /// ADR-214：自动开局缺省 = true（与记录模式缺省 false 相反，用户口径「默认就要自动」）。
    #[test]
    fn parse_auto_start_defaults_true_on_missing_or_bad() {
        assert!(parse_auto_start_mode(""));
        assert!(parse_auto_start_mode("not-json"));
        assert!(parse_auto_start_mode("{}"));
        assert!(parse_auto_start_mode(r#"{"recordMode":true}"#));
        assert!(parse_auto_start_mode(r#"{"autoStartMode":"yes"}"#));
        assert!(!parse_auto_start_mode(r#"{"autoStartMode":false}"#));
        assert!(parse_auto_start_mode(r#"{"autoStartMode":true}"#));
    }

    /// 同文件双键互不干扰：记录模式开着时读自动开局仍取自己的键。
    #[test]
    fn both_keys_coexist() {
        let json = r#"{"recordMode":true,"autoStartMode":false}"#;
        assert!(parse_record_mode(json));
        assert!(!parse_auto_start_mode(json));
    }

    /// ADR-437：画面识别缺省 = true（既有行为不变）；显式 false 才进纯协议模式。
    #[test]
    fn parse_vision_capture_defaults_true_on_missing_or_bad() {
        assert!(parse_vision_capture_enabled(""));
        assert!(parse_vision_capture_enabled("not-json"));
        assert!(parse_vision_capture_enabled("{}"));
        assert!(parse_vision_capture_enabled(r#"{"recordMode":true}"#));
        assert!(parse_vision_capture_enabled(r#"{"visionCaptureEnabled":"yes"}"#));
        assert!(!parse_vision_capture_enabled(r#"{"visionCaptureEnabled":false}"#));
        assert!(parse_vision_capture_enabled(r#"{"visionCaptureEnabled":true}"#));
        // 与既有键共存：关画面识别不影响记录模式/自动开局读取。
        let json = r#"{"recordMode":true,"autoStartMode":false,"visionCaptureEnabled":false}"#;
        assert!(parse_record_mode(json));
        assert!(!parse_auto_start_mode(json));
        assert!(!parse_vision_capture_enabled(json));
    }

    /// ADR-436 D3：浮窗字号百分比缺省 100，越界钳到 [80, 150]，与其他键共存。
    #[test]
    fn parse_overlay_font_scale_defaults_and_clamps() {
        assert_eq!(parse_overlay_font_scale(""), 100);
        assert_eq!(parse_overlay_font_scale("not-json"), 100);
        assert_eq!(parse_overlay_font_scale("{}"), 100);
        assert_eq!(parse_overlay_font_scale(r#"{"overlayFontScale":"120"}"#), 100);
        assert_eq!(parse_overlay_font_scale(r#"{"overlayFontScale":50}"#), 80);
        assert_eq!(parse_overlay_font_scale(r#"{"overlayFontScale":240}"#), 150);
        assert_eq!(
            parse_overlay_font_scale(r#"{"recordMode":true,"overlayFontScale":125}"#),
            125
        );
    }

    /// #75：军师档位只认三档；缺键 / 损坏 / 非法值都算「没选过」，且与同文件其它键互不干扰。
    #[test]
    fn parse_advisor_mode_accepts_only_three_tiers() {
        assert_eq!(parse_advisor_mode(r#"{"advisorMode":"local"}"#), Some("local"));
        assert_eq!(parse_advisor_mode(r#"{"advisorMode":"explain"}"#), Some("explain"));
        assert_eq!(parse_advisor_mode(r#"{"advisorMode":"deep"}"#), Some("deep"));
        assert_eq!(parse_advisor_mode(""), None);
        assert_eq!(parse_advisor_mode("not-json"), None);
        assert_eq!(parse_advisor_mode("{}"), None);
        assert_eq!(parse_advisor_mode(r#"{"advisorMode":"free"}"#), None);
        assert_eq!(parse_advisor_mode(r#"{"advisorMode":1}"#), None);
        assert_eq!(parse_advisor_mode(r#"{"advisorMode":null}"#), None);
        // 与既有键共存：有档位时其它键照常读；没有档位时别的键不会被当成档位。
        let json = r#"{"recordMode":true,"autoStartMode":false,"overlayFontScale":125,"advisorMode":"explain"}"#;
        assert_eq!(parse_advisor_mode(json), Some("explain"));
        assert!(parse_record_mode(json));
        assert!(!parse_auto_start_mode(json));
        assert_eq!(parse_overlay_font_scale(json), 125);
        assert_eq!(
            parse_advisor_mode(r#"{"recordMode":true,"autoStartMode":false}"#),
            None
        );
    }

    /// #75：写入前的归一——非法值被拒（不会落盘成一条假档位），合法值原样通过。
    #[test]
    fn normalize_advisor_mode_rejects_unknown_tier() {
        assert_eq!(normalize_advisor_mode("local"), Some("local"));
        assert_eq!(normalize_advisor_mode("explain"), Some("explain"));
        assert_eq!(normalize_advisor_mode("deep"), Some("deep"));
        assert_eq!(normalize_advisor_mode(""), None);
        assert_eq!(normalize_advisor_mode("free"), None);
        assert_eq!(normalize_advisor_mode("LOCAL"), None);
        assert_eq!(normalize_advisor_mode("local "), None);
    }
}
