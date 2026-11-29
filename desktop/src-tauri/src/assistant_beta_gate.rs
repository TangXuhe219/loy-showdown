//! Beta 授权态（2026-10-25）：桌面端进程级硬闸。
//!
//! 背景：此前 entitlement 只被 React 路由守卫消费，而 Rust `setup` 无条件建球窗、
//! 无条件自动起采，前端 `main.tsx` 也无条件启动后台服务 ⇒ 未获批用户装上内测包即可
//! 用完整能力（悬浮球/热键/协议采集/识别面板）。
//!
//! 口径（与用户 2026-10-18「门禁放入口」一致，但把入口下沉到**能力启动点**）：
//! - 默认 `false`（fail-closed）：前端启动闸确认 entitlement 后才调
//!   `assistant_set_beta_allowed(true)`；
//! - 授权 = 显示悬浮球（记录模式除外）+ 启动协议采集；热键由前端 `syncAssistantConfigToRust`
//!   随后注册（`set_assistant_hotkey` 在未授权时拒绝注册）；
//! - 撤销 = 隐藏球/浮窗 + 注销热键 + 停采；前端同时停掉局内自动循环。
//!
//! 注意：本闸是**客户端**防线（可被改包绕过）；真正的不可绕过闸在服务端
//! `services/beta_gate.rs`（样本/账本/军师/安装包端点 403）。

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::AppHandle;
#[cfg(windows)]
use tauri_plugin_global_shortcut::GlobalShortcutExt;

/// 进程级授权态：默认 false（未确认资格前不启动任何助手能力）。
static BETA_ALLOWED: AtomicBool = AtomicBool::new(false);

/// 当前是否已确认内测资格。
pub(crate) fn is_allowed() -> bool {
    BETA_ALLOWED.load(Ordering::Relaxed)
}

fn store(allowed: bool) {
    BETA_ALLOWED.store(allowed, Ordering::Relaxed);
}

/// 前端启动闸专用：设定授权态并联动能力开关（幂等）。
///
/// - `true`：显示球（记录模式除外）+ 起采（首次授权时补启，启动期 autostart 被闸住）；
/// - `false`：隐藏球与浮窗、注销全局热键、停采。
#[tauri::command]
pub async fn assistant_set_beta_allowed(app: AppHandle, allowed: bool) -> Result<(), String> {
    let previous = is_allowed();
    store(allowed);

    if allowed {
        if !previous {
            // 启动期 autostart 被闸住（见 assistant_protocol_capture::autostart_at_setup），
            // 首次授权在此补启；已在采时 start_impl 幂等。
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) =
                    crate::assistant_protocol_capture::assistant_protocol_capture_start(handle)
                        .await
                {
                    log::warn!(target: "loy::assistant", "[beta] 授权后起采失败：{e}");
                }
            });
        }
        #[cfg(windows)]
        {
            if !crate::assistant_mode::read_record_mode(&app) {
                crate::assistant_ball::show();
            }
        }
        log::info!(target: "loy::assistant", "[beta] 授权态=通过（球/采集按模式开启）");
        return Ok(());
    }

    // ── 撤销 / 未授权：把已打开的能力全部收回 ──
    #[cfg(windows)]
    {
        crate::assistant_ball::hide();
        let _ = crate::assistant_overlay::overlay_hide(app.clone()).await;
        let _ = app.global_shortcut().unregister_all();
        // ADR-213 / ADR-323：开发者热键不属「beta 授权能力」，但受**账号门禁**约束。
        // `unregister_all` 会连带清掉它 ⇒ 这里补回；`ensure_hotkey` 自身 gate-aware：
        // 只有服务端下发 developerMode=true 的 staff 账号才会重新注册，普通用户不会。
        crate::protocol_dev::ensure_hotkey(&app);
    }
    tauri::async_runtime::spawn(async move {
        if let Err(e) = crate::assistant_protocol_capture::assistant_protocol_capture_stop().await {
            log::warn!(target: "loy::assistant", "[beta] 撤销后停采失败：{e}");
        }
    });
    log::warn!(target: "loy::assistant", "[beta] 授权态=未通过（球/浮窗/热键/采集已收回）");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 2026-10-25：客户端闸必须 **默认拒绝**（fail-closed）——锁住「忘记授权也不会泄漏能力」。
    #[test]
    fn beta_gate_defaults_to_denied_and_toggles() {
        store(false);
        assert!(!is_allowed(), "默认/撤销后必须拒绝");
        store(true);
        assert!(is_allowed(), "授权后放行");
        store(false);
        assert!(!is_allowed(), "撤销后立即收回");
    }
}
