//! 数字模板匹配器（BattleCD 位图字体 → NCC，2026-08-29）。
//!
//! 背景：游戏中伤害/CD/HP 等数字使用自绘位图字体（BattleCD.webp，512×512 纯
//! 0-9 glyph），ML Kit 描边圆胖数字识别差。本模块按「头像模板同构」思路：
//! 离线生成器（tools/digit_template_generator 逻辑，见仓库内脚本）把 glyph
//! 切分为灰度模板（统一高 48，index.json + bin 拼包），运行时对区域灰度做
//! 垂直投影切块 + 逐块 NCC 匹配 → 数字串。
//!
//! 纯函数无 IO/UI，可单测（L2-004）。

/// 数字模板（灰度，高度为打包时实际高度，通常为 [DigitMatcher::TEMPLATE_H]）。
#[derive(Debug, Clone)]
pub struct DigitTemplate {
    /// 数字字符（'0'..='9'）。
    pub label: u8,
    /// 模板宽度。
    pub w: usize,
    /// 模板高度。
    pub h: usize,
    /// 灰度像素（w × h）。
    pub gray: Vec<u8>,
}

/// 数字匹配器（模板 Vec 一次性加载，匹配纯函数）。
#[derive(Debug, Default)]
pub struct DigitMatcher {
    pub templates: Vec<DigitTemplate>,
}

impl DigitMatcher {
    /// 模板统一高度（离线生成器与 Rust 两端的常量契约）。
    pub const TEMPLATE_H: usize = 48;

    /// 加载模板包（index: {"templateSize":48,"entries":[{label,w,h,offset,length}]}）。
    pub fn load(&mut self, index_json: &str, bin_data: &[u8]) -> Result<usize, String> {
        #[derive(serde::Deserialize)]
        struct Entry {
            label: String,
            w: usize,
            h: usize,
            offset: usize,
            length: usize,
        }
        #[derive(serde::Deserialize)]
        struct Index {
            #[serde(rename = "templateSize")]
            template_size: u32,
            entries: Vec<Entry>,
        }
        let index: Index =
            serde_json::from_str(index_json).map_err(|e| format!("digit index parse: {e}"))?;
        if index.template_size as usize != Self::TEMPLATE_H {
            return Err(format!(
                "digit templateSize mismatch: {} != {}",
                index.template_size, Self::TEMPLATE_H
            ));
        }
        let mut templates = Vec::with_capacity(index.entries.len());
        for e in &index.entries {
            let end = e.offset + e.length;
            if end > bin_data.len() {
                return Err(format!(
                    "digit '{}' offset {} + len {} > bin {}",
                    e.label, e.offset, e.length, bin_data.len()
                ));
            }
            let label = e
                .label
                .bytes()
                .next()
                .ok_or_else(|| format!("empty label: {}", e.label))?;
            if !label.is_ascii_digit() {
                return Err(format!("digit label not ascii digit: {}", e.label));
            }
            if e.h != Self::TEMPLATE_H {
                return Err(format!(
                    "digit '{}' h={} != {}",
                    e.label, e.h, Self::TEMPLATE_H
                ));
            }
            templates.push(DigitTemplate {
                label: label - b'0',
                w: e.w,
                h: e.h,
                gray: bin_data[e.offset..end].to_vec(),
            });
        }
        self.templates = templates;
        Ok(self.templates.len())
    }

    /// 匹配单个数字图像块：先 trim 字形 bbox → **保比缩放**至 48 高（字形不拉伸，
    /// 2026-08-29 集成实锤：带背景整体拉伸会把 '3' 压成 '4' 形状）→ 逐模板 NCC。
    ///
    /// 返回 (label, ncc_score)；无模板/空块时返回 None。
    pub fn match_block(&self, block: &[u8], w: usize, h: usize) -> Option<(u8, f64)> {
        if self.templates.is_empty() || w == 0 || h == 0 {
            return None;
        }
        // 相对前景阈值：取块内最大亮度的 45%（自适应，绿条/深底均适用）
        let max_v = block.iter().copied().max().unwrap_or(0);
        let thr = ((max_v as f32) * 0.45) as u8;
        let (bs, be, bt, bb) = trim_bbox(block, w, h, 0, w, thr);
        let bw = be - bs;
        let bh = bb - bt;
        if bw < 2 || bh < 2 {
            return None;
        }
        let mut inner = Vec::with_capacity(bw * bh);
        for y in bt..bb {
            inner.extend_from_slice(&block[y * w + bs..y * w + be]);
        }
        // 查询块硬二值化（与模板同态：柔边消除，2026-08-29 集成实测否则同源
        // 字形 NCC 仅 0.19）
        for v in inner.iter_mut() {
            *v = if *v > thr { 255 } else { 0 };
        }
        // 尺度方向（ADR-100 收尾批 2026-10-12 与 TS 端同步）：矮块（< 48 高，能量数字
        // ~16-19px）改为把**模板下采样到块高**——上采样糊化使 NCC 临界退化、「1」误配
        // 胜出（桌面实局 232/919 帧恒 1 的根因之一）；高块维持原方向（块缩到模板高）。
        if bh <= Self::TEMPLATE_H {
            let ref_h = bh;
            let mut best: Option<(u8, f64)> = None;
            for t in &self.templates {
                let tw = ((t.w * ref_h) / t.h).max(1);
                let t2 = resize_bilinear(&t.gray, t.w, t.h, tw, ref_h);
                let score = ncc_gray(&inner, bw, bh, &t2, tw, ref_h);
                if best.map_or(true, |(_, s)| score > s) {
                    best = Some((t.label, score));
                }
            }
            return best;
        }
        let target_w = (bw * Self::TEMPLATE_H / bh).max(1).min(96);
        let resized = resize_bilinear(&inner, bw, bh, target_w, Self::TEMPLATE_H);
        let mut best: Option<(u8, f64)> = None;
        for t in &self.templates {
            // ncc_gray 自动重采样：以查询块（保比）尺寸为准
            let score = ncc_gray(
                &resized, target_w, Self::TEMPLATE_H,
                &t.gray, t.w, t.h,
            );
            if best.map_or(true, |(_, s)| score > s) {
                best = Some((t.label, score));
            }
        }
        best
    }

    /// 调试：块对各模板的分数（降序），与 [Self::match_block] 同样的
    /// trim + 保比缩放预处理。供集成测试核验形状可辨性。
    pub fn score_all(&self, block: &[u8], w: usize, h: usize) -> Vec<(u8, f64)> {
        if self.templates.is_empty() || w == 0 || h == 0 {
            return Vec::new();
        }
        let max_v = block.iter().copied().max().unwrap_or(0);
        let thr = ((max_v as f32) * 0.45) as u8;
        let (bs, be, bt, bb) = trim_bbox(block, w, h, 0, w, thr);
        let bw = be - bs;
        let bh = bb - bt;
        if bw < 2 || bh < 2 {
            return Vec::new();
        }
        let mut inner = Vec::with_capacity(bw * bh);
        for y in bt..bb {
            inner.extend_from_slice(&block[y * w + bs..y * w + be]);
        }
        for v in inner.iter_mut() {
            *v = if *v > thr { 255 } else { 0 };
        }
        let target_w = (bw * Self::TEMPLATE_H / bh).max(1).min(96);
        let resized = resize_bilinear(&inner, bw, bh, target_w, Self::TEMPLATE_H);
        let mut v: Vec<(u8, f64)> = self
            .templates
            .iter()
            .map(|t| {
                (
                    t.label,
                    ncc_gray(&resized, target_w, Self::TEMPLATE_H, &t.gray, t.w, t.h),
                )
            })
            .collect();
        v.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));
        v
    }

    /// 匹配一行数字区域：垂直投影切块 → 逐块匹配 → 数字串。
    ///
    /// 灰度（0..=255），前景 = 亮度 > [Self::DEFAULT_FG_THRESH]。
    /// 切块两段式：[Self::MIN_GAP_PX] 全空切分 + **谷切分**（描边数字间
    /// 1-2px 微间隙的窄谷，2026-08-29 真机 HP 条实锤）：
    /// 列计数 ≤ [Self::VALLEY_MAX_COUNT] 且谷宽 ≤ [Self::VALLEY_MAX_WIDTH] 列处断开；
    /// 阈值/宽度双限制避免把 '0' 空腔（宽谷）切半。
    /// 返回 (digits, scores) 平行序列；`/` `%` 等非数字块自然低分被过滤。
    pub fn match_line(&self, gray: &[u8], width: usize, height: usize) -> Vec<(u8, f64)> {
        self.match_line_threshold(gray, width, height, Self::DEFAULT_FG_THRESH, Self::MATCH_MIN_SCORE)
    }

    /// 同 [Self::match_line]，前景阈值与最低匹配分可调。
    pub fn match_line_threshold(
        &self,
        gray: &[u8],
        width: usize,
        height: usize,
        fg_thresh: u8,
        min_score: f64,
    ) -> Vec<(u8, f64)> {
        let mut out = Vec::new();
        for (bs, be, bt, bb) in self.cut_blocks(gray, width, height, fg_thresh) {
            let bw = be - bs;
            let bh = bb - bt;
            if bw == 0 || bh == 0 {
                continue;
            }
            let mut block = Vec::with_capacity(bw * bh);
            for y in bt..bb {
                block.extend_from_slice(&gray[y * width + bs..y * width + be]);
            }
            if let Some((label, score)) = self.match_block(&block, bw, bh) {
                if score >= min_score {
                    out.push((label, score));
                }
            }
        }
        out
    }

    /// 数字行块切分（公开，供调试/自学习模板提取复用）：返回块 bbox
    /// (bs, be, bt, bb)（含 2px 背景上下文）。粗切（全空列）→ 窄谷细切。
    pub fn cut_blocks(
        &self,
        gray: &[u8],
        width: usize,
        height: usize,
        fg_thresh: u8,
    ) -> Vec<(usize, usize, usize, usize)> {
        if width == 0 || height == 0 || gray.len() < width * height {
            return Vec::new();
        }
        // 区域级边框行清洗（2026-08-29 真机 HP 条实锤）：血条上下白色高光
        // 边框线横向贯穿全宽（fg ≥ 75% 宽）。先对整区域清洗（置 0），
        // 后续投影/切块/trim 全部基于清洗后数据；字形行 fc 占比 < 75% 不受影响。
        let mut clean = gray.to_vec();
        for row in clean.chunks_exact_mut(width) {
            let cnt = row.iter().filter(|&&v| v > fg_thresh).count();
            if cnt * 4 >= width * 3 {
                row.fill(0);
            }
        }
        let gray = &clean[..];
        // 列前景计数（描边数字间隙 > 0 像素，全空切分失效，需谷切分）
        let mut col_count = vec![0usize; width];
        for x in 0..width {
            let mut n = 0usize;
            for y in 0..height {
                if gray[y * width + x] > fg_thresh {
                    n += 1;
                }
            }
            col_count[x] = n;
        }
        let segments = Self::coarse_segments(&col_count, width);
        let valley_count = (height / 6).max(2);
        let mut segments = Self::refine_valleys(&col_count, segments, valley_count);
        segments.retain(|(s, e)| e > s && *e - *s >= Self::MIN_BLOCK_W);
        let mut out = Vec::with_capacity(segments.len());
        for (s, e) in segments {
            // 外扩 2px 捞回背景上下文（纯字形内芯常量 → NCC 恒 0，2026-08-29 单测实锤）
            let (bs0, be0, bt0, bb0) = trim_bbox(gray, width, height, s, e, fg_thresh);
            let bs = bs0.saturating_sub(2);
            let be = (be0 + 2).min(width);
            let bt = bt0.saturating_sub(2);
            let bb = (bb0 + 2).min(height);
            if be > bs && bb > bt {
                out.push((bs, be, bt, bb));
            }
        }
        out
    }

    /// 粗切段：全空列（count==0）为主导间隙。
    fn coarse_segments(col_count: &[usize], width: usize) -> Vec<(usize, usize)> {
        let mut segments: Vec<(usize, usize)> = Vec::new();
        let mut seg_start: Option<usize> = None;
        let mut gap = 0usize;
        for x in 0..width {
            if col_count[x] > 0 {
                if seg_start.is_none() {
                    seg_start = Some(x);
                }
                gap = 0;
            } else if let Some(s) = seg_start {
                gap += 1;
                if gap >= Self::MIN_GAP_PX {
                    segments.push((s, x - gap + 1));
                    seg_start = None;
                    gap = 0;
                }
            }
        }
        if let Some(s) = seg_start {
            segments.push((s, width));
        }
        segments
    }

    /// 细切：窄谷断开（描边数字间微间隙；'0' 空腔等宽低区 >5 列不切，完整字形保留）。
    fn refine_valleys(
        col_count: &[usize],
        segments: Vec<(usize, usize)>,
        valley_count: usize,
    ) -> Vec<(usize, usize)> {
        let mut refined: Vec<(usize, usize)> = Vec::new();
        for (s, e) in segments {
            let mut x = s;
            let mut cur_start = s;
            while x < e {
                if col_count[x] <= valley_count {
                    let vs = x;
                    while x < e && col_count[x] <= valley_count {
                        x += 1;
                    }
                    let ve = x;
                    if ve - vs <= 5 {
                        if vs > cur_start {
                            refined.push((cur_start, vs));
                        }
                        cur_start = ve;
                    }
                } else {
                    x += 1;
                }
            }
            if e > cur_start {
                refined.push((cur_start, e));
            }
        }
        refined
    }

    const DEFAULT_FG_THRESH: u8 = 96;
    /// 块间最小列间隙：真机 HP 条白描边数字间距仅 ~2-3px（2026-08-29 集成实测），
    /// 取 2 防粘连；再小则并入数字块由 NCC 判分。
    const MIN_GAP_PX: usize = 2;
    /// 最小块宽：数字 '1' 在低分辨率区域可能只有 2-3 列前景，窄块交由 NCC 阈值过滤
    ///（2026-08-29 单测实锤：MIN_BLOCK_W=6 会丢 '1'）。
    const MIN_BLOCK_W: usize = 2;
    const MATCH_MIN_SCORE: f64 = 0.30;
}

/// 块内前景 bbox（返回 (xs, xe, ys, ye)）。边框行已由 [DigitMatcher::cut_blocks]
/// 区域级清洗，此处纯 trim（any 逻辑），不再做贯穿行判断（曾误删字形顶部弧行）。
fn trim_bbox(
    gray: &[u8],
    w: usize,
    h: usize,
    xs: usize,
    xe: usize,
    thresh: u8,
) -> (usize, usize, usize, usize) {
    let mut ys = h;
    let mut ye = 0;
    for (y, row) in gray.chunks_exact(w).enumerate() {
        if row[xs..xe].iter().any(|&v| v > thresh) {
            if y < ys {
                ys = y;
            }
            ye = y + 1;
        }
    }
    if ye == 0 {
        return (xs, xe, 0, 0);
    }
    (xs, xe, ys, ye)
}

/// 双线性缩放灰度图（无第三方依赖，匹配器与 FFI 裁剪共用）。
pub fn resize_bilinear(src: &[u8], sw: usize, sh: usize, dw: usize, dh: usize) -> Vec<u8> {
    if sw == 0 || sh == 0 || dw == 0 || dh == 0 {
        return Vec::new();
    }
    let mut out = vec![0u8; dw * dh];
    for dy in 0..dh {
        let fy = (dy as f32 + 0.5) * (sh as f32 / dh as f32) - 0.5;
        let y0 = fy.floor().clamp(0.0, (sh - 1) as f32) as usize;
        let y1 = (y0 + 1).min(sh - 1);
        let wy = fy - y0 as f32;
        for dx in 0..dw {
            let fx = (dx as f32 + 0.5) * (sw as f32 / dw as f32) - 0.5;
            let x0 = fx.floor().clamp(0.0, (sw - 1) as f32) as usize;
            let x1 = (x0 + 1).min(sw - 1);
            let wx = fx - x0 as f32;
            let v00 = src[y0 * sw + x0] as f32;
            let v01 = src[y0 * sw + x1] as f32;
            let v10 = src[y1 * sw + x0] as f32;
            let v11 = src[y1 * sw + x1] as f32;
            let v = v00 * (1.0 - wx) * (1.0 - wy)
                + v01 * wx * (1.0 - wy)
                + v10 * (1.0 - wx) * wy
                + v11 * wx * wy;
            out[dy * dw + dx] = v.round().clamp(0.0, 255.0) as u8;
        }
    }
    out
}

/// 灰度 NCC（实心不透明图，允许尺寸不同：调用方负责同尺寸/或经 resize 对齐）。
pub fn ncc_gray(a: &[u8], aw: usize, ah: usize, b: &[u8], bw: usize, bh: usize) -> f64 {
    if aw != bw || ah != bh || aw * ah == 0 {
        // 尺寸不一致按 a 的尺寸重采样 b（调用方通行对齐，容错处理）
        if aw == 0 || ah == 0 {
            return 0.0;
        }
        let b2 = resize_bilinear(b, bw, bh, aw, ah);
        return ncc_gray(a, aw, ah, &b2, aw, ah);
    }
    let n = aw * ah;
    let mut ma = 0f64;
    let mut mb = 0f64;
    for i in 0..n {
        ma += a[i] as f64;
        mb += b[i] as f64;
    }
    ma /= n as f64;
    mb /= n as f64;
    let mut num = 0f64;
    let mut da = 0f64;
    let mut db = 0f64;
    for i in 0..n {
        let u = a[i] as f64 - ma;
        let v = b[i] as f64 - mb;
        num += u * v;
        da += u * u;
        db += v * v;
    }
    let den = (da * db).sqrt();
    if den <= 1e-9 {
        0.0
    } else {
        num / den
    }
}

/// 便捷函数：匹配单行灰度区域 → 数字串（如 "379"）。
pub fn match_digit_line(matcher: &DigitMatcher, gray: &[u8], w: usize, h: usize) -> String {
    matcher
        .match_line(gray, w, h)
        .iter()
        .fold(String::new(), |mut s, (d, _)| {
            s.push((b'0' + d) as char);
            s
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 合成模板集：把 10 个模板手工构造为简单像素（1x48 竖条不可行，
    /// 这里直接用真实生成器产物加载测试由 ffi 集成验证；单测验证
    /// resize/ncc 数学正确性 + match_line 的切块逻辑（用构造灰度）。
    fn synthetic_matcher() -> DigitMatcher {
        let mut m = DigitMatcher::default();
        // 手工 8x8 数字：'1' = 竖条居中，'2' = 左/上/右/中/下（简单形状）
        let shapes: [&[u8]; 2] = [
            &[
                0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                0, 0, 0, 255, 255, 255, 0, 0, 0, 0,
                0, 0, 0, 255, 255, 255, 0, 0, 0, 0,
                0, 0, 0, 255, 255, 255, 0, 0, 0, 0,
                0, 0, 0, 255, 255, 255, 0, 0, 0, 0,
                0, 0, 0, 255, 255, 255, 0, 0, 0, 0,
                0, 0, 0, 255, 255, 255, 0, 0, 0, 0,
                0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            ],
            &[
                0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
                0, 255, 255, 255, 255, 255, 255, 0, 0, 0,
                0, 0, 0, 0, 0, 0, 255, 0, 0, 0,
                0, 0, 0, 0, 0, 255, 0, 0, 0, 0,
                0, 0, 0, 0, 255, 0, 0, 0, 0, 0,
                0, 0, 0, 255, 0, 0, 0, 0, 0, 0,
                0, 255, 255, 255, 255, 255, 255, 0, 0, 0,
                0, 0, 0, 0, 0, 0, 0, 0, 0, 0,
            ],
        ];
        for (i, s) in shapes.iter().enumerate() {
            m.templates.push(DigitTemplate {
                label: i as u8,
                w: 10,
                h: 8,
                gray: s.to_vec(),
            });
        }
        m
    }

    #[test]
    fn test_match_line_12() {
        let m = synthetic_matcher();
        // 构造 30x16 灰度：'1' 块（10 宽）+ 4 列间隔 + '2' 块（10 宽）
        let mut gray = vec![0u8; 30 * 16];
        let t1 = m.templates[0].gray.clone();
        let t2 = m.templates[1].gray.clone();
        for y in 0..8 {
            let dst = (y + 4) * 30 + 2;
            gray[dst..dst + 10].copy_from_slice(&t1[y * 10..y * 10 + 10]);
        }
        for y in 0..8 {
            let dst = (y + 4) * 30 + 16;
            gray[dst..dst + 10].copy_from_slice(&t2[y * 10..y * 10 + 10]);
        }
        // 序列逻辑：合成小模板与真实模板形状差异大，NCC 未必过生产阈值——
        // 精度交由集成测试（真实 BattleCD 模板 + 真机截图 raw fixture）验证，
        // 单测以宽松阈值验证「切块 → 排序 → 输出」链路。
        let out = m.match_line_threshold(&gray, 30, 16, 96, 0.0);
        let digits: Vec<u8> = out.iter().map(|(d, _)| *d).collect();
        // synthetic 模板 label=0('1' 形状)、label=1('2' 形状) → 期望序列 [0,1]
        assert_eq!(digits, vec![0, 1], "expect digits 0,1 got {:?}", digits);
    }

    #[test]
    fn test_resize_bilinear_identity_and_half() {
        let src = vec![10u8; 4 * 8];
        let half = resize_bilinear(&src, 4, 8, 2, 4);
        assert_eq!(half, vec![10u8; 2 * 4]);
        let identity = resize_bilinear(&src, 4, 8, 4, 8);
        assert_eq!(identity.len(), 32);
        // 双线性输出值应接近输入均值
        let up = resize_bilinear(&src, 4, 8, 8, 16);
        assert!(up.iter().all(|&v| (v as i32 - 10).abs() <= 1));
    }

    #[test]
    fn test_ncc_self_and_orthogonal() {
        // 非平凡灰图（棋盘格）：自比对 NCC = 1
        let a: Vec<u8> = (0..16).map(|i| if i % 2 == 0 { 255u8 } else { 0u8 }).collect();
        let b = a.clone();
        assert!((ncc_gray(&a, 4, 4, &b, 4, 4) - 1.0).abs() < 1e-6);
        // 常量图（无纹理）NCC 无定义 → 返回 0（不 panic 即可）
        let c = vec![100u8; 4 * 4];
        assert!((ncc_gray(&c, 4, 4, &c, 4, 4) - 1.0).abs() > 0.05);
    }
}
