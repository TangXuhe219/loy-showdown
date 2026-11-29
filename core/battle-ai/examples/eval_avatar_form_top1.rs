//! 精灵小头像「形态判别」评测入口（Phase 0-2）。
//!
//! 定位：Phase 1-5 所有改动（颜色口径对齐 / 48→64 网格 / 12-bin→N bin / 模板包自描述…）
//! 的**唯一「改前 vs 改后」对照尺**。本入口只读生产代码的公开 API，不修改任何生产代码。
//!
//! 运行：
//! ```text
//! cargo run -p battle-ai --example eval_avatar_form_top1                       # 仅打印评测报告
//! cargo run -p battle-ai --example eval_avatar_form_top1 -- <out.json>        # 同时落盘 JSON 报告
//! ```
//!
//! ## 当前实际实现效果（口径说明，勿凭想象推断）
//!
//! 1. **数据源**：读 `tools/ml/avatar_trainer/eval_set/pethead/labels.json`（Phase 0-1 交付的
//!    8 例难例回归集：组 32「同色异形」4 例 + 组 44「同形异色」4 例）。
//! 2. **ROI**：直接用 labels.json 的 `roiRect`（闭区间 `[x0,y0,x1,y1]`）从样例图上裁子图，
//!    与 `tools/generate_masked_templates.py::compute_content_bbox` **同口径**（alpha>1 的内容框）。
//!    禁止改用整幅 256×256（透明背景 RGB 会被 `saliency_bbox` 误判为前景并污染颜色直方图）。
//! 3. **模板**：`RecognitionPipeline` 从 `assets/data/` 加载 masked 模板（1053 条，48×48）
//!    与 same-source 模板（1053 条，降级路径用）。`head_big_templates` 当前**无文件级加载 API**
//!    （仅 `set_head_big_templates` setter，FFI 侧亦无入口），故本入口只能传空切片——这会削弱
//!    降级路径（B4）的 recall，属**已知基础设施缺口**，不影响 masked 主路径的形态级评测。
//! 4. **评判独立于 `success`**：`AvatarMatchResult.success` 需 `best_score >= 0.85`
//!    （`MASKED_NCC_THRESHOLD`），未达标即降级 same-source 路径。故本入口的形态级 Top-1 / Top-K
//!    一律**直接取 `top_candidates`**（masked 路径 NCC 精排前 5），同时把引擎语义
//!    （`success` / `confidence` / `from_same_source`）作为诊断列记录，不参与判定。
//! 5. **命中定义**：「形态级 Top-1 命中」= Top-1 候选的 `(pet_name, form)` **同时**等于
//!    `expectedPet` / `expectedForm`（仅 form 相同但 pet 不同不计命中，避免跨精灵同名形态误报）。
//!    `form` 取值为空字符串 `""` 表示默认/基础形态，与模板库口径一致。
//! 6. **错例兜底检查**：`!命中 && 引擎 success == true` 记为 `fallback_violation`
//!    （自信的错答未被兜底捕获）→ 判为「错例 NCC 兜底不满足」，直接退出码 10。
//! 7. **基线可比性（版本内嵌）**：报告内嵌 `code_revision`（`GIT_REVISION` 环境变量 →
//!    `git rev-parse --short HEAD` → `"unknown"`）与 `code_version`——同名基线 JSON 每次重跑
//!    覆盖，靠该字段判断当前基线是否同一份代码产出（`core/Cargo.toml` version 恒为 `0.1.0`，
//!    无法定位修订）。
//! 8. **单帧识别耗时**：记录每例 `match_avatar_masked` 耗时与 `total` / `mean`（方案 §6.4）。
//!    Phase 3 换 64 / 96 档后与本基线对照，若均值增幅 > 50% 须在交付说明显式标注
//!    （L1-015 热路径性能红线可见性要求）。
//!
//! ## 退出码三态（改造方案 v2 §8.3）
//!
//! - `0`：硬达标（形态级 Top-1 ≥ 98% 且错例兜底全部满足）
//! - `5`：仅软达标（≥ 95% 但 < 98%，不触发 R2 立项）
//! - `10`：未达软达标（< 95%）或错例兜底不满足，或评测无法运行（模板/样本加载失败）
//!
//! 合规声明：✅ 本文件为 examples 评测工具，不涉及生产路径；只读公开 API，零副作用（除可选报告落盘）。
//! 对齐 L1-019（近似/口径显式登记）、L2-014（recog_verify 基线收敛）。

use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::time::Instant;

use battle_ai::image_recognition::{match_avatar_masked, AvatarCandidate, MaskedSceneParams, RecognitionPipeline};
use serde::{Deserialize, Serialize};

/// 软达标阈值（形态级 Top-1）。
const SOFT_THRESHOLD: f64 = 0.95;
/// 硬达标阈值（形态级 Top-1）。
const HARD_THRESHOLD: f64 = 0.98;

// ─────────────────────────── 输入契约（labels.json） ───────────────────────────

#[derive(Deserialize)]
struct EvalSet {
    #[serde(rename = "schemaVersion")]
    schema_version: u32,
    name: String,
    cases: Vec<EvalCase>,
}

#[derive(Deserialize)]
struct EvalCase {
    id: String,
    #[serde(rename = "sourceImage")]
    source_image: String,
    #[serde(rename = "roiRect")]
    roi_rect: [u32; 4],
    #[serde(rename = "expectedPet")]
    expected_pet: String,
    #[serde(rename = "expectedForm")]
    expected_form: String,
    category: String,
    #[serde(default)]
    note: Option<String>,
}

// ─────────────────────────── 输出报告 ───────────────────────────

#[derive(Serialize)]
struct CandidateView {
    pet_name: String,
    form: String,
    score: f64,
    from_same_source: bool,
}

impl From<&AvatarCandidate> for CandidateView {
    fn from(c: &AvatarCandidate) -> Self {
        Self {
            pet_name: c.pet_name.clone(),
            form: c.form.clone(),
            score: round6(c.score),
            from_same_source: c.from_same_source,
        }
    }
}

#[derive(Serialize)]
struct CaseReport {
    id: String,
    category: String,
    expected_pet: String,
    expected_form: String,
    /// 形态级 Top-1 是否命中（pet 与 form 同时一致）。
    top1_correct: bool,
    /// 期望形态是否出现在 masked 路径 Top-5 内。
    top5_contains: bool,
    /// masked 路径 Top-1（形态级判定的实际依据）。
    masked_top1_pet: String,
    masked_top1_form: String,
    masked_top1_score: f64,
    /// 该例 masked 路径单帧识别耗时（毫秒）：颜色粗筛 + 显著性对齐 + 掩码 NCC 全链路。
    frame_time_ms: f64,
    /// 引擎 JSON 语义（诊断列，不参与判定）。
    engine_success: bool,
    engine_from_same_source: bool,
    engine_confidence: f64,
    engine_pet: String,
    engine_form: String,
    /// 错例却被引擎自信接受（未被兜底捕获）→ 兜底不满足。
    fallback_violation: bool,
    top5: Vec<CandidateView>,
    #[serde(skip_serializing_if = "Option::is_none")]
    note: Option<String>,
}

#[derive(Serialize)]
struct EvalReport {
    schema_version: u32,
    eval_set: String,
    /// 代码修订号（基线可比性追溯）：`GIT_REVISION` 环境变量 → `git rev-parse --short HEAD`
    /// → `"unknown"`。`core/Cargo.toml` 的 workspace version 恒为 `0.1.0`，不足以定位修订，
    /// 故基线必须内嵌本字段，否则同名 JSON 每次重跑覆盖后无法判断「基线是否同一份代码产出」。
    code_revision: String,
    /// Rust 包版本（`CARGO_PKG_VERSION`，当前 `0.1.0`，仅作粗粒度标识）。
    code_version: String,
    /// 本次评测所用模板规模（masked / same-source）。
    masked_template_count: usize,
    same_source_template_count: usize,
    /// head_big 模板数（当前恒为 0，见文件头「已知基础设施缺口」）。
    head_big_template_count: usize,
    total: usize,
    top1_hits: usize,
    top1_rate: f64,
    top5_hits: usize,
    top5_rate: f64,
    soft_threshold: f64,
    hard_threshold: f64,
    soft_required_hits: usize,
    hard_required_hits: usize,
    fallback_violations: usize,
    /// 单帧识别耗时统计（`match_avatar_masked` 单次调用，毫秒；`total` / `mean`）。
    /// Phase 3 换 64 / 96 档后与本基线对照：若均值增幅 > 50% 须在交付说明显式标注
    /// （改造方案 v2 §6.4，L1-015 热路径性能红线可见性要求）。
    frame_time_ms_total: f64,
    frame_time_ms_mean: f64,
    /// "hard_pass" / "soft_pass" / "fail"
    verdict: String,
    cases: Vec<CaseReport>,
}

fn round6(v: f64) -> f64 {
    (v * 1_000_000.0).round() / 1_000_000.0
}

/// 向上取整的达标命中数（小样本下 95% 与 98% 可能要求同一命中数）。
fn required_hits(rate: f64, total: usize) -> usize {
    ((rate * total as f64) - 1e-9).ceil().max(0.0) as usize
}

/// 代码修订号（基线可比性追溯）。
///
/// 优先 `GIT_REVISION` 环境变量（CI 注入），其次在工作区执行
/// `git rev-parse --short HEAD`；两者都不可得时返回 `"unknown"`。
/// 修复「同名基线每次重跑覆盖、无法判断是否同一份代码产出」的缺口。
fn detect_code_revision(repo_root: &Path) -> String {
    if let Ok(rev) = std::env::var("GIT_REVISION") {
        let rev = rev.trim();
        if !rev.is_empty() {
            return rev.to_string();
        }
    }
    std::process::Command::new("git")
        .arg("rev-parse")
        .arg("--short")
        .arg("HEAD")
        .current_dir(repo_root)
        .output()
        .ok()
        .filter(|o| o.status.success())
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "unknown".to_string())
}

fn main() -> ExitCode {
    match run() {
        Ok(code) => code,
        Err(msg) => {
            eprintln!("[eval_avatar_form_top1] 无法完成评测：{msg}");
            // 无法评测视为未达标（退出码 10，对齐 §8.3 第三态）。
            ExitCode::from(10)
        }
    }
}

fn run() -> Result<ExitCode, String> {
    // 仓库根 = core/battle-ai/../..（与 tests/scene_detector_test.rs 同口径）。
    let repo_root = Path::new(env!("CARGO_MANIFEST_DIR"))
        .parent()
        .and_then(|p| p.parent())
        .ok_or_else(|| "无法从 CARGO_MANIFEST_DIR 推导仓库根".to_string())?
        .to_path_buf();

    // 基线可比性：内嵌代码修订号（同名 JSON 每次重跑覆盖 → 必须能从内容判断是否同一份代码产出）。
    let code_revision = detect_code_revision(&repo_root);
    println!(
        "[eval_avatar_form_top1] 代码修订: {code_revision}（battle-ai v{}）",
        env!("CARGO_PKG_VERSION")
    );

    let eval_set_path = repo_root.join("tools/ml/avatar_trainer/eval_set/pethead/labels.json");
    let eval_set = load_eval_set(&eval_set_path)?;
    println!(
        "[eval_avatar_form_top1] 回归集: {} (schemaVersion={}, cases={})",
        eval_set.name,
        eval_set.schema_version,
        eval_set.cases.len()
    );

    // ── 模板加载（生产 API，当前 48×48 / 12-bin 口径）──
    let mut pipeline = RecognitionPipeline::new();
    let masked_index = repo_root.join("assets/data/head-templates_template_index.json");
    let masked_bin = repo_root.join("assets/data/head-templates_templates.bin");
    let masked_count = pipeline
        .load_masked_templates_from_files(
            masked_index.to_str().ok_or("masked index 路径非 UTF-8")?,
            masked_bin.to_str().ok_or("masked bin 路径非 UTF-8")?,
        )
        .map_err(|e| format!("加载 masked 模板失败: {e}"))?;

    let source_index = repo_root.join("assets/data/head_template_index.json");
    let source_bin = repo_root.join("assets/data/head_templates.bin");
    let source_count = pipeline
        .load_templates_from_files(
            source_index.to_str().ok_or("source index 路径非 UTF-8")?,
            source_bin.to_str().ok_or("source bin 路径非 UTF-8")?,
        )
        .map_err(|e| format!("加载 same-source 模板失败: {e}"))?;

    println!(
        "[eval_avatar_form_top1] 模板: masked={} same_source={} head_big={}",
        masked_count,
        source_count,
        pipeline.head_big_templates.len()
    );

    let scene_params = MaskedSceneParams::default();
    let mut case_reports: Vec<CaseReport> = Vec::with_capacity(eval_set.cases.len());

    for case in &eval_set.cases {
        let image_path = repo_root.join(&case.source_image);
        let (rgba, full_w, full_h) = load_rgba(&image_path)?;

        // roiRect 为闭区间 [x0, y0, x1, y1] → 裁剪宽高需 +1。
        let [x0, y0, x1, y1] = case.roi_rect;
        if x1 < x0 || y1 < y0 || x1 >= full_w || y1 >= full_h {
            return Err(format!(
                "用例 {} 的 roiRect {:?} 越界（图像 {}×{}）",
                case.id, case.roi_rect, full_w, full_h
            ));
        }
        let crop_w = x1 - x0 + 1;
        let crop_h = y1 - y0 + 1;
        let sub = crop_rgba(&rgba, full_w, x0, y0, crop_w, crop_h);

        let t0 = Instant::now();
        let result = match_avatar_masked(
            &sub,
            crop_w,
            crop_h,
            &pipeline.masked_templates,
            &pipeline.same_source_templates,
            &pipeline.head_big_templates,
            &scene_params,
            None,
        );
        // 单帧识别耗时（含颜色粗筛 + 显著性对齐 + 掩码 NCC 全链路），供 Phase 3 性能对照。
        let frame_time_ms = t0.elapsed().as_secs_f64() * 1000.0;

        let top5: Vec<CandidateView> = result.top_candidates.iter().map(CandidateView::from).collect();
        let top1 = result.top_candidates.first();
        let masked_top1_pet = top1.map(|c| c.pet_name.clone()).unwrap_or_default();
        let masked_top1_form = top1.map(|c| c.form.clone()).unwrap_or_default();
        let masked_top1_score = top1.map(|c| c.score).unwrap_or(0.0);

        let top1_correct =
            masked_top1_pet == case.expected_pet && masked_top1_form == case.expected_form;
        let top5_contains = result.top_candidates.iter().any(|c| {
            c.pet_name == case.expected_pet && c.form == case.expected_form
        });
        let fallback_violation = !top1_correct && result.success;

        case_reports.push(CaseReport {
            id: case.id.clone(),
            category: case.category.clone(),
            expected_pet: case.expected_pet.clone(),
            expected_form: case.expected_form.clone(),
            top1_correct,
            top5_contains,
            masked_top1_pet,
            masked_top1_form,
            masked_top1_score: round6(masked_top1_score),
            frame_time_ms: round6(frame_time_ms),
            engine_success: result.success,
            engine_from_same_source: result.from_same_source,
            engine_confidence: round6(result.confidence),
            engine_pet: result.pet_name.clone(),
            engine_form: result.form.clone(),
            fallback_violation,
            top5,
            note: case.note.clone(),
        });
    }

    // ── 汇总 ──
    let total = case_reports.len();
    let top1_hits = case_reports.iter().filter(|c| c.top1_correct).count();
    let top5_hits = case_reports.iter().filter(|c| c.top5_contains).count();
    let fallback_violations = case_reports.iter().filter(|c| c.fallback_violation).count();
    let top1_rate = if total == 0 { 0.0 } else { top1_hits as f64 / total as f64 };
    let top5_rate = if total == 0 { 0.0 } else { top5_hits as f64 / total as f64 };
    let frame_time_ms_total: f64 = case_reports.iter().map(|c| c.frame_time_ms).sum();
    let frame_time_ms_mean = if total == 0 { 0.0 } else { frame_time_ms_total / total as f64 };

    let soft_required = required_hits(SOFT_THRESHOLD, total);
    let hard_required = required_hits(HARD_THRESHOLD, total);
    let verdict = if fallback_violations > 0 {
        "fail"
    } else if top1_hits >= hard_required {
        "hard_pass"
    } else if top1_hits >= soft_required {
        "soft_pass"
    } else {
        "fail"
    };

    let report = EvalReport {
        schema_version: eval_set.schema_version,
        eval_set: eval_set.name.clone(),
        code_revision,
        code_version: env!("CARGO_PKG_VERSION").to_string(),
        masked_template_count: masked_count,
        same_source_template_count: source_count,
        head_big_template_count: pipeline.head_big_templates.len(),
        total,
        top1_hits,
        top1_rate: round6(top1_rate),
        top5_hits,
        top5_rate: round6(top5_rate),
        soft_threshold: SOFT_THRESHOLD,
        hard_threshold: HARD_THRESHOLD,
        soft_required_hits: soft_required,
        hard_required_hits: hard_required,
        fallback_violations,
        frame_time_ms_total: round6(frame_time_ms_total),
        frame_time_ms_mean: round6(frame_time_ms_mean),
        verdict: verdict.to_string(),
        cases: case_reports,
    };

    print_report(&report);

    // 可选：落盘 JSON（0-3 基线记录复用）。
    if let Some(out_arg) = std::env::args().nth(1) {
        let out_path = PathBuf::from(out_arg);
        let json = serde_json::to_string_pretty(&report)
            .map_err(|e| format!("序列化评测报告失败: {e}"))?;
        std::fs::write(&out_path, json)
            .map_err(|e| format!("写评测报告失败 {}: {e}", out_path.display()))?;
        println!("[eval_avatar_form_top1] 报告已落盘: {}", out_path.display());
    }

    Ok(match verdict {
        "hard_pass" => ExitCode::from(0),
        "soft_pass" => ExitCode::from(5),
        _ => ExitCode::from(10),
    })
}

fn print_report(r: &EvalReport) {
    println!();
    println!("=== 形态级评测（masked 路径 Top-1，当前 48×48 / 12-bin 口径）===");
    println!(
        "Top-1: {}/{} = {:.2}%   Top-5: {}/{} = {:.2}%",
        r.top1_hits,
        r.total,
        r.top1_rate * 100.0,
        r.top5_hits,
        r.total,
        r.top5_rate * 100.0
    );
    println!(
        "阈值: 软 ≥ {:.0}%（需 {} 命中）/ 硬 ≥ {:.0}%（需 {} 命中）；错例兜底违规 = {}",
        r.soft_threshold * 100.0,
        r.soft_required_hits,
        r.hard_threshold * 100.0,
        r.hard_required_hits,
        r.fallback_violations
    );
    println!("判定: {}", r.verdict);
    println!();
    for c in &r.cases {
        let mark = if c.top1_correct { "OK " } else { "MISS" };
        println!(
            "[{mark}] {:<10} {:<22} 期望={}/{}  Top1={}/{} (ncc={:.4}, {:.3}ms)  引擎: success={} 降级={} conf={:.4} -> {}/{}",
            c.id,
            c.category,
            c.expected_pet,
            if c.expected_form.is_empty() { "\"\"" } else { &c.expected_form },
            c.masked_top1_pet,
            if c.masked_top1_form.is_empty() { "\"\"" } else { &c.masked_top1_form },
            c.masked_top1_score,
            c.frame_time_ms,
            c.engine_success,
            c.engine_from_same_source,
            c.engine_confidence,
            c.engine_pet,
            if c.engine_form.is_empty() { "\"\"" } else { &c.engine_form },
        );
        if let Some(note) = &c.note {
            println!("        note: {note}");
        }
        if c.fallback_violation {
            println!("        ⚠ 错例兜底违规：Top-1 错误但引擎 success=true（自信错答未被兜底捕获）");
        }
    }

    // 漏检清单（Top-1 错例）。
    let misses: Vec<&CaseReport> = r.cases.iter().filter(|c| !c.top1_correct).collect();
    if !misses.is_empty() {
        println!();
        println!("--- 漏检/错判清单（{} 例）---", misses.len());
        for c in misses {
            println!(
                "  {} 期望 {}/{} → Top1 {}/{}（ncc={:.4}，Top5 含期望={}）",
                c.id,
                c.expected_pet,
                if c.expected_form.is_empty() { "\"\"" } else { &c.expected_form },
                c.masked_top1_pet,
                if c.masked_top1_form.is_empty() { "\"\"" } else { &c.masked_top1_form },
                c.masked_top1_score,
                c.top5_contains
            );
        }
    }
}

fn load_eval_set(path: &Path) -> Result<EvalSet, String> {
    let raw = std::fs::read_to_string(path)
        .map_err(|e| format!("读回归集失败 {}: {e}", path.display()))?;
    serde_json::from_str(&raw).map_err(|e| format!("解析回归集失败 {}: {e}", path.display()))
}

/// 解码图片为 RGBA8，返回 (像素, 宽, 高)。
fn load_rgba(path: &Path) -> Result<(Vec<u8>, u32, u32), String> {
    let img = image::open(path)
        .map_err(|e| format!("解码样例图失败 {}: {e}", path.display()))?;
    let rgba = img.to_rgba8();
    let (w, h) = (rgba.width(), rgba.height());
    Ok((rgba.into_raw(), w, h))
}

/// 裁剪子图（行主序 RGBA8）；坐标为本图左上角原点，闭区间宽高已由调用方 +1。
fn crop_rgba(src: &[u8], src_w: u32, x0: u32, y0: u32, w: u32, h: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity((w * h * 4) as usize);
    for y in y0..(y0 + h) {
        let row_start = ((y * src_w + x0) * 4) as usize;
        let row_end = row_start + (w * 4) as usize;
        out.extend_from_slice(&src[row_start..row_end]);
    }
    out
}
