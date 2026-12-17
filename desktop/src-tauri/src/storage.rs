//! ADR-182（2026-10-22）：桌面存储根目录——用户可把对局记录/日志/网页缓存搬到 D/E 盘。
//!
//! ## 三层结构
//! 1. **引导指针** `<LOCALAPPDATA>\com.loyshowdown.desktop\storage_root.json`（十几字节，永不迁移）；
//! 2. **存储根**（用户选）：`data\`（队伍/身份/账本/trace）、`cache\`（WebView2 user data）、
//!    `logs\`、`temp\`（截图/协议原始帧）；
//! 3. **无指针 ⇒ 完全沿用历史默认布局**（Roaming/Local AppData + `%TEMP%`），老用户升级零行为变化。
//!
//! ## 迁移两段（为什么不能一段）
//! WebView2 的 profile（回放 IndexedDB / localStorage / 登录态）在**运行中被独占锁**，无法在
//! 应用运行期间可靠复制。因此：
//! - **段一**（设置页选目录时同步执行）：复制 data/logs/manual + 全量校验 + 落 `storage_move.json`。
//!   **此时指针不动**，应用继续用旧位置——绝不出现「一半新一半旧」的中间态。
//! - **段二**（重启后、创建任何 WebView 之前）：复制 profile（跳过可重建缓存）+ 增量补齐段一
//!   之后的新写入 + 校验 + 切指针 + 删旧目录。任何一步失败 ⇒ 指针不动、旧数据完好、下次启动重试。
//!
//! ## 三条硬约束
//! - 迁移目标必须是**空目录**或**本应用标记目录**（`.loy-storage`）——防止误删用户无关文件夹；
//! - 删旧目录前必须**逐文件 sha256 校验通过**（用户拍板「旧目录自动删」，故校验即唯一保险）；
//! - 存储根不可达（移动盘未插 / 盘符变化）⇒ **只读降级**：用默认位置起新 profile 保证应用能开，
//!   但写入口全部拒绝 + 前端显眼横幅，绝不在临时位置「假装」正常记录。
//!
//! ✅ L1-016（单一解析器）/ L1-019（不可达不静默）/ L2-004（复制/校验/布局均为可单测纯函数）

use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};

/// 应用 identifier（与 tauri.conf.json 一致；引导目录/默认数据目录均由它派生）。
pub const APP_ID: &str = "com.loyshowdown.desktop";
/// 引导指针文件名（位于 `%LOCALAPPDATA%\com.loyshowdown.desktop\`）。
const POINTER_FILE: &str = "storage_root.json";
/// 待完成迁移的描述文件（与指针同目录；存在即表示「重启后要跑段二」）。
const MOVE_PLAN_FILE: &str = "storage_move.json";
/// 迁移失败超过重试上限后的归档名（供 UI 展示与人工排查）。
const MOVE_FAILED_FILE: &str = "storage_move.failed.json";
/// 目录所有权标记：只有含该文件的目录才允许被迁移器清空/删除。
const MARKER_FILE: &str = ".loy-storage";
const FORMAT_VERSION: u32 = 1;
/// 段二启动重试上限（超过即归档失败、放弃自动重试，避免每次开机都试一遍）。
const MAX_ATTEMPTS: u32 = 3;
/// 环境变量覆盖（排障/企业部署；不写指针，临时生效）。
const ROOT_ENV: &str = "LOY_STORAGE_ROOT";

/// profile 内**可重建**的缓存目录名（迁移时跳过；WebView2 会自行重建）。
///
/// 只跳这些而不是整包搬：本机实测 profile 553 MB 中 Code Cache 独占 469 MB，
/// 跳过后续航量从 553 MB 降到约 6 MB（迁移 1~2 秒，且不会把垃圾搬到用户新盘）。
const PROFILE_SKIP_DIRS: &[&str] = &[
    "Cache",
    "Code Cache",
    "GPUCache",
    "GrShaderCache",
    "ShaderCache",
    "DawnCache",
    "DawnGraphiteCache",
    "DawnWebGPUCache",
    "component_crx_cache",
    "Subresource Filter",
    "Safe Browsing",
    "Crashpad",
    "BrowserMetrics",
    "WidevineCdm",
    "hyphen-data",
    "Speech Recognition",
    "PKIMetadata",
    "TrustTokenKeyCommitments",
    "CertificateRevocation",
];

// ── 布局 ──

/// 解析后的存储布局（进程级只读；启动最早期由 [`init_from_boot`] 定稿）。
#[derive(Clone, Debug)]
pub struct StorageLayout {
    /// 用户是否自定义了根（false = 历史默认布局）。
    pub custom: bool,
    /// 存储根：默认布局时为 `%LOCALAPPDATA%\com.loyshowdown.desktop`。
    pub root: PathBuf,
    /// 业务数据（teams/gateway/身份/账本/vision trace/mode/iface）。
    pub data_dir: PathBuf,
    /// 历史落在 Local 的零散文件（`manual_corrections.json`）。
    pub local_dir: PathBuf,
    pub logs_dir: PathBuf,
    /// 截图 / 协议原始帧 / ROI 等运行期临时件（不再用 `%TEMP%`，否则 C 盘照长）。
    pub temp_dir: PathBuf,
    /// 传给 Tauri `data_directory` 的**父目录**（WebView2 会在其下建 `EBWebView`）。
    pub webview_data_dir: PathBuf,
    pub read_only: bool,
    /// 非空 = 需要前端显眼提示的原因（迁移失败 / 根不可达）。
    pub problem: Option<String>,
}

impl StorageLayout {
    /// 实际 profile 目录（= `webview_data_dir\EBWebView`，迁移/清理都以它为单元）。
    pub fn profile_dir(&self) -> PathBuf {
        self.webview_data_dir.join("EBWebView")
    }

    pub fn manual_file(&self) -> PathBuf {
        self.local_dir.join("manual_corrections.json")
    }
}

fn env_os(key: &str) -> Option<PathBuf> {
    std::env::var_os(key).filter(|v| !v.is_empty()).map(PathBuf::from)
}

/// 引导目录（指针/迁移描述所在）。LOCALAPPDATA 缺失（极端环境）退到 TEMP，保证不 panic。
pub fn bootstrap_dir() -> PathBuf {
    env_os("LOCALAPPDATA")
        .unwrap_or_else(std::env::temp_dir)
        .join(APP_ID)
}

/// 历史默认布局（与 ADR-182 之前完全一致）。
pub fn default_layout() -> StorageLayout {
    let local = bootstrap_dir();
    let roaming = env_os("APPDATA")
        .unwrap_or_else(|| local.clone())
        .join(APP_ID);
    StorageLayout {
        custom: false,
        root: local.clone(),
        data_dir: roaming,
        local_dir: local.clone(),
        logs_dir: local.join("logs"),
        temp_dir: std::env::temp_dir(),
        webview_data_dir: local,
        read_only: false,
        problem: None,
    }
}

/// 自定义根布局。
fn custom_layout(root: &Path) -> StorageLayout {
    StorageLayout {
        custom: true,
        root: root.to_path_buf(),
        data_dir: root.join("data"),
        local_dir: root.join("data"),
        logs_dir: root.join("logs"),
        temp_dir: root.join("temp"),
        webview_data_dir: root.join("cache"),
        read_only: false,
        problem: None,
    }
}

static LAYOUT: OnceLock<StorageLayout> = OnceLock::new();

/// 进程级独占锁（持有到进程退出）。
///
/// 为什么需要：`init_from_boot` 在 `run()` 最早期执行，**早于** single-instance 插件注册。
/// 二次双击 exe 时，新进程会先跑到段二迁移，与仍在运行的旧实例抢同一份 WebView2 profile
/// （文件被独占锁，复制必失败且会白烧重试次数）。用 Windows 独占共享模式的文件锁判定
/// 「本机已有实例在跑」，非首实例直接跳过迁移。
static INSTANCE_LOCK: OnceLock<std::fs::File> = OnceLock::new();

/// 同一个进程内的迁移互斥（设置页重复点击/并发命令）。
static MIGRATION_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn acquire_instance_lock() -> bool {
    let path = bootstrap_dir().join("storage.lock");
    let _ = std::fs::create_dir_all(bootstrap_dir());
    let mut opts = std::fs::OpenOptions::new();
    opts.create(true).read(true).write(true);
    #[cfg(windows)]
    {
        use std::os::windows::fs::OpenOptionsExt;
        // share_mode(0) = 不允许其他句柄打开（含同进程）：等价于独占锁。
        opts.share_mode(0);
    }
    match opts.open(&path) {
        Ok(file) => {
            let _ = INSTANCE_LOCK.set(file);
            true
        }
        Err(_) => false,
    }
}

/// 当前布局（启动早期未初始化时退回默认，保证纯函数可测/不 panic）。
pub fn layout() -> &'static StorageLayout {
    LAYOUT.get_or_init(default_layout)
}

/// 布局是否已由 [`init_from_boot`] 定稿。
///
/// 用途（2026-10-31 闪退取证）：`crash_forensics` 的 panic hook 可能在极早期触发，那时
/// 调用 [`logs_dir`] 会把 `LAYOUT` 锁成默认布局（`set_layout` 随后静默失败），自定义
/// 存储根即失效。故取证侧先判此标记，未定稿时退回引导目录。
pub fn is_initialized() -> bool {
    LAYOUT.get().is_some()
}

fn set_layout(l: StorageLayout) {
    let _ = LAYOUT.set(l);
}

pub fn data_dir() -> PathBuf {
    layout().data_dir.clone()
}
/// 区域标定热更档的稳定落盘目录（`<data_dir>/regions_override`）。
///
/// 为什么不能落 exe 旁 `assets/config/regions_override`：候选包/重装包每次都在新的
/// artifact/资源目录，exe 旁热更档会随构建切换丢失；而 WebView2 localStorage 里的
/// `applied_version` 跨构建共享，会继续判定「已是最新版本」跳过重下，导致 1280×768
/// 这类自动标定档永久失配。放 data_dir 后跨构建/跨版本持久，且遵守 ADR-182 自定义存储根。
pub fn regions_override_dir() -> PathBuf {
    data_dir().join("regions_override")
}
pub fn local_dir() -> PathBuf {
    layout().local_dir.clone()
}
pub fn logs_dir() -> PathBuf {
    layout().logs_dir.clone()
}
pub fn temp_dir() -> PathBuf {
    layout().temp_dir.clone()
}
pub fn webview_data_dir() -> PathBuf {
    layout().webview_data_dir.clone()
}

/// 写入口守卫（只读降级时拒绝一切业务落盘，防止「临时位置」与真数据分叉）。
pub fn ensure_writable() -> Result<(), String> {
    if layout().read_only {
        return Err(layout()
            .problem
            .clone()
            .unwrap_or_else(|| "当前存储位置不可用，已进入只读模式".to_string()));
    }
    Ok(())
}

// ── 引导指针 ──

#[derive(Serialize, Deserialize)]
struct PointerFile {
    version: u32,
    root: String,
    #[serde(default)]
    updated_at_ms: u64,
}

fn read_pointer() -> Option<PathBuf> {
    let path = bootstrap_dir().join(POINTER_FILE);
    let content = std::fs::read_to_string(path).ok()?;
    let pointer: PointerFile = serde_json::from_str(&content).ok()?;
    if pointer.version != FORMAT_VERSION || pointer.root.trim().is_empty() {
        return None;
    }
    Some(PathBuf::from(pointer.root))
}

fn write_pointer(root: &Path) -> Result<(), String> {
    let path = bootstrap_dir().join(POINTER_FILE);
    write_json_atomic(
        &path,
        &PointerFile {
            version: FORMAT_VERSION,
            root: root.to_string_lossy().to_string(),
            updated_at_ms: now_ms(),
        },
    )
}

fn clear_pointer() -> Result<(), String> {
    let path = bootstrap_dir().join(POINTER_FILE);
    if path.exists() {
        std::fs::remove_file(&path).map_err(|e| format!("清除存储指针失败: {e}"))?;
    }
    Ok(())
}

// ── 迁移描述 ──

#[derive(Serialize, Deserialize, Clone, Debug, Default)]
struct MovePaths {
    /// 实际目录（profile 为 `...\EBWebView` 本身，非父目录）。
    data: String,
    local: String,
    logs: String,
    profile: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
struct MovePlan {
    version: u32,
    from_root: String,
    to_root: String,
    from: MovePaths,
    to: MovePaths,
    started_at_ms: u64,
    #[serde(default)]
    attempts: u32,
    #[serde(default)]
    last_error: Option<String>,
    /// true = 迁回历史默认布局（成功时删指针而不是写指针）。
    #[serde(default)]
    reset_to_default: bool,
}

fn move_paths_of(l: &StorageLayout) -> MovePaths {
    MovePaths {
        data: l.data_dir.to_string_lossy().to_string(),
        local: l.local_dir.to_string_lossy().to_string(),
        logs: l.logs_dir.to_string_lossy().to_string(),
        profile: l.profile_dir().to_string_lossy().to_string(),
    }
}

fn read_plan() -> Option<MovePlan> {
    let content = std::fs::read_to_string(bootstrap_dir().join(MOVE_PLAN_FILE)).ok()?;
    serde_json::from_str(&content).ok()
}

fn write_plan(plan: &MovePlan) -> Result<(), String> {
    write_json_atomic(&bootstrap_dir().join(MOVE_PLAN_FILE), plan)
}

fn now_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn write_json_atomic<T: Serialize>(path: &Path, value: &T) -> Result<(), String> {
    let text = serde_json::to_string_pretty(value).map_err(|e| format!("序列化失败: {e}"))?;
    if let Some(dir) = path.parent() {
        std::fs::create_dir_all(dir).map_err(|e| format!("创建目录失败: {e}"))?;
    }
    let tmp = path.with_extension("tmp");
    std::fs::write(&tmp, text).map_err(|e| format!("写入临时文件失败: {e}"))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("原子替换失败: {e}"))
}

// ── 启动入口 ──

/// 启动最早期调用（必须先于任何 WebView 创建）：跑段二迁移 + 定稿布局。
pub fn init_from_boot() {
    let is_first_instance = acquire_instance_lock();
    let mut problem = None;
    if is_first_instance && bootstrap_dir().join(MOVE_PLAN_FILE).exists() {
        if let Err(e) = finish_move() {
            problem = Some(e);
        }
    }

    let mut l = if let Ok(root) = std::env::var(ROOT_ENV) {
        let root = PathBuf::from(root);
        match ensure_root_usable(&root, false) {
            Ok(()) => custom_layout(&root),
            Err(e) => degraded(&root, e),
        }
    } else if let Some(root) = read_pointer() {
        match ensure_root_usable(&root, true) {
            Ok(()) => custom_layout(&root),
            Err(e) => degraded(&root, e),
        }
    } else {
        default_layout()
    };

    // 迁移失败但旧位置完好：不是只读，只是提示「上次迁移没成功」。
    if l.problem.is_none() {
        if let Some(e) = problem {
            l.problem = Some(e);
        }
    }
    if l.custom && !l.read_only {
        for dir in [
            &l.data_dir,
            &l.local_dir,
            &l.logs_dir,
            &l.temp_dir,
            &l.webview_data_dir,
        ] {
            let _ = std::fs::create_dir_all(dir);
        }
    }
    set_layout(l);
}

fn degraded(root: &Path, err: String) -> StorageLayout {
    let mut l = default_layout();
    l.read_only = true;
    l.problem = Some(format!(
        "存储位置不可用（{}）：{err}。本次启动只读——不会写入对局记录，你的数据仍保留在原位置。",
        root.display()
    ));
    l
}

/// 根可用性：可创建 + 可写。`pointer_based = true` 时额外防「目录被清空但指针还在」。
fn ensure_root_usable(root: &Path, pointer_based: bool) -> Result<(), String> {
    std::fs::create_dir_all(root).map_err(|e| format!("无法创建目录: {e}"))?;
    if pointer_based && !root.join(MARKER_FILE).exists() {
        let entries = std::fs::read_dir(root)
            .map(|it| it.count())
            .unwrap_or(0);
        if entries == 0 {
            return Err("目录为空且缺少应用标记（可能被清空或盘符指向了空目录）".to_string());
        }
        let _ = std::fs::write(root.join(MARKER_FILE), b"loy_showdown storage root\n");
    }
    let probe = root.join(".loy-write-probe");
    std::fs::write(&probe, b"ok").map_err(|e| format!("目录不可写: {e}"))?;
    let _ = std::fs::remove_file(&probe);
    Ok(())
}

// ── 复制 / 校验（纯函数，可单测） ──

#[derive(Default, Clone, Copy, Debug)]
pub struct CopyStats {
    pub files: u64,
    pub bytes: u64,
}

struct CopyOptions<'a> {
    /// 目录是否跳过（收到相对路径）。
    skip_dir: &'a dyn Fn(&Path) -> bool,
    /// 只复制不早于该时间的文件（None = 全量）。
    newer_than: Option<std::time::SystemTime>,
}

fn copy_tree(
    src: &Path,
    dst: &Path,
    opts: &CopyOptions<'_>,
    stats: &mut CopyStats,
) -> Result<(), String> {
    if !src.exists() {
        return Ok(());
    }
    std::fs::create_dir_all(dst).map_err(|e| format!("创建目标目录失败 {}: {e}", dst.display()))?;
    let entries = std::fs::read_dir(src).map_err(|e| format!("读取目录失败 {}: {e}", src.display()))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("遍历目录失败: {e}"))?;
        let rel = PathBuf::from(entry.file_name());
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        let file_type = entry.file_type().map_err(|e| format!("读取条目类型失败: {e}"))?;
        if file_type.is_dir() {
            if (opts.skip_dir)(&rel) {
                continue;
            }
            copy_tree(&src_path, &dst_path, opts, stats)?;
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        if let Some(cutoff) = opts.newer_than {
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::UNIX_EPOCH);
            if modified < cutoff {
                continue;
            }
        }
        let written = std::fs::copy(&src_path, &dst_path)
            .map_err(|e| format!("复制失败 {} → {}: {e}", src_path.display(), dst_path.display()))?;
        stats.files += 1;
        stats.bytes += written;
    }
    Ok(())
}

fn sha256_file(path: &Path) -> Result<[u8; 32], String> {
    let mut file = std::fs::File::open(path).map_err(|e| format!("打开文件失败 {}: {e}", path.display()))?;
    let mut hasher = Sha256::new();
    let mut buf = vec![0u8; 256 * 1024];
    loop {
        let n = file.read(&mut buf).map_err(|e| format!("读取文件失败: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok(hasher.finalize().into())
}

/// 逐文件校验（存在 + 字节数 + sha256）。返回首个不一致项。
fn verify_tree(
    src: &Path,
    dst: &Path,
    opts: &CopyOptions<'_>,
    checked: &mut u64,
) -> Result<(), String> {
    if !src.exists() {
        return Ok(());
    }
    let entries = std::fs::read_dir(src).map_err(|e| format!("读取源目录失败: {e}"))?;
    for entry in entries {
        let entry = entry.map_err(|e| format!("遍历源目录失败: {e}"))?;
        let rel = PathBuf::from(entry.file_name());
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        let file_type = entry.file_type().map_err(|e| format!("读取条目类型失败: {e}"))?;
        if file_type.is_dir() {
            if (opts.skip_dir)(&rel) {
                continue;
            }
            verify_tree(&src_path, &dst_path, opts, checked)?;
            continue;
        }
        if !file_type.is_file() {
            continue;
        }
        if let Some(cutoff) = opts.newer_than {
            let modified = entry
                .metadata()
                .and_then(|m| m.modified())
                .unwrap_or(std::time::UNIX_EPOCH);
            if modified < cutoff {
                continue;
            }
        }
        let src_len = entry.metadata().map_err(|e| format!("读取源文件信息失败: {e}"))?.len();
        let dst_len = std::fs::metadata(&dst_path)
            .map_err(|_| format!("校验失败：目标缺失 {}", dst_path.display()))?
            .len();
        if src_len != dst_len {
            return Err(format!(
                "校验失败：{} 字节数不一致（源 {src_len} / 目标 {dst_len}）",
                dst_path.display()
            ));
        }
        let a = sha256_file(&src_path)?;
        let b = sha256_file(&dst_path)?;
        if a != b {
            return Err(format!("校验失败：{} 内容哈希不一致", dst_path.display()));
        }
        *checked += 1;
    }
    Ok(())
}

fn profile_skip(rel: &Path) -> bool {
    rel.components().any(|c| {
        c.as_os_str()
            .to_str()
            .map(|s| PROFILE_SKIP_DIRS.contains(&s))
            .unwrap_or(false)
    })
}

fn never_skip(_rel: &Path) -> bool {
    false
}

// ── 目录大小 ──

fn dir_size(path: &Path) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![path.to_path_buf()];
    let mut visited = 0u32;
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            if visited > 200_000 {
                return total;
            }
            visited += 1;
            match entry.file_type() {
                Ok(t) if t.is_dir() => stack.push(entry.path()),
                Ok(t) if t.is_file() => {
                    if let Ok(meta) = entry.metadata() {
                        total += meta.len();
                    }
                }
                _ => {}
            }
        }
    }
    total
}

/// WebView2 profile 内**可重建缓存**的字节数（`PROFILE_SKIP_DIRS` 命中的目录合计）。
///
/// 设置页把「网页缓存（可清理）」与「网页数据（回放/登录态/设置）」分开显示——否则用户会
/// 以为清缓存会连回放一起删（反之也会低估可回收空间）。
fn web_cache_size(profile: &Path) -> u64 {
    let mut total = 0u64;
    let mut stack = vec![profile.to_path_buf()];
    while let Some(dir) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else { continue };
            if !ft.is_dir() {
                continue;
            }
            let name = entry.file_name().to_string_lossy().to_string();
            if PROFILE_SKIP_DIRS.contains(&name.as_str()) {
                total += dir_size(&entry.path());
            } else if dir == profile {
                // 缓存目录同名分布在 profile 根与 `Default\` 下，两层都要看（只下探一层）。
                stack.push(entry.path());
            }
        }
    }
    total
}

/// `%TEMP%` 下只统计**本应用命名**的产物（默认布局时 temp 与全系统共享）。
fn app_owned_temp_size(dir: &Path) -> u64 {
    let Ok(entries) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut total = 0u64;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        if !name.starts_with("loy") {
            continue;
        }
        match entry.file_type() {
            Ok(t) if t.is_dir() => total += dir_size(&entry.path()),
            Ok(t) if t.is_file() => total += entry.metadata().map(|m| m.len()).unwrap_or(0),
            _ => {}
        }
    }
    total
}

// ── 可用空间 ──

#[cfg(windows)]
fn free_bytes(path: &Path) -> Option<u64> {
    use std::os::windows::ffi::OsStrExt;
    use windows::core::PCWSTR;
    use windows::Win32::Storage::FileSystem::GetDiskFreeSpaceExW;

    let wide: Vec<u16> = path
        .as_os_str()
        .encode_wide()
        .chain(std::iter::once(0))
        .collect();
    let mut available = 0u64;
    unsafe {
        GetDiskFreeSpaceExW(PCWSTR(wide.as_ptr()), Some(&mut available), None, None).ok()?;
    }
    Some(available)
}

#[cfg(not(windows))]
fn free_bytes(_path: &Path) -> Option<u64> {
    None
}

// ── 预检 ──

fn is_network_or_roaming(path: &Path) -> Option<&'static str> {
    let text = path.to_string_lossy();
    if text.starts_with("\\\\") {
        return Some("不支持网络路径（UNC）");
    }
    let lower = text.to_lowercase();
    if lower.contains("\\onedrive\\") || lower.ends_with("\\onedrive") {
        return Some("不支持 OneDrive 同步目录（文件锁与同步冲突会导致数据损坏）");
    }
    None
}

fn preflight(cur: &StorageLayout, new_root: &Path, allow_non_empty: bool) -> Result<(), String> {
    if !new_root.is_absolute() {
        return Err("请选择绝对路径".to_string());
    }
    if new_root.parent().is_none() {
        return Err("不能直接使用盘符根目录，请在其下新建一个文件夹（如 D:\\LoyShowdownData）".to_string());
    }
    if let Some(reason) = is_network_or_roaming(new_root) {
        return Err(reason.to_string());
    }
    if new_root == cur.root {
        return Err("已经是当前位置，无需迁移".to_string());
    }
    if cur.custom && (new_root.starts_with(&cur.root) || cur.root.starts_with(new_root)) {
        return Err("新位置不能与当前位置互相嵌套".to_string());
    }

    std::fs::create_dir_all(new_root).map_err(|e| format!("无法创建目标目录: {e}"))?;
    let has_marker = new_root.join(MARKER_FILE).exists();
    let mut entries = 0usize;
    if let Ok(it) = std::fs::read_dir(new_root) {
        entries = it
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy() != MARKER_FILE)
            .count();
    }
    if !allow_non_empty && entries > 0 && !has_marker {
        return Err(
            "目标文件夹不是空的。请新建一个空文件夹（如 D:\\LoyShowdownData），以免误删其中已有文件"
                .to_string(),
        );
    }

    let probe = new_root.join(".loy-write-probe");
    std::fs::write(&probe, b"ok").map_err(|e| format!("目标目录不可写: {e}"))?;
    let _ = std::fs::remove_file(&probe);

    // 空间预检按**实际要复制的量**算：profile 里的可重建缓存迁移时会跳过（不算空间），
    // local_dir 与 profile/data 有重叠不能重复计（否则用户会被虚高的需求挡在门外）。
    let profile_payload = dir_size(&cur.profile_dir()).saturating_sub(web_cache_size(&cur.profile_dir()));
    let need = dir_size(&cur.data_dir) + dir_size(&cur.logs_dir) + profile_payload;
    if let Some(free) = free_bytes(new_root) {
        let required = (need as f64 * 1.15) as u64 + 64 * 1024 * 1024;
        if free < required {
            return Err(format!(
                "目标盘空间不足：需要约 {} MB（含校验余量），可用 {} MB",
                required / 1024 / 1024,
                free / 1024 / 1024
            ));
        }
    }
    Ok(())
}

// ── 段一：立即可搬的部分 ──

/// 段一：复制 data/logs/manual 并落迁移描述（**不切指针、不做全量校验**）。
///
/// 全量 sha256 校验与旧目录清理都在段二（应用未启动、无并发写时才有意义）。
///
/// `target = None` ⇒ 迁回历史默认布局。
pub fn migrate_now(target: Option<&str>) -> Result<String, String> {
    let _guard = MIGRATION_LOCK
        .try_lock()
        .map_err(|_| "迁移正在进行，请稍候".to_string())?;
    let cur = layout().clone();
    if cur.read_only {
        return Err(cur
            .problem
            .clone()
            .unwrap_or_else(|| "当前存储位置不可用，无法迁移".to_string()));
    }

    // 已有未完成的迁移：先把它指向的目标清掉（那是我们建的目录），再按本次目标重来。
    cleanup_abandoned_plan();

    let (new_layout, reset_to_default) = match target {
        Some(t) => {
            let root = PathBuf::from(t.trim());
            preflight(&cur, &root, false)?;
            (custom_layout(&root), false)
        }
        None => {
            let default = default_layout();
            if !cur.custom {
                return Err("已经在默认位置".to_string());
            }
            if !default.data_dir.exists() {
                std::fs::create_dir_all(&default.data_dir)
                    .map_err(|e| format!("创建默认目录失败: {e}"))?;
            }
            (default, true)
        }
    };

    std::fs::create_dir_all(&new_layout.data_dir).map_err(|e| format!("创建目录失败: {e}"))?;
    std::fs::create_dir_all(&new_layout.logs_dir).map_err(|e| format!("创建目录失败: {e}"))?;
    std::fs::write(new_layout.root.join(MARKER_FILE), b"loy_showdown storage root\n")
        .map_err(|e| format!("写入目录标记失败: {e}"))?;

    let opts = CopyOptions {
        skip_dir: &never_skip,
        newer_than: None,
    };
    let mut stats = CopyStats::default();
    copy_tree(&cur.data_dir, &new_layout.data_dir, &opts, &mut stats)?;
    if cur.logs_dir != cur.data_dir {
        copy_tree(&cur.logs_dir, &new_layout.logs_dir, &opts, &mut stats)?;
    }
    let manual_src = cur.manual_file();
    if manual_src.exists() && manual_src.is_file() {
        if let Err(e) = std::fs::copy(&manual_src, new_layout.manual_file()) {
            return Err(format!("复制人工修正表失败: {e}"));
        }
        stats.files += 1;
        stats.bytes += manual_src.metadata().map(|m| m.len()).unwrap_or(0);
    }

    // 段一只复制，不做全量哈希校验：本阶段应用仍在运行，`assistant.log` 与当前对局账本
    // 正在追加写入，逐文件哈希必然偶发不一致（会误报「迁移失败」）。权威校验在段二——
    // 那时应用未启动、没有并发写，全量校验通过才切指针并删旧目录。
    let plan = MovePlan {
        version: FORMAT_VERSION,
        from_root: cur.root.to_string_lossy().to_string(),
        to_root: new_layout.root.to_string_lossy().to_string(),
        from: move_paths_of(&cur),
        to: move_paths_of(&new_layout),
        started_at_ms: now_ms(),
        attempts: 0,
        last_error: None,
        reset_to_default,
    };
    write_plan(&plan)?;

    Ok(serde_json::json!({
        "files": stats.files,
        "bytes": stats.bytes,
        "target": new_layout.root.to_string_lossy(),
        "dataDir": new_layout.data_dir.to_string_lossy(),
        "resetToDefault": reset_to_default,
    })
    .to_string())
}

/// 清掉上一次「选了目录但没重启」留下的半成品目标（有标记才敢删）。
fn cleanup_abandoned_plan() {
    let Some(plan) = read_plan() else { return };
    let to_root = PathBuf::from(&plan.to_root);
    if to_root.join(MARKER_FILE).exists() && to_root.parent().is_some() {
        let _ = std::fs::remove_dir_all(&to_root);
    }
    let _ = std::fs::remove_file(bootstrap_dir().join(MOVE_PLAN_FILE));
}

// ── 段二：重启后补齐 profile 并切指针 ──

fn finish_move() -> Result<(), String> {
    let plan_path = bootstrap_dir().join(MOVE_PLAN_FILE);
    let plan = read_plan().ok_or_else(|| "迁移描述损坏，已跳过（数据未移动）".to_string())?;
    let from = &plan.from;
    let to = &plan.to;

    match run_finish(&plan, from, to) {
        Ok(()) => {
            let _ = std::fs::remove_file(&plan_path);
            Ok(())
        }
        Err(e) => {
            let mut plan = plan;
            plan.attempts += 1;
            plan.last_error = Some(e.clone());
            let msg = if plan.attempts >= MAX_ATTEMPTS {
                let _ = write_json_atomic(&bootstrap_dir().join(MOVE_FAILED_FILE), &plan);
                let _ = std::fs::remove_file(&plan_path);
                format!("迁移连续失败 {} 次，已停止自动重试；数据仍完整保留在原位置。原因：{e}", plan.attempts)
            } else {
                let _ = write_plan(&plan);
                format!("迁移未完成（第 {} 次），下次启动将重试；数据仍完整保留在原位置。原因：{e}", plan.attempts)
            };
            Err(msg)
        }
    }
}

fn run_finish(plan: &MovePlan, from: &MovePaths, to: &MovePaths) -> Result<(), String> {
    let profile_opts = CopyOptions {
        skip_dir: &profile_skip,
        newer_than: None,
    };
    let mut stats = CopyStats::default();
    copy_tree(Path::new(&from.profile), Path::new(&to.profile), &profile_opts, &mut stats)?;

    // 段一到本次重启之间仍可能有新写入（队伍/账本/日志）落在旧位置 ⇒ 增量补齐。
    let cutoff = std::time::UNIX_EPOCH + std::time::Duration::from_millis(plan.started_at_ms.saturating_sub(2000));
    let full_opts = CopyOptions {
        skip_dir: &never_skip,
        newer_than: None,
    };
    let delta_opts = CopyOptions {
        skip_dir: &never_skip,
        newer_than: Some(cutoff),
    };
    copy_tree(Path::new(&from.data), Path::new(&to.data), &delta_opts, &mut stats)?;
    if from.logs != from.data {
        copy_tree(Path::new(&from.logs), Path::new(&to.logs), &delta_opts, &mut stats)?;
    }

    let mut checked = 0u64;
    verify_tree(Path::new(&from.data), Path::new(&to.data), &full_opts, &mut checked)?;
    if from.logs != from.data {
        verify_tree(Path::new(&from.logs), Path::new(&to.logs), &full_opts, &mut checked)?;
    }
    verify_tree(Path::new(&from.profile), Path::new(&to.profile), &profile_opts, &mut checked)?;

    // 指针是「切换开关」：校验全过才写，写完才删旧。
    if plan.reset_to_default {
        clear_pointer()?;
    } else {
        write_pointer(Path::new(&to_root_of(plan)))?;
    }

    let errors = remove_old(plan);
    if !errors.is_empty() {
        log::warn!(
            target: "loy::assistant",
            "[storage] 旧目录清理未完全成功（不影响使用，下次启动可手动删）: {}",
            errors.join("; ")
        );
    }
    log::info!(
        target: "loy::assistant",
        "[storage] 迁移完成：{} → {}（校验 {checked} 个文件，复制 {} 字节）",
        plan.from_root,
        plan.to_root,
        stats.bytes
    );
    Ok(())
}

fn to_root_of(plan: &MovePlan) -> String {
    plan.to_root.clone()
}

/// 删旧目录。安全前提：目标必须位于迁移来源根之内，且来源根带应用标记（或就是本应用 AppData 目录）。
fn remove_old(plan: &MovePlan) -> Vec<String> {
    let from_root = PathBuf::from(&plan.from_root);
    let mut errors = Vec::new();
    let safe = from_root.parent().is_some()
        && (from_root.join(MARKER_FILE).exists() || from_root.file_name().map(|n| n == APP_ID).unwrap_or(false));
    if !safe {
        return vec![format!(
            "拒绝删除来源目录（缺少所有权标记）: {}",
            from_root.display()
        )];
    }

    let mut remove_dir = |p: &str| {
        let path = PathBuf::from(p);
        if !path.starts_with(&from_root) || path.parent().is_none() {
            return;
        }
        if path.exists() {
            if let Err(e) = std::fs::remove_dir_all(&path) {
                errors.push(format!("{}: {e}", path.display()));
            }
        }
    };

    remove_dir(&plan.from.profile);
    if plan.from.logs != plan.from.data {
        remove_dir(&plan.from.logs);
    }
    remove_dir(&plan.from.data);

    // 默认来源的 local（= %LOCALAPPDATA%\com.loyshowdown.desktop）里还住着指针/迁移描述/boot.log，
    // 必须逐项删而不是整目录删。
    if plan.from.local != plan.from.data {
        let local = PathBuf::from(&plan.from.local);
        if let Ok(entries) = std::fs::read_dir(&local) {
            for entry in entries.flatten() {
                let name = entry.file_name().to_string_lossy().to_string();
                if matches!(
                    name.as_str(),
                    POINTER_FILE | MOVE_PLAN_FILE | MOVE_FAILED_FILE | "boot.log" | MARKER_FILE
                ) {
                    continue;
                }
                let path = entry.path();
                let result = if entry.file_type().map(|t| t.is_dir()).unwrap_or(false) {
                    std::fs::remove_dir_all(&path)
                } else {
                    std::fs::remove_file(&path)
                };
                if let Err(e) = result {
                    errors.push(format!("{}: {e}", path.display()));
                }
            }
        }
    }

    // 自定义来源根：内容清空后连根一起删（用户拍板「旧目录自动删」）。
    if plan.from_root != plan.from.local || from_root.join(MARKER_FILE).exists() {
        if let Ok(mut it) = std::fs::read_dir(&from_root) {
            if it.next().is_none() {
                let _ = std::fs::remove_dir(&from_root);
            }
        }
    }
    errors
}

// ── 供前端消费的信息 ──

pub fn info_json() -> String {
    let l = layout();
    let ledger = dir_size(&l.data_dir.join("battle_ledger"));
    let data = dir_size(&l.data_dir);
    let logs = dir_size(&l.logs_dir);
    let profile = dir_size(&l.profile_dir());
    let temp = app_owned_temp_size(&l.temp_dir);
    let pending = read_plan().map(|p| {
        serde_json::json!({
            "targetRoot": p.to_root,
            "resetToDefault": p.reset_to_default,
            "startedAtMs": p.started_at_ms,
            "attempts": p.attempts,
            "lastError": p.last_error,
        })
    });
    let failed = std::fs::read_to_string(bootstrap_dir().join(MOVE_FAILED_FILE))
        .ok()
        .and_then(|c| serde_json::from_str::<serde_json::Value>(&c).ok());

    serde_json::json!({
        "custom": l.custom,
        "root": l.root.to_string_lossy(),
        "dataDir": l.data_dir.to_string_lossy(),
        "logsDir": l.logs_dir.to_string_lossy(),
        "tempDir": l.temp_dir.to_string_lossy(),
        "profileDir": l.profile_dir().to_string_lossy(),
        "readOnly": l.read_only,
        "problem": l.problem,
        "usage": {
            "dataBytes": data,
            "ledgerBytes": ledger,
            "logBytes": logs,
            "profileBytes": profile,
            "webCacheBytes": web_cache_size(&l.profile_dir()),
            "tempBytes": temp,
        },
        "pendingMigration": pending,
        "failedMigration": failed,
    })
    .to_string()
}

/// 分类清理（只允许「可再生」类别，账本等真值数据不提供一键删）。
pub fn clear_category(category: &str) -> Result<u64, String> {
    let l = layout();
    if l.read_only {
        return Err("当前存储位置不可用（只读模式）".to_string());
    }
    let target = match category {
        // 运行期截图/原始帧：可再生
        "temp" => l.temp_dir.clone(),
        // WebView2 缓存：保留 profile 本体，只删可重建缓存
        "webcache" => l.profile_dir(),
        _ => return Err(format!("不支持的清理类别: {category}")),
    };
    let mut freed = 0u64;
    let mut errors: Vec<String> = Vec::new();

    let remove_entry = |path: &Path, freed: &mut u64, errors: &mut Vec<String>| {
        let size = if path.is_dir() { dir_size(path) } else { 0 };
        let result = if path.is_dir() {
            std::fs::remove_dir_all(path)
        } else {
            std::fs::remove_file(path)
        };
        match result {
            Ok(()) => *freed += size,
            Err(e) => errors.push(format!("{}: {e}", path.display())),
        }
    };

    match category {
        "temp" => {
            if let Ok(entries) = std::fs::read_dir(&target) {
                for entry in entries.flatten() {
                    let name = entry.file_name().to_string_lossy().to_string();
                    if name.starts_with("loy") {
                        remove_entry(&entry.path(), &mut freed, &mut errors);
                    }
                }
            }
        }
        "webcache" => {
            // 只删缓存子目录；IndexedDB / Local Storage / Network 一律不动。
            let mut stack = vec![target.clone()];
            while let Some(dir) = stack.pop() {
                let Ok(entries) = std::fs::read_dir(&dir) else { continue };
                for entry in entries.flatten() {
                    let Ok(ft) = entry.file_type() else { continue };
                    if !ft.is_dir() {
                        continue;
                    }
                    let name = entry.file_name().to_string_lossy().to_string();
                    if PROFILE_SKIP_DIRS.contains(&name.as_str()) {
                        remove_entry(&entry.path(), &mut freed, &mut errors);
                    } else if dir == target {
                        stack.push(entry.path());
                    }
                }
            }
        }
        _ => {}
    }

    if !errors.is_empty() {
        log::warn!(target: "loy::assistant", "[storage] 清理 {category} 部分失败: {}", errors.join("; "));
    }
    Ok(freed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn temp_case(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "loy_storage_test_{name}_{}_{}",
            std::process::id(),
            now_ms()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn custom_layout_puts_temp_and_profile_under_root() {
        let l = custom_layout(Path::new("D:\\LoyData"));
        assert_eq!(l.data_dir, PathBuf::from("D:\\LoyData\\data"));
        assert_eq!(l.logs_dir, PathBuf::from("D:\\LoyData\\logs"));
        assert_eq!(l.temp_dir, PathBuf::from("D:\\LoyData\\temp"));
        assert_eq!(
            l.profile_dir(),
            PathBuf::from("D:\\LoyData\\cache\\EBWebView")
        );
        assert!(l.custom);
    }

    #[test]
    fn default_layout_keeps_legacy_shape() {
        let l = default_layout();
        assert!(!l.custom);
        assert_eq!(l.logs_dir, l.root.join("logs"));
        assert_eq!(l.profile_dir(), l.root.join("EBWebView"));
        assert_eq!(l.temp_dir, std::env::temp_dir());
    }

    #[test]
    fn copy_and_verify_detects_missing_and_mismatch() {
        let base = temp_case("copy");
        let src = base.join("src");
        let dst = base.join("dst");
        std::fs::create_dir_all(src.join("battle_ledger")).unwrap();
        std::fs::write(src.join("teams.json"), b"[1,2,3]").unwrap();
        std::fs::write(src.join("battle_ledger\\a.ndjson"), b"line\n").unwrap();

        let opts = CopyOptions {
            skip_dir: &never_skip,
            newer_than: None,
        };
        let mut stats = CopyStats::default();
        copy_tree(&src, &dst, &opts, &mut stats).unwrap();
        assert_eq!(stats.files, 2);
        let mut checked = 0;
        verify_tree(&src, &dst, &opts, &mut checked).unwrap();
        assert_eq!(checked, 2);

        std::fs::write(dst.join("teams.json"), b"[1,2]").unwrap();
        assert!(verify_tree(&src, &dst, &opts, &mut checked).is_err());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn profile_skip_drops_rebuildable_caches_only() {
        let base = temp_case("profile");
        let src = base.join("src");
        let dst = base.join("dst");
        std::fs::create_dir_all(src.join("Default\\Cache")).unwrap();
        std::fs::create_dir_all(src.join("Default\\IndexedDB")).unwrap();
        std::fs::create_dir_all(src.join("Code Cache")).unwrap();
        std::fs::write(src.join("Default\\Cache\\c.bin"), b"cache").unwrap();
        std::fs::write(src.join("Default\\IndexedDB\\replay.leveldb"), b"frames").unwrap();
        std::fs::write(src.join("Code Cache\\v8.bin"), b"jit").unwrap();
        std::fs::write(src.join("Local State"), b"{}").unwrap();

        let opts = CopyOptions {
            skip_dir: &profile_skip,
            newer_than: None,
        };
        let mut stats = CopyStats::default();
        copy_tree(&src, &dst, &opts, &mut stats).unwrap();
        assert_eq!(stats.files, 2, "只应复制 IndexedDB + Local State");
        assert!(dst.join("Default\\IndexedDB\\replay.leveldb").exists());
        assert!(!dst.join("Default\\Cache\\c.bin").exists());
        assert!(!dst.join("Code Cache\\v8.bin").exists());
        let _ = std::fs::remove_dir_all(base);
    }

    #[test]
    fn plan_roundtrip_keeps_reset_flag() {
        let plan = MovePlan {
            version: FORMAT_VERSION,
            from_root: "C:\\a".into(),
            to_root: "D:\\b".into(),
            from: MovePaths::default(),
            to: MovePaths::default(),
            started_at_ms: 42,
            attempts: 1,
            last_error: Some("x".into()),
            reset_to_default: true,
        };
        let text = serde_json::to_string(&plan).unwrap();
        let back: MovePlan = serde_json::from_str(&text).unwrap();
        assert!(back.reset_to_default);
        assert_eq!(back.attempts, 1);
        assert_eq!(back.started_at_ms, 42);
    }

    #[test]
    fn preflight_rejects_drive_root_and_network() {
        let cur = default_layout();
        assert!(preflight(&cur, Path::new("D:\\"), false).is_err());
        assert!(preflight(&cur, Path::new("\\\\nas\\share\\loy"), false).is_err());
        assert!(preflight(&cur, Path::new("C:\\Users\\x\\OneDrive\\loy"), false).is_err());
    }
}
