//! 一键日志包（ADR-365）：把「运行日志尾部 + 构建身份 + 最近一局账本 + 🐞 报错快照」
//! 打成一个 zip 上传服务端，返回上传编号；开发机用 `tools/support/pull_logs.py` 拉取。
//!
//! 为什么在 Rust 侧打包（而不是 webview）：
//! - 日志/账本/快照都在本机文件系统，前端按 L1-013 不得直接读盘；
//! - 日志可能 20MB 级，webview 里 `zipStore` 是 store-only（不压缩）且全内存，会放大 5~10 倍；
//! - `zip`/`sha2`/`reqwest` 已在账本上传链上（`battle_ledger_upload`），复用零新增依赖面。
//!
//! 纪律：
//! - **脱敏在客户端完成**（与前端 `sanitizeLogText` 同五条规则）；服务端只存证不解析；
//! - 账本默认 `include_raw=false`（raw 协议帧可能含会话令牌，ADR-172）；
//! - 上传失败**保留本地 zip** 并把路径回给前端（用户可手动发出，不静默丢证据）；
//! - 日志尾部选取与 `assistant_log_tail` 同一实现（本模块 `read_log_window`），避免两套口径。

use std::fs;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{PathBuf};
use std::sync::OnceLock;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde_json::json;
use sha2::{Digest, Sha256};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

/// 日志窗口默认上限（压缩前）：20MB。本机实测 assistant.log 可达 70MB+，
/// 整份上传既慢又没必要——报障只需要事发前后的窗口。
pub const DEFAULT_LOG_MAX_BYTES: usize = 20 * 1024 * 1024;
/// 单包硬上限（与服务端 `MAX_ARCHIVE_BYTES` 32MB 对齐；留足 multipart 余量）。
pub const MAX_LOG_MAX_BYTES: usize = 32 * 1024 * 1024;
/// 附属小文件（boot.log / run_history.log / run_state.json）各自上限。
const AUX_FILE_MAX_BYTES: usize = 2 * 1024 * 1024;
/// 🐞 报错快照上限（结构化 JSON，通常几十 KB）。
const SNAPSHOT_MAX_BYTES: usize = 5 * 1024 * 1024;
/// 账本导出暂存目录（与上传 zip 分开，便于失败后排查）。
const STAGING_DIR: &str = "loy_showdown_logs_upload";

/// 一次日志窗口读取结果（与 `assistant_log_tail` 同源）。
pub struct LogWindow {
    /// 最新（mtime 最大）的日志文件路径。
    pub newest_path: PathBuf,
    /// 参与拼接的日志文件（副作用留痕/清单用）。
    pub files: Vec<PathBuf>,
    /// 拼接后的文本（时间正序：旧 → 新）。
    pub text: String,
    /// 实际读取字节数。
    pub bytes: usize,
    /// 是否截过头（只取了尾部）。
    pub truncated: bool,
    /// 最新文件距今秒数（stale 判据与 `assistant_log_tail` 一致：> 30min）。
    pub age_sec: u64,
}

/// 读取 `logs_dir()` 下 `assistant*.log` 的尾部窗口（新→旧累加到 `max_bytes`，返回时间正序）。
///
/// 与 `assistant_log_tail` 的差异仅在返回类型（这里给结构化字段，命令层自己拼 JSON），
/// 文件筛选/排序/截断语义完全一致。
pub fn read_log_window(max_bytes: usize) -> Result<LogWindow, String> {
    let max = max_bytes.clamp(4 * 1024, MAX_LOG_MAX_BYTES);
    let dir = crate::storage::logs_dir();
    let mut files: Vec<(SystemTime, PathBuf)> = Vec::new();
    let entries = fs::read_dir(&dir).map_err(|e| format!("读取日志目录失败: {e}"))?;
    for e in entries.flatten() {
        let path = e.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with("assistant") || !name.ends_with(".log") {
            continue;
        }
        if let Ok(meta) = e.metadata() {
            if meta.len() == 0 {
                continue;
            }
            files.push((meta.modified().unwrap_or(UNIX_EPOCH), path));
        }
    }
    files.sort_by(|a, b| b.0.cmp(&a.0));
    if files.is_empty() {
        return Err("日志文件尚未生成（本次启动可能还没有日志）".to_string());
    }
    let newest_path = files[0].1.clone();
    let newest_mtime = files[0].0;
    let age_sec = SystemTime::now()
        .duration_since(newest_mtime)
        .map(|d| d.as_secs())
        .unwrap_or(0);

    let mut remaining = max;
    let mut chunks: Vec<Vec<u8>> = Vec::new();
    let mut truncated = false;
    for (_mtime, path) in &files {
        if remaining == 0 {
            break;
        }
        let len = fs::metadata(path).map(|m| m.len()).unwrap_or(0);
        let start = len.saturating_sub(remaining as u64);
        if start > 0 {
            truncated = true;
        }
        let mut f = fs::File::open(path).map_err(|e| format!("打开日志失败: {e}"))?;
        f.seek(SeekFrom::Start(start))
            .map_err(|e| format!("日志定位失败: {e}"))?;
        let mut buf = Vec::with_capacity((len - start).min(remaining as u64) as usize);
        f.read_to_end(&mut buf)
            .map_err(|e| format!("读取日志失败: {e}"))?;
        remaining = remaining.saturating_sub(buf.len());
        chunks.push(buf);
    }
    // files 是新→旧，chunks 同序；反转拼成时间正序（旧→新）。
    chunks.reverse();
    let mut out = Vec::new();
    for c in chunks {
        out.extend_from_slice(&c);
    }
    let bytes = out.len();
    Ok(LogWindow {
        newest_path,
        files: files.into_iter().map(|(_, p)| p).collect(),
        text: String::from_utf8_lossy(&out).to_string(),
        bytes,
        truncated,
        age_sec,
    })
}

/// 脱敏规则（与前端 `assistantBattleMirror.sanitizeLogText` **同五条**；改一处必须同步另一处）。
fn sanitizer() -> &'static [(regex::Regex, &'static str)] {
    static RULES: OnceLock<Vec<(regex::Regex, &'static str)>> = OnceLock::new();
    RULES.get_or_init(|| {
        vec![
            // Bearer <token>
            (
                regex::Regex::new(r"(?i)(Bearer\s+)[A-Za-z0-9._~+/=-]{10,}").expect("bearer re"),
                "${1}***",
            ),
            // JWT（eyJ...）
            (
                regex::Regex::new(r"\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b")
                    .expect("jwt re"),
                "***JWT***",
            ),
            // key=value 形态的凭据
            (
                regex::Regex::new(
                    r#"(?i)\b(access_token|refresh_token|token|password|passwd|secret|api_key|authorization)=([^&\s"']+)"#,
                )
                .expect("kv secret re"),
                "${1}=***",
            ),
            // key=1234 形态的身份键
            (
                regex::Regex::new(
                    r"(?i)\b(playerId|player_id|uin|roleId|role_id|accountId|account_id|f13|qq)=([0-9]{4,})",
                )
                .expect("kv identity re"),
                "${1}=***",
            ),
            // JSON 形态的身份键："uin": 12345678
            (
                regex::Regex::new(
                    r#""(playerId|player_id|uin|roleId|role_id|accountId|account_id|f13|qq)"\s*:\s*"?-?[0-9]{4,}"?"#,
                )
                .expect("json identity re"),
                "\"${1}\":***",
            ),
        ]
    })
}

/// 日志/快照文本脱敏（展示名、精灵名、技能名保留——排障需要）。
pub fn sanitize_log_text(text: &str) -> String {
    let mut out = text.to_string();
    for (re, replacement) in sanitizer() {
        out = re.replace_all(&out, *replacement).into_owned();
    }
    out
}

/// 取 `logs_dir()` 下某附属文件（截到 `limit` 字节；不存在/不可读 ⇒ None）。
fn read_aux(name: &str, limit: usize) -> Option<Vec<u8>> {
    let path = crate::storage::logs_dir().join(name);
    let mut f = fs::File::open(&path).ok()?;
    let len = f.metadata().ok()?.len();
    if len > limit as u64 {
        f.seek(SeekFrom::Start(len - limit as u64)).ok()?;
    }
    let mut buf = Vec::new();
    f.read_to_end(&mut buf).ok()?;
    Some(buf)
}

/// 最新 🐞 报错快照（`temp_dir/loy_showdown_reports/issue_<epochms>.json`，按文件名时间戳取最新）。
pub fn latest_bug_snapshot() -> Option<PathBuf> {
    let dir = crate::storage::temp_dir().join("loy_showdown_reports");
    let mut best: Option<(u64, PathBuf)> = None;
    for entry in fs::read_dir(dir).ok()?.flatten() {
        let path = entry.path();
        let Some(name) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if !name.starts_with("issue_") || !name.ends_with(".json") {
            continue;
        }
        let stamp = name
            .trim_start_matches("issue_")
            .trim_end_matches(".json")
            .parse::<u64>()
            .unwrap_or(0);
        if best.as_ref().map(|(b, _)| stamp > *b).unwrap_or(true) {
            best = Some((stamp, path));
        }
    }
    best.map(|(_, p)| p)
}

fn epoch_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// 上传编号：`<epochms>_<6hex>`（时间可读 + 尾部随机度防同毫秒碰撞）。
pub fn new_upload_id() -> String {
    let ms = epoch_millis();
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.subsec_nanos())
        .unwrap_or(0);
    let mix = (ms as u32)
        .wrapping_mul(2654435761)
        .wrapping_add(std::process::id())
        .wrapping_add(nanos);
    format!("{ms}_{:06x}", mix & 0xFF_FFFF)
}

/// 打包选项（命令层从参数映射）。
#[derive(Debug, Clone)]
pub struct LogBundleOptions {
    pub note: String,
    pub source: String,
    /// 前端传入的展示版本（`DESKTOP_APP_VERSION`）；空则回落 `CARGO_PKG_VERSION`。
    pub app_version: String,
    pub build_id: String,
    pub include_ledger: bool,
    pub include_snapshot: bool,
    pub log_max_bytes: usize,
}

/// 打包结果（上传成功/失败都要有，好让前端回显编号或本地路径）。
pub struct LogBundleInfo {
    pub path: PathBuf,
    pub upload_id: String,
    pub sha256: String,
    pub size: u64,
    pub files: Vec<String>,
    pub log_bytes: usize,
    pub truncated: bool,
    pub ledger_id: Option<String>,
    pub ledger_note: Option<String>,
    pub snapshot_included: bool,
    pub created_at: String,
}

fn add_bytes(
    zip: &mut ZipWriter<fs::File>,
    name: &str,
    bytes: &[u8],
) -> Result<(), String> {
    let opts = SimpleFileOptions::default()
        .compression_method(CompressionMethod::Deflated)
        .unix_permissions(0o644);
    zip.start_file(name, opts)
        .map_err(|e| format!("写入 zip 条目失败（{name}）：{e}"))?;
    zip.write_all(bytes)
        .map_err(|e| format!("写入 zip 内容失败（{name}）：{e}"))
}

/// 打包日志包（纯本地，不联网；返回 zip 路径与清单）。
pub fn pack_bundle(opts: &LogBundleOptions) -> Result<LogBundleInfo, String> {
    let staging = crate::storage::temp_dir().join(STAGING_DIR);
    fs::create_dir_all(&staging).map_err(|e| format!("创建日志包暂存目录失败：{e}"))?;
    let upload_id = new_upload_id();
    let zip_path = staging.join(format!("{upload_id}.zip"));
    let _ = fs::remove_file(&zip_path);

    let mut files: Vec<String> = Vec::new();

    // ① 日志窗口（唯一必需的证据；缺失时仍出包，但 meta 显式记录缺失原因）。
    let (log_text, log_bytes, truncated, log_error, log_files) =
        match read_log_window(opts.log_max_bytes) {
            Ok(w) => (
                sanitize_log_text(&w.text),
                w.bytes,
                w.truncated,
                None::<String>,
                w.files
                    .iter()
                    .map(|p| p.to_string_lossy().to_string())
                    .collect::<Vec<_>>(),
            ),
            Err(e) => (String::new(), 0, false, Some(e), Vec::new()),
        };

    // ② 最近一局账本（可选；无账本/导出失败不阻断）。
    let mut ledger_id: Option<String> = None;
    let mut ledger_note: Option<String> = None;
    let mut ledger_zip_bytes: Option<Vec<u8>> = None;
    if opts.include_ledger {
        let ledger_staging = staging.join(format!("{upload_id}_ledger"));
        match crate::assistant_protocol_capture::ledger::export_zip(&ledger_staging, None, false) {
            Ok(info) => {
                match fs::read(&info.path) {
                    Ok(bytes) => {
                        ledger_id = Some(info.ledger_id.clone());
                        ledger_zip_bytes = Some(bytes);
                    }
                    Err(e) => ledger_note = Some(format!("账本 zip 读取失败：{e}")),
                }
            }
            Err(e) => ledger_note = Some(e),
        }
    }

    // ③ 最新 🐞 快照（可选；脱敏后原样带上）。
    let mut snapshot_name: Option<String> = None;
    let mut snapshot_bytes: Option<Vec<u8>> = None;
    if opts.include_snapshot {
        if let Some(path) = latest_bug_snapshot() {
            match fs::read(&path) {
                Ok(bytes) if bytes.len() <= SNAPSHOT_MAX_BYTES => {
                    let name = path
                        .file_name()
                        .map(|n| n.to_string_lossy().to_string())
                        .unwrap_or_else(|| "issue.json".to_string());
                    snapshot_bytes = Some(sanitize_log_text(&String::from_utf8_lossy(&bytes)).into_bytes());
                    snapshot_name = Some(name);
                }
                Ok(_) => ledger_note = Some("🐞 快照超过 5MB，未包含".to_string()),
                Err(e) => ledger_note = Some(format!("🐞 快照读取失败：{e}")),
            }
        }
    }

    let info = crate::assistant_protocol_capture::ledger::current_info();
    let created_at = chrono::Utc::now().to_rfc3339();
    let app_version = if opts.app_version.trim().is_empty() {
        env!("CARGO_PKG_VERSION").to_string()
    } else {
        opts.app_version.trim().to_string()
    };
    let meta = json!({
        "schema": "log_upload/v1",
        "upload_id": upload_id,
        "note": opts.note,
        "source": opts.source,
        "platform": "windows",
        "app_version": app_version,
        "build_id": opts.build_id,
        "engine_rev": info.engine_rev,
        "data_rev": info.data_rev,
        "parser_rev": info.parser_rev,
        "ledger_id": ledger_id,
        "includes": {
            "logs": log_bytes > 0,
            "ledger": ledger_zip_bytes.is_some(),
            "snapshot": snapshot_bytes.is_some(),
        },
        "redacted": true,
        "log_bytes": log_bytes,
        "truncated": truncated,
        "log_window_max_bytes": opts.log_max_bytes,
        "log_files": log_files,
        "log_error": log_error,
        "ledger_note": ledger_note,
        "created_at": created_at,
    });

    {
        let file = fs::File::create(&zip_path).map_err(|e| format!("创建日志包失败：{e}"))?;
        let mut zip = ZipWriter::new(file);
        add_bytes(&mut zip, "logs/assistant.log", log_text.as_bytes())?;
        files.push("logs/assistant.log".to_string());
        for (name, entry) in [
            ("boot.log", "logs/boot.log"),
            ("run_history.log", "logs/run_history.log"),
            ("run_state.json", "logs/run_state.json"),
        ] {
            if let Some(bytes) = read_aux(name, AUX_FILE_MAX_BYTES) {
                let text = sanitize_log_text(&String::from_utf8_lossy(&bytes));
                add_bytes(&mut zip, entry, text.as_bytes())?;
                files.push(entry.to_string());
            }
        }
        add_bytes(
            &mut zip,
            "meta/report_meta.json",
            serde_json::to_vec_pretty(&meta).unwrap_or_default().as_slice(),
        )?;
        files.push("meta/report_meta.json".to_string());
        if let (Some(name), Some(bytes)) = (&snapshot_name, &snapshot_bytes) {
            let entry = format!("snapshot/{name}");
            add_bytes(&mut zip, &entry, bytes)?;
            files.push(entry);
        }
        if let (Some(id), Some(bytes)) = (&ledger_id, &ledger_zip_bytes) {
            let entry = format!("battle_ledger/{id}.zip");
            add_bytes(&mut zip, &entry, bytes)?;
            files.push(entry);
        }
        zip.finish().map_err(|e| format!("封包失败：{e}"))?;
    }

    let bytes = fs::read(&zip_path).map_err(|e| format!("读取日志包失败：{e}"))?;
    let mut hasher = Sha256::new();
    hasher.update(&bytes);
    Ok(LogBundleInfo {
        path: zip_path,
        upload_id,
        sha256: hex::encode(hasher.finalize()),
        size: bytes.len() as u64,
        files,
        log_bytes,
        truncated,
        ledger_id,
        ledger_note,
        snapshot_included: snapshot_name.is_some(),
        created_at,
    })
}

/// 上传日志包（成功删本地 zip；失败保留并把路径带回错误信息）。
pub async fn upload_bundle(
    info: &LogBundleInfo,
    options: &LogBundleOptions,
    api_base: &str,
    access_token: &str,
) -> Result<String, String> {
    use reqwest::multipart::{Form, Part};

    let parsed = reqwest::Url::parse(api_base).map_err(|e| format!("api_base 非法：{e}"))?;
    if !matches!(parsed.scheme(), "http" | "https") {
        return Err("api_base 只允许 http/https".to_string());
    }
    let bytes = fs::read(&info.path).map_err(|e| format!("读取日志包失败：{e}"))?;
    let meta = json!({
        "schema": "log_upload/v1",
        "upload_id": info.upload_id,
        "sha256": info.sha256,
        "size": info.size,
        "note": options.note,
        "source": options.source,
        "platform": "windows",
        "app_version": if options.app_version.trim().is_empty() {
            env!("CARGO_PKG_VERSION").to_string()
        } else {
            options.app_version.trim().to_string()
        },
        "build_id": options.build_id,
        "ledger_id": info.ledger_id,
        "includes": {
            "logs": info.log_bytes > 0,
            "ledger": info.ledger_id.is_some(),
            "snapshot": info.snapshot_included,
        },
        "redacted": true,
        "log_bytes": info.log_bytes,
        "truncated": info.truncated,
        "created_at": info.created_at,
    });
    let part = Part::bytes(bytes)
        .file_name(format!("{}.zip", info.upload_id))
        .mime_str("application/zip")
        .map_err(|e| format!("multipart 构造失败：{e}"))?;
    let form = Form::new()
        .part("archive", part)
        .text("meta", meta.to_string());
    let url = format!("{}/log-uploads", api_base.trim_end_matches('/'));
    let client = reqwest::Client::builder()
        // 32MB 包在慢上行链路上可能超过 3 分钟。
        .timeout(Duration::from_secs(300))
        .build()
        .map_err(|e| format!("HTTP 客户端失败：{e}"))?;
    let resp = client
        .post(&url)
        .bearer_auth(access_token)
        .multipart(form)
        .send()
        .await
        .map_err(|e| {
            format!(
                "上传失败：{e}（本地包已保留：{}）",
                info.path.to_string_lossy()
            )
        })?;
    let status = resp.status();
    let body = resp.text().await.unwrap_or_default();
    if !status.is_success() {
        return Err(format!(
            "上传失败 HTTP {}：{}（本地包已保留：{}）",
            status.as_u16(),
            body,
            info.path.to_string_lossy()
        ));
    }
    let _ = fs::remove_file(&info.path);
    Ok(serde_json::json!({
        "ok": true,
        "status": status.as_u16(),
        "uploadId": info.upload_id,
        "size": info.size,
        "sha256": info.sha256,
        "files": info.files,
        "logBytes": info.log_bytes,
        "truncated": info.truncated,
        "ledgerId": info.ledger_id,
        "ledgerNote": info.ledger_note,
        "snapshotIncluded": info.snapshot_included,
        "server": body,
    })
    .to_string())
}

/// 前端「上传日志」按钮的 Tauri 命令（Windows）。
#[tauri::command]
pub async fn assistant_logs_upload(
    note: Option<String>,
    source: Option<String>,
    include_ledger: Option<bool>,
    include_snapshot: Option<bool>,
    app_version: Option<String>,
    build_id: Option<String>,
    log_max_bytes: Option<usize>,
    api_base: String,
    access_token: String,
) -> Result<String, String> {
    let options = LogBundleOptions {
        note: note.unwrap_or_default().chars().take(500).collect(),
        source: source.unwrap_or_else(|| "unknown".to_string()),
        app_version: app_version.unwrap_or_default(),
        build_id: build_id.unwrap_or_default(),
        include_ledger: include_ledger.unwrap_or(true),
        include_snapshot: include_snapshot.unwrap_or(true),
        log_max_bytes: log_max_bytes
            .unwrap_or(DEFAULT_LOG_MAX_BYTES)
            .clamp(1024 * 1024, MAX_LOG_MAX_BYTES),
    };
    let pack_opts = options.clone();
    let info = tauri::async_runtime::spawn_blocking(move || pack_bundle(&pack_opts))
        .await
        .map_err(|e| format!("打包线程失败：{e}"))??;
    log::info!(
        target: "loy::assistant",
        "[log-upload] 打包完成 {} {}KB files={} ledger={:?}",
        info.upload_id,
        info.size / 1024,
        info.files.len(),
        info.ledger_id
    );
    upload_bundle(&info, &options, &api_base, &access_token).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sanitize_redacts_tokens_but_keeps_pet_names() {
        let raw = "req Authorization: Bearer abcdefghijklmnop1234 \
                   token=SECRETVALUE uin=907128850 \
                   {\"playerId\": 12345678, \"petName\":\"布灵布灵\"} \
                   eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop";
        let out = sanitize_log_text(raw);
        assert!(!out.contains("abcdefghijklmnop1234"), "Bearer 值必须打码");
        assert!(!out.contains("SECRETVALUE"), "token= 值必须打码");
        assert!(!out.contains("907128850"), "uin= 值必须打码");
        assert!(!out.contains("12345678"), "JSON playerId 必须打码");
        assert!(out.contains("布灵布灵"), "精灵名必须保留（排障需要）");
        assert!(out.contains("***JWT***"), "JWT 必须整体打码");
    }

    #[test]
    fn upload_id_shape_is_stable() {
        let a = new_upload_id();
        let b = new_upload_id();
        assert_eq!(a.len(), 13 + 1 + 6, "epochms(13)_hex(6)");
        assert!(a.split('_').all(|p| !p.is_empty()));
        assert_ne!(a, b, "同毫秒也要有区分度（nanos/pid 混入）");
        // 服务端 `safe_component` 只放行 ASCII 字母数字与 `-_.`——编号必须满足。
        assert!(a
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '-' | '_' | '.')));
    }
}
