/// 识别管线编排器。
///
/// 协调场景检测、颜色指纹、pHash 匹配、NCC 细排，
/// 输出结构化的阵容识别结果。
///
/// 实际实现效果：
/// - 场景检测：OCR 关键字 "确认首发" / "60级"
/// - 颜色指纹：12-bin 色相直方图余弦相似度
/// - pHash 匹配：DCT-based 感知哈希 + 汉明距离排序
/// - NCC 细排：多窗口归一化互相关（同源模板 0.90 / head_big 兜底 0.50）
/// - 区域识别：通过 RegionDef 指定头像区域坐标，逐区域执行完整匹配管线

use std::collections::{HashMap, HashSet};

use super::scene_detector::{SceneDetector, SceneType};
use super::phash_matcher::PhashMatcher;
use super::color_fingerprint::{compute_color_fingerprint, compute_color_content_ratio, ColorFingerprint};
use super::avatar_hybrid_matcher::{
    AvatarMatchResult, AvatarTemplate, MaskedAvatarTemplate, MaskedSceneParams, QueryExclusionRect,
    crop_avatar_to_gray_48, detect_question_mark, match_avatar, match_avatar_masked,
    region_rgba_to_gray_48,
};

/// 区域定义。
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct RegionDef {
    /// 区域 ID（如 "left_pet_1_avatar"）。
    pub id: String,
    /// 区域在截图中的 x 坐标（像素）。
    pub x: u32,
    /// 区域在截图中的 y 坐标（像素）。
    pub y: u32,
    /// 区域宽度（像素）。
    pub w: u32,
    /// 区域高度（像素）。
    pub h: u32,
}

/// V2 区域输入（ADR-034 §3.1 / D10：region 标签化小图 + 文本 + 置信度集合）。
///
/// Android 侧**:早期裁剪 + OCR 后，每区域产出「小图 + OCR 文本 + 置信度」**，经 v2 入口
/// 传入 Rust 匹配。与 [`RegionDef`] 的区别：本结构携带**实际子图像素**（Android 已按
/// [`crop_roi`](`crate::image_recognition::ocr_roi::crop_roi`) 同一裁剪语义裁好），
/// Rust 无需再持有整屏 RGBA。
///
/// 实际实现效果：
/// - `id` 含 `avatar` 的区域参与**头像匹配**并把结果加入队伍；其余区域（如 `*_name`、
///   `skill_5_name`、`battle_flag_*`）仅贡献 OCR 文本（供场景判定 / 显示名），不加入队伍。
/// - `confidence` 为引擎 OCR 置信度（阶段一仅作为契约承载字段，不参与匹配门控；
///   供后续场景过滤 / 最小尺寸门控使用）。
/// - Rust **不读取** `ocr_engine` / `roi_enabled`，不据此分支（D11：flag 唯一消费方 = Android）。
#[derive(Debug, Clone)]
pub struct RoiRegionInput {
    /// 区域 ID（如 "left_pet_1_avatar" / "left_pet_1_name" / "skill_5_name"）。
    pub id: String,
    /// 该区域 RGBA8888 子图（已由 Android 按同一裁剪语义裁好）；文本区域可为空。
    pub rgba: Vec<u8>,
    /// 子图宽度（像素）。
    pub width: u32,
    /// 子图高度（像素）。
    pub height: u32,
    /// 该区域左上角在整屏截图上的 X 坐标（像素）。
    /// 用于随机精灵问号角标剔除：与头像区域屏幕坐标做几何交叠，定位问号在头像内的偏移。
    pub screen_x: u32,
    /// 该区域左上角在整屏截图上的 Y 坐标（像素）。
    pub screen_y: u32,
    /// 该区域 OCR 文本（显示名 / 场景判定用）。
    pub ocr_text: Option<String>,
    /// 该区域 OCR 置信度（0..1）；阶段一不消费，供后续过滤 / 门控。
    pub confidence: Option<f64>,
}

/// 识别出的精灵信息。
#[derive(Debug, Clone)]
pub struct RecognizedPet {
    /// 形态 ID（来自 pHash 数据库）。
    pub form_id: u32,
    /// 精灵名称（来自头像模板匹配的官方名）。
    pub pet_name: String,
    /// 形态名（来自命中模板的 form 字段，2026-08-27 form 级识别落地；
    /// 空串 = 默认形态。数字 form_id 的唯一真相源在 App 侧种子库
    /// （按 pet_name+form_name 反查），Rust 资产不复制 id 映射防双真相）。
    pub form_name: String,
    /// 自定义显示名（来自名称区域 OCR，如首发界面 left/right_pet_N_name）。
    /// 游戏内精灵名可自改，仅凭头像无法得知横幅文本，故由名称标定区域补全。
    pub display_name: Option<String>,
    /// 该槽是否为随机精灵（问号角标命中，2026-09-08 透传信号）。
    /// 大师以上首发页随机槽带「黑底白问号」图标，Rust 按 `_question` 区域像素判定；
    /// 随机槽不匹配具体头像（问号无立绘），供 App 侧面板直接呈现「随机」、
    /// 纠正样本按随机占位标注、引擎侧缺席处理。
    pub is_random: bool,
    /// 技能列表（来自 OCR）。
    pub skills: Vec<String>,
    /// 血量百分比（对战场景）。
    pub hp_percent: Option<f64>,
    /// 颜色指纹（用于调试/消歧）。
    pub color_fingerprint: Option<ColorFingerprint>,
    /// NCC 置信度。
    pub confidence: f64,
    /// **命中来源池**（哪一套模板赢了这次匹配）。
    ///
    /// 供消费方区分「可信命中」与「兜底猜测」而**不必在各自端复刻阈值**
    /// （阈值是引擎侧语义：掩码 ≥ 0.85 / 同源 ≥ 0.90 才算可信命中，见
    /// `avatar_hybrid_matcher::MASKED_NCC_THRESHOLD` / `SAME_SOURCE_NCC_THRESHOLD`）。
    pub matched_pool: MatchedPool,
}

/// 头像匹配的命中来源池（[`RecognizedPet::matched_pool`]）。
#[derive(Debug, Clone, Copy, PartialEq, Eq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MatchedPool {
    /// 掩码池命中（NCC ≥ 掩码阈值）——训练闭环附加索引加入后会命中此处。
    Masked,
    /// 同源池命中（NCC ≥ 同源阈值）。
    SameSource,
    /// 同源/phash 兜底猜测（未达阈值，仅作最佳猜测）。
    HeadBig,
    /// 无任何候选（模板池空 / 区域无有效像素）。
    None,
}

impl MatchedPool {
    /// 跨端契约字符串（[`lineup_result_to_json`] 的 `matched_pool` 字段）。
    pub fn as_str(self) -> &'static str {
        match self {
            MatchedPool::Masked => "masked",
            MatchedPool::SameSource => "same_source",
            MatchedPool::HeadBig => "head_big",
            MatchedPool::None => "none",
        }
    }

    /// 是否「可信命中」（达引擎阈值）——消费方的 `success` 语义来源。
    pub fn is_trusted_hit(self) -> bool {
        matches!(self, MatchedPool::Masked | MatchedPool::SameSource)
    }

    /// 由 [`AvatarMatchResult`] 判定来源池（单点实现，禁止各消费方自行推断）。
    pub fn from_match_result(r: &AvatarMatchResult) -> Self {
        if r.success {
            if r.from_same_source {
                MatchedPool::SameSource
            } else {
                MatchedPool::Masked
            }
        } else if r.pet_name.is_empty() {
            MatchedPool::None
        } else {
            MatchedPool::HeadBig
        }
    }
}

/// 段位等级（§4.2，2026-08-23）。
///
/// 正交维度，不新增 [SceneType]：首发确认页敌方精灵头像区（`right_pet_*_avatar`）
/// 为纯背景色 = 大师以下；显示精灵卡片 = 大师以上。用于替代「敌方阵容不可见」手动勾选。
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Tier {
    /// 大师以下：首发确认页敌方精灵头像区均为纯背景色。
    MasterBelow,
    /// 大师以上：敌方精灵头像区至少一处显示精灵卡片。
    MasterAbove,
    /// 无法判定（非首发场景 / 无敌方头像区域 / 区域无有效像素）。
    Unknown,
}

/// 阵容识别结果。
#[derive(Debug, Clone)]
pub struct LineupResult {
    /// 我方队伍。
    pub my_team: Vec<RecognizedPet>,
    /// 敌方队伍。
    pub enemy_team: Vec<RecognizedPet>,
    /// 检测到的场景类型。
    pub scene_type: SceneType,
    /// 段位等级（§4.2，正交维度）。
    pub tier: Tier,
    /// 整体置信度。
    pub confidence: f64,
    /// 任意区域 OCR 文本（键 = 区域 id，值 = 该区域非空 OCR 文本）。
    ///
    /// 全字段对齐（2026-08-31）：标定流程需要「任意区域 OCR 文本」可修正并回填为真值，
    /// 故由识别产物携带，经 result.json 输出，与 truth.json 的 `region_texts` 字段对照。
    pub region_texts: HashMap<String, String>,
}

/// 精灵卡片内容占比阈值：区域「有效颜色像素占比」低于该值视为纯背景。
///
/// 用于段位检测（§4.2）：首发确认页敌方精灵头像区（`right_pet_*_avatar`）
/// 为纯背景色（大师以下）时占比极低（实测 ≤0.04，含被右侧背景插画占满的情形）；
/// 显示精灵卡片（大师以上）时占比高（实测约 0.20~0.53）。
/// 取 0.10 作为间隔，杜绝右侧背景对角分隔线/渐变导致的误判。
const CONTENT_VALID_RATIO_THRESHOLD: f64 = 0.10;

/// 裁剪 RGBA 区域为独立子图。
///
/// 复用 `compute_color_fingerprint` 的取像素方式：按 region 坐标从整图截取，
/// 越界像素填透明黑（正常标定区域不应越界）。返回长度恒为 `rw * rh * 4`。
fn crop_region_rgba(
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

/// 判断区域是否显示精灵卡片（§4.2）。
///
/// 依据「有效颜色内容占比」：区域有效颜色像素占中心裁剪区域的比例达到阈值
/// （[`CONTENT_VALID_RATIO_THRESHOLD`]）则判为精灵卡片，否则判为纯背景。
///
/// 背景注：早期用 `!fp.is_empty() || std > 8.0` 判据，在被背景插画占满的
/// 头像槽位区（大师以下敌方不显示精灵）会因右侧橙色对角分隔线/渐变产生
/// 少量有效色相像素或较高亮度标准差而误判为精灵卡片，导致 `tier` 被误判为
/// MasterAbove、失效 MasterBelow 门控。改为内容占比判据后该场景被正确排除。
fn is_sprite_card_region(rgba_region: &[u8], width: u32, height: u32) -> bool {
    compute_color_content_ratio(rgba_region, width, height) >= CONTENT_VALID_RATIO_THRESHOLD
}

/// 段位检测（§4.2）。
///
/// 仅在首发确认场景判定：遍历 `right_pet_*_avatar` 区域，若至少一处显示精灵卡片
/// → [Tier::MasterAbove]；全部为纯背景 → [Tier::MasterBelow]；非首发场景、
/// 无有效截图或区域内枚举不到右侧头像 → [Tier::Unknown]。
fn detect_tier(
    scene: SceneType,
    screenshot_bytes: &[u8],
    width: u32,
    height: u32,
    regions: &[RegionDef],
) -> Tier {
    if scene != SceneType::StarterSelect {
        return Tier::Unknown;
    }
    if screenshot_bytes.is_empty() || width == 0 || height == 0 {
        return Tier::Unknown;
    }

    let mut checked = 0u32;
    for region in regions {
        if !region.id.starts_with("right_pet_") || !region.id.ends_with("_avatar") {
            continue;
        }
        checked += 1;
        let sub = crop_region_rgba(
            screenshot_bytes,
            width,
            height,
            region.x,
            region.y,
            region.w,
            region.h,
        );
        if is_sprite_card_region(&sub, region.w, region.h) {
            return Tier::MasterAbove;
        }
    }

    if checked > 0 {
        Tier::MasterBelow
    } else {
        Tier::Unknown
    }
}

/// 从 V2 区域输入构建区域 OCR 文本映射（键 = 区域 id，值 = 该区域 OCR 文本）。
///
/// 仅纳入非空文本；空文本 / None 不写入（与 v1 语义一致，避免空串干扰 skill 数 / 结算判定）。
fn build_region_texts(roi_regions: &[RoiRegionInput]) -> HashMap<&str, &str> {
    let mut region_texts = HashMap::new();
    for input in roi_regions {
        if let Some(text) = input.ocr_text.as_deref() {
            let trimmed = text.trim();
            if !trimmed.is_empty() {
                region_texts.insert(input.id.as_str(), trimmed);
            }
        }
    }
    region_texts
}

/// 段位检测（V2，ADR-034 §3.1 / D10：无整屏 RGBA，改用区域子图像素）。
///
/// 语义：遍历 `right_pet_*_avatar` 区域，若至少一处子图显示精灵卡片 → [Tier::MasterAbove]；
/// 全部为纯背景 → [Tier::MasterBelow]；无有效子图 → [Tier::Unknown]。
///
/// 不依赖内部场景判定产物 `scene`（2026-08-31 真机修复）：`right_pet_*_avatar` 区域 ID
/// 仅存在于 lineup_selection（首发确认）场景配置（见 assets/config/*.json），其出现本身即首发帧。
/// Pass2 区域集缺「确认首发」锚点，Rust 内部 `detect_with_regions` 会返回 unknown，若在此强依赖
/// `scene == StarterSelect` 则恒为 unknown → tier 恒 unknown → 大师以下敌方槽位不隐藏、勾选框残留。
/// 故改为仅凭 `right_pet_*_avatar` 区域存在 ∕ 内容判定，避免被内部场景误判牵连。
fn detect_tier_v2(_scene: SceneType, roi_regions: &[RoiRegionInput]) -> Tier {
    let mut checked = 0u32;
    for region in roi_regions {
        if !region.id.starts_with("right_pet_") || !region.id.ends_with("_avatar") {
            continue;
        }
        if region.rgba.is_empty() || region.width == 0 || region.height == 0 {
            continue;
        }
        checked += 1;
        if is_sprite_card_region(&region.rgba, region.width, region.height) {
            return Tier::MasterAbove;
        }
    }
    if checked > 0 {
        Tier::MasterBelow
    } else {
        Tier::Unknown
    }
}

/// 随机精灵问号角标检测 → 头像槽剔除矩形（头像本地坐标）。
///
/// 遍历所有 `_question` 结尾的区域（Android 已按标定 name「左/右侧随机精灵N问号」就近映射
/// 到头像槽产出，id 形如 `left_pet_1_question`），用 [`detect_question_mark`] 判定是否为
/// 「黑底白问号」（随机精灵角标）。命中者映射到所属头像槽
/// （`left_pet_1_question` → `left_pet_1_avatar`），并按「问号区域屏幕坐标 ∩ 头像区域屏幕坐标」
/// 换算成**头像本地坐标**的 [`QueryExclusionRect`]，供 `match_avatar_masked` 剔除问号像素。
///
/// 背景（用户硬规定）：随机精灵仅名称可信（昵称 = 真实精灵名），形态仍须依赖头像识别；
/// 问号角标会污染颜色指纹 / 显著性定位 / 灰度网格，故必须先从 query 中剔除再跑匹配。
///
/// 返回值键 = 头像区域 id（如 `left_pet_1_avatar`）；等于命中随机槽的集合。
fn detect_question_exclusions(roi_regions: &[RoiRegionInput]) -> HashMap<String, QueryExclusionRect> {
    // 头像区域索引（id → 区域，含屏幕坐标），供几何交叠换算。
    let avatar_ids: HashMap<&str, &RoiRegionInput> = roi_regions
        .iter()
        .filter(|r| r.id.ends_with("_avatar"))
        .map(|r| (r.id.as_str(), r))
        .collect();

    let mut exclusions: HashMap<String, QueryExclusionRect> = HashMap::new();
    for region in roi_regions {
        // 仅处理问号角标区域（left_pet_1_question / right_pet_1_question）。
        let Some(base) = region.id.strip_suffix("_question") else {
            continue;
        };
        let avatar_id = format!("{base}_avatar");
        let Some(avatar) = avatar_ids.get(avatar_id.as_str()) else {
            continue;
        };
        if region.rgba.is_empty() || region.width == 0 || region.height == 0 {
            continue;
        }
        let stats = detect_question_mark(&region.rgba, region.width, region.height);
        if !stats.is_question_mark {
            continue; // 非随机精灵角标（或标定未框进问号），不剔除、不认定随机槽。
        }
        // 问号区域屏幕矩形 [qx0,qy0..qx1,qy1] 与头像区域屏幕矩形 [ax0,ay0..ax1,ay1] 求交叠，
        // 再换算为头像本地坐标（含端点，闭区间）。
        let qx0 = region.screen_x as i64;
        let qy0 = region.screen_y as i64;
        let qx1 = qx0 + i64::from(region.width) - 1;
        let qy1 = qy0 + i64::from(region.height) - 1;
        let ax0 = avatar.screen_x as i64;
        let ay0 = avatar.screen_y as i64;
        let ax1 = ax0 + i64::from(avatar.width) - 1;
        let ay1 = ay0 + i64::from(avatar.height) - 1;
        let x0 = qx0.max(ax0) - ax0;
        let y0 = qy0.max(ay0) - ay0;
        let x1 = qx1.min(ax1) - ax0;
        let y1 = qy1.min(ay1) - ay0;
        if x1 < x0 || y1 < y0 {
            continue; // 无交叠，无法换算（标定漂移），跳过剔除。
        }
        eprintln!(
            "[loy_showdown_recog] 随机槽检测: id={} base={} size={}x{} black={:.3} white={:.3} \
             -> avatar={} excl=({},{})-({},{})",
            region.id, base, region.width, region.height, stats.black_ratio, stats.white_ratio,
            avatar_id, x0, y0, x1, y1
        );
        exclusions.insert(
            avatar_id,
            QueryExclusionRect {
                x0: x0 as u32,
                y0: y0 as u32,
                x1: x1 as u32,
                y1: y1 as u32,
            },
        );
    }
    exclusions
}

/// 随机槽名称反查：在模板库中查找与给定名称一致的模板（随机精灵昵称 = 真实精灵名）。
///
/// 返回 `(pet_name, form_name)`。**仅随机槽启用**（用户硬规定：普通槽昵称是玩家自定义昵称，
/// 可能被改名迷惑对手，不可信，故普通槽名称不参与识别）。命中即视为该名称对应的真实精灵。
///
/// 形态口径（2026-10-25，CORR-RECOG-003/004）：
/// - 名称可携带括注形态（如「鸭吉吉（燃了鸭）」）→ 括注命中该精灵已知形态时直接采用；
/// - 同名命中多个**不同**形态且名称未指明 → 形态返回空串（不可判定），
///   **禁止**用 `find` 的首条模板形态冒充真值（多形态精灵会随机报一个形态）。
fn lookup_template_by_name(
    same_source: &[AvatarTemplate],
    masked: &[MaskedAvatarTemplate],
    name: &str,
) -> Option<(String, String)> {
    let name = name.trim();
    if name.is_empty() {
        return None;
    }

    // ① 先按完整名称精确匹配（防止 pet_name 本身含括注的条目被误拆）。
    if let Some((base, forms)) = collect_forms_by_name(same_source, masked, name) {
        return Some((base, pick_form(&forms, None)));
    }

    // ② 未命中 → 拆出括注形态后按基名匹配（随机槽显示名 = 真实精灵名，部分带形态括注）。
    let (base_name, hinted_form) = split_parenthesized_form(name);
    if base_name == name {
        return None;
    }
    let (base, forms) = collect_forms_by_name(same_source, masked, &base_name)?;
    Some((base, pick_form(&forms, hinted_form.as_deref())))
}

/// 汇总两个模板池中同名条目的形态（去重，保持首次出现顺序）。
fn collect_forms_by_name(
    same_source: &[AvatarTemplate],
    masked: &[MaskedAvatarTemplate],
    name: &str,
) -> Option<(String, Vec<String>)> {
    let mut forms: Vec<String> = Vec::new();
    let mut hit = false;
    let mut push = |form: &str| {
        hit = true;
        if !forms.iter().any(|f| f == form) {
            forms.push(form.to_string());
        }
    };
    for t in same_source.iter().filter(|t| t.pet_name == name) {
        push(t.form.as_str());
    }
    for t in masked.iter().filter(|t| t.pet_name == name) {
        push(t.form.as_str());
    }
    hit.then(|| (name.to_string(), forms))
}

/// 形态决策：括注形态已知则采用；否则仅当形态唯一（含唯一的默认形态 `""`）时采用，
/// 多形态并存返回空串表示「不可判定」。
fn pick_form(forms: &[String], hinted: Option<&str>) -> String {
    if let Some(hint) = hinted {
        if forms.iter().any(|f| f == hint) {
            return hint.to_string();
        }
    }
    if forms.len() == 1 {
        return forms[0].clone();
    }
    String::new()
}

/// 拆出名称末尾的括注形态：`鸭吉吉（燃了鸭）` → (`鸭吉吉`, `燃了鸭`)。
/// 同时兼容全角/半角括号；无括注时原样返回且 hint 为 None。
fn split_parenthesized_form(name: &str) -> (String, Option<String>) {
    let trimmed = name.trim();
    let (close, open) = if trimmed.ends_with('）') {
        ('）', '（')
    } else if trimmed.ends_with(')') {
        (')', '(')
    } else {
        return (trimmed.to_string(), None);
    };
    let body = &trimmed[..trimmed.len() - close.len_utf8()];
    let Some(pos) = body.rfind(open) else {
        return (trimmed.to_string(), None);
    };
    let base = body[..pos].trim();
    let form = body[pos + open.len_utf8()..].trim();
    if base.is_empty() || form.is_empty() {
        return (trimmed.to_string(), None);
    }
    (base.to_string(), Some(form.to_string()))
}

/// 本局候选白名单（识别链预筛，悬浮助手 §5.3）。
///
/// 由 App 侧从「本局开局真值精灵」构建并下传，把头像匹配限制在本局实际上场的精灵集合内，
/// 修复「首发确认页 / 对局帧混入未上场精灵」现象（现象③）。
/// 匹配键为 `(pet_name, form_name)` 两项**同时**匹配——纯 pHash 无法区分同精灵多形态
/// （`head_template_index.json` 中部分非默认形态与默认形态 phash 完全相同）。
///
/// **分区隔离**：`my_team` 仅用于 `left_` / `my_` 前缀区域，`enemy_team` 仅用于
/// `right_` / `enemy_` 前缀区域；某一分区列表为空时该分区回退全量匹配（向后兼容）。
#[derive(Debug, Clone, Default)]
pub struct RecognitionWhitelist {
    /// 我方分区允许的 `(pet_name, form_name)` 集合。
    pub my_team: Vec<(String, String)>,
    /// 敌方分区允许的 `(pet_name, form_name)` 集合。
    pub enemy_team: Vec<(String, String)>,
}

impl RecognitionWhitelist {
    /// 两侧均为空 → 等价于「未设置白名单」，调用方应沿用全量匹配。
    pub fn is_empty(&self) -> bool {
        self.my_team.is_empty() && self.enemy_team.is_empty()
    }
}

/// 按分区白名单一次性预筛三套模板池（同源 / 掩码 / head_big）。
///
/// 在**候选生成 / NCC 计算之前**过滤，避免命中非白名单更高分精灵后事后过滤直接丢精灵。
/// 返回 `None` 表示该分区白名单为空 → 调用方沿用全量模板（向后兼容）。
///
/// ## 形态口径降级（2026-09-12）
///
/// 白名单的 `form` 来自 App 真值（Android 取种子库 `pet_forms.csv` 的 `form_name`），
/// 而模板索引把「主形态」的 `form` 记为 `""`（如化蝶：种子名 = `平常的样子` / 索引 = `""`）。
/// 原实现按 `(pet_name, form)` 精确匹配 → 这 29 只「主形态具名」精灵的候选池被过滤为**空**，
/// 该精灵整局**静默不可识别**（不报错、无候选）。
///
/// 现改为：某条白名单条目的 `form` 在该池内**无任何模板命中**时，降级为「保留该精灵全部形态」；
/// 有精确命中时仍严格限定该形态（空 `form` 精确匹配空 `form` 的既有语义不变）。
/// 即：`an == n && (af == f || 该池内不存在 (an, af))`。
fn filter_template_pools_by_whitelist(
    same_source: &[AvatarTemplate],
    masked: &[MaskedAvatarTemplate],
    head_big: &[AvatarTemplate],
    allowed: &[(String, String)],
) -> Option<(Vec<AvatarTemplate>, Vec<MaskedAvatarTemplate>, Vec<AvatarTemplate>)> {
    if allowed.is_empty() {
        return None;
    }
    // 逐池建立「实际存在的 (pet_name, form) 键」集合，用于判定某条白名单的 form 是否可用。
    let same_keys: HashSet<(&str, &str)> = same_source
        .iter()
        .map(|t| (t.pet_name.as_str(), t.form.as_str()))
        .collect();
    let masked_keys: HashSet<(&str, &str)> = masked
        .iter()
        .map(|t| (t.pet_name.as_str(), t.form.as_str()))
        .collect();
    let head_big_keys: HashSet<(&str, &str)> = head_big
        .iter()
        .map(|t| (t.pet_name.as_str(), t.form.as_str()))
        .collect();

    // `keys` 为该池的可用键集合；form 无精确命中 → 视为「不限定形态」放行该精灵全部形态。
    let keep = |keys: &HashSet<(&str, &str)>, n: &str, f: &str| {
        allowed
            .iter()
            .any(|(an, af)| an == n && (af == f || !keys.contains(&(an.as_str(), af.as_str()))))
    };
    Some((
        same_source
            .iter()
            .filter(|t| keep(&same_keys, &t.pet_name, &t.form))
            .cloned()
            .collect(),
        masked
            .iter()
            .filter(|t| keep(&masked_keys, &t.pet_name, &t.form))
            .cloned()
            .collect(),
        head_big
            .iter()
            .filter(|t| keep(&head_big_keys, &t.pet_name, &t.form))
            .cloned()
            .collect(),
    ))
}

/// 识别管线编排器。
pub struct RecognitionPipeline {
    phash_matcher: PhashMatcher,
    scene_detector: SceneDetector,
    /// 同源头像模板列表。
    pub same_source_templates: Vec<AvatarTemplate>,
    /// head_big 兜底模板列表。
    pub head_big_templates: Vec<AvatarTemplate>,
    /// 掩码模板列表（ADR-033 Phase 2 资源模板，灰度+掩码双通道）。
    pub masked_templates: Vec<MaskedAvatarTemplate>,
    /// 是否启用掩码匹配路径（ADR §5.2 回滚：`use_masked=false` 时退回纯同源路径）。
    pub use_masked: bool,
}

impl RecognitionPipeline {
    pub fn new() -> Self {
        Self {
            phash_matcher: PhashMatcher::new(),
            scene_detector: SceneDetector,
            same_source_templates: vec![],
            head_big_templates: vec![],
            masked_templates: vec![],
            use_masked: false,
        }
    }

    /// 加载预计算数据。
    pub fn load_data(&mut self, phash_db_path: &str) -> Result<(), String> {
        self.phash_matcher.load_database(phash_db_path)
    }

    /// 设置同源模板列表。
    pub fn set_same_source_templates(&mut self, templates: Vec<AvatarTemplate>) {
        self.same_source_templates = templates;
    }

    /// 设置 head_big 兜底模板列表。
    pub fn set_head_big_templates(&mut self, templates: Vec<AvatarTemplate>) {
        self.head_big_templates = templates;
    }

    /// 设置是否启用掩码匹配路径（ADR §5.2：`use_masked=false` 时退回纯同源路径）。
    pub fn set_use_masked(&mut self, use_masked: bool) {
        self.use_masked = use_masked;
    }

    /// 从生成的掩码模板数据文件加载掩码模板（ADR-033 Phase 2）。
    ///
    /// [index_json] `head-templates_template_index.json` 的完整内容（JSON 字符串）。
    /// [bin_data] `head-templates_templates.bin` 的完整内容；每模板 4608 字节 =
    /// 前 2304 字节灰度 + 后 2304 字节掩码（0/255，连续存储）。
    /// 索引每条目含 `offset`/`length`（指向 4608 字节模板）与 `colorFingerprint`
    /// （12-bin 色相直方图，用于两级定位的颜色指纹粗筛）。
    ///
    /// 返回加载的模板数量。
    pub fn load_masked_templates_from_bytes(
        &mut self,
        index_json: &str,
        bin_data: &[u8],
    ) -> Result<usize, String> {
        #[derive(serde::Deserialize)]
        struct MaskedTemplateIndexEntry {
            #[serde(rename = "petName")]
            pet_name: String,
            form: String,
            phash: String,
            offset: usize,
            length: usize,
            #[serde(rename = "colorFingerprint")]
            color_fingerprint: [f64; 12],
        }

        #[derive(serde::Deserialize)]
        struct MaskedTemplateIndex {
            #[serde(rename = "templateSize")]
            template_size: u32,
            entries: Vec<MaskedTemplateIndexEntry>,
        }

        let index: MaskedTemplateIndex = serde_json::from_str(index_json)
            .map_err(|e| format!("Failed to parse masked template index: {e}"))?;

        if index.template_size != 48 {
            return Err(format!(
                "Expected masked template_size=48, got {}",
                index.template_size
            ));
        }

        let mut templates = Vec::with_capacity(index.entries.len());

        for entry in &index.entries {
            let end = entry.offset + entry.length;
            if end > bin_data.len() {
                return Err(format!(
                    "Masked template {} offset {} + length {} exceeds bin_data size {}",
                    entry.pet_name, entry.offset, entry.length, bin_data.len()
                ));
            }

            let chunk = &bin_data[entry.offset..end];
            let half = chunk.len() / 2;
            let gray_data = chunk[..half].to_vec();
            let mask_data = chunk[half..].to_vec();
            let phash = u64::from_str_radix(&entry.phash, 16)
                .map_err(|e| format!("Invalid phash hex '{}': {e}", entry.phash))?;

            templates.push(MaskedAvatarTemplate {
                pet_name: entry.pet_name.clone(),
                form: entry.form.clone(),
                phash,
                gray_data,
                mask_data,
                color_fingerprint: entry.color_fingerprint,
            });
        }

        self.masked_templates = templates;
        Ok(index.entries.len())
    }

    /// **合并**附加样本索引（识别域训练闭环 M3 产物：`head-templates_template_extra_v*.json|bin`）。
    ///
    /// 语义（设计文档 §4 阶段 C/E）：
    /// - **基础索引不动**，附加条目**追加**到 `masked_templates` 尾部（作为额外同源模板参与匹配）；
    /// - 条目契约与基础索引同构（`petName/form/phash/offset/length/colorFingerprint`），
    ///   `colorFingerprint` **缺失的条目一律跳过并计入 `skipped`**（颜色指纹用于粗筛，
    ///   缺指纹无法参与预筛，宁可不用也不拿近似值污染——L1-019）；
    /// - 任一步失败（JSON 非法 / templateSize≠48 / 长度不符 / 越界）⇒ 返回 `Err`，
    ///   **调用方应忽略附加索引**并保留已加载的基础索引（安全降级）；
    /// - 返回 `(merged, skipped)`：实际合并条数与因缺指纹被跳过的条数。
    pub fn merge_masked_templates_from_bytes(
        &mut self,
        extra_index_json: &str,
        extra_bin_data: &[u8],
    ) -> Result<(usize, usize), String> {
        #[derive(serde::Deserialize)]
        struct ExtraEntry {
            #[serde(rename = "petName", default)]
            pet_name: String,
            #[serde(default)]
            form: String,
            phash: String,
            offset: usize,
            length: usize,
            #[serde(rename = "colorFingerprint", default)]
            color_fingerprint: Option<[f64; 12]>,
        }

        #[derive(serde::Deserialize)]
        struct ExtraIndex {
            #[serde(rename = "templateSize", default)]
            template_size: u32,
            entries: Vec<ExtraEntry>,
        }

        let index: ExtraIndex = serde_json::from_str(extra_index_json)
            .map_err(|e| format!("parse extra masked template index failed: {e}"))?;
        if index.template_size != 48 {
            return Err(format!(
                "extra index templateSize={} != 48",
                index.template_size
            ));
        }

        let mut merged = 0usize;
        let mut skipped = 0usize;
        for entry in &index.entries {
            let Some(fp) = entry.color_fingerprint else {
                // 无指纹：跳过（不猜）——产物缺 colorFingerprint 时条目不会生效
                skipped += 1;
                continue;
            };
            let end = entry.offset + entry.length;
            if end > extra_bin_data.len() {
                return Err(format!(
                    "extra template {} offset {} + length {} exceeds bin size {}",
                    entry.pet_name,
                    entry.offset,
                    entry.length,
                    extra_bin_data.len()
                ));
            }
            let chunk = &extra_bin_data[entry.offset..end];
            if chunk.len() < 2 {
                return Err(format!("extra template {} chunk too small", entry.pet_name));
            }
            let half = chunk.len() / 2;
            let phash = u64::from_str_radix(&entry.phash, 16)
                .map_err(|e| format!("invalid extra phash '{}': {e}", entry.phash))?;
            self.masked_templates.push(MaskedAvatarTemplate {
                pet_name: entry.pet_name.clone(),
                form: entry.form.clone(),
                phash,
                gray_data: chunk[..half].to_vec(),
                mask_data: chunk[half..].to_vec(),
                color_fingerprint: fp,
            });
            merged += 1;
        }
        Ok((merged, skipped))
    }

    /// 从文件路径加载掩码模板数据。
    ///
    /// [index_path] `head-templates_template_index.json` 的路径。
    /// [bin_path] `head-templates_templates.bin` 的路径。
    pub fn load_masked_templates_from_files(
        &mut self,
        index_path: &str,
        bin_path: &str,
    ) -> Result<usize, String> {
        let index_json = std::fs::read_to_string(index_path)
            .map_err(|e| format!("Failed to read masked template index: {e}"))?;
        let bin_data = std::fs::read(bin_path)
            .map_err(|e| format!("Failed to read masked template bin: {e}"))?;
        self.load_masked_templates_from_bytes(&index_json, &bin_data)
    }

    /// 从生成的模板数据文件加载模板。
    ///
    /// [index_json] `head_template_index.json` 的完整内容（JSON 字符串）。
    /// [bin_data] `head_templates.bin` 的完整内容（48x48 灰度数据连续存储）。
    ///
    /// 返回加载的模板数量。
    pub fn load_templates_from_bytes(&mut self, index_json: &str, bin_data: &[u8]) -> Result<usize, String> {
        #[derive(serde::Deserialize)]
        struct TemplateIndexEntry {
            #[serde(rename = "petName")]
            pet_name: String,
            form: String,
            phash: String,
            offset: usize,
            length: usize,
        }

        #[derive(serde::Deserialize)]
        struct TemplateIndex {
            #[serde(rename = "templateSize")]
            template_size: u32,
            entries: Vec<TemplateIndexEntry>,
        }

        let index: TemplateIndex = serde_json::from_str(index_json)
            .map_err(|e| format!("Failed to parse template index: {e}"))?;

        if index.template_size != 48 {
            return Err(format!("Expected template_size=48, got {}", index.template_size));
        }

        let mut templates = Vec::with_capacity(index.entries.len());

        for entry in &index.entries {
            let end = entry.offset + entry.length;
            if end > bin_data.len() {
                return Err(format!(
                    "Template {} offset {} + length {} exceeds bin_data size {}",
                    entry.pet_name, entry.offset, entry.length, bin_data.len()
                ));
            }

            let gray_data = bin_data[entry.offset..end].to_vec();
            let phash = u64::from_str_radix(&entry.phash, 16)
                .map_err(|e| format!("Invalid phash hex '{}': {e}", entry.phash))?;

            templates.push(AvatarTemplate {
                pet_name: entry.pet_name.clone(),
                form: entry.form.clone(),
                phash,
                gray_data,
            });
        }

        self.same_source_templates = templates;
        Ok(index.entries.len())
    }

    /// 从文件路径加载模板数据。
    ///
    /// [index_path] `head_template_index.json` 的路径。
    /// [bin_path] `head_templates.bin` 的路径。
    pub fn load_templates_from_files(&mut self, index_path: &str, bin_path: &str) -> Result<usize, String> {
        let index_json = std::fs::read_to_string(index_path)
            .map_err(|e| format!("Failed to read template index: {e}"))?;
        let bin_data = std::fs::read(bin_path)
            .map_err(|e| format!("Failed to read template bin: {e}"))?;
        self.load_templates_from_bytes(&index_json, &bin_data)
    }

    /// 单侧候选池预筛（公开入口）。
    ///
    /// 与 [`Self::recognize_lineup_v2`] 内部逐区域匹配前**同一实现**（[`filter_template_pools_by_whitelist`]），
    /// 供「按区域单点识别」入口与离线探针复用，禁止各入口各自复制过滤逻辑（L2-011）。
    /// 返回 `None` = 该侧无白名单 ⇒ 调用方沿用**全量**三套池（向后兼容）。
    pub fn filter_pools_for_side(
        &self,
        allowed: &[(String, String)],
    ) -> Option<(
        Vec<AvatarTemplate>,
        Vec<MaskedAvatarTemplate>,
        Vec<AvatarTemplate>,
    )> {
        filter_template_pools_by_whitelist(
            &self.same_source_templates,
            &self.masked_templates,
            &self.head_big_templates,
            allowed,
        )
    }

    /// **单区域头像识别**（按区域单点入口）。
    ///
    /// 与 [`Self::recognize_lineup_v2`] 的逐区域匹配**同函数、同池、同场景参数**
    /// （[`match_avatar_masked`] 掩码路径 → 退化时 [`match_avatar`] 同源/phash 路径），
    /// 差别仅在入参粒度：本入口收「已裁好的单区域 RGBA」，不持整屏、不做段位/问号/场景判定。
    ///
    /// [allowed] 该区域所属**侧**的白名单（`(pet_name, form_name)`；空 = 全量匹配）。
    /// 返回 [`AvatarMatchResult`]：`confidence` 为 NCC 分，`from_same_source` 区分
    /// 「同源/掩码池命中」与「head_big 兜底命中」，`top_candidates` 供调用方降级展示与取样。
    ///
    /// ✅ 符合 L1-003（匹配规则唯一实现）/ L1-016（隔离变化点：新增入口不改既有 v2 行为）
    pub fn recognize_avatar_region(        &self,
        rgba: &[u8],
        width: u32,
        height: u32,
        allowed: &[(String, String)],
    ) -> AvatarMatchResult {
        if width == 0 || height == 0 || rgba.is_empty() {
            return AvatarMatchResult {
                pet_name: String::new(),
                form: String::new(),
                confidence: 0.0,
                from_same_source: false,
                success: false,
                top_candidates: vec![],
            };
        }
        // 白名单为 Some 时用其过滤后的池（与 v2 逐区域路径同池），None = 全量池。
        let filtered = self.filter_pools_for_side(allowed);
        let (same_source, masked, head_big) = match &filtered {
            Some((s, m, h)) => (s.as_slice(), m.as_slice(), h.as_slice()),
            None => (
                self.same_source_templates.as_slice(),
                self.masked_templates.as_slice(),
                self.head_big_templates.as_slice(),
            ),
        };
        if self.use_masked && !masked.is_empty() {
            match_avatar_masked(
                rgba,
                width,
                height,
                masked,
                same_source,
                head_big,
                &MaskedSceneParams::default(),
                None,
            )
        } else {
            let query_gray_48 = region_rgba_to_gray_48(rgba, width, height);
            match_avatar(&query_gray_48, 0, same_source, head_big)
        }
    }

    /// 执行完整识别管线（全局 OCR 文本模式）。
    ///
    /// [screenshot_bytes] RGBA8888 截图字节数组。
    /// [width] 截图宽度。
    /// [height] 截图高度。
    /// [ocr_text] OCR 识别出的完整文本内容。
    /// [in_battle] 对局上下文门禁（透传 [SceneDetector::detect_with_regions]，防结算误判）。
    pub fn recognize(
        &self,
        screenshot_bytes: &[u8],
        width: u32,
        height: u32,
        ocr_text: &str,
        in_battle: bool,
    ) -> LineupResult {
        let region_texts = HashMap::<&str, &str>::new();
        self.recognize_with_regions(
            screenshot_bytes,
            width,
            height,
            ocr_text,
            &region_texts,
            &[],
            in_battle,
        )
    }

    /// 执行完整识别管线（带区域定义和区域 OCR 结果）。
    ///
    /// [screenshot_bytes] RGBA8888 截图字节数组。
    /// [width] 截图宽度。
    /// [height] 截图高度。
    /// [ocr_text] OCR 识别出的完整文本内容。
    /// [region_texts] 区域 OCR 结果（键为区域 ID，值为该区域 OCR 文本）。
    /// [regions] 区域定义列表（头像区域坐标）。
    /// [in_battle] 对局上下文门禁（透传 `detect_with_regions`，防结算误判）。
    pub fn recognize_with_regions(
        &self,
        screenshot_bytes: &[u8],
        width: u32,
        height: u32,
        ocr_text: &str,
        region_texts: &HashMap<&str, &str>,
        regions: &[RegionDef],
        in_battle: bool,
    ) -> LineupResult {
        // 1. 场景检测
        let scene = self
            .scene_detector
            .detect_with_regions(ocr_text, region_texts, width, height, in_battle);

        // 1.5 段位检测（§4.2）：仅首发确认页按右侧头像区是否纯背景判定。
        let tier = detect_tier(scene, screenshot_bytes, width, height, regions);

        // 2. 逐区域识别
        let mut my_team = Vec::new();
        let mut enemy_team = Vec::new();
        let mut total_confidence = 0.0_f64;
        let mut region_count = 0u32;

        // 性能优化（2026-08-27）：颜色指纹只依赖整张截图，计算一次提出循环外；
        // 原实现放在 region 循环体内，12 个槽位会对约 1200x2595 的全图逐像素扫描
        // 12 遍而结果完全相同（纯浪费约 11 次全图遍历）。
        let color_fp_shared = if screenshot_bytes.is_empty() || width == 0 || height == 0 {
            None
        } else {
            Some(compute_color_fingerprint(screenshot_bytes, width, height))
        };

        for region in regions {
            if screenshot_bytes.is_empty() || width == 0 || height == 0 {
                continue;
            }

            // 大师以下门控（2026-08-30）：首发确认页敌方阵容不可见，敌方头像区为纯背景。
            // 此时跳过 right_/enemy_ 前缀区域的模板匹配，避免对纯背景产假阳性精灵
            // （表现为随机占位精灵，如「乌拉塔/伊兰龙/丢丢」）。我方区域不受影响。
            if tier == Tier::MasterBelow
                && (region.id.starts_with("right_") || region.id.starts_with("enemy_"))
            {
                continue;
            }

            // 执行头像匹配：`use_masked` 且已加载掩码模板时走掩码路径（ADR-033 Phase 2），
            // 否则退回纯同源 pHash/NCC 路径（ADR §5.2 回滚与降级）。
            let match_result = if self.use_masked && !self.masked_templates.is_empty() {
                let crop_rgba = crop_region_rgba(
                    screenshot_bytes,
                    width,
                    height,
                    region.x,
                    region.y,
                    region.w,
                    region.h,
                );
                match_avatar_masked(
                    &crop_rgba,
                    region.w,
                    region.h,
                    &self.masked_templates,
                    &self.same_source_templates,
                    &self.head_big_templates,
                    &MaskedSceneParams::default(),
                    None, // v1 整屏路径无问号角标区域，不做 query 侧剔除
                )
            } else {
                let query_gray_48 = crop_avatar_to_gray_48(
                    screenshot_bytes,
                    width,
                    height,
                    region.x,
                    region.y,
                    region.w,
                    region.h,
                );
                match_avatar(
                    &query_gray_48,
                    0, // 内部计算 pHash
                    &self.same_source_templates,
                    &self.head_big_templates,
                )
            };

            // 构建 RecognizedPet
            // 由头像区域 ID 派生名称区域 key（left_pet_1_avatar → left_pet_1_name），
            // 从 region_texts 取该区域 OCR 文本作为自定义显示名（游戏内可自改精灵名）。
            let name_key = region
                .id
                .strip_suffix("_avatar")
                .map(|base| format!("{base}_name"));
            let display_name: Option<String> = name_key
                .as_deref()
                .and_then(|k| region_texts.get(k).copied())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);

            let pet = RecognizedPet {
                form_id: 0, // 数字 id 由 App 侧种子库按 form_name 反查（防双真相，见结构体注释）
                pet_name: match_result.pet_name.clone(),
                form_name: match_result.form.clone(),
                display_name,
                // v1 全屏路径无 `_question` 区域像素判定 → 随机槽不标注（保持 v1 行为，
                // 随机槽由 App 侧手动标注兜底；v2 ROI 路径才透传随机信号，见 L884 构造点）。
                is_random: false,
                skills: vec![],
                hp_percent: None,
                color_fingerprint: color_fp_shared.clone(),
                confidence: match_result.confidence,
                matched_pool: MatchedPool::from_match_result(&match_result),
            };

            // 根据区域 ID 前缀区分左右
            if region.id.starts_with("left_") || region.id.starts_with("my_") {
                my_team.push(pet);
            } else if region.id.starts_with("right_") || region.id.starts_with("enemy_") {
                enemy_team.push(pet);
            }

            total_confidence += match_result.confidence;
            region_count += 1;
        }

        let avg_confidence = if region_count > 0 {
            total_confidence / region_count as f64
        } else {
            0.0
        };

        // 全字段对齐：将输入的区域 OCR 文本映射转为 owned，供 result.json 输出 / 标定反查。
        let region_texts_owned: HashMap<String, String> = region_texts
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();

        LineupResult {
            my_team,
            enemy_team,
            scene_type: scene,
            tier,
            confidence: avg_confidence,
            region_texts: region_texts_owned,
        }
    }

    /// 场景检测（V2，ADR-034 §3.1 / D10：region 标签化文本，不依赖整屏 RGBA）。
    ///
    /// 仅做场景检测：用 [`build_region_texts`] 从区域输入抽取非空 OCR 文本，
    /// 交 [`SceneDetector::detect_with_regions`] 判定。[`ocr_text`] 为完整 OCR 文本兜底。
    /// [`in_battle`] 为对局上下文门禁（结算分支仅在为真时采信）。
    pub fn recognize_scene_v2(
        &self,
        roi_regions: &[RoiRegionInput],
        ocr_text: &str,
        in_battle: bool,
    ) -> SceneType {
        let region_texts = build_region_texts(roi_regions);
        self.scene_detector
            .detect_with_regions(ocr_text, &region_texts, 0, 0, in_battle)
    }

    /// 执行完整识别管线（V2，ADR-034 §3.1 / D10：无整屏 RGBA，改用区域子图像素）。
    ///
    /// Android 侧已完成「早期裁剪 + 区域 OCR」：每 [`RoiRegionInput`] 携带实际子图
    /// RGBA 像素、OCR 文本与置信度。Rust 不再持有整屏截图，仅逐区域做头像匹配
    /// （D3：预处理与匹配算法下沉 Rust Core；裁剪留在 Android 侧）。
    ///
    /// 与 v1 [`recognize_with_regions`] 输出契约一致（[`LineupResult`]，字段不变）：
    /// - 场景检测：`build_region_texts` + `detect_with_regions`
    /// - 段位检测：`detect_tier_v2`（复用区域子图像素判定 §4.2）
    /// - 逐区域匹配：`id` 含 `avatar` 的区域参与头像匹配（含同源 / 掩码路径）
    /// - 显示名：从 `*_name` 区域 OCR 文本取（由 `avatar` 区域 id 派生）
    /// - MasterBelow 门控：首发确认页敌方不可见，跳过 `right_` / `enemy_` 前缀
    /// - 白名单预筛：`whitelist` 非空时按分区（左/我方、右/敌方）在匹配前过滤模板池
    ///
    /// [`in_battle`] 为对局上下文门禁（透传 `detect_with_regions`，防结算误判）。
    pub fn recognize_lineup_v2(
        &self,
        roi_regions: &[RoiRegionInput],
        ocr_text: &str,
        whitelist: Option<&RecognitionWhitelist>,
        in_battle: bool,
    ) -> LineupResult {
        // 1. 场景检测 + 段位检测（复用区域子图像素，无需整屏）。
        let region_texts = build_region_texts(roi_regions);
        let scene = self
            .scene_detector
            .detect_with_regions(ocr_text, &region_texts, 0, 0, in_battle);
        let tier = detect_tier_v2(scene, roi_regions);

        // 2a. 随机精灵问号角标检测：识别 `_question` 区域，命中「黑底白问号」者换算成
        // 头像本地坐标剔除矩形。返回值键 = 命中随机槽的头像 id（如 left_pet_1_avatar），
        // 供后续：① `match_avatar_masked` 剔除问号像素；② 仅随机槽启用名称反查。
        let question_exclusions = detect_question_exclusions(roi_regions);

        // 2a-2. 白名单分区预筛（悬浮助手 §5.3）：非空白名单时，按分区在**匹配前**把三套模板池
        // 过滤为 `(pet_name, form_name)` 命中的子集（我方 → my_team，敌方 → enemy_team）；
        // 某分区列表为空 → 返回 None，该分区沿用全量（向后兼容）。
        let my_pool = whitelist.and_then(|w| {
            filter_template_pools_by_whitelist(
                &self.same_source_templates,
                &self.masked_templates,
                &self.head_big_templates,
                &w.my_team,
            )
        });
        let enemy_pool = whitelist.and_then(|w| {
            filter_template_pools_by_whitelist(
                &self.same_source_templates,
                &self.masked_templates,
                &self.head_big_templates,
                &w.enemy_team,
            )
        });

        // 2. 逐头像区域匹配。V2 的区域输入集合同时含文本区域（*_name / skill_* /
        // battle_flag_*），仅 `id` 含 `avatar` 的区域参与头像匹配，其余只贡献 OCR 文本。
        let mut my_team = Vec::new();
        let mut enemy_team = Vec::new();
        let mut total_confidence = 0.0_f64;
        let mut region_count = 0u32;

        for region in roi_regions {
            if !region.id.contains("avatar") {
                continue;
            }
            if region.rgba.is_empty() || region.width == 0 || region.height == 0 {
                continue;
            }

            // 大师以下门控（2026-08-30）：首发确认页敌方阵容不可见，右方头像区为纯背景，
            // 跳过 right_/enemy_ 前缀的模板匹配，避免对纯背景产假阳性精灵（与 v1 一致）。
            if tier == Tier::MasterBelow
                && (region.id.starts_with("right_") || region.id.starts_with("enemy_"))
            {
                continue;
            }

            // 随机槽问号剔除：若该头像槽命中「黑底白问号」角标，取其在头像本地坐标的
            // 剔除矩形，从查询图抠掉问号像素，避免污染颜色指纹与显著性定位导致形态匹配失败。
            // 非随机槽为 None，不剔除（常规精灵头像无问号角标）。
            let query_exclusion = question_exclusions.get(&region.id).copied();

            // 选用本区域的三套模板池（白名单分区隔离）：左/我方前缀 → my_pool；
            // 右/敌方前缀 → enemy_pool；该分区白名单为空（None）→ 沿用全量 `self.*`。
            let active_pool = if region.id.starts_with("left_") || region.id.starts_with("my_") {
                my_pool.as_ref()
            } else if region.id.starts_with("right_") || region.id.starts_with("enemy_") {
                enemy_pool.as_ref()
            } else {
                None
            };
            let (same_source_templates, masked_templates, head_big_templates): (
                &[AvatarTemplate],
                &[MaskedAvatarTemplate],
                &[AvatarTemplate],
            ) = match active_pool {
                Some((s, m, h)) => (s.as_slice(), m.as_slice(), h.as_slice()),
                None => (
                    self.same_source_templates.as_slice(),
                    self.masked_templates.as_slice(),
                    self.head_big_templates.as_slice(),
                ),
            };

            // TEMP-DIAG: 区域标识（AVATAR_MATCH_DIAG=1），与 matcher 的 [match_diag] 交错配对。
            if std::env::var("AVATAR_MATCH_DIAG").is_ok() {
                eprintln!("[slot_diag] id={}", region.id);
            }

            // 执行头像匹配：`use_masked` 且已加载掩码模板时走掩码路径（ADR-033 Phase 2），
            // 否则退回纯同源 pHash/NCC 路径（ADR §5.2 回滚与降级）。
            let match_result = if self.use_masked && !masked_templates.is_empty() {
                match_avatar_masked(
                    &region.rgba,
                    region.width,
                    region.height,
                    masked_templates,
                    same_source_templates,
                    head_big_templates,
                    &MaskedSceneParams::default(),
                    query_exclusion,
                )
            } else {
                let query_gray_48 =
                    region_rgba_to_gray_48(&region.rgba, region.width, region.height);
                match_avatar(
                    &query_gray_48,
                    0, // 内部计算 pHash
                    same_source_templates,
                    head_big_templates,
                )
            };

            // 由头像区域 ID 派生名称区域 key（left_pet_1_avatar → left_pet_1_name），
            // 从区域文本映射取该区域 OCR 文本作为自定义显示名（游戏内可自改精灵名）。
            let name_key = region
                .id
                .strip_suffix("_avatar")
                .map(|base| format!("{base}_name"));
            let display_name: Option<String> = name_key
                .as_deref()
                .and_then(|k| region_texts.get(k).copied())
                .map(str::trim)
                .filter(|s| !s.is_empty())
                .map(str::to_string);

            // 随机槽名称反查（仅随机槽启用，遵守「命名不应当作为识别辅助」硬规定）：
            // 随机精灵的昵称 = 真实精灵名，可用 name 区域 OCR 文本在模板库反查 pet_name/form；
            // 非随机槽（常规精灵为玩家自定义昵称，不可信）一律以头像匹配结果为准。
            let is_random_slot = question_exclusions.contains_key(&region.id);
            let (pet_name, form_name) = if is_random_slot {
                let name_ocr = name_key
                    .as_deref()
                    .and_then(|k| region_texts.get(k).copied())
                    .map(str::trim)
                    .filter(|s| !s.is_empty());
                if let Some(name) = name_ocr {
                    if let Some((n, f)) = lookup_template_by_name(
                        same_source_templates,
                        masked_templates,
                        name,
                    ) {
                        eprintln!(
                            "[loy_showdown_recog] 随机槽名称反查: id={} name={} -> pet={} form={}",
                            region.id, name, n, f
                        );
                        (n, f)
                    } else {
                        (match_result.pet_name.clone(), match_result.form.clone())
                    }
                } else {
                    (match_result.pet_name.clone(), match_result.form.clone())
                }
            } else {
                (match_result.pet_name.clone(), match_result.form.clone())
            };

            let pet = RecognizedPet {
                form_id: 0, // 数字 id 由 App 侧种子库按 form_name 反查（防双真相，见结构体注释）
                pet_name,
                form_name,
                display_name,
                // v2 随机槽信号透传（2026-09-08）：问号角标命中 → is_random=true，
                // App 侧据此自动呈现「随机」、随机占位不入引擎、纠正样本标注随机类。
                is_random: is_random_slot,
                skills: vec![],
                hp_percent: None,
                color_fingerprint: None, // v2 无整屏，逐区域不做全局颜色指纹（避免复制整屏）
                confidence: match_result.confidence,
                matched_pool: MatchedPool::from_match_result(&match_result),
            };

            // 根据区域 ID 前缀区分左右
            if region.id.starts_with("left_") || region.id.starts_with("my_") {
                my_team.push(pet);
            } else if region.id.starts_with("right_") || region.id.starts_with("enemy_") {
                enemy_team.push(pet);
            }

            total_confidence += match_result.confidence;
            region_count += 1;
        }

        let avg_confidence = if region_count > 0 {
            total_confidence / region_count as f64
        } else {
            0.0
        };

        // 全字段对齐：将区域 OCR 文本映射转为 owned，供 result.json 输出 / 标定反查。
        let region_texts_owned: HashMap<String, String> = region_texts
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect();

        LineupResult {
            my_team,
            enemy_team,
            scene_type: scene,
            tier,
            confidence: avg_confidence,
            region_texts: region_texts_owned,
        }
    }
}

/// 场景类型 → 契约字符串（[`LineupResult`] JSON 的 `scene_type` 字段）。
pub fn scene_type_to_str(scene: SceneType) -> &'static str {
    match scene {
        SceneType::StarterSelect => "starter_select",
        SceneType::Battle4Skills => "battle_4skills",
        SceneType::Battle7Skills => "battle_7skills",
        SceneType::BattleResult => "battle_result",
        SceneType::Unknown => "unknown",
    }
}

/// 段位等级 → 契约字符串（[`LineupResult`] JSON 的 `tier` 字段）。
pub fn tier_to_str(tier: Tier) -> &'static str {
    match tier {
        Tier::MasterBelow => "master_below",
        Tier::MasterAbove => "master_above",
        Tier::Unknown => "unknown",
    }
}

/// [`LineupResult`] → 跨端 JSON 契约（字段固定，L1-012）。
///
/// 键：`my_team` / `enemy_team` / `scene_type` / `tier` / `confidence` / `region_texts`；
/// 每只精灵键：`form_id` / `pet_name` / `form_name` / `display_name` / `random` /
/// `skills` / `hp_percent` / `confidence`。
///
/// **为何落在 battle-ai**：v1/v2（Android 经 FFI）与桌面（经 wasm）**同一份**序列化实现，
/// 避免两处各写一份而漂移（L1-016 收敛不变量 / L2-011 禁止复制粘贴）。绑定层只做搬运
/// （FFI 直接调用本函数；wasm 同）。
pub fn lineup_result_to_json(result: &LineupResult) -> String {
    let team_json = |team: &[RecognizedPet]| -> Vec<serde_json::Value> {
        team.iter()
            .map(|pet| {
                serde_json::json!({
                    "form_id": pet.form_id,
                    "pet_name": pet.pet_name,
                    "form_name": pet.form_name,
                    "display_name": pet.display_name,
                    // v2 随机槽信号（2026-09-08）：true = 该槽命中问号角标（随机精灵占位）
                    "random": pet.is_random,
                    "skills": pet.skills,
                    "hp_percent": pet.hp_percent,
                    "confidence": pet.confidence,
                    // 命中来源池（2026-09-23 新增，**追加字段**，老消费方按 key 取用不受影响）：
                    // masked / same_source 为达阈值可信命中，head_big 为兜底猜测，none 为无候选。
                    "matched_pool": pet.matched_pool.as_str(),
                })
            })
            .collect()
    };

    serde_json::json!({
        "my_team": team_json(&result.my_team),
        "enemy_team": team_json(&result.enemy_team),
        "scene_type": scene_type_to_str(result.scene_type),
        "tier": tier_to_str(result.tier),
        "confidence": result.confidence,
        // 全字段对齐（2026-08-31）：输出任意区域 OCR 文本，供标定 / 评估反查。
        "region_texts": result.region_texts,
    })
    .to_string()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_pipeline_creation() {
        let pipeline = RecognitionPipeline::new();
        let result = pipeline.recognize(&[], 0, 0, "", false);
        assert_eq!(result.scene_type, SceneType::Unknown);
        assert!(result.my_team.is_empty());
        assert!(result.enemy_team.is_empty());
    }

    #[test]
    fn test_filter_template_pools_by_whitelist_dual_key() {
        let mk = |name: &str, form: &str| AvatarTemplate {
            pet_name: name.to_string(),
            form: form.to_string(),
            phash: 0,
            gray_data: vec![0u8; 2304],
        };
        let same = vec![
            mk("丢丢", ""),
            mk("丢丢", "沙地附近的样子"),
            mk("乌拉塔", ""),
        ];
        let masked: Vec<MaskedAvatarTemplate> = vec![];
        let head_big = vec![mk("小狮鹫", "崖间地的样子")];

        // 空白名单 → None（调用方沿用全量，向后兼容）
        assert!(filter_template_pools_by_whitelist(&same, &masked, &head_big, &[]).is_none());

        // 非空 → 仅保留 (pet_name, form_name) 同时命中的模板；未命中池不越权放行
        let allowed = vec![("丢丢".to_string(), "沙地附近的样子".to_string())];
        let (s, m, h) =
            filter_template_pools_by_whitelist(&same, &masked, &head_big, &allowed).unwrap();
        assert_eq!(s.len(), 1);
        assert_eq!(s[0].form, "沙地附近的样子");
        assert!(m.is_empty());
        assert!(h.is_empty());

        // 空 form 必须精确匹配空 form（不得误放行同名的非默认形态）
        let allowed_default = vec![("丢丢".to_string(), String::new())];
        let (s2, _, _) =
            filter_template_pools_by_whitelist(&same, &masked, &head_big, &allowed_default).unwrap();
        assert_eq!(s2.len(), 1);
        assert_eq!(s2[0].form, "");
    }

    /// 形态口径降级（2026-09-12）：白名单 form 在该池内无精确命中 → 保留该精灵全部形态。
    ///
    /// 复刻 P0 场景：生产传种子库具名（如 `平常的样子`），索引把主形态记为 `""`。
    #[test]
    fn test_filter_template_pools_by_whitelist_form_fallback() {
        let mk = |name: &str, form: &str| AvatarTemplate {
            pet_name: name.to_string(),
            form: form.to_string(),
            phash: 0,
            gray_data: vec![0u8; 2304],
        };
        let same = vec![
            mk("化蝶", ""),
            mk("化蝶", "林间地的样子"),
            mk("岚鸟", ""),
        ];
        let masked: Vec<MaskedAvatarTemplate> = vec![];
        let head_big: Vec<AvatarTemplate> = vec![];

        // 白名单 form 在池内无精确命中 → 降级放行该精灵全部形态（而非整只丢弃）。
        let allowed = vec![("化蝶".to_string(), "平常的样子".to_string())];
        let (s, _, _) =
            filter_template_pools_by_whitelist(&same, &masked, &head_big, &allowed).unwrap();
        assert_eq!(s.len(), 2, "应放行化蝶全部形态");
        assert!(s.iter().all(|t| t.pet_name == "化蝶"));

        // 降级只对「form 无精确命中」生效：另一精灵仍被排除。
        let allowed_mixed = vec![
            ("化蝶".to_string(), "平常的样子".to_string()),
            ("岚鸟".to_string(), "本来的样子".to_string()),
        ];
        let (s2, _, _) =
            filter_template_pools_by_whitelist(&same, &masked, &head_big, &allowed_mixed).unwrap();
        assert_eq!(s2.len(), 3);
    }

    #[test]
    fn test_recognition_whitelist_is_empty() {
        assert!(RecognitionWhitelist::default().is_empty());
        let wl = RecognitionWhitelist {
            my_team: vec![("丢丢".to_string(), String::new())],
            enemy_team: vec![],
        };
        assert!(!wl.is_empty());
    }

    #[test]
    fn test_pipeline_with_regions() {
        let pipeline = RecognitionPipeline::new();
        let mut region_texts = HashMap::new();

        let regions = vec![
            RegionDef {
                id: "left_pet_1_avatar".to_string(),
                x: 50, y: 100, w: 60, h: 60,
            },
            RegionDef {
                id: "right_pet_1_avatar".to_string(),
                x: 800, y: 100, w: 60, h: 60,
            },
        ];

        // 创建测试截图（纯灰色）
        let rgba = vec![128u8; 900 * 600 * 4];

        // 注意：不能向 region_texts 注入 skill_5_name —— classify_battle_skill_count 依据
        // "存在第 5 技能区域文本" 判 Battle7Skills；本用例目标为 4 技能（2026-08-25 修正，
        // 原用例注入 skill_5_name 却断言 Battle4Skills，自相矛盾）。
        let result = pipeline.recognize_with_regions(
            &rgba, 900, 600, "60级",
            &region_texts, &regions, false,
        );

        assert_eq!(result.scene_type, SceneType::Battle4Skills);
        assert_eq!(result.my_team.len(), 1);
        assert_eq!(result.enemy_team.len(), 1);
    }

    #[test]
    fn test_pipeline_starter_select() {
        let pipeline = RecognitionPipeline::new();
        let result = pipeline.recognize(&[], 0, 0, "确认首发", false);
        assert_eq!(result.scene_type, SceneType::StarterSelect);
    }

    #[test]
    fn test_detect_tier_master_below() {
        // 首发确认页 + 右侧头像区为纯背景（均匀灰色）→ 大师以下
        let regions = vec![RegionDef {
            id: "right_pet_1_avatar".to_string(),
            x: 800, y: 100, w: 60, h: 60,
        }];
        let rgba = vec![128u8; 900 * 600 * 4];
        let tier = detect_tier(SceneType::StarterSelect, &rgba, 900, 600, &regions);
        assert_eq!(tier, Tier::MasterBelow);
    }

    #[test]
    fn test_detect_tier_master_above() {
        // 首发确认页 + 右侧头像区显示精灵卡片（饱和色）→ 大师以上
        let mut rgba = vec![0u8; 900 * 600 * 4];
        // 在右区填充饱和红色
        for y in 100..160 {
            for x in 800..860 {
                let idx = (y * 900 + x) * 4;
                rgba[idx] = 200;
                rgba[idx + 1] = 30;
                rgba[idx + 2] = 20;
                rgba[idx + 3] = 255;
            }
        }
        let regions = vec![RegionDef {
            id: "right_pet_1_avatar".to_string(),
            x: 800, y: 100, w: 60, h: 60,
        }];
        let tier = detect_tier(SceneType::StarterSelect, &rgba, 900, 600, &regions);
        assert_eq!(tier, Tier::MasterAbove);
    }

    #[test]
    fn test_detect_tier_non_starter_unknown() {
        // 非首发场景 → 无法判定
        let regions = vec![RegionDef {
            id: "right_pet_1_avatar".to_string(),
            x: 800, y: 100, w: 60, h: 60,
        }];
        let rgba = vec![128u8; 900 * 600 * 4];
        let tier = detect_tier(SceneType::Battle4Skills, &rgba, 900, 600, &regions);
        assert_eq!(tier, Tier::Unknown);
    }

    #[test]
    fn test_detect_tier_no_right_region_unknown() {
        // 无右侧头像区域 → 无法判定
        let regions = vec![RegionDef {
            id: "left_pet_1_avatar".to_string(),
            x: 50, y: 100, w: 60, h: 60,
        }];
        let rgba = vec![128u8; 900 * 600 * 4];
        let tier = detect_tier(SceneType::StarterSelect, &rgba, 900, 600, &regions);
        assert_eq!(tier, Tier::Unknown);
    }

    #[test]
    fn test_pipeline_battle_detect() {
        let pipeline = RecognitionPipeline::new();
        let result = pipeline.recognize(&[], 0, 0, "60级 聚能 10/10", false);
        assert_eq!(result.scene_type, SceneType::Battle4Skills);
    }

    /// 构造一个纯色 RGBA 子图（用于 v2 ROI 测试）。
    fn make_roi_rgba(w: u32, h: u32, r: u8, g: u8, b: u8) -> Vec<u8> {
        let mut rgba = Vec::with_capacity((w * h * 4) as usize);
        for _ in 0..(w * h) {
            rgba.extend_from_slice(&[r, g, b, 255]);
        }
        rgba
    }

    #[test]
    fn test_pipeline_v2_scene_detect() {
        let pipeline = RecognitionPipeline::new();
        // 区文文本为空，仅靠完整 OCR 文本兜底判定。
        let scene = pipeline.recognize_scene_v2(&[], "确认首发", false);
        assert_eq!(scene, SceneType::StarterSelect);
    }

    #[test]
    fn test_pipeline_v2_lineup() {
        let pipeline = RecognitionPipeline::new();
        let roi_regions = vec![
            RoiRegionInput {
                id: "left_pet_1_avatar".to_string(),
                rgba: make_roi_rgba(60, 60, 128, 128, 128),
                width: 60,
                height: 60,
                screen_x: 0,
                screen_y: 0,
                ocr_text: None,
                confidence: None,
            },
            RoiRegionInput {
                id: "left_pet_1_name".to_string(),
                rgba: vec![],
                width: 0,
                height: 0,
                screen_x: 0,
                screen_y: 0,
                ocr_text: Some("小老板".to_string()),
                confidence: Some(0.9),
            },
        ];
        let result = pipeline.recognize_lineup_v2(&roi_regions, "60级", None, true);
        assert_eq!(result.scene_type, SceneType::Battle4Skills);
        assert_eq!(result.my_team.len(), 1);
        assert_eq!(result.my_team[0].display_name.as_deref(), Some("小老板"));
        assert!(result.enemy_team.is_empty());
    }

    #[test]
    fn test_detect_tier_v2_master_below() {
        // 右方头像区为纯背景（均匀灰）→ 大师以下
        let roi_regions = vec![RoiRegionInput {
            id: "right_pet_1_avatar".to_string(),
            rgba: make_roi_rgba(60, 60, 128, 128, 128),
            width: 60,
            height: 60,
            screen_x: 0,
            screen_y: 0,
            ocr_text: None,
            confidence: None,
        }];
        let tier = detect_tier_v2(SceneType::StarterSelect, &roi_regions);
        assert_eq!(tier, Tier::MasterBelow);
    }

    #[test]
    fn test_detect_tier_v2_master_above() {
        // 右方头像区显示精灵卡片（饱和红 → 色相指纹非空）→ 大师以上
        let roi_regions = vec![RoiRegionInput {
            id: "right_pet_1_avatar".to_string(),
            rgba: make_roi_rgba(60, 60, 200, 30, 20),
            width: 60,
            height: 60,
            screen_x: 0,
            screen_y: 0,
            ocr_text: None,
            confidence: None,
        }];
        let tier = detect_tier_v2(SceneType::StarterSelect, &roi_regions);
        assert_eq!(tier, Tier::MasterAbove);
    }

    #[test]
    fn test_detect_tier_v2_non_starter_unknown() {
        // 非首发/无「右方首发头像区域」→ 无法判定（Unknown）。
        // 注意：自 2026-08-31 起 detect_tier_v2 不再按 scene 判定——right_pet_*_avatar
        // 区域本身即首发帧信号（见函数 doc），故此处用非 right_pet 区域模拟"无首发信号"。
        let roi_regions = vec![RoiRegionInput {
            id: "left_pet_1_avatar".to_string(),
            rgba: make_roi_rgba(60, 60, 200, 30, 20),
            width: 60,
            height: 60,
            screen_x: 0,
            screen_y: 0,
            ocr_text: None,
            confidence: None,
        }];
        let tier = detect_tier_v2(SceneType::Battle4Skills, &roi_regions);
        assert_eq!(tier, Tier::Unknown);
    }

    #[test]
    fn test_pipeline_v2_master_below_skips_enemy() {
        // 首发确认页右方敌方不可见（纯背景）→ 大师以下，右方区域被门控跳过，
        // 仅我方头像产出精灵。
        let pipeline = RecognitionPipeline::new();
        let roi_regions = vec![
            RoiRegionInput {
                id: "left_pet_1_avatar".to_string(),
                rgba: make_roi_rgba(60, 60, 128, 128, 128),
                width: 60,
                height: 60,
                screen_x: 0,
                screen_y: 0,
                ocr_text: None,
                confidence: None,
            },
            RoiRegionInput {
                id: "right_pet_1_avatar".to_string(),
                rgba: make_roi_rgba(60, 60, 128, 128, 128),
                width: 60,
                height: 60,
                screen_x: 0,
                screen_y: 0,
                ocr_text: None,
                confidence: None,
            },
        ];
        let result = pipeline.recognize_lineup_v2(&roi_regions, "确认首发", None, true);
        // 场景：首发确认页 → 右方头像区纯背景 → 大师以下 → 跳过右方敌方
        assert_eq!(result.tier, Tier::MasterBelow);
        assert_eq!(result.my_team.len(), 1);
        assert!(result.enemy_team.is_empty());
    }

    // ── 随机槽名称反查（形态口径，2026-10-25）──────────────────────────

    fn mk_same(name: &str, form: &str) -> AvatarTemplate {
        AvatarTemplate {
            pet_name: name.to_string(),
            form: form.to_string(),
            phash: 0,
            gray_data: vec![0u8; 2304],
        }
    }

    fn mk_masked(name: &str, form: &str) -> MaskedAvatarTemplate {
        MaskedAvatarTemplate {
            pet_name: name.to_string(),
            form: form.to_string(),
            phash: 0,
            gray_data: vec![0u8; 2304],
            mask_data: vec![255u8; 2304],
            color_fingerprint: [0.0; 12],
        }
    }

    #[test]
    fn test_lookup_template_by_name_single_form() {
        let same = vec![mk_same("石冠王蜥", "本来的样子")];
        let masked: Vec<MaskedAvatarTemplate> = vec![];
        assert_eq!(
            lookup_template_by_name(&same, &masked, "石冠王蜥"),
            Some(("石冠王蜥".to_string(), "本来的样子".to_string()))
        );
    }

    #[test]
    fn test_lookup_template_by_name_ambiguous_form_returns_empty() {
        // 多形态同名且名称未指明 → 形态不可判定，必须返回空串（禁止首条冒充）。
        let same = vec![
            mk_same("丢丢", "沙地附近的样子"),
            mk_same("丢丢", "火山附近的样子"),
        ];
        let masked = vec![mk_masked("丢丢", "草地附近的样子")];
        assert_eq!(
            lookup_template_by_name(&same, &masked, "丢丢"),
            Some(("丢丢".to_string(), String::new()))
        );
    }

    #[test]
    fn test_lookup_template_by_name_parenthesized_form() {
        // 随机槽显示名可携带括注形态：命中已知形态 → 直接采用。
        let same = vec![
            mk_same("鸭吉吉", "燃了鸭"),
            mk_same("鸭吉吉", "蓬松的样子"),
        ];
        let masked: Vec<MaskedAvatarTemplate> = vec![];
        assert_eq!(
            lookup_template_by_name(&same, &masked, "鸭吉吉（燃了鸭）"),
            Some(("鸭吉吉".to_string(), "燃了鸭".to_string()))
        );
        // 括注形态不在库内 → 基名命中但形态仍不可判定。
        assert_eq!(
            lookup_template_by_name(&same, &masked, "鸭吉吉（不存在的样子）"),
            Some(("鸭吉吉".to_string(), String::new()))
        );
    }

    #[test]
    fn test_lookup_template_by_name_masked_only_and_not_found() {
        let same: Vec<AvatarTemplate> = vec![];
        let masked = vec![mk_masked("夜枭", "")];
        assert_eq!(
            lookup_template_by_name(&same, &masked, "夜枭"),
            Some(("夜枭".to_string(), String::new()))
        );
        assert_eq!(lookup_template_by_name(&same, &masked, "查无此精"), None);
        assert_eq!(lookup_template_by_name(&same, &masked, "  "), None);
    }
}