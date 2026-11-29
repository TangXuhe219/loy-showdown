/// 头像混合匹配器。
///
/// 两级级联匹配：pHash 粗筛 → NCC 细排。
/// 移植自 Flutter `avatar_hybrid_matcher.dart`。
///
/// 实际实现效果：
/// - 粗筛：pHash 汉明距离排序，取 Top-K
/// - 细排：多窗口 NCC（5 种窗口尺寸 [20,26,32,38,44]，步长 2）
/// - 多尺度变体：3 种中心裁剪比例 [1.0, 0.85, 0.70]
/// - 左右镜像：查询图同时匹配原图和水平翻转
/// - 同源模板阈值 0.90，head_big 兜底阈值 0.50

use std::borrow::Cow;

use crate::image_recognition::phash_matcher::{
    compute_phash_from_gray, hamming_distance,
};
use crate::image_recognition::color_fingerprint::rgb_to_hsv;

/// 头像模板（灰度数据 + pHash）。
#[derive(Debug, Clone)]
pub struct AvatarTemplate {
    /// 精灵名称。
    pub pet_name: String,
    /// 形态（'' = 默认形态）。
    pub form: String,
    /// 预计算的 64 位 pHash。
    pub phash: u64,
    /// 48x48 灰度像素数据（2304 字节）。
    pub gray_data: Vec<u8>,
}

/// 头像匹配候选。
#[derive(Debug, Clone)]
pub struct AvatarCandidate {
    /// 精灵名称。
    pub pet_name: String,
    /// 形态。
    pub form: String,
    /// NCC 相似度。
    pub score: f64,
    /// 是否来自同源模板库。
    pub from_same_source: bool,
}

/// 头像匹配结果。
#[derive(Debug, Clone)]
pub struct AvatarMatchResult {
    /// 匹配到的精灵名称。
    pub pet_name: String,
    /// 形态。
    pub form: String,
    /// NCC 置信度。
    pub confidence: f64,
    /// 是否来自同源模板。
    pub from_same_source: bool,
    /// 是否成功（同源且 NCC >= 0.90 为 true）。
    pub success: bool,
    /// 候选列表（供调试/保存模板时参考）。
    pub top_candidates: Vec<AvatarCandidate>,
}

/// Query 侧需剔除的矩形（随机精灵问号角标在头像区域内的本地坐标）。
///
/// 坐标以头像区域左上角为原点（像素），闭区间 [x0..=x1] × [y0..=y1]。
/// 由识别管线根据「问号角标区域屏幕坐标 ∩ 头像区域屏幕坐标」几何交叠换算而来，
/// 用于把黑底白问号像素从头像 query 中剔除（ADR-033 随机队列、用户硬规定：
/// 随机精灵仅名称可信，形态仍需依赖头像识别，故问号不能污染形态匹配）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct QueryExclusionRect {
    /// 起始 X（像素，含）。
    pub x0: u32,
    /// 起始 Y（像素，含）。
    pub y0: u32,
    /// 结束 X（像素，含）。
    pub x1: u32,
    /// 结束 Y（像素，含）。
    pub y1: u32,
}

/// 随机精灵问号角标判定的黑底占比阈值（黑色像素 / 区域总像素）。
///
/// 依据实测（2670×1200 首发确认界面）：随机精灵角标（黑底白问号）black% ≈ 58~64，
/// 而非随机精灵角标区域 black% ≈ 0.1。取 0.25 作为黑底主导阈值。
const QUESTION_MARK_BLACK_RATIO: f64 = 0.25;
/// 随机精灵问号角标判定的白问号占比阈值（白色像素 / 区域总像素）。
///
/// 实测随机角标 white% ≈ 8.9~11.5；右侧无随机精灵时 white% ≈ 0。
/// 取 0.03 以在「黑底但无白问号」（非随机）与真实问号之间留有裕量。
const QUESTION_MARK_WHITE_RATIO: f64 = 0.03;
/// 黑色像素亮度判定阈值（灰度 < 该值视为黑色底）。
const QUESTION_MARK_BLACK_LUM: f64 = 45.0;
/// 白色像素亮度判定阈值（灰度 > 该值视为白色问号）。
const QUESTION_MARK_WHITE_LUM: f64 = 200.0;

/// 随机精灵问号角标判定统计（供检测 + 真机日志调参）。
#[derive(Debug, Clone, Copy)]
pub struct QuestionMarkStats {
    /// 黑色像素占比（0..1）。
    pub black_ratio: f64,
    /// 白色像素占比（0..1）。
    pub white_ratio: f64,
    /// 是否判定为「黑底白问号」。
    pub is_question_mark: bool,
}

/// 检测区域是否为随机精灵「黑底白问号」角标，并返回黑/白占比供日志调参。
///
/// 判定依据：黑底占比显著（≥ [QUESTION_MARK_BLACK_RATIO]）且白问号可见
/// （≥ [QUESTION_MARK_WHITE_RATIO]）。用于决定该头像槽是否为随机精灵，
/// 以及触发的问号剔除与「名称真实可信」逻辑（仅随机槽启用）。
pub fn detect_question_mark(rgba: &[u8], width: u32, height: u32) -> QuestionMarkStats {
    if width == 0 || height == 0 {
        return QuestionMarkStats { black_ratio: 0.0, white_ratio: 0.0, is_question_mark: false };
    }
    let n = (width * height) as usize;
    let mut black = 0usize;
    let mut white = 0usize;
    for px in rgba.chunks_exact(4).take(n) {
        let lum = 0.299 * f64::from(px[0]) + 0.587 * f64::from(px[1]) + 0.114 * f64::from(px[2]);
        if lum < QUESTION_MARK_BLACK_LUM {
            black += 1;
        } else if lum > QUESTION_MARK_WHITE_LUM {
            white += 1;
        }
    }
    let black_ratio = black as f64 / n as f64;
    let white_ratio = white as f64 / n as f64;
    QuestionMarkStats {
        black_ratio,
        white_ratio,
        is_question_mark: black_ratio >= QUESTION_MARK_BLACK_RATIO
            && white_ratio >= QUESTION_MARK_WHITE_RATIO,
    }
}

/// 把 query 区域内 [excl] 矩形像素填充为区域平均色（剔除问号角标）。
///
/// 背景：随机精灵头像左上角的黑底白问号会污染 ① 颜色指纹（黑+白击穿 12-bin 色相直方图）
/// ② 显著性定位（黑底高对比被当作前景，导致内容 bbox 偏移到问号）
/// ③ 灰度网格（问号像素进入与模板对齐的 48×48 内容）。
/// 单一剔除操作同时修复三处，且不破坏 `match_avatar_masked` 的既有算法不变式。
pub fn erase_excluded_region(
    rgba: &[u8],
    width: u32,
    height: u32,
    excl: &QueryExclusionRect,
) -> Vec<u8> {
    let area = (width * height) as usize;
    if area == 0 {
        return Vec::new();
    }
    // 用整段区域平均色作为填充背景（黑底白问号剔除后与周围背景渐进融合）。
    let mut sr = 0.0_f64;
    let mut sg = 0.0_f64;
    let mut sb = 0.0_f64;
    for px in rgba.chunks_exact(4).take(area) {
        sr += f64::from(px[0]);
        sg += f64::from(px[1]);
        sb += f64::from(px[2]);
    }
    let mr = (sr / area as f64).round().clamp(0.0, 255.0) as u8;
    let mg = (sg / area as f64).round().clamp(0.0, 255.0) as u8;
    let mb = (sb / area as f64).round().clamp(0.0, 255.0) as u8;

    let mut out = rgba.to_vec();
    let x0 = excl.x0.min(width);
    let y0 = excl.y0.min(height);
    // x1/y1 为含端点，闭区间 → 结束下标 = x1 + 1。
    let x1 = (excl.x1 + 1).min(width);
    let y1 = (excl.y1 + 1).min(height);
    if x1 <= x0 || y1 <= y0 {
        return out; // 无交叠，无需剔除。
    }
    for y in y0..y1 {
        for x in x0..x1 {
            let di = ((y * width + x) as usize) * 4;
            out[di] = mr;
            out[di + 1] = mg;
            out[di + 2] = mb;
            out[di + 3] = 255;
        }
    }
    out
}

/// 同源模板 NCC 命中阈值。
const SAME_SOURCE_NCC_THRESHOLD: f64 = 0.90;
/// head_big 兜底最低返回阈值。
const HEAD_BIG_GUESS_THRESHOLD: f64 = 0.50;
/// 粗筛保留数（同源 pHash 粗筛 / 掩码块降采样粗筛共用）。
const SAME_SOURCE_TOP_K: usize = 40;
/// head_big pHash 粗筛保留数。
const HEAD_BIG_TOP_K: usize = 12;
/// 多尺度中心裁剪变体。
const QUERY_CROP_VARIANTS: [f64; 3] = [1.0, 0.85, 0.70];
/// NCC 窗口尺寸列表。
const NCC_WINDOW_SIZES: [u32; 5] = [20, 26, 32, 38, 44];
/// NCC 滑动步长。
const NCC_STRIDE: u32 = 2;
/// 模板尺寸（48x48）。
const TEMPLATE_SIZE: u32 = 48;
/// 基础变体数（variants 前 2 项 = 原图 + 镜像；性能级联第一轮只用这 2 个，
/// 未达阈值才补跑剩余裁剪变体，命中场景节省约 3 倍细排量）。
const BASE_VARIANT_COUNT: usize = 2;

/// 掩码 NCC 命中阈值（§1.2 目标：head_big 兜底从 0.50「猜」提升至 ≥0.85 可信命中）。
///
/// Phase 4 用基线数据收敛（ADR §3.3：建议同源 0.90 / 兜底 0.50 起步），
/// [PENDING] 属 Phase 4 调参项（L2-014）。
const MASKED_NCC_THRESHOLD: f64 = 0.85;

/// 窗口掩码有效样本量下限（占窗口面积比例）。
///
/// 根因修复（2026-09-12）：`window_score` 原只判 `sum_m > 1e-9`（即「窗口内有掩码像素」），
/// 但窗口内掩码像素仅 2 个时，归一化互相关在数学上恒为 ±1（两点必共线），`max(0,·)` 后恒为 1.0。
/// 由于 `masked_multi_window_ncc` 对 5 档窗口取最大值，win=20 的退化窗口必然压倒其余正常窗口的真实分数，
/// 产生「伪完美命中」——实测 query=#67 卡瓦重/沙地 vs template=#1022 飞飞钥：
/// 整幅 48×48 真实掩码 NCC = -0.073，但 win=20 窗口（仅 2 个掩码像素）得 1.0000；
/// 以 #67 扫全库：==1.0 达 7~8 条、≥0.85 达 41 条，命中阈值完全失效，Top-1 落到随机同分模板，
/// 即 pet 级系统性误配的统一根因。
///
/// 取 0.50 的依据（`tools/recognition_eval/_tmp_guard_risk.py` / `_tmp_ncc_guard_eval.py` 实测）：
/// - 全部 1053 条模板自匹配仍恒为 1.0（同源时 a≡b，任意窗口均合法满分），守卫不误伤同源；
/// - 伪 1.0 由 7~8 条塌缩至 1 条（残留为模板库内同名同图冗余，属数据层问题）；
/// - 各模板 Top-1 由「随机同分模板」恢复为「自身或像素等同孪生条目」。
/// [PENDING] 属 Phase 4 调参项（L2-014）。
const MIN_WINDOW_MASK_FRAC: f64 = 0.50;

/// 掩码模板内容留边（与 generate_masked_templates.py 的 DEFAULT_MARGIN 对齐）。
///
/// 模板侧约定：内容 bbox 等比缩放居中到 48×48 内区 [margin, 48-margin)（内容最长边 ≤40×40）。
/// query 侧必须用相同约定打包，才能在【同网格前提】下与模板逐像素对齐（ADR §2.2.2 第③步）；
/// 否则内容贴上网格边缘而模板居中，q/t 网格错位会破坏 O(1) 掩码 NCC 的正确性。
const MASKED_CONTENT_MARGIN: u32 = 4;

/// 粗筛块边长（48×48 → 24×24 块网格）。
///
/// 取 2 是为「与精排同族且失真最小」：块网格越细越接近精排 `masked_multi_window_ncc` 的排名，
/// 粗筛漏掉正确模板的风险越低（实测 1053 模板全量粗筛扫描 ~5ms，仍比精排全量 ~25ms 快约 5 倍）。
const COARSE_BLOCK: u32 = 2;

// ─── TEMP-DIAG：右池对齐假设对照实验开关（用完即删）───────────
//
// 背景：冷启动（无白名单）右池 38 槽判错，正确模板中位排名 455/1053、分差中位 0.2731，
// 怀疑根因 = query 侧显著性 bbox（游戏截图 HSV 分割）与模板侧 alpha 内容框【跨源不对齐】，
// 导致 query 内容被裁到与模板内容不同的尺度/位置，精排分数被系统性压低。
//
// 对照实验：A（默认，saliency 对齐）vs B（AVATAR_ALIGN_MODE=full，全区域对齐），
// 同一 query 跑两轮，比较正确模板的真实排名/分数差异，判定对齐假设成立与否。
// AVATAR_TOP_K 用于临时放宽粗筛保留数（避免截断混淆实验变量）。

/// 对照实验 B 开关：AVATAR_ALIGN_MODE=full → query 侧跳过显著性裁剪，全区域对齐。
fn align_mode_full() -> bool {
    static FLAG: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *FLAG.get_or_init(|| {
        std::env::var("AVATAR_ALIGN_MODE")
            .map(|v| v.eq_ignore_ascii_case("full"))
            .unwrap_or(false)
    })
}

/// 粗筛保留数运行时覆盖：AVATAR_TOP_K=<n>；未设置则用常量 SAME_SOURCE_TOP_K。
fn effective_top_k() -> usize {
    static K: std::sync::OnceLock<usize> = std::sync::OnceLock::new();
    *K.get_or_init(|| {
        std::env::var("AVATAR_TOP_K")
            .ok()
            .and_then(|v| v.parse::<usize>().ok())
            .filter(|&v| v > 0)
            .unwrap_or(SAME_SOURCE_TOP_K)
    })
}

/// 对齐探针开关：AVATAR_ALIGN_DIAG=1 → 每个 query 输出显著性 bbox 尺寸/区域占比。
fn align_diag_enabled() -> bool {
    static FLAG: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *FLAG.get_or_init(|| std::env::var("AVATAR_ALIGN_DIAG").is_ok())
}

// TEMP-DIAG(2026-09-12)：query 侧表示量化（右池根因下一刀）。
// 背景：隔离实验已确证右池「全面垫底」= 池规模 + query 侧跨源表示 双因叠加——
// 左池池规模 9→1053 后正确 pet 排名中位 1.0→23.5（池规模为主因之一）；
// 但池规模对齐后右池中位 430 仍是左池 23.5 的约 18 倍（query 侧表示确证有缺陷）。
// 本探针在**原始区域尺度**上量化 query 侧表示，判定差距来源是：
//   ① 尺度不符（头像在区域内占比过小 → 归一化后与模板内容尺度不一致）
//   ② 渲染差异（亮度/对比度被压低）
//   ③ 信息损失（细节量/边缘密度过低）
// 用法：AVATAR_QUERY_DIAG=1 且同时 AVATAR_MATCH_DIAG=1（`[query_diag]` 紧跟 `[slot_diag]`，按序配对归因侧别）。

/// query 侧表示量化探针开关。
fn query_diag_enabled() -> bool {
    static FLAG: std::sync::OnceLock<bool> = std::sync::OnceLock::new();
    *FLAG.get_or_init(|| std::env::var("AVATAR_QUERY_DIAG").is_ok())
}

// ─── NCC 计算 ─────────────────────────────────────────────

/// 计算两个等长灰度数组的 NCC（归一化互相关）。
///
/// 公式：NCC = Σ(a-μa)(b-μb) / sqrt(Σ(a-μa)² * Σ(b-μb)²)
fn ncc(a: &[u8], b: &[u8]) -> f64 {
    let n = a.len();
    if n == 0 {
        return 0.0;
    }

    let mean_a = a.iter().map(|&v| v as f64).sum::<f64>() / n as f64;
    let mean_b = b.iter().map(|&v| v as f64).sum::<f64>() / n as f64;

    let mut cov = 0.0_f64;
    let mut var_a = 0.0_f64;
    let mut var_b = 0.0_f64;

    for i in 0..n {
        let da = a[i] as f64 - mean_a;
        let db = b[i] as f64 - mean_b;
        cov += da * db;
        var_a += da * da;
        var_b += db * db;
    }

    if var_a == 0.0 || var_b == 0.0 {
        return 0.0;
    }
    cov / (var_a.sqrt() * var_b.sqrt())
}

/// 积分图（一维存储的 (size+1)² 二维前缀和，1-based padding）。
///
/// 用于 O(1) 查询任意矩形窗口的和，是多窗口 NCC 提速的核心数据结构：
/// 性能优化（2026-08-27）：原实现每个窗口位置都拷贝两份窗口数据并做三遍
/// f64 扫描（约 34 万像素操作/次调用）；积分图版本把每个窗口降为 5 次
/// O(1) 查表（Σa / Σb / Σa² / Σb² / Σab），整机提速 50~100 倍。
struct SummedAreaTable {
    size: u32,
    /// 长度 (size+1)²，data[y*(size+1)+x] = Σ img[0..y, 0..x]
    data: Vec<f64>,
}

impl SummedAreaTable {
    /// O(1) 查询起点 (x,y)、边长 win 的窗口和。
    ///
    /// 行 stride 必须与构建侧一致 = `size + 1`（1-based padding：构建时
    /// `row = (y+1)*(size+1)`、写入 `[row + x + 1]`，data 长度为 (size+1)²）。
    /// 修复（2026-09-11）：原实现误用 `self.size` 作 stride，导致窗口和逐行
    /// 错位（可正可负）→ 非同一图像对的 NCC 越界（实测最大 72.85，理论上界 1）；
    /// 同一图像对因 a≡b 代数抵消仍恒为 1.0，故旧测试（142 全过）漏网。
    #[inline]
    fn window_sum(&self, x: u32, y: u32, win: u32) -> f64 {
        let s = self.size as usize + 1;
        let d = &self.data;
        let x0 = x as usize;
        let y0 = y as usize;
        let x1 = x0 + win as usize;
        let y1 = y0 + win as usize;
        d[y1 * s + x1] + d[y0 * s + x0] - d[y1 * s + x0] - d[y0 * s + x1]
    }
}

/// 多窗口 NCC（积分图加速版）：在两图同一坐标处滑动 5 种尺寸窗口，取最大 NCC。
///
/// query/template 均为 48x48 灰度。q/t 同位置对齐（非搜索式滑窗），
/// 因此 query 与 template 的各阶矩都可预计算成积分图，任意窗口 O(1) 得分。
fn multi_window_ncc(
    query: &[u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize],
    template: &[u8],
) -> f64 {
    // 五张积分图一次构建（Sa / Sb / Saa / Sbb / Sab），窗口得分全部 O(1) 查表
    let integral = PairIntegral::build(query, template, TEMPLATE_SIZE);

    let mut best_score = -1.0_f64;
    for &win_size in &NCC_WINDOW_SIZES {
        let max_pos = TEMPLATE_SIZE - win_size;
        let mut y = 0u32;
        while y <= max_pos {
            let mut x = 0u32;
            while x <= max_pos {
                // O(1) 取五项矩 → NCC（E[XY]-E[X]E[Y] 展开形式）
                let n = (win_size * win_size) as f64;
                let sum_a = integral.sum_a.window_sum(x, y, win_size);
                let sum_b = integral.sum_b.window_sum(x, y, win_size);
                let sum_aa = integral.sum_aa.window_sum(x, y, win_size);
                let sum_bb = integral.sum_bb.window_sum(x, y, win_size);
                let sum_ab = integral.sum_ab.window_sum(x, y, win_size);
                let mean_a = sum_a / n;
                let mean_b = sum_b / n;
                let cov = sum_ab / n - mean_a * mean_b;
                let var_a = sum_aa / n - mean_a * mean_a;
                let var_b = sum_bb / n - mean_b * mean_b;
                if var_a <= 1e-9 || var_b <= 1e-9 {
                    x += NCC_STRIDE;
                    continue;
                }
                let score = cov / ((var_a * var_b).sqrt());
                if score > best_score {
                    best_score = score;
                }
                x += NCC_STRIDE;
            }
            y += NCC_STRIDE;
        }
    }

    best_score.max(0.0)
}

/// 粗筛：块平均降采样掩码 NCC（48×48 → 24×24 块网格）。
///
/// 背景（2026-09-12 根因修复）：原粗筛用 12-bin 色相直方图余弦（`color_fingerprint`），
/// **不含任何空间信息**——同种精灵不同形态色相近乎并列，实测卡瓦重 4 例
/// `top1_cos=1.0000 / cutoff40_cos=0.9979`（第 1 名与第 40 名仅差 0.0021），
/// 期望模板颜色排名 48 / 151 / 183 / 168（共 1053 条），**全部被 Top-40 截断**：
/// 精排根本没机会给正确模板算分 → 最高分落到无关精灵（0.60~0.77 < 阈值）→ 降级同源路径 → 空候选。
///
/// 本函数把掩码内像素按 `COARSE_BLOCK`×`COARSE_BLOCK` 块取均值再算 NCC，
/// 即精排 `masked_multi_window_ncc` 的降采样近似：**同 48×48 网格、同掩码口径、
/// 同「背景免疫」语义**，但只用 1/4 像素量。
/// 实测（4 例卡瓦重真实 ROI）：期望模板排名 1~3（远在 Top-40 内），
/// Top-40 精排 Top-5 与「全量 1053 精排 Top-5」完全一致。
///
/// 返回 0.0 表示无区分度（有效块不足 / 任一侧块均值方差 ≈ 0），与 `ncc()` 语义一致。
fn coarse_masked_ncc(
    query_gray: &[u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize],
    template_gray: &[u8],
    mask: &[u8],
) -> f64 {
    debug_assert_eq!(template_gray.len(), (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize);
    debug_assert_eq!(mask.len(), (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize);

    let blocks = TEMPLATE_SIZE / COARSE_BLOCK;
    let mut sum_q = 0.0_f64;
    let mut sum_t = 0.0_f64;
    let mut cnt = 0_u64;

    // 第一遍：逐块取掩码内灰度均值，顺带累积块均值总和。
    let mut means_q: Vec<f64> = Vec::with_capacity((blocks * blocks) as usize);
    let mut means_t: Vec<f64> = Vec::with_capacity((blocks * blocks) as usize);
    for by in 0..blocks {
        for bx in 0..blocks {
            let mut sq = 0.0_f64;
            let mut st = 0.0_f64;
            let mut c = 0.0_f64;
            for y in (by * COARSE_BLOCK)..((by + 1) * COARSE_BLOCK) {
                for x in (bx * COARSE_BLOCK)..((bx + 1) * COARSE_BLOCK) {
                    let idx = (y * TEMPLATE_SIZE + x) as usize;
                    if mask[idx] > 0 {
                        sq += f64::from(query_gray[idx]);
                        st += f64::from(template_gray[idx]);
                        c += 1.0;
                    }
                }
            }
            if c > 0.0 {
                means_q.push(sq / c);
                means_t.push(st / c);
                sum_q += sq / c;
                sum_t += st / c;
                cnt += 1;
            }
        }
    }

    // 有效块下限：块太少（如掩码坍塌到 1~2 块）时 NCC 会退化为恒定 ±1，判无区分度。
    if cnt < 8 {
        return 0.0;
    }
    let mu_q = sum_q / cnt as f64;
    let mu_t = sum_t / cnt as f64;

    let (mut cov, mut var_q, mut var_t) = (0.0_f64, 0.0_f64, 0.0_f64);
    for i in 0..means_q.len() {
        let dq = means_q[i] - mu_q;
        let dt = means_t[i] - mu_t;
        cov += dq * dt;
        var_q += dq * dq;
        var_t += dt * dt;
    }
    if var_q <= 1e-9 || var_t <= 1e-9 {
        return 0.0;
    }
    (cov / (var_q * var_t).sqrt()).max(0.0)
}

/// 一对 48x48 灰度图的五张积分图集合（构建一次，O(1) 查询任意窗口矩）。
struct PairIntegral {
    sum_a: SummedAreaTable,
    sum_b: SummedAreaTable,
    sum_aa: SummedAreaTable,
    sum_bb: SummedAreaTable,
    sum_ab: SummedAreaTable,
}

impl PairIntegral {
    fn build(query: &[u8], template: &[u8], size: u32) -> Self {
        let n = (size + 1) as usize;
        let len = n * n;
        let mut sum_a = vec![0.0_f64; len];
        let mut sum_b = vec![0.0_f64; len];
        let mut sum_aa = vec![0.0_f64; len];
        let mut sum_bb = vec![0.0_f64; len];
        let mut sum_ab = vec![0.0_f64; len];

        for y in 0..size as usize {
            let row = (y + 1) * n;
            let prev = y * n;
            let src = y * size as usize;
            let mut run_a = 0.0_f64;
            let mut run_b = 0.0_f64;
            let mut run_aa = 0.0_f64;
            let mut run_bb = 0.0_f64;
            let mut run_ab = 0.0_f64;
            for x in 0..size as usize {
                let va = query[src + x] as f64;
                let vb = template[src + x] as f64;
                run_a += va;
                run_b += vb;
                run_aa += va * va;
                run_bb += vb * vb;
                run_ab += va * vb;
                sum_a[row + x + 1] = sum_a[prev + x + 1] + run_a;
                sum_b[row + x + 1] = sum_b[prev + x + 1] + run_b;
                sum_aa[row + x + 1] = sum_aa[prev + x + 1] + run_aa;
                sum_bb[row + x + 1] = sum_bb[prev + x + 1] + run_bb;
                sum_ab[row + x + 1] = sum_ab[prev + x + 1] + run_ab;
            }
        }

        Self {
            sum_a: SummedAreaTable { size, data: sum_a },
            sum_b: SummedAreaTable { size, data: sum_b },
            sum_aa: SummedAreaTable { size, data: sum_aa },
            sum_bb: SummedAreaTable { size, data: sum_bb },
            sum_ab: SummedAreaTable { size, data: sum_ab },
        }
    }
}

/// 水平翻转 48x48 灰度图。
fn flip_horizontal(gray: &[u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize]) -> [u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize] {
    let mut flipped = [0u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize];
    for y in 0..TEMPLATE_SIZE {
        for x in 0..TEMPLATE_SIZE {
            flipped[(y * TEMPLATE_SIZE + (TEMPLATE_SIZE - 1 - x)) as usize] =
                gray[(y * TEMPLATE_SIZE + x) as usize];
        }
    }
    flipped
}

/// 中心裁剪灰度图。
fn center_crop(gray: &[u8], src_w: u32, src_h: u32, ratio: f64) -> Vec<u8> {
    let cw = (src_w as f64 * ratio) as u32;
    let ch = (src_h as f64 * ratio) as u32;
    let x0 = (src_w - cw) / 2;
    let y0 = (src_h - ch) / 2;

    let mut cropped = Vec::with_capacity((cw * ch) as usize);
    for y in y0..(y0 + ch) {
        for x in x0..(x0 + cw) {
            cropped.push(gray[(y * src_w + x) as usize]);
        }
    }
    cropped
}

/// 将灰度区域缩放为 48×48 查询图（双线性）。
///
/// v1 / v2 路径共用同一缩放逻辑（L2-011 禁止复制粘贴）。`src_w` / `src_h` 为 0 时
/// 返回全零，避免 `src_w - 1` 下溢。
fn gray_region_resize_48(
    region_gray: &[u8],
    src_w: u32,
    src_h: u32,
) -> [u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize] {
    if src_w == 0 || src_h == 0 {
        return [0u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize];
    }
    let mut result = [0u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize];
    let x_ratio = src_w as f64 / TEMPLATE_SIZE as f64;
    let y_ratio = src_h as f64 / TEMPLATE_SIZE as f64;

    for dy in 0..TEMPLATE_SIZE {
        for dx in 0..TEMPLATE_SIZE {
            let sx = dx as f64 * x_ratio;
            let sy = dy as f64 * y_ratio;

            let x0 = sx.floor() as u32;
            let y0 = sy.floor() as u32;
            let x1 = (x0 + 1).min(src_w - 1);
            let y1 = (y0 + 1).min(src_h - 1);

            let x_frac = sx - x0 as f64;
            let y_frac = sy - y0 as f64;

            let v00 = region_gray[(y0 * src_w + x0) as usize] as f64;
            let v10 = region_gray[(y0 * src_w + x1) as usize] as f64;
            let v01 = region_gray[(y1 * src_w + x0) as usize] as f64;
            let v11 = region_gray[(y1 * src_w + x1) as usize] as f64;

            let v = v00 * (1.0 - x_frac) * (1.0 - y_frac)
                + v10 * x_frac * (1.0 - y_frac)
                + v01 * (1.0 - x_frac) * y_frac
                + v11 * x_frac * y_frac;

            result[(dy * TEMPLATE_SIZE + dx) as usize] = v.round() as u8;
        }
    }

    result
}

/// 从整屏截图裁剪头像区域并缩放为 48×48 灰度查询图（v1 路径）。
pub fn crop_avatar_to_gray_48(
    rgba: &[u8],
    screenshot_w: u32,
    _screenshot_h: u32,
    region_x: u32,
    region_y: u32,
    region_w: u32,
    region_h: u32,
) -> [u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize] {
    // 提取区域灰度（越界填 0）
    let mut region_gray = Vec::with_capacity((region_w * region_h) as usize);
    for y in region_y..(region_y + region_h) {
        for x in region_x..(region_x + region_w) {
            let idx = ((y * screenshot_w + x) * 4) as usize;
            if idx + 3 >= rgba.len() {
                region_gray.push(0);
                continue;
            }
            let r = rgba[idx] as f64;
            let g = rgba[idx + 1] as f64;
            let b = rgba[idx + 2] as f64;
            let gray = (0.299 * r + 0.587 * g + 0.114 * b).round() as u8;
            region_gray.push(gray);
        }
    }

    gray_region_resize_48(&region_gray, region_w, region_h)
}

/// 将已裁剪的 RGBA 子图缩放为 48×48 灰度查询图（v2 路径）。
///
/// 输入是已按区域裁好的 RGBA8888 子图（Android 端按
/// [`crate::image_recognition::ocr_roi::crop_roi`] 同一裁剪语义产出），
/// Rust 无需再持有整屏 RGBA。与 [`crop_avatar_to_gray_48`] 共用同一双线性缩放
/// （L2-011 禁止复制粘贴）。
pub fn region_rgba_to_gray_48(
    rgba_region: &[u8],
    region_w: u32,
    region_h: u32,
) -> [u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize] {
    if region_w == 0 || region_h == 0 {
        return [0u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize];
    }
    let mut region_gray = Vec::with_capacity((region_w * region_h) as usize);
    for px in rgba_region.chunks_exact(4) {
        let r = px[0] as f64;
        let g = px[1] as f64;
        let b = px[2] as f64;
        let gray = (0.299 * r + 0.587 * g + 0.114 * b).round() as u8;
        region_gray.push(gray);
    }

    gray_region_resize_48(&region_gray, region_w, region_h)
}

// ─── 匹配入口 ─────────────────────────────────────────────

/// 执行头像混合匹配。
///
/// query_gray_48: 48x48 灰度查询图（已缩放到标准尺寸）。
/// query_phash: 查询图的预计算 pHash（可传 0 让函数内部计算）。
/// same_source_templates: 同源模板列表。
/// head_big_templates: head_big 兜底模板列表。
pub fn match_avatar(
    query_gray_48: &[u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize],
    query_phash: u64,
    same_source_templates: &[AvatarTemplate],
    head_big_templates: &[AvatarTemplate],
) -> AvatarMatchResult {
    // 计算查询图 pHash（如果未预计算）
    let phash = if query_phash == 0 {
        compute_phash_from_gray(query_gray_48, TEMPLATE_SIZE, TEMPLATE_SIZE)
    } else {
        query_phash
    };

    // 生成查询图变体
    let variants = generate_query_variants(query_gray_48);

    // ── Stage 1: 同源模板匹配 ──
    let same_source_result = match_against_templates(
        &variants,
        phash,
        same_source_templates,
        effective_top_k(),
        SAME_SOURCE_NCC_THRESHOLD,
        true,
    );

    if same_source_result.success {
        return same_source_result;
    }

    // ── Stage 2: head_big 兜底 ──
    let head_big_result = match_against_templates(
        &variants,
        phash,
        head_big_templates,
        HEAD_BIG_TOP_K,
        HEAD_BIG_GUESS_THRESHOLD,
        false,
    );

    if head_big_result.success || !head_big_result.top_candidates.is_empty() {
        return head_big_result;
    }

    // ── head_big 无任何候选 → 回退 Stage1 候选（2026-09-12 修复）──
    // 原实现在此处直接返回空 `top_candidates`，把 Stage1 已算出的非空候选整批丢弃，
    // 导致下游（首发识别 / OCR 校验）连「低置信候选」都拿不到，无从降级或提示。
    // 返回 Stage1 结果时 `success` 仍为 false（置信语义不变，仅补齐候选列表）。
    if !same_source_result.top_candidates.is_empty() {
        return same_source_result;
    }

    // ── 全失败 ──
    AvatarMatchResult {
        pet_name: String::new(),
        form: String::new(),
        confidence: 0.0,
        from_same_source: false,
        success: false,
        top_candidates: vec![],
    }
}

/// 生成查询图的多尺度变体 + 水平翻转。
struct QueryVariants {
    /// 6 个变体：3 尺度 × 2 方向（原图 + 翻转）
    items: Vec<[u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize]>,
}

fn generate_query_variants(
    query: &[u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize],
) -> QueryVariants {
    let mut items = Vec::with_capacity(6);

    for &ratio in &QUERY_CROP_VARIANTS {
        if (ratio - 1.0).abs() < 1e-6 {
            // 原尺寸
            items.push(*query);
            items.push(flip_horizontal(query));
        } else {
            // 中心裁剪后缩放到 48x48
            let cropped = center_crop(query, TEMPLATE_SIZE, TEMPLATE_SIZE, ratio);
            let cropped_w = (TEMPLATE_SIZE as f64 * ratio) as u32;
            let cropped_h = cropped_w;

            // 缩放到 48x48
            let mut resized = [0u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize];
            let x_ratio = cropped_w as f64 / TEMPLATE_SIZE as f64;
            let y_ratio = cropped_h as f64 / TEMPLATE_SIZE as f64;

            for dy in 0..TEMPLATE_SIZE {
                for dx in 0..TEMPLATE_SIZE {
                    let sx = dx as f64 * x_ratio;
                    let sy = dy as f64 * y_ratio;

                    let x0 = sx.floor() as u32;
                    let y0 = sy.floor() as u32;
                    let x1 = (x0 + 1).min(cropped_w - 1);
                    let y1 = (y0 + 1).min(cropped_h - 1);

                    let x_frac = sx - x0 as f64;
                    let y_frac = sy - y0 as f64;

                    let v00 = cropped[(y0 * cropped_w + x0) as usize] as f64;
                    let v10 = cropped[(y0 * cropped_w + x1) as usize] as f64;
                    let v01 = cropped[(y1 * cropped_w + x0) as usize] as f64;
                    let v11 = cropped[(y1 * cropped_w + x1) as usize] as f64;

                    let v = v00 * (1.0 - x_frac) * (1.0 - y_frac)
                        + v10 * x_frac * (1.0 - y_frac)
                        + v01 * (1.0 - x_frac) * y_frac
                        + v11 * x_frac * y_frac;

                    resized[(dy * TEMPLATE_SIZE + dx) as usize] = v.round() as u8;
                }
            }

            items.push(resized);
            items.push(flip_horizontal(&resized));
        }
    }

    QueryVariants { items }
}

/// 对一组模板执行 pHash 粗筛 + NCC 细排。
fn match_against_templates(
    variants: &QueryVariants,
    query_phash: u64,
    templates: &[AvatarTemplate],
    top_k: usize,
    threshold: f64,
    from_same_source: bool,
) -> AvatarMatchResult {
    if templates.is_empty() {
        return AvatarMatchResult {
            pet_name: String::new(),
            form: String::new(),
            confidence: 0.0,
            from_same_source,
            success: false,
            top_candidates: vec![],
        };
    }

    // pHash 粗筛：按汉明距离排序取 Top-K
    let mut candidates: Vec<(usize, u32)> = templates
        .iter()
        .enumerate()
        .map(|(i, t)| (i, hamming_distance(query_phash, t.phash)))
        .collect();
    candidates.sort_by_key(|&(_, dist)| dist);
    candidates.truncate(top_k);

    // 性能级联（2026-08-27）：
    // 第一轮只跑 BASE_VARIANT_COUNT 个基础变体（原图 + 镜像），逐候选计算；
    // 任一候选 NCC ≥ threshold 即短路返回（Top-K 已按 pHash 距离升序，
    // 命中即足够可信，无需找全局最高分）——命中场景平均砍掉 80%+ 细排量。
    let mut scored: Vec<(f64, usize)> = candidates
        .iter()
        .map(|&(idx, _)| {
            let template = &templates[idx];
            let mut best_score = -1.0_f64;
            for variant in variants.items.iter().take(BASE_VARIANT_COUNT) {
                let score = multi_window_ncc(variant, &template.gray_data);
                if score > best_score {
                    best_score = score;
                }
            }
            (best_score, idx)
        })
        .collect();

    if scored
        .iter()
        .any(|&(score, _)| score >= threshold)
    {
        return finalize_match(scored, templates, threshold, from_same_source);
    }

    // 第二轮（仅未达标时）：为每个候选补齐剩余裁剪/镜像变体的分数后合并重排
    for entry in scored.iter_mut() {
        let template = &templates[entry.1];
        let mut best_score = entry.0;
        for variant in variants.items.iter().skip(BASE_VARIANT_COUNT) {
            let score = multi_window_ncc(variant, &template.gray_data);
            if score > best_score {
                best_score = score;
            }
        }
        entry.0 = best_score;
    }

    finalize_match(scored, templates, threshold, from_same_source)
}

/// 按分数降序整理匹配结果：达标取 success，未达标也返回候选供调用方参考。
fn finalize_match(
    mut scored: Vec<(f64, usize)>,
    templates: &[AvatarTemplate],
    threshold: f64,
    from_same_source: bool,
) -> AvatarMatchResult {
    // 按 NCC 分数降序排列
    scored.sort_by(|(a, _), (b, _)| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));

    // 构建候选列表
    let top_candidates: Vec<AvatarCandidate> = scored
        .iter()
        .take(5)
        .map(|&(score, idx)| {
            let t = &templates[idx];
            AvatarCandidate {
                pet_name: t.pet_name.clone(),
                form: t.form.clone(),
                score,
                from_same_source,
            }
        })
        .collect();

    // 检查是否命中阈值
    if let Some(&(best_score, best_idx)) = scored.first() {
        if best_score >= threshold {
            let best_template = &templates[best_idx];
            return AvatarMatchResult {
                pet_name: best_template.pet_name.clone(),
                form: best_template.form.clone(),
                confidence: best_score,
                from_same_source,
                success: from_same_source, // 同源且达阈值才 success=true
                top_candidates,
            };
        }
    }

    // 未达阈值，但返回候选列表供调用方参考
    AvatarMatchResult {
        pet_name: scored.first().map(|(_, idx)| templates[*idx].pet_name.clone()).unwrap_or_default(),
        form: scored.first().map(|(_, idx)| templates[*idx].form.clone()).unwrap_or_default(),
        confidence: scored.first().map(|(s, _)| *s).unwrap_or(0.0),
        from_same_source,
        success: false,
        top_candidates,
    }
}

// ─── 掩码匹配路径（ADR-033 Phase 2）──────────────────────────

/// 掩码 NCC 命中阈值（已在上方定义）。
///
/// 掩码模板：48×48 灰度 + 48×48 掩码（0/255）。背景像素（掩码=0）不参与 NCC，
/// 从而实现对背景/框架色的免疫（ADR §1.2「背景免疫」目标）。
#[derive(Debug, Clone)]
pub struct MaskedAvatarTemplate {
    /// 精灵名称。
    pub pet_name: String,
    /// 形态（'' = 默认形态）。
    pub form: String,
    /// 预计算的 64 位 pHash。
    pub phash: u64,
    /// 48x48 灰度像素数据（2304 字节）。
    pub gray_data: Vec<u8>,
    /// 48x48 掩码（2304 字节，0/255：255=内容参与计算，0=背景忽略）。
    pub mask_data: Vec<u8>,
    /// 12-bin 色相直方图颜色指纹（来自索引 colorFingerprint，用于粗筛）。
    pub color_fingerprint: [f64; 12],
}

/// 分场景掩码匹配参数（ADR §2.2.3）。
///
/// 一套资源模板 + 参数化适配，避免为每场景复制资产。本版（Phase 2）提供默认值；
/// 各场景具体取值由 Phase 4 按 recog_verify 基线收敛（L2-014 [PENDING]）。
#[derive(Debug, Clone, Copy)]
pub struct MaskedSceneParams {
    /// 中心裁剪比例（默认 1.0 = 不额外裁剪，依赖显著性粗定位）。
    pub crop_ratio: f64,
    /// 是否做水平翻转（默认 false）。
    pub flip: bool,
    /// 显著性分割的饱和度阈值（HSV S，[0,1]）。
    pub saliency_threshold: f64,
    /// 空间搜索半径（本版不使用空间偏移搜索，[PENDING] Phase 4 预留）。
    pub search_radius: u32,
}

impl Default for MaskedSceneParams {
    fn default() -> Self {
        Self {
            crop_ratio: 1.0,
            flip: false,
            saliency_threshold: 0.28,
            search_radius: 0,
        }
    }
}

/// 掩码 NCC 的 6 张积分图集合（ADR §2.2.2 第③步「同网格」O(1) 窗口查询）。
///
/// 数学（ADR §2.2.2 R5，滑窗版）：
/// ```text
/// NCC_masked = [Σ(ab·m)/Σm − μa'·μb'] / sqrt([Σ(a²·m)/Σm − μa'²]·[Σ(b²·m)/Σm − μb'²])
/// μa' = Σ(a·m)/Σm，μb' = Σ(b·m)/Σm
/// ```
/// 其中 a=query、b=template、m=掩码（0/1）。滑窗（同网格前提下 q/t 同位置移动、m 固定）时
/// 每个窗口需要 Σm / Σ(a·m) / Σ(a²·m) / Σ(b·m) / Σ(b²·m) / Σ(ab·m) 六项矩，
/// 故构建 6 张积分图，任意窗口 O(1) 矩形查询。
///
/// 实现说明：本版每次调用为 (query, template) 对重建全部 6 张积分图（6×2304 f64），
/// 单候选仍远低于 ≤1ms 预算（ADR §四）。Phase 4 优化项 [PENDING]（L2-014）：
/// 模板侧（m / b·m / b²·m）三张随模板离线预计算、query 侧（a·m / a²·m）按查询复用，
/// 减少逐候选重建量（对应 ADR「3 图 + 模板侧标量」的分工）。
struct MaskedIntegral {
    size: u32,
    sum_m: SummedAreaTable,
    sum_am: SummedAreaTable,
    sum_aam: SummedAreaTable,
    sum_bm: SummedAreaTable,
    sum_bbm: SummedAreaTable,
    sum_abm: SummedAreaTable,
}

impl MaskedIntegral {
    /// 为 (query, template, mask) 三元组构建 6 张积分图。
    ///
    /// 同网格前提断言：q/t/m 均须为 48×48 网格（ADR §2.2.2「同网格前提」）。
    fn build(
        query: &[u8],
        template_gray: &[u8],
        mask: &[u8],
        size: u32,
    ) -> Self {
        debug_assert_eq!(query.len(), (size * size) as usize);
        debug_assert_eq!(template_gray.len(), (size * size) as usize);
        debug_assert_eq!(mask.len(), (size * size) as usize);

        let n = (size + 1) as usize;
        let len = n * n;
        let mut sum_m = vec![0.0_f64; len];
        let mut sum_am = vec![0.0_f64; len];
        let mut sum_aam = vec![0.0_f64; len];
        let mut sum_bm = vec![0.0_f64; len];
        let mut sum_bbm = vec![0.0_f64; len];
        let mut sum_abm = vec![0.0_f64; len];

        for y in 0..size as usize {
            let row = (y + 1) * n;
            let prev = y * n;
            let src = y * size as usize;
            let mut run_m = 0.0_f64;
            let mut run_am = 0.0_f64;
            let mut run_aam = 0.0_f64;
            let mut run_bm = 0.0_f64;
            let mut run_bbm = 0.0_f64;
            let mut run_abm = 0.0_f64;
            for x in 0..size as usize {
                // 掩码 0/255 → 0/1；掩码像素（=0）对六项矩贡献为 0。
                let mi = f64::from(mask[src + x]) / 255.0;
                let a = f64::from(query[src + x]);
                let b = f64::from(template_gray[src + x]);
                run_m += mi;
                run_am += a * mi;
                run_aam += a * a * mi;
                run_bm += b * mi;
                run_bbm += b * b * mi;
                run_abm += a * b * mi;
                sum_m[row + x + 1] = sum_m[prev + x + 1] + run_m;
                sum_am[row + x + 1] = sum_am[prev + x + 1] + run_am;
                sum_aam[row + x + 1] = sum_aam[prev + x + 1] + run_aam;
                sum_bm[row + x + 1] = sum_bm[prev + x + 1] + run_bm;
                sum_bbm[row + x + 1] = sum_bbm[prev + x + 1] + run_bbm;
                sum_abm[row + x + 1] = sum_abm[prev + x + 1] + run_abm;
            }
        }

        Self {
            size,
            sum_m: SummedAreaTable { size, data: sum_m },
            sum_am: SummedAreaTable { size, data: sum_am },
            sum_aam: SummedAreaTable { size, data: sum_aam },
            sum_bm: SummedAreaTable { size, data: sum_bm },
            sum_bbm: SummedAreaTable { size, data: sum_bbm },
            sum_abm: SummedAreaTable { size, data: sum_abm },
        }
    }

    /// O(1) 查询起点 (x,y)、边长 [win] 的窗口掩码 NCC。
    ///
    /// 返回 0.0 表示「该窗口无区分度」（不计入多窗口取最大值），触发条件：
    /// ① 窗口内有效掩码像素数低于 `MIN_WINDOW_MASK_FRAC × 窗口面积`（样本量不足，NCC 会退化为恒定 ±1）；
    /// ② 窗口内掩码像素近常量（query 或 template 侧方差 ≈ 0）。
    #[inline]
    fn window_score(&self, x: u32, y: u32, win: u32) -> f64 {
        let sum_m = self.sum_m.window_sum(x, y, win);
        // 有效掩码样本量下限：窗口内掩码像素过少（如仅 2 个）时，NCC 数学上恒为 ±1，
        // max(0,·) 后恒为 1.0 → 伪完美命中；低于下限直接判无区分度（详见 MIN_WINDOW_MASK_FRAC 注释）。
        let win_area = f64::from(win) * f64::from(win);
        if sum_m < MIN_WINDOW_MASK_FRAC * win_area {
            return 0.0;
        }
        let sum_am = self.sum_am.window_sum(x, y, win);
        let sum_aam = self.sum_aam.window_sum(x, y, win);
        let sum_bm = self.sum_bm.window_sum(x, y, win);
        let sum_bbm = self.sum_bbm.window_sum(x, y, win);
        let sum_abm = self.sum_abm.window_sum(x, y, win);

        let mu_a = sum_am / sum_m;
        let mu_b = sum_bm / sum_m;
        let cov = sum_abm / sum_m - mu_a * mu_b;
        let var_a = sum_aam / sum_m - mu_a * mu_a;
        let var_b = sum_bbm / sum_m - mu_b * mu_b;

        // 方差为 0（窗口内掩码像素近常量）→ 无区分度，返回 0（对齐 ncc() 语义）。
        if var_a <= 1e-9 || var_b <= 1e-9 {
            return 0.0;
        }
        (cov / (var_a * var_b).sqrt()).max(0.0)
    }
}

/// 多窗口掩码 NCC（同网格前提 · 积分图加速版）。
///
/// query/template 均为 48×48 灰度、mask 为 48×48 二值（0/255）。q/t 同位置对齐
/// （同网格，禁止空间偏移搜索），在 48×48 网格内滑 5 档窗口 [20,26,32,38,44]（stride 2），
/// 每窗口 O(1) 取六项矩算掩码 NCC，取全网格最高分。
///
/// 注意：每档窗口先经 `window_score` 的样本量守卫（`MIN_WINDOW_MASK_FRAC`），
/// 掩码像素不足的退化窗口返回 0、不参与取最大值——否则小窗口（win=20 仅 2 个掩码像素）
/// 会以数学必然的 ±1 伪满分压倒真实分数（根因修复见 MIN_WINDOW_MASK_FRAC 注释）。
#[inline]
fn masked_multi_window_ncc(
    query_gray: &[u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize],
    template_gray: &[u8],
    mask: &[u8],
) -> f64 {
    // 同网格前提断言：q/t/m 均须为 48×48 网格。
    debug_assert_eq!(template_gray.len(), (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize);
    debug_assert_eq!(mask.len(), (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize);

    let integral = MaskedIntegral::build(query_gray, template_gray, mask, TEMPLATE_SIZE);
    let mut best_score = -1.0_f64;
    for &win_size in &NCC_WINDOW_SIZES {
        let max_pos = TEMPLATE_SIZE - win_size;
        let mut y = 0u32;
        while y <= max_pos {
            let mut x = 0u32;
            while x <= max_pos {
                let score = integral.window_score(x, y, win_size);
                if score > best_score {
                    best_score = score;
                }
                x += NCC_STRIDE;
            }
            y += NCC_STRIDE;
        }
    }
    best_score.max(0.0)
}

/// 从 RGBA 区域提取灰度图。
fn extract_region_gray(rgba: &[u8], width: u32, height: u32) -> Vec<u8> {
    let mut out = Vec::with_capacity((width * height) as usize);
    for px in rgba.chunks_exact(4).take((width * height) as usize) {
        let r = f64::from(px[0]);
        let g = f64::from(px[1]);
        let b = f64::from(px[2]);
        out.push((0.299 * r + 0.587 * g + 0.114 * b).round() as u8);
    }
    out
}

/// 双线性缩放灰度区域到目标尺寸。
fn resize_bilinear_gray(src: &[u8], src_w: u32, src_h: u32, dst_w: u32, dst_h: u32) -> Vec<u8> {
    let mut dst = vec![0u8; (dst_w * dst_h) as usize];
    if src_w == 0 || src_h == 0 || dst_w == 0 || dst_h == 0 {
        return dst;
    }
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
            let x_frac = sx - f64::from(x0);
            let y_frac = sy - f64::from(y0);

            let v00 = f64::from(src[(y0 * src_w + x0) as usize]);
            let v10 = f64::from(src[(y0 * src_w + x1) as usize]);
            let v01 = f64::from(src[(y1 * src_w + x0) as usize]);
            let v11 = f64::from(src[(y1 * src_w + x1) as usize]);
            let v = v00 * (1.0 - x_frac) * (1.0 - y_frac)
                + v10 * x_frac * (1.0 - y_frac)
                + v01 * (1.0 - x_frac) * y_frac
                + v11 * x_frac * y_frac;
            dst[(dy * dst_w + dx) as usize] = v.round() as u8;
        }
    }
    dst
}

/// 将内容等比缩放居中打包到 48×48 网格（内区留边 margin，与模板生成约定一致）。
///
/// 对齐 generate_masked_templates.py::build_template：
/// inner = TEMPLATE_SIZE - 2*margin；内容最长边 ≤ inner；等比缩放后居中粘贴到 48×48 画布。
/// 确保 query 与模板侧【同网格】对齐（ADR §2.2.2 第③步前提）。
fn content_to_48(packed: &[u8], src_w: u32, src_h: u32) -> [u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize] {
    let mut result = [0u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize];
    if src_w == 0 || src_h == 0 {
        return result;
    }
    let inner = TEMPLATE_SIZE - 2 * MASKED_CONTENT_MARGIN;
    let scale = (inner as f64 / src_w as f64).min(inner as f64 / src_h as f64);
    let dw = ((src_w as f64 * scale).round().max(1.0)) as u32;
    let dh = ((src_h as f64 * scale).round().max(1.0)) as u32;
    let resized = resize_bilinear_gray(packed, src_w, src_h, dw, dh);
    let ox = (TEMPLATE_SIZE - dw) / 2;
    let oy = (TEMPLATE_SIZE - dh) / 2;
    for y in 0..dh {
        for x in 0..dw {
            result[((oy + y) * TEMPLATE_SIZE + (ox + x)) as usize] = resized[(y * dw + x) as usize];
        }
    }
    result
}

/// 显著性内容包围盒。
struct ContentBBox {
    x0: u32,
    y0: u32,
    x1: u32,
    y1: u32,
}

/// 显著性粗定位：在 query 区域内找头像内容框（ADR §2.2.2 第 ② 步）。
///
/// 算法：HSV 饱和度阈值分割前景（彩色内容），叠加亮度方差兜底（灰度内容），
/// 再取最大连通块（4 连通 BFS）的 bounding box。
///
/// 兜底（B1）：前景占比过低（<1% 或空）→ 返回 None，调用方退化为全区域对齐匹配。
fn saliency_bbox(rgba: &[u8], width: u32, height: u32, threshold: f64) -> Option<ContentBBox> {
    if width == 0 || height == 0 {
        return None;
    }
    let area = (width * height) as usize;
    let mut fg = vec![false; area];
    let mut sum_lum = 0.0_f64;
    for px in rgba.chunks_exact(4).take(area) {
        let r = f64::from(px[0]);
        let g = f64::from(px[1]);
        let b = f64::from(px[2]);
        let lum = 0.299 * r + 0.587 * g + 0.114 * b;
        sum_lum += lum;
    }
    let mean_lum = sum_lum / area as f64;

    // 亮度方差（用于灰度内容兜底）。
    let mut var_lum = 0.0_f64;
    for px in rgba.chunks_exact(4).take(area) {
        let r = f64::from(px[0]);
        let g = f64::from(px[1]);
        let b = f64::from(px[2]);
        let lum = 0.299 * r + 0.587 * g + 0.114 * b;
        let d = lum - mean_lum;
        var_lum += d * d;
    }
    var_lum /= area as f64;
    let std_lum = var_lum.sqrt();

    // 亮度方差兜底阈值：内容与背景亮度差异需超过 0.5 个标准差才判前景；
    // 亮度近乎均匀（std<1.0）视为纯背景 → 走 B1。
    let variance_margin = 0.5 * std_lum;

    for (i, px) in rgba.chunks_exact(4).take(area).enumerate() {
        let r = px[0];
        let g = px[1];
        let b = px[2];
        let (_, s, _) = rgb_to_hsv(r, g, b);
        let lum = 0.299 * f64::from(r) + 0.587 * f64::from(g) + 0.114 * f64::from(b);
        // 前景 = 饱和度足够（彩色内容）或亮度偏离均值（灰度/对比内容）。
        let is_fg = s >= threshold || (std_lum >= 1.0 && (lum - mean_lum).abs() > variance_margin);
        fg[i] = is_fg;
    }

    // 最大连通块（4 连通 BFS）。
    let area_f = area as f64;
    let min_area = (area_f * 0.01).max(1.0) as usize;
    let mut visited = vec![false; area];
    let mut best_area = 0usize;
    let mut best_box: Option<ContentBBox> = None;

    for start in 0..area {
        if !fg[start] || visited[start] {
            continue;
        }
        // BFS
        let mut queue = std::collections::VecDeque::new();
        queue.push_back(start);
        visited[start] = true;
        let mut count = 0usize;
        let mut x0 = width - 1;
        let mut y0 = height - 1;
        let mut x1 = 0u32;
        let mut y1 = 0u32;
        while let Some(pos) = queue.pop_front() {
            // 先 2D 访问相邻，再回填该点（borrow 安全：所有读写都在一次 dispatch 内）
            count += 1;
            let px = pos as u32;
            let cx = px % width;
            let cy = px / width;
            if cx < x0 { x0 = cx; }
            if cx > x1 { x1 = cx; }
            if cy < y0 { y0 = cy; }
            if cy > y1 { y1 = cy; }
            let mut push = |np: usize| {
                if fg[np] && !visited[np] {
                    visited[np] = true;
                    queue.push_back(np);
                }
            };
            if cx > 0 { push(pos - 1); }
            if cx + 1 < width { push(pos + 1); }
            if cy > 0 { push(pos - width as usize); }
            if cy + 1 < height { push(pos + width as usize); }
        }
        if count > best_area && count >= min_area {
            best_area = count;
            best_box = Some(ContentBBox { x0, y0, x1, y1 });
        }
    }

    best_box
}

/// TEMP-DIAG(2026-09-12): query 侧表示量化探针（AVATAR_QUERY_DIAG=1）。
///
/// 全部指标在**原始区域尺度**上计算，避免 48×48 缩放把差异抹平：
///   - rw/rh      区域像素尺寸（区域尺度是否左右不一致）
///   - mode       对齐路径（saliency / full / saliency-miss）
///   - bbox       实际送入 content_to_48 的内容尺寸
///   - cover      bbox 面积 / 区域面积
///   - bg         区域 2px 边框灰度均值（背景估计）
///   - ink_frac   |g-bg|>16 像素占比（真实头像像素覆盖率）
///   - ink_fill   ink 像素包围盒面积 / 区域面积（头像「占满」程度，1.0=贴满区域）
///   - gmean/gstd 区域灰度均值 / 标准差（对比度）
///   - edge       平均梯度幅值/255（细节量，判定是否模糊/信息损失）
///   - scale/dw/dh  内容缩放到 48 网格的缩放比与落地尺寸
///   - a_*          对齐后 48×48 网格表示（content_to_48 输出）：判定分叉是否发生在缩放阶段
fn emit_query_diag(
    region_gray: &[u8],
    w: u32,
    h: u32,
    mode: &str,
    bw: u32,
    bh: u32,
    aligned48: &[u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize],
) {
    if w == 0 || h == 0 || region_gray.len() < (w * h) as usize {
        return;
    }
    let area = (w * h) as f64;

    // 2px 边框背景估计（头像内容通常不贴边）。
    let mut bs = 0.0_f64;
    let mut bn = 0usize;
    for y in 0..h {
        for x in 0..w {
            if x < 2 || y < 2 || x + 2 >= w || y + 2 >= h {
                bs += f64::from(region_gray[(y * w + x) as usize]);
                bn += 1;
            }
        }
    }
    let bg = if bn > 0 { bs / bn as f64 } else { 0.0 };

    let mut sum = 0.0_f64;
    let mut sum2 = 0.0_f64;
    let mut ink_n = 0usize;
    let (mut ix0, mut iy0, mut ix1, mut iy1) = (w, h, 0u32, 0u32);
    for y in 0..h {
        for x in 0..w {
            let g = f64::from(region_gray[(y * w + x) as usize]);
            sum += g;
            sum2 += g * g;
            if (g - bg).abs() > 16.0 {
                ink_n += 1;
                if x < ix0 { ix0 = x; }
                if x > ix1 { ix1 = x; }
                if y < iy0 { iy0 = y; }
                if y > iy1 { iy1 = y; }
            }
        }
    }
    let mean = sum / area;
    let std = (sum2 / area - mean * mean).max(0.0).sqrt();

    // 平均梯度幅值（沿 x/y 的一阶差分），归一化到 0..1。
    let mut grad = 0.0_f64;
    let mut gn = 0usize;
    for y in 1..h {
        for x in 1..w {
            let c = f64::from(region_gray[(y * w + x) as usize]);
            let l = f64::from(region_gray[(y * w + x - 1) as usize]);
            let u = f64::from(region_gray[((y - 1) * w + x) as usize]);
            grad += (c - l).abs() + (c - u).abs();
            gn += 1;
        }
    }
    let edge = if gn > 0 { grad / (2.0 * gn as f64) / 255.0 } else { 0.0 };

    let ink_frac = ink_n as f64 / area;
    let ink_fill = if ink_n > 0 {
        ((ix1 - ix0 + 1) as f64 * (iy1 - iy0 + 1) as f64) / area
    } else {
        0.0
    };

    let inner = (TEMPLATE_SIZE - 2 * MASKED_CONTENT_MARGIN) as f64;
    let scale = (inner / bw.max(1) as f64).min(inner / bh.max(1) as f64);
    let dw = (bw as f64 * scale).round().max(1.0) as u32;
    let dh = (bh as f64 * scale).round().max(1.0) as u32;

    // —— 对齐后 48×48 网格表示的指标（与上面同定义，但作用于 content_to_48 输出）——
    // 背景估计取内容区外的留边环（MASKED_CONTENT_MARGIN 圈），内容区 = 中间 inner×inner。
    let ts = TEMPLATE_SIZE as usize;
    let margin = MASKED_CONTENT_MARGIN as usize;
    let mut abs_ = 0.0_f64;
    let mut abn = 0usize;
    for y in 0..ts {
        for x in 0..ts {
            if x < margin || y < margin || x + margin >= ts || y + margin >= ts {
                abs_ += f64::from(aligned48[y * ts + x]);
                abn += 1;
            }
        }
    }
    let a_bg = if abn > 0 { abs_ / abn as f64 } else { 0.0 };

    let a_area = (inner * inner).max(1.0);
    let mut asum = 0.0_f64;
    let mut asum2 = 0.0_f64;
    let mut a_ink_n = 0usize;
    let (mut ax0, mut ay0, mut ax1, mut ay1) = (ts, ts, 0usize, 0usize);
    for y in margin..(ts - margin) {
        for x in margin..(ts - margin) {
            let g = f64::from(aligned48[y * ts + x]);
            asum += g;
            asum2 += g * g;
            if (g - a_bg).abs() > 16.0 {
                a_ink_n += 1;
                if x < ax0 { ax0 = x; }
                if x > ax1 { ax1 = x; }
                if y < ay0 { ay0 = y; }
                if y > ay1 { ay1 = y; }
            }
        }
    }
    let a_mean = asum / a_area;
    let a_std = (asum2 / a_area - a_mean * a_mean).max(0.0).sqrt();

    // 对齐后平均梯度幅值（仅内容区内，沿 x/y 一阶差分），归一化到 0..1。
    let mut agrad = 0.0_f64;
    let mut agn = 0usize;
    for y in (margin + 1)..(ts - margin) {
        for x in (margin + 1)..(ts - margin) {
            let c = f64::from(aligned48[y * ts + x]);
            let l = f64::from(aligned48[y * ts + x - 1]);
            let u = f64::from(aligned48[(y - 1) * ts + x]);
            agrad += (c - l).abs() + (c - u).abs();
            agn += 1;
        }
    }
    let a_edge = if agn > 0 { agrad / (2.0 * agn as f64) / 255.0 } else { 0.0 };

    let a_ink_frac = a_ink_n as f64 / a_area;
    let a_ink_fill = if a_ink_n > 0 {
        ((ax1 - ax0 + 1) as f64 * (ay1 - ay0 + 1) as f64) / a_area
    } else {
        0.0
    };

    // 对齐后内容 bbox 相对 48 网格中心的偏移（按内容区边长 inner 归一化，0.000=居中）
    // 与 bbox 边长。用于区分「位置/尺度偏差（可几何校正）」与「外观差异（跨源，几何校正无效）」。
    let (a_cw, a_ch) = if a_ink_n > 0 {
        ((ax1 - ax0 + 1) as u32, (ay1 - ay0 + 1) as u32)
    } else {
        (0u32, 0u32)
    };
    let (a_offx, a_offy) = if a_ink_n > 0 {
        let gcenter = (ts - 1) as f64 / 2.0;
        (
            ((ax0 + ax1) as f64 / 2.0 - gcenter) / inner,
            ((ay0 + ay1) as f64 / 2.0 - gcenter) / inner,
        )
    } else {
        (0.0, 0.0)
    };

    eprintln!(
        "[query_diag] rw={} rh={} mode={} bbox={}x{} cover={:.3} bg={:.1} ink_frac={:.3} \
         ink_fill={:.3} gmean={:.1} gstd={:.1} edge={:.4} scale={:.3} dw={} dh={} \
         a_bg={:.1} a_ink_frac={:.3} a_ink_fill={:.3} a_gmean={:.1} a_gstd={:.1} a_edge={:.4} \
         a_offx={:.3} a_offy={:.3} a_cw={} a_ch={}",
        w, h, mode, bw, bh,
        (bw as f64 * bh as f64) / area,
        bg, ink_frac, ink_fill, mean, std, edge, scale, dw, dh,
        a_bg, a_ink_frac, a_ink_fill, a_mean, a_std, a_edge,
        a_offx, a_offy, a_cw, a_ch
    );
}

/// 用显著性 bbox 裁剪并把 query 对齐到 48×48 网格（与模板同网格约定）；
/// 分割失败（None）→ 全区域作为内容对齐（B1 兜底）。
fn query_gray_48_aligned(rgba: &[u8], width: u32, height: u32,
                         scene_params: &MaskedSceneParams) -> [u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize] {
    let region_gray = extract_region_gray(rgba, width, height);

    // TEMP-DIAG（对照实验 B）：AVATAR_ALIGN_MODE=full 时跳过显著性裁剪，整区域对齐。
    let mut mode = if align_mode_full() { "full" } else { "saliency-miss" };
    let mut used_bw = width;
    let mut used_bh = height;
    let mut aligned: Option<[u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize]> = None;

    if !align_mode_full() {
        // ① 显著性粗定位 → 内容 bbox。
        if let Some(bbox) = saliency_bbox(rgba, width, height, scene_params.saliency_threshold) {
            let bw = bbox.x1 - bbox.x0 + 1;
            let bh = bbox.y1 - bbox.y0 + 1;
            if bw >= 2 && bh >= 2 {
                // TEMP-DIAG：对齐 bbox 探针（AVATAR_ALIGN_DIAG=1）。
                if align_diag_enabled() {
                    let cover = (bw as f64 * bh as f64) / (width as f64 * height as f64);
                    eprintln!(
                        "[align_diag] mode=saliency region={}x{} bbox={}x{} cover={:.3}",
                        width, height, bw, bh, cover
                    );
                }
                // ② 裁剪到内容 bbox，再按「内区留边居中」打包 48×48（与模板生成约定一致）。
                let mut packed = Vec::with_capacity((bw * bh) as usize);
                for y in bbox.y0..=bbox.y1 {
                    for x in bbox.x0..=bbox.x1 {
                        packed.push(region_gray[(y * width + x) as usize]);
                    }
                }
                let mut gray = content_to_48(&packed, bw, bh);
                if scene_params.flip {
                    gray = flip_horizontal(&gray);
                }
                mode = "saliency";
                used_bw = bw;
                used_bh = bh;
                aligned = Some(gray);
            }
        }
    }

    if aligned.is_none() && align_diag_enabled() {
        eprintln!(
            "[align_diag] mode={} region={}x{} bbox=none cover=1.000",
            mode, width, height
        );
    }

    // B1：分割失败 → 全区域作为内容打包（保持同网格留边约定）。
    let gray = aligned.unwrap_or_else(|| content_to_48(&region_gray, width, height));

    // TEMP-DIAG: query 侧表示量化（AVATAR_QUERY_DIAG=1）。
    if query_diag_enabled() {
        emit_query_diag(&region_gray, width, height, mode, used_bw, used_bh, &gray);
    }

    gray
}

/// 掩码匹配降级到同源路径（B4）。
fn degrade_to_same_source(
    query_gray_48: &[u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize],
    same_source_templates: &[AvatarTemplate],
    head_big_templates: &[AvatarTemplate],
) -> AvatarMatchResult {
    let phash = compute_phash_from_gray(query_gray_48, TEMPLATE_SIZE, TEMPLATE_SIZE);
    match_avatar(query_gray_48, phash, same_source_templates, head_big_templates)
}

/// 掩码头像匹配入口（ADR §2.2.2）。
///
/// [query_rgba_region] 头像区域裁剪后的 RGBA8888 像素。
/// [region_w]/[region_h] 区域尺寸。
/// [masked_templates] 掩码模板列表（资源模板）。
/// [same_source_templates]/[head_big_templates] 降级路径（B4）使用的模板。
///
/// 流程：
/// ① 显著性粗定位 → query 对齐到 48×48 网格（含 flip）
/// ② 粗筛：块平均降采样掩码 NCC（`coarse_masked_ncc`，Top-K=40）
/// ③ 同网格局部掩码 NCC 精排（query 与模板 48×48 对齐）
/// ④ 最高分 ≥ 阈值 → 可信命中；否则降级同源模板路径（B4）
///
/// 2026-09-12 根因修复：粗筛原为 12-bin 色相直方图余弦（无空间信息，同类精灵近乎并列，
/// 正确模板被 Top-40 截断），现改为与精排同族的块降采样掩码 NCC。
pub fn match_avatar_masked(
    query_rgba_region: &[u8],
    region_w: u32,
    region_h: u32,
    masked_templates: &[MaskedAvatarTemplate],
    same_source_templates: &[AvatarTemplate],
    head_big_templates: &[AvatarTemplate],
    scene_params: &MaskedSceneParams,
    query_exclusion: Option<QueryExclusionRect>,
) -> AvatarMatchResult {
    // query 侧问号剔除：随机精灵头像左上角黑底白问号需先剔除，再走显著性/粗筛/NCC，
    // 否则问号污染 ① 显著性内容定位 ② 块粗筛 ③ 灰度网格对齐。
    // 无剔除（常规精灵）时零拷贝（Cow::Borrowed），保证性能红线（L1-015 热路径）。
    let query_rgba: Cow<[u8]> = match query_exclusion {
        Some(excl) => Cow::Owned(erase_excluded_region(query_rgba_region, region_w, region_h, &excl)),
        None => Cow::Borrowed(query_rgba_region),
    };
    let rgba = query_rgba.as_ref();

    // 掩码模板为空 → 直接降级同源路径（B4）。
    if masked_templates.is_empty() {
        let query_gray_48 = query_gray_48_aligned(rgba, region_w, region_h, scene_params);
        return degrade_to_same_source(&query_gray_48, same_source_templates, head_big_templates);
    }

    // ② 显著性粗定位 → query 对齐到 48×48 网格（含 flip）。
    //    粗筛须与精排同网格，故先对齐、再粗筛。
    let query_gray_48 = query_gray_48_aligned(rgba, region_w, region_h, scene_params);

    // ① 粗筛：块降采样掩码 NCC（与精排同族、含空间信息），取 Top-K。
    //    2026-09-12 根因修复：原 12-bin 色相直方图粗筛无空间信息，同类精灵近乎并列，
    //    正确模板被 Top-40 截断（实测排名 48~183/1053）→ 精排无机会算分 → 降级空候选。
    let mut candidates: Vec<(f64, usize)> = masked_templates
        .iter()
        .enumerate()
        .map(|(i, t)| (coarse_masked_ncc(&query_gray_48, &t.gray_data, &t.mask_data), i))
        .collect();
    candidates.sort_by(|(a, _), (b, _)| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));
    candidates.truncate(effective_top_k());

    // ③ 同网格局部掩码 NCC 精排。
    let mut scored: Vec<(f64, usize)> = candidates
        .iter()
        .map(|&(_, idx)| {
            let t = &masked_templates[idx];
            let score = masked_multi_window_ncc(&query_gray_48, &t.gray_data, &t.mask_data);
            (score, idx)
        })
        .collect();

    scored.sort_by(|(a, _), (b, _)| b.partial_cmp(a).unwrap_or(std::cmp::Ordering::Equal));

    // TEMP-DIAG: 精排分数转储（AVATAR_MATCH_DIAG=1）。
    //   默认转 Top-10；额外置 AVATAR_MATCH_DIAG_FULL=1 时转全量，用于量化「正确模板的真实排名/分差」。
    //   每候选单独一行（begin/end 包裹）：早期单行 join 全量的写法会产生 ~50KB 超长行，
    //   经 PowerShell `2>` 重定向后整行被硬截断在 119 字符（实测 162/162 行同长度），
    //   导致每槽只解析到 4 条候选、排名统计全部失真。
    if std::env::var("AVATAR_MATCH_DIAG").is_ok() {
        let take = if std::env::var("AVATAR_MATCH_DIAG_FULL").is_ok() {
            scored.len()
        } else {
            10
        };
        eprintln!("[match_diag] begin n={}", scored.len());
        for (s, i) in scored.iter().take(take) {
            eprintln!("[match_diag] {}\t{:.4}", masked_templates[*i].pet_name, s);
        }
        eprintln!("[match_diag] end");
    }

    let top_candidates: Vec<AvatarCandidate> = scored
        .iter()
        .take(5)
        .map(|&(score, idx)| {
            let t = &masked_templates[idx];
            AvatarCandidate {
                pet_name: t.pet_name.clone(),
                form: t.form.clone(),
                score,
                from_same_source: false,
            }
        })
        .collect();

    // ④ 最高分 ≥ 阈值 → 可信命中。
    if let Some(&(best_score, best_idx)) = scored.first() {
        if best_score >= MASKED_NCC_THRESHOLD {
            let best_template = &masked_templates[best_idx];
            return AvatarMatchResult {
                pet_name: best_template.pet_name.clone(),
                form: best_template.form.clone(),
                confidence: best_score,
                from_same_source: false,
                success: true,
                top_candidates,
            };
        }
    }

    // B4：低于阈值 → 降级同源模板路径。
    degrade_to_same_source(&query_gray_48, same_source_templates, head_big_templates)
}

#[cfg(test)]
mod tests {
    use super::*;
    // 生产路径已改用块降采样掩码 NCC 粗筛，颜色指纹仅测试仍用于对照（2026-09-12）。
    use crate::image_recognition::color_fingerprint::{compute_color_fingerprint, cosine_similarity};

    fn create_test_gray_48(value: u8) -> [u8; 2304] {
        // 梯度图案而非常量：常量图方差为 0，NCC 恒为 0（ncc() 对方差 0 直接返回 0），
        // 同源匹配无法达到高置信度（2026-08-25 修正，对齐 test_ncc_opposite 的方差 0 语义）。
        let mut img = [0u8; 2304];
        for (i, px) in img.iter_mut().enumerate() {
            *px = value.wrapping_add((i % 251) as u8);
        }
        img
    }

    #[test]
    fn test_ncc_identical() {
        // 非常量相同数组（常量图方差 0 → ncc() 返回 0，见 test_ncc_opposite 注释）
        let a: Vec<u8> = (0..100).map(|i| i as u8).collect();
        let b = a.clone();
        let score = ncc(&a, &b);
        assert!((score - 1.0).abs() < 1e-6);
    }

    #[test]
    fn test_ncc_opposite() {
        let a = vec![0u8; 100];
        let b = vec![255u8; 100];
        let score = ncc(&a, &b);
        // 常数数组的 NCC 为 0（方差为 0）
        assert!((score - 0.0).abs() < 1e-6);
    }

    #[test]
    fn test_ncc_partial() {
        let a: Vec<u8> = (0..100).map(|i| i as u8).collect();
        let b: Vec<u8> = (0..100).map(|i| (i as u8).wrapping_add(10)).collect();
        let score = ncc(&a, &b);
        // 高度相关，NCC 应接近 1
        assert!(score > 0.9, "score = {}", score);
    }

    #[test]
    fn test_flip_horizontal() {
        let mut original = [0u8; 2304];
        // 设置第一行像素为递增
        for x in 0..48 {
            original[x] = x as u8;
        }
        let flipped = flip_horizontal(&original);
        // 检查翻转后第一行
        for x in 0..48 {
            assert_eq!(flipped[47 - x], original[x], "x = {}", x);
        }
    }

    #[test]
    fn test_center_crop() {
        let gray = vec![0u8; 100 * 100];
        let cropped = center_crop(&gray, 100, 100, 0.7);
        assert_eq!(cropped.len(), (70 * 70) as usize);
    }

    #[test]
    fn test_match_avatar_no_templates() {
        let query = create_test_gray_48(128);
        let result = match_avatar(&query, 0, &[], &[]);
        assert!(!result.success);
        assert!(result.top_candidates.is_empty());
    }

    #[test]
    fn test_match_avatar_same_source_hit() {
        let query = create_test_gray_48(100);
        let template = AvatarTemplate {
            pet_name: "迪莫".to_string(),
            form: "".to_string(),
            phash: compute_phash_from_gray(&query, 48, 48),
            gray_data: query.to_vec(),
        };
        let result = match_avatar(&query, 0, &[template], &[]);
        assert!(result.success, "同源模板应命中");
        assert_eq!(result.pet_name, "迪莫");
        assert!(result.confidence >= 0.90);
    }

    #[test]
    fn test_match_avatar_head_big_fallback() {
        let query = create_test_gray_48(100);
        let template = AvatarTemplate {
            pet_name: "水灵".to_string(),
            form: "".to_string(),
            phash: compute_phash_from_gray(&query, 48, 48),
            gray_data: query.to_vec(),
        };
        // 同源为空，head_big 有匹配
        let result = match_avatar(&query, 0, &[], &[template]);
        assert!(!result.success, "head_big 兜底 success=false");
        assert_eq!(result.pet_name, "水灵");
        assert!(result.confidence >= 0.50);
    }

    #[test]
    fn test_crop_avatar_to_gray_48() {
        let mut rgba = vec![0u8; 200 * 200 * 4];
        for y in 50..150 {
            for x in 50..150 {
                let idx = (y * 200 + x) * 4;
                rgba[idx] = 128;
                rgba[idx + 1] = 128;
                rgba[idx + 2] = 128;
                rgba[idx + 3] = 255;
            }
        }
        let gray = crop_avatar_to_gray_48(&rgba, 200, 200, 50, 50, 100, 100);
        assert_eq!(gray.len(), 2304);
        // 中心区域应为灰色
        assert!(gray[24 * 48 + 24] > 0);
    }

    #[test]
    fn test_multi_window_ncc_identical() {
        // 非常量梯度图案（常量图方差 0 → NCC 恒 0）
        let mut data = [0u8; 2304];
        for (i, px) in data.iter_mut().enumerate() {
            *px = (i % 251) as u8;
        }
        let score = multi_window_ncc(&data, &data);
        assert!((score - 1.0).abs() < 1e-6, "score = {}", score);
    }

    #[test]
    fn test_integral_window_sum_matches_bruteforce() {
        // 回归（2026-09-11）：积分图读取 stride 曾误用 size（应为 size+1），
        // 窗口和逐行错位 → 非同一图像对的 NCC 越界（>1，实测最大 72.85）。
        // 同一图像对因 a≡b 抵消仍恒为 1.0，故 test_multi_window_ncc_identical 漏网；
        // 本用例直接比对「积分图窗口和」与「逐像素暴力求和」，可稳定复现该缺陷。
        let size = TEMPLATE_SIZE;
        let n = (size * size) as usize;
        let mut query = vec![0u8; n];
        let mut template = vec![0u8; n];
        for i in 0..n {
            query[i] = ((i * 7 + 3) % 251) as u8;
            template[i] = ((i * 13 + 11) % 241) as u8;
        }
        let integral = PairIntegral::build(&query, &template, size);

        let mut brute_a = 0.0_f64;
        let mut brute_b = 0.0_f64;
        for y in 0..size as usize {
            for x in 0..size as usize {
                brute_a += query[y * size as usize + x] as f64;
                brute_b += template[y * size as usize + x] as f64;
            }
        }

        // ① 整图窗口 (0,0,size)
        let full_a = integral.sum_a.window_sum(0, 0, size);
        let full_b = integral.sum_b.window_sum(0, 0, size);
        assert!((full_a - brute_a).abs() < 1e-6, "整图 sum_a: {} vs {}", full_a, brute_a);
        assert!((full_b - brute_b).abs() < 1e-6, "整图 sum_b: {} vs {}", full_b, brute_b);

        // ② 非零起点局部窗口 (5,7,20)
        let (wx, wy, ww) = (5u32, 7u32, 20u32);
        let mut part_a = 0.0_f64;
        for y in wy..(wy + ww) {
            for x in wx..(wx + ww) {
                part_a += query[(y * size + x) as usize] as f64;
            }
        }
        let part = integral.sum_a.window_sum(wx, wy, ww);
        assert!((part - part_a).abs() < 1e-6, "局部 sum_a: {} vs {}", part, part_a);
    }

    #[test]
    fn test_generate_variants_count() {
        let query = create_test_gray_48(128);
        let variants = generate_query_variants(&query);
        assert_eq!(variants.items.len(), 6);
    }

    // ─── V2 掩码匹配测试（ADR-033 Phase 2） ────────────────────
    //
    // 覆盖：
    // ① 同源掩码 NCC ≈ 1.0（≥ MASKED_NCC_THRESHOLD 可信命中）
    // ② 异源 < 0.6（应降级，success=false）
    // ③ 背景干扰免疫（内容周边加纯背景 → 仍精确命中）
    // ④ 同网格前提断言（query 与模板侧网格逐像素对齐）
    // ⑤ 单候选掩码 NCC 计时 ≤ 1ms（ADR §四）
    // ⑥ 掩码样本量守卫：窗口掩码像素不足的退化窗口不得贡献伪满分（2026-09-12 根因修复）

    /// 构造饱和内容 RGBA（红→蓝渐变，G 通道常量）。
    /// 饱和度 S≈1，能稳定被 saliency_bbox 判定为前景（ADR §2.2.2 第②步）。
    fn test_content_rgba_a(w: u32, h: u32) -> Vec<u8> {
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                let t = (x + y) as f64 / (w + h - 2).max(1) as f64;
                let r = (255.0 * (1.0 - t)).round() as u8;
                let b = (255.0 * t).round() as u8;
                rgba.extend_from_slice(&[r, 40, b, 255]);
            }
        }
        rgba
    }

    /// 构造与 A 图案结构不同的饱和内容 RGBA（绿→青渐变，R 通道常量）。
    /// 用于异源（应显著低于同源 NCC）。
    fn test_content_rgba_b(w: u32, h: u32) -> Vec<u8> {
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                let t = (x + y) as f64 / (w + h - 2).max(1) as f64;
                let g = (255.0 * t).round() as u8;
                let b = (255.0 * (1.0 - t)).round() as u8;
                rgba.extend_from_slice(&[30, g, b, 255]);
            }
        }
        rgba
    }

    /// 求内容的平均灰度（用于将查询背景设为内容均值，使背景不被亮度分支误判为前景）。
    fn content_mean_gray(content: &[u8], cw: u32, ch: u32) -> u8 {
        let gray = extract_region_gray(content, cw, ch);
        let sum: u64 = gray.iter().map(|&v| u64::from(v)).sum();
        (sum / (cw * ch) as u64) as u8
    }

    /// 把内容放入 [bg] 背景、region_w×region_h 的 RGBA 区域中心（query 侧模拟）。
    fn make_query_region(
        content: &[u8], cw: u32, ch: u32,
        region_w: u32, region_h: u32, bg: u8,
    ) -> Vec<u8> {
        let mut rgba = vec![0u8; (region_w * region_h * 4) as usize];
        for px in rgba.chunks_exact_mut(4) {
            px[0] = bg;
            px[1] = bg;
            px[2] = bg;
            px[3] = 255;
        }
        let ox = (region_w - cw) / 2;
        let oy = (region_h - ch) / 2;
        for y in 0..ch {
            for x in 0..cw {
                let di = ((oy + y) * region_w + (ox + x)) as usize * 4;
                let si = (y * cw + x) as usize * 4;
                rgba[di..di + 4].copy_from_slice(&content[si..si + 4]);
            }
        }
        rgba
    }

    /// 由内容 RGBA 构造掩码模板（与 generate_masked_templates 生成约定一致）：
    /// 灰度与掩码均经 content_to_48（内容→内区留边居中），保证与 query 同网格。
    fn make_masked_template(pet_name: &str, content: &[u8], cw: u32, ch: u32) -> MaskedAvatarTemplate {
        let content_gray = extract_region_gray(content, cw, ch);
        let gray_arr = content_to_48(&content_gray, cw, ch);
        // 全内容掩码：在内容区内为 255，网格留边处为 0（content_to_48 对常量场保持不变）。
        let full = vec![255u8; (cw * ch) as usize];
        let mask = content_to_48(&full, cw, ch);
        let fp = compute_color_fingerprint(content, cw, ch);
        MaskedAvatarTemplate {
            pet_name: pet_name.to_string(),
            form: String::new(),
            phash: compute_phash_from_gray(&gray_arr, TEMPLATE_SIZE, TEMPLATE_SIZE),
            gray_data: gray_arr.to_vec(),
            mask_data: mask.to_vec(),
            color_fingerprint: fp.histogram,
        }
    }

    /// 构造一个「内容 A 居中」的 120×120 查询区域（背景=内容均值灰度）。
    fn make_query_region_a(region_w: u32, region_h: u32, cw: u32, ch: u32) -> Vec<u8> {
        let content = test_content_rgba_a(cw, ch);
        let bg = content_mean_gray(&content, cw, ch);
        make_query_region(&content, cw, ch, region_w, region_h, bg)
    }

    #[test]
    fn test_masked_same_source_hit() {
        // ① 同源：query 区域与模板由同一内容构建 → mask NCC 应 ≈1.0 → 可信命中。
        let content_a = test_content_rgba_a(24, 24);
        let template_a = make_masked_template("测试精灵A", &content_a, 24, 24);
        let query = make_query_region_a(120, 120, 24, 24);

        let result = match_avatar_masked(
            &query, 120, 120,
            &[template_a], &[], &[],
            &MaskedSceneParams::default(),
            None,
        );

        assert!(result.success, "同源掩码匹配应可信命中 success=true；top={:?}", result.top_candidates);
        assert_eq!(result.pet_name, "测试精灵A");
        assert!(result.confidence >= MASKED_NCC_THRESHOLD, "confidence = {}", result.confidence);
        assert!((result.confidence - 1.0).abs() < 1e-3, "同源应接近 1.0, got {}", result.confidence);
    }

    #[test]
    fn test_masked_different_source_below_threshold() {
        // ② 异源：query 来自内容 A，模板来自内容 B → 掩码 NCC 应显著低于阈值 → 降级 success=false。
        let content_b = test_content_rgba_b(24, 24);
        let template_b = make_masked_template("测试精灵B", &content_b, 24, 24);
        let query = make_query_region_a(120, 120, 24, 24);

        // 直接验证掩码 NCC 远低于阈值（ADR 目标：同源≈1.0 / 异源 <0.6）。
        let q_gray = query_gray_48_aligned(&query, 120, 120, &MaskedSceneParams::default());
        let ncc_score = masked_multi_window_ncc(&q_gray, &template_b.gray_data, &template_b.mask_data);
        assert!(ncc_score < 0.6, "异源掩码 NCC 应 <0.6, got {}", ncc_score);

        // 走完整匹配入口 → 应低于阈值而降级（same_source/head_big 均空 → success=false）。
        let result = match_avatar_masked(
            &query, 120, 120,
            &[template_b], &[], &[],
            &MaskedSceneParams::default(),
            None,
        );
        assert!(!result.success, "异源应降级 success=false; top={:?}", result.top_candidates);
    }

    #[test]
    fn test_masked_background_immunity() {
        // ③ 背景干扰免疫：内容 A 放到更大的 200×200、且移到非中心位置 → 仍应精确命中。
        let content_a = test_content_rgba_a(24, 24);
        let template_a = make_masked_template("测试精灵A", &content_a, 24, 24);
        let bg = content_mean_gray(&content_a, 24, 24);

        // 内容偏置到 (60, 50)，其余为纯背景。
        let mut query = vec![0u8; 200 * 200 * 4];
        for px in query.chunks_exact_mut(4) {
            px[0] = bg;
            px[1] = bg;
            px[2] = bg;
            px[3] = 255;
        }
        let (pos_x, pos_y, cw, ch) = (60u32, 50u32, 24u32, 24u32);
        for y in 0..ch {
            for x in 0..cw {
                let di = ((pos_y + y) * 200 + (pos_x + x)) as usize * 4;
                let si = (y * cw + x) as usize * 4;
                query[di..di + 4].copy_from_slice(&content_a[si..si + 4]);
            }
        }

        let result = match_avatar_masked(
            &query, 200, 200,
            &[template_a], &[], &[],
            &MaskedSceneParams::default(),
            None,
        );

        assert!(result.success, "背景干扰下仍应精确命中；top={:?}", result.top_candidates);
        assert_eq!(result.pet_name, "测试精灵A");
        assert!(result.confidence >= MASKED_NCC_THRESHOLD, "confidence = {}", result.confidence);
    }

    #[test]
    fn test_masked_same_grid_alignment() {
        // ④ 同网格前提：query 经 query_gray_48_aligned 后，内容网格位置与模板侧 content_to_48 完全一致。
        let content_a = test_content_rgba_a(24, 24);
        let query = make_query_region_a(120, 120, 24, 24);

        let q_gray = query_gray_48_aligned(&query, 120, 120, &MaskedSceneParams::default());
        let content_gray = extract_region_gray(&content_a, 24, 24);
        let t_gray = content_to_48(&content_gray, 24, 24);

        // 同网格前提：两者必须逐像素一致（对齐 O(1) 掩码 NCC 的正确性前提）。
        assert_eq!(q_gray, t_gray, "同网格前提：query 与模板网格必须逐像素对齐（否则掩码 NCC 失效）");

        // 内容应铺在中央内区 [4,44)，网格留边（margin=4）应被清零。
        assert_eq!(q_gray[0], 0, "网格左上留边应为 0");
        let top_left_content = MASKED_CONTENT_MARGIN as usize * TEMPLATE_SIZE as usize
            + MASKED_CONTENT_MARGIN as usize;
        assert!(q_gray[top_left_content] > 0, "内容区左上角应有内容像素");
    }

    #[test]
    fn test_masked_insufficient_mask_samples_not_perfect() {
        // ⑥ 回归（2026-09-12）：win=20 窗口内掩码像素仅 2 个时，NCC 数学上恒为 ±1（两点必共线），
        // max(0,·) 后恒为 1.0；因多窗口取最大值，该退化窗口会压倒真实分数 → 伪完美命中。
        // 修复前本用例必得 1.0，修复后应判「无区分度」→ 全网格无有效窗口 → 0.0。
        let mut q = [0u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize];
        let mut t = [0u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize];
        let mut m = [0u8; (TEMPLATE_SIZE * TEMPLATE_SIZE) as usize];
        // 仅在 (30,30)/(31,30) 两个像素打掩码，且两侧灰度不同（避免 var=0 分支，确保旧实现走 ±1）。
        let idx_a = (30 * TEMPLATE_SIZE + 30) as usize;
        let idx_b = (30 * TEMPLATE_SIZE + 31) as usize;
        m[idx_a] = 255;
        t[idx_a] = 10;
        q[idx_a] = 180;
        m[idx_b] = 255;
        t[idx_b] = 29;
        q[idx_b] = 186;

        let score = masked_multi_window_ncc(&q, &t, &m);
        assert!(
            score <= 1e-9,
            "掩码样本量不足的窗口不得贡献分数（旧实现会得伪 1.0），got {}",
            score
        );
    }

    #[test]
    fn test_masked_single_candidate_timing() {
        // ⑤ 单候选掩码 NCC 计时 ≤ 1ms（ADR §四 性能预算）。
        let content_a = test_content_rgba_a(24, 24);
        let template_a = make_masked_template("测试精灵A", &content_a, 24, 24);
        let query = make_query_region_a(120, 120, 24, 24);
        let q_gray = query_gray_48_aligned(&query, 120, 120, &MaskedSceneParams::default());

        let start = std::time::Instant::now();
        let score = masked_multi_window_ncc(&q_gray, &template_a.gray_data, &template_a.mask_data);
        let elapsed = start.elapsed();

        assert!(score > 0.0, "同源计时样例应得出有效分数");
        assert!(
            elapsed < std::time::Duration::from_millis(1),
            "单候选掩码 NCC 应 ≤1ms, got {:?}",
            elapsed
        );
    }
}