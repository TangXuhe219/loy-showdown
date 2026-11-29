//! 桌面识别引擎（battle-ai 掩码管线）· Tauri 边界（L1-013：Windows IO 经 Tauri command）
//!
//! ## 为什么是 Tauri 边界而不是 wasm
//!
//! 桌面（Windows）端的识别原跑在 TS 侧（`recognitionPreview.ts` 的 pHash + 颜色直方图），
//! **不经过 Rust 掩码 NCC 管线** ⇒ 训练闭环产出的附加样本索引（`head-templates_template_extra_v*`）
//! 在桌面上没有消费者、永远不生效。本模块把**匹配引擎整体切到 battle-ai**（与 Android
//! 生产 `recognize_lineup_v2` 同一实现），落在 Tauri 边界上：
//! - L1-013 明示「Windows 经 Tauri command」，且模板资产（掩码 4.8MB / 同源 2.4MB）
//!   可直接由宿主从磁盘读取，无需跨 IPC 搬进 webview（L1-015）；
//! - 与既有 `ocr_region` / `capture_window` / `load_head_phash_index` 同属一条宿主通道，
//!   前端只做「裁剪 + 搬运 + 结果映射」，不做匹配（L1-003 业务规则唯一实现）。
//!
//! ## 资产加载优先级（与 `digitTemplates.ts` / Android `RemoteTemplateUpdater` 同语义）
//!
//! 1. **热更 override**：`assets/config/`（`head-templates_template_index.json` +
//!    `head-templates_templates.bin.b64` 文本 base64；训练闭环产物
//!    `head-templates_template_extra_v<版本>.json` + `.bin.b64`）；
//! 2. **随包 bundled**：`assets/data/`（原始 `.bin`），dev 态经 cwd 向上探测、打包态经
//!    `bundle.resources` / exe 同级目录解析（复用 [`crate::find_resource_file`]）。
//!
//! 附加索引取**版本号最大者**并在缺失时安全跳过（基础索引不受影响，L1-019 不静默降级——
//! 状态 JSON 里如实上报 `extraMerged` / `extraSkipped` / `errors`）。
//!
//! ✅ 符合 L1-003（匹配唯一实现）/ L1-012（边界隔离）/ L1-013（Windows 经 Tauri command）
//! ✅ 符合 L1-015（宿主内加载，无大对象跨 IPC）/ L1-019（缺项如实上报，不静默降级）

use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};

use battle_ai::image_recognition::recognition_pipeline::{
    lineup_result_to_json, RecognitionPipeline, RecognitionWhitelist, RoiRegionInput,
};
use base64::Engine as _;
use tauri::AppHandle;

/// 掩码基础索引资产名（`assets/data/` 与 `assets/config/` 同名）。
const MASKED_INDEX: &str = "head-templates_template_index.json";
/// 掩码模板二进制资产名。
const MASKED_BIN: &str = "head-templates_templates.bin";
/// 同源模板索引资产名。
const SOURCE_INDEX: &str = "head_template_index.json";
/// 同源模板二进制资产名。
const SOURCE_BIN: &str = "head_templates.bin";
/// 训练闭环附加索引文件名前缀（版本号紧随其后）。
const EXTRA_PREFIX: &str = "head-templates_template_extra_v";

/// 引擎状态（诊断面；与 `recognition_engine_status` 命令的 JSON 字段一一对应）。
#[derive(serde::Serialize, Clone, Default)]
#[serde(rename_all = "camelCase")]
pub struct EngineStatus {
    /// 是否成功建立管线（false = 三套池全空，匹配无意义）。
    pub ready: bool,
    /// 掩码模板条数（>0 且 `use_masked` 即走掩码 NCC 路径）。
    pub masked_count: usize,
    /// 同源模板条数。
    pub same_source_count: usize,
    /// head_big 兜底模板条数（当前无文件级加载入口，恒 0，与 Android 生产现状一致）。
    pub head_big_count: usize,
    /// 掩码路径开关（掩码索引加载成功即 true）。
    pub use_masked: bool,
    /// 附加索引版本（文件名内版本号；未加载 = null）。
    pub extra_version: Option<String>,
    /// 附加索引合并条数。
    pub extra_merged: usize,
    /// 附加索引跳过条数（缺 colorFingerprint 等）。
    pub extra_skipped: usize,
    /// 各产物实际来源路径（诊断面：确认「读的是哪一份」）。
    pub sources: Vec<String>,
    /// 加载过程中的缺项 / 失败（不致命，但必须可见）。
    pub errors: Vec<String>,
}

/// 进程内单例：引擎 + 状态（懒加载一次，`recognition_engine_reload` 可强制重载）。
struct EngineState {
    pipeline: RecognitionPipeline,
    status: EngineStatus,
}

static ENGINE: OnceLock<Mutex<Option<EngineState>>> = OnceLock::new();

fn engine_cell() -> &'static Mutex<Option<EngineState>> {
    ENGINE.get_or_init(|| Mutex::new(None))
}

/// 读取「索引 JSON + 模板 bin」一对资产（override 优先 → 随包）。
///
/// override 侧的 bin 以 `<名>.bin.b64`（文本 base64）落盘（热更链 String 通道安全约定），
/// 随包侧为原始 `.bin`。两者都缺 ⇒ `None`（调用方登记 errors）。
fn load_asset_pair(app: &AppHandle, index_name: &str, bin_name: &str) -> (Option<(String, Vec<u8>)>, Vec<String>) {
    let mut notes = Vec::new();
    // 1) 热更 override：assets/config/
    let config_dir = crate::default_assets_config_dir(app.clone());
    if !config_dir.is_empty() {
        let dir = PathBuf::from(&config_dir);
        let index_path = dir.join(index_name);
        let bin_b64_path = dir.join(format!("{bin_name}.b64"));
        if index_path.exists() && bin_b64_path.exists() {
            match (std::fs::read_to_string(&index_path), std::fs::read_to_string(&bin_b64_path)) {
                (Ok(index), Ok(b64)) => match decode_b64_text(&b64) {
                    Ok(bin) => {
                        notes.push(format!("override: {}", index_path.display()));
                        return (Some((index, bin)), notes);
                    }
                    Err(e) => notes.push(format!("override bin 解码失败（回退随包）: {e}")),
                },
                (a, b) => notes.push(format!(
                    "override 读取失败（回退随包）: index={:?} bin={:?}",
                    a.err(),
                    b.err()
                )),
            }
        }
    }
    // 2) 随包：assets/data/
    let index_rel = format!("assets/data/{index_name}");
    let bin_rel = format!("assets/data/{bin_name}");
    let index_path = crate::find_resource_file(app, &index_rel);
    let bin_path = crate::find_resource_file(app, &bin_rel);
    match (index_path, bin_path) {
        (Some(ip), Some(bp)) => match (std::fs::read_to_string(&ip), std::fs::read(&bp)) {
            (Ok(index), Ok(bin)) => {
                notes.push(format!("bundled: {}", ip.display()));
                (Some((index, bin)), notes)
            }
            (a, b) => {
                notes.push(format!("bundled 读取失败: index={:?} bin={:?}", a.err(), b.err()));
                (None, notes)
            }
        },
        _ => {
            notes.push(format!("未找到 {index_name} / {bin_name}（override 与随包皆缺）"));
            (None, notes)
        }
    }
}

/// 在给定目录里找版本号最大的附加索引（`head-templates_template_extra_v*.json`）。
fn find_latest_extra_in(dir: &Path) -> Option<(String, PathBuf, PathBuf)> {
    let entries = std::fs::read_dir(dir).ok()?;
    let mut best: Option<(String, PathBuf)> = None;
    for entry in entries.flatten() {
        let name = entry.file_name().to_string_lossy().to_string();
        let Some(rest) = name.strip_prefix(EXTRA_PREFIX) else {
            continue;
        };
        let Some(version) = rest.strip_suffix(".json") else {
            continue;
        };
        // 版本号形如 `2026_09_25`（字典序 = 时间序）；取最大者。
        match &best {
            Some((cur, _)) if cur.as_str() >= version => {}
            _ => best = Some((version.to_string(), entry.path())),
        }
    }
    let (version, index_path) = best?;
    // bin 同名配对：override 侧为 `.bin.b64`，随包侧为 `.bin`。
    let stem = format!("{EXTRA_PREFIX}{version}");
    for candidate in [format!("{stem}.bin.b64"), format!("{stem}.bin")] {
        let p = dir.join(&candidate);
        if p.exists() {
            return Some((version, index_path, p));
        }
    }
    None
}

/// 读取附加索引（override 优先 → 随包；两侧各自取版本号最大者）。
fn load_extra_pair(app: &AppHandle) -> (Option<(String, String, Vec<u8>)>, Vec<String>) {
    let mut notes = Vec::new();
    let config_dir = crate::default_assets_config_dir(app.clone());
    if !config_dir.is_empty() {
        if let Some((version, index_path, bin_path)) = find_latest_extra_in(Path::new(&config_dir)) {
            match (std::fs::read_to_string(&index_path), std::fs::read_to_string(&bin_path)) {
                (Ok(index), Ok(bin_text)) => match decode_b64_text(&bin_text) {
                    Ok(bin) => {
                        notes.push(format!("override: {}", index_path.display()));
                        return (Some((version, index, bin)), notes);
                    }
                    Err(e) => notes.push(format!("override 附加 bin 解码失败（回退随包）: {e}")),
                },
                (a, b) => notes.push(format!("override 附加读取失败: index={:?} bin={:?}", a.err(), b.err())),
            }
        }
    }
    // 随包：assets/data/（与基础索引同目录）
    if let Some(masked_index) = crate::find_resource_file(app, &format!("assets/data/{MASKED_INDEX}")) {
        if let Some(dir) = masked_index.parent() {
            if let Some((version, index_path, bin_path)) = find_latest_extra_in(dir) {
                match (std::fs::read_to_string(&index_path), std::fs::read(&bin_path)) {
                    (Ok(index), Ok(bin)) => {
                        notes.push(format!("bundled: {}", index_path.display()));
                        return (Some((version, index, bin)), notes);
                    }
                    (a, b) => notes.push(format!("bundled 附加读取失败: index={:?} bin={:?}", a.err(), b.err())),
                }
            }
        }
    }
    (None, notes)
}

/// 文本 base64 → 字节（容忍 `data:` 前缀与空白，与前端 base64 约定一致）。
fn decode_b64_text(s: &str) -> Result<Vec<u8>, String> {
    let raw = match s.find("base64,") {
        Some(i) => &s[i + 7..],
        None => s,
    };
    let cleaned: String = raw.chars().filter(|c| !c.is_whitespace()).collect();
    base64::engine::general_purpose::STANDARD
        .decode(cleaned.as_bytes())
        .map_err(|e| e.to_string())
}

/// 建立识别引擎（幂等；已建立直接返回）。
fn ensure_engine(app: &AppHandle) -> EngineStatus {
    let cell = engine_cell();
    let mut guard = cell.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(state) = guard.as_ref() {
        return state.status.clone();
    }

    let mut pipeline = RecognitionPipeline::new();
    let mut status = EngineStatus::default();

    // 1) 掩码基础索引（加载成功 ⇒ 走掩码 NCC 路径；失败退回同源，不崩）。
    let (masked_pair, mut notes) = load_asset_pair(app, MASKED_INDEX, MASKED_BIN);
    status.sources.extend(notes.drain(..));
    match masked_pair {
        Some((index, bin)) => match pipeline.load_masked_templates_from_bytes(&index, &bin) {
            Ok(n) => {
                pipeline.set_use_masked(true);
                status.masked_count = n;
                status.use_masked = true;
            }
            Err(e) => status.errors.push(format!("掩码索引加载失败（退回同源路径）: {e}")),
        },
        None => status
            .errors
            .push("掩码索引缺失（退回同源路径，形态级识别能力下降）".to_string()),
    }

    // 2) 同源模板（掩码路径的降级池 / 命中源）。
    let (source_pair, mut notes) = load_asset_pair(app, SOURCE_INDEX, SOURCE_BIN);
    status.sources.extend(notes.drain(..));
    match source_pair {
        Some((index, bin)) => match pipeline.load_templates_from_bytes(&index, &bin) {
            Ok(n) => status.same_source_count = n,
            Err(e) => status.errors.push(format!("同源索引加载失败: {e}")),
        },
        None => status.errors.push("同源索引缺失".to_string()),
    }

    // 3) 训练闭环附加索引（版本最大者；缺 colorFingerprint 的条目由合并 API 跳过并计数）。
    let (extra_pair, mut notes) = load_extra_pair(app);
    status.sources.extend(notes.drain(..));
    let (extra_version, extra_merged, extra_skipped) = match extra_pair {
        Some((version, index, bin)) => match pipeline.merge_masked_templates_from_bytes(&index, &bin) {
            Ok((merged, skipped)) => {
                status.extra_version = Some(version.clone());
                (Some(version), merged, skipped)
            }
            Err(e) => {
                status.errors.push(format!("附加索引合并失败（保持基础索引不变）: {e}"));
                (None, 0, 0)
            }
        },
        None => (None, 0, 0),
    };
    status.extra_merged = extra_merged;
    status.extra_skipped = extra_skipped;
    status.head_big_count = pipeline.head_big_templates.len();
    status.ready = status.masked_count > 0 || status.same_source_count > 0;

    // 状态一次性落日志（识别域教训：只看接线、不看载荷 ⇒ 必须把「实际加载到了什么」写进日志）。
    log::info!(
        "[recognition] 引擎就绪={} 掩码={} 同源={} use_masked={} 附加版本={:?} 合并={} 跳过={} 来源={:?} 缺项={:?}",
        status.ready,
        status.masked_count,
        status.same_source_count,
        status.use_masked,
        extra_version,
        status.extra_merged,
        status.extra_skipped,
        status.sources,
        status.errors
    );

    let snapshot = status.clone();
    *guard = Some(EngineState { pipeline, status });
    snapshot
}

/// 识别引擎状态（含懒加载；`ready=false` 时前端应退回 TS 识别路径）。
#[tauri::command]
pub fn recognition_engine_status(app: AppHandle) -> String {
    let status = ensure_engine(&app);
    serde_json::to_string(&status).unwrap_or_else(|e| format!(r#"{{"ready":false,"errors":["{e}"]}}"#))
}

/// 强制重载引擎（模板热更落盘后调用：下一次识别即用新模板；无需重启）。
#[tauri::command]
pub fn recognition_engine_reload() -> bool {
    let cell = engine_cell();
    let mut guard = cell.lock().unwrap_or_else(|e| e.into_inner());
    *guard = None;
    true
}

/// ROI 区域元数据（与 wasm 侧 `RoiMeta` / FFI `FfiRoiRegionInput` 字段一一对应）。
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct RoiMeta {
    id: String,
    width: u32,
    height: u32,
    #[serde(default)]
    screen_x: u32,
    #[serde(default)]
    screen_y: u32,
    #[serde(default)]
    ocr_text: Option<String>,
    #[serde(default)]
    confidence: Option<f64>,
    /// 该区域 RGBA8888 在 `pixels_b64` 解码缓冲中的起点。
    #[serde(default)]
    offset: usize,
    /// 该区域像素字节数（文本区域 0）。
    #[serde(default)]
    length: usize,
}

/// **整队识别（V2 · 桌面生产入口）**：与 Android `recognize_lineup_v2` 同实现。
///
/// 入参：
/// - `ocr_text`：整帧 OCR 文本（场景判定兜底；桌面可不传）；
/// - `roi_meta_json`：ROI 元数据数组（字段见 [`RoiMeta`]）；
/// - `pixels_b64`：所有区域 RGBA8888 按 `offset` 拼接后的 base64；
/// - `my_json` / `enemy_json`：本局候选白名单（`[[pet_name, form_name], …]`；空串 = 全量）；
/// - `in_battle`：对局上下文门禁（结算分支仅在为真时采信）。
///
/// 返回 `lineup_result_to_json` 契约 JSON（与 FFI / wasm 逐字段一致）。
#[tauri::command]
pub async fn recognize_lineup_v2(
    app: AppHandle,
    ocr_text: String,
    roi_meta_json: String,
    pixels_b64: String,
    my_json: String,
    enemy_json: String,
    in_battle: bool,
) -> Result<String, String> {
    tauri::async_runtime::spawn_blocking(move || {
        recognize_lineup_v2_impl(
            &app,
            &ocr_text,
            &roi_meta_json,
            &pixels_b64,
            &my_json,
            &enemy_json,
            in_battle,
        )
    })
    .await
    .map_err(|e| format!("识别任务失败: {e}"))?
}

fn recognize_lineup_v2_impl(
    app: &AppHandle,
    ocr_text: &str,
    roi_meta_json: &str,
    pixels_b64: &str,
    my_json: &str,
    enemy_json: &str,
    in_battle: bool,
) -> Result<String, String> {
    let status = ensure_engine(app);
    if !status.ready {
        return Err(format!(
            "识别引擎未就绪（掩码/同源模板均不可用；缺项={:?}）",
            status.errors
        ));
    }

    let metas: Vec<RoiMeta> = serde_json::from_str(roi_meta_json)
        .map_err(|e| format!("roi_meta_json 解析失败: {e}"))?;
    let pixels = if pixels_b64.trim().is_empty() {
        Vec::new()
    } else {
        decode_b64_text(pixels_b64).map_err(|e| format!("pixels_b64 解码失败: {e}"))?
    };
    let regions = parse_rois(&metas, &pixels)?;
    let wl_ref = parse_whitelist(my_json, enemy_json);

    let cell = engine_cell();
    let guard = cell.lock().unwrap_or_else(|e| e.into_inner());
    let state = guard.as_ref().ok_or_else(|| "识别引擎状态被重载，请重试".to_string())?;
    let result = state.pipeline.recognize_lineup_v2(&regions, ocr_text, wl_ref.as_ref(), in_battle);
    Ok(lineup_result_to_json(&result))
}

/// ROI 元数据 + 像素缓冲 → 引擎入参（越界即 Err，不静默截断成半张图，L1-019）。
fn parse_rois(metas: &[RoiMeta], pixels: &[u8]) -> Result<Vec<RoiRegionInput>, String> {
    let mut regions = Vec::with_capacity(metas.len());
    for m in metas {
        let end = m.offset.saturating_add(m.length);
        let rgba = if m.length == 0 {
            Vec::new()
        } else if end <= pixels.len() {
            pixels[m.offset..end].to_vec()
        } else {
            return Err(format!(
                "区域 {} 像素越界 offset={} length={} 缓冲={}",
                m.id,
                m.offset,
                m.length,
                pixels.len()
            ));
        };
        regions.push(RoiRegionInput {
            id: m.id.clone(),
            rgba,
            width: m.width,
            height: m.height,
            screen_x: m.screen_x,
            screen_y: m.screen_y,
            ocr_text: m.ocr_text.clone(),
            confidence: m.confidence,
        });
    }
    Ok(regions)
}

/// 双侧白名单解析（与 FFI `set_recognition_whitelist` 同一口径：空串 = 不设限；
/// 任一侧非法 ⇒ **整体**按全量并留痕，不半设——半设会让「一侧全量一侧收窄」静默生效）。
fn parse_whitelist(my_json: &str, enemy_json: &str) -> Option<RecognitionWhitelist> {
    let parse_side = |s: &str| -> Result<Vec<(String, String)>, String> {
        if s.trim().is_empty() {
            return Ok(Vec::new());
        }
        serde_json::from_str::<Vec<(String, String)>>(s).map_err(|e| e.to_string())
    };
    let whitelist = match (parse_side(my_json), parse_side(enemy_json)) {
        (Ok(my_team), Ok(enemy_team)) => RecognitionWhitelist { my_team, enemy_team },
        (my, enemy) => {
            log::warn!(
                "[recognition] 白名单解析失败（整体按全量匹配）: my={:?} enemy={:?}",
                my.err(),
                enemy.err()
            );
            RecognitionWhitelist::default()
        }
    };
    if whitelist.is_empty() {
        None
    } else {
        Some(whitelist)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn roi_json(r: &RoiMeta) -> String {
        serde_json::json!([{
            "id": r.id,
            "width": r.width,
            "height": r.height,
            "screenX": r.screen_x,
            "screenY": r.screen_y,
            "ocrText": r.ocr_text,
            "confidence": r.confidence,
            "offset": r.offset,
            "length": r.length,
        }])
        .to_string()
    }

    /// base64 文本解码：容忍 `data:` 前缀与换行（热更落盘文本的形态）。
    #[test]
    fn decode_b64_text_tolerates_prefix_and_whitespace() {
        let bytes = vec![0u8, 1, 2, 250, 255];
        let b64 = base64::engine::general_purpose::STANDARD.encode(&bytes);
        assert_eq!(decode_b64_text(&b64).unwrap(), bytes);
        assert_eq!(
            decode_b64_text(&format!("data:application/octet-stream;base64,{b64}")).unwrap(),
            bytes
        );
        let wrapped = b64.as_bytes().chunks(4).map(|c| std::str::from_utf8(c).unwrap()).collect::<Vec<_>>().join("\n");
        assert_eq!(decode_b64_text(&wrapped).unwrap(), bytes);
        assert!(decode_b64_text("！！！").is_err());
    }

    /// 附加索引发现：取版本号最大者，并优先配对 `.bin.b64`（热更落盘形态）。
    #[test]
    fn find_latest_extra_picks_max_version() {
        let dir = std::env::temp_dir().join(format!(
            "loy_extra_probe_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_millis())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        for v in ["2026_09_20", "2026_09_25"] {
            std::fs::write(dir.join(format!("{EXTRA_PREFIX}{v}.json")), "{}").unwrap();
            std::fs::write(dir.join(format!("{EXTRA_PREFIX}{v}.bin.b64")), "").unwrap();
        }
        let found = find_latest_extra_in(&dir).expect("应找到附加索引");
        assert_eq!(found.0, "2026_09_25");
        assert!(found.1.to_string_lossy().ends_with("head-templates_template_extra_v2026_09_25.json"));
        assert!(found.2.to_string_lossy().ends_with(".bin.b64"));
        // 仅 json 无 bin 配对 ⇒ 视为不可用（不返回半套）。
        let dir2 = dir.join("only_json");
        std::fs::create_dir_all(&dir2).unwrap();
        std::fs::write(dir2.join(format!("{EXTRA_PREFIX}2026_09_25.json")), "{}").unwrap();
        assert!(find_latest_extra_in(&dir2).is_none());
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// ROI 元数据 + 像素缓冲：切片正确、越界报错（不静默截断）。
    #[test]
    fn parse_rois_slices_pixels_and_rejects_overflow() {
        let pixels: Vec<u8> = (0..16u8).collect();
        let metas: Vec<RoiMeta> = serde_json::from_str(
            &format!(
                "[{},{}]",
                format_args!(
                    r#"{{"id":"left_pet_1_avatar","width":2,"height":2,"offset":0,"length":16}}"#
                ),
                format_args!(
                    r#"{{"id":"left_pet_1_name","width":0,"height":0,"offset":16,"length":0}}"#
                )
            ),
        )
        .unwrap();
        let regions = parse_rois(&metas, &pixels).unwrap();
        assert_eq!(regions.len(), 2);
        assert_eq!(regions[0].rgba, pixels);
        assert!(regions[1].rgba.is_empty());
        assert_eq!(regions[0].id, "left_pet_1_avatar");

        let bad: Vec<RoiMeta> = serde_json::from_str(
            r#"[{"id":"x","width":2,"height":2,"offset":8,"length":16}]"#,
        )
        .unwrap();
        assert!(parse_rois(&bad, &pixels).is_err());
        let _ = roi_json(&bad[0]);
    }

    /// 白名单：空串 = 不设限；非法 JSON ⇒ 整体回退全量（不半设）。
    #[test]
    fn parse_whitelist_all_or_nothing() {
        assert!(parse_whitelist("", "").is_none());
        assert!(parse_whitelist("[]", "").is_none());
        let wl = parse_whitelist(r#"[["花衣蝶",""]]"#, r#"[["千棘盔","磨损的样子"]]"#).unwrap();
        assert_eq!(wl.my_team.len(), 1);
        assert_eq!(wl.enemy_team, vec![("千棘盔".to_string(), "磨损的样子".to_string())]);
        // 我方非法 ⇒ 整体回退（不能只保留敌方收窄）
        assert!(parse_whitelist("not json", r#"[["千棘盔",""]]"#).is_none());
    }
}
