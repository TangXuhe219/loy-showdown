//! 桌面帧识别探针（Windows 悬浮助手链 · Rust 掩码管线）
//!
//! 目的：对**桌面端实机帧**（`%TEMP%/loy_showdown_window_captures/window_*.jpg`，1920x1200
//! 客户区）跑一遍 Rust 掩码匹配，产出「逐槽 top-1 + top-K 候选」，并可对协议真值（`confId`
//! 反查名单，不可伪造）算命中率——用于「桌面识别整体切到 Rust 管线」的量化验收。
//!
//! ## 与生产链路的关系
//!
//! - **匹配函数**：`RecognitionPipeline::recognize_avatar_region`（掩码路径优先，退化同源/phash），
//!   与 Android 生产 v2 `recognize_lineup_v2` 的逐区域匹配**同一实现**。
//! - **区域裁剪**：复刻桌面 TS `recognitionPreview.ts::regionAbsRect` 的 `Math.round` 语义
//!   （与 Android `toCalibRect` 的截断语义不同——桌面区域矩形由 TS 侧产出，本探针须同源）。
//! - **白名单**：`--my` / `--enemy` 传入 `(名)` 列表（形态不限定，`form=""`），
//!   经 `filter_pools_for_side` 过滤三套池，与生产 `setRecognitionWhitelist` 同语义。
//!
//! ## 已知边界（如实登记，L1-019）
//!
//! - 桌面端**随机槽问号剔除**（`_question` 区域）不在本探针范围：探针只做单区域匹配，
//!   随机槽头像（黑底白问号）会被问号污染 ⇒ 该槽结果不可作准确率样本（生产由 TS 侧
//!   随机标记 + Rust v2 的剔除矩形处理）。
//! - 桌面首发帧的**我方**已由队伍带入（confId 确证）覆盖，本探针的价值在**敌方**（无带入）。
//!
//! ## 用法
//!
//! ```text
//! cargo run --offline -p battle-ai --example eval_desktop_frame_slots -- \
//!   --frame <path.jpg> [--frame <path.jpg> ...] \
//!   [--regions assets/config/regions_pc_1_60(1920x1200).json] \
//!   [--scene lineup_selection] \
//!   [--my 名1,名2,...] [--enemy 名1,名2,...] \
//!   [--top 5]
//! ```
//!
//! ✅ 符合 L1-003（匹配下沉 Rust）/ L1-019（能力边界与不可用样本显式登记，不静默降级）

use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::ExitCode;

use battle_ai::image_recognition::recognition_pipeline::{MatchedPool, RecognitionPipeline};

/// 缺省标定档（桌面 1920x1200 客户区，档位文件名即分辨率）。
const DEFAULT_REGIONS: &str = "assets/config/regions_pc_1_60(1920x1200).json";
/// 缺省场景（首发确认页）。
const DEFAULT_SCENE: &str = "lineup_selection";

#[derive(serde::Deserialize)]
struct RegionsFile {
    regions: HashMap<String, CalibRegion>,
}

/// 标定区域（仅取本探针消费所需字段）。
#[derive(serde::Deserialize)]
struct CalibRegion {
    #[allow(dead_code)]
    name: String,
    scene: String,
    top_ratio: f64,
    left_ratio: f64,
    width_ratio: f64,
    height_ratio: f64,
}

/// ratio → 像素矩形，复刻桌面 TS `regionAbsRect`（四舍五入 + 边界 clamp）。
fn region_rect(r: &CalibRegion, width: u32, height: u32) -> (u32, u32, u32, u32) {
    let x = (r.left_ratio * f64::from(width)).round().max(0.0);
    let y = (r.top_ratio * f64::from(height)).round().max(0.0);
    let w = (r.width_ratio * f64::from(width)).round().max(1.0);
    let h = (r.height_ratio * f64::from(height)).round().max(1.0);
    let sx = (x as u32).min(width.saturating_sub(1));
    let sy = (y as u32).min(height.saturating_sub(1));
    let sw = (w as u32).min(width.saturating_sub(sx).max(1));
    let sh = (h as u32).min(height.saturating_sub(sy).max(1));
    (sx, sy, sw, sh)
}

/// 从整帧裁出 RGBA8888 子图（越界填透明黑，与 Rust `crop_region_rgba` 同语义）。
fn crop_rgba(
    frame: &[u8],
    fw: u32,
    fh: u32,
    (x, y, w, h): (u32, u32, u32, u32),
) -> Vec<u8> {
    let mut out = Vec::with_capacity((w * h * 4) as usize);
    for yy in y..(y + h) {
        for xx in x..(x + w) {
            if yy >= fh || xx >= fw {
                out.extend_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            let idx = ((yy * fw + xx) * 4) as usize;
            if idx + 4 > frame.len() {
                out.extend_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            out.extend_from_slice(&frame[idx..idx + 4]);
        }
    }
    out
}

fn load_rgba(path: &Path) -> Result<(Vec<u8>, u32, u32), String> {
    let img = image::open(path).map_err(|e| format!("解码图片失败 {}: {e}", path.display()))?;
    let rgba = img.to_rgba8();
    let (w, h) = (rgba.width(), rgba.height());
    Ok((rgba.into_raw(), w, h))
}

/// 参数解析结果。
struct Args {
    frames: Vec<PathBuf>,
    regions: String,
    scene: String,
    my: Vec<String>,
    enemy: Vec<String>,
    top: usize,
}

fn parse_args(argv: &[String]) -> Result<Args, String> {
    let mut args = Args {
        frames: vec![],
        regions: DEFAULT_REGIONS.to_string(),
        scene: DEFAULT_SCENE.to_string(),
        my: vec![],
        enemy: vec![],
        top: 3,
    };
    let mut i = 0;
    while i < argv.len() {
        let key = argv[i].as_str();
        let mut next = || -> Result<String, String> {
            argv.get(i + 1)
                .cloned()
                .ok_or_else(|| format!("参数 {key} 缺值"))
        };
        match key {
            "--frame" => args.frames.push(PathBuf::from(next()?)),
            "--regions" => args.regions = next()?,
            "--scene" => args.scene = next()?,
            "--my" => args.my = split_names(&next()?),
            "--enemy" => args.enemy = split_names(&next()?),
            "--top" => {
                args.top = next()?
                    .parse::<usize>()
                    .map_err(|e| format!("--top 解析失败: {e}"))?
            }
            other => return Err(format!("未知参数: {other}")),
        }
        i += 2;
    }
    if args.frames.is_empty() {
        return Err("至少需要一个 --frame <path>".to_string());
    }
    Ok(args)
}

/// 逗号分隔名单 → 逐槽真值（跳过空段，保持槽序）。
fn split_names(s: &str) -> Vec<String> {
    s.split(',')
        .map(|x| x.trim().to_string())
        .filter(|x| !x.is_empty())
        .collect()
}

fn repo_root() -> Result<PathBuf, String> {
    let mut dir = std::env::current_dir().map_err(|e| format!("取当前目录失败: {e}"))?;
    for _ in 0..8 {
        if dir.join("assets/data/head-templates_template_index.json").exists() {
            return Ok(dir);
        }
        if !dir.pop() {
            break;
        }
    }
    Err("未找到仓库根（assets/data/head-templates_template_index.json）".to_string())
}

/// 单槽结果（打印用）。
struct SlotOut {
    side: &'static str,
    slot: usize,
    id: String,
    top1: String,
    form: String,
    confidence: f64,
    pool: &'static str,
    expected: Option<String>,
    candidates: Vec<(String, f64)>,
    /// 高置信度阈值（NCC ≥ 0.75 与桌面 `VISION_AGREE_MIN` 同口径），仅作展示标记。
    trusted: bool,
}

fn main() -> ExitCode {
    match run() {
        Ok(code) => code,
        Err(e) => {
            eprintln!("[eval_desktop_frame_slots] 失败: {e}");
            ExitCode::from(10)
        }
    }
}

fn run() -> Result<ExitCode, String> {
    let argv: Vec<String> = std::env::args().skip(1).collect();
    let args = parse_args(&argv)?;
    let repo = repo_root()?;

    // 1. 模板加载（生产公开 API；掩码 + 同源两套池，head_big 池无文件级加载入口——与
    //    Android 生产现状一致，非本探针引入，见 eval_starter_frame_slots 同款登记）。
    let mut pipeline = RecognitionPipeline::new();
    let masked = pipeline.load_masked_templates_from_files(
        repo.join("assets/data/head-templates_template_index.json")
            .to_string_lossy()
            .as_ref(),
        repo.join("assets/data/head-templates_templates.bin")
            .to_string_lossy()
            .as_ref(),
    )?;
    let same = pipeline.load_templates_from_files(
        repo.join("assets/data/head_template_index.json")
            .to_string_lossy()
            .as_ref(),
        repo.join("assets/data/head_templates.bin")
            .to_string_lossy()
            .as_ref(),
    )?;
    pipeline.set_use_masked(true);
    println!("[probe] 模板：掩码={masked} 同源={same} head_big={}", pipeline.head_big_templates.len());

    // 2. 标定档。
    let cfg_path = repo.join(&args.regions);
    let cfg_text = std::fs::read_to_string(&cfg_path)
        .map_err(|e| format!("读取区域标定失败 {}: {e}", cfg_path.display()))?;
    let cfg: RegionsFile =
        serde_json::from_str(&cfg_text).map_err(|e| format!("解析区域标定失败: {e}"))?;

    // 3. 逐帧识别。
    let mut checked = 0usize;
    let mut hits = 0usize;
    for frame_path in &args.frames {
        let (frame, fw, fh) = load_rgba(frame_path)?;
        println!(
            "\n[probe] 帧 {} {}x{}",
            frame_path.file_name().unwrap_or_default().to_string_lossy(),
            fw,
            fh
        );
        // 该场景下的头像区域，按 id 排序保证槽序（left_pet_1..6 → right_pet_1..6）。
        let mut avatar_ids: Vec<&String> = cfg
            .regions
            .iter()
            .filter(|(id, r)| {
                r.scene == args.scene && id.ends_with("_avatar") && id.contains("pet_")
            })
            .map(|(id, _)| id)
            .collect();
        avatar_ids.sort();

        let mut outs: Vec<SlotOut> = vec![];
        for id in avatar_ids {
            let r = &cfg.regions[id];
            let rect = region_rect(r, fw, fh);
            let crop = crop_rgba(&frame, fw, fh, rect);
            let side = if id.starts_with("left_") || id.starts_with("my_") {
                "my"
            } else {
                "enemy"
            };
            let allowed: Vec<(String, String)> = if side == "my" {
                args.my.iter().map(|n| (n.clone(), String::new())).collect()
            } else {
                args.enemy.iter().map(|n| (n.clone(), String::new())).collect()
            };
            let res = pipeline.recognize_avatar_region(&crop, rect.2, rect.3, &allowed);
            let slot = id
                .rsplit('_')
                .nth(1)
                .and_then(|s| s.parse::<usize>().ok())
                .unwrap_or(0);
            let expected: Option<String> = if side == "my" {
                args.my.get(slot.saturating_sub(1)).cloned()
            } else {
                args.enemy.get(slot.saturating_sub(1)).cloned()
            };
            if let Some(exp) = &expected {
                checked += 1;
                if &res.pet_name == exp {
                    hits += 1;
                }
            }
            outs.push(SlotOut {
                side,
                slot,
                id: id.clone(),
                top1: res.pet_name.clone(),
                form: res.form.clone(),
                confidence: res.confidence,
                pool: MatchedPool::from_match_result(&res).as_str(),
                expected,
                candidates: res
                    .top_candidates
                    .iter()
                    .take(args.top)
                    .map(|c| (c.pet_name.clone(), c.score))
                    .collect(),
                trusted: res.confidence >= 0.75,
            });
        }

        for o in &outs {
            let mark = match &o.expected {
                Some(exp) if exp == &o.top1 => "HIT ",
                Some(_) => "MISS",
                None => "----",
            };
            println!(
                "  [{mark}] {}/{} {} 预测={} 形态={} conf={:.3} 池={} 高置信={} 期望={}",
                o.side,
                o.slot,
                o.id,
                if o.top1.is_empty() { "(空)" } else { &o.top1 },
                if o.form.is_empty() { "-" } else { &o.form },
                o.confidence,
                o.pool,
                o.trusted,
                o.expected.as_deref().unwrap_or("-")
            );
            if !o.candidates.is_empty() {
                let c = o
                    .candidates
                    .iter()
                    .map(|(n, s)| format!("{n}:{s:.3}"))
                    .collect::<Vec<_>>()
                    .join(" ");
                println!("        候选 {c}");
            }
        }
    }

    if checked > 0 {
        println!(
            "\n[probe] 命中率（对期望名单）= {hits}/{checked} ({:.3})",
            hits as f64 / checked as f64
        );
    } else {
        println!("\n[probe] 未提供 --my/--enemy 期望名单 ⇒ 仅输出逐槽预测（无命中率）");
    }
    Ok(ExitCode::SUCCESS)
}
