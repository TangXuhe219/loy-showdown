//! ADR-225 AD-2：**角标探测**（badge probe）—— 二义局的身份裁决器。
//!
//! 语义（用户 2026-10-29 口径）：游戏客户端在所有界面底部固定显示**当前登录账号自己的
//! player id**（全场景恒显，含观战、含野怪战，布局一致）。因此「角标读数」是本机登录身份的
//! 直接真值，而不是推断：
//!
//! - 角标 id ∈ 本局 roster 某一侧 ⇒ 我用这个号参战（若与原锚点不同 = **换号**，刷新锚点）；
//! - 角标 id ∉ roster ⇒ **不再直接判观战**（ADR-433 D1）：角标是弱证据，不得否决
//!   `0x3bc`/`0x130b`/锚点等参战正证；此时只返回 unknown，观战由负向置信
//!   （`protocol_wire::identity_verdict::judge_identity`）判定；
//! - 读不出 ⇒ 维持 unknown（不猜，L1-019）。
//!
//! 触发纪律：**只在 AD-1 判定为二义（`needsBadgeProbe`）时调用，每局至多一次**——角标本身
//! 是静态 UI 元素，不需要常驻识别；这条也保证了 OCR 开销与「屏幕被动截图」频率都可控。
//!
//! ROI 单源：`tools/badge_calibration/badge_roi.json`（用户实拍 2670×1200 Android 原图定标；
//! 内含相对坐标与 Windows 等比换算参考值）。本模块 `include_str!` 该文件 → 改 ROI 只改 JSON，
//! 不在代码里写第二份（L1-008 同类纪律）。**Windows 侧等比换算值为待实机核对值**：PC 客户端
//! UI 比例若与移动端不同，按实拍重定 JSON 即可，无需改代码。
//!
//! 预处理注意（实拍结论）：角标是**半透明浅灰数字 + 深色描边、无底框**，绝对亮度阈值不可靠，
//! 故 ROI 取「紧贴数字的矩形」并由 `native_ocr` 的 rec-only 引擎直接识别；必要时调用方
//! 可先做局部对比度增强（本模块先原样喂入，实测不达再上增强——先简单后复杂）。

use serde::Serialize;

use crate::assistant_identity_verdict::{judge_badge_verdict, BadgeVerdict, FrameIdentity};

/// 内嵌标定 JSON（单源；`tools/badge_calibration/badge_roi.json`）。
const BADGE_ROI_JSON: &str =
    include_str!("../../../tools/badge_calibration/badge_roi.json");

/// 标定 JSON 中某个平台的 ROI（相对客户区比例）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct BadgeRoi {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
}

impl BadgeRoi {
    /// 由绝对像素 + 图幅换算为相对比例（与 `badge_roi.json` 的 `roi` + `screen` 字段同源）。
    fn from_pixels(x0: f64, y0: f64, x1: f64, y1: f64, w: f64, h: f64) -> Option<Self> {
        if w <= 0.0 || h <= 0.0 || x1 <= x0 || y1 <= y0 {
            return None;
        }
        Some(Self {
            left: (x0 / w).clamp(0.0, 1.0),
            top: (y0 / h).clamp(0.0, 1.0),
            width: ((x1 - x0) / w).clamp(0.0, 1.0),
            height: ((y1 - y0) / h).clamp(0.0, 1.0),
        })
    }

    /// 四边**对称**外扩（相对客户区比例）——给 OCR 留字形边缘余量（描边被裁会掉字）。
    ///
    /// 为什么对称而不是只向左：ID 右对齐贴右边距，实测右缘距仅 6.08%W（Windows）/
    /// 6.1%W（Android），紧边界离客户区右缘还有余量，向右扩既安全又救回最右一位数字的描边；
    /// 向左扩是为了容纳更短的 6 位老号（其文字更窄、左侧留空更多）。
    /// 越界一律夹回 `[0, 1]`，最终由 `capture_rois_latest` 再次夹取。
    pub fn padded(self, pad_ratio_x: f64, pad_ratio_y: f64) -> Self {
        let left = (self.left - pad_ratio_x).max(0.0);
        let top = (self.top - pad_ratio_y).max(0.0);
        let right = (self.left + self.width + pad_ratio_x).min(1.0);
        let bottom = (self.top + self.height + pad_ratio_y).min(1.0);
        Self {
            left,
            top,
            width: (right - left).max(0.0),
            height: (bottom - top).max(0.0),
        }
    }
}

/// 从内嵌 JSON 读指定平台 ROI（`platform` = "android" / "windows"）。
///
/// 解析失败/平台缺失 ⇒ None（**不回落硬编码值**：宁可探测不可用，也不要用错坐标去读
/// 别的 UI 文字当 id —— 那会污染锚点）。
pub fn badge_roi_for(platform: &str) -> Option<BadgeRoi> {
    let v: serde_json::Value = serde_json::from_str(BADGE_ROI_JSON).ok()?;
    let cal = v
        .get("calibrations")?
        .as_array()?
        .iter()
        .find(|c| c.get("platform").and_then(|p| p.as_str()) == Some(platform))?;
    let screen = cal.get("screen")?;
    let roi = cal.get("roi")?;
    let num = |obj: &serde_json::Value, key: &str| obj.get(key).and_then(|x| x.as_f64());
    BadgeRoi::from_pixels(
        num(roi, "x0")?,
        num(roi, "y0")?,
        num(roi, "x1")?,
        num(roi, "y1")?,
        num(screen, "width")?,
        num(screen, "height")?,
    )
}

/// 从内嵌 JSON 读外扩参数（`padding.pad_x/pad_y`，相对客户区比例）。
///
/// 缺省 = (0.006, 0.003)（约为 9 位数字宽度的一半 + 3px 级高度余量）；
/// 与 ROI 同源单文件 ⇒ 改标定时余量可与 ROI 一起调。
pub fn badge_padding() -> (f64, f64) {
    let default = (0.006_f64, 0.003_f64);
    let Ok(v) = serde_json::from_str::<serde_json::Value>(BADGE_ROI_JSON) else {
        return default;
    };
    let Some(pad) = v.get("padding") else { return default };
    let num = |k: &str| pad.get(k).and_then(|x| x.as_f64()).filter(|x| *x >= 0.0);
    (
        num("pad_x").unwrap_or(default.0),
        num("pad_y").unwrap_or(default.1),
    )
}

/// 探测结果（命令返回体 + 事件载荷同构）。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BadgeProbeOutcome {
    /// `participate` / `spectate` / `unknown`（终态，消费方直接换模式）。
    pub mode: String,
    /// 参战时的我方 playerId（`participate` 才有）。
    pub my_player_id: Option<u64>,
    /// 角标 OCR 读到的 playerId（None = 读不出/不合法）。
    pub badge_id: Option<u64>,
    /// 角标 OCR 原文（诊断用；已 trim）。
    pub badge_text: String,
    /// 是否刷新了锚点文件（换号参战）。
    pub anchor_refreshed: bool,
    /// 失败/降级原因（None = 正常完成）。
    pub reason: Option<String>,
}

impl BadgeProbeOutcome {
    pub fn failed(reason: impl Into<String>) -> Self {
        Self {
            mode: "unknown".to_string(),
            my_player_id: None,
            badge_id: None,
            badge_text: String::new(),
            anchor_refreshed: false,
            reason: Some(reason.into()),
        }
    }

    /// 由裁决结果 + 实际是否写盘成功组装（纯函数，便于单测）。
    pub fn from_verdict(
        verdict: BadgeVerdict,
        badge_id: Option<u64>,
        badge_text: String,
        anchor_written: bool,
    ) -> Self {
        Self {
            mode: verdict.identity.mode_str().to_string(),
            my_player_id: verdict.identity.my_side(),
            badge_id,
            badge_text,
            anchor_refreshed: anchor_written,
            reason: None,
        }
    }
}

/// 纯逻辑段：OCR 原文 + roster 侧 id ⇒ (裁决, 解析出的 id)。
///
/// 抽出来是为了让「文本解析 + 三条出口」可单测（截图/OCR 部分必须实机才能验）。
/// ADR-433 D1：匹配走容错口径（`match_badge_to_sides`：剥字母精确 / 同位数编辑距离 1 /
/// 连续号平局不判），事故原文 `6049R8215` 因此能命中 `604988215`。
pub fn verdict_from_ocr_text(raw: &str, side_player_ids: &[u64]) -> (BadgeVerdict, Option<u64>) {
    use crate::assistant_identity_verdict::{match_badge_to_sides, BadgeMatch};
    let badge = match_badge_to_sides(raw, side_player_ids);
    let badge_id = match badge {
        BadgeMatch::Hit(id) => Some(id),
        BadgeMatch::Ambiguous | BadgeMatch::Absent => {
            // 读得出但匹配不上/平局：保留 legacy 解析值供诊断，但**不据此定案**。
            crate::assistant_identity_verdict::parse_badge_text(raw)
        }
        BadgeMatch::NoReading => None,
    };
    (judge_badge_verdict(badge.hit(), side_player_ids), badge_id)
}

/// 读取角标（Windows 实机路径：找窗 → ROI 换算 → 取帧 → rec-only OCR）。
///
/// 返回 `(OCR 原文, 像素尺寸)`；任一步失败返回 Err（调用方转成 `BadgeProbeOutcome::failed`）。
/// 该函数**必须在命令线程（主线程系）调用**：WGC 帧池/COM 与 vision 链同源约束。
#[cfg(windows)]
pub fn read_badge_text(
    process_name: &str,
    wait_ms: u32,
) -> Result<(String, u32, u32), String> {
    let roi = badge_roi_for("windows")
        .or_else(|| badge_roi_for("android"))
        .ok_or_else(|| "角标 ROI 标定缺失（tools/badge_calibration/badge_roi.json）".to_string())?;
    // 外扩留字形余量（参数单源 = badge_roi.json 的 padding 段）。
    let (pad_x, pad_y) = badge_padding();
    let roi = roi.padded(pad_x, pad_y);
    let needle = process_name.trim().to_lowercase();
    if needle.is_empty() {
        return Err("目标进程名为空（角标探测需要游戏窗口）".to_string());
    }
    // ADR-437：画面识别关闭 = 纯协议模式，角标 OCR（视觉）一并拒。
    if !crate::frame_pool::vision_capture_enabled() {
        return Err("画面识别已关闭（纯协议模式）".to_string());
    }
    let hwnd = crate::frame_pool::find_target_hwnd(&needle)
        .ok_or_else(|| "未找到游戏窗口（角标探测）".to_string())?;
    let ratio = crate::vision_pulse::RatioRect {
        left: roi.left,
        top: roi.top,
        width: roi.width,
        height: roi.height,
    };
    let px = crate::vision_pulse::px_rects_for_hwnd(hwnd, &[ratio])?;
    let (fw, fh, imgs) = crate::frame_pool::capture_rois_latest(hwnd, wait_ms, &px)
        .ok_or_else(|| "角标 ROI 取帧失败".to_string())?;
    let img = imgs
        .into_iter()
        .next()
        .flatten()
        .ok_or_else(|| "角标 ROI 越界/零面积".to_string())?;
    let (text, conf) = crate::native_ocr::ocr_crop(&img)?;
    log::info!(
        "[badge-probe] OCR 原文={:?} conf={conf:.3} 图幅={fw}x{fh} roi={:.4},{:.4},{:.4},{:.4}",
        text,
        roi.left,
        roi.top,
        roi.width,
        roi.height
    );
    Ok((text, fw, fh))
}

// ── ADR-409：角标裁决回写槽（view=spectate 的唯一正面来源通道）────────────────
//
// 复核判据 4 修：BadgeVerdict 原本只回前端 TS（lib.rs 命令返回值），采集侧
// battle_kind.view 永远拿不到 spectate（judge_frame_identity 永不返回 Spectate——
// 观战判定只在角标裁决 AD-2 产生）。此处进程级槽位接线：命令侧 note、采集线程
// 每批 take、换账本 clear（防上一局迟到裁决误贴新账本）。序号单调消费。

static BADGE_VERDICT_SLOT: std::sync::Mutex<Option<(u64, BadgeProbeNote)>> =
    std::sync::Mutex::new(None);
static BADGE_VERDICT_SEQ: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

/// 角标探测的交接口径（ADR-433 D1）：**原文**一并交出，采集侧用两步法重判。
///
/// 为什么不是只交出裁决：命令侧看不到 `0x3bc` / 锚点/回合证据，单凭角标判 spectate 正是
/// 事故根因；采集侧持有全部证据，才是单一裁决点。
#[derive(Debug, Clone)]
pub struct BadgeProbeNote {
    /// 命令侧按「角标 + roster」单独算出的裁决（无名单时的兜底）。
    pub identity: FrameIdentity,
    /// OCR 原文（容错匹配的输入）。
    pub raw: String,
}

/// 角标裁决落槽（`assistant_badge_probe` 命令侧调用；裁决属本局，供采集侧同步 view 口径）。
pub fn note_badge_verdict(identity: FrameIdentity, raw: String) {
    use std::sync::atomic::Ordering;
    let seq = BADGE_VERDICT_SEQ.fetch_add(1, Ordering::SeqCst) + 1;
    *BADGE_VERDICT_SLOT.lock().unwrap_or_else(|e| e.into_inner()) =
        Some((seq, BadgeProbeNote { identity, raw }));
}

/// 消费 seq > last_seq 的新裁决（采集线程每批一次）；无新裁决返回 None。
pub fn take_badge_verdict_after(last_seq: u64) -> Option<(u64, BadgeProbeNote)> {
    let slot = BADGE_VERDICT_SLOT.lock().unwrap_or_else(|e| e.into_inner());
    slot.as_ref()
        .filter(|(seq, _)| *seq > last_seq)
        .cloned()
}

/// 换账本/新局：作废在途裁决（防上一局裁决误贴新账本）。
pub fn clear_badge_verdict() {
    *BADGE_VERDICT_SLOT.lock().unwrap_or_else(|e| e.into_inner()) = None;
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 内嵌 JSON 可解析，且两平台标定与实拍定标值一致（ROI 单源没漂）。
    #[test]
    fn embedded_calibration_parses_and_matches_shots() {
        // Android：实拍 2670×1200，紧边界 x2402..2506 / y1172..1189。
        let roi = badge_roi_for("android").expect("android 标定必须存在于 badge_roi.json");
        let expect = BadgeRoi::from_pixels(2402.0, 1172.0, 2506.0, 1189.0, 2670.0, 1200.0).unwrap();
        assert!((roi.left - expect.left).abs() < 1e-9, "left={} expect={}", roi.left, expect.left);
        assert!((roi.top - expect.top).abs() < 1e-9);
        assert!((roi.width - expect.width).abs() < 1e-9);
        assert!((roi.height - expect.height).abs() < 1e-9);
        assert!(roi.left > 0.8, "角标在右侧（left 应为 0.89 量级）：{}", roi.left);
        assert!(roi.top > 0.95, "角标贴底（top 应为 0.97 量级）：{}", roi.top);

        // Windows：整窗 1924×1127 减标题栏 46px ⇒ 客户区 1924×1081；
        // 紧边界（相对客户区）x1719..1806 / y1057..1069。
        let win = badge_roi_for("windows").expect("windows 标定必须存在（S-P1 实拍已定标）");
        let expect_w = BadgeRoi::from_pixels(1719.0, 1057.0, 1806.0, 1069.0, 1924.0, 1081.0).unwrap();
        assert!((win.left - expect_w.left).abs() < 1e-9, "win.left={}", win.left);
        assert!((win.top - expect_w.top).abs() < 1e-9);
        assert!((win.width - expect_w.width).abs() < 1e-9);
        assert!((win.height - expect_w.height).abs() < 1e-9);
        // 两平台形态应高度相似（同一游戏 UI，仅尺寸缩放）：偏差 < 0.02 视为一致。
        assert!(
            (roi.left - win.left).abs() < 0.02,
            "两平台 left 差异过大（android={} win={}）——标定可能有一侧错",
            roi.left,
            win.left
        );
        assert!(
            (roi.top - win.top).abs() < 0.02,
            "两平台 top 差异过大（android={} win={}）",
            roi.top,
            win.top
        );
    }

    /// 外扩参数单源可读，且两个维度都落在合理区间（防手滑把 pad 写成 0.5 把半屏都框进去）。
    #[test]
    fn padding_params_are_sane() {
        let (px, py) = badge_padding();
        assert!((0.0..0.05).contains(&px), "pad_x 异常: {px}");
        assert!((0.0..0.05).contains(&py), "pad_y 异常: {py}");
        assert!(px > 0.0 && py > 0.0, "外扩不能为 0（紧边界会裁掉描边）");
    }

    /// 未知平台 ⇒ None（不回落硬编码，避免用错坐标读到别的文字）。
    #[test]
    fn unknown_platform_yields_none() {
        assert!(badge_roi_for("linux").is_none());
        assert!(badge_roi_for("").is_none());
    }

    /// 外扩为四边对称：左/上界外移，右/下界外移同等量（描边两侧都要留）。
    #[test]
    fn padding_expands_symmetrically() {
        let base = BadgeRoi::from_pixels(2402.0, 1172.0, 2506.0, 1189.0, 2670.0, 1200.0).unwrap();
        let pad_x = 0.006;
        let pad_y = 0.003;
        let pad = base.padded(pad_x, pad_y);
        assert!((pad.left - (base.left - pad_x)).abs() < 1e-9, "左界应外移 pad_x");
        assert!((pad.top - (base.top - pad_y)).abs() < 1e-9, "上界应外移 pad_y");
        let base_right = base.left + base.width;
        let pad_right = pad.left + pad.width;
        assert!((pad_right - (base_right + pad_x)).abs() < 1e-9, "右界应外移 pad_x");
        let base_bottom = base.top + base.height;
        let pad_bottom = pad.top + pad.height;
        assert!((pad_bottom - (base_bottom + pad_y)).abs() < 1e-9, "下界应外移 pad_y");
        // 越界夹回：右边缘的 ROI 外扩后不得超出 [0,1]。
        let edge = BadgeRoi { left: 0.98, top: 0.98, width: 0.02, height: 0.02 };
        let clamped = edge.padded(0.05, 0.05);
        assert!(clamped.left + clamped.width <= 1.0 + 1e-9, "右界必须夹回 1.0");
        assert!(clamped.top + clamped.height <= 1.0 + 1e-9, "下界必须夹回 1.0");
    }

    /// 端到端纯逻辑：OCR 原文 → 出口（这是实机跑通前唯一可验的正确性）。
    #[test]
    fn verdict_from_ocr_covers_four_outcomes() {
        let sides = [584_966_u64, 907_128_850];
        // ① 换号参战：角标命中一侧 ⇒ participate + 要刷新锚点。
        let (v, id) = verdict_from_ocr_text("907128850", &sides);
        assert_eq!(id, Some(907_128_850));
        assert_eq!(v.identity, FrameIdentity::Participate { my_player_id: 907_128_850 });
        assert!(v.should_refresh_anchor);
        // ② 角标不在场 ⇒ **不再判观战**（ADR-433 D1：弱证据不得否决正证）⇒ unknown + 不改锚点。
        let (v, id) = verdict_from_ocr_text("604988215", &sides);
        assert_eq!(id, Some(604_988_215));
        assert!(matches!(v.identity, FrameIdentity::Unresolved { .. }));
        assert!(!v.should_refresh_anchor);
        // ③ 单字符误读（事故原文）⇒ 容错命中我方。
        let (v, id) = verdict_from_ocr_text("6049R8215", &[3_247_723, 604_988_215]);
        assert_eq!(id, Some(604_988_215));
        assert_eq!(v.identity, FrameIdentity::Participate { my_player_id: 604_988_215 });
        assert!(v.should_refresh_anchor);
        // ④ 读不出 ⇒ unknown（不猜）。
        let (v, id) = verdict_from_ocr_text("", &sides);
        assert_eq!(id, None);
        assert!(matches!(v.identity, FrameIdentity::Unresolved { .. }));
        // 输出结构：mode 串与 myPlayerId 一一对应。
        let out = BadgeProbeOutcome::from_verdict(
            judge_badge_verdict(Some(584_966), &sides),
            Some(584_966),
            "584966".to_string(),
            true,
        );
        assert_eq!(out.mode, "participate");
        assert_eq!(out.my_player_id, Some(584_966));
        assert!(out.anchor_refreshed);
        assert!(out.reason.is_none());
        // 失败形态固定 unknown（消费方不得据此写身份）。
        let failed = BadgeProbeOutcome::failed("未找到游戏窗口");
        assert_eq!(failed.mode, "unknown");
        assert!(failed.reason.is_some());
    }
}
