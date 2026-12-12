//! 闪退取证（2026-10-31 用户报「点击反馈后闪退」后补）。
//!
//! **实际实现效果**（写清行为，避免以后靠猜）：
//! 1. `logs/panic.log`：任何线程 panic 都追加一行（时间戳 / 线程名 / payload / 文件:行:列），
//!    同时 `log::error!` 进主日志 `assistant.log`；默认 hook 的 stderr 行为保持不变。
//! 2. `logs/run_state.json`：进程启动即写 `clean=false`，此后每 30s 刷新 `last_seen_ms`
//!    （写临时文件 + rename 原子替换）；**正常退出**（RunEvent::Exit / 已知的主动重启点）
//!    改写 `clean=true` + `exit_code` + `exit_at_ms` + `exit_reason`。
//! 3. 下次启动读取上一次的 run_state，把结论以 `[forensics]` 前缀写进启动日志：
//!    - `clean=false` 且 panic.log 在「上次运行窗口」内有记录 ⇒ **panic 崩溃**（看 panic.log）；
//!    - `clean=false` 且无 panic 记录 ⇒ **被外部终止**（taskkill / 构建脚本 Stop-Process /
//!      断电 / 杀软），不是应用崩溃；
//!    - `clean=true` ⇒ 正常退出（退出码与 reason 见 run_state.json）。
//!
//! 边界（不变量）：
//! - 只做取证，不改变任何业务行为；所有写盘失败静默（取证不得影响运行，L1-016）。
//! - `install()` 必须在 `storage::init_from_boot()` **之后**调用——本模块首次写盘时解析
//!   日志目录，早于存储布局定稿会读到默认布局（ADR-182 存储根会指错地方）；为此
//!   `dir()` 在布局未定稿时退回引导目录，双保险。
//! - 心跳线程与 `mark_exit()` 共用同一把锁，退出标记不会被心跳覆盖回 `clean=false`。

use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::Duration;

use serde::{Deserialize, Serialize};

const PANIC_LOG: &str = "panic.log";
const RUN_STATE: &str = "run_state.json";
/// 心跳周期：既是「上次进程活到几点」的精度，也是文件写盘频率（30s 一次 ≈ 无关痛痒）。
const HEARTBEAT_SECS: u64 = 30;

/// 上一次运行留下的状态（启动时读一次，`report_previous_run()` 输出结论）。
static PREV_RUN: OnceLock<Option<RunState>> = OnceLock::new();
/// 本次运行的共享状态（心跳线程刷新 `last_seen_ms`，退出路径写 `clean`）。
static STATE: OnceLock<Mutex<RunState>> = OnceLock::new();
static INSTALLED: AtomicBool = AtomicBool::new(false);

/// run_state.json 的落盘结构（字段缺省全部可缺省：老文件/半截文件按默认值解析）。
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(default)]
struct RunState {
    schema: u32,
    pid: u32,
    app_version: String,
    started_at_ms: u64,
    last_seen_ms: u64,
    /// false = 还没走到任何正常退出路径（崩溃 / 被杀 都停在这里）。
    clean: bool,
    exit_code: Option<i32>,
    exit_at_ms: Option<u64>,
    /// 退出原因标签（`exit_requested` / `tray_exit` / `npcap_repair` …）。
    exit_reason: Option<String>,
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 取证目录：布局已定稿 ⇒ 跟随存储根（`<root>\logs`）；未定稿 ⇒ 引导目录下的 logs。
pub(crate) fn dir() -> PathBuf {
    if crate::storage::is_initialized() {
        crate::storage::logs_dir()
    } else {
        crate::storage::bootstrap_dir().join("logs")
    }
}

/// 追加一行（失败静默；文件超过 1MB 时先截断，避免无限增长）。
fn append_line(path: &Path, line: &str) {
    let _ = std::fs::create_dir_all(path.parent().unwrap_or(Path::new(".")));
    if path.metadata().map(|m| m.len() > 1024 * 1024).unwrap_or(false) {
        let _ = std::fs::write(path, b"");
    }
    if let Ok(mut f) = std::fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(path)
    {
        let _ = writeln!(f, "{line}");
    }
}

fn read_state() -> Option<RunState> {
    let raw = std::fs::read_to_string(dir().join(RUN_STATE)).ok()?;
    serde_json::from_str(&raw).ok()
}

/// 原子写：先写 `.tmp` 再 rename（Windows 的 `rename` 会替换已存在目标），
/// 半截文件不会成为「最终状态」；失败时退回直接写。
fn write_state(state: &RunState) {
    let path = dir().join(RUN_STATE);
    let _ = std::fs::create_dir_all(path.parent().unwrap_or(Path::new(".")));
    let Ok(raw) = serde_json::to_string_pretty(state) else {
        return;
    };
    let tmp = path.with_extension("json.tmp");
    if std::fs::write(&tmp, raw.as_bytes()).is_ok() && std::fs::rename(&tmp, &path).is_ok() {
        return;
    }
    let _ = std::fs::write(&path, raw.as_bytes());
}

fn append_history(line: &str) {
    append_line(&dir().join("run_history.log"), line);
}

/// 上一次运行的 pid（无记录 ⇒ None）。ADR-449 D3 启动孤儿清理的唯一判据来源。
pub fn previous_session_pid() -> Option<u32> {
    PREV_RUN.get().and_then(|v| v.as_ref()).map(|s| s.pid)
}

/// 安装取证（幂等）。`app_version` 只用于 run_state/history 里对齐「哪个构建崩的」。
///
/// 调用点必须晚于 `storage::init_from_boot()`（见模块头「边界」）。
pub fn install(app_version: &str) {
    if INSTALLED.swap(true, Ordering::SeqCst) {
        return;
    }
    let _ = PREV_RUN.set(read_state());
    let started = now_ms();
    let state = RunState {
        schema: 1,
        pid: std::process::id(),
        app_version: app_version.to_string(),
        started_at_ms: started,
        last_seen_ms: started,
        clean: false,
        ..Default::default()
    };
    write_state(&state);
    let _ = STATE.set(Mutex::new(state));
    append_history(&format!(
        "[{started}] start pid={} version={app_version}",
        std::process::id()
    ));
    // ADR-449 D2：启动阶段进 exit_trace（与退出链同一本过程账；argv 用于区分 --multi-instance 等）。
    let argv = std::env::args().skip(1).collect::<Vec<_>>().join(" ");
    crate::exit_trace::trace_kv(
        "boot",
        &[
            ("version", app_version.to_string()),
            ("argv", if argv.is_empty() { "-".into() } else { argv }),
        ],
    );
    install_panic_hook();
    start_heartbeat();
}

fn install_panic_hook() {
    let prev_hook = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        let thread = std::thread::current();
        let name = thread.name().unwrap_or("<unnamed>");
        let payload = if let Some(s) = info.payload().downcast_ref::<&str>() {
            (*s).to_string()
        } else if let Some(s) = info.payload().downcast_ref::<String>() {
            s.clone()
        } else {
            "<non-string payload>".to_string()
        };
        let loc = info
            .location()
            .map(|l| format!("{}:{}:{}", l.file(), l.line(), l.column()))
            .unwrap_or_else(|| "<unknown>".to_string());
        let line = format!(
            "[{}] pid={} thread={name} at {loc} panic={payload}",
            now_ms(),
            std::process::id()
        );
        append_line(&dir().join(PANIC_LOG), &line);
        log::error!(target: "loy::panic", "{line}");
        prev_hook(info);
    }));
}

/// 心跳：每 30s 刷新 `last_seen_ms`。进程被强杀后，这个字段就是「最后活着的时间」，
/// 把死亡时刻从「日志断流」收紧到 ≤30s 精度；正常退出后停止（clean 已置位）。
fn start_heartbeat() {
    std::thread::Builder::new()
        .name("forensics-heartbeat".to_string())
        .spawn(|| loop {
            std::thread::sleep(Duration::from_secs(HEARTBEAT_SECS));
            let Some(lock) = STATE.get() else { return };
            let mut s = lock.lock().unwrap_or_else(|e| e.into_inner());
            if s.clean {
                return;
            }
            s.last_seen_ms = now_ms();
            write_state(&s);
        })
        .ok();
}

/// 上次运行的结论（在 `setup` 里调用：此时日志插件已注册，结论能进主日志）。
pub fn report_previous_run() {
    let Some(prev) = PREV_RUN.get().and_then(|v| v.as_ref()) else {
        log::info!(target: "loy::assistant", "[forensics] 无上次运行记录（首次运行或旧版本未生成）");
        return;
    };
    let uptime = prev.last_seen_ms.saturating_sub(prev.started_at_ms);
    if prev.clean {
        log::info!(
            target: "loy::assistant",
            "[forensics] 上次运行正常退出：pid={} version={} 存活={}s reason={:?} code={:?}",
            prev.pid,
            prev.app_version,
            uptime / 1000,
            prev.exit_reason,
            prev.exit_code
        );
        // ADR-449 D3：`clean=true` 只代表「退出入口被点过」，**不证明进程真的退了**。
        // 上次 pid 仍驻留（1 线程 Executive 的 terminating 僵尸同样算驻留）⇒ 记录证据。
        // 批 0 只记录不清理；批 1 起由启动孤儿清理接管（此处保持只读，避免两处动作）。
        if crate::exit_trace::pid_alive(prev.pid) {
            let kids = crate::exit_trace::list_children(prev.pid, "msedgewebview2.exe");
            let pids = kids
                .iter()
                .map(|c| c.pid.to_string())
                .collect::<Vec<_>>()
                .join(",");
            let pids_label = if pids.is_empty() {
                "-".to_string()
            } else {
                pids.clone()
            };
            crate::exit_trace::trace_kv(
                "zombie_audit",
                &[
                    ("previous_pid", prev.pid.to_string()),
                    ("reason", prev.exit_reason.clone().unwrap_or_else(|| "-".into())),
                    ("webview_count", kids.len().to_string()),
                    ("webview_pids", pids_label),
                ],
            );
            log::warn!(
                target: "loy::assistant",
                "[zombie-audit] 上次退出记录 clean=true 但 pid={} 仍驻留（僵尸/残留）：reason={:?} webview 子进程 {} 个{} —— 这正是「关旧实例后新实例白屏」的来源（ADR-449 D3）",
                prev.pid,
                prev.exit_reason,
                kids.len(),
                if pids.is_empty() { String::new() } else { format!("：[{pids}]") }
            );
        }
        return;
    }
    // 未置 clean：区分「panic 崩溃」与「外部终止」——panic.log 的 mtime 落在上次运行窗口内即判 panic。
    let panic_mtime_ms = std::fs::metadata(dir().join(PANIC_LOG))
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64);
    if panic_recorded_since(panic_mtime_ms, prev.started_at_ms) {
        log::warn!(
            target: "loy::assistant",
            "[forensics] 上次运行**崩溃**：pid={} version={} 存活≈{}s，panic.log 有本次运行窗口内的记录（末行即原因）",
            prev.pid,
            prev.app_version,
            uptime / 1000
        );
        // ADR-472 D4：崩溃上报走验证探针队列（同通道上传诊断；panic hook 本身仍只写本地，
        // 网络永远不出现在崩溃路径上）。
        let panic_tail = std::fs::read_to_string(dir().join(PANIC_LOG))
            .map(|t| {
                let tail: Vec<&str> = t.lines().rev().take(1).collect();
                tail.first().copied().unwrap_or("-").to_string()
            })
            .unwrap_or_else(|_| "-".to_string());
        crate::verify_probe_queue::record(
            "crash_report",
            serde_json::json!({
                "layer": "crash",
                "kind": "panic_crash",
                "pid": prev.pid,
                "version": prev.app_version,
                "uptime_s": uptime / 1000,
                "panic_tail": panic_tail,
            }),
        );
    } else {
        log::warn!(
            target: "loy::assistant",
            "[forensics] 上次运行**被外部终止**：pid={} version={} 最后心跳={}（存活≈{}s），无 panic 记录、无正常退出标记 \
             —— 常见于 taskkill / 构建脚本 Stop-Process / 断电 / 杀软隔离，不是应用崩溃",
            prev.pid,
            prev.app_version,
            prev.last_seen_ms,
            uptime / 1000
        );
    }
}

/// panic.log 的最后写入时间是否落在「上次运行窗口」内（纯函数，便于单测）。
///
/// `None` = 文件不存在/时间不可读 ⇒ 判「无 panic 记录」（宁可归因为外部终止，也不臆断崩溃）。
fn panic_recorded_since(panic_mtime_ms: Option<u64>, started_at_ms: u64) -> bool {
    panic_mtime_ms.map(|t| t >= started_at_ms).unwrap_or(false)
}

/// 标记正常退出（幂等；可重复调用）。`reason` 是稳定标签，便于 grep 与聚类：
/// `exit_requested`（事件循环收尾）/ `tray_exit` / `close_behavior_exit` / `npcap_repair` …
///
/// ADR-449：**trace 每步都写**（不受下方 `clean` 幂等影响）。2026-12-03 实机定案——
/// 旧实现 `if s.clean { return; }` 会把 `exit_requested`/`exit`/`exit_forced` 全部挡掉，
/// 导致「run_history 有 exit 记录」被误读成「进程真的退了」。
pub fn mark_exit(code: Option<i32>, reason: &str) {
    crate::exit_trace::trace_kv(
        "mark_exit",
        &[
            ("reason", reason.to_string()),
            ("code", format!("{code:?}")),
        ],
    );
    let Some(lock) = STATE.get() else {
        return;
    };
    let mut s = lock.lock().unwrap_or_else(|e| e.into_inner());
    if s.clean {
        return;
    }
    let at = now_ms();
    s.clean = true;
    s.exit_code = code;
    s.exit_at_ms = Some(at);
    s.exit_reason = Some(reason.to_string());
    write_state(&s);
    append_history(&format!(
        "[{at}] exit pid={} code={code:?} reason={reason} uptime_ms={}",
        s.pid,
        at.saturating_sub(s.started_at_ms)
    ));
    log::info!(
        target: "loy::assistant",
        "[forensics] 正常退出标记：reason={reason} code={code:?}"
    );
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 结论判据：panic.log 写入时间 ≥ 上次启动时间 ⇒ 判 panic 崩溃。
    #[test]
    fn panic_window_predicate() {
        assert!(panic_recorded_since(Some(2_000), 1_000));
        assert!(panic_recorded_since(Some(1_000), 1_000)); // 同一毫秒按窗口内算
        assert!(!panic_recorded_since(Some(999), 1_000));
        // 文件不存在（None）⇒ 不臆断崩溃，按外部终止归因。
        assert!(!panic_recorded_since(None, 1_000));
    }

    /// run_state.json 字段可缺省：老版本/半截文件解析为默认值，而不是丢弃整条记录。
    #[test]
    fn run_state_tolerates_missing_fields() {
        let s: RunState = serde_json::from_str(r#"{"pid":42,"clean":false}"#).unwrap();
        assert_eq!(s.pid, 42);
        assert!(!s.clean);
        assert_eq!(s.exit_code, None);
        assert_eq!(s.exit_reason, None);
    }

    /// 完整字段往返（退出标记写盘 → 下次启动读回）。
    #[test]
    fn run_state_roundtrip() {
        let s = RunState {
            schema: 1,
            pid: 7,
            app_version: "1.0.25".to_string(),
            started_at_ms: 100,
            last_seen_ms: 200,
            clean: true,
            exit_code: Some(0),
            exit_at_ms: Some(300),
            exit_reason: Some("tray_exit".to_string()),
        };
        let raw = serde_json::to_string(&s).unwrap();
        let back: RunState = serde_json::from_str(&raw).unwrap();
        assert_eq!(back.pid, 7);
        assert!(back.clean);
        assert_eq!(back.exit_reason.as_deref(), Some("tray_exit"));
        assert_eq!(back.last_seen_ms, 200);
    }
}

