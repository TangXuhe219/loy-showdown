//! 退出/启动状态机取证（ADR-449 D2）。
//!
//! **实际实现效果**：
//! - 每次启动/退出把阶段**同步**追加到 `logs/exit_trace.log`：
//!   `<epoch_ms> pid=<pid> <stage> <detail>`；
//! - 同步写盘、失败静默（退出期 `log` crate 可能被缓冲/丢弃；取证不得影响主流程，L1-016）；
//! - 文件 >1MB 先截断（与 `run_history.log` 同口径，避免无限增长）。
//!
//! 与 `run_history.log` 的分工（不建第二本账）：
//! - `run_history`：**结论**（start / exit 一行，供人看与聚类）；
//! - `exit_trace`：**过程**（每一步，供机械判定「退出到底走到哪」）。
//!
//! 为什么不复用 `log`：2026-12-03 实机定案——`RunEvent::Exit` 之后的日志在进程
//! terminating 时可能丢失，而 `mark_exit` 的幂等早退（`if s.clean { return; }`）
//! 又挡掉了后续阶段。本模块绕过两者，只做「已发生」的同步记录。
//!
//! 边界：
//! - 只做取证，不改变任何业务行为；非 Windows 平台保留纯文件 trace（进程 API 置空）。
//! - `Install` 无需显式安装：目录每次写盘时按 `crash_forensics::dir()` 解析（与主日志同根）。

use std::io::Write;
use std::path::PathBuf;

/// 当前进程 pid（u32）。
fn pid() -> u32 {
    std::process::id()
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 取证文件（与 `run_history.log` 同目录）。
fn trace_path() -> PathBuf {
    crate::crash_forensics::dir().join("exit_trace.log")
}

/// 追加一行（同步；>1MB 先截断；失败静默）。
fn append(line: &str) {
    let path = trace_path();
    let _ = std::fs::create_dir_all(path.parent().unwrap_or(std::path::Path::new(".")));
    if path
        .metadata()
        .map(|m| m.len() > 1024 * 1024)
        .unwrap_or(false)
    {
        let _ = std::fs::write(&path, b"");
    }
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(&path)
    {
        let _ = writeln!(f, "{line}");
    }
}

/// 记录一个阶段（自动带 epoch_ms + pid）。`detail` 为空时只写阶段名。
pub fn trace(stage: &str, detail: &str) {
    let d = detail.trim();
    if d.is_empty() {
        append(&format!("[{}] pid={} {}", now_ms(), pid(), stage));
    } else {
        append(&format!("[{}] pid={} {} {}", now_ms(), pid(), stage, d));
    }
}

/// 记录一个阶段（键值对形式，便于 grep 单字段）。值中的 `|` 会被替换为 `/`。
pub fn trace_kv(stage: &str, fields: &[(&str, String)]) {
    let detail = fields
        .iter()
        .map(|(k, v)| format!("{k}={}", v.replace('|', "/")))
        .collect::<Vec<_>>()
        .join(" ");
    trace(stage, &detail);
}

// ── Windows 进程审计（批 0：只记录；批 1 起用于清理孤儿 WebView2） ──

/// 子进程信息（只保留判定所需字段）。
#[cfg(windows)]
#[derive(Debug, Clone)]
pub struct ChildProc {
    pub pid: u32,
    pub ppid: u32,
    pub exe: String,
}

/// pid 是否仍驻留（terminating 僵尸同样返回 true —— 这正是要判定的状态）。
///
/// 判据 = `OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION)` 成功 + `GetExitCodeProcess`
/// 返回 `STILL_ACTIVE`；进程已退出/无权限 ⇒ false（不臆断）。
#[cfg(windows)]
pub fn pid_alive(pid: u32) -> bool {
    use windows::Win32::Foundation::{CloseHandle, STILL_ACTIVE};
    use windows::Win32::System::Threading::{
        GetExitCodeProcess, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };
    if pid == 0 || pid == self::pid() {
        return pid == self::pid();
    }
    unsafe {
        match OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, false, pid) {
            Ok(h) => {
                let mut code = 0u32;
                let ok = GetExitCodeProcess(h, &mut code).is_ok();
                let _ = CloseHandle(h);
                ok && code == STILL_ACTIVE.0 as u32
            }
            Err(_) => false,
        }
    }
}

/// 枚举「父进程 == parent_pid 且 exe 名匹配」的子进程（默认 `msedgewebview2.exe`）。
///
/// 用 Toolhelp 快照：不读命令行、不需要管理员，失败返回空（取证不阻断启动）。
#[cfg(windows)]
pub fn list_children(parent_pid: u32, exe_filter: &str) -> Vec<ChildProc> {
    use windows::Win32::Foundation::CloseHandle;
    use windows::Win32::System::Diagnostics::ToolHelp::{
        CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W,
        TH32CS_SNAPPROCESS,
    };
    let mut out = Vec::new();
    let filter = exe_filter.to_ascii_lowercase();
    unsafe {
        let Ok(snap) = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0) else {
            return out;
        };
        let mut entry = PROCESSENTRY32W {
            dwSize: std::mem::size_of::<PROCESSENTRY32W>() as u32,
            ..Default::default()
        };
        let mut ok = Process32FirstW(snap, &mut entry).is_ok();
        while ok {
            let raw = &entry.szExeFile;
            let end = raw.iter().position(|&c| c == 0).unwrap_or(raw.len());
            let exe = String::from_utf16_lossy(&raw[..end]).to_ascii_lowercase();
            if entry.th32ParentProcessID == parent_pid && (filter.is_empty() || exe == filter) {
                out.push(ChildProc {
                    pid: entry.th32ProcessID,
                    ppid: entry.th32ParentProcessID,
                    exe,
                });
            }
            ok = Process32NextW(snap, &mut entry).is_ok();
        }
        let _ = CloseHandle(snap);
    }
    out
}

/// 记录当前进程的 WebView2 子进程清单（启动/退出各一次；批 0 只记录）。
#[cfg(windows)]
pub fn trace_webview_children(stage: &str) {
    let kids = list_children(pid(), "msedgewebview2.exe");
    let list = kids
        .iter()
        .map(|c| c.pid.to_string())
        .collect::<Vec<_>>()
        .join(",");
    trace_kv(
        stage,
        &[
            ("count", kids.len().to_string()),
            ("pids", if list.is_empty() { "-".into() } else { list }),
        ],
    );
}

/// 非 Windows：保留空实现，保证调用点跨平台可编译。
#[cfg(not(windows))]
pub fn trace_webview_children(stage: &str) {
    trace_kv(stage, &[("count", "0".into()), ("pids", "-".into())]);
}

/// 非 Windows 的 pid 存活判定（仅当前进程）。
#[cfg(not(windows))]
pub fn pid_alive(p: u32) -> bool {
    p == pid()
}

#[cfg(test)]
mod tests {
    use super::*;

    /// trace 只写文件、不得 panic；空 detail 与含 `|` 的键值都要能落。
    #[test]
    fn trace_is_infallible() {
        trace("test_stage", "");
        trace_kv("test_kv", &[("a", "x|y".to_string()), ("b", "1".to_string())]);
        // 当前进程必然存活（自身判定不依赖 OpenProcess）。
        assert!(pid_alive(std::process::id()));
    }

    /// 子进程枚举：父进程用本进程自身，只要求「不 panic + 返回结构合法」。
    #[cfg(windows)]
    #[test]
    fn list_children_smoke() {
        let v = list_children(std::process::id(), "msedgewebview2.exe");
        for c in v {
            assert_eq!(c.ppid, std::process::id());
        }
    }
}
