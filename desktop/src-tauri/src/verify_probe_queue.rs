//! 版本化验证探针队列（ADR-472 D3）。
//!
//! 为什么存在：特定条件的真实对局（如官方移除 0x3bc 后的 fallback 局）靠人肉打局
//! 不可复刻。探针在**条件可判定的位置**记事实（不判定），TS 层经诊断通道
//! （`/diagnostics/reports`）上传，`tools/verify/probe_ingest.py` 单点判定回填验证队列。
//!
//! 判定单点原则（L1-019 / ADR-472 D3）：本模块只落**事实**，禁止出现第二把尺子——
//! 检出逻辑与 CI 同一份 Rust 代码（如 fallback 边界 = `pipeline.rs` 的既有守卫）。
//!
//! 通道与语义：
//! - 写入方：采集线程（`pipeline.rs` 挂点）与 TS 面板层（`verify_probe_record` 命令）；
//!   都不碰网络（Rust 采集线程禁网络的既有口径）。
//! - 读取方：TS `verifyProbeUploader`（desktop-app）启动 + 定时 `verify_probe_drain`
//!   → 上传成功后 `verify_probe_ack`。**drain 非破坏、ack 才删**：上传失败时事实留在
//!   本地，下次重试（队列即 spool，不另造 TS localStorage 队列）。
//! - 上限 `MAX_EVENTS`：极端堆积只丢最旧的诊断事实，不无限占盘。
//!
//! 契约（与 `tools/verify/probe_ingest.py` 对齐）：
//! - `probe_id`：探针名 = `docs/verify/plan.yaml` 的 `probe_id`（如 `fallback_1316`）；
//!   `crash_report` 为保留名（崩溃上报走同一队列同一上传通道）。
//! - `facts`：事实袋；`layer` 键区分 `capture`（Rust 检出）/ `panel`（TS 检出）/
//!   `crash`（启动取证）。fingerprints 按 `probe_id+layer` 聚合，两侧不互混。

use std::fs;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

/// 队列上限（条）。探针每局至多几条；超过即丢最旧（诊断事实，不是账本事实）。
const MAX_EVENTS: usize = 200;

static QUEUE: OnceLock<Mutex<Option<ProbeQueue>>> = OnceLock::new();

fn queue_slot() -> &'static Mutex<Option<ProbeQueue>> {
    QUEUE.get_or_init(|| Mutex::new(None))
}

#[derive(Serialize, Deserialize, Clone)]
pub struct ProbeEvent {
    /// 排水利（drain 非破坏 + ack 按 uid 删）。
    pub uid: String,
    /// 探针名（= plan.yaml probe_id；`crash_report` 保留名）。
    pub probe_id: String,
    /// 事实袋；`layer` 键区分 capture / panel / crash。
    pub facts: serde_json::Value,
    /// 本地毫秒时间戳（epoch ms）。
    pub at_ms: u64,
}

struct ProbeQueue {
    path: PathBuf,
    seq: AtomicU64,
}

impl ProbeQueue {
    fn read_all(&self) -> Vec<ProbeEvent> {
        let mut text = String::new();
        if fs::File::open(&self.path)
            .and_then(|mut f| f.read_to_string(&mut text))
            .is_err()
        {
            return Vec::new();
        }
        text.lines()
            .filter_map(|l| serde_json::from_str::<ProbeEvent>(l).ok())
            .collect()
    }

    fn write_all(&self, events: &[ProbeEvent]) {
        let body = events
            .iter()
            .filter_map(|e| serde_json::to_string(e).ok())
            .collect::<Vec<_>>()
            .join("\n");
        let body = if body.is_empty() {
            String::new()
        } else {
            body + "\n"
        };
        if let Some(parent) = self.path.parent() {
            let _ = fs::create_dir_all(parent);
        }
        let ok = fs::File::create(&self.path)
            .and_then(|mut f| f.write_all(body.as_bytes()))
            .is_ok();
        if !ok {
            // 探针落盘失败绝不影响采集主链路（与账本「停写不影响采集」同口径）
            log::warn!("[verify-probe] 探针队列写盘失败（不影响采集）：{}", self.path.display());
        }
    }
}

/// 初始化队列路径。采集线程启动时调用；record/drain 也会**懒初始化**（同一路径），
/// 让崩溃上报等「先于采集线程」的写入方不必关心次序。
pub fn init(data_dir: &PathBuf) {
    let mut slot = queue_slot().lock().expect("verify_probe_queue锁中毒");
    *slot = Some(ProbeQueue {
        path: data_dir.join("verify_probes.jsonl"),
        seq: AtomicU64::new(0),
    });
}

/// 懒初始化：未显式 init 时按存储根自举（只读降级返回 None ⇒ 事实丢弃并留痕）。
fn ensure_init() -> bool {
    {
        let slot = queue_slot().lock().expect("verify_probe_queue锁中毒");
        if slot.is_some() {
            return true;
        }
    }
    if crate::storage::ensure_writable().is_err() {
        log::debug!("[verify-probe] 存储只读，探针事实不落盘");
        return false;
    }
    let dir = crate::storage::data_dir();
    init(&dir);
    true
}

/// 记一条事实。任何失败只记日志，不向调用方传播（探针是旁路，不是链路）。
pub fn record(probe_id: &str, facts: serde_json::Value) {
    if !ensure_init() {
        return;
    }
    let Ok(mut slot) = queue_slot().lock() else {
        return;
    };
    let Some(q) = slot.as_mut() else {
        return;
    };
    let at_ms = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    let seq = q.seq.fetch_add(1, Ordering::Relaxed);
    let mut events = q.read_all();
    events.push(ProbeEvent {
        uid: format!("{at_ms}-{seq}"),
        probe_id: probe_id.to_string(),
        facts,
        at_ms,
    });
    if events.len() > MAX_EVENTS {
        events.remove(0); // 丢最旧
    }
    q.write_all(&events);
}

/// 排水快照（**非破坏**：ack 前事实一直留在盘上，TS 上传失败自然重试）。
pub fn drain() -> Vec<ProbeEvent> {
    let Ok(slot) = queue_slot().lock() else {
        return Vec::new();
    };
    match slot.as_ref() {
        Some(q) => q.read_all(),
        None => Vec::new(),
    }
}

/// 按 uid 删除（TS 上传 2xx 后调用）。返回实际删除条数。
pub fn ack(uids: &[String]) -> usize {
    let Ok(mut slot) = queue_slot().lock() else {
        return 0;
    };
    let Some(q) = slot.as_mut() else {
        return 0;
    };
    let before = q.read_all();
    let kept: Vec<ProbeEvent> = before
        .iter()
        .filter(|e| !uids.iter().any(|u| u == &e.uid))
        .cloned()
        .collect();
    let removed = before.len().saturating_sub(kept.len());
    if removed > 0 {
        q.write_all(&kept);
    }
    removed
}

// ── Tauri 命令（TS 消费面；参数名单词，避开 camelCase↔snake_case 映射歧义）──

/// 排水快照（非破坏；TS 上传成功后 ack）。
#[tauri::command]
pub fn verify_probe_drain() -> Vec<ProbeEvent> {
    drain()
}

/// 按 uid 确认删除。返回实际删除条数。
#[tauri::command]
pub fn verify_probe_ack(uids: Vec<String>) -> usize {
    ack(&uids)
}

/// TS 面板层记事实（layer=panel；如 fallback 自动开局原因 / 停局闩 / 观战模式）。
#[tauri::command]
pub fn verify_probe_record(probe: String, facts: serde_json::Value) -> bool {
    record(&probe, facts);
    true
}
