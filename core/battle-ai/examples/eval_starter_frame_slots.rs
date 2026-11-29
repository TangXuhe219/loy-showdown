//! 首发识别回归入口（整帧 12 槽 · v2 生产同路径）
//!
//! 目的：对真机回流首发帧（`tools/recognition_eval/samples/starter_frames/`，含多分辨率）
//! 跑一遍**与 Android 生产 Pass2 同路径**的识别，产出「逐帧逐槽」结果与命中率基线。
//!
//! ## 与生产链路的对齐口径（含显式登记的差异，L1-019）
//!
//! 对齐：
//! - **区域集合**：复刻 `RegionConfigLoader.roiRegionsFor("starter_select", w, h)` 的构造顺序
//!   （头像 `*_avatar` 携 RGBA → 问号 `random_mark_*` 映射为 `<槽>_question` → 名称 `*_name`
//!   文本区 → 文本白名单 `left/right_player_name`），并按 `toCalibRect` 的 ratio→像素换算裁剪。
//! - **标定桶选择**：按帧分辨率吸附最近桶（复刻 `RegionConfigLoader.snapFamily`：取
//!   `max(w,h)/min(w,h)`，在 `MOBILE_FAMILIES` 中按绝对差最小吸附），逐帧记录所用桶。
//!   故同批样本可含不同分辨率（2670x1200 → 2_33 桶；2340x1080 → 2_17 桶）。
//! - **识别入口**：`RecognitionPipeline::recognize_lineup_v2`（v2）。
//! - **掩码路径**：显式 `set_use_masked(true)`。生产 FFI `initMaskedTemplates` 加载成功后同样置
//!   true；`RecognitionPipeline::new()` 默认 false，不显式打开会静默退化到纯同源路径。
//! - **白名单预筛（我方）**：复刻生产「仅我方带白名单、敌方留空」的语义 —— 我方取 labels 真值
//!   （模拟生产 `savedMyPets`：用户自有队伍本就是真值），敌方留空（模拟首次遭遇
//!   `correctedEnemyTeam` 为空）。白名单在候选生成 / NCC 前过滤三套模板池，
//!   我方分区 = `left_` / `my_` 前缀区域。
//!
//! 差异（本入口不覆盖，显式登记）：
//! 1. **OCR 缺失**：生产的每区域 `ocr_text` 来自 Android ML Kit。本入口不接 OCR，所有区域
//!    `ocr_text = None` → `region_texts` 为空 → ① `display_name` 恒为 None；② 随机槽「名称反查」
//!    分支不会触发（故随机槽真值必须由 labels 人工给定，不能由本入口推断）。
//! 2. **场景判定**：生产 Pass2 的 `starter_select` 区域集不含「确认首发」锚点，Rust 内部
//!    `detect_with_regions` 恒返回 unknown，由 Android `overrideSceneType` 事后覆盖为
//!    starter_select。本入口同样以空 `ocr_text` 调用，`scene_internal` 预期 unknown，
//!    报告以 `scene_effective = starter_select` 记录覆盖后的生效场景。
//!    **对本次回归结论无影响**：`detect_tier_v2` 不消费 `scene`（仅凭 `right_pet_*_avatar`
//!    区域内容判定段位），`recognize_lineup_v2` 其余分支同样不依赖 `scene`。
//! 3. **问号区域→头像槽映射**：复刻 `questionAvatarSlot` 的 name 解析分支①（当前标定文件的
//!    `random_mark_{side}_{n}` 名与 id 均含左右与序号，分支②几何兜底不会触发，未复刻）。
//! 4. **旋转区域**：仅复刻 `rotation == 0` 的 rect 换算；lineup_selection 被消费的区域
//!    （头像/问号/名称/玩家名）rotation 均为 0。
//!
//! 已知基础设施缺口：`head_big_templates` 无文件级加载 API，只能传空切片
//! （与 Android 生产现状一致，非本入口引入）。
//!
//! ## 用法
//!
//! ```text
//! cargo run --offline -p battle-ai --example eval_starter_frame_slots -- [labels.json] [out.json]
//! ```
//! - `labels.json` 缺省 `tools/recognition_eval/labels/starter_frames_labels.json`；
//!   文件不存在则进入 no-labels 模式（只输出逐帧逐槽预测，不算命中率）。
//! - `out.json` 缺省 `tools/recognition_eval/out/starter_frame_report.json`。
//!
//! ## 退出码
//! - `0` hard_pass：有 labels 且槽位（精灵名）命中率 ≥ `HARD_THRESHOLD`
//! - `5` soft_pass：有 labels 且命中率 ∈ [`SOFT_THRESHOLD`, `HARD_THRESHOLD`)；或 no-labels 模式
//! - `10` fail：命中率 < `SOFT_THRESHOLD`，或无可用标签槽，或运行期错误

use std::collections::{BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Instant;

use battle_ai::image_recognition::recognition_pipeline::{RecognitionWhitelist, RoiRegionInput};
use battle_ai::image_recognition::{RecognitionPipeline, RecognizedPet, SceneType, Tier};
use serde::{Deserialize, Serialize};

/// 槽位（精灵名）命中率下限：低于此值判 fail。
const SOFT_THRESHOLD: f64 = 0.95;
/// 槽位（精灵名）命中率目标：达到即 hard_pass。
const HARD_THRESHOLD: f64 = 0.98;

/// 样本目录（版本化，随 repo）。
const SAMPLES_DIR: &str = "tools/recognition_eval/samples/starter_frames";
/// 缺省真值文件。
const DEFAULT_LABELS: &str = "tools/recognition_eval/labels/starter_frames_labels.json";
/// 缺省报告落盘路径。
const DEFAULT_OUT: &str = "tools/recognition_eval/out/starter_frame_report.json";

// ---------------------------------------------------------------------------
// 区域标定文件（assets/config/regions_mobile_*.json）
// ---------------------------------------------------------------------------

/// 标定桶族：(资产路径, 宽高比)。复刻 `RegionConfigLoader.MOBILE_FAMILIES`。
const MOBILE_FAMILIES: [(&str, f64); 2] = [
    (
        "assets/config/regions_mobile_2_33(2670x1200).json",
        2670.0 / 1200.0,
    ),
    (
        "assets/config/regions_mobile_2_17(2340x1080).json",
        2340.0 / 1080.0,
    ),
];

/// 按帧分辨率吸附最近标定桶，复刻 `RegionConfigLoader.snapFamily`：取长边/短边比，
/// 在 `MOBILE_FAMILIES` 中选绝对差最小者（并列取先者）。
fn snap_bucket_file(width: u32, height: u32) -> &'static str {
    let aspect = f64::from(width.max(height)) / f64::from(width.min(height));
    MOBILE_FAMILIES
        .iter()
        .min_by(|(_, a), (_, b)| (a - aspect).abs().total_cmp(&(b - aspect).abs()))
        .map(|(path, _)| *path)
        .unwrap_or(MOBILE_FAMILIES[0].0)
}

#[derive(Deserialize)]
struct RegionsFile {
    regions: HashMap<String, CalibRegion>,
}

/// 标定区域（仅取本入口消费所需字段；`description` 等忽略）。
#[derive(Deserialize)]
struct CalibRegion {
    #[allow(dead_code)]
    name: String,
    scene: String,
    top_ratio: f64,
    left_ratio: f64,
    width_ratio: f64,
    height_ratio: f64,
    /// 旋转角（度）。本入口仅复刻 `0` 的换算分支。
    #[serde(default)]
    rotation: f64,
}

/// ratio → 像素 rect，复刻 Android `toCalibRect` 的 `rotation == 0` 分支：
/// `left = (left_ratio * w).toInt()`（Float→Int 截断），`right = left + width_ratio * w`。
fn region_rect(r: &CalibRegion, width: u32, height: u32) -> (i64, i64, i64, i64) {
    let left = r.left_ratio * f64::from(width);
    let top = r.top_ratio * f64::from(height);
    let right = left + r.width_ratio * f64::from(width);
    let bottom = top + r.height_ratio * f64::from(height);
    // Kotlin `Float.toInt()` 为向零截断（本场景坐标恒非负 → 等价 floor）。
    let x = (left as i64).max(0);
    let y = (top as i64).max(0);
    let w = ((right as i64) - (left as i64)).max(0);
    let h = ((bottom as i64) - (top as i64)).max(0);
    (x, y, w, h)
}

// ---------------------------------------------------------------------------
// 真值标签（AI 读图草稿 → 人工确认后成为正式基线）
// ---------------------------------------------------------------------------

#[derive(Deserialize)]
struct LabelSet {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    name: String,
    /// 真值来源标注（草稿期 = ai_visual_draft_pending_human_confirm）。
    #[serde(rename = "truthSource", default)]
    truth_source: Option<String>,
    frames: Vec<LabelFrame>,
}

#[derive(Deserialize)]
struct LabelFrame {
    id: String,
    #[serde(rename = "sourceImage")]
    source_image: String,
    #[serde(rename = "expectedTier", default)]
    expected_tier: Option<String>,
    #[serde(rename = "myTeam", default)]
    my_team: Vec<LabelSlot>,
    #[serde(rename = "enemyTeam", default)]
    enemy_team: Vec<LabelSlot>,
}

#[derive(Deserialize)]
struct LabelSlot {
    slot: u32,
    #[serde(rename = "petName")]
    pet_name: String,
    /// 形态名；`None` / 空串 = 该槽不校验形态（草稿期常见）。
    #[serde(rename = "formName", default)]
    form_name: Option<String>,
    #[serde(rename = "isRandom", default)]
    is_random: bool,
    #[serde(rename = "displayName", default)]
    display_name: Option<String>,
}

// ---------------------------------------------------------------------------
// 报告结构
// ---------------------------------------------------------------------------

#[derive(Serialize)]
struct SlotView {
    slot: u32,
    pet_name: String,
    form_name: String,
    is_random: bool,
    display_name: Option<String>,
    confidence: f64,
    expected_pet: Option<String>,
    expected_form: Option<String>,
    expected_is_random: Option<bool>,
    pet_correct: Option<bool>,
    /// 仅当 pet 命中且 labels 给出了非空 `formName` 时才有值（否则不校验，见 `build_slot_views`）。
    form_correct: Option<bool>,
    is_random_correct: Option<bool>,
}

#[derive(Serialize)]
struct FrameReport {
    id: String,
    source_image: String,
    image_width: u32,
    image_height: u32,
    /// 本帧吸附到的标定桶资产路径（复刻 `snapFamily`）。
    regions_config: String,
    region_count: usize,
    tier: String,
    /// Rust 内部场景判定（预期 unknown，生产由 Android 覆盖）。
    scene_internal: String,
    /// 覆盖后的生效场景（本入口固定 starter_select）。
    scene_effective: String,
    my_team: Vec<SlotView>,
    enemy_team: Vec<SlotView>,
    frame_time_ms: f64,
}

#[derive(Serialize)]
struct EvalReport {
    /// v2（2026-09-18，台账 E-2）：新增 `harness` 字段（运行模式自证）。
    schema_version: u32,
    eval_name: String,
    code_revision: String,
    /// 运行模式自证（台账 E-2 修复）：记录本次运行时 `EVAL_*` 诊断开关的实际状态，
    /// 使报告可自述「这份结果是生产语义还是诊断模式」，无需回查调用环境。
    /// 注意：`code_revision` 不可作此判据（同一 git HEAD 下可跑出不同模式的结果）。
    harness: EvalHarness,
    /// 本批实际用到的标定桶（按分辨率吸附而定，多桶时逗号分隔，逐帧明细见 `frames[].regions_config`）。
    regions_config: String,
    samples_dir: String,
    labels_path: Option<String>,
    labels_truth_source: Option<String>,
    use_masked: bool,
    masked_template_count: usize,
    same_source_template_count: usize,
    head_big_template_count: usize,
    total_frames: usize,
    labeled_frames: usize,
    tier_checked: usize,
    tier_hits: usize,
    slot_total: usize,
    slot_pet_hits: usize,
    slot_pet_rate: f64,
    form_checked: usize,
    form_hits: usize,
    is_random_checked: usize,
    is_random_hits: usize,
    soft_threshold: f64,
    hard_threshold: f64,
    verdict: String,
    frames: Vec<FrameReport>,
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

/// 由本帧 labels 真值构造「仅我方」白名单，复刻生产 `petsToWhitelistJson` 语义：
/// `(petName, formName)` 二元组，`formName` 为空时取空串（生产 `ifBlank { displayName }`
/// 在无 OCR 的本入口下降级为空串）。敌方留空 → 模拟首次遭遇（`correctedEnemyTeam` 为空）。
///
/// 传入的 `form_name` 为**种子库具名口径**（人工确认真值），与生产 `resolveSavedMyTeam`
/// 取 `form.formName` 同源；模板索引把主形态记为 `""`，两者口径差异由核心侧
/// `filter_template_pools_by_whitelist` 的「形态口径降级」兜底。
/// `EVAL_*` 诊断开关的运行时快照（台账 E-2）：与实际生效行为**同源**（run() 开头读一次、
/// 传参消费，禁止读两处环境变量导致报告与行为漂移）。
#[derive(Serialize)]
struct EvalHarness {
    /// `EVAL_MY_FULL_POOL=1`：我方也走全量模板池（右池根因隔离诊断）；false = 生产语义（仅我方带白名单）。
    eval_my_full_pool: bool,
    /// `EVAL_ENEMY_WHITELIST=1`：敌方也传真值白名单（闭环上界诊断）；false = 生产语义（敌方留空）。
    eval_enemy_whitelist: bool,
}

fn build_my_whitelist(
    label: Option<&LabelFrame>,
    harness: &EvalHarness,
) -> RecognitionWhitelist {
    // TEMP-DIAG(2026-09-12)：右池根因隔离实验。开关状态由 run() 统一读取（harness 传入），
    // 报告经 `EvalReport.harness` 自述，见 EvalHarness 文档。
    let my_team = if harness.eval_my_full_pool {
        Vec::new()
    } else {
        label
            .map(|l| {
                l.my_team
                    .iter()
                    .filter(|s| !s.pet_name.trim().is_empty())
                    .map(|s| (s.pet_name.clone(), s.form_name.clone().unwrap_or_default()))
                    .collect()
            })
            .unwrap_or_default()
    };
    // TEMP-DIAG(2026-09-12)：闭环上界模式。开关状态同样经 harness 传入。
    let enemy_team = if harness.eval_enemy_whitelist {
        label
            .map(|l| {
                l.enemy_team
                    .iter()
                    .filter(|s| !s.pet_name.trim().is_empty())
                    .map(|s| (s.pet_name.clone(), s.form_name.clone().unwrap_or_default()))
                    .collect()
            })
            .unwrap_or_default()
    } else {
        Vec::new()
    };
    RecognitionWhitelist { my_team, enemy_team }
}

fn main() -> ExitCode {
    match run() {
        Ok(code) => code,
        Err(e) => {
            eprintln!("[eval_starter_frame_slots] 失败: {e}");
            ExitCode::from(10)
        }
    }
}

fn run() -> Result<ExitCode, String> {
    let repo_root = repo_root()?;
    let args: Vec<String> = std::env::args().collect();
    let labels_path = args
        .get(1)
        .map(PathBuf::from)
        .unwrap_or_else(|| repo_root.join(DEFAULT_LABELS));
    let out_path = args
        .get(2)
        .map(PathBuf::from)
        .unwrap_or_else(|| repo_root.join(DEFAULT_OUT));
    let samples_dir = repo_root.join(SAMPLES_DIR);

    // 0. 诊断开关快照（台账 E-2）：run() 内唯一读取点，白名单构造与报告自述共用，
    // 保证「报告记录的模式」与「实际生效的模式」同源不漂移。
    let harness = EvalHarness {
        eval_my_full_pool: std::env::var("EVAL_MY_FULL_POOL").ok().as_deref() == Some("1"),
        eval_enemy_whitelist: std::env::var("EVAL_ENEMY_WHITELIST").ok().as_deref() == Some("1"),
    };

    // 1. 区域标定：预加载全部标定桶族，逐帧按分辨率吸附取用（复刻生产 `snapFamily`）。
    let mut bucket_cfgs: HashMap<&'static str, RegionsFile> = HashMap::new();
    for (path, _) in MOBILE_FAMILIES {
        let cfg_path = repo_root.join(path);
        let cfg_text = std::fs::read_to_string(&cfg_path)
            .map_err(|e| format!("读取区域标定失败 {}: {e}", cfg_path.display()))?;
        let cfg: RegionsFile = serde_json::from_str(&cfg_text)
            .map_err(|e| format!("解析区域标定失败 {path}: {e}"))?;
        bucket_cfgs.insert(path, cfg);
    }

    // 2. 模板加载（生产公开 API）。
    let mut pipeline = RecognitionPipeline::new();
    let masked_count = pipeline.load_masked_templates_from_files(
        as_str(&repo_root.join("assets/data/head-templates_template_index.json"))?,
        as_str(&repo_root.join("assets/data/head-templates_templates.bin"))?,
    )?;
    let source_count = pipeline.load_templates_from_files(
        as_str(&repo_root.join("assets/data/head_template_index.json"))?,
        as_str(&repo_root.join("assets/data/head_templates.bin"))?,
    )?;
    // 关键：与生产一致显式开启掩码路径（new() 默认 false）。
    pipeline.set_use_masked(true);
    let head_big_count = pipeline.head_big_templates.len();

    // 3. 真值（可选）。
    let labels: Option<LabelSet> = if labels_path.exists() {
        let text = std::fs::read_to_string(&labels_path)
            .map_err(|e| format!("读取 labels 失败 {}: {e}", labels_path.display()))?;
        Some(serde_json::from_str(&text).map_err(|e| format!("解析 labels 失败: {e}"))?)
    } else {
        None
    };
    let label_index: HashMap<&str, &LabelFrame> = labels
        .as_ref()
        .map(|l| l.frames.iter().map(|f| (f.source_image.as_str(), f)).collect())
        .unwrap_or_default();

    // 4. 枚举样本帧。
    let mut frame_paths: Vec<PathBuf> = std::fs::read_dir(&samples_dir)
        .map_err(|e| format!("读取样本目录失败 {}: {e}", samples_dir.display()))?
        .filter_map(|e| e.ok().map(|e| e.path()))
        .filter(|p| {
            p.extension()
                .and_then(|x| x.to_str())
                .map(|x| {
                    x.eq_ignore_ascii_case("jpg")
                        || x.eq_ignore_ascii_case("jpeg")
                        || x.eq_ignore_ascii_case("png")
                })
                .unwrap_or(false)
        })
        .collect();
    frame_paths.sort();

    // 5. 逐帧识别。
    let mut reports: Vec<FrameReport> = Vec::with_capacity(frame_paths.len());
    let (mut tier_checked, mut tier_hits) = (0usize, 0usize);
    let (mut slot_total, mut slot_pet_hits) = (0usize, 0usize);
    let (mut form_checked, mut form_hits) = (0usize, 0usize);
    let (mut rand_checked, mut rand_hits) = (0usize, 0usize);
    // 本批实际用到的标定桶（按分辨率吸附而定，报告汇总用）。
    let mut used_buckets: BTreeSet<String> = BTreeSet::new();

    for path in &frame_paths {
        let file_name = path
            .file_name()
            .and_then(|s| s.to_str())
            .ok_or_else(|| format!("无法取文件名: {}", path.display()))?
            .to_string();
        let (rgba, width, height) = load_rgba(path)?;
        let frame = FramePixels { rgba, width, height };

        // 逐帧按分辨率吸附标定桶（与生产 `snapFamily` 同口径）。
        let bucket = snap_bucket_file(width, height);
        used_buckets.insert(bucket.to_string());
        let cfg = bucket_cfgs
            .get(bucket)
            .ok_or_else(|| format!("标定桶未预加载: {bucket}"))?;

        // TEMP-DIAG: 帧分隔符（AVATAR_MATCH_DIAG=1），与 [slot_diag]/[match_diag] 交错配对。
        if std::env::var("AVATAR_MATCH_DIAG").is_ok() {
            eprintln!("[frame_diag] {file_name}");
        }

        let rois = build_roi_regions(&cfg.regions, &frame);
        let label = label_index.get(file_name.as_str()).copied();
        // 复刻生产「仅我方带白名单、敌方留空」：我方取 labels 真值（模拟 `savedMyPets`），
        // 敌方留空（模拟首次遭遇 `correctedEnemyTeam` 为空）。
        let whitelist = build_my_whitelist(label, &harness);
        let whitelist_ref = if whitelist.is_empty() {
            None
        } else {
            Some(&whitelist)
        };
        let t0 = Instant::now();
        // 离线评估无对局上下文：门禁传 false（结算分支不采信图标信号）。
        let result = pipeline.recognize_lineup_v2(&rois, "", whitelist_ref, false);
        let frame_time_ms = t0.elapsed().as_secs_f64() * 1000.0;

        let my_team = build_slot_views(&result.my_team, label.map(|l| l.my_team.as_slice()));
        let enemy_team = build_slot_views(&result.enemy_team, label.map(|l| l.enemy_team.as_slice()));

        // 指标累计。
        if let Some(l) = label {
            if let Some(expected) = l.expected_tier.as_deref() {
                tier_checked += 1;
                if tier_str(result.tier) == expected {
                    tier_hits += 1;
                }
            }
        }
        for s in my_team.iter().chain(enemy_team.iter()) {
            if let Some(ok) = s.pet_correct {
                slot_total += 1;
                if ok {
                    slot_pet_hits += 1;
                }
            }
            if let Some(ok) = s.form_correct {
                form_checked += 1;
                if ok {
                    form_hits += 1;
                }
            }
            if let Some(ok) = s.is_random_correct {
                rand_checked += 1;
                if ok {
                    rand_hits += 1;
                }
            }
        }

        let id = path
            .file_stem()
            .and_then(|s| s.to_str())
            .unwrap_or("-")
            .to_string();
        reports.push(FrameReport {
            id,
            source_image: file_name,
            image_width: width,
            image_height: height,
            regions_config: bucket.to_string(),
            region_count: rois.len(),
            tier: tier_str(result.tier).to_string(),
            scene_internal: scene_str(result.scene_type).to_string(),
            // 与生产 overrideSceneType 对齐：本入口按 lineup_selection 区域集取帧，
            // 生效场景固定 starter_select。
            scene_effective: "starter_select".to_string(),
            my_team,
            enemy_team,
            frame_time_ms: round6(frame_time_ms),
        });
    }

    let slot_pet_rate = if slot_total > 0 {
        slot_pet_hits as f64 / slot_total as f64
    } else {
        0.0
    };
    let verdict = if labels.is_none() {
        "no_labels"
    } else if slot_total == 0 {
        "no_labeled_slots"
    } else if slot_pet_rate >= HARD_THRESHOLD {
        "hard_pass"
    } else if slot_pet_rate >= SOFT_THRESHOLD {
        "soft_pass"
    } else {
        "fail"
    };

    let report = EvalReport {
        schema_version: 2,
        eval_name: labels
            .as_ref()
            .map(|l| l.name.clone())
            .unwrap_or_else(|| "starter_frames_real_device".to_string()),
        code_revision: detect_code_revision(&repo_root),
        harness,
        regions_config: used_buckets.into_iter().collect::<Vec<_>>().join(","),
        samples_dir: SAMPLES_DIR.to_string(),
        labels_path: if labels.is_some() {
            Some(labels_path.display().to_string())
        } else {
            None
        },
        labels_truth_source: labels.as_ref().and_then(|l| l.truth_source.clone()),
        use_masked: true,
        masked_template_count: masked_count,
        same_source_template_count: source_count,
        head_big_template_count: head_big_count,
        total_frames: reports.len(),
        labeled_frames: reports
            .iter()
            .filter(|r| label_index.contains_key(r.source_image.as_str()))
            .count(),
        tier_checked,
        tier_hits,
        slot_total,
        slot_pet_hits,
        slot_pet_rate: round6(slot_pet_rate),
        form_checked,
        form_hits,
        is_random_checked: rand_checked,
        is_random_hits: rand_hits,
        soft_threshold: SOFT_THRESHOLD,
        hard_threshold: HARD_THRESHOLD,
        verdict: verdict.to_string(),
        frames: reports,
    };

    // 落盘。
    if let Some(parent) = out_path.parent() {
        std::fs::create_dir_all(parent)
            .map_err(|e| format!("创建报告目录失败 {}: {e}", parent.display()))?;
    }
    let json = serde_json::to_string_pretty(&report)
        .map_err(|e| format!("序列化报告失败: {e}"))?;
    std::fs::write(&out_path, json)
        .map_err(|e| format!("写报告失败 {}: {e}", out_path.display()))?;

    println!(
        "[eval_starter_frame_slots] verdict={} frames={} labeled={} tier={}/{} slot(pet)={}/{} ({:.4}) form={}/{} random={}/{}",
        report.verdict,
        report.total_frames,
        report.labeled_frames,
        report.tier_hits,
        report.tier_checked,
        report.slot_pet_hits,
        report.slot_total,
        report.slot_pet_rate,
        report.form_hits,
        report.form_checked,
        report.is_random_hits,
        report.is_random_checked,
    );
    println!("[eval_starter_frame_slots] 报告: {}", out_path.display());

    // 退出码三态（对齐文件头文档口径，台账 E-1 修复，2026-09-18）：
    // - 0  hard_pass
    // - 5  soft_pass 或 no_labels 模式（不算挂，可观察）
    // - 10 fail（命中率 < SOFT_THRESHOLD）或 no_labeled_slots（无可用标签槽）
    // 运行期错误由 main 的 Err 分支返回 10。
    Ok(match report.verdict.as_str() {
        "hard_pass" => ExitCode::from(0),
        "fail" | "no_labeled_slots" => ExitCode::from(10),
        _ => ExitCode::from(5),
    })
}

// ---------------------------------------------------------------------------
// ROI 区域构造（复刻 RegionConfigLoader.roiRegionsFor 的 starter_select 分支）
// ---------------------------------------------------------------------------

/// 一帧的整屏像素。
struct FramePixels {
    rgba: Vec<u8>,
    width: u32,
    height: u32,
}

/// 复刻 `roiRegionsFor("starter_select", w, h)` 的区域集合与顺序。
///
/// 顺序：左 1..6 头像 → 右 1..6 头像 → 左/右问号 → 左/右名称 → 文本白名单。
/// （生产按标定 JSON 的列表顺序遍历，JSON 中左 1..6 在右之前，故等价。）
fn build_roi_regions(cfg: &HashMap<String, CalibRegion>, frame: &FramePixels) -> Vec<RoiRegionInput> {
    const SCENE: &str = "lineup_selection";
    const SIDES: [&str; 2] = ["left", "right"];

    let mut out: Vec<RoiRegionInput> = Vec::new();
    let mut added: HashSet<String> = HashSet::new();

    // 1) 头像区域（textOnly=false，携带 RGBA）。
    for side in SIDES {
        for n in 1..=6u32 {
            let id = format!("{side}_pet_{n}_avatar");
            let Some(r) = cfg.get(&id) else { continue };
            if r.scene != SCENE {
                continue;
            }
            push_pixel_region(&mut out, &mut added, &id, r, frame);
        }
    }

    // 1b) 问号角标区域（携带 RGBA）：`random_mark_{side}_{n}` → `{side}_pet_{n}_question`。
    for side in SIDES {
        for n in 1..=6u32 {
            let src_id = format!("random_mark_{side}_{n}");
            let Some(r) = cfg.get(&src_id) else { continue };
            if r.scene != SCENE {
                continue;
            }
            let out_id = format!("{side}_pet_{n}_question");
            push_pixel_region(&mut out, &mut added, &out_id, r, frame);
        }
    }

    // 2) 头像派生名称区域（textOnly=true）。
    for side in SIDES {
        for n in 1..=6u32 {
            let id = format!("{side}_pet_{n}_name");
            let Some(r) = cfg.get(&id) else { continue };
            if r.scene != SCENE {
                continue;
            }
            push_text_region(&mut out, &mut added, &id, r, frame);
        }
    }

    // 3) 文本白名单区域（lineup_selection）。
    for id in ["left_player_name", "right_player_name"] {
        let Some(r) = cfg.get(id) else { continue };
        if r.scene != SCENE {
            continue;
        }
        push_text_region(&mut out, &mut added, id, r, frame);
    }

    out
}

/// 追加一个携带 RGBA 的区域（裁剪子图）。越界像素按裁剪后实际尺寸收敛。
fn push_pixel_region(
    out: &mut Vec<RoiRegionInput>,
    added: &mut HashSet<String>,
    id: &str,
    r: &CalibRegion,
    frame: &FramePixels,
) {
    if !added.insert(id.to_string()) {
        return;
    }
    let (x, y, w, h) = region_rect(r, frame.width, frame.height);
    let Some((rgba, cw, ch)) = crop_rgba(&frame.rgba, frame.width, frame.height, x, y, w, h) else {
        eprintln!("[eval_starter_frame_slots] 区域越界/空，跳过: {id} ({w}x{h}@{x},{y})");
        return;
    };
    if (cw as i64) != w || (ch as i64) != h {
        // 问号剔除依赖「屏幕坐标 ∩ 头像屏幕矩形」的几何换算，裁剪被收敛会破坏该换算。
        eprintln!(
            "[eval_starter_frame_slots] 警告: 区域 {id} 裁剪被边界收敛 {}x{} -> {cw}x{ch}",
            w, h
        );
    }
    out.push(RoiRegionInput {
        id: id.to_string(),
        rgba,
        width: cw,
        height: ch,
        screen_x: x as u32,
        screen_y: y as u32,
        ocr_text: None,
        confidence: None,
    });
}

/// 追加一个纯文本区域（无 RGBA；本入口无 OCR → `ocr_text = None`）。
fn push_text_region(
    out: &mut Vec<RoiRegionInput>,
    added: &mut HashSet<String>,
    id: &str,
    r: &CalibRegion,
    frame: &FramePixels,
) {
    if !added.insert(id.to_string()) {
        return;
    }
    let (x, y, w, h) = region_rect(r, frame.width, frame.height);
    out.push(RoiRegionInput {
        id: id.to_string(),
        rgba: Vec::new(),
        width: w as u32,
        height: h as u32,
        screen_x: x as u32,
        screen_y: y as u32,
        ocr_text: None,
        confidence: None,
    });
}

/// 从整屏 RGBA 裁剪子图（越界收敛；空区域返回 None）。
fn crop_rgba(
    src: &[u8],
    src_w: u32,
    src_h: u32,
    x: i64,
    y: i64,
    w: i64,
    h: i64,
) -> Option<(Vec<u8>, u32, u32)> {
    let x0 = x.max(0).min(i64::from(src_w));
    let y0 = y.max(0).min(i64::from(src_h));
    let x1 = (x + w).max(0).min(i64::from(src_w));
    let y1 = (y + h).max(0).min(i64::from(src_h));
    if x1 <= x0 || y1 <= y0 {
        return None;
    }
    let cw = (x1 - x0) as u32;
    let ch = (y1 - y0) as u32;
    let row_bytes = (cw as usize) * 4;
    let mut out = Vec::with_capacity(row_bytes * ch as usize);
    for yy in y0..y1 {
        let start = ((yy as u32 * src_w + x0 as u32) * 4) as usize;
        let end = start + row_bytes;
        if end > src.len() {
            return None;
        }
        out.extend_from_slice(&src[start..end]);
    }
    Some((out, cw, ch))
}

// ---------------------------------------------------------------------------
// 结果 → 报告视图
// ---------------------------------------------------------------------------

fn build_slot_views(pets: &[RecognizedPet], expected: Option<&[LabelSlot]>) -> Vec<SlotView> {
    pets.iter()
        .enumerate()
        .map(|(i, pet)| {
            // 槽位号按出现顺序 = 标定槽序号（左 1..6 / 右 1..6）。
            let slot = (i as u32) + 1;
            let exp = expected.and_then(|list| list.iter().find(|s| s.slot == slot));
            let expected_pet = exp.map(|s| s.pet_name.clone());
            let expected_form = exp
                .and_then(|s| s.form_name.clone())
                .filter(|f| !f.trim().is_empty());
            let expected_is_random = exp.map(|s| s.is_random);
            let pet_correct = expected_pet.as_ref().map(|p| *p == pet.pet_name);
            // 形态判定口径（CORR-RECOG-003）：仅当 pet 命中且真值给出 formName 时才校验形态。
            // pet 未命中时形态无从谈起（识别器可能随便给个 form），返回 None 表示「不纳入统计」；
            // 同时取消旧的「识别返回空 form 亦算对」空过语义（vacuous pass）。
            let form_correct = match (pet_correct, expected_form.as_ref()) {
                (Some(true), Some(f)) => Some(*f == pet.form_name),
                _ => None,
            };
            let is_random_correct = expected_is_random.map(|r| r == pet.is_random);
            SlotView {
                slot,
                pet_name: pet.pet_name.clone(),
                form_name: pet.form_name.clone(),
                is_random: pet.is_random,
                display_name: pet.display_name.clone(),
                confidence: round6(pet.confidence),
                expected_pet,
                expected_form,
                expected_is_random,
                pet_correct,
                form_correct,
                is_random_correct,
            }
        })
        .collect()
}

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

fn repo_root() -> Result<PathBuf, String> {
    Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .map(Path::to_path_buf)
        .ok_or_else(|| "无法从 CARGO_MANIFEST_DIR 推导仓库根".to_string())
}

fn as_str(p: &Path) -> Result<&str, String> {
    p.to_str().ok_or_else(|| format!("非 UTF-8 路径: {}", p.display()))
}

fn load_rgba(path: &Path) -> Result<(Vec<u8>, u32, u32), String> {
    let img = image::open(path).map_err(|e| format!("解码图片失败 {}: {e}", path.display()))?;
    let rgba = img.to_rgba8();
    let (w, h) = (rgba.width(), rgba.height());
    Ok((rgba.into_raw(), w, h))
}

fn tier_str(t: Tier) -> &'static str {
    match t {
        Tier::MasterBelow => "master_below",
        Tier::MasterAbove => "master_above",
        Tier::Unknown => "unknown",
    }
}

fn scene_str(s: SceneType) -> &'static str {
    match s {
        SceneType::StarterSelect => "starter_select",
        SceneType::Battle4Skills => "battle_4skills",
        SceneType::Battle7Skills => "battle_7skills",
        SceneType::BattleResult => "battle_result",
        SceneType::Unknown => "unknown",
    }
}

fn round6(v: f64) -> f64 {
    (v * 1_000_000.0).round() / 1_000_000.0
}

/// 代码版本（与 `tests/scene_detector_test.rs` / `eval_avatar_form_top1.rs` 同口径）。
fn detect_code_revision(repo_root: &Path) -> String {
    if let Ok(rev) = std::env::var("GIT_REVISION") {
        if !rev.trim().is_empty() {
            return rev;
        }
    }
    std::process::Command::new("git")
        .args(["rev-parse", "--short", "HEAD"])
        .current_dir(repo_root)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown".to_string())
}
