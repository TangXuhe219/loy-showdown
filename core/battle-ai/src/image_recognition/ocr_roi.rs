//! ROI（Region of Interest）裁剪与预处理（ADR-034 Stage 1 / Path A）。
//!
//! 实际实现效果：
//! - [`crop_roi`]：整屏 RGBA 按 [`RegionDef`] 裁剪为独立子图。裁剪语义（边界钳制 /
//!   越界填充透明黑 / 取整规则）以本实现为**规范**，Android 侧早期裁剪同步遵循——
//!   运行时（Android 裁）与离线重放（Rust 裁）的逐像素一致由 V1/V2 哈希比对保证（L2-011）。
//! - [`preprocess_roi`]：逐通道 autocontrast + 可选全局自适应（Otsu）二值化（纯函数，可单测）；
//!   [`profile`] 默认 `None`（防反伤 ML Kit，见 ADR D2 负收益风险）。
//!
//! 本模块为纯 Rust（无 uniffi 依赖），跨语言由 `core/ffi` 桥接导出（L1-012 边界集中）。
//!
//! ✅ 符合 L1-012（契约为简单结构化字节 + 枚举档位）、L2-004（纯函数可脱离平台单测）、
//!    L2-011（裁剪语义单一真相源）、F4（工具=结构化输出）、F12（无状态 reducer）

use super::recognition_pipeline::RegionDef;

/// ROI 子图（RGBA8888）。
///
/// 像素长度恒为 `width * height * 4`；越界填充像素为透明黑 `[0,0,0,0]`。
#[derive(Debug, Clone, PartialEq)]
pub struct RoiImage {
    /// RGBA8888 像素（长度恒为 `width * height * 4`）。
    pub pixels: Vec<u8>,
    /// 子图宽度（像素）。
    pub width: u32,
    /// 子图高度（像素）。
    pub height: u32,
}

impl RoiImage {
    /// 构造 ROI 子图。
    pub fn new(pixels: Vec<u8>, width: u32, height: u32) -> Self {
        Self {
            pixels,
            width,
            height,
        }
    }

    /// 是否为空（无像素或尺寸为 0）。
    pub fn is_empty(&self) -> bool {
        self.pixels.is_empty() || self.width == 0 || self.height == 0
    }
}

/// 预处理档位（`profile`）。默认 `None`——不经任何预处理直接返回原像素。
///
/// Android 调用时传参，Rust **不读取** `ocr_engine` / `roi_enabled`（ADR D11：
/// flag 唯一消费方 = Android）；档位为 Android 单点决策。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum PreprocessProfile {
    /// 无预处理（默认）：原样返回，防反伤 ML Kit（ADR D2）。
    None,
    /// 逐通道 autocontrast（各通道拉伸 min..max → 0..255）。
    Autocontrast,
    /// autocontrast + 全局自适应（Otsu）二值化（适用描边字 / 单色文本 ROI）。
    AutocontrastBinarize,
}

impl PreprocessProfile {
    /// 从字符串解析档位（Android 经 FFI 传参；未知取值回退 `None`）。
    ///
    /// 取值：`none` / `autocontrast` / `autocontrast_binarize`；大小写不敏感。
    pub fn from_str(s: &str) -> Self {
        match s.to_ascii_lowercase().as_str() {
            "autocontrast" => Self::Autocontrast,
            "autocontrast_binarize" => Self::AutocontrastBinarize,
            _ => Self::None,
        }
    }
}

/// 从整屏 RGBA 按 [RegionDef] 裁剪出独立子图（ADR-034 D3：裁剪语义单一真相源）。
///
/// 裁剪语义（以本实现为规范，Android 早期裁剪同步遵循）：
/// - 区域为整数像素坐标（x/y/w/h），本函数不做浮点取整——标定文件即整数像素；
/// - 越界像素（x/y 超出截图、或 w/h 使区域超出版面）以透明黑 `[0,0,0,0]` 填充，
///   保证返回像素恒为 `region.w * region.h * 4`；
/// - 区域尺寸为 0 时返回该 0 尺寸的空子图（不 panic）。
///
/// [rgba] 整屏 RGBA8888 字节；[screenshot_w]/[screenshot_h] 整屏尺寸；
/// [region] 标定区域（x/y/w/h 为整屏坐标系下的像素）。
pub fn crop_roi(
    rgba: &[u8],
    screenshot_w: u32,
    screenshot_h: u32,
    region: &RegionDef,
) -> RoiImage {
    let rw = region.w;
    let rh = region.h;
    let mut out = Vec::with_capacity((rw * rh * 4) as usize);

    let y_end = region.y as u64 + rh as u64;
    for y in region.y as u64..y_end {
        if y >= screenshot_h as u64 {
            // 整行越界：填 rw 个透明黑像素后 continue（而非 break），
            // 保证返回像素恒为 rw*rh*4，且避免对越界 y 做索引运算。
            for _ in 0..rw {
                out.extend_from_slice(&[0, 0, 0, 0]);
            }
            continue;
        }
        let y = y as u32;
        let x_end = region.x as u64 + rw as u64;
        for x in region.x as u64..x_end {
            if x >= screenshot_w as u64 {
                out.extend_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            let x = x as u32;
            let idx = ((y as u64 * screenshot_w as u64 + x as u64) * 4) as usize;
            if idx + 3 >= rgba.len() {
                out.extend_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            out.extend_from_slice(&rgba[idx..idx + 4]);
        }
    }

    RoiImage::new(out, rw, rh)
}

/// 预处理单通道 autocontrast：把通道 [min,max] 线性拉伸到 [0,255]。
///
/// 通道跨度 `max - min < MIN_AUTOCONTRAST_SPAN` 时视为近恒定（噪声主导），
/// 保留原值不拉伸，避免把噪声放大（对接近纯色的文本 / 背景更稳健）。
const MIN_AUTOCONTRAST_SPAN: u8 = 16;

/// 计算一张 RGBA 子图的逐通道 min/max。
///
/// 返回 `[r_min, g_min, b_min, r_max, g_max, b_max]`；空图返回 `[0;6]`。
fn channel_min_max(rgba: &[u8]) -> [u8; 6] {
    let mut min_r = u8::MAX;
    let mut min_g = u8::MAX;
    let mut min_b = u8::MAX;
    let mut max_r = 0u8;
    let mut max_g = 0u8;
    let mut max_b = 0u8;
    let mut seen = false;

    for px in rgba.chunks_exact(4) {
        seen = true;
        min_r = min_r.min(px[0]);
        min_g = min_g.min(px[1]);
        min_b = min_b.min(px[2]);
        max_r = max_r.max(px[0]);
        max_g = max_g.max(px[1]);
        max_b = max_b.max(px[2]);
    }

    if !seen {
        [0, 0, 0, 0, 0, 0]
    } else {
        [min_r, min_g, min_b, max_r, max_g, max_b]
    }
}

/// 单通道逐像素拉伸系数（跨度足够才拉伸，否则返回 `None` 表示保持原值）。
fn autocontrast_stretch(v: u8, min: u8, max: u8) -> u8 {
    let span = max.saturating_sub(min);
    if span < MIN_AUTOCONTRAST_SPAN || span == 0 {
        v
    } else {
        ((u32::from(v) - u32::from(min)) * 255 / u32::from(span)) as u8
    }
}

/// 全局 Otsu 阈值（对亮度分量，BT.601 权重）。
///
/// 返回 [0,255] 阈值；图近单一亮度（方差很小）时返回 None（二值化无意义，回退原图）。
fn otsu_threshold_luminance(rgba: &[u8]) -> Option<u8> {
    if rgba.len() < 4 {
        return None;
    }
    // 256 桶亮度直方图
    let mut hist = [0u32; 256];
    let mut total = 0u64;
    for px in rgba.chunks_exact(4) {
        let l = (0.299 * px[0] as f64 + 0.587 * px[1] as f64 + 0.114 * px[2] as f64)
            .round()
            .clamp(0.0, 255.0) as usize;
        hist[l] += 1;
        total += 1;
    }
    if total == 0 {
        return None;
    }

    let mut sum_all = 0u64;
    for (i, &c) in hist.iter().enumerate() {
        sum_all += i as u64 * c as u64;
    }

    let mut sum_b = 0u64;
    let mut w_b = 0u64;
    let mut best = 0.0f64;
    let mut best_thresh = None;

    for t in 0..256 {
        w_b += hist[t] as u64;
        if w_b == 0 {
            continue;
        }
        let w_f = total - w_b;
        if w_f == 0 {
            break;
        }
        sum_b += t as u64 * hist[t] as u64;
        let m_b = sum_b as f64 / w_b as f64;
        let m_f = (sum_all - sum_b) as f64 / w_f as f64;
        let between = w_b as f64 * w_f as f64 * (m_b - m_f) * (m_b - m_f);
        if between > best {
            best = between;
            best_thresh = Some(t as u8);
        }
    }
    best_thresh
}

/// 对 ROI 子图执行预处理（ADR-034 D2/D3）。
///
/// [rgba] 待处理 RGBA8888 字节；[width]/[height] 尺寸；[profile] 预处理档位。
/// 返回与输入同尺寸的 [`RoiImage`]（`None` 档位原样返回、无任何拷贝之外的变换）。
///
/// 各档位效果：
/// - `None`：原像素直接返回（拷贝进 RoiImage）。
/// - `Autocontrast`：逐通道 autocontrast（近恒定通道保持原值防噪声放大）。
/// - `AutocontrastBinarize`：autocontrast 后按亮度做全局 Otsu 二值化（输出黑 0/白 255，
///   保留 alpha 原值 → 背景透明叠加时不受影响）。
pub fn preprocess_roi(
    rgba: &[u8],
    width: u32,
    height: u32,
    profile: PreprocessProfile,
) -> RoiImage {
    let mut out = rgba.to_vec();
    if profile != PreprocessProfile::None && !rgba.is_empty() {
        let [r_min, g_min, b_min, r_max, g_max, b_max] = channel_min_max(rgba);
        for px in out.chunks_exact_mut(4) {
            let r = autocontrast_stretch(px[0], r_min, r_max);
            let g = autocontrast_stretch(px[1], g_min, g_max);
            let b = autocontrast_stretch(px[2], b_min, b_max);
            px[0] = r;
            px[1] = g;
            px[2] = b;
        }
        if profile == PreprocessProfile::AutocontrastBinarize {
            if let Some(thresh) = otsu_threshold_luminance(&out) {
                for px in out.chunks_exact_mut(4) {
                    let l = 0.299 * px[0] as f64 + 0.587 * px[1] as f64 + 0.114 * px[2] as f64;
                    let v = if l > thresh as f64 { 255u8 } else { 0u8 };
                    px[0] = v;
                    px[1] = v;
                    px[2] = v;
                    // alpha 保持原值
                }
            }
        }
    }
    RoiImage::new(out, width, height)
}

#[cfg(test)]
mod tests {
    use super::*;

    // ── crop_roi（V1：裁剪语义 / 边界钳制 / 填充透明黑）────────────

    fn region(id: &str, x: u32, y: u32, w: u32, h: u32) -> RegionDef {
        RegionDef {
            id: id.to_string(),
            x,
            y,
            w,
            h,
        }
    }

    #[test]
    fn crop_roi_basic_inside() {
        // 2x2 整图：像素索引 = (y*2+x)*4
        // 像素 (0,0)=r1 (0,1)=r2 (1,0)=r3 (1,1)=r4
        let rgba = vec![
            11, 12, 13, 255, 21, 22, 23, 255, 31, 32, 33, 255, 41, 42, 43, 255,
        ];
        let roi = crop_roi(&rgba, 2, 2, &region("r", 1, 0, 1, 2));
        assert_eq!(roi.width, 1);
        assert_eq!(roi.height, 2);
        assert_eq!(roi.pixels.len(), 1 * 2 * 4);
        // (1,0) -> 21,22,23
        assert_eq!(&roi.pixels[0..4], &[21, 22, 23, 255]);
        // (1,1) -> 41,42,43
        assert_eq!(&roi.pixels[4..8], &[41, 42, 43, 255]);
    }

    #[test]
    fn crop_roi_out_of_bounds_fills_transparent_black() {
        // 1x1 整图，裁剪 2x2 区域（部分越界）→ 越界像素填透明黑
        let rgba = vec![10, 20, 30, 255];
        let roi = crop_roi(&rgba, 1, 1, &region("r", 0, 0, 2, 2));
        assert_eq!(roi.width, 2);
        assert_eq!(roi.height, 2);
        assert_eq!(roi.pixels.len(), 2 * 2 * 4);
        // (0,0) 有效
        assert_eq!(&roi.pixels[0..4], &[10, 20, 30, 255]);
        // (1,0)/(0,1)/(1,1) 越界 → 透明黑
        assert_eq!(&roi.pixels[4..8], &[0, 0, 0, 0]);
        assert_eq!(&roi.pixels[8..12], &[0, 0, 0, 0]);
        assert_eq!(&roi.pixels[12..16], &[0, 0, 0, 0]);
    }

    #[test]
    fn crop_roi_no_panic_on_empty_region() {
        let rgba = vec![1u8, 2, 3, 4];
        let roi = crop_roi(&rgba, 1, 1, &region("r", 0, 0, 0, 0));
        assert_eq!(roi.width, 0);
        assert_eq!(roi.height, 0);
        assert!(roi.pixels.is_empty());
    }

    // ── preprocess_roi（V1：profile 语义 / autocontrast 拉伸 / binarize）────────────

    #[test]
    fn profile_none_returns_copy() {
        let rgba = vec![5, 10, 15, 255, 200, 210, 220, 255];
        let roi = preprocess_roi(&rgba, 2, 1, PreprocessProfile::None);
        assert_eq!(roi.pixels, rgba);
        assert_eq!(roi.width, 2);
        assert_eq!(roi.height, 1);
    }

    #[test]
    fn profile_from_str_unknown_falls_back_none() {
        assert_eq!(PreprocessProfile::from_str("none"), PreprocessProfile::None);
        assert_eq!(
            PreprocessProfile::from_str("AUTOCONTRAST"),
            PreprocessProfile::Autocontrast
        );
        assert_eq!(
            PreprocessProfile::from_str("autocontrast_binarize"),
            PreprocessProfile::AutocontrastBinarize
        );
        assert_eq!(PreprocessProfile::from_str("bogus"), PreprocessProfile::None);
    }

    #[test]
    fn autocontrast_stretches_per_channel() {
        // 2x1：red 通道 10..250，green 50..200，blue 90..150
        let rgba = vec![10, 50, 90, 255, 250, 200, 150, 255];
        let roi = preprocess_roi(&rgba, 2, 1, PreprocessProfile::Autocontrast);
        // red: min=10 max=250 span=240 -> (v-10)*255/240
        //   (10)->0  (250)->255
        assert_eq!(roi.pixels[0], 0);
        assert_eq!(roi.pixels[4], 255);
        // green: min=50 max=200 span=150 -> (v-50)*255/150
        //   (50)->0  (200)->255
        assert_eq!(roi.pixels[1], 0);
        assert_eq!(roi.pixels[5], 255);
        // blue: min=90 max=150 span=60 -> (v-90)*255/60
        //   (90)->0  (150)->255
        assert_eq!(roi.pixels[2], 0);
        assert_eq!(roi.pixels[6], 255);
        // alpha 不变
        assert_eq!(roi.pixels[3], 255);
        assert_eq!(roi.pixels[7], 255);
    }

    #[test]
    fn autocontrast_keeps_near_constant_channel() {
        // blue 通道全程 100（跨度 0 < 16）→ 保持原值不拉伸
        let rgba = vec![0, 0, 100, 255, 255, 255, 100, 255];
        let roi = preprocess_roi(&rgba, 2, 1, PreprocessProfile::Autocontrast);
        assert_eq!(roi.pixels[2], 100);
        assert_eq!(roi.pixels[6], 100);
    }

    #[test]
    fn binarize_converts_to_black_white() {
        // 构造一暗一亮的 2x1，autocontrast 后 Otsu 应为黑白两档
        let rgba = vec![10, 10, 10, 255, 240, 240, 240, 255];
        let roi = preprocess_roi(&rgba, 2, 1, PreprocessProfile::AutocontrastBinarize);
        // 两像素亮度一极暗一极亮，Otsu 必然分开 → 一黑一白
        let lum0 = 0.299 * roi.pixels[0] as f64 + 0.587 * roi.pixels[1] as f64 + 0.114 * roi.pixels[2] as f64;
        let lum1 = 0.299 * roi.pixels[4] as f64 + 0.587 * roi.pixels[5] as f64 + 0.114 * roi.pixels[6] as f64;
        assert!(lum0 < lum1, "暗像素亮度应低于亮像素");
        assert!(
            (roi.pixels[0] == 255 || roi.pixels[0] == 0)
                && (roi.pixels[4] == 255 || roi.pixels[4] == 0)
        );
    }
}
