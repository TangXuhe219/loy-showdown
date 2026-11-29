//! 开发者模式进程级硬闸（ADR-323 · 2026-11-09）。
//!
//! 背景：协议开发者视图（ADR-213）与视觉对账窗（ADR-098）此前对所有 Windows 用户
//! 无条件可见/可开——设置页入口无条件渲染、窗口 setup 预建、`Ctrl+Shift+F12` 无条件注册。
//! 用户口径（2026-11-09）：普通用户应该看不到；必须「账号门禁 + 热键开关」。
//!
//! 口径：
//! - **默认拒绝**（fail-closed）：进程启动时 `DEV_ALLOWED = false`；前端确认服务端
//!   `developerMode === true`（只对 admin/maintainer 下发）后才调
//!   `assistant_set_dev_allowed(true)`；
//! - 授权 = 注册开发者热键 + 预建两个调试窗（隐藏）；撤销 = 隐藏/销毁窗 + 注销热键 +
//!   清空协议环形（不在用户机器上继续保留协议字节）；
//! - 本闸是**客户端防线**（可被改包绕过），与 `assistant_beta_gate` 同性质；它只防普通
//!   用户看见，不是安全边界（本地窗口无法由服务端保护）。
//!
//! 合规：✅ 符合 L1-016（两个调试窗共用同一门禁单一实现）、L1-019（未授权显式拒绝，
//! 不静默降级）；与 `assistant_beta_gate.rs` 同构（AtomicBool + 幂等命令）。

use std::sync::atomic::{AtomicBool, Ordering};

use tauri::AppHandle;

/// 进程级开发者模式态：默认 false（未确认账号资格前不建窗/不注册热键/不记录协议字节）。
static DEV_ALLOWED: AtomicBool = AtomicBool::new(false);

/// 当前是否已确认开发者模式（协议窗/视觉对账窗/协议环形共用）。
pub(crate) fn is_allowed() -> bool {
    DEV_ALLOWED.load(Ordering::Relaxed)
}

fn store(allowed: bool) {
    DEV_ALLOWED.store(allowed, Ordering::Relaxed);
}

/// 前端资格闸专用：设定开发者模式并联动窗口/热键/环形（幂等）。
///
/// 命令是 **async**（跑 tokio 线程池）：预建 WebView2 窗经 `run_on_main_thread` 转交主线程，
/// 不在命令线程同步 build（ADR-098 实机翻车教训：sync 命令内建窗可永久挂起主线程）。
#[tauri::command]
pub async fn assistant_set_dev_allowed(app: AppHandle, allowed: bool) -> Result<(), String> {
    let previous = is_allowed();
    store(allowed);

    if allowed {
        // 热键注册必须在置位之后（`ensure_hotkey` 自身 gate-aware）。
        crate::protocol_dev::ensure_hotkey(&app);
        if !previous {
            // 首次授权：主线程预建两个调试窗（初始隐藏）。失败只留痕——show 时仍有
            // async 自愈路径，不阻断开发者使用。
            let app2 = app.clone();
            app.run_on_main_thread(move || {
                crate::protocol_dev::prebuild(&app2);
                crate::vision_debug::prebuild(&app2);
            })
            .map_err(|e| format!("开发者窗预建调度失败: {e}"))?;
            log::info!(target: "loy::assistant", "[dev-gate] 开发者模式=开启（热键/调试窗就绪）");
        }
        return Ok(());
    }

    // ── 撤销 / 未授权：把可见面与本地留存全部收回 ──
    // 已经是关闭态 = 幂等空操作（30 分钟复查不会反复刷日志/清环）。
    if !previous {
        return Ok(());
    }
    crate::protocol_dev::unregister_hotkey(&app);
    crate::protocol_dev::hide_and_destroy(&app);
    crate::vision_debug::hide_and_destroy(&app);
    crate::protocol_dev::clear_ring();
    log::warn!(
        target: "loy::assistant",
        "[dev-gate] 开发者模式=关闭（调试窗已收回、热键已注销、协议环形已清空）"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// ADR-323：默认必须拒绝（锁住「忘记下发也不会泄漏调试入口」）。
    #[test]
    fn dev_gate_defaults_to_denied_and_toggles() {
        store(false);
        assert!(!is_allowed(), "默认/撤销后必须拒绝");
        store(true);
        assert!(is_allowed(), "授权后放行");
        store(false);
        assert!(!is_allowed(), "撤销后立即收回");
    }
}
