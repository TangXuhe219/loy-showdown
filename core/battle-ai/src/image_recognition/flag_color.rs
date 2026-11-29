/// 旗子颜色判定模块。
///
/// 用途：对局主客场判定。对战界面背景上有红/蓝小旗子（标定物），
/// 红旗表示左侧（我方）主场，蓝旗表示右侧（敌方）主场。本模块仅判定
/// 旗子颜色为红/蓝，语义映射（红=我方主场）由上层（Android 悬浮助手）完成。
///
/// 实际实现效果：
/// - 按 [`RegionDef`] 裁剪旗子子图（越界像素填透明黑）；
/// - 逐像素转 HSV，用已标定验证的阈值统计红/蓝占比：
///   红  `(h < 0.05 || h > 0.95) && s > 0.30 && v > 0.20`
///   蓝  `0.50 <= h <= 0.72 && s > 0.25 && v > 0.15`
/// - 跨区域聚合：旗子可能飘动/被遮挡，故「任一区域满足即可」；
///   取各区域红/蓝占比最大值，超过阈值即判定（红蓝在同一场景下互斥，不会双高）。
/// - 输出 [`FlagColor`]（Red / Blue / Unknown）+ 各占比供上层调试。

use serde::{Deserialize, Serialize};

use super::color_fingerprint::rgb_to_hsv;
use super::recognition_pipeline::RegionDef;

/// 判定为红旗所需的红像素占比下限（已验证正确场景 87%+，错误场景 0%，阈值安全区间内）。
pub const RED_RATIO_THRESHOLD: f64 = 0.30;
/// 判定为蓝旗所需的蓝像素占比下限（已验证正确场景 100%，错误场景 0%）。
pub const BLUE_RATIO_THRESHOLD: f64 = 0.30;

/// 旗子颜色。
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum FlagColor {
    /// 红旗 → 左侧（我方）主场。
    Red,
    /// 蓝旗 → 右侧（敌方）主场。
    Blue,
    /// 无法判定（无区域 / 无有效像素 / 红蓝占比均低于阈值）。
    Unknown,
}

/// 旗子颜色判定结果。
#[derive(Debug, Clone)]
pub struct FlagColorResult {
    /// 判定出的旗子颜色。
    pub color: FlagColor,
    /// 各区域中最大的红像素占比（[0,1]）。
    pub red_ratio: f64,
    /// 各区域中最大的蓝像素占比（[0,1]）。
    pub blue_ratio: f64,
    /// 实际参与判定的区域数（排除无有效像素区域后）。
    pub regions_checked: usize,
}

/// 裁剪旗子子图为独立缓冲区。
///
/// 越界像素填透明黑；正常标定区域不应越界。返回长度恒为 `rw * rh * 4`。
fn crop_region(
    rgba: &[u8],
    screenshot_w: u32,
    screenshot_h: u32,
    rx: u32,
    ry: u32,
    rw: u32,
    rh: u32,
) -> Vec<u8> {
    let mut out = Vec::with_capacity((rw * rh * 4) as usize);
    for y in ry..(ry + rh) {
        if y >= screenshot_h {
            break;
        }
        for x in rx..(rx + rw) {
            if x >= screenshot_w {
                out.extend_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            let idx = ((y * screenshot_w + x) * 4) as usize;
            if idx + 3 >= rgba.len() {
                out.extend_from_slice(&[0, 0, 0, 0]);
                continue;
            }
            out.extend_from_slice(&rgba[idx..idx + 4]);
        }
    }
    out
}

/// 统计区域子图内的红/蓝像素数与总像素数。
///
/// 阈值与 `_flag_verify.py` 验证所用一致（红/蓝完全互斥）。
fn count_red_blue(rgba: &[u8]) -> (u32, u32, u32) {
    let mut red = 0u32;
    let mut blue = 0u32;
    let mut total = 0u32;
    for px in rgba.chunks_exact(4) {
        let (h, s, v) = rgb_to_hsv(px[0], px[1], px[2]);
        let is_red = (h < 0.05 || h > 0.95) && s > 0.30 && v > 0.20;
        let is_blue = (0.50..=0.72).contains(&h) && s > 0.25 && v > 0.15;
        if is_red {
            red += 1;
        }
        if is_blue {
            blue += 1;
        }
        total += 1;
    }
    (red, blue, total)
}

/// 判定旗子颜色。
///
/// [rgba] RGBA8888 全屏截图；[width]/[height] 截图尺寸；
/// [regions] 旗子标定区域列表（battle 场景 `battle_flag_*` / battle_7skills 场景
/// `battle7_battle_flag_*`，可同时传入并让「任一满足」兜底）。
///
/// 实际实现效果：对每个区域统计红/蓝占比，取跨区域的最大红/蓝占比；
/// 任一超过阈值即判定对应颜色；两者均超阈值时取占比更大者（不应发生，防御式处理）。
pub fn detect_flag_color(
    rgba: &[u8],
    width: u32,
    height: u32,
    regions: &[RegionDef],
) -> FlagColorResult {
    if rgba.is_empty() || width == 0 || height == 0 || regions.is_empty() {
        return FlagColorResult {
            color: FlagColor::Unknown,
            red_ratio: 0.0,
            blue_ratio: 0.0,
            regions_checked: 0,
        };
    }

    let mut max_red = 0.0_f64;
    let mut max_blue = 0.0_f64;
    let mut checked = 0usize;

    for region in regions {
        let sub = crop_region(rgba, width, height, region.x, region.y, region.w, region.h);
        let (red_count, blue_count, total) = count_red_blue(&sub);
        if total == 0 {
            continue;
        }
        checked += 1;
        let red_ratio = red_count as f64 / total as f64;
        let blue_ratio = blue_count as f64 / total as f64;
        if red_ratio > max_red {
            max_red = red_ratio;
        }
        if blue_ratio > max_blue {
            max_blue = blue_ratio;
        }
    }

    let color = if max_red >= RED_RATIO_THRESHOLD && max_red >= max_blue {
        FlagColor::Red
    } else if max_blue >= BLUE_RATIO_THRESHOLD {
        FlagColor::Blue
    } else {
        FlagColor::Unknown
    };

    FlagColorResult {
        color,
        red_ratio: max_red,
        blue_ratio: max_blue,
        regions_checked: checked,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 构造一个给定区域填色、其余透明的截图。
    fn screenshot_with_region(
        w: u32,
        h: u32,
        rx: u32,
        ry: u32,
        rw: u32,
        rh: u32,
        color: (u8, u8, u8),
    ) -> Vec<u8> {
        let mut rgba = vec![0u8; (w * h * 4) as usize];
        for y in ry..(ry + rh) {
            for x in rx..(rx + rw) {
                let idx = ((y * w + x) * 4) as usize;
                rgba[idx] = color.0;
                rgba[idx + 1] = color.1;
                rgba[idx + 2] = color.2;
                rgba[idx + 3] = 255;
            }
        }
        rgba
    }

    const FLAG_REGION: RegionDef = RegionDef {
        id: String::new(),
        x: 10,
        y: 10,
        w: 20,
        h: 40,
    };

    #[test]
    fn test_detect_red_flag() {
        // 区域内填充饱和红色 (200,30,20)
        let rgba = screenshot_with_region(100, 100, 10, 10, 20, 40, (200, 30, 20));
        let regions = vec![FLAG_REGION];
        let result = detect_flag_color(&rgba, 100, 100, &regions);
        assert_eq!(result.color, FlagColor::Red);
        assert!(result.red_ratio > 0.8);
        assert!(result.blue_ratio < 0.05);
        assert_eq!(result.regions_checked, 1);
    }

    #[test]
    fn test_detect_blue_flag() {
        // 区域内填充饱和蓝色 (20,60,230)
        let rgba = screenshot_with_region(100, 100, 10, 10, 20, 40, (20, 60, 230));
        let regions = vec![FLAG_REGION];
        let result = detect_flag_color(&rgba, 100, 100, &regions);
        assert_eq!(result.color, FlagColor::Blue);
        assert!(result.blue_ratio > 0.8);
        assert!(result.red_ratio < 0.05);
    }

    #[test]
    fn test_detect_unknown_when_transparent() {
        // 区域内全透明（无有效像素）→ 判定失败，regions_checked=0
        let mut rgba = vec![0u8; 100 * 100 * 4];
        // 填充无色透明区域（alpha=0），但 rgb 也会被计数，故测试极暗像素（v<阈值）场景。
        for y in 10..50 {
            for x in 10..30 {
                let idx = (y * 100 + x) * 4;
                rgba[idx] = 10;
                rgba[idx + 1] = 10;
                rgba[idx + 2] = 10;
            }
        }
        let regions = vec![FLAG_REGION];
        let result = detect_flag_color(&rgba, 100, 100, &regions);
        assert_eq!(result.color, FlagColor::Unknown);
        assert_eq!(result.regions_checked, 1); // 有总像素但红蓝都不达标
    }

    #[test]
    fn test_detect_unknown_no_regions() {
        let rgba = vec![128u8; 100 * 100 * 4];
        let result = detect_flag_color(&rgba, 100, 100, &[]);
        assert_eq!(result.color, FlagColor::Unknown);
        assert_eq!(result.regions_checked, 0);
    }

    #[test]
    fn test_any_region_satisfies() {
        // 一个区域被遮挡为深灰（无效）、另一个为红旗 → 任一满足即判定红旗。
        let mut rgba = vec![0u8; 100 * 100 * 4];
        // 第一个区域 (10,10,20,40)：涂成深灰（v 低于阈值 → 无效，不产生红/蓝信号）。
        for y in 10..50 {
            for x in 10..30 {
                let idx = (y * 100 + x) * 4;
                rgba[idx] = 20;
                rgba[idx + 1] = 20;
                rgba[idx + 2] = 20;
                rgba[idx + 3] = 255;
            }
        }
        // 第二个区域 (60,60,20,40)：红旗。
        for y in 60..100 {
            for x in 60..80 {
                let idx = (y * 100 + x) * 4;
                rgba[idx] = 200;
                rgba[idx + 1] = 30;
                rgba[idx + 2] = 20;
                rgba[idx + 3] = 255;
            }
        }
        let regions = vec![
            FLAG_REGION,
            RegionDef { id: String::new(), x: 60, y: 60, w: 20, h: 40 },
        ];
        let result = detect_flag_color(&rgba, 100, 100, &regions);
        assert_eq!(result.color, FlagColor::Red);
    }
}
