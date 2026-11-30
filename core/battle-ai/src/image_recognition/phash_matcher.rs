/// pHash 匹配器。
///
/// 使用感知哈希（pHash）算法匹配精灵头像。
/// 无外部 crate 依赖，纯 Rust 实现 DCT-based pHash。
///
/// 实际实现效果：
/// - RGBA → 灰度（标准亮度权重）
/// - 双线性插值缩放到 32x32
/// - 2D DCT（可分离实现），取 8x8 左上低频区（排除 DC 分量）
/// - 以均值为阈值二值化 → 64 位哈希
/// - 汉明距离排序匹配

use std::collections::HashMap;

// 缺夹具显式跳过（公开仓导出策略剥除 tests/fixtures，见 tools/test_support/fixture_gate.rs）。
#[cfg(test)]
#[path = "../../../../tools/test_support/fixture_gate.rs"]
mod fixture_gate;

/// pHash 匹配结果。
#[derive(Debug, Clone)]
pub struct PhashMatch {
    /// 匹配到的形态 ID。
    pub form_id: u32,
    /// 匹配名称。
    pub name: String,
    /// 汉明距离（越小越匹配）。
    pub distance: u32,
}

/// pHash 匹配器。
pub struct PhashMatcher {
    /// 预计算的 pHash 数据库 (form_id → hash)。
    hashes: HashMap<u32, u64>,
    /// 名称映射 (form_id → name)。
    names: HashMap<u32, String>,
}

impl PhashMatcher {
    /// 创建匹配器。
    pub fn new() -> Self {
        Self {
            hashes: HashMap::new(),
            names: HashMap::new(),
        }
    }

    /// 从 JSON 字符串加载预计算的 pHash 数据库。
    ///
    /// JSON 格式：
    /// ```json
    /// [
    ///   {"form_id": 1, "name": "迪莫", "phash": "1234567890abcdef"},
    ///   ...
    /// ]
    /// ```
    pub fn load_database(&mut self, json_path: &str) -> Result<(), String> {
        // [TODO-Phase0] 从 assets/data/head_phash_index.json 加载
        // 当前为骨架，待 serde_json 可用后实现
        let _ = json_path;
        Ok(())
    }

    /// 从内存数据加载 pHash 数据库。
    pub fn load_from_memory(&mut self, entries: Vec<(u32, String, u64)>) {
        for (form_id, name, hash) in entries {
            self.hashes.insert(form_id, hash);
            self.names.insert(form_id, name);
        }
    }

    /// 计算 RGBA 图像的 pHash。
    ///
    /// rgba: RGBA8888 像素数据，每像素 4 字节。
    /// width, height: 图像尺寸。
    /// 返回 64 位 pHash 值。
    pub fn compute_phash_rgba(&self, rgba: &[u8], width: u32, height: u32) -> u64 {
        compute_phash_from_rgba(rgba, width, height)
    }

    /// 计算灰度图像的 pHash。
    ///
    /// gray: 灰度像素数据，每像素 1 字节。
    /// width, height: 图像尺寸。
    pub fn compute_phash_gray(&self, gray: &[u8], width: u32, height: u32) -> u64 {
        compute_phash_from_gray(gray, width, height)
    }

    /// 在数据库中匹配最近邻。
    ///
    /// [query_hash] 查询图片的 pHash。
    /// [max_distance] 最大允许汉明距离（默认 10）。
    /// 返回按距离升序排列的匹配结果。
    pub fn find_nearest(&self, query_hash: u64, max_distance: u32) -> Vec<PhashMatch> {
        let mut results: Vec<PhashMatch> = self
            .hashes
            .iter()
            .map(|(&form_id, &db_hash)| {
                let distance = (query_hash ^ db_hash).count_ones();
                PhashMatch {
                    form_id,
                    name: self.names.get(&form_id).cloned().unwrap_or_default(),
                    distance,
                }
            })
            .filter(|m| m.distance <= max_distance)
            .collect();
        results.sort_by_key(|m| m.distance);
        results
    }

    /// 批量匹配（用于多头像识别）。
    pub fn find_nearest_batch(
        &self,
        query_hashes: &[u64],
        max_distance: u32,
    ) -> Vec<Vec<PhashMatch>> {
        query_hashes
            .iter()
            .map(|h| self.find_nearest(*h, max_distance))
            .collect()
    }
}

// ─── 底层算法 ─────────────────────────────────────────────

/// RGBA → 灰度（标准亮度权重）。
fn rgba_to_gray(rgba: &[u8], width: u32, height: u32) -> Vec<u8> {
    let len = (width * height) as usize;
    let mut gray = vec![0u8; len];
    for y in 0..height {
        for x in 0..width {
            let idx = ((y * width + x) * 4) as usize;
            if idx + 3 >= rgba.len() {
                continue;
            }
            let r = rgba[idx] as f64;
            let g = rgba[idx + 1] as f64;
            let b = rgba[idx + 2] as f64;
            let v = (0.299 * r + 0.587 * g + 0.114 * b).round() as u8;
            gray[(y * width + x) as usize] = v;
        }
    }
    gray
}

/// 双线性插值缩放灰度图。
fn resize_bilinear_gray(
    src: &[u8],
    src_w: u32,
    src_h: u32,
    dst_w: u32,
    dst_h: u32,
) -> Vec<u8> {
    let mut dst = vec![0u8; (dst_w * dst_h) as usize];
    let x_ratio = src_w as f64 / dst_w as f64;
    let y_ratio = src_h as f64 / dst_h as f64;

    for dy in 0..dst_h {
        for dx in 0..dst_w {
            let sx = dx as f64 * x_ratio;
            let sy = dy as f64 * y_ratio;

            let x0 = sx.floor() as u32;
            let y0 = sy.floor() as u32;
            let x1 = (x0 + 1).min(src_w - 1);
            let y1 = (y0 + 1).min(src_h - 1);

            let x_frac = sx - x0 as f64;
            let y_frac = sy - y0 as f64;

            let v00 = src[(y0 * src_w + x0) as usize] as f64;
            let v10 = src[(y0 * src_w + x1) as usize] as f64;
            let v01 = src[(y1 * src_w + x0) as usize] as f64;
            let v11 = src[(y1 * src_w + x1) as usize] as f64;

            let v = v00 * (1.0 - x_frac) * (1.0 - y_frac)
                + v10 * x_frac * (1.0 - y_frac)
                + v01 * (1.0 - x_frac) * y_frac
                + v11 * x_frac * y_frac;

            dst[(dy * dst_w + dx) as usize] = v.round() as u8;
        }
    }
    dst
}

/// 1D DCT（Type-II）。
fn dct_1d(data: &[f64], n: usize) -> Vec<f64> {
    let mut result = vec![0.0_f64; n];
    let inv_n = 1.0 / n as f64;
    let sqrt_inv_n = (inv_n).sqrt();
    let sqrt_2n = (2.0 / n as f64).sqrt();

    for k in 0..n {
        let ck = if k == 0 { sqrt_inv_n } else { sqrt_2n };
        let mut sum = 0.0;
        for i in 0..n {
            sum += data[i] * ((2.0 * i as f64 + 1.0) * k as f64 * std::f64::consts::PI / (2.0 * n as f64)).cos();
        }
        result[k] = ck * sum;
    }
    result
}

/// 2D DCT（可分离实现：先对每行做 1D DCT，再对每列做 1D DCT）。
fn dct_2d(data: &[f64], size: usize) -> Vec<f64> {
    // 行 DCT
    let mut rows = vec![0.0_f64; size * size];
    for y in 0..size {
        let row_start = y * size;
        let row = &data[row_start..row_start + size];
        let transformed = dct_1d(row, size);
        for x in 0..size {
            rows[row_start + x] = transformed[x];
        }
    }

    // 列 DCT
    let mut result = vec![0.0_f64; size * size];
    for x in 0..size {
        let mut col = vec![0.0_f64; size];
        for y in 0..size {
            col[y] = rows[y * size + x];
        }
        let transformed = dct_1d(&col, size);
        for y in 0..size {
            result[y * size + x] = transformed[y];
        }
    }
    result
}

/// 从灰度图计算 pHash。
///
/// 步骤：
/// 1. 双线性缩放到 32x32
/// 2. 2D DCT
/// 3. 取 8x8 左上低频区（排除 [0][0] DC 分量）
/// 4. 以均值为阈值二值化 → 64 位哈希
pub fn compute_phash_from_gray(gray: &[u8], width: u32, height: u32) -> u64 {
    // 1. 缩放到 32x32
    let resized = resize_bilinear_gray(gray, width, height, 32, 32);

    // 2. 转为 f64
    let mut float_data = vec![0.0_f64; 32 * 32];
    for (i, &v) in resized.iter().enumerate() {
        float_data[i] = v as f64;
    }

    // 3. 2D DCT
    let dct = dct_2d(&float_data, 32);

    // 4. 取 8x8 左上（排除 DC 分量 [0][0]）
    let mut top_left = Vec::with_capacity(8 * 8);
    for y in 0..8 {
        for x in 0..8 {
            if x == 0 && y == 0 {
                continue; // 跳过 DC
            }
            top_left.push(dct[y * 32 + x]);
        }
    }

    // 5. 计算均值
    let mean = top_left.iter().sum::<f64>() / top_left.len() as f64;

    // 6. 二值化 → 64 位哈希
    //
    // 位序约定（对齐 Flutter/Python 参考端，2026-08-31 修正）：
    //   - 参考端将 DC 分量固定为 0 并放在 bit 63（最高位）。
    //   - 第一个频率分量（lowFreq[1] = dct[0][1]）落在 bit 62。
    //   - 因此 top_left[j]（= 参考端 AC 分量 lowFreq[j+1]）应映射到 bit (62 - j)。
    // 旧实现误用 `63 - i`，使全部频率分量整体左移 1 位，与参考端位序不一致。
    let mut hash = 0u64; // bit 63 为 DC 占位（恒为 0）
    for (i, &val) in top_left.iter().enumerate() {
        if val > mean {
            hash |= 1u64 << (62 - i);
        }
    }
    hash
}

/// 从 RGBA 图像计算 pHash。
pub fn compute_phash_from_rgba(rgba: &[u8], width: u32, height: u32) -> u64 {
    let gray = rgba_to_gray(rgba, width, height);
    compute_phash_from_gray(&gray, width, height)
}

/// 汉明距离。
pub fn hamming_distance(a: u64, b: u64) -> u32 {
    (a ^ b).count_ones()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_empty_database() {
        let matcher = PhashMatcher::new();
        let results = matcher.find_nearest(0x1234, 10);
        assert!(results.is_empty());
    }

    #[test]
    fn test_hash_distance() {
        assert_eq!(hamming_distance(0xABCD, 0xABCD), 0);
        assert_eq!(hamming_distance(0x0000, 0xFFFF_FFFF_FFFF_FFFF), 64);
    }

    #[test]
    fn test_rgba_to_gray() {
        let mut rgba = vec![0u8; 4 * 4 * 4];
        // 纯白
        for pixel in rgba.chunks_mut(4) {
            pixel[0] = 255;
            pixel[1] = 255;
            pixel[2] = 255;
            pixel[3] = 255;
        }
        let gray = rgba_to_gray(&rgba, 4, 4);
        assert_eq!(gray.len(), 16);
        assert!(gray.iter().all(|&v| v == 255));
    }

    #[test]
    fn test_resize_bilinear() {
        let src = vec![0u8; 8 * 8];
        let dst = resize_bilinear_gray(&src, 8, 8, 32, 32);
        assert_eq!(dst.len(), 32 * 32);
    }

    #[test]
    fn test_dct_1d_identity() {
        // DC-only signal: all same value
        let data = vec![100.0; 8];
        let result = dct_1d(&data, 8);
        // Only DC component should be non-zero
        assert!(result[0].abs() > 0.0);
        for k in 1..8 {
            assert!(result[k].abs() < 1e-10);
        }
    }

    #[test]
    fn test_dct_2d_size() {
        let data = vec![0.0_f64; 32 * 32];
        let result = dct_2d(&data, 32);
        assert_eq!(result.len(), 32 * 32);
    }

    #[test]
    fn test_phash_same_image() {
        // 相同图像应产生相同 pHash
        let mut rgba = vec![0u8; 32 * 32 * 4];
        for y in 0..32 {
            for x in 0..32 {
                let idx = (y * 32 + x) * 4;
                rgba[idx] = ((x * 8) % 256) as u8;
                rgba[idx + 1] = ((y * 8) % 256) as u8;
                rgba[idx + 2] = 128;
                rgba[idx + 3] = 255;
            }
        }
        let hash1 = compute_phash_from_rgba(&rgba, 32, 32);
        let hash2 = compute_phash_from_rgba(&rgba, 32, 32);
        assert_eq!(hash1, hash2);
    }

    #[test]
    fn test_phash_similar_images() {
        // 两张相似图像应产生相近 pHash（汉明距离小）
        let mut rgba1 = vec![0u8; 32 * 32 * 4];
        let mut rgba2 = vec![0u8; 32 * 32 * 4];
        for y in 0..32 {
            for x in 0..32 {
                let idx = (y * 32 + x) * 4;
                let v = ((x * 8) % 256) as u8;
                rgba1[idx] = v;
                rgba1[idx + 1] = v;
                rgba1[idx + 2] = v;
                rgba1[idx + 3] = 255;
                // 加微小噪声
                let noise = (v as i16 + 5).min(255).max(0) as u8;
                rgba2[idx] = noise;
                rgba2[idx + 1] = noise;
                rgba2[idx + 2] = noise;
                rgba2[idx + 3] = 255;
            }
        }
        let hash1 = compute_phash_from_rgba(&rgba1, 32, 32);
        let hash2 = compute_phash_from_rgba(&rgba2, 32, 32);
        let dist = hamming_distance(hash1, hash2);
        // 相似图像汉明距离应较小（< 20）
        assert!(dist < 20, "distance = {}", dist);
    }

    #[test]
    fn test_phash_different_images() {
        // 完全不同图像应产生大距离。
        // 注：不能用全黑/全白常量图——常量图 DCT 后仅 DC 分量，phash 丢弃 DC 后
        // 全零哈希完全相同（距离 0），无法体现差异（2026-08-25 修正）。
        let mut rgba1 = vec![0u8; 32 * 32 * 4];
        let mut rgba2 = vec![0u8; 32 * 32 * 4];
        for y in 0..32 {
            for x in 0..32 {
                let idx = (y * 32 + x) * 4;
                // 图案1：左黑右白；图案2：左白右黑（互为反相，哈希应显著不同）
                let half = x < 16;
                let v1 = if half { 0u8 } else { 255u8 };
                let v2 = if half { 255u8 } else { 0u8 };
                rgba1[idx] = v1;
                rgba1[idx + 1] = v1;
                rgba1[idx + 2] = v1;
                rgba1[idx + 3] = 255;
                rgba2[idx] = v2;
                rgba2[idx + 1] = v2;
                rgba2[idx + 2] = v2;
                rgba2[idx + 3] = 255;
            }
        }
        let hash1 = compute_phash_from_rgba(&rgba1, 32, 32);
        let hash2 = compute_phash_from_rgba(&rgba2, 32, 32);
        let dist = hamming_distance(hash1, hash2);
        // 左右反相图案应距离较大（> 30）
        assert!(dist > 30, "distance = {}", dist);
    }

    #[test]
    fn test_find_nearest_with_data() {
        let mut matcher = PhashMatcher::new();
        matcher.load_from_memory(vec![
            (1, "迪莫".to_string(), 0x1234),
            (2, "水灵".to_string(), 0x5678),
            (3, "火神".to_string(), 0x9ABC),
        ]);
        // 阈值须 < 5：0x1234 与 0x5678 汉明距离 = 5、与 0x9ABC = 9，阈值 10 会全部命中
        // （原用例期望 1 条但返回 3 条，2026-08-25 修正为精确匹配阈值 2）。
        let results = matcher.find_nearest(0x1234, 2);
        assert_eq!(results.len(), 1);
        assert_eq!(results[0].form_id, 1);
        assert_eq!(results[0].name, "迪莫");
        assert_eq!(results[0].distance, 0);
    }

    /// pHash 位精确性冒烟测试（对拍 Flutter/Python 参考算法，2026-08-31）。
    ///
    /// 目的：验证 Rust 的 DCT 归一化与位序约定与参考端一致。
    ///
    /// 测试数据：
    /// - 参考图：`JL_yiwofeng.webp`（真实精灵立绘）。
    /// - 数据流：与参考端 `generate_sprite_phash.py` 完全一致的管线——
    ///   PIL BICUBIC 缩放彩色原图到 32×32 → `convert('L')`（0.299/0.587/0.114）
    ///   得到 32×32 灰度（`tests/fixtures/yiwofeng_gray32.bin`，1024 字节）。
    ///   参考哈希 = `112e7bf1372fcede`，即参考端 sprite_phash.json 中该条的实际值。
    /// - Rust 侧：读取该灰度，调用 `compute_phash_from_gray(_, 32, 32)`，
    ///   只验证 DCT + 位序（缩放已由 PIL 完成，32→32 为恒等）。
    ///
    /// 容差：参考端文档约定 Python/Flutter 之间残余差异为浮点精度级，汉明距离 ≤ 2。
    /// 若 Rust 与参考哈希一致说明位序修正生效；不一致则说明 DCT/位序仍有偏差。
    #[test]
    fn test_phash_bit_exact_against_reference() {
        let fixture = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/tests/fixtures/yiwofeng_gray32.bin"
        );
        let Some(gray) = super::fixture_gate::read_bytes_or_skip(std::path::Path::new(fixture))
        else {
            return; // 缺夹具显式跳过（已打 [fixture-skip] 标记），不静默通过
        };
        assert_eq!(gray.len(), 32 * 32);

        let hash = compute_phash_from_gray(&gray, 32, 32);
        let expected: u64 = 0x112e7bf1372fcede;
        let dist = hamming_distance(hash, expected);
        assert!(
            dist <= 2,
            "Rust pHash 与参考端不一致: actual={hash:#018x}, expected={expected:#018x}, hamming={dist}"
        );
    }
}