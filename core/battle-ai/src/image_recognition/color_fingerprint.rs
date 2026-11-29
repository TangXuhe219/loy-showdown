/// 颜色指纹模块。
///
/// 基于 12-bin 色相直方图的颜色指纹，用于精灵头像的快速预过滤。
/// 参数（bins / S/V 下限 / 中心裁剪比例 / 框架色掩码表）的单一真相源为
/// `tools/ml/avatar_trainer/fingerprint_spec.json`（L1-018）；本文件当前仍为
/// 硬编码，跨语言一致性由 `examples/dump_fingerprint.rs` + `verify_fingerprint_golden.py`
/// 组成的 golden harness 把关（Phase 2 将改为由 spec codegen 生成）。
///
/// ⚠️ 已知口径差异（近似债，L1-019）：`FrameColorMask::matches` 的色相区间取**右开**
/// （`h >= h_min && h < h_max`），Python 侧 `color_fingerprint.py` 取**两端闭**；
/// 仅命中区间端点的像素判定不同。
///
/// 实际实现效果：
/// - RGB→HSV 转换，S/V 阈值过滤灰白/阴影像素
/// - 中心裁剪（0.7 比例）降低边框/背景污染
/// - 5 个 HSV 区间排除框架色（左青/右橙/槽黑/血条绿/高亮黄）
/// - 12-bin L1 归一化直方图
/// - 余弦相似度匹配

/// HSV 区间排除掩码，对应 UI 框架色。
#[derive(Debug, Clone)]
pub struct FrameColorMask {
    pub name: &'static str,
    pub h_min: f64,
    pub h_max: f64,
    pub s_min: f64,
    pub v_min: f64,
    pub v_max: f64,
}

impl FrameColorMask {
    /// 判断 HSV 值是否命中此排除区间。
    pub fn matches(&self, h: f64, s: f64, v: f64) -> bool {
        h >= self.h_min
            && h < self.h_max
            && s >= self.s_min
            && v >= self.v_min
            && v < self.v_max
    }
}

/// 默认框架色排除表（5 个 HSV 区间，来自 fingerprint_spec.json）。
pub fn default_frame_masks() -> Vec<FrameColorMask> {
    vec![
        FrameColorMask { name: "leftTeal",       h_min: 0.545, h_max: 0.570, s_min: 0.55, v_min: 0.25, v_max: 0.75 },
        FrameColorMask { name: "rightOrange",    h_min: 0.060, h_max: 0.085, s_min: 0.60, v_min: 0.25, v_max: 0.80 },
        FrameColorMask { name: "slotDark",       h_min: 0.000, h_max: 1.000, s_min: 0.00, v_min: 0.00, v_max: 0.25 },
        FrameColorMask { name: "hpGreen",        h_min: 0.225, h_max: 0.255, s_min: 0.48, v_min: 0.45, v_max: 0.85 },
        FrameColorMask { name: "highlightYellow", h_min: 0.115, h_max: 0.155, s_min: 0.40, v_min: 0.70, v_max: 1.00 },
    ]
}

/// 色相直方图配置。
#[derive(Debug, Clone)]
pub struct HueHistogramConfig {
    /// 分箱数（默认 12）。
    pub bins: usize,
    /// 饱和度下限（默认 0.2，过滤灰白）。
    pub s_min: f64,
    /// 明度下限（默认 0.15，过滤阴影）。
    pub v_min: f64,
    /// 中心裁剪比例（默认 0.7）。
    pub center_ratio: f64,
}

impl Default for HueHistogramConfig {
    fn default() -> Self {
        Self { bins: 12, s_min: 0.2, v_min: 0.15, center_ratio: 0.7 }
    }
}

/// 颜色指纹：12-bin L1 归一化色相直方图。
#[derive(Debug, Clone)]
pub struct ColorFingerprint {
    pub histogram: [f64; 12],
}

impl ColorFingerprint {
    /// 是否为空（无有效色相像素）。
    pub fn is_empty(&self) -> bool {
        self.histogram.iter().all(|&v| v == 0.0)
    }
}

/// RGB → HSV 转换。
///
/// r, g, b: [0, 255]
/// 返回 (h: [0,1), s: [0,1], v: [0,1])
pub fn rgb_to_hsv(r: u8, g: u8, b: u8) -> (f64, f64, f64) {
    let r = r as f64 / 255.0;
    let g = g as f64 / 255.0;
    let b = b as f64 / 255.0;

    let max = r.max(g).max(b);
    let min = r.min(g).min(b);
    let delta = max - min;

    let v = max;
    let s = if max == 0.0 { 0.0 } else { delta / max };

    let h = if delta == 0.0 {
        0.0
    } else if max == r {
        let mut h = 60.0 * ((g - b) / delta % 6.0);
        if h < 0.0 { h += 360.0; }
        h / 360.0
    } else if max == g {
        let mut h = 60.0 * ((b - r) / delta + 2.0);
        if h < 0.0 { h += 360.0; }
        h / 360.0
    } else {
        let mut h = 60.0 * ((r - g) / delta + 4.0);
        if h < 0.0 { h += 360.0; }
        h / 360.0
    };

    (h, s, v)
}

/// 计算 12-bin 色相直方图（颜色指纹）。
///
/// rgba: RGBA8888 像素数据，每像素 4 字节。
/// width, height: 图像尺寸。
/// config: 直方图配置。
/// frame_masks: 框架色排除掩码列表（为空则不排除）。
///
/// 实际实现效果：仅保留色相直方图（已 L1 归一化），不暴露有效像素计数；
/// 需要「有效颜色内容占比」时请用 [`compute_hue_histogram_impl`]。
pub fn compute_hue_histogram(
    rgba: &[u8],
    width: u32,
    height: u32,
    config: &HueHistogramConfig,
    frame_masks: &[FrameColorMask],
) -> ColorFingerprint {
    compute_hue_histogram_impl(rgba, width, height, config, frame_masks).0
}

/// 计算 12-bin 色相直方图，并返回有效（未被过滤）像素计数。
///
/// 与 [`compute_hue_histogram`] 采样/过滤逻辑一致，额外返回 `total_valid`，
/// 供「内容占比」类判定复用，避免重复采样循环。
fn compute_hue_histogram_impl(
    rgba: &[u8],
    width: u32,
    height: u32,
    config: &HueHistogramConfig,
    frame_masks: &[FrameColorMask],
) -> (ColorFingerprint, u32) {
    let mut histogram = [0.0_f64; 12];
    let mut total_valid = 0u32;

    // 中心裁剪区域
    let cw = (width as f64 * config.center_ratio) as u32;
    let ch = (height as f64 * config.center_ratio) as u32;
    let x0 = (width - cw) / 2;
    let y0 = (height - ch) / 2;

    for y in y0..(y0 + ch) {
        for x in x0..(x0 + cw) {
            let idx = ((y * width + x) * 4) as usize;
            if idx + 3 >= rgba.len() {
                continue;
            }

            let r = rgba[idx];
            let g = rgba[idx + 1];
            let b = rgba[idx + 2];

            let (h, s, v) = rgb_to_hsv(r, g, b);

            // S/V 阈值过滤
            if s < config.s_min || v < config.v_min {
                continue;
            }

            // 框架色排除
            if !frame_masks.is_empty() {
                let is_frame = frame_masks.iter().any(|mask| mask.matches(h, s, v));
                if is_frame {
                    continue;
                }
            }

            // 分箱
            let bin = (h * config.bins as f64).floor() as usize;
            if bin < config.bins {
                histogram[bin] += 1.0;
                total_valid += 1;
            }
        }
    }

    // L1 归一化
    if total_valid > 0 {
        let inv_total = 1.0 / total_valid as f64;
        for bin in histogram.iter_mut() {
            *bin *= inv_total;
        }
    }

    (ColorFingerprint { histogram }, total_valid)
}

/// 余弦相似度。
///
/// 两个 L1 归一化直方图的余弦相似度，输出 [0, 1]。
/// 任一侧全 0 返回 0。
pub fn cosine_similarity(a: &[f64; 12], b: &[f64; 12]) -> f64 {
    let dot: f64 = a.iter().zip(b.iter()).map(|(x, y)| x * y).sum();
    let norm_a: f64 = a.iter().map(|x| x * x).sum();
    let norm_b: f64 = b.iter().map(|x| x * x).sum();

    if norm_a == 0.0 || norm_b == 0.0 {
        return 0.0;
    }
    dot / (norm_a.sqrt() * norm_b.sqrt())
}

/// 从 RGBA 字节计算颜色指纹（便捷函数）。
pub fn compute_color_fingerprint(rgba: &[u8], width: u32, height: u32) -> ColorFingerprint {
    let config = HueHistogramConfig::default();
    let masks = default_frame_masks();
    compute_hue_histogram(rgba, width, height, &config, &masks)
}

/// 计算区域「有效颜色内容占比」。
///
/// 复用 `compute_hue_histogram_impl` 的采样/过滤逻辑，返回「有效（未被 S/V 阈值
/// 与框架色掩码过滤）像素数 ÷ 中心裁剪区域总像素数」。
///
/// 用于区分「真精灵卡片」与「纯背景/框架」：真卡片占比高（实测约 0.20~0.53），
/// 纯背景（含被背景插画占满的头像槽位区域）占比极低（实测 ≤0.04）。比
/// [`is_sprite_card_region` 原用的 `!fp.is_empty() || std>8.0`] 判据更稳健，
/// 避免右侧背景对角分隔线/渐变导致 std 或首箱误判。
pub fn compute_color_content_ratio(rgba: &[u8], width: u32, height: u32) -> f64 {
    let config = HueHistogramConfig::default();
    let masks = default_frame_masks();
    let cw = (width as f64 * config.center_ratio) as u32;
    let ch = (height as f64 * config.center_ratio) as u32;
    let center_area = cw as f64 * ch as f64;
    if center_area <= 0.0 {
        return 0.0;
    }
    let (_, total_valid) = compute_hue_histogram_impl(rgba, width, height, &config, &masks);
    total_valid as f64 / center_area
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_rgb_to_hsv_red() {
        let (h, s, v) = rgb_to_hsv(255, 0, 0);
        assert!((h - 0.0).abs() < 0.01 || (h - 1.0).abs() < 0.01);
        assert!((s - 1.0).abs() < 0.01);
        assert!((v - 1.0).abs() < 0.01);
    }

    #[test]
    fn test_rgb_to_hsv_green() {
        let (h, s, v) = rgb_to_hsv(0, 255, 0);
        assert!((h - 0.333).abs() < 0.01);
        assert!((s - 1.0).abs() < 0.01);
        assert!((v - 1.0).abs() < 0.01);
    }

    #[test]
    fn test_rgb_to_hsv_white() {
        let (h, s, v) = rgb_to_hsv(255, 255, 255);
        assert!((s - 0.0).abs() < 0.01);
        assert!((v - 1.0).abs() < 0.01);
    }

    #[test]
    fn test_cosine_similarity_identical() {
        let a = [0.1, 0.2, 0.3, 0.05, 0.1, 0.05, 0.02, 0.03, 0.05, 0.02, 0.03, 0.05];
        let sim = cosine_similarity(&a, &a);
        assert!((sim - 1.0).abs() < 1e-6);
    }

    #[test]
    fn test_cosine_similarity_orthogonal() {
        let a = [1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        let b = [0.0, 1.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0];
        let sim = cosine_similarity(&a, &b);
        assert!((sim - 0.0).abs() < 1e-6);
    }

    #[test]
    fn test_cosine_similarity_zero() {
        let a = [0.0_f64; 12];
        let b = [0.1_f64; 12];
        let sim = cosine_similarity(&a, &b);
        assert!((sim - 0.0).abs() < 1e-6);
    }

    #[test]
    fn test_frame_mask_matches() {
        let mask = FrameColorMask {
            name: "test",
            h_min: 0.5,
            h_max: 0.6,
            s_min: 0.5,
            v_min: 0.2,
            v_max: 0.8,
        };
        assert!(mask.matches(0.55, 0.6, 0.5));
        assert!(!mask.matches(0.4, 0.6, 0.5));  // h 过低
        assert!(!mask.matches(0.55, 0.3, 0.5)); // s 过低
        assert!(!mask.matches(0.55, 0.6, 0.1)); // v 过低
    }

    #[test]
    fn test_compute_histogram_solid_red() {
        // 纯红色 100x100 RGBA 图像
        let mut rgba = vec![0u8; 100 * 100 * 4];
        for pixel in rgba.chunks_mut(4) {
            pixel[0] = 255;
            pixel[1] = 0;
            pixel[2] = 0;
            pixel[3] = 255;
        }

        let config = HueHistogramConfig::default();
        let fp = compute_hue_histogram(&rgba, 100, 100, &config, &[]);

        // 纯红色在 bin 0 附近（h ≈ 0）
        assert!(fp.histogram[0] > 0.8 || fp.histogram[11] > 0.8);
        assert!((fp.histogram.iter().sum::<f64>() - 1.0).abs() < 0.01);
    }

    #[test]
    fn test_compute_histogram_solid_green() {
        // 纯绿色 100x100 RGBA 图像
        let mut rgba = vec![0u8; 100 * 100 * 4];
        for pixel in rgba.chunks_mut(4) {
            pixel[0] = 0;
            pixel[1] = 255;
            pixel[2] = 0;
            pixel[3] = 255;
        }

        let config = HueHistogramConfig::default();
        let fp = compute_hue_histogram(&rgba, 100, 100, &config, &[]);

        // 纯绿色在 bin 4 附近（h ≈ 0.333, 12*0.333 = 4）
        assert!(fp.histogram[4] > 0.8);
        assert!((fp.histogram.iter().sum::<f64>() - 1.0).abs() < 0.01);
    }

    #[test]
    fn test_default_frame_masks_count() {
        let masks = default_frame_masks();
        assert_eq!(masks.len(), 5);
    }

    #[test]
    fn test_color_fingerprint_empty() {
        let fp = ColorFingerprint { histogram: [0.0; 12] };
        assert!(fp.is_empty());
    }
}