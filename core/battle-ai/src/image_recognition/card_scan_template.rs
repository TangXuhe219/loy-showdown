//! 阵容卡扫图「布局模板」ROI 生成（2026-11-20 · Windows 扫图识别批 A 路线；2026-11-21 S5 重标）。
//!
//! # 背景
//! Rust 阵容卡识别器（[`super::lineup_recognizer`]）的卡片定位 = **名称锚点反推**
//! （OCR 文字块匹配精灵名 → 反推卡区），前提是拿到「带坐标的全图文字块」。Android 用
//! ML Kit 全图 OCR 天然具备；Windows 桌面 OCR 引擎是 **rec-only**（PP-OCRv5 单行识别，
//! [`desktop/src-tauri/src/native_ocr.rs`]，无文本检测 det）——给矩形认字，不能自己找字。
//!
//! # 实际实现效果（S5 布局 · 2026-11-21 像素级重标）
//! 按**游戏导出阵容卡 S5 布局**（真实「空间队」图 1695×915，6 卡逐一实测一致）生成 ROI：
//! - 整图 2 列 × 3 行平铺全宽切卡（列分界 x=W/2、行分界 y=H/3，与识别器
//!   `card_region_from_name_anchor` 同一网格）；
//! - 每卡技能区 = **一行 4 个横排图块**（非旧参考端竖 4 行），每图块底部为**黑底白字
//!   标签条**——det 对 14px 级黑底小字召回/读准不足，本模板给出 4 条标签条 ROI 供
//!   **放大二次精扫**（rec 引擎 tight_gray + 放大 ≥40px，见 native_ocr ADR-356），
//!   与 det 结果按槽位合并（det 主路径保留、模板精扫补缺，`cardScanOcr.ts`）；
//! - 槽位归属（OCR 块 → 4 技能槽）也由本模块的标签条几何裁定（最近条中心），
//!   旧「区宽均分 4 槽」公式与实测不符（两列起点不同，右列整体左移 ~75px，均分会把
//!   右列第 3/4 技能错配同槽）——几何单一真相源 = 本模块（L1-016）。
//!
//! 实测锚点（卡内相对值，6 卡一致）：
//! - 标签条 y ∈ [0.830, 0.918]（行 0/1/2 分别 259-280 / 255-276 / 253-274，取带余量
//!   [0.825, 0.925]）；条宽 ≈87px（0.103 卡宽）；槽距 ≈101.7px（0.120 卡宽）；
//! - 左列条 1 左缘 x≈422（0.498 卡宽）；右列 x≈347（0.410 卡宽）；
//! - 图块（技能插画，pHash 用）顶缘 y≈120（0.393 卡高），底缘 = 标签条顶。
//!
//! # 边界与例外（诚实标注）
//! - 模板对齐**游戏导出卡 S5 布局**；本 App 自产分享图自带二维码走快路径，不消费本模板；
//! - 任意截图 / 布局改版 → 模板 ROI 落空（rec 出空文本块），识别器按缺证据处理；
//!   全图文字仍走 B 路线（det 主路径，ADR-372）；
//! - 右列左移量的成因未考（疑似右侧二维码悬浮区挤压），按实测值编码；若后续布局改版
//!   需重新标定（改本文件常量 + 重跑离线回放）。
//!
//! ✅ 符合 L1-003（纯逻辑无 IO）/ L1-016（技能槽几何单一真相源，Rust 导出、跨端消费）/
//!    L2-004（纯函数可单测）。

/// 整图布局 ROI 清单（像素坐标，生成方 = [`game_card_layout_regions`]）。
#[derive(Debug, Clone, PartialEq, serde::Serialize)]
pub struct ScanRegion {
    pub left: f64,
    pub top: f64,
    pub width: f64,
    pub height: f64,
    /// ROI 语义（诊断/组装用；识别器消费的是几何本身）。
    pub kind: &'static str,
    /// 卡位下标 0..=5（非卡内 ROI 为 None）。
    pub slot: Option<u32>,
}

/// 精灵卡 2 列 × 3 行平铺全宽（S5 实测，与识别器同一网格）。
const GRID_ROWS: u32 = 3;
const GRID_COLS: u32 = 2;

// 卡内子区域比例（与 [`super::lineup_recognizer`] S5 常量同源；此处给 rec 用的
// 「文字带」矩形，比识别器消费的比例略放宽，只求把字框进 ROI）。
const NAME_L: f64 = 0.44;
const NAME_T: f64 = 0.07;
const NAME_W: f64 = 0.28;
const NAME_H: f64 = 0.20;

const NATURE_L: f64 = 0.44;
const NATURE_T: f64 = 0.26;
const NATURE_W: f64 = 0.26;
const NATURE_H: f64 = 0.20;

// 个体值区拆上下两行（两行文本时单行 rec 会截）。
const IV_L: f64 = 0.44;
const IV_W: f64 = 0.30;
const IV_TOP: f64 = 0.42;
const IV_H: f64 = 0.22;
const IV_ROW_H: f64 = IV_H / 2.0;

// ── 技能标签条 / 图块（S5 实测锚点，见模块头）──

/// 标签条顶（含 ~2px 余量；条体实测 0.830-0.849 起始）。
const LABEL_TOP: f64 = 0.825;
/// 标签条底（含余量；条体实测 0.898-0.918 结束）。
const LABEL_BOTTOM: f64 = 0.925;
/// 槽距（101.7 / 847.5 ≈ 0.120 卡宽）。
const LABEL_PITCH: f64 = 0.120;
/// 条宽（87 / 847.5 ≈ 0.103 卡宽）。
const LABEL_W: f64 = 0.103;
/// 左列（第 0 列卡）条 1 左缘（422 / 847.5 ≈ 0.498）。
const COL0_LABELS_LEFT: f64 = 0.498;
/// 右列（第 1 列卡）条 1 左缘（346.5 / 847.5 ≈ 0.410；右列内容整体左移 ~75px）。
const COL1_LABELS_LEFT: f64 = 0.410;
/// 图块（技能插画）顶缘（120 / 305 ≈ 0.393 卡高；底缘 = 标签条顶）。
const TILE_TOP: f64 = 0.393;
/// 图块 x 向外扩余量（条宽按暗像素核测略紧，插画圆角略宽于条）。
const TILE_X_MARGIN: f64 = 4.0;

/// 是否右列卡（卡左缘 > 图宽 1/4 即第 1 列；网格列分界 = W/2，阈值取 W/4 稳妥）。
fn is_right_column(card_left: f64, image_width: u32) -> bool {
    card_left > image_width as f64 * 0.25
}

/// 单卡 4 条技能标签条（图像像素坐标；顺序 = 技能槽 0..4）。
///
/// 消费方：
/// - 识别器 `recognize_skills`（槽位归属 = 最近条中心 + 图标 pHash 裁块用 tile）；
/// - wasm `lineup_scan_template` → TS 放大精扫（`cardScanOcr.ts`，逐条 rec-only OCR）。
pub fn skill_bars_for_card(
    card_left: f64,
    card_top: f64,
    card_width: f64,
    card_height: f64,
    image_width: u32,
) -> Vec<ScanRegion> {
    let base_left = if is_right_column(card_left, image_width) {
        COL1_LABELS_LEFT
    } else {
        COL0_LABELS_LEFT
    };
    let pitch = LABEL_PITCH * card_width;
    let bar_w = LABEL_W * card_width;
    let top = card_top + LABEL_TOP * card_height;
    let height = (LABEL_BOTTOM - LABEL_TOP) * card_height;
    (0..4u32)
        .map(|i| ScanRegion {
            left: card_left + base_left * card_width + pitch * i as f64,
            top,
            width: bar_w,
            height,
            kind: "skill_bar",
            slot: None,
        })
        .collect()
}

/// 单卡 4 个技能图块（插画区，pHash 用；x 与标签条对齐 ± 余量，y 到条顶为止）。
pub fn skill_tiles_for_card(
    card_left: f64,
    card_top: f64,
    card_width: f64,
    card_height: f64,
    image_width: u32,
) -> Vec<ScanRegion> {
    let base_left = if is_right_column(card_left, image_width) {
        COL1_LABELS_LEFT
    } else {
        COL0_LABELS_LEFT
    };
    let pitch = LABEL_PITCH * card_width;
    let bar_w = LABEL_W * card_width;
    let top = card_top + TILE_TOP * card_height;
    let height = (LABEL_TOP - TILE_TOP) * card_height;
    (0..4u32)
        .map(|i| ScanRegion {
            left: card_left + base_left * card_width + pitch * i as f64 - TILE_X_MARGIN,
            top,
            width: bar_w + TILE_X_MARGIN * 2.0,
            height,
            kind: "skill_tile",
            slot: None,
        })
        .collect()
}

/// 生成游戏导出卡（S5 布局）的逐行 rec ROI 清单（像素坐标；整图尺寸任意，比例自适应）。
///
/// 每卡产出：名称 / 性格 / 个体值×2 / 技能标签条×4（`skill_bar`，精扫用）/ 技能图块×4
/// （`skill_tile`，图标 pHash / B4 卡风格图标挖掘用）= 12 ROI × 6 卡 = 72。
/// 旧参考端「右侧信息区等高行」在 S5 布局不存在（队名在整图左上、右侧仅二维码悬浮），
/// 已随旧布局一并移除——队名/共鸣由 det 全图块供料（识别器 `recognize_team_info`）。
pub fn game_card_layout_regions(image_width: u32, image_height: u32) -> Vec<ScanRegion> {
    let (w, h) = (image_width as f64, image_height as f64);
    let card_w = w / GRID_COLS as f64;
    let card_h = h / GRID_ROWS as f64;
    let mut out = Vec::with_capacity(72);

    for slot in 0..(GRID_ROWS * GRID_COLS) {
        let col = (slot % GRID_COLS) as f64;
        let row = (slot / GRID_COLS) as f64;
        let (cx, cy) = (col * card_w, row * card_h);
        let push = |out: &mut Vec<ScanRegion>, l: f64, t: f64, rw: f64, rh: f64, kind: &'static str| {
            out.push(ScanRegion {
                left: cx + l * card_w,
                top: cy + t * card_h,
                width: rw * card_w,
                height: rh * card_h,
                kind,
                slot: Some(slot),
            });
        };

        push(&mut out, NAME_L, NAME_T, NAME_W, NAME_H, "pet_name");
        push(&mut out, NATURE_L, NATURE_T, NATURE_W, NATURE_H, "nature");

        // 个体值上下两行
        push(&mut out, IV_L, IV_TOP, IV_W, IV_ROW_H, "iv");
        push(&mut out, IV_L, IV_TOP + IV_ROW_H, IV_W, IV_ROW_H, "iv");

        // 技能标签条 ×4 + 图块 ×4（横排，两列起点不同——几何见模块头）
        let mut bars = skill_bars_for_card(cx, cy, card_w, card_h, image_width);
        for b in &mut bars {
            b.slot = Some(slot);
            b.kind = "skill_bar";
        }
        out.append(&mut bars);
        let mut tiles = skill_tiles_for_card(cx, cy, card_w, card_h, image_width);
        for t in &mut tiles {
            t.slot = Some(slot);
            t.kind = "skill_tile";
        }
        out.append(&mut tiles);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 真实「空间队」图（1695×915）det 实测锚点（校准真值，防几何漂移回归）。
    /// 文本块中心（det 主路径产物 `_tmp_space_team_blocks.json` 摘录）。
    const IMG_W: u32 = 1695;
    const IMG_H: u32 = 915;

    #[test]
    fn regions_cover_grid_and_counts() {
        let rs = game_card_layout_regions(IMG_W, IMG_H);
        // 72 ROI = 6 卡 × (name + nature + iv×2 + bar×4 + tile×4)
        assert_eq!(rs.len(), 6 * 12, "6×(1+1+2+4+4)");
        assert_eq!(rs.iter().filter(|r| r.kind == "pet_name").count(), 6);
        assert_eq!(rs.iter().filter(|r| r.kind == "skill_bar").count(), 24);
        assert_eq!(rs.iter().filter(|r| r.kind == "skill_tile").count(), 24);

        // 全部 ROI 在图内
        for r in &rs {
            assert!(r.left >= 0.0 && r.top >= 0.0, "{r:?} 越界");
            assert!(r.left + r.width <= IMG_W as f64 + 1e-6, "{r:?} 右越界");
            assert!(r.top + r.height <= IMG_H as f64 + 1e-6, "{r:?} 下越界");
            assert!(r.width > 0.0 && r.height > 0.0, "{r:?} 空 ROI");
        }
    }

    #[test]
    fn bars_match_measured_det_anchors() {
        // 实测（det 文本中心 / 暗条测量）逐卡抽查：条须框住对应文本中心。
        let card_w = IMG_W as f64 / 2.0;
        let card_h = IMG_H as f64 / 3.0;

        // 卡 0（奇丽花，左列 row0）：纤维化/花炮/叶绿光束/光能聚集 文本中心 x
        let anchors0 = [463.0, 567.0, 666.0, 771.0]; // det 中心 x（y≈267）
        let bars0 = skill_bars_for_card(0.0, 0.0, card_w, card_h, IMG_W);
        assert_eq!(bars0.len(), 4);
        for (i, a) in anchors0.iter().enumerate() {
            let b = &bars0[i];
            assert!(
                *a >= b.left && *a <= b.left + b.width,
                "卡0 条{i} [{},{}] 未框住文本中心 {a}",
                b.left,
                b.left + b.width
            );
        }
        // 卡 5（星光狮，右列 row2）：闪光弹/光之矛/—/加大功率
        let anchors5 = [1236.5, 1338.5, 0.0, 1543.5]; // bar2 空槽占位 0
        let bars5 = skill_bars_for_card(card_w, 2.0 * card_h, card_w, card_h, IMG_W);
        for (i, a) in anchors5.iter().enumerate() {
            if *a <= 0.0 {
                continue;
            }
            let b = &bars5[i];
            assert!(
                *a >= b.left && *a <= b.left + b.width,
                "卡5 条{i} [{},{}] 未框住文本中心 {a}",
                b.left,
                b.left + b.width
            );
        }

        // 两列起点不同（本模块核心修正）：卡 0 条 1 左缘 ≈ 422，卡 1 ≈ 1194
        let bars1 = skill_bars_for_card(card_w, 0.0, card_w, card_h, IMG_W);
        assert!((bars0[0].left - 422.0).abs() < 3.0, "卡0 条1 左缘 {}", bars0[0].left);
        assert!((bars1[0].left - 1194.0).abs() < 3.0, "卡1 条1 左缘 {}", bars1[0].left);
        // 条 y 范围覆盖实测条体 [259,280)
        assert!(bars0[0].top <= 259.0 && bars0[0].top + bars0[0].height >= 280.0);
    }

    #[test]
    fn tiles_sit_above_bars() {
        let card_w = IMG_W as f64 / 2.0;
        let card_h = IMG_H as f64 / 3.0;
        let bars = skill_bars_for_card(0.0, 0.0, card_w, card_h, IMG_W);
        let tiles = skill_tiles_for_card(0.0, 0.0, card_w, card_h, IMG_W);
        for (t, b) in tiles.iter().zip(&bars) {
            assert!(t.top + t.height <= b.top + 1e-6, "图块底不得越过条顶");
            assert!(t.width >= b.width, "图块应比条宽（±余量）");
        }
        // 图块顶 ≈ 0.393×305 ≈ 120
        assert!((tiles[0].top - 120.0).abs() < 3.0, "图块顶 {}", tiles[0].top);
    }
}
