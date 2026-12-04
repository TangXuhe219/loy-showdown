//! 退出守护 + 启动孤儿清理（ADR-449 D2/D3）。
//!
//! **背景（2026-12-03 实机定案）**：Npcap 读线程可能永久卡在内核；进程退出时
//! `RunEvent::Exit` 里的 8s 兜底会被随后的 ExitProcess 一并终止（实测 `exit_forced`
//! 4 个月 0 次），且即使执行 `std::process::exit` 也会卡在同一线程上。结果 = 进程停在
//! terminating 挂起态（僵尸），其 `msedgewebview2` 子进程继续占用共享 WebView2 profile
//! ⇒ 下一个实例主窗 `about:blank` 白屏。
//!
//! **实际实现效果**：
//! - `arm(source)`：在**退出入口**（托盘退出/关闭行为 exit/updater 重启）立即调用，
//!   独立线程、不依赖 Tauri 事件：
//!   - +4s 仍活着 ⇒ 终止父进程 = 当前 pid 的 `msedgewebview2`（释放 profile），trace 名单；
//!   - +6s 仍活着 ⇒ `TerminateProcess(GetCurrentProcess(), 0)`；
//!   - 正常退出（<4s）⇒ 线程随进程结束，不产生任何动作。
//! - `cleanup_previous_instance_webviews(multi)`：启动早期清理**上一实例残留**的
//!   WebView2 子进程（父进程 = `run_state.pid` 且该 pid 仍驻留）；`--multi-instance`
//!   下跳过（真双开不误杀）。
//!
//! **边界**：只看 WebView2 子进程，不碰其它进程；内核 IRP 卡死无法在用户态解除
//! （ADR-449 §6），本模块只保证「profile 释放 + 退出过程可判」。可用 `LOY_EXIT_GUARD=0`
//! 临时关闭（仅调试，不用于发版）。

use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Duration;

static ARMED: AtomicBool = AtomicBool::new(false);

fn guard_enabled() -> bool {
    !std::env::var("LOY_EXIT_GUARD")
        .map(|v| v == "0")
        .unwrap_or(false)
}

/// 退出入口 arm（幂等）。`source` = `tray` / `close_behavior` / `updater`。
pub fn arm(source: &str) {
    if ARMED.swap(true, Ordering::SeqCst) {
        return;
    }
    crate::exit_trace::trace_kv("guard.armed", &[("source", source.to_string())]);
    if !guard_enabled() {
        crate::exit_trace::trace("guard.disabled", "LOY_EXIT_GUARD=0");
        return;
    }
    std::thread::Builder::new()
        .name("exit-guard".to_string())
        .spawn(|| {
            std::thread::sleep(Duration::from_secs(4));
            // 还能执行到这里 ⇒ 进程 4s 内没退完（正常退出远快于此）。
            kill_own_children();
            std::thread::sleep(Duration::from_secs(2));
            crate::exit_trace::trace("guard.terminate_process", "TerminateProcess(self)");
            terminate_self();
        })
        .ok();
}

/// 终止「父进程 == parent_pid 且 exe 名匹配」的子进程，trace 结果；返回成功数。
///
/// 两个用途：`msedgewebview2.exe`（释放共享 profile）与 `loy-showdown-desktop.exe`
/// （采集 worker，ADR-449 D1）。只按父进程过滤 ⇒ 不会误杀其它实例/其它应用的进程。
#[cfg(windows)]
fn kill_children_of(parent_pid: u32, exe_filter: &str, stage: &str) -> usize {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Threading::{OpenProcess, TerminateProcess, PROCESS_TERMINATE};
    let kids = crate::exit_trace::list_children(parent_pid, exe_filter);
    let mut killed = 0usize;
    let mut failed = 0usize;
    let pids = kids
        .iter()
        .map(|c| c.pid.to_string())
        .collect::<Vec<_>>()
        .join(",");
    for c in &kids {
        unsafe {
            match OpenProcess(PROCESS_TERMINATE, false, c.pid) {
                Ok(h) => {
                    if TerminateProcess(h, 0).is_ok() {
                        killed += 1;
                    } else {
                        failed += 1;
                    }
                    let _ = CloseHandle(h);
                }
                Err(_) => failed += 1,
            }
        }
    }
    crate::exit_trace::trace_kv(
        stage,
        &[
            ("parent_pid", parent_pid.to_string()),
            ("exe", exe_filter.to_string()),
            ("count", kids.len().to_string()),
            ("killed", killed.to_string()),
            ("failed", failed.to_string()),
            ("pids", if pids.is_empty() { "-".into() } else { pids }),
        ],
    );
    killed
}

#[cfg(not(windows))]
fn kill_children_of(_parent_pid: u32, _exe_filter: &str, stage: &str) -> usize {
    crate::exit_trace::trace(stage, "skipped(not windows)");
    0
}

/// 退出守护的动作：先 worker（采集），再 WebView2（profile）。
fn kill_own_children() {
    // 先杀采集 worker：它是唯一可能卡在内核的进程；杀掉后主进程退出不再等它。
    kill_children_of(std::process::id(), "loy-showdown-desktop.exe", "guard.worker_kill");
    kill_children_of(std::process::id(), "msedgewebview2.exe", "guard.webview_kill");
}

/// 当前进程内核级终止（绕过 ExitProcess 的用户态析构链）。
fn terminate_self() {
    #[cfg(windows)]
    unsafe {
        use windows::Win32::System::Threading::{GetCurrentProcess, TerminateProcess};
        let _ = TerminateProcess(GetCurrentProcess(), 0);
    }
    // 非 Windows / TerminateProcess 失败：退回标准退出（best effort）。
    std::process::exit(0);
}

/// 启动孤儿清理（ADR-449 D3）：上一实例 pid 仍驻留 ⇒ 终止其 WebView2 子进程。
///
/// 判据 = `run_state.pid` + `pid_alive`（terminating 僵尸同样算驻留）。
/// `multi_instance=true`（`--multi-instance` / `LOY_MULTI_INSTANCE=1`）时跳过，
/// 不误杀真双开的对方 WebView2。
///
/// 返回清理个数。
pub fn cleanup_previous_instance_webviews(multi_instance: bool) -> usize {
    if multi_instance {
        crate::exit_trace::trace("zombie_cleanup.skip", "multi_instance");
        return 0;
    }
    let Some(prev) = crate::crash_forensics::previous_session_pid() else {
        return 0;
    };
    if prev == std::process::id() || !crate::exit_trace::pid_alive(prev) {
        return 0;
    }
    #[cfg(windows)]
    {
        // 上一实例的两个子进程都可能残留：采集 worker（可能卡内核）与 WebView2（占 profile）。
        // 顺序：先 worker，再 webview；两者都只按「父进程 = prev」过滤。
        let worker_killed =
            kill_children_of(prev, "loy-showdown-desktop.exe", "zombie_cleanup.worker");
        let webview_killed =
            kill_children_of(prev, "msedgewebview2.exe", "zombie_cleanup.webview");
        let killed = worker_killed + webview_killed;
        if killed > 0 {
            log::warn!(
                target: "loy::assistant",
                "[zombie-cleanup] 上一实例 pid={prev} 未退干净：已终止 worker×{worker_killed} + WebView2×{webview_killed}（释放 profile，防本次白屏）"
            );
        }
        return killed;
    }
    #[cfg(not(windows))]
    {
        let _ = prev;
        0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 仅为保持模块可测结构：不单测 `arm()`——它会启动 4s/6s 真实守护并
    /// `TerminateProcess(self)`，在 `cargo test` 进程内会杀掉测试宿主。
    /// 行为验证放实机（ADR-449 §5 V1–V4）。
    #[test]
    fn guard_env_default_on() {
        // 默认（未设 LOY_EXIT_GUARD）应为启用；显式 0 才关闭。
        if std::env::var("LOY_EXIT_GUARD").is_err() {
            assert!(guard_enabled());
        }
    }
}
