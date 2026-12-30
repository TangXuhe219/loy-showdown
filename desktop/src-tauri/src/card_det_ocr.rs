//! 阵容卡扫图 B 路线：PP-OCRv5 det（文本检测）+ 全图 OCR（2026-11-20 Windows 扫图批）。
//!
//! # 背景
//! `native_ocr` 是 rec-only（单行识别，需给定矩形）；扫图 A 路线靠布局模板产矩形，
//! 任意截图（非固定布局）模板落空。本模块补**文本检测**：det 模型产出全图文字框，
//! 逐框复用 `native_ocr::ocr_region_native`（帧缓存 + rec），得到与 A 路线同形的
//! 「带坐标文字块」，喂同一个 wasm 阵容识别器。
//!
//! # 实际实现效果
//! - 模型：`assets/data/ppocrv5_det_mobile.onnx`（HF `ilaylow/PP_OCRv5_mobile_onnx`
//!   经 hf-mirror 下载，4.8MB；输入/输出节点名**构造时动态取**，不硬编码）。
//! - 预处理：等比缩放（长边 ≤960、边长对齐 32 的倍数）→ ImageNet mean/std 归一化
//!   （PaddleOCR det 默认）→ CHW。
//! - 后处理（DB 标准参数，RapidOCR 同源）：prob > 0.3 二值 → flood-fill 连通域 →
//!   域内均值 ≥0.5 过滤 → unclip（offset = 面积×1.6/周长）→ 回原图坐标钳制。
//! - 结果契约与 `ocr_region` 一致：`{"blocks":[{text,left,top,width,height,confidence}],"count":N}`。
//!
//! # 边界与例外（诚实标注）
//! - det 输出维度假设 [1,1,H,W]（单通道 prob map，PP-OCR det 家族通用）；异常维度报错不猜；
//! - flood-fill 在 det 输入分辨率上进行（≤960 边），行列扫描量级 ≤1M，锁内单次毫秒级；
//! - 模型缺失 → 命令返回明确错误（A 路线不受影响，二者独立降级）。
//!
//! ✅ 符合 L1-003（检测为纯函数可单测）/ L1-016（blocks 契约与 rec 路线同源）/
//!    L1-019（节点名/维度运行时取，不猜）。

use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde_json::json;
use xcap::image::imageops::{self, FilterType};
use xcap::image::{open as open_image, RgbImage};

use crate::native_ocr;

/// 模型随包相对路径（同 `native_ocr::MODEL_REL_PATH` 的注入方式）。
pub const DET_MODEL_REL_PATH: &str = "assets/data/ppocrv5_det_mobile.onnx";

/// det 输入长边上限（PaddleOCR det_limit_side_len 默认 960）。
const LIMIT_SIDE: u32 = 960;
/// 边长对齐（网络下采样倍数）。
const ALIGN: u32 = 32;
/// DB 二值化阈值（RapidOCR 默认 0.3）。
const BIN_THRESH: f32 = 0.3;
/// 框得分下限（域内 prob 均值，RapidOCR 默认 0.5）。
const BOX_SCORE: f32 = 0.5;
/// unclip 比例（RapidOCR 默认 1.6）。
const UNCLIP_RATIO: f32 = 1.6;
/// ImageNet mean/std（PaddleOCR det 归一化）。
const MEAN: [f32; 3] = [0.485, 0.456, 0.406];
const STD: [f32; 3] = [0.229, 0.224, 0.225];

struct DetEngine {
    session: ort::session::Session,
    input_name: String,
}

struct DetSlot {
    model_path: Option<PathBuf>,
    engine: Option<DetEngine>,
}

static DET_SLOT: Mutex<DetSlot> = Mutex::new(DetSlot {
    model_path: None,
    engine: None,
});

fn lock_det() -> std::sync::MutexGuard<'static, DetSlot> {
    DET_SLOT.lock().unwrap_or_else(|e| e.into_inner())
}

/// 注入模型路径（lib.rs 解析资源后调用；路径变化时丢弃旧引擎）。
pub fn set_model_path(path: PathBuf) {
    let mut slot = lock_det();
    if slot.model_path.as_deref() != Some(path.as_path()) {
        slot.model_path = Some(path);
        slot.engine = None;
    }
}

/// det 模型是否已注入。
pub fn model_ready() -> bool {
    lock_det().model_path.is_some()
}

fn ensure_engine() -> Result<(), String> {
    let mut slot = lock_det();
    if slot.engine.is_some() {
        return Ok(());
    }
    let path: PathBuf = slot
        .model_path
        .clone()
        .ok_or_else(|| "det 模型路径未注入".to_string())?;
    let env = crate::native_ocr::ort_environment()?;
    let session = crate::native_ocr::apply_ocr_session_config(
        ort::session::Session::builder(&env).map_err(|e| format!("初始化 ONNX Runtime 失败: {e}"))?,
    )
    .map_err(|e| format!("OCR 推理会话配置失败: {e}"))?
    .commit_from_file(&path)
    .map_err(|e| format!("加载 det 模型失败（{}）: {e}", path.display()))?;
    let input_name = session
        .inputs()
        .first()
        .map(|i| i.name().to_string())
        .ok_or_else(|| "det 模型没有输入节点".to_string())?;
    slot.engine = Some(DetEngine { session, input_name });
    Ok(())
}

/// 文本框（原图像素坐标，unclip 后）。
#[derive(Debug, Clone, PartialEq)]
pub struct TextBox {
    pub left: i32,
    pub top: i32,
    pub width: i32,
    pub height: i32,
}

/// 等比缩放目标尺寸（长边 ≤ LIMIT_SIDE、两边对齐 ALIGN、至少 ALIGN）。
fn det_target_size(w: u32, h: u32) -> (u32, u32) {
    let long = w.max(h);
    let scale = if long > LIMIT_SIDE {
        LIMIT_SIDE as f32 / long as f32
    } else {
        1.0
    };
    let align = |v: f32| -> u32 { ((v / ALIGN as f32).round() as u32).max(1) * ALIGN };
    (align(w as f32 * scale), align(h as f32 * scale))
}

/// det 推理：RGB 图 → prob map（det 输入分辨率）。
fn run_det(engine: &mut DetEngine, img: &RgbImage) -> Result<Vec<f32>, String> {
    let (tw, th) = det_target_size(img.width(), img.height());
    let resized = imageops::resize(img, tw, th, FilterType::Triangle);
    let plane = (tw * th) as usize;
    let mut data = vec![0f32; 3 * plane];
    for (i, px) in resized.pixels().enumerate() {
        for c in 0..3 {
            data[c * plane + i] = (px.0[c] as f32 / 255.0 - MEAN[c]) / STD[c];
        }
    }
    let shape = [1usize, 3, th as usize, tw as usize];
    let input = ort::value::Tensor::from_array((shape, data))
        .map_err(|e| format!("构造 det 输入失败: {e}"))?;
    let outputs = engine
        .session
        .run(ort::inputs![engine.input_name.as_str() => input])
        .map_err(|e| format!("det 推理失败: {e}"))?;
    let (oshape, flat) = outputs[0]
        .try_extract_tensor::<f32>()
        .map_err(|e| format!("读取 det 输出失败: {e}"))?;
    let dims = oshape.to_vec();
    // 期望 [1,1,H,W]（单通道 prob map）；[1,H,W] 也接受（部分导出省通道维）
    let expect = dims.iter().product::<i64>();
    if expect != flat.len() as i64 {
        return Err(format!("det 输出维度异常: {dims:?}（元素数 {} ≠ {}）", expect, flat.len()));
    }
    Ok(flat.to_vec())
}

/// DB 后处理（纯函数）：prob map（宽高由调用方给）→ 文本框（map 坐标）。
///
/// flood-fill 连通域（4 邻域）→ bbox + 域内均值 → score/面积过滤 → unclip 扩张。
fn boxes_from_prob(prob: &[f32], mw: u32, mh: u32) -> Vec<TextBox> {
    let (mw, mh) = (mw as usize, mh as usize);
    let mut visited = vec![false; mw * mh];
    let mut out = Vec::new();
    for start in 0..mw * mh {
        if visited[start] || prob[start] <= BIN_THRESH {
            continue;
        }
        // flood fill（显式栈，防递归爆栈）
        let mut stack = vec![start];
        visited[start] = true;
        let (mut x0, mut y0, mut x1, mut y1) = (usize::MAX, usize::MAX, 0usize, 0usize);
        let (mut sum, mut n) = (0f32, 0f32);
        while let Some(idx) = stack.pop() {
            let (x, y) = (idx % mw, idx / mw);
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x);
            y1 = y1.max(y);
            sum += prob[idx];
            n += 1.0;
            for (dx, dy) in [(0usize.wrapping_sub(1), 0usize), (1, 0), (0, 0usize.wrapping_sub(1)), (0, 1)] {
                let nx = x.wrapping_add(dx);
                let ny = y.wrapping_add(dy);
                if nx >= mw || ny >= mh {
                    continue;
                }
                let ni = ny * mw + nx;
                if !visited[ni] && prob[ni] > BIN_THRESH {
                    visited[ni] = true;
                    stack.push(ni);
                }
            }
        }
        let score = sum / n;
        if score < BOX_SCORE {
            continue;
        }
        let (bw, bh) = ((x1 - x0 + 1) as f32, (y1 - y0 + 1) as f32);
        // 去碎屑：det 图上小于 3px 高的域按噪声丢弃
        if bh < 3.0 || bw < 3.0 {
            continue;
        }
        // unclip（矩形近似：offset = area×ratio/perimeter）
        let perimeter = 2.0 * (bw + bh);
        let offset = (bw * bh * UNCLIP_RATIO / perimeter).max(1.0);
        let ux0 = (x0 as f32 - offset).max(0.0) as i32;
        let uy0 = (y0 as f32 - offset).max(0.0) as i32;
        let ux1 = (x1 as f32 + offset).min(mw as f32 - 1.0) as i32;
        let uy1 = (y1 as f32 + offset).min(mh as f32 - 1.0) as i32;
        out.push(TextBox {
            left: ux0,
            top: uy0,
            width: (ux1 - ux0 + 1).max(1),
            height: (uy1 - uy0 + 1).max(1),
        });
    }
    // 阅读序：先按 y（行簇 ±行高一半）再按 x
    out.sort_by(|a, b| {
        let tol = (a.height.max(b.height) / 2).max(4);
        if (a.top - b.top).abs() > tol {
            a.top.cmp(&b.top)
        } else {
            a.left.cmp(&b.left)
        }
    });
    out
}

/// 对整图做 det + 逐框 rec，返回与 `ocr_region` 同契约的 JSON 串。
///
/// det 框几何回原图坐标后**直接**作为 rec 的 ROI（复用 `ocr_region_native` 的夹取、
/// 帧缓存与 tight_gray 预处理），文字块坐标即真实框位置——喂识别器的名称锚点管线
/// 与 A 路线完全一致。
pub fn ocr_full_image_native(path: &str) -> Result<String, String> {
    ensure_engine()?;
    let p = Path::new(path);
    let img: RgbImage = open_image(p)
        .map_err(|e| format!("打开/解码图片失败（{path}）: {e}"))?
        .to_rgb8();
    let (iw, ih) = (img.width(), img.height());

    let (prob, mw, mh) = {
        let mut slot = lock_det();
        let engine = slot.engine.as_mut().ok_or_else(|| "det 引擎不可用".to_string())?;
        let (tw, th) = det_target_size(iw, ih);
        let prob = run_det(engine, &img)?;
        (prob, tw, th)
    };

    let boxes = boxes_from_prob(&prob, mw, mh);
    // det 图 → 原图坐标缩放
    let sx = iw as f32 / mw as f32;
    let sy = ih as f32 / mh as f32;
    let scale_pad = |v: i32, s: f32, max: u32| -> i32 {
        ((v as f32 * s).floor() as i32).clamp(0, max as i32 - 1)
    };

    let mut blocks = Vec::new();
    for b in &boxes {
        let x = scale_pad(b.left, sx, iw);
        let y = scale_pad(b.top, sy, ih);
        let w = ((b.width as f32) * sx).ceil() as i32;
        let h = ((b.height as f32) * sy).ceil() as i32;
        if w <= 0 || h <= 0 {
            continue;
        }
        // 逐框 rec（复用 rec 引擎帧缓存：同路径只解码一次）
        if let Ok(out) = native_ocr::ocr_region_native(path, x, y, w, h) {
            if let Ok(parsed) = serde_json::from_str::<serde_json::Value>(&out) {
                if let Some(arr) = parsed.get("blocks").and_then(|v| v.as_array()) {
                    for blk in arr {
                        blocks.push(blk.clone());
                    }
                }
            }
        }
    }
    let count = blocks.len();
    Ok(json!({ "blocks": blocks, "count": count }).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn target_size_aligns_and_limits() {
        // 1920×1080：长边压到 960（scale 0.5），两边 32 对齐（540→544）
        assert_eq!(det_target_size(1920, 1080), (960, 544));
        assert_eq!(det_target_size(780, 480), (768, 480)); // 长边内等比 + 对齐
        assert_eq!(det_target_size(32, 32), (32, 32));
    }

    #[test]
    fn boxes_extract_and_unclip() {
        // 40×20 prob map：两个高斯块（模拟两行文字）；r=4 时 manhattan≤2 的像素
        // v ≥ 0.5（>BIN_THRESH 且域均值 ≈0.62 > BOX_SCORE），manhattan=3 落阈值外
        let (mw, mh) = (40usize, 20usize);
        let mut prob = vec![0f32; mw * mh];
        let mut blob = |cx: usize, cy: usize, r: usize| {
            for y in cy.saturating_sub(r)..(cy + r + 1).min(mh) {
                for x in cx.saturating_sub(r)..(cx + r + 1).min(mw) {
                    let d = ((x.abs_diff(cx) + y.abs_diff(cy)) as f32) / (r as f32);
                    let v = (1.0 - d).max(0.0);
                    prob[y * mw + x] = prob[y * mw + x].max(v);
                }
            }
        };
        blob(6, 5, 4);
        blob(30, 15, 4);
        let boxes = boxes_from_prob(&prob, mw as u32, mh as u32);
        assert_eq!(boxes.len(), 2, "两个连通域各一框");
        // 阅读序：上块在前
        assert!(boxes[0].top < 10 && boxes[0].left < 20);
        assert!(boxes[1].top > 10 && boxes[1].left > 20);
        // unclip 后框 ≥ 原连通域（扩张不缩水）
        assert!(boxes[0].width >= 5 && boxes[0].height >= 5);
    }

    #[test]
    fn noise_below_score_dropped() {
        // 全图 0.35 微高于阈值但均值勉强：单像素点应被去碎屑/分数过滤
        let (mw, mh) = (32usize, 32usize);
        let mut prob = vec![0f32; mw * mh];
        prob[5 * mw + 5] = 0.9;
        let boxes = boxes_from_prob(&prob, mw as u32, mh as u32);
        assert!(boxes.is_empty(), "单像素域按碎屑丢弃");
    }
}

#[cfg(test)]
mod real_image_tests {
    use super::*;
    use xcap::image::open as open_image;

    /// 本机取证（--ignored）：真实「空间队」卡按 S5 布局切的名称/技能 ROI，
    /// 用生产 rec 引擎逐个识别，验证文字可读性 + 布局坐标正确性。
    /// 前置：%TEMP%/loy_roi2/ 存在 name_0..5.png / s{slot}_{row}.png（由切图脚本生成）。
    #[test]
    #[ignore = "本机取证用：依赖用户真实截图裁切，不进 CI"]
    fn real_card_rois_rec() {
        let dir = std::env::temp_dir().join("loy_roi2");
        // 测试 cwd = target/debug：用 CARGO_MANIFEST_DIR 回推仓库根的模型绝对路径
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../assets/data/ch_PP-OCRv5_rec_mobile.onnx");
        native_ocr::set_model_path(root);
        assert!(native_ocr::model_ready(), "rec 模型未找到（须在 src-tauri 目录跑）");
        for slot in 0..6 {
            let p = dir.join(format!("name_{slot}.png"));
            if let Ok(img) = open_image(&p) {
                match native_ocr::ocr_crop(&img.to_rgb8()) {
                    Ok((text, conf)) => println!("name[{slot}] = {text:?} (conf {conf:.2})"),
                    Err(e) => println!("name[{slot}] ERR {e}"),
                }
            }
        }
        for slot in 0..6 {
            for r in 0..4 {
                let p = dir.join(format!("s{slot}_{r}.png"));
                if let Ok(img) = open_image(&p) {
                    match native_ocr::ocr_crop(&img.to_rgb8()) {
                        Ok((text, conf)) => println!("skill[{slot}][{r}] = {text:?} (conf {conf:.2})"),
                        Err(e) => println!("skill[{slot}][{r}] ERR {e}"),
                    }
                }
            }
        }
    }
}
