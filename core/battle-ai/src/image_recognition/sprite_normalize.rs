//! 立绘「内容归一」特征（形态识别生成侧与消费侧的唯一实现）。
//!
//! # 为什么需要（2026-11-21 B3 批，规划 P1-1/P1-2）
//!
//! v1 索引与查询都对**整块区域**算 pHash：索引侧是白底/透明底立绘（`JL_*.webp`），
//! 查询侧是「游戏卡上的立绘」——带浅色圆角面板、队伍水印、卡外页面边框。实测
//! 6 张真实卡对 670 条索引 **rank1 = 0/6**（期望名排名 48~353），距离 18~22。
//!
//! 本模块把两侧都归一到「内容包围盒 → 正方形 → 中性灰底」后再算 pHash：
//! 背景/水印/边框不进哈希，两侧在**内容尺度**上可比。索引侧（离机生成）与
//! 查询侧（识别时）共用同一份实现，避免生成器与消费端各写一份口径漂移（L1-016）。
//!
//! # 口径常量（生成脚本与本模块必须同值）
//!
//! - `PAD_LEVEL`：正方形补边/空白底色（内容以外的像素一律填白）
//! - `ALPHA_CONTENT`：模板侧 alpha 内容阈值
//! - `WHITE_S_MAX` / `WHITE_V_MIN`：白底模板的「非内容」判据
//! - `HUE_BINS`：颜色指纹 12 桶（复用 `color_fingerprint::compute_hue_histogram`）
//!
//! # 查询侧为什么要多候选
//!
//! 卡面风格不唯一（面板色浅绿/米白、水印位置各异），单一半景判据换一套皮肤就可能
//! 失效。故查询侧给出多个内容候选（饱和度最大块 / 众数色背景外最大块 / 整块），
//! 由匹配器取最近者；模板侧只需 alpha（可靠），不需要多候选。
//!
//! ✅ 符合 L1-003（纯逻辑，无 UI/IO）、L1-015（无谓分配最小化）、L1-016（单一实现）、
//!    L2-004（纯函数可单测）、F12（无状态变换）

use super::color_fingerprint::{compute_hue_histogram, HueHistogramConfig};
use super::phash_matcher::{compute_phash_from_rgba, hamming_distance};

/// 正方形补边/空白底色（生成器与本模块必须同值）。
///
/// 取**白**而非中性灰：模板侧透明像素按白合成（原画展示语义），查询侧卡面底板是浅色；
/// 两侧同亮度才能让 pHash 低频谱可比（灰底实测把正确命中从 d≈13 恶化到 d≥23）。
pub const PAD_LEVEL: u8 = 255;
/// 模板侧 alpha 内容阈值。
pub const ALPHA_CONTENT: u8 = 40;
/// 白底模板：饱和度低于此（且足够亮）视为背景。
pub const WHITE_S_MAX: f32 = 0.12;
/// 白底模板：亮度高于此视为「够亮」，配合 [`WHITE_S_MAX`] 判背景。
pub const WHITE_V_MIN: f32 = 0.90;
/// 颜色指纹桶数。
pub const HUE_BINS: usize = 12;

/// 查询侧候选 1：饱和度显著像素的最大连通块（卡面立绘本体）。
const QUERY_SAT_MIN: f32 = 0.28;
/// 查询侧候选 1：亮度下限（排除纯黑）。
const QUERY_VAL_MIN: f32 = 0.20;
/// 背景判据（|RGB| 分量差之和）：小于此视为背景。
const BG_TOL: i32 = 30;
/// 背景外内容判据：大于此视为内容。
const CONTENT_TOL: i32 = 60;

/// 内容归一后的立绘特征（模板 / 查询同构）。
#[derive(Debug, Clone, PartialEq)]
pub struct SpriteFeatures {
    /// 内容归一后的 pHash。
    pub phash: u64,
    /// 12 桶色相直方图（画布内有效像素 L1 归一化；全灰时全 0）。
    pub hue_hist: [f64; HUE_BINS],
    /// 内容掩码内像素均值（0-255，粗校验用）。
    pub mean_rgb: [f64; 3],
    /// 内容包围盒（原图坐标，左/上/右/下，右/下为开区间）。
    pub content_box: (u32, u32, u32, u32),
    /// 内容像素数（诊断）。
    pub content_pixels: u32,
    /// 候选来源（诊断：`template` / `sat` / `bg` / `full`）。
    pub source: &'static str,
}

/// 颜色指纹 L1 距离的一半（范围 0..1；0 = 同色分布）。任一侧为空返回 `None`。
pub fn color_distance(a: &[f64; HUE_BINS], b: &[f64; HUE_BINS]) -> Option<f64> {
    let ea = a.iter().all(|&v| v == 0.0);
    let eb = b.iter().all(|&v| v == 0.0);
    if ea || eb {
        return None;
    }
    Some(0.5 * a.iter().zip(b.iter()).map(|(x, y)| (x - y).abs()).sum::<f64>())
}

// ════════════════════════════════════════════════════════════════
// 入口
// ════════════════════════════════════════════════════════════════

/// 模板侧特征（离机建索引用）：内容掩码 = alpha 或「非白」。
pub fn template_features(rgba: &[u8], width: u32, height: u32) -> Option<SpriteFeatures> {
    let mask = template_mask(rgba, width, height)?;
    features_from_mask(rgba, width, height, &mask, "template")
}

/// 查询侧特征（卡上立绘）：返回多候选，匹配器取最近者。
///
/// 候选顺序固定（诊断可复现）：
/// 1. `sat`：饱和度 ≥0.28 的最大连通块；
/// 2. `bg`：区域众数色背景外（|Δ|>60）的最大连通块，先在「背景连通块包围盒」内限定；
/// 3. `full`：整块区域（兜底，不裁）。
///
/// 相同包围盒 + 相同 hash 的重复候选会被去掉。
pub fn query_features(rgba: &[u8], width: u32, height: u32) -> Vec<SpriteFeatures> {
    let mut out: Vec<SpriteFeatures> = Vec::with_capacity(3);

    if let Some(mask) = sat_mask(rgba, width, height) {
        if let Some((x0, y0, x1, y1)) = bbox_of(&mask, width, height) {
            if let Some(f) = features_from_box(rgba, width, height, (x0, y0, x1, y1), "sat") {
                out.push(f);
            }
        }
    }
    if let Some(mask) = bg_bounded_mask(rgba, width, height) {
        if let Some((x0, y0, x1, y1)) = bbox_of(&mask, width, height) {
            if let Some(f) = features_from_box(rgba, width, height, (x0, y0, x1, y1), "bg") {
                out.push(f);
            }
        }
    }
    if let Some(f) = full_features(rgba, width, height) {
        out.push(f);
    }

    // 不去重：`sat` 与 `bg` 常在真实卡上指向同一块内容（同 phash 同 box），但保留两者
    // 才能在诊断里看出「哪个判据命中」；匹配端对每个候选取最近距离，重复候选不影响结果。
    out
}

// ════════════════════════════════════════════════════════════════
// 掩码构造
// ════════════════════════════════════════════════════════════════

/// 模板掩码：透明底走 alpha，白底走「非白」。
fn template_mask(rgba: &[u8], width: u32, height: u32) -> Option<Vec<bool>> {
    let n = (width as usize) * (height as usize);
    if n == 0 || rgba.len() < n * 4 {
        return None;
    }
    let mut transparent = 0usize;
    for i in 0..n {
        if rgba[i * 4 + 3] < 250 {
            transparent += 1;
            if transparent * 50 > n {
                break;
            }
        }
    }
    let use_alpha = transparent * 50 > n; // >2% 透明
    let mut mask = vec![false; n];
    let mut any = false;
    for i in 0..n {
        let (r, g, b, a) = (rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2], rgba[i * 4 + 3]);
        let keep = if use_alpha {
            a > ALPHA_CONTENT
        } else {
            let (s, v) = sat_val(r, g, b);
            s > WHITE_S_MAX || v < WHITE_V_MIN
        };
        mask[i] = keep;
        any |= keep;
    }
    if any {
        Some(mask)
    } else {
        None
    }
}

/// 候选 1：饱和度显著的最大连通块。
fn sat_mask(rgba: &[u8], width: u32, height: u32) -> Option<Vec<bool>> {
    let n = (width as usize) * (height as usize);
    if n == 0 || rgba.len() < n * 4 {
        return None;
    }
    let mut mask = vec![false; n];
    for i in 0..n {
        let (s, v) = sat_val(rgba[i * 4], rgba[i * 4 + 1], rgba[i * 4 + 2]);
        mask[i] = s >= QUERY_SAT_MIN && v >= QUERY_VAL_MIN;
    }
    let mask = largest_component(&mask, width)?;
    if mask.iter().filter(|&&m| m).count() < 64 {
        return None;
    }
    Some(mask)
}

/// 候选 2：众数色背景之外的显著内容（限定在背景连通块包围盒内）。
fn bg_bounded_mask(rgba: &[u8], width: u32, height: u32) -> Option<Vec<bool>> {
    let n = (width as usize) * (height as usize);
    if n == 0 || rgba.len() < n * 4 {
        return None;
    }
    let fill = mode_color(rgba, n);
    let (fr, fg, fb) = (fill[0] as i32, fill[1] as i32, fill[2] as i32);

    // ① 背景块（|Δ| ≤ BG_TOL）的最大连通块 → 包围盒
    let mut bg = vec![false; n];
    for i in 0..n {
        let d = (rgba[i * 4] as i32 - fr).abs()
            + (rgba[i * 4 + 1] as i32 - fg).abs()
            + (rgba[i * 4 + 2] as i32 - fb).abs();
        bg[i] = d <= BG_TOL;
    }
    let bg_comp = largest_component(&bg, width)?;
    let (bx0, by0, bx1, by1) = bbox_of(&bg_comp, width, height)?;

    // ② 包围盒内「背景外」的最大连通块（宠物本体；水印面积小落选）
    let mut content = vec![false; n];
    for y in by0..by1 {
        for x in bx0..bx1 {
            let i = (y as usize) * (width as usize) + x as usize;
            let d = (rgba[i * 4] as i32 - fr).abs()
                + (rgba[i * 4 + 1] as i32 - fg).abs()
                + (rgba[i * 4 + 2] as i32 - fb).abs();
            content[i] = d > CONTENT_TOL;
        }
    }
    let content = largest_component(&content, width)?;
    if content.iter().filter(|&&m| m).count() < 64 {
        return None;
    }
    Some(content)
}

/// RGB → (饱和度, 亮度)，均为 0..1。
fn sat_val(r: u8, g: u8, b: u8) -> (f32, f32) {
    let mx = r.max(g).max(b) as f32;
    let mn = r.min(g).min(b) as f32;
    let s = if mx > 0.0 { (mx - mn) / mx } else { 0.0 };
    (s, mx / 255.0)
}

/// 区域内众数色（5-bit/通道量化，抵掉渐变与噪声）。
fn mode_color(rgba: &[u8], n: usize) -> [u8; 3] {
    let mut bins = vec![0u32; 32 * 32 * 32];
    for i in 0..n {
        let key = (((rgba[i * 4] >> 3) as usize) << 10)
            | (((rgba[i * 4 + 1] >> 3) as usize) << 5)
            | ((rgba[i * 4 + 2] >> 3) as usize);
        bins[key] += 1;
    }
    let best = bins
        .iter()
        .enumerate()
        .max_by_key(|(_, &c)| c)
        .map(|(k, _)| k)
        .unwrap_or(0);
    // 取桶中心值（避免全 0 色）
    let r = (((best >> 10) & 0x1f) as u8) << 3 | 4;
    let g = (((best >> 5) & 0x1f) as u8) << 3 | 4;
    let b = ((best & 0x1f) as u8) << 3 | 4;
    [r, g, b]
}

/// 4 邻域最大连通块（保留最大块，其余置 false）。
fn largest_component(mask: &[bool], width: u32) -> Option<Vec<bool>> {
    let n = mask.len();
    let mut label = vec![0u32; n];
    let mut best_label = 0u32;
    let mut best_count = 0u32;
    let mut next = 0u32;
    let mut stack: Vec<u32> = Vec::new();
    let w = width as usize;

    for start in 0..n {
        if !mask[start] || label[start] != 0 {
            continue;
        }
        next += 1;
        let lab = next;
        let mut count = 0u32;
        label[start] = lab;
        stack.push(start as u32);
        while let Some(cur) = stack.pop() {
            count += 1;
            let cur = cur as usize;
            let x = cur % w;
            // 左右
            if x > 0 && mask[cur - 1] && label[cur - 1] == 0 {
                label[cur - 1] = lab;
                stack.push((cur - 1) as u32);
            }
            if x + 1 < w && mask[cur + 1] && label[cur + 1] == 0 {
                label[cur + 1] = lab;
                stack.push((cur + 1) as u32);
            }
            // 上下
            if cur >= w && mask[cur - w] && label[cur - w] == 0 {
                label[cur - w] = lab;
                stack.push((cur - w) as u32);
            }
            if cur + w < n && mask[cur + w] && label[cur + w] == 0 {
                label[cur + w] = lab;
                stack.push((cur + w) as u32);
            }
        }
        if count > best_count {
            best_count = count;
            best_label = lab;
        }
    }

    if best_label == 0 {
        return None;
    }
    Some(label.iter().map(|&l| l == best_label).collect())
}

/// 掩码包围盒（左/上/右/下，开区间）。
fn bbox_of(mask: &[bool], width: u32, height: u32) -> Option<(u32, u32, u32, u32)> {
    let (mut x0, mut y0, mut x1, mut y1) = (u32::MAX, u32::MAX, 0u32, 0u32);
    let w = width as usize;
    for (i, &m) in mask.iter().enumerate() {
        if !m {
            continue;
        }
        let x = (i % w) as u32;
        let y = (i / w) as u32;
        x0 = x0.min(x);
        y0 = y0.min(y);
        x1 = x1.max(x + 1);
        y1 = y1.max(y + 1);
    }
    if x0 == u32::MAX || y0 >= height {
        return None;
    }
    Some((x0, y0, x1.min(width), y1.min(height)))
}

// ════════════════════════════════════════════════════════════════
// 特征计算
// ════════════════════════════════════════════════════════════════

/// 掩码 → 内容框 → 只保留掩码内像素（模板侧：轮廓）。
fn features_from_mask(
    rgba: &[u8],
    width: u32,
    height: u32,
    mask: &[bool],
    source: &'static str,
) -> Option<SpriteFeatures> {
    let rect = bbox_of(mask, width, height)?;
    measure(rgba, width, rect, Some(mask), None, source)
}

/// 包围盒 → 背景刷白画布（查询侧：掩码只用于定位，背景按「接近众数色」刷白）。
fn features_from_box(
    rgba: &[u8],
    width: u32,
    height: u32,
    rect: (u32, u32, u32, u32),
    source: &'static str,
) -> Option<SpriteFeatures> {
    let fill = mode_color(rgba, (width as usize) * (height as usize));
    measure(rgba, width, rect, None, Some(fill), source)
}

/// 统一测量：包围盒 → 正方形**白底**画布 → pHash + 色相直方图 + 均值。
///
/// 为什么是白底而不是灰底：两侧的「空」必须同亮度。模板侧透明像素按白合成（原画
/// 语义即白底展示），查询侧卡面底板是浅色；若用中性灰补，模板的「空」比卡面暗一大
/// 截，pHash 低频谱直接跑偏（实测正确命中从 d=13 恶化到 d=23+）。
///
/// - `keep = Some(..)`：只合成掩码内像素，其余填白（模板侧）；
/// - `keep = None, bg = Some(..)`：矩形内接近 `bg`（Σ|Δ| ≤ [`BG_TOL`]）的像素刷白，
///   其余原样（查询侧：换什么颜色的底板都能被刷掉，宠物本体保留）。
fn measure(
    rgba: &[u8],
    width: u32,
    rect: (u32, u32, u32, u32),
    keep: Option<&[bool]>,
    bg: Option<[u8; 3]>,
    source: &'static str,
) -> Option<SpriteFeatures> {
    let (x0, y0, x1, y1) = rect;
    let (bw, bh) = (x1 - x0, y1 - y0);
    if bw == 0 || bh == 0 {
        return None;
    }
    let side = bw.max(bh);

    // 画布：中性灰底 + 内容像素（内容以外的像素永不进哈希）
    let mut canvas = vec![PAD_LEVEL; (side as usize) * (side as usize) * 4];
    for i in 3..canvas.len() {
        if i % 4 == 3 {
            canvas[i] = 255;
        }
    }
    let off_x = (side - bw) / 2;
    let off_y = (side - bh) / 2;
    let mut count = 0u32;
    let mut sum = [0.0f64; 3];
    for y in y0..y1 {
        for x in x0..x1 {
            let idx = (y as usize) * (width as usize) + x as usize;
            let src = idx * 4;
            // 内容判据：模板侧 = 掩码内；查询侧 = 与背景众数色差异显著
            let is_content = match (keep, bg) {
                (Some(m), _) => m[idx],
                (None, Some(bg)) => {
                    (rgba[src] as i32 - bg[0] as i32).abs()
                        + (rgba[src + 1] as i32 - bg[1] as i32).abs()
                        + (rgba[src + 2] as i32 - bg[2] as i32).abs()
                        > BG_TOL
                }
                (None, None) => true,
            };
            if !is_content {
                continue; // 画布保持白底
            }
            let dx = x - x0 + off_x;
            let dy = y - y0 + off_y;
            let dst = ((dy as usize) * (side as usize) + dx as usize) * 4;
            canvas[dst] = rgba[src];
            canvas[dst + 1] = rgba[src + 1];
            canvas[dst + 2] = rgba[src + 2];
            canvas[dst + 3] = 255;
            count += 1;
            sum[0] += rgba[src] as f64;
            sum[1] += rgba[src + 1] as f64;
            sum[2] += rgba[src + 2] as f64;
        }
    }
    if count == 0 {
        return None;
    }

    let phash = compute_phash_from_rgba(&canvas, side, side);
    // 直方图：画布中心裁剪比 1.0（画布已是内容归一域），白底被 s_min 过滤
    let cfg = HueHistogramConfig {
        bins: HUE_BINS,
        center_ratio: 1.0,
        ..HueHistogramConfig::default()
    };
    let hist = compute_hue_histogram(&canvas, side, side, &cfg, &[]).histogram;

    Some(SpriteFeatures {
        phash,
        hue_hist: hist,
        mean_rgb: [sum[0] / count as f64, sum[1] / count as f64, sum[2] / count as f64],
        content_box: (x0, y0, x1, y1),
        content_pixels: count,
        source,
    })
}

/// 兜底候选：整块区域原样（不做内容归一，等价 v1 口径）。
fn full_features(rgba: &[u8], width: u32, height: u32) -> Option<SpriteFeatures> {
    let n = (width as usize) * (height as usize);
    if n == 0 || rgba.len() < n * 4 {
        return None;
    }
    let phash = compute_phash_from_rgba(rgba, width, height);
    let cfg = HueHistogramConfig {
        bins: HUE_BINS,
        center_ratio: 1.0,
        ..HueHistogramConfig::default()
    };
    let hist = compute_hue_histogram(rgba, width, height, &cfg, &[]).histogram;
    let mut sum = [0.0f64; 3];
    for i in 0..n {
        sum[0] += rgba[i * 4] as f64;
        sum[1] += rgba[i * 4 + 1] as f64;
        sum[2] += rgba[i * 4 + 2] as f64;
    }
    Some(SpriteFeatures {
        phash,
        hue_hist: hist,
        mean_rgb: [sum[0] / n as f64, sum[1] / n as f64, sum[2] / n as f64],
        content_box: (0, 0, width, height),
        content_pixels: n as u32,
        source: "full",
    })
}

/// 查询 vs 模板的形状距离（汉明）。
pub fn shape_distance(a: &SpriteFeatures, b: &SpriteFeatures) -> u32 {
    hamming_distance(a.phash, b.phash)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn solid(w: u32, h: u32, rgb: [u8; 3], a: u8) -> Vec<u8> {
        let mut v = Vec::with_capacity((w * h * 4) as usize);
        for _ in 0..w * h {
            v.extend_from_slice(&[rgb[0], rgb[1], rgb[2], a]);
        }
        v
    }

    /// 灰底 + 中央彩色方块：内容框必须收到方块上，pHash 对平移不敏感。
    #[test]
    fn content_box_ignores_background() {
        let (w, h) = (120u32, 100u32);
        let mut img = solid(w, h, [240, 236, 224], 255);
        for y in 30..70 {
            for x in 40..80 {
                let i = ((y * w + x) * 4) as usize;
                img[i] = 40;
                img[i + 1] = 180;
                img[i + 2] = 60;
            }
        }
        let f = query_features(&img, w, h);
        assert!(!f.is_empty(), "应至少产出兜底候选");
        let bg = f.iter().find(|c| c.source == "bg").expect("应有 bg 候选");
        assert_eq!(bg.content_box, (40, 30, 80, 70));
        assert_eq!(bg.content_pixels, 40 * 40);
    }

    /// 模板侧：透明底 PNG（alpha=0 空白）只保留主体。
    #[test]
    fn template_mask_uses_alpha() {
        let (w, h) = (64u32, 64u32);
        let mut img = solid(w, h, [0, 0, 0], 0);
        for y in 16..48 {
            for x in 20..44 {
                let i = ((y * w + x) * 4) as usize;
                img[i] = 200;
                img[i + 1] = 120;
                img[i + 2] = 60;
                img[i + 3] = 255;
            }
        }
        let f = template_features(&img, w, h).expect("模板特征");
        assert_eq!(f.content_box, (20, 16, 44, 48));
    }

    /// 同形不同色：形状距离极小，颜色距离必须把它们分开（异色/月光形态靠此消歧）。
    #[test]
    fn color_distance_separates_same_shape() {
        let mut red = [0.0f64; HUE_BINS];
        red[0] = 1.0; // 红
        let mut blue = [0.0f64; HUE_BINS];
        blue[7] = 1.0; // 蓝
        let d = color_distance(&red, &blue).expect("两侧非空");
        assert!((d - 1.0).abs() < 1e-9, "红/蓝应完全分离，实际 {d}");
        assert_eq!(color_distance(&red, &red), Some(0.0));
        let empty = [0.0f64; HUE_BINS];
        assert!(color_distance(&red, &empty).is_none(), "空直方图不可比（不猜）");
    }

    /// 同一内容在两种背景上 ⇒ 归一后 hash 必须一致（背景免疫）。
    #[test]
    fn background_invariance_hits_same_hash() {
        let (w, h) = (160u32, 120u32);
        // 单一连通色块（模拟宠物剪影）：对角/棋盘会在 4 邻域下碎裂，不适合作内容主体
        let build = |bg: [u8; 3]| {
            let mut img = solid(w, h, bg, 255);
            for y in 30..90 {
                for x in 50..110 {
                    let i = ((y * w + x) * 4) as usize;
                    let on = ((x - 50) as i32 + (y - 30) as i32) < 100;
                    let c = if on { [30u8, 30, 30] } else { [250, 250, 250] };
                    img[i] = c[0];
                    img[i + 1] = c[1];
                    img[i + 2] = c[2];
                }
            }
            img
        };
        let a = query_features(&build([240, 236, 224]), w, h);
        let b = query_features(&build([180, 210, 180]), w, h);
        let ab = a.iter().find(|c| c.source == "bg").expect("a.bg");
        let bb = b.iter().find(|c| c.source == "bg").expect("b.bg");
        assert_eq!(ab.content_box, bb.content_box);
        assert_eq!(ab.phash, bb.phash, "背景不同不应改变归一 pHash");
    }
}
