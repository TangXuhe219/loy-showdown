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

/// 写单个键（读-合并-写，保留同文件其他键；atomic_write 防半截文件）。
fn write_bool_key(app: &AppHandle, key: &str, value: bool) -> Result<(), String> {
    crate::storage::ensure_writable()?;
    let path = mode_path(app)?;
    let mut obj = read_mode_json(app);
    obj[key] = serde_json::Value::Bool(value);
    let _guard = crate::PERSISTENCE_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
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
    let mut obj = read_mode_json(app);
    obj["panelForm"] = serde_json::Value::String(normalized.to_string());
    let _guard = crate::PERSISTENCE_LOCK
        .lock()
        .unwrap_or_else(|e| e.into_inner());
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
}
