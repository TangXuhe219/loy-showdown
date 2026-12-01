//! 待选界面按钮态采样（ADR-110 · 2026-10-13）：右下角操作按钮亮态 = 场景锚定新标准。
//!
//! 背景：此前「技能选择界面在场」由 OCR 锚定（技能名区域有字）间接推断，无法区分
//! 「换人待选 / 技能待选 / 共鸣魔法（背包）待选」三种操作面板——而这三种面板的
//! 待选项区域（`jini_to_be_deployed_*` / `Resonant_Magic_*`）正是自动化点击与训练
//! 素材采集需要的精确门控。实测三张实拍（2026-10-13，3840x2160）：**当前激活的
//! 操作按钮呈白环高亮**，其 ROI 平均亮度（Rec.601）146.6~157.9，未激活按钮
//! 118.5~130.4——亮度 argmax 判据在此样本集上完全分离。
//!
//! 职责边界（对齐 vision_pulse 的 F4 口径）：Rust 只做「时机无关的指标 + 亮态判定」，
//! 语义映射（哪个 id 是换人/技能/背包、亮态对应什么待选面板、何时采素材）在 TS
//! `selectionUiDetector.ts`——按钮 id 与顺序由调用方传入，本模块不感知具体按钮。
//!
//! 坐标口径：与 capture_window_regions / vision_pulse 相同的**客户区比例** rect，
//! 复用 `vision_pulse::px_rects_for_hwnd`（DWMWA 锚点 + 1:1 缩放）换算，ROI 直采
//! 不落盘——单次 ~几 ms，可挂在 200ms 主轮询上。
//!
//! 阈值登记（L1-019）：`BTN_ACTIVE_MIN_LUMA` / `BTN_ACTIVE_MARGIN` 为 3 样本
//! 离线定标的临时口径（激活下界 146.6、未激活上界 130.4，取中带 140/10），
//! 收敛路径 = 本通道采集的 `region_{scene}_ui_{mode}_*` 素材积累后换训练分类器，
//! 见 docs/数据债台账.md DBT-RECOG 条目。

use serde::Serialize;
use serde_json::Value;

use crate::frame_pool;
use crate::vision_pulse::{parse_ratio_rect, px_rects_for_hwnd};

/// 判定用中心方框边长占 ROI 边长的比例（套住按钮圆盘内部，避开外圈光环与底部文字标签）。
pub const BTN_CENTER_SHRINK: f64 = 0.55;
/// 选中门限①：中心区白色像素占比（luma>200）须**低于**此值。
///
/// 实测方向（2026-10-13 三实拍，中心 55% 区）：未选中 = 亮底板 + 黑色图标笔画
/// （white 0.525~0.681）；选中 = 底板变暗 + 图标转白发光、黑笔画消失
/// （white 0.219~0.296）——**反转对比**，与用户口径「选中白/未选中黑」在图标
/// 笔画层一致（黑笔画消失 = 图标变白），门限取分离带中点。
pub const BTN_SEL_CENTER_WHITE_MAX: f64 = 0.40;
/// 选中门限②：中心区平均亮度须**低于**此值（激活 118~124 / 未激活 155~179，中点 140）。
pub const BTN_SEL_CENTER_LUMA_MAX: f64 = 140.0;

/// 单按钮亮态指标（未采到的 ROI `sampled=false`、指标全 0——越界/零面积防御）。
///
/// 全区指标 = 观测/素材特征；`center_*` = 判定特征（中心方框，见 [`BTN_CENTER_SHRINK`]）。
#[derive(Serialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct ButtonMetricsOut {
    pub id: String,
    pub mean_luma: f64,
    /// luma > 200 像素占比。
    pub white_frac: f64,
    pub mean_rgb: [u8; 3],
    /// 中心区平均亮度（判定特征①配对）。
    pub center_mean_luma: f64,
    /// 中心区白色占比（判定特征，选中时**低**）。
    pub center_white_frac: f64,
    /// 中心区黑色占比（luma<60；未选中图标笔画所在，选中后消失——机理佐证，暂不参与判定）。
    pub center_dark_frac: f64,
    pub sampled: bool,
}

/// `sample_button_states` 命令返回体。
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ButtonStatesOut {
    pub width: u32,
    pub height: u32,
    pub took_ms: u64,
    /// 判定选中的按钮下标（buttons 内）；None = 无候选过门限或多个过门限（防御弃判）。
    pub active_index: Option<u8>,
    /// activeIndex 对应的 id（调用方传什么回什么，缺省落下标字符串）。
    pub active_id: Option<String>,
    /// 本次使用的判据（可观测性：TS 侧日志/对账直接引用，不另建常量副本）。
    pub sel_center_white_max: f64,
    pub sel_center_luma_max: f64,
    pub buttons: Vec<ButtonMetricsOut>,
}

/// 单区块（或全区）亮度统计。
struct LumStats {
    mean_luma: f64,
    white_frac: f64,
    dark_frac: f64,
}

fn lum_stats(img: &xcap::image::RgbImage) -> LumStats {
    let n = (img.width() as u64 * img.height() as u64).max(1);
    let (mut luma_sum, mut white, mut dark) = (0f64, 0u64, 0u64);
    for p in img.pixels() {
        let [r, g, b] = p.0;
        let l = 0.299 * f64::from(r) + 0.587 * f64::from(g) + 0.114 * f64::from(b);
        luma_sum += l;
        if l > 200.0 {
            white += 1;
        }
        if l < 60.0 {
            dark += 1;
        }
    }
    LumStats {
        mean_luma: luma_sum / n as f64,
        white_frac: white as f64 / n as f64,
        dark_frac: dark as f64 / n as f64,
    }
}

/// ROI 图 → 亮态指标（纯函数，单测锚点）。
pub(crate) fn button_metrics(img: &xcap::image::RgbImage, id: &str) -> ButtonMetricsOut {
    let full = lum_stats(img);
    let (w, h) = (img.width(), img.height());
    // 中心方框（过小 ROI 退化为全区，防御 1~2px 宽条带）。
    let (cx0, cy0, cw, ch) = (
        (w as f64 * (1.0 - BTN_CENTER_SHRINK) / 2.0).round() as u32,
        (h as f64 * (1.0 - BTN_CENTER_SHRINK) / 2.0).round() as u32,
        ((w as f64 * BTN_CENTER_SHRINK).round() as u32).max(1),
        ((h as f64 * BTN_CENTER_SHRINK).round() as u32).max(1),
    );
    let center = if cw >= w.saturating_sub(cx0) || ch >= h.saturating_sub(cy0) {
        lum_stats(img)
    } else {
        let crop = xcap::image::imageops::crop_imm(img, cx0, cy0, cw, ch).to_image();
        lum_stats(&crop)
    };
    let n = (w as u64 * h as u64).max(1);
    let (mut r_sum, mut g_sum, mut b_sum) = (0u64, 0u64, 0u64);
    for p in img.pixels() {
        let [r, g, b] = p.0;
        r_sum += u64::from(r);
        g_sum += u64::from(g);
        b_sum += u64::from(b);
    }
    ButtonMetricsOut {
        id: id.to_string(),
        mean_luma: full.mean_luma,
        white_frac: full.white_frac,
        mean_rgb: [(r_sum / n) as u8, (g_sum / n) as u8, (b_sum / n) as u8],
        center_mean_luma: center.mean_luma,
        center_white_frac: center.white_frac,
        center_dark_frac: center.dark_frac,
        sampled: true,
    }
}

/// 选中态门限（纯函数）：中心区「底板变暗 + 白色底板像素消失」双条件（反转对比，
/// 见 [`BTN_SEL_CENTER_WHITE_MAX`] 注释——选中图标转白发光、黑笔画消失）。
pub(crate) fn is_selected_center(b: &ButtonMetricsOut, white_max: f64, luma_max: f64) -> bool {
    b.sampled && b.center_white_frac < white_max && b.center_mean_luma < luma_max
}

/// 选中分类（纯函数，单测锚点）：候选 = buttons 前 `candidate_count` 个中已采样的。
///
/// **唯一胜者**制：恰有一个候选过选中门限 → 该候选；零个（面板全关常态）或
/// ≥2 个（异常亮化/遮挡，防御弃判）→ None。reference（如逃跑按钮）排在候选之后，
/// 不参与判定但指标照常返回。
pub(crate) fn classify_active_button(
    buttons: &[ButtonMetricsOut],
    candidate_count: usize,
    white_max: f64,
    luma_max: f64,
) -> Option<usize> {
    let mut winner: Option<usize> = None;
    for (i, b) in buttons.iter().take(candidate_count).enumerate() {
        if !is_selected_center(b, white_max, luma_max) {
            continue;
        }
        if winner.is_some() {
            return None;
        }
        winner = Some(i);
    }
    winner
}

/// 待选界面按钮态采样：一次 IPC = ROI 直采 + 指标 + 亮态判定（不落盘、不 OCR）。
///
/// [regions] 客户区比例 rect（0..1），顺序即 buttons 顺序；[ids] 与 regions 宽松对齐
/// （缺省落下标字符串）；[candidateCount] 前 N 个为亮态候选（TS 传 3 = 换人/技能/
/// 背包，逃跑按钮作 reference 排最后）。
#[tauri::command]
pub async fn sample_button_states(
    process_name: String,
    regions: Vec<Value>,
    ids: Option<Vec<String>>,
    candidate_count: Option<u8>,
) -> Result<ButtonStatesOut, String> {
    if cfg!(not(target_os = "windows")) {
        return Err("按钮态采样仅 Windows 平台可用".to_string());
    }
    // ADR-437：画面识别关闭 = 纯协议模式，按钮亮态采样（视觉）一并拒。
    if !frame_pool::vision_capture_enabled() {
        return Err("画面识别已关闭（纯协议模式）".to_string());
    }
    tauri::async_runtime::spawn_blocking(move || {
        sample_button_states_impl(&process_name, &regions, ids.as_deref(), candidate_count)
    })
    .await
    .map_err(|e| format!("按钮态采样任务调度失败: {e}"))?
}

fn sample_button_states_impl(
    process_name: &str,
    regions: &[Value],
    ids: Option<&[String]>,
    candidate_count: Option<u8>,
) -> Result<ButtonStatesOut, String> {
    let t0 = std::time::Instant::now();
    let needle = process_name.trim().to_lowercase();
    if needle.is_empty() {
        return Err("未配置目标进程名".to_string());
    }
    let rects: Vec<_> = regions.iter().filter_map(parse_ratio_rect).collect();
    if rects.is_empty() {
        return Err("regions 为空或全部非法（按钮态采样）".to_string());
    }
    let hwnd = frame_pool::find_target_hwnd(&needle)
        .ok_or_else(|| "未找到目标窗口（sample_button_states）".to_string())?;
    let px = px_rects_for_hwnd(hwnd, &rects)?;
    let (fw, fh, imgs) = frame_pool::capture_rois_latest(hwnd, 120, &px)
        .ok_or_else(|| "ROI 取帧失败（sample_button_states）".to_string())?;

    let buttons: Vec<ButtonMetricsOut> = imgs
        .iter()
        .zip(rects.iter())
        .enumerate()
        .map(|(i, (img, _))| {
            let id = ids
                .and_then(|v| v.get(i))
                .cloned()
                .unwrap_or_else(|| i.to_string());
            match img {
                // ROI 越界/零面积 → 该槽不判定（指标全 0 + sampled=false）。
                Some(img) => button_metrics(img, &id),
                None => ButtonMetricsOut {
                    id,
                    mean_luma: 0.0,
                    white_frac: 0.0,
                    mean_rgb: [0, 0, 0],
                    center_mean_luma: 0.0,
                    center_white_frac: 0.0,
                    center_dark_frac: 0.0,
                    sampled: false,
                },
            }
        })
        .collect();
    let candidates = candidate_count.unwrap_or(u8::MAX) as usize;
    let active = classify_active_button(
        &buttons,
        candidates,
        BTN_SEL_CENTER_WHITE_MAX,
        BTN_SEL_CENTER_LUMA_MAX,
    );
    Ok(ButtonStatesOut {
        width: fw,
        height: fh,
        took_ms: t0.elapsed().as_millis() as u64,
        active_index: active.map(|i| i as u8),
        active_id: active.map(|i| buttons[i].id.clone()),
        sel_center_white_max: BTN_SEL_CENTER_WHITE_MAX,
        sel_center_luma_max: BTN_SEL_CENTER_LUMA_MAX,
        buttons,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use xcap::image::RgbImage;

    /// 构造带中心区指标的按钮（中心数值 = 2026-10-13 三实拍定标实测）。
    fn m(id: &str, center_luma: f64, center_white: f64) -> ButtonMetricsOut {
        ButtonMetricsOut {
            id: id.to_string(),
            mean_luma: 0.0,
            white_frac: 0.0,
            mean_rgb: [0, 0, 0],
            center_mean_luma: center_luma,
            center_white_frac: center_white,
            center_dark_frac: 0.0,
            sampled: true,
        }
    }

    const W: f64 = BTN_SEL_CENTER_WHITE_MAX;
    const L: f64 = BTN_SEL_CENTER_LUMA_MAX;

    /// 2026-10-13 三实拍中心 55% 区实测（3840x2160 标定档 1_78）：
    /// 选中（底板变暗 + 白底板像素消失）center_white 0.219~0.296 / center_luma 118~124；
    /// 未选中（亮底板 + 黑图标笔画）center_white 0.525~0.681 / center_luma 155~179。
    /// 门限 0.40/140 双侧余量分别 ≥0.10 / ≥15。
    #[test]
    fn classify_matches_three_real_shots() {
        // shot1：replace 选中 (118.3, 0.219)；未选中 skill (155.0,0.525) / backpack (178.1,0.676) / escape (168.9,0.615)。
        let b = [m("replace", 118.3, 0.219), m("skill", 155.0, 0.525), m("backpack", 178.1, 0.676), m("escape", 168.9, 0.615)];
        assert_eq!(classify_active_button(&b, 3, W, L), Some(0));
        // shot2：skill 选中 (120.4, 0.296)（最贴 white 门限的选中样本，验证余量）。
        let b = [m("replace", 168.9, 0.610), m("skill", 120.4, 0.296), m("backpack", 178.8, 0.681), m("escape", 171.3, 0.617)];
        assert_eq!(classify_active_button(&b, 3, W, L), Some(1));
        // shot3：backpack 选中 (124.3, 0.245)（最贴 luma 门限的选中样本）。
        let b = [m("replace", 169.7, 0.611), m("skill", 155.1, 0.525), m("backpack", 124.3, 0.245), m("escape", 169.0, 0.614)];
        assert_eq!(classify_active_button(&b, 3, W, L), Some(2));
    }

    /// 面板全关常态（全部亮底板）→ 无胜者。
    #[test]
    fn classify_all_unselected_is_none() {
        let b = [m("replace", 169.7, 0.611), m("skill", 155.1, 0.525), m("backpack", 171.0, 0.680)];
        assert_eq!(classify_active_button(&b, 3, W, L), None);
    }

    /// 多候选同时过门限 = 异常（遮挡/全局变暗），防御弃判。
    #[test]
    fn classify_ambiguous_rejects() {
        let b = [m("replace", 118.0, 0.22), m("skill", 120.0, 0.24), m("backpack", 170.0, 0.61)];
        assert_eq!(classify_active_button(&b, 3, W, L), None);
    }

    /// 只过 white 门限不过 luma 门限（半态）不得判选。
    #[test]
    fn gate_requires_both_conditions() {
        let b = [m("replace", 118.0, 0.45), m("skill", 170.0, 0.60), m("backpack", 170.0, 0.60)];
        assert_eq!(classify_active_button(&b, 3, W, L), None);
        let b = [m("replace", 145.0, 0.25), m("skill", 170.0, 0.60), m("backpack", 170.0, 0.60)];
        assert_eq!(classify_active_button(&b, 3, W, L), None);
    }

    /// 越界 ROI（sampled=false）不参与判定，也不挡其余候选。
    #[test]
    fn classify_skips_unsampled() {
        let mut un = m("skill", 0.0, 0.0);
        un.sampled = false;
        let b = [m("replace", 118.3, 0.219), un, m("backpack", 170.0, 0.61)];
        assert_eq!(classify_active_button(&b, 3, W, L), Some(0));
    }

    /// reference（逃跑）即使过门限也不得当选——候选只取前 candidate_count。
    #[test]
    fn reference_never_wins() {
        let b = [m("replace", 170.0, 0.61), m("skill", 170.0, 0.61), m("backpack", 170.0, 0.61), m("escape", 118.0, 0.22)];
        assert_eq!(classify_active_button(&b, 3, W, L), None);
    }

    /// 指标计算：全区 white_frac + 中心方框独立统计 + meanRGB。
    #[test]
    fn metrics_center_box_independent_of_full() {
        // 4x4：全图大量白，中心 2x2（55%→2px）放黑——全区 white=0.75，中心 white=0.0/dark=1.0。
        let mut img = RgbImage::new(4, 4);
        for y in 0..4 {
            for x in 0..4 {
                let v = if x >= 1 && x <= 2 && y >= 1 && y <= 2 { 0 } else { 255 };
                img.put_pixel(x, y, xcap::image::Rgb([v, v, v]));
            }
        }
        let mm = button_metrics(&img, "t");
        assert!((mm.white_frac - 0.75).abs() < 1e-9, "full white={}", mm.white_frac);
        assert!((mm.center_white_frac - 0.0).abs() < 1e-9);
        assert!((mm.center_dark_frac - 1.0).abs() < 1e-9);
        assert!((mm.center_mean_luma - 0.0).abs() < 1e-9);
        assert_eq!(mm.mean_rgb, [191, 191, 191]); // (12*255)/16=191.25 → 191
        assert!(mm.sampled);
    }

    /// 过小 ROI（中心方框越界）退化为全区统计，不 panic。
    #[test]
    fn metrics_tiny_roi_degrades_to_full() {
        let mut img = RgbImage::new(2, 2);
        for p in img.pixels_mut() {
            *p = xcap::image::Rgb([255, 255, 255]);
        }
        let mm = button_metrics(&img, "t");
        assert!((mm.center_white_frac - 1.0).abs() < 1e-9);
        assert!((mm.white_frac - 1.0).abs() < 1e-9);
    }
}
