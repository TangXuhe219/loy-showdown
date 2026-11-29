//! 阵容分享卡片识别（P0-4 阶段三 · 新造 Rust Core 阵容卡片识别）。
//!
//! # 背景
//! 现有 Rust `image_recognition` 面向**对战画面**（scene/avatar/hybrid），与 Flutter
//! 参考端的**阵容分享卡片识别**是两套不同的问题与管线。本模块参照 Flutter
//! [`lineup_image_recognizer`]（参考端 `lib/services/image_recognition/`）在 Rust 侧
//! 重建「名称锚点反推卡片区域 → 子区域识别」管线，纯逻辑、无 UI/IO，可脱离平台单测（L2-004）。
//!
//! # 实际实现效果
//! - **输入**：整图 RGBA + 全图 OCR 文字块（ML Kit 中文 OCR 在 stage 二已落地，Android 侧
//!   负责 OCR，Rust 只做卡片/区域识别）。
//! - **引擎**：有状态 [`LineupRecognizer`]，构造时一次性注入 7 个 JSON
//!   （宠物/技能/性格/共鸣魔法目录 + 立绘/血脉/技能图标 pHash 特征库），识别时仅传最小输入。
//! - **输出**：[`LineupScanResult`]（JSON），字段对齐参考端 `RecognizedLineup`
//!   （`team_name` / `resonance_magic` / `slots[6]` / `overall_status` / `warnings`）。
//!
//! # 契约要点（2026-08-31 定稿）
//! - 卡片区域由「精灵名称 OCR 锚点」反推（`cardRegionFromNameAnchor`），非固定 2×3 网格。
//! - 区域比例常量以参考端 `lineup_region_layout.dart` 为**单一真相源**，本文件硬编码（共享契约）。
//! - pHash 位序：DC 分量置 bit 63（恒 0），首个频率分量在 bit 62——与参考端一致
//!   （段一已修复 Rust 侧 `compute_phash_*`），特征库（Python 生成）同源同序，汉明距离可直接比较。
//! - 特征库 phash 均为 16 位十六进制字符串 → `u64`（本文件内 `parse_phash`）。
//! - 目录 JSON 不自带 `form_id` 映射（Rust 资产不复制 id，防双真相，见 `RecognizedPet` 注释）；
//!   输出 `pet_name`+`form_name`，由 App 侧种子库反查 `form_id`。
//!
//! # 边界与例外（诚实标注）
//! - 性格 / 个体值 / 技能：参考端用 TextMatcher / DigitMatcher（额外模板资产）。本阶段目录注入
//!   未含文本/数字模板，故采用 **OCR 文本命中目录**（子串匹配）+ **个体值按属性名解析数值**，
//!   属启发式；识别失败时置 `failed` 并写 `warnings`，不做臆造回填。
//!
//! ✅ 符合 L1-001~003（Rust Core 纯逻辑、无 UI/IO）、L1-012（跨语言边界收敛到 core/ffi）、
//!    L1-015（无谓 clone 最小化）、L2-004（纯函数可单测）、L2-011（区域常量单一真相源）、
//!    F4（工具=结构化输出）、F8（确定性决策）、F12（无状态 reducer）

use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};

use super::ocr_roi::crop_roi;
use super::phash_matcher::{compute_phash_from_rgba, hamming_distance};
use super::recognition_pipeline::RegionDef;
use super::sprite_normalize::{self, SpriteFeatures, HUE_BINS};

// ════════════════════════════════════════════════════════════════
// 布局比例常量（单一真相源：参考端 lineup_region_layout.dart）
// ════════════════════════════════════════════════════════════════

/// 左侧精灵区域占整宽比例（右侧约 16.7% 为信息区）。
/// 精灵区右界（S5 卡 2 列平铺全宽，右侧仅二维码悬浮 ~x0.94+；0.97 保守放行）。
/// 旧参考端 0.833（右侧信息区）不适用于 S5 卡。
const PET_AREA_WIDTH_RATIO: f64 = 0.97;
/// 精灵卡片 2 列×3 行平铺全宽（S5 实测：列分界 x≈W/2、行分界 y≈H/3 精确）。
const GRID_ROWS: u32 = 3;
const GRID_COLS: u32 = 2;
/// 槽位上限（每阵容 6 只）。
const SLOT_COUNT: usize = 6;
/// 每只精灵技能槽位（4 个）。
const SKILL_SLOTS_PER_PET: usize = 4;
/// pHash 汉明距离阈值（与参考端 `phashDistanceThreshold` 一致）。
const PHASH_DISTANCE_THRESHOLD: u32 = 10;
/// 精灵名文本长度范围（参考端 2-8 字）。
const NAME_MIN_CHARS: usize = 2;
const NAME_MAX_CHARS: usize = 8;

// ── 形态（立绘）匹配 · 内容归一口径（2026-11-21 B3 批，索引 schema v2）──
//
// 详见 `sprite_normalize` 模块头：索引侧与查询侧都归一为「内容包围盒 → 正方形 →
// 中性灰底」后算 pHash，背景/水印/卡外边框不进哈希。阈值按真实「空间队」卡
// （1695×915，6 槽）离线标定，回归入口 = `real_space_team_form_replay`。
/// 形状阈值：内容归一 pHash 汉明距离上限（实测正确命中 2~17，错误候选 18+）。
const FORM_SHAPE_MAX: u32 = 20;
/// 歧义带：与最佳形状差在此范围内、且配色也接近 ⇒ 判「同图不可分」，留空不猜（L1-019）。
const FORM_AMBIGUITY_BITS: u32 = 2;
/// 配色距离上限（色相 L1/2 与均值 RGB 归一距离取大者，0..1）；超出视为不同美术。
const FORM_COLOR_MAX: f64 = 0.35;
/// 配色消歧边际：两候选配色差需大于此才可判优。
const FORM_COLOR_MARGIN: f64 = 0.06;

/// 形态查询区宽度（相对卡片）：卡左侧 52% 全高。
///
/// 比子区域常量 `SPRITE_*`（0.02/0.05/0.46/0.90）更宽，因为 v1 实测固定裁切对
/// **右列卡**会切进信息栏、对左列卡会把队名水印与页面边框带进哈希。统一交内容检测
/// （`sprite_normalize::query_features`）在区域内自行定位宠物本体（面积最大连通块），
/// 水印/类型小图标因面积小落选。
const SPRITE_QUERY_W: f64 = 0.52;

// 卡片内部子区域比例（相对卡片整体）——S5 游戏导出卡实测（2026-11-21 真实「空间队」
// 图 1695×915 像素级标定：2 列×3 行平铺全宽，卡1 x∈[0,847] y∈[0,305]）。
// 旧参考端布局（名字 x0.40/技能竖 4 行/精灵区 0.833 宽）与此不符，已按实测整体替换；
// 旧值留档：NAME(0.40,0.08,0.25,0.12) SKILLS(0.38,0.62,0.58,0.32 竖4行)。
const SPRITE_LEFT: f64 = 0.02;
const SPRITE_TOP: f64 = 0.05;
const SPRITE_W: f64 = 0.46;
const SPRITE_H: f64 = 0.90;

const NAME_LEFT: f64 = 0.46;
const NAME_TOP: f64 = 0.09;
const NAME_W: f64 = 0.24;
const NAME_H: f64 = 0.20;

const BLOODLINE_LEFT: f64 = 0.70;
const BLOODLINE_TOP: f64 = 0.10;
const BLOODLINE_W: f64 = 0.10;
const BLOODLINE_H: f64 = 0.16;

const TYPE_LEFT: f64 = 0.46;
const TYPE_TOP: f64 = 0.29;
const TYPE_W: f64 = 0.50;
const TYPE_H: f64 = 0.05;

// 性格行（卡1 实测 x414-538 y94-132 → 卡内 0.49/0.31/0.15/0.13，放宽容差）
const NATURE_LEFT: f64 = 0.46;
const NATURE_TOP: f64 = 0.28;
const NATURE_W: f64 = 0.22;
const NATURE_H: f64 = 0.17;

// 「个体资质」标签行（y142-175 → 0.466-0.574）；S5 卡数值在属性列小字，
// det 常检不出 ⇒ parse 失败置 None（不猜，L1-019）。
const IV_LEFT: f64 = 0.46;
const IV_TOP: f64 = 0.44;
const IV_W: f64 = 0.22;
const IV_H: f64 = 0.15;

// 技能区：**一行 4 个横排**（非旧竖 4 行；卡1 实测 y250-280 x430-810）。
// 左界 0.42 放宽（卡5 实测闪光弹起于卡内 0.43，逐卡图标宽窄不齐，宽进严出）。
const SKILLS_LEFT: f64 = 0.42;
const SKILLS_TOP: f64 = 0.76;
const SKILLS_W: f64 = 0.58;
const SKILLS_H: f64 = 0.22;

const RESONANCE_W: f64 = 0.08;
const RESONANCE_H: f64 = 0.06;

// ════════════════════════════════════════════════════════════════
// 输入 record（纯 Rust；FFI 形态在 core/ffi 桥接，L1-012）
// ════════════════════════════════════════════════════════════════

/// OCR 文字块（对齐参考端 `OcrTextBlock`）。
///
/// `Deserialize`（2026-11-20 Windows 扫图批）：桌面侧 OCR 引擎（rec-only）产出的
/// 文字块经 JSON 喂 wasm 识别器（Android 走 FFI 结构体，不消费该 derive）。
#[derive(Debug, Clone, serde::Deserialize)]
pub struct OcrTextBox {
    /// 文字内容。
    pub text: String,
    /// 块左边界（整图像素坐标）。
    pub left: f64,
    /// 块上边界。
    pub top: f64,
    /// 块宽度。
    pub width: f64,
    /// 块高度。
    pub height: f64,
    /// OCR 置信度（0..1）；供参考，本阶段不参与门控。
    pub confidence: Option<f64>,
}

impl OcrTextBox {
    fn center_x(&self) -> f64 {
        self.left + self.width / 2.0
    }
    fn center_y(&self) -> f64 {
        self.top + self.height / 2.0
    }
}

/// 阵容卡片识别输入（整图 + 全图 OCR 块）。
#[derive(Debug, Clone)]
pub struct LineupScanInput {
    /// 整图宽度（像素）。
    pub image_width: u32,
    /// 整图高度（像素）。
    pub image_height: u32,
    /// 整图 RGBA8888 像素（长度恒为 `width * height * 4`）。
    pub image_rgba: Vec<u8>,
    /// 全图 OCR 文字块。
    pub ocr_blocks: Vec<OcrTextBox>,
}

// ════════════════════════════════════════════════════════════════
// 输出 record（serde Serialize → JSON，字段对齐 RecognizedLineup）
// ════════════════════════════════════════════════════════════════

/// 阵容识别结果。
#[derive(Debug, Clone, Serialize)]
pub struct LineupScanResult {
    /// 队伍名称（右侧信息区顶部 OCR；可选）。
    pub team_name: Option<String>,
    /// 共鸣魔法（OCR 文本命中目录；可选）。
    pub resonance_magic: Option<RecognizedResonanceMagic>,
    /// 6 个槽位（不足补 `failed` 空槽）。
    pub slots: Vec<RecognizedPetSlot>,
    /// 整体状态：`recognized` / `partial` / `failed`。
    pub overall_status: String,
    /// 全局警告。
    pub warnings: Vec<String>,
}

/// 共鸣魔法（对齐 `ResonanceMagic` 关键字段）。
#[derive(Debug, Clone, Serialize)]
pub struct RecognizedResonanceMagic {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub item_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub player_magic_id: Option<u32>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub skill_id: Option<u32>,
}

/// 单个槽位（对齐 `RecognizedPetSlot`）。
#[derive(Debug, Clone, Serialize)]
pub struct RecognizedPetSlot {
    pub slot_index: u32,
    /// 识别到的精灵名（名称锚点 / 立绘 pHash）。
    pub recognized_pet_name: Option<String>,
    /// 形态（pet_name + form_name + 类型）。
    pub form: Option<RecognizedForm>,
    /// 形态匹配置信度（0..1）。
    pub form_match_confidence: f64,
    pub nature: Option<RecognizedNature>,
    pub ivs: Option<RecognizedIvs>,
    pub bloodline: Option<RecognizedBloodline>,
    /// 4 个技能槽。
    pub skills: Vec<RecognizedSkill>,
    /// 属性列表（主/副，来自形态目录）。
    pub types: Vec<String>,
    /// 槽位状态：`recognized` / `partial` / `failed`。
    pub status: String,
    pub warnings: Vec<String>,
}

/// 形态（含展示用属性）。
#[derive(Debug, Clone, Serialize)]
pub struct RecognizedForm {
    pub pet_name: String,
    pub form_name: String,
    pub form_type: String,
    pub primary_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub secondary_type: Option<String>,
    /// 立绘变体（2026-11-21 B3 批）：`Some("shiny")` = 卡面展示的是**异色**美术。
    /// 缺省不序列化，旧消费方零影响。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub variant: Option<String>,
}

/// 性格。
#[derive(Debug, Clone, Serialize)]
pub struct RecognizedNature {
    pub name: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modifier: Option<String>,
}

/// 个体值（六维）。
#[derive(Debug, Clone, Serialize)]
pub struct RecognizedIvs {
    pub hp: u32,
    pub attack: u32,
    pub magic_attack: u32,
    pub defense: u32,
    pub magic_defense: u32,
    pub speed: u32,
}

impl RecognizedIvs {
    fn zero() -> Self {
        Self {
            hp: 0,
            attack: 0,
            magic_attack: 0,
            defense: 0,
            magic_defense: 0,
            speed: 0,
        }
    }
    fn any_set(&self) -> bool {
        self.hp > 0 || self.attack > 0 || self.magic_attack > 0 || self.defense > 0
            || self.magic_defense > 0
            || self.speed > 0
    }
}

/// 血脉。
#[derive(Debug, Clone, Serialize)]
pub struct RecognizedBloodline {
    pub label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub element_type: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub bloodline_type: Option<String>,
}

/// 技能槽。
#[derive(Debug, Clone, Serialize)]
pub struct RecognizedSkill {
    pub slot_index: u32,
    pub recognized_name: Option<String>,
    pub match_confidence: f64,
    /// 命中来源（2026-11-20 双投票）：`ocr+icon` 双证一致 / `icon` 仅图标 pHash /
    /// `ocr` 仅文字目录命中。缺省（None 不序列化）= 未知/空槽，旧消费方不受影响。
    #[serde(skip_serializing_if = "Option::is_none")]
    pub match_source: Option<String>,
}

// ════════════════════════════════════════════════════════════════
// 目录 / 特征库 JSON 解析结构（serde Deserialize）
// ════════════════════════════════════════════════════════════════

#[derive(Debug, Clone, Deserialize)]
struct PetCatalogEntry {
    pet_name: String,
    #[serde(default)]
    form_name: String,
    #[serde(default)]
    form_type: String,
    #[serde(default)]
    primary_type: String,
    #[serde(default)]
    secondary_type: Option<String>,
}

#[derive(Debug, Deserialize)]
struct PetCatalog {
    pets: Vec<PetCatalogEntry>,
}

#[derive(Debug, Clone, Deserialize)]
struct SkillCatalogEntry {
    #[serde(default)]
    skill_uid: Option<String>,
    skill_name: String,
    #[serde(default)]
    element_type: Option<String>,
}

#[derive(Debug, Deserialize)]
struct SkillCatalog {
    skills: Vec<SkillCatalogEntry>,
}

#[derive(Debug, Clone, Deserialize)]
struct NatureCatalogEntry {
    name: String,
    #[serde(default)]
    modifier: Option<String>,
}

#[derive(Debug, Deserialize)]
struct NatureCatalog {
    natures: Vec<NatureCatalogEntry>,
}

#[derive(Debug, Clone, Deserialize)]
struct ResonanceCatalogEntry {
    name: String,
    #[serde(default)]
    item_id: Option<u32>,
    #[serde(default)]
    player_magic_id: Option<u32>,
    #[serde(default)]
    skill_id: Option<u32>,
}

#[derive(Debug, Deserialize)]
struct ResonanceCatalog {
    #[serde(default)]
    resonance_magics: Vec<ResonanceCatalogEntry>,
}

// ── 特征库条目（与 assets/seed_data/*.json 字段一致）─

#[derive(Debug, Deserialize)]
struct SpritePhashEntry {
    pet_name: String,
    #[serde(default)]
    form_type: String,
    #[serde(default)]
    form_name: String,
    #[serde(default)]
    file: String,
    /// `normal` / `shiny`（异色，schema v2 新增；v1 索引无此字段）。
    #[serde(default)]
    variant: String,
    phash: String,
    /// 12 桶色相直方图（schema v2；v1 索引缺失 ⇒ 空）。
    #[serde(default)]
    hue_hist: Vec<f64>,
    /// 内容均值 RGB（schema v2；v1 索引缺失 ⇒ 空）。
    #[serde(default)]
    mean_rgb: Vec<f64>,
}

#[derive(Debug, Deserialize)]
struct SpritePhashIndex {
    /// `content` = 存量 phash 已按内容归一口径生成（schema v2）；其它/缺失 = v1 整块口径。
    #[serde(default)]
    normalize: String,
    sprites: Vec<SpritePhashEntry>,
}

#[derive(Debug, Deserialize)]
struct BloodlinePhashEntry {
    #[serde(default)]
    file: String,
    label: String,
    #[serde(default)]
    grid_position: String,
    #[serde(default)]
    element_type: Option<String>,
    #[serde(default)]
    bloodline_type: Option<String>,
    phash: String,
}

#[derive(Debug, Deserialize)]
struct BloodlinePhashIndex {
    icons: Vec<BloodlinePhashEntry>,
}

#[derive(Debug, Deserialize)]
struct SkillIconPhashEntry {
    #[serde(default)]
    skill_uid: String,
    skill_name: String,
    #[serde(default)]
    file: String,
    phash: String,
}

#[derive(Debug, Deserialize)]
struct SkillIconPhashIndex {
    icons: Vec<SkillIconPhashEntry>,
}

// ════════════════════════════════════════════════════════════════
// 引擎内部索引
// ════════════════════════════════════════════════════════════════

/// 立绘 pHash 条目（hash + 形态元数据 + 颜色指纹）。
#[derive(Debug, Clone)]
struct SpriteEntry {
    pet_name: String,
    form_name: String,
    form_type: String,
    /// `shiny` = 异色美术条目（其余按常规处理）。
    variant: String,
    hash: u64,
    /// 颜色指纹（schema v2 才有；v1 全 0 ⇒ 颜色不可用，退化为纯形状匹配）。
    hue_hist: [f64; HUE_BINS],
    mean_rgb: [f64; 3],
}

impl SpriteEntry {
    /// 该条目对人类可读的形态标签（诊断/告警用）。
    fn label(&self) -> String {
        let mut s = if self.form_name.is_empty() {
            "默认形态".to_string()
        } else {
            self.form_name.clone()
        };
        if self.variant == "shiny" {
            s.push_str("（异色）");
        }
        s
    }

    /// 形状距离（内容归一 pHash 汉明）。
    fn shape_distance(&self, cand: &SpriteFeatures) -> u32 {
        hamming_distance(cand.phash, self.hash)
    }

    /// 配色距离（0..1）：色相直方图 L1/2 与均值 RGB 欧氏/441 取大者。
    ///
    /// 取「大者」而非平均：异色/月光这类「同形不同色」只要**任一通道**明显不同就
    /// 该判成不同美术；两者都接近才是真的不可分。色相直方图为空（纯灰白美术，
    /// 如乌拉塔极昼/极夜）时退化为只用 RGB 均值。
    fn color_distance(&self, cand: &SpriteFeatures) -> Option<f64> {
        let rgb = rgb_distance(&cand.mean_rgb, &self.mean_rgb);
        match sprite_normalize::color_distance(&cand.hue_hist, &self.hue_hist) {
            Some(hue) => Some(hue.max(rgb)),
            None => Some(rgb),
        }
    }
}

/// 归一化 RGB 均值距离（0..1；`sqrt(3)*255` 为满距）。
fn rgb_distance(a: &[f64; 3], b: &[f64; 3]) -> f64 {
    let d2: f64 = a.iter().zip(b.iter()).map(|(x, y)| (x - y) * (x - y)).sum();
    (d2.sqrt() / 441.0).clamp(0.0, 1.0)
}

#[derive(Debug, Clone)]
struct BloodlineEntry {
    label: String,
    element_type: Option<String>,
    bloodline_type: Option<String>,
    hash: u64,
}

#[derive(Debug, Clone)]
struct SkillIconEntry {
    skill_name: String,
    hash: u64,
}

/// 名称锚点（OCR 命中目录中精灵名的文字块）。
#[derive(Debug, Clone)]
struct NameAnchor {
    pet_name: String,
    rect: RectF,
    ocr_text: String,
    confidence: f64,
}

/// 浮点矩形（整图像素坐标）。
#[derive(Debug, Clone, Copy)]
struct RectF {
    left: f64,
    top: f64,
    width: f64,
    height: f64,
}

impl RectF {
    fn center_x(&self) -> f64 {
        self.left + self.width / 2.0
    }
    fn center_y(&self) -> f64 {
        self.top + self.height / 2.0
    }
}

/// 阵容卡片识别有状态引擎（UniFFI Object 形态在 core/ffi 桥接）。
///
/// 构造时一次性解析 7 个 JSON 建立索引；识别为纯函数（F12）。内部索引均为
/// `Vec` / `HashSet` / `HashMap`，天然 `Send + Sync`。
pub struct LineupRecognizer {
    pets: Vec<PetCatalogEntry>,
    pet_names: HashSet<String>,
    /// 立绘索引是否为内容归一口径（schema v2 `normalize: content`）。
    sprite_normalized: bool,
    skills: Vec<SkillCatalogEntry>,
    skill_names: HashSet<String>,
    natures: Vec<NatureCatalogEntry>,
    natures_by_name: HashMap<String, NatureCatalogEntry>,
    resonance: Vec<ResonanceCatalogEntry>,
    resonance_by_name: HashMap<String, ResonanceCatalogEntry>,
    sprites: Vec<SpriteEntry>,
    bloodlines: Vec<BloodlineEntry>,
    skill_icons: Vec<SkillIconEntry>,
}

impl LineupRecognizer {
    /// 构造引擎并解析全部 7 个 JSON（任一失败则整体返回 Err，不会留下半初始化状态）。
    pub fn new(
        pets_json: &str,
        skills_json: &str,
        natures_json: &str,
        resonance_json: &str,
        sprite_phash_json: &str,
        bloodline_phash_json: &str,
        skill_icon_phash_json: &str,
    ) -> Result<Self, String> {
        let pets: PetCatalog =
            serde_json::from_str(pets_json).map_err(|e| format!("pets parse: {e}"))?;
        let skills: SkillCatalog =
            serde_json::from_str(skills_json).map_err(|e| format!("skills parse: {e}"))?;
        let natures: NatureCatalog =
            serde_json::from_str(natures_json).map_err(|e| format!("natures parse: {e}"))?;
        let resonance: ResonanceCatalog =
            serde_json::from_str(resonance_json).map_err(|e| format!("resonance parse: {e}"))?;
        let sprite: SpritePhashIndex =
            serde_json::from_str(sprite_phash_json).map_err(|e| format!("sprite_phash parse: {e}"))?;
        let bloodline: BloodlinePhashIndex =
            serde_json::from_str(bloodline_phash_json).map_err(|e| format!("bloodline_phash parse: {e}"))?;
        let skill_icon: SkillIconPhashIndex =
            serde_json::from_str(skill_icon_phash_json).map_err(|e| format!("skill_icon_phash parse: {e}"))?;

        let mut pet_names = HashSet::new();
        for p in &pets.pets {
            pet_names.insert(p.pet_name.trim().to_string());
        }
        let mut skill_names = HashSet::new();
        let skills_catalog = skills.skills;
        for s in &skills_catalog {
            skill_names.insert(s.skill_name.trim().to_string());
        }
        let mut natures_by_name = HashMap::new();
        for n in &natures.natures {
            natures_by_name
                .entry(n.name.trim().to_string())
                .or_insert_with(|| n.clone());
        }
        let mut resonance_by_name = HashMap::new();
        for r in &resonance.resonance_magics {
            resonance_by_name
                .entry(r.name.trim().to_string())
                .or_insert_with(|| r.clone());
        }

        let sprite_normalized = sprite.normalize == "content";
        let mut sprites = Vec::with_capacity(sprite.sprites.len());
        for s in &sprite.sprites {
            if let Some(hash) = parse_phash(&s.phash) {
                let mut hue_hist = [0.0_f64; HUE_BINS];
                if s.hue_hist.len() == HUE_BINS {
                    hue_hist.copy_from_slice(&s.hue_hist);
                }
                let mut mean_rgb = [0.0_f64; 3];
                if s.mean_rgb.len() == 3 {
                    mean_rgb.copy_from_slice(&s.mean_rgb);
                }
                sprites.push(SpriteEntry {
                    pet_name: s.pet_name.clone(),
                    form_name: s.form_name.clone(),
                    form_type: s.form_type.clone(),
                    variant: s.variant.clone(),
                    hash,
                    hue_hist,
                    mean_rgb,
                });
            }
        }
        if sprite_normalized {
            eprintln!(
                "[LineupRecognizer] 立绘索引 v2（内容归一）已加载 {} 条",
                sprites.len()
            );
        }
        let mut bloodlines = Vec::with_capacity(bloodline.icons.len());
        for b in &bloodline.icons {
            if let Some(hash) = parse_phash(&b.phash) {
                bloodlines.push(BloodlineEntry {
                    label: b.label.clone(),
                    element_type: b.element_type.clone(),
                    bloodline_type: b.bloodline_type.clone(),
                    hash,
                });
            }
        }
        let mut skill_icons = Vec::with_capacity(skill_icon.icons.len());
        for s in &skill_icon.icons {
            if let Some(hash) = parse_phash(&s.phash) {
                skill_icons.push(SkillIconEntry {
                    skill_name: s.skill_name.clone(),
                    hash,
                });
            }
        }

        Ok(Self {
            pets: pets.pets,
            pet_names,
            skills: skills_catalog,
            skill_names,
            natures: natures.natures,
            natures_by_name,
            resonance: resonance.resonance_magics,
            resonance_by_name,
            sprites,
            bloodlines,
            skill_icons,
            sprite_normalized,
        })
    }

    /// 执行阵容卡片识别主管线（纯函数）。
    pub fn recognize(&self, input: &LineupScanInput) -> LineupScanResult {
        let mut warnings = Vec::new();
        if input.image_rgba.is_empty() || input.image_width == 0 || input.image_height == 0 {
            return LineupScanResult {
                team_name: None,
                resonance_magic: None,
                slots: (0..SLOT_COUNT)
                    .map(|i| empty_slot(i as u32, "无有效图像，无法识别"))
                    .collect(),
                overall_status: "failed".to_string(),
                warnings: vec!["无有效图像，无法识别".to_string()],
            };
        }

        let anchors = self.find_pet_name_anchors(input);
        let anchor_count = anchors.len();
        let mut slots = Vec::with_capacity(SLOT_COUNT);
        for (idx, anchor) in anchors.into_iter().enumerate() {
            if idx >= SLOT_COUNT {
                break;
            }
            let card = card_region_from_name_anchor(anchor.rect, input.image_width, input.image_height);
            slots.push(self.recognize_slot(idx as u32, &card, anchor.pet_name, input));
        }
        while slots.len() < SLOT_COUNT {
            slots.push(empty_slot(slots.len() as u32, "未识别到名称锚点"));
        }

        let (team_name, resonance_magic) = self.recognize_team_info(input);
        let overall_status = overall_status(&slots);
        warnings.push(format!("识别到 {} 个名称锚点", anchor_count));

        LineupScanResult {
            team_name,
            resonance_magic,
            slots,
            overall_status,
            warnings,
        }
    }

    // ── 名称锚点查找 ──

    /// 全图 OCR 块中命中「精灵名目录」且位于精灵区（centerX ≤ 右侧信息区）的文字块。
    fn find_pet_name_anchors(&self, input: &LineupScanInput) -> Vec<NameAnchor> {
        let pet_area_max_x = input.image_width as f64 * PET_AREA_WIDTH_RATIO;
        let mut anchors: Vec<NameAnchor> = Vec::new();
        for block in &input.ocr_blocks {
            let rect = RectF {
                left: block.left,
                top: block.top,
                width: block.width,
                height: block.height,
            };
            // 过滤右侧信息区
            if rect.center_x() > pet_area_max_x {
                continue;
            }
            let text = block.text.trim();
            let char_count = text.chars().count();
            if char_count < NAME_MIN_CHARS || char_count > NAME_MAX_CHARS {
                continue;
            }
            if let Some(pet_name) = self.match_pet_name_text(text) {
                // 去重：同精灵名且大致同行（top 差 < 20px）
                let duplicate = anchors.iter().any(|a: &NameAnchor| {
                    a.pet_name == pet_name && (block.top - a.rect.top).abs() < 20.0
                });
                if !duplicate {
                    anchors.push(NameAnchor {
                        pet_name,
                        rect,
                        ocr_text: text.to_string(),
                        confidence: block.confidence.unwrap_or(0.0),
                    });
                }
            }
        }
        // 先 Y（行，30px 分组），再 X（列）
        anchors.sort_by(|a, b| {
            let yd = a.rect.top - b.rect.top;
            if yd.abs() > 30.0 {
                yd.partial_cmp(&0.0).unwrap_or(std::cmp::Ordering::Equal)
            } else {
                a.rect
                    .left
                    .partial_cmp(&b.rect.left)
                    .unwrap_or(std::cmp::Ordering::Equal)
            }
        });
        anchors.truncate(SLOT_COUNT);
        anchors
    }

    /// 文本命中精灵名：先精确匹配，再按「目录名作为子串」匹配（处理 OCR 附带上下文字符，如等级）。
    fn match_pet_name_text(&self, text: &str) -> Option<String> {
        let t = text.trim();
        // 1) 精确匹配
        if self.pet_names.contains(t) {
            return Some(t.to_string());
        }
        // 2) 子串匹配（按长度降序，避免短名先命中）
        let mut candidates: Vec<(&String, usize)> = self
            .pet_names
            .iter()
            .filter(|n| n.chars().count() >= NAME_MIN_CHARS)
            .map(|n| (n, n.chars().count()))
            .collect();
        candidates.sort_by(|a, b| b.1.cmp(&a.1));
        for (name, _) in candidates {
            if t.contains(name.as_str()) {
                return Some(name.clone());
            }
        }
        None
    }

    // ── 单槽位识别 ──

    fn recognize_slot(
        &self,
        slot_index: u32,
        card: &RectF,
        anchor_pet_name: String,
        input: &LineupScanInput,
    ) -> RecognizedPetSlot {
        let mut warnings = Vec::new();

        // 1) 形态：立绘 pHash 精修 form_name/form_type，目录补属性
        let (form, form_conf) = self.recognize_form(card, &anchor_pet_name, input, &mut warnings);
        let recognized_pet_name = form.as_ref().map(|f| f.pet_name.clone());

        // 2) 血脉
        let bloodline = self.recognize_bloodline(card, input, &mut warnings);

        // 3) 性格（OCR 文本命中目录）
        let nature = self.recognize_nature(card, input, &mut warnings);

        // 4) 个体值（OCR 文本按属性名解析数值）
        let ivs = self.recognize_ivs(card, input, &mut warnings);

        // 5) 技能（4 槽）：OCR 文本命中目录
        let skills = self.recognize_skills(card, input, &mut warnings);

        // 属性展示：来自形态目录
        let types = form
            .as_ref()
            .map(|f| {
                let mut v = Vec::new();
                if !f.primary_type.is_empty() {
                    v.push(f.primary_type.clone());
                }
                if let Some(s) = &f.secondary_type {
                    if !s.is_empty() && !v.contains(s) {
                        v.push(s.clone());
                    }
                }
                v
            })
            .unwrap_or_default();

        let status = if form.is_some() && (nature.is_some() || ivs.is_some() || !skills.is_empty())
        {
            "recognized"
        } else if form.is_some() {
            "partial"
        } else {
            "failed"
        };

        RecognizedPetSlot {
            slot_index,
            recognized_pet_name,
            form,
            form_match_confidence: form_conf,
            nature,
            ivs,
            bloodline,
            skills,
            types,
            status: status.to_string(),
            warnings,
        }
    }

    /// 形态识别（v2 · 内容归一 + 锚点约束，2026-11-21 B3 批）。
    ///
    /// # 实际实现效果
    /// 1. **名称锚点权威**：`pet_name` 来自 OCR 文本命中目录。视觉只解「是哪个形态」，
    ///    不再改写精灵名——v1 用全库最近邻覆盖名字，错配时会把名字带偏（本批取证：
    ///    6 张真实卡全部错配到别的精灵）。
    /// 2. **内容归一**：[`sprite_normalize::query_features`] 给多候选（饱和度块 / 众数色
    ///    背景外块 / 整块），每个候选与「该精灵自己的形态条目」比形状（pHash 汉明）+ 配色。
    /// 3. **不可分不猜**：形状差 ≤2 且配色接近的不同形态（同图多形态）一律 `form_name`
    ///    留空 + 告警，不选一个「看起来最像」的（L1-019）。
    /// 4. **异色**：命中 `variant=shiny` 条目时置 `form.variant = Some("shiny")`。
    ///
    /// 旧索引（无 `normalize: content`）退回 v1 整块 pHash 行为，保证旧资产不崩。
    fn recognize_form(
        &self,
        card: &RectF,
        anchor_pet_name: &str,
        input: &LineupScanInput,
        warnings: &mut Vec<String>,
    ) -> (Option<RecognizedForm>, f64) {
        // v2 查询区：卡左侧 52% 全高（内容检测在区域内定位本体，见 SPRITE_QUERY_W 注释）；
        // v1 旧索引路径仍用 SPRITE_* 子区（保持原语义与人肉可比）。
        let query_rect = if self.sprite_normalized {
            rect_from_card(card, 0.0, 0.0, SPRITE_QUERY_W, 1.0)
        } else {
            rect_from_card(card, SPRITE_LEFT, SPRITE_TOP, SPRITE_W, SPRITE_H)
        };
        let mut form = RecognizedForm {
            pet_name: anchor_pet_name.to_string(),
            form_name: String::new(),
            form_type: "default".to_string(),
            primary_type: String::new(),
            secondary_type: None,
            variant: None,
        };

        let Some((pixels, w, h)) = crop_rect(
            &input.image_rgba,
            input.image_width,
            input.image_height,
            query_rect,
        ) else {
            warnings.push("槽位立绘区域裁剪为空".to_string());
            self.fill_form_types(&mut form);
            return (Some(form), 0.0);
        };

        if self.sprite_normalized {
            let (shape, matched) =
                self.match_form_normalized(&pixels, w, h, anchor_pet_name, warnings);
            if let Some(entry) = matched {
                form.form_name = entry.form_name.clone();
                form.form_type = entry.form_type.clone();
                if entry.variant == "shiny" {
                    form.variant = Some("shiny".to_string());
                }
            }
            let confidence = if shape == u32::MAX {
                0.0
            } else {
                (1.0 - shape as f64 / 32.0).clamp(0.0, 1.0)
            };
            self.fill_form_types(&mut form);
            return (Some(form), confidence);
        }

        // ── 旧索引（v1）路径：整块 pHash + 全库最近邻（保留原语义，旧资产不崩）──
        let query = compute_phash_from_rgba(&pixels, w, h);
        let mut confidence = 0.0;
        match nearest_sprite(&self.sprites, query, PHASH_DISTANCE_THRESHOLD) {
            Some((entry, dist)) => {
                form.pet_name = entry.pet_name.clone();
                form.form_name = entry.form_name.clone();
                form.form_type = entry.form_type.clone();
                confidence = (1.0 - dist as f64 / 32.0).clamp(0.0, 1.0);
            }
            None => {
                warnings.push(format!("槽位立绘 pHash 未命中（hash={query:016x}）"));
            }
        }
        self.fill_form_types(&mut form);
        (Some(form), confidence)
    }

    /// 目录补属性：优先精确 (pet_name, form_name)，回退任一 form_name 为空的同名条目。
    fn fill_form_types(&self, form: &mut RecognizedForm) {
        let cat = self
            .pets
            .iter()
            .find(|p| {
                p.pet_name == form.pet_name
                    && !p.form_name.is_empty()
                    && p.form_name == form.form_name
            })
            .or_else(|| self.pets.iter().find(|p| p.pet_name == form.pet_name));
        if let Some(cat) = cat {
            form.primary_type = cat.primary_type.clone();
            form.secondary_type = cat.secondary_type.clone();
        }
    }

    /// v2 形态匹配：锚点约束 + 多候选 + 配色消歧 + 不可分不猜。
    ///
    /// 返回 `(形状距离, 命中条目)`；无索引条目/超阈值/不可分时条目为 `None`
    /// （`shape` 仍返回最佳距离，供置信度与诊断使用）。
    fn match_form_normalized<'a>(
        &'a self,
        pixels: &[u8],
        w: u32,
        h: u32,
        anchor_pet_name: &str,
        warnings: &mut Vec<String>,
    ) -> (u32, Option<&'a SpriteEntry>) {
        let cands = sprite_normalize::query_features(pixels, w, h);
        if cands.is_empty() {
            warnings.push("立绘区无法提取内容（背景判据全空），形态不猜".to_string());
            return (u32::MAX, None);
        }
        // 锚点约束：只在该精灵自己的形态里挑。全库最近邻在 v1 实测会把名字/形态带偏。
        let pool: Vec<&SpriteEntry> = self
            .sprites
            .iter()
            .filter(|e| e.pet_name == anchor_pet_name)
            .collect();
        if pool.is_empty() {
            warnings.push(format!("{anchor_pet_name} 无立绘索引条目（形态不猜）"));
            return (u32::MAX, None);
        }

        // 每条目取「跨候选最佳形状」；颜色随之记录（同形状时用于消歧）
        let mut scored: Vec<(u32, Option<f64>, &SpriteEntry)> = pool
            .iter()
            .map(|e| {
                let mut best: Option<(u32, Option<f64>)> = None;
                for c in &cands {
                    let shape = e.shape_distance(c);
                    let color = e.color_distance(c);
                    let better = match best {
                        None => true,
                        Some((bs, bc)) => {
                            shape < bs
                                || (shape == bs
                                    && match (color, bc) {
                                        (Some(x), Some(y)) => x < y,
                                        (Some(_), None) => true,
                                        _ => false,
                                    })
                        }
                    };
                    if better {
                        best = Some((shape, color));
                    }
                }
                let (shape, color) = best.unwrap_or((u32::MAX, None));
                (shape, color, *e)
            })
            .collect();
        scored.sort_by(|a, b| {
            a.0.cmp(&b.0).then(
                a.1.unwrap_or(f64::MAX)
                    .partial_cmp(&b.1.unwrap_or(f64::MAX))
                    .unwrap_or(std::cmp::Ordering::Equal),
            )
        });

        // TEMP-DIAG（LINEUP_FORM_DIAG=1）：候选内容框 + 全部候选打分，供换卡面风格时标定。
        // 默认关闭，零开销（std::env::var 仅在显式开启时读取）。
        if std::env::var("LINEUP_FORM_DIAG").is_ok() {
            eprintln!("[form_diag] pet={anchor_pet_name}");
            for c in &cands {
                eprintln!(
                    "  cand[{}] box={:?} px={} phash={:016x}",
                    c.source, c.content_box, c.content_pixels, c.phash
                );
            }
            for (shape, color, e) in &scored {
                let compat = *shape <= FORM_SHAPE_MAX
                    && color.map_or(true, |c| c <= FORM_COLOR_MAX);
                eprintln!(
                    "  {} shape={shape} color={:?} {}",
                    e.label(),
                    color.map(|c| (c * 1000.0).round() / 1000.0),
                    if compat { "" } else { "(出局)" }
                );
            }
        }

        let (best_shape, best_color, best) = scored[0];
        // 硬过滤：形状超阈值、或配色明显不符的条目出局。
        //
        // 配色必须先于「取最佳形状」生效——否则「形状最像但配色完全不符」的条目会
        // 抢占 best 并把整槽判成未命中（实测：星光狮卡面为银白「月光」美术，金黄
        // 「星光」形状更近，若先取形状再验色，正确条目根本没机会当选）。
        let compatible: Vec<&(u32, Option<f64>, &SpriteEntry)> = scored
            .iter()
            .filter(|(shape, color, _)| {
                *shape <= FORM_SHAPE_MAX && color.map_or(true, |c| c <= FORM_COLOR_MAX)
            })
            .collect();
        if compatible.is_empty() {
            let (shape, color, e) = scored[0];
            let reason = if shape > FORM_SHAPE_MAX {
                format!("立绘未达阈值（最近 {} {} d={shape}）", e.pet_name, e.label())
            } else {
                format!(
                    "立绘形状接近但配色不符（{} {} 配色差 {:.2}）",
                    e.pet_name,
                    e.label(),
                    color.unwrap_or(0.0)
                )
            };
            warnings.push(format!("{reason}，形态不猜"));
            return (shape, None);
        }

        let (best_shape, best_color, best) = *compatible[0];

        // 不可分判定：形状在歧义带内、且配色也接近（或颜色不可用）⇒ 同图不可分
        let mut rivals: Vec<&SpriteEntry> = Vec::new();
        for (shape, color, e) in compatible.iter().skip(1) {
            if *shape > best_shape + FORM_AMBIGUITY_BITS {
                break;
            }
            if e.form_name == best.form_name && e.variant == best.variant {
                continue;
            }
            let near = match (best_color, color) {
                (Some(a), Some(b)) => (b - a).abs() <= FORM_COLOR_MARGIN,
                _ => true,
            };
            if near {
                rivals.push(e);
            }
        }
        if !rivals.is_empty() {
            let mut labels = vec![best.label()];
            labels.extend(rivals.iter().map(|e| e.label()));
            warnings.push(format!(
                "多形态同图不可分（{}），形态名留空（不猜，L1-019）",
                labels.join(" / ")
            ));
            return (best_shape, None);
        }

        (best_shape, Some(best))
    }

    fn recognize_bloodline(
        &self,
        card: &RectF,
        input: &LineupScanInput,
        warnings: &mut Vec<String>,
    ) -> Option<RecognizedBloodline> {
        let rect = rect_from_card(card, BLOODLINE_LEFT, BLOODLINE_TOP, BLOODLINE_W, BLOODLINE_H);
        let (pixels, w, h) = crop_rect(&input.image_rgba, input.image_width, input.image_height, rect)?;
        if w == 0 || h == 0 || self.bloodlines.is_empty() {
            return None;
        }
        let query = compute_phash_from_rgba(&pixels, w, h);
        let mut best: Option<(&BloodlineEntry, u32)> = None;
        for b in &self.bloodlines {
            let d = hamming_distance(query, b.hash);
            if d <= PHASH_DISTANCE_THRESHOLD {
                if best.map_or(true, |(_, bd)| d < bd) {
                    best = Some((b, d));
                }
            }
        }
        match best {
            Some((b, _)) => Some(RecognizedBloodline {
                label: b.label.clone(),
                element_type: b.element_type.clone(),
                bloodline_type: b.bloodline_type.clone(),
            }),
            None => {
                warnings.push("血脉 pHash 未命中.".to_string());
                None
            }
        }
    }

    fn recognize_nature(
        &self,
        card: &RectF,
        input: &LineupScanInput,
        warnings: &mut Vec<String>,
    ) -> Option<RecognizedNature> {
        let rect = rect_from_card(card, NATURE_LEFT, NATURE_TOP, NATURE_W, NATURE_H);
        let text = region_text(input, &rect);
        if text.trim().is_empty() {
            warnings.push("性格区域无 OCR 文本".to_string());
            return None;
        }
        // 按长度降序匹配，避免短名先命中（如「冷静」被「理性」... 同长相近先命中可接受）
        let mut names: Vec<&String> = self.natures_by_name.keys().collect();
        names.sort_by(|a, b| b.chars().count().cmp(&a.chars().count()));
        for name in names {
            if text.contains(name.as_str()) {
                let entry = self.natures_by_name.get(name).unwrap();
                return Some(RecognizedNature {
                    name: name.clone(),
                    modifier: entry.modifier.clone(),
                });
            }
        }
        warnings.push(format!("性格区域文本未命中目录：{text:?}"));
        None
    }

    fn recognize_ivs(
        &self,
        card: &RectF,
        input: &LineupScanInput,
        warnings: &mut Vec<String>,
    ) -> Option<RecognizedIvs> {
        let rect = rect_from_card(card, IV_LEFT, IV_TOP, IV_W, IV_H);
        let text = region_text(input, &rect);
        if text.trim().is_empty() {
            warnings.push("个体值区域无 OCR 文本".to_string());
            return None;
        }
        match parse_ivs(&text) {
            Some(ivs) if ivs.any_set() => Some(ivs),
            other => {
                warnings.push(format!("个体值解析未取得有效值：{text:?}"));
                other
            }
        }
    }

    fn recognize_skills(
        &self,
        card: &RectF,
        input: &LineupScanInput,
        warnings: &mut Vec<String>,
    ) -> Vec<RecognizedSkill> {
        let rect = rect_from_card(card, SKILLS_LEFT, SKILLS_TOP, SKILLS_W, SKILLS_H);
        // 槽位几何 = card_scan_template 标签条（单一真相源，L1-016）。S5 实测两列起点
        // 不同（右列整体左移 ~75px），旧「区宽均分 4 槽」公式会把右列第 3/4 技能错配
        // 同槽——改按**最近条中心**归属。det 块（文本框）与模板精扫块（条框）中心都
        // 落在条内，最近条归属对两者同义。
        let bars = super::card_scan_template::skill_bars_for_card(
            card.left, card.top, card.width, card.height, input.image_width,
        );
        let bar_centers: Vec<f64> = bars.iter().map(|b| b.left + b.width / 2.0).collect();
        let mut ocr_slots: Vec<Option<String>> = vec![None; SKILL_SLOTS_PER_PET];
        let blocks: Vec<&OcrTextBox> = input
            .ocr_blocks
            .iter()
            .filter(|b| {
                let r = RectF {
                    left: b.left,
                    top: b.top,
                    width: b.width,
                    height: b.height,
                };
                rect_contains_center(&rect, r.center_x(), r.center_y())
            })
            .collect();
        for block in blocks {
            let Some(skill) = self.match_skill_name_text(block.text.trim()) else {
                continue;
            };
            let cx = block.left + block.width / 2.0;
            // 块处理顺序 = 调用方拼接顺序（det 在前、模板精扫在后）：同槽后到覆盖先到，
            // 模板精扫（放大 rec）证据质量更高，冲突时覆盖 det 误读（cardScanOcr.ts）。
            let idx = (0..SKILL_SLOTS_PER_PET)
                .min_by(|a, b| {
                    (cx - bar_centers[*a])
                        .abs()
                        .total_cmp(&(cx - bar_centers[*b]).abs())
                })
                .unwrap_or(0);
            if !ocr_slots.contains(&Some(skill.clone())) {
                ocr_slots[idx] = Some(skill);
            }
        }

        // ── 图标 pHash 侧（2026-11-20 双投票）：裁剪区 = card_scan_template 技能图块
        //    （插画区，y 到标签条顶为止；2026-11-21 S5 重标）。旧「槽左方形」公式裁在
        //    图块间隙/背景上，pHash 全 miss——几何修正后 B4 卡风格图标索引才可挂载。
        //    空槽（不足 4 技）裁到的是背景，距离超阈值自然不命中，不会伪造候选。──
        let tiles = super::card_scan_template::skill_tiles_for_card(
            card.left, card.top, card.width, card.height, input.image_width,
        );
        let icon_rows: Vec<IconRowMatch> = (0..SKILL_SLOTS_PER_PET)
            .map(|i| match tiles.get(i) {
                Some(tile) => {
                    let icon_rect = RectF {
                        left: tile.left,
                        top: tile.top,
                        width: tile.width,
                        height: tile.height,
                    };
                    match crop_rect(
                        &input.image_rgba,
                        input.image_width,
                        input.image_height,
                        icon_rect,
                    ) {
                        Some((pixels, w, h)) => {
                            let query = compute_phash_from_rgba(&pixels, w, h);
                            match_skill_icon_row(
                                &self.skill_icons,
                                query,
                                PHASH_DISTANCE_THRESHOLD,
                            )
                        }
                        None => IconRowMatch::default(),
                    }
                }
                None => IconRowMatch::default(),
            })
            .collect();

        // ── 逐槽合并（OCR x 槽位 ↔ 图标横排槽位），双证一致优先，冲突按强度仲裁 ──
        let mut used: Vec<String> = Vec::new();
        let mut any_hit = false;
        let merged: Vec<RecognizedSkill> = (0..SKILL_SLOTS_PER_PET)
            .map(|i| {
                let ocr = ocr_slots[i].as_deref();
                let (name, confidence, source, warning) =
                    merge_skill_row_vote(ocr, &icon_rows[i], i);
                if let Some(w) = warning {
                    warnings.push(w);
                }
                let name = match name {
                    Some(n) if used.contains(&n) => {
                        // 同卡重复技能名（OCR 误读/图标歧义残余）：保留首现，其后置空留痕
                        warnings.push(format!("技能槽{}重复命中「{n}」，已置空", i + 1));
                        any_hit = true;
                        None
                    }
                    Some(n) => {
                        any_hit = true;
                        used.push(n.clone());
                        Some(n)
                    }
                    None => None,
                };
                RecognizedSkill {
                    slot_index: i as u32,
                    recognized_name: name,
                    match_confidence: confidence,
                    match_source: source.map(|s| s.to_string()),
                }
            })
            .collect();
        if !any_hit {
            warnings.push("技能区未命中技能名".to_string());
        }
        merged
    }

    /// 文本命中技能名：①精确 ②子串（块文本包含目录名）③**受限模糊**（编辑距离=1 且
    /// 唯一候选且块文本 ≥2 字）——S5 卡艺术字 OCR 常见单字错（实测：叶绿光东→叶绿光束、
    /// 筑盐→筑梦、飞润→飞羽、无网→无风）；距离>1 或多候选不猜（L1-019）。
    fn match_skill_name_text(&self, text: &str) -> Option<String> {
        let t = text.trim();
        // 1) 精确匹配
        if self.skill_names.contains(t) {
            return Some(t.to_string());
        }
        let mut candidates: Vec<(&String, usize)> = self
            .skill_names
            .iter()
            .filter(|n| n.chars().count() >= 2)
            .map(|n| (n, n.chars().count()))
            .collect();
        candidates.sort_by(|a, b| b.1.cmp(&a.1));
        for (name, _) in &candidates {
            if t.contains(name.as_str()) {
                return Some(name.to_string());
            }
        }
        // 3) 受限模糊：编辑距离=1（char 级），仅当块文本 ≥2 字且唯一候选
        if t.chars().count() >= 2 {
            let mut fuzzy: Vec<&String> = candidates
                .iter()
                .filter(|(n, _)| edit_distance_at_most_1(t, n))
                .map(|(n, _)| *n)
                .collect();
            if fuzzy.len() == 1 {
                return Some(fuzzy.remove(0).to_string());
            }
        }
        None
    }

    // ── 队伍信息（名称 + 共鸣魔法）──

    fn recognize_team_info(
        &self,
        input: &LineupScanInput,
    ) -> (Option<String>, Option<RecognizedResonanceMagic>) {
        let pet_area_max_x = input.image_width as f64 * PET_AREA_WIDTH_RATIO;
        // 队伍名称：右侧信息区最顶部的 OCR 块
        let mut info_texts: Vec<&OcrTextBox> = input
            .ocr_blocks
            .iter()
            .filter(|b| b.center_x() > pet_area_max_x)
            .collect();
        info_texts.sort_by(|a, b| a.top.partial_cmp(&b.top).unwrap_or(std::cmp::Ordering::Equal));
        let team_name = info_texts.first().map(|b| b.text.trim().to_string());

        // 共鸣魔法：全图 OCR 文本命中目录（光合治愈/愿力强化/进化之力 等）
        let all_text: Vec<&str> = input.ocr_blocks.iter().map(|b| b.text.as_str()).collect();
        let mut resonance = None;
        for name in &self.resonance_by_name {
            if all_text.iter().any(|t| t.contains(name.0.as_str())) {
                let entry = &name.1;
                resonance = Some(RecognizedResonanceMagic {
                    name: name.0.clone(),
                    item_id: entry.item_id,
                    player_magic_id: entry.player_magic_id,
                    skill_id: entry.skill_id,
                });
                break;
            }
        }
        (team_name, resonance)
    }
}

// ════════════════════════════════════════════════════════════════
// 纯函数工具
// ════════════════════════════════════════════════════════════════

/// 由名称锚点反推卡片整体区域——S5 网格法（2026-11-21 实测替换旧公式）。
///
/// 旧公式（名字宽按卡宽 25% 反推）来自参考端旧布局；S5 卡名字仅占卡宽 ~15%，
/// 反推出窄小卡区导致全部子区错位。S5 网格规整（列分界 x=W/2、行分界 y=H/3），
/// 锚点只用于判定行列，卡区取网格单元（锚点文本本身仍提供精灵名）。
fn card_region_from_name_anchor(name: RectF, image_w: u32, image_h: u32) -> RectF {
    let (w, h) = (image_w as f64, image_h as f64);
    let col = if name.center_x() < w / 2.0 { 0u32 } else { 1 };
    let cy = name.center_y();
    let row = if cy < h / 3.0 {
        0
    } else if cy < h * 2.0 / 3.0 {
        1
    } else {
        2
    };
    let card_w = w / GRID_COLS as f64;
    let card_h = h / GRID_ROWS as f64;
    RectF {
        left: card_w * col as f64,
        top: card_h * row as f64,
        width: card_w,
        height: card_h,
    }
}

/// 从卡片区域按比例提取子区域。
fn rect_from_card(card: &RectF, left: f64, top: f64, w: f64, h: f64) -> RectF {
    RectF {
        left: card.left + card.width * left,
        top: card.top + card.height * top,
        width: card.width * w,
        height: card.height * h,
    }
}

// ── 技能图标 pHash 匹配 + 双投票合并（2026-11-20，对齐冻结参考端 SkillIconMatcher）──

/// 技能图标行匹配结果（阈值内候选 + 唯一化裁定）。
#[derive(Debug, Clone)]
struct IconRowMatch {
    /// 唯一最佳名：阈值内仅一名，或最佳距离领先次名 ≥2（歧义压制）；歧义时 None。
    name: Option<String>,
    /// 最佳距离对应的匹配置信度（`1 - d/64`；无候选 0.0）。
    confidence: f64,
    /// 阈值内全部候选名（按各自最佳距离升序去重；OCR 仲裁用）。
    candidates: Vec<String>,
    /// 最佳候选距离（供强匹配判定；无候选 u32::MAX）。
    best_distance: u32,
}

impl IconRowMatch {
    fn has_candidates(&self) -> bool {
        !self.candidates.is_empty()
    }
}

impl Default for IconRowMatch {
    /// 无候选语义：`best_distance = u32::MAX`（**不可**用 derive——u32 默认 0 会被
    /// `best_distance <= 8` 误判为强匹配）。
    fn default() -> Self {
        Self {
            name: None,
            confidence: 0.0,
            candidates: Vec::new(),
            best_distance: u32::MAX,
        }
    }
}

/// 单行图标 pHash → 索引最近邻（阈值 [`PHASH_DISTANCE_THRESHOLD`]）。
///
/// 歧义口径：同名多行（skill_uid 各异）自然去重；不同名共图标（如 偷师/念力膨胀 同
/// `JN_*.png`，登记 DBT-ENGINE-008）在阈值内出现 ≥2 个不同名时，只有距离差 ≥2 才取
/// 最佳名，否则视为歧义（`name = None`），交给 [`merge_skill_row_vote`] 用 OCR 仲裁。
fn match_skill_icon_row(index: &[SkillIconEntry], query: u64, threshold: u32) -> IconRowMatch {
    // name → 最佳距离（同名多行取最近）
    let mut best_by_name: HashMap<&str, u32> = HashMap::new();
    for e in index {
        let d = hamming_distance(query, e.hash);
        if d <= threshold {
            let slot = best_by_name.entry(e.skill_name.as_str()).or_insert(u32::MAX);
            if d < *slot {
                *slot = d;
            }
        }
    }
    if best_by_name.is_empty() {
        return IconRowMatch::default();
    }
    let mut ordered: Vec<(&str, u32)> = best_by_name.into_iter().collect();
    ordered.sort_by(|a, b| a.1.cmp(&b.1).then(a.0.cmp(b.0)));
    let (best_name, best_d) = ordered[0];
    let confidence = 1.0 - best_d as f64 / 64.0;
    // 唯一化：候选仅一名，或距离差 ≥2 压过次名；否则歧义（OCR 仲裁）
    let unique = ordered.len() == 1
        || ordered
            .get(1)
            .map_or(false, |(_, d2)| d2.saturating_sub(best_d) >= 2);
    IconRowMatch {
        name: unique.then(|| best_name.to_string()),
        confidence,
        candidates: ordered.iter().map(|(n, _)| n.to_string()).collect(),
        best_distance: best_d,
    }
}

/// 受限编辑距离判定：`a` 与 `b` 的 char 级编辑距离是否 ≤1（单字插入/删除/替换）。
/// 长度差 >1 直接 false；同长逐位比差异数；差一长做双指针跳过一次。
fn edit_distance_at_most_1(a: &str, b: &str) -> bool {
    let (a, b): (Vec<char>, Vec<char>) = (a.chars().collect(), b.chars().collect());
    match a.len().abs_diff(b.len()) {
        0 => a.iter().zip(&b).filter(|(x, y)| x != y).count() <= 1,
        1 => {
            let (long, short) = if a.len() > b.len() { (&a, &b) } else { (&b, &a) };
            let mut skipped = false;
            let (mut i, mut j) = (0usize, 0usize);
            while i < long.len() && j < short.len() {
                if long[i] == short[j] {
                    i += 1;
                    j += 1;
                } else if skipped {
                    return false;
                } else {
                    skipped = true;
                    i += 1;
                }
            }
            true
        }
        _ => false,
    }
}

/// OCR 名 × 图标行匹配 → 单技能槽合并结果 `(名, 置信度, 来源, 可选告警)`。
///
/// 仲裁规则（对齐参考端「文本/图标取置信度高者」的收紧版）：
/// - 双证一致（OCR 名在图标候选内）→ `(名, 1.0, "ocr+icon")`；
/// - 冲突：图标唯一名且距离 ≤8（强匹配）→ 取图标并留痕；否则保留 OCR 并留痕；
/// - 仅一侧命中 → 取该侧（图标侧带自身置信度）；
/// - 双侧皆空 / 图标歧义且无 OCR → None（歧义时留痕候选，不猜——L1-020 精神）。
fn merge_skill_row_vote(
    ocr: Option<&str>,
    icon: &IconRowMatch,
    slot: usize,
) -> (Option<String>, f64, Option<&'static str>, Option<String>) {
    let strong_icon = icon.best_distance <= 8;
    match (ocr, icon.name.as_deref()) {
        (Some(o), Some(n)) if o == n => (Some(n.to_string()), 1.0, Some("ocr+icon"), None),
        (Some(o), Some(n)) => {
            if strong_icon {
                (
                    Some(n.to_string()),
                    icon.confidence,
                    Some("icon"),
                    Some(format!("技能槽{}：OCR「{o}」与图标「{n}」不一致，取图标（强匹配）", slot + 1)),
                )
            } else {
                (
                    Some(o.to_string()),
                    1.0,
                    Some("ocr"),
                    Some(format!("技能槽{}：OCR「{o}」与图标「{n}」不一致，取OCR", slot + 1)),
                )
            }
        }
        (Some(o), None) => {
            if icon.has_candidates() && !icon.candidates.iter().any(|c| c == o) {
                // 图标有候选但都不含 OCR 名且未形成唯一名（歧义/弱匹配）——无仲裁依据，保留 OCR
            }
            (Some(o.to_string()), 1.0, Some("ocr"), None)
        }
        (None, Some(n)) => (Some(n.to_string()), icon.confidence, Some("icon"), None),
        (None, None) => {
            if icon.has_candidates() {
                (
                    None,
                    0.0,
                    None,
                    Some(format!(
                        "技能槽{}：图标歧义（候选：{}），且无 OCR 佐证，置空",
                        slot + 1,
                        icon.candidates.join("、")
                    )),
                )
            } else {
                (None, 0.0, None, None)
            }
        }
    }
}

/// 按矩形裁剪整图 RGBA（越界由 `crop_roi` 填透明黑）。返回 `(pixels, w, h)`。
fn crop_rect(rgba: &[u8], img_w: u32, img_h: u32, rect: RectF) -> Option<(Vec<u8>, u32, u32)> {
    let x = rect.left.max(0.0).round() as u32;
    let y = rect.top.max(0.0).round() as u32;
    let rw = rect.width.max(0.0).round() as u32;
    let rh = rect.height.max(0.0).round() as u32;
    if rw == 0 || rh == 0 {
        return None;
    }
    let region = RegionDef {
        id: "slot".to_string(),
        x,
        y,
        w: rw,
        h: rh,
    };
    let roi = crop_roi(rgba, img_w, img_h, &region);
    Some((roi.pixels, roi.width, roi.height))
}

/// 取矩形内（块中心在内）所有 OCR 块的文本拼接（保持 OCR 读序）。
fn region_text(input: &LineupScanInput, rect: &RectF) -> String {
    let parts: Vec<&str> = input
        .ocr_blocks
        .iter()
        .filter(|b| rect_contains_center(rect, b.center_x(), b.center_y()))
        .map(|b| b.text.as_str())
        .collect();
    parts.join(" ")
}

/// 块中心点是否处于矩形内。
fn rect_contains_center(rect: &RectF, cx: f64, cy: f64) -> bool {
    cx >= rect.left && cx <= rect.left + rect.width && cy >= rect.top && cy <= rect.top + rect.height
}

/// 解析 16 位十六进制 pHash 为 u64（可选带 0x 前缀）。
fn parse_phash(s: &str) -> Option<u64> {
    let t = s.trim();
    let t = t.strip_prefix("0x").unwrap_or(t);
    u64::from_str_radix(t, 16).ok()
}

/// 立绘 pHash 最近邻（汉明距离 ≤ 阈值）。
fn nearest_sprite(sprites: &[SpriteEntry], query: u64, threshold: u32) -> Option<(&SpriteEntry, u32)> {
    let mut best: Option<(&SpriteEntry, u32)> = None;
    for e in sprites {
        let d = hamming_distance(query, e.hash);
        if d <= threshold {
            if best.map_or(true, |(_, bd)| d < bd) {
                best = Some((e, d));
            }
        }
    }
    best
}

/// 个体值文本解析（属性名 + 紧跟数值）。
///
/// 支持参考端常见的「物攻 60 魔攻 60 …」形式：按属性关键字找后续连续数字。
/// 借鉴参考端 `_parseIndividualValues` 的属性名映射。关键字按（长中文优先）顺序匹配，
/// 记录命中位置与字节长度，避免别名（如 `hp`/`atk`）与中文关键字长度不一致导致越界切片。
fn parse_ivs(text: &str) -> Option<RecognizedIvs> {
    const KEYWORDS: [(&[&str], usize); 6] = [
        (&["生命", "whp", "hp"], 0),        // hp
        (&["物攻", "攻击", "atk"], 1),      // attack
        (&["魔攻", "matk", "magic_atk"], 2), // magic_attack
        (&["物防", "防御", "def"], 3),      // defense
        (&["魔防", "mdef", "magic_def"], 4), // magic_defense
        (&["速度", "速", "spd"], 5),        // speed
    ];
    let mut ivs = RecognizedIvs::zero();
    let mut found = 0u32;
    for (keywords, idx) in KEYWORDS {
        // 取最早命中的关键字（含其字节长度），避免「魔攻」被拆到「魔」等误命中。
        let mut matched: Option<(usize, usize)> = None;
        for kw in keywords {
            if let Some(p) = text.find(kw) {
                if matched.map_or(true, |(mp, _)| p < mp) {
                    matched = Some((p, kw.len()));
                }
            }
        }
        if let Some((pos, len)) = matched {
            let after = &text[pos + len..];
            if let Some(n) = leading_digits(after) {
                match idx {
                    0 => ivs.hp = n,
                    1 => ivs.attack = n,
                    2 => ivs.magic_attack = n,
                    3 => ivs.defense = n,
                    4 => ivs.magic_defense = n,
                    5 => ivs.speed = n,
                    _ => {}
                }
                found += 1;
            }
        }
    }
    if found >= 4 {
        Some(ivs)
    } else {
        None
    }
}

/// 读取字符串开头的连续数字（1..=3 位）。
fn leading_digits(s: &str) -> Option<u32> {
    let mut out = String::new();
    for c in s.trim_start().chars() {
        if c.is_ascii_digit() && out.len() < 3 {
            out.push(c);
        } else if !out.is_empty() {
            break;
        }
    }
    if out.is_empty() {
        None
    } else {
        out.parse().ok()
    }
}

/// 空槽位（失败）。
fn empty_slot(slot_index: u32, msg: &str) -> RecognizedPetSlot {
    RecognizedPetSlot {
        slot_index,
        recognized_pet_name: None,
        form: None,
        form_match_confidence: 0.0,
        nature: None,
        ivs: None,
        bloodline: None,
        skills: (0..SKILL_SLOTS_PER_PET)
            .map(|i| RecognizedSkill {
                slot_index: i as u32,
                recognized_name: None,
                match_confidence: 0.0,
                match_source: None,
            })
            .collect(),
        types: Vec::new(),
        status: "failed".to_string(),
        warnings: vec![msg.to_string()],
    }
}

/// 整体状态：全 recognized → recognized；任一 recognized/partial → partial；否则 failed。
fn overall_status(slots: &[RecognizedPetSlot]) -> String {
    if slots.is_empty() {
        return "failed".to_string();
    }
    let all_ok = slots.iter().all(|s| s.status == "recognized");
    let any = slots.iter().any(|s| s.status == "recognized" || s.status == "partial");
    if all_ok {
        "recognized".to_string()
    } else if any {
        "partial".to_string()
    } else {
        "failed".to_string()
    }
}

// ════════════════════════════════════════════════════════════════
// 单元测试（L2-004：纯函数可脱离平台单测）
// ════════════════════════════════════════════════════════════════

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parse_phash_hex() {
        assert_eq!(parse_phash("112e7bf1372fcede"), Some(0x112e7bf1372fcede));
        assert_eq!(parse_phash("0x0"), Some(0));
        assert_eq!(parse_phash("zzz"), None);
    }

    #[test]
    fn card_region_from_name_anchor_math() {
        // S5 网格法（2026-11-21 实测替换旧公式）：1695×915 图，锚点中心判定行列
        let name = RectF {
            left: 411.0,
            top: 33.0,
            width: 111.0,
            height: 40.0,
        };
        // 中心 (466.5, 53)：< W/2 与 < H/3 ⇒ 第 0 行第 0 列
        let card = card_region_from_name_anchor(name, 1695, 915);
        assert!((card.left - 0.0).abs() < 1e-9);
        assert!((card.top - 0.0).abs() < 1e-9);
        assert!((card.width - 847.5).abs() < 1e-9);
        assert!((card.height - 305.0).abs() < 1e-9);

        // 友爱星飞锚点（x1186-1327, y33-73）：中心 x>W/2 ⇒ 第 1 列
        let name2 = RectF { left: 1186.0, top: 33.0, width: 141.0, height: 40.0 };
        let card2 = card_region_from_name_anchor(name2, 1695, 915);
        assert!((card2.left - 847.5).abs() < 1e-9);
        assert!((card2.top - 0.0).abs() < 1e-9);

        // 鸡麻麻锚点（y636-675）：中心 y>2H/3 ⇒ 第 2 行
        let name3 = RectF { left: 411.0, top: 636.0, width: 113.0, height: 39.0 };
        let card3 = card_region_from_name_anchor(name3, 1695, 915);
        assert!((card3.top - 610.0).abs() < 1e-9);
    }

    #[test]
    fn leading_digits_basic() {
        assert_eq!(leading_digits("60 魔攻"), Some(60));
        assert_eq!(leading_digits("123abc"), Some(123));
        assert_eq!(leading_digits("abc"), None);
    }

    #[test]
    fn parse_ivs_by_labels() {
        let ivs = parse_ivs("生命 100 物攻 60 物防 55 魔攻 70 魔防 65 速度 90").unwrap();
        assert_eq!(ivs.hp, 100);
        assert_eq!(ivs.attack, 60);
        assert_eq!(ivs.magic_attack, 70);
        assert_eq!(ivs.defense, 55);
        assert_eq!(ivs.magic_defense, 65);
        assert_eq!(ivs.speed, 90);
    }

    #[test]
    fn parse_ivs_incomplete_is_none() {
        assert!(parse_ivs("生命 100 物攻 60").is_none());
    }

    #[test]
    fn parse_ivs_alias_no_panic() {
        // 别名（hp/atk/def/magic_atk）与中文关键字字节长度不同，回归验证越界切片已修复。
        let ivs = parse_ivs("hp 100 atk 60 def 55 magic_atk 70").unwrap();
        assert_eq!(ivs.hp, 100);
        assert_eq!(ivs.attack, 60);
        assert_eq!(ivs.defense, 55);
        assert_eq!(ivs.magic_attack, 70);
    }

    #[test]
    fn overall_status_logic() {
        let ok = |s: &str| RecognizedPetSlot {
            slot_index: 0,
            recognized_pet_name: None,
            form: None,
            form_match_confidence: 0.0,
            nature: None,
            ivs: None,
            bloodline: None,
            skills: Vec::new(),
            types: Vec::new(),
            status: s.to_string(),
            warnings: Vec::new(),
        };
        assert_eq!(overall_status(&[ok("recognized"), ok("recognized")]), "recognized");
        assert_eq!(overall_status(&[ok("recognized"), ok("failed")]), "partial");
        assert_eq!(overall_status(&[ok("failed"), ok("failed")]), "failed");
    }

    // ── 图标 pHash + OCR 双投票（2026-11-20）──

    fn icon_entry(name: &str, hash: u64) -> SkillIconEntry {
        SkillIconEntry {
            skill_name: name.to_string(),
            hash,
        }
    }

    /// 距离 0 / 距离 20 的两个确定性探针哈希（位模式差异稳定）。
    fn probe_hashes() -> (u64, u64) {
        let near = compute_phash_from_rgba(&white_black_half(8, 8), 8, 8);
        // 翻转若干位构造远距离参照（≥16：任意阈值外）
        let far = near ^ 0x00ff_00ff_00ff_00ff;
        (near, far)
    }

    /// 左白右黑 8×8 RGBA（pHash 结构稳定可复现）。
    fn white_black_half(w: u32, h: u32) -> Vec<u8> {
        let mut v = Vec::with_capacity((w * h * 4) as usize);
        for y in 0..h {
            for x in 0..w {
                let white = x < w / 2;
                let px = if white { 255 } else { 0 };
                v.extend_from_slice(&[px, px, px, 255]);
            }
        }
        v
    }

    #[test]
    fn icon_row_match_unique_and_ambiguous() {
        let (near, far) = probe_hashes();
        // 唯一名命中：距离 0 → name + 满置信
        let index = vec![icon_entry("筑梦", near), icon_entry("蛋壳", far)];
        let m = match_skill_icon_row(&index, near, 10);
        assert_eq!(m.name.as_deref(), Some("筑梦"));
        assert!(m.confidence > 0.99);
        assert_eq!(m.candidates, vec!["筑梦".to_string()]);

        // 同名两行（不同 uid 同图标）：自然去重，仍唯一命中
        let index_dup = vec![
            icon_entry("严霜", near),
            icon_entry("严霜", near),
            icon_entry("蛋壳", far),
        ];
        let m = match_skill_icon_row(&index_dup, near, 10);
        assert_eq!(m.name.as_deref(), Some("严霜"));
        assert_eq!(m.candidates.len(), 1);

        // 不同名共图标（同 phash）：歧义 → name None、候选两名（DBT-ENGINE-008 偷师/念力膨胀 同型）
        let index_amb = vec![icon_entry("偷师", near), icon_entry("念力膨胀", near)];
        let m = match_skill_icon_row(&index_amb, near, 10);
        assert!(m.name.is_none());
        assert_eq!(m.candidates.len(), 2);
        assert!(m.confidence > 0.99);

        // 歧义但距离差 ≥2：取最佳名（次名 = near 异或 3 位）
        let second = near ^ 0b111;
        let index_margin = vec![icon_entry("甲", near), icon_entry("乙", second)];
        let m = match_skill_icon_row(&index_margin, near, 10);
        assert_eq!(m.name.as_deref(), Some("甲"));

        // 无候选：全空
        let m = match_skill_icon_row(&index, far ^ 0xffff_0000_0000_0000, 10);
        assert!(m.name.is_none());
        assert!(!m.has_candidates());
        assert_eq!(m.best_distance, u32::MAX);
    }

    #[test]
    fn merge_vote_agree_conflict_and_fallback() {
        let (near, _) = probe_hashes();
        // 双证一致 → ocr+icon 满置信
        let icon = match_skill_icon_row(&[icon_entry("筑梦", near)], near, 10);
        let (n, c, s, w) = merge_skill_row_vote(Some("筑梦"), &icon, 0);
        assert_eq!(n.as_deref(), Some("筑梦"));
        assert!((c - 1.0).abs() < 1e-9);
        assert_eq!(s, Some("ocr+icon"));
        assert!(w.is_none());

        // 冲突 + 图标强匹配（距离 0 ≤8）→ 取图标并留痕
        let (n, _, s, w) = merge_skill_row_vote(Some("误读"), &icon, 1);
        assert_eq!(n.as_deref(), Some("筑梦"));
        assert_eq!(s, Some("icon"));
        assert!(w.is_some());

        // 冲突 + 图标弱匹配（距离 9 >8）→ 保留 OCR
        let weak_hash = near ^ 0b1_1111_1111; // 9 位翻转
        let weak = match_skill_icon_row(&[icon_entry("乙", weak_hash)], near, 10);
        assert_eq!(weak.best_distance, 9);
        let (n, _, s, _) = merge_skill_row_vote(Some("OCR名"), &weak, 2);
        assert_eq!(n.as_deref(), Some("OCR名"));
        assert_eq!(s, Some("ocr"));

        // 仅图标（OCR 缺位）→ icon 来源
        let (n, _, s, w) = merge_skill_row_vote(None, &icon, 3);
        assert_eq!(n.as_deref(), Some("筑梦"));
        assert_eq!(s, Some("icon"));
        assert!(w.is_none());

        // 图标歧义 + OCR 在候选内 → OCR 胜出且视为一致（ocr 来源）
        let amb = match_skill_icon_row(&[icon_entry("偷师", near), icon_entry("念力膨胀", near)], near, 10);
        let (n, _, s, w) = merge_skill_row_vote(Some("念力膨胀"), &amb, 4);
        assert_eq!(n.as_deref(), Some("念力膨胀"));
        assert_eq!(s, Some("ocr"));
        assert!(w.is_none());

        // 图标歧义 + 无 OCR → 置空 + 歧义告警（不猜）
        let (n, c, s, w) = merge_skill_row_vote(None, &amb, 5);
        assert!(n.is_none());
        assert_eq!(c, 0.0);
        assert!(s.is_none());
        let warning = w.expect("歧义应有告警");
        assert!(warning.contains("歧义") && warning.contains("偷师"));

        // 双侧皆空 → 全空无告警
        let empty = IconRowMatch::default();
        let (n, _, _, w) = merge_skill_row_vote(None, &empty, 6);
        assert!(n.is_none() && w.is_none());
    }

    #[test]
    fn recognized_skill_json_backward_compatible() {
        // match_source None 不序列化（旧 Android 解析方零影响）；Some 时为增量字段。
        let s = RecognizedSkill {
            slot_index: 2,
            recognized_name: Some("筑梦".to_string()),
            match_confidence: 1.0,
            match_source: Some("ocr+icon".to_string()),
        };
        let json = serde_json::to_string(&s).unwrap();
        assert!(json.contains("\"match_source\":\"ocr+icon\""));
        let s2 = RecognizedSkill {
            slot_index: 2,
            recognized_name: Some("筑梦".to_string()),
            match_confidence: 1.0,
            match_source: None,
        };
        let json2 = serde_json::to_string(&s2).unwrap();
        assert!(!json2.contains("match_source"));
    }

    /// 本机离线回放（--ignored）：真实「空间队」卡（1695×915）+ **det 全图块 + 模板
    /// 标签条放大精扫块**（v2 合并块）→ 完整识别器 → 断言 6 卡名字与技能 ≥18/24
    /// （B2 基线：det-only 9/24 → 精扫后 ≥18/24，规划 docs/规划_扫图识别提升_v1_20261121.md）。
    /// 前置：repo 根存在 _tmp_space_team.rgba / _tmp_space_team_blocks_v2.json
    /// （det 块由 _tmp_scan_offline.py 产出；v2 = det + 24 条 bar 精扫，由
    /// `_tmp_scan_bars_offline.py` 产出），assets/seed_data 7 件齐。
    #[test]
    #[ignore = "本机取证用：依赖真实截图转储与种子数据，不进 CI"]
    fn real_space_team_replay() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..")
            .canonicalize()
            .unwrap();
        let rgba_path = root.join("_tmp_space_team.rgba");
        let blocks_path = root.join("_tmp_space_team_blocks_v2.json");
        let rgba = std::fs::read(&rgba_path).unwrap_or_else(|e| panic!("读 RGBA 失败（先跑转储脚本）: {e}"));
        let blocks_json = std::fs::read_to_string(&blocks_path)
            .unwrap_or_else(|e| panic!("读 v2 块失败（先跑 python -I -X utf8 _tmp_scan_bars_offline.py）: {e}"));
        let blocks: Vec<OcrTextBox> = serde_json::from_str(&blocks_json).unwrap();

        // ── 几何防漂移：v2 中的 24 条模板精扫块矩形必须与 Rust 侧 skill_bars_for_card
        //    重算结果一致（±3px）——Python 镜像常量与本模块几何漂移在此红（B2 口径）。
        let (iw, ih) = (1695u32, 915u32);
        let card_w = iw as f64 / 2.0;
        let card_h = ih as f64 / 3.0;
        let mut matched = 0usize;
        for slot in 0..6u32 {
            let (cx, cy) = (card_w * (slot % 2) as f64, card_h * (slot / 2) as f64);
            for bar in super::super::card_scan_template::skill_bars_for_card(cx, cy, card_w, card_h, iw) {
                let hit = blocks.iter().any(|b| {
                    (b.left - bar.left).abs() <= 3.0
                        && (b.top - bar.top).abs() <= 3.0
                        && (b.width - bar.width).abs() <= 3.0
                        && (b.height - bar.height).abs() <= 3.0
                });
                assert!(hit, "卡{slot} 标签条 {bar:?} 在 v2 块中无对应精扫块（几何漂移或未跑精扫脚本）");
                matched += 1;
            }
        }
        assert_eq!(matched, 24, "标签条应恰 24 条");

        // 装配 7 JSON（与 wasm/Android 装配同形：pets 展平 / skills 目录 / natures 构造）
        let sd = |n: &str| std::fs::read_to_string(root.join("assets/seed_data").join(n)).unwrap();
        let pets_raw: serde_json::Value = serde_json::from_str(&sd("pets.json")).unwrap();
        let mut flat = Vec::new();
        for fam in pets_raw["pets"].as_array().unwrap() {
            for f in fam["forms"].as_array().unwrap() {
                let mut e = serde_json::json!({
                    "pet_name": f["pet_name"], "form_name": f["form_name"],
                    "form_type": f["form_type"], "primary_type": f["primary_type"],
                });
                if let Some(s) = f["secondary_type"].as_str() {
                    if !s.is_empty() { e["secondary_type"] = serde_json::json!(s); }
                }
                flat.push(e);
            }
        }
        let skills_raw: serde_json::Value = serde_json::from_str(&sd("skills.json")).unwrap();
        let conf_raw: serde_json::Value = serde_json::from_str(&sd("skills_game_conf.json")).unwrap();
        let conf = &conf_raw["skills"];
        let mut sk = Vec::new();
        for s in skills_raw["skills"].as_array().unwrap() {
            let id = s["id"].as_i64().unwrap();
            let canon = conf[&id.to_string()]["name"].as_str().unwrap_or_else(|| s["name"].as_str().unwrap());
            let mut e = serde_json::json!({ "skill_uid": s["skill_uid"], "skill_name": canon });
            if let Some(t) = s["type"].as_str() { if !t.is_empty() { e["element_type"] = serde_json::json!(t); } }
            sk.push(e);
        }
        // natures：30 条（名字 + 中文 modifier 占位——回放只断言名字/技能，不依赖 nature）
        let natures = serde_json::json!({ "natures": [ {"name":"大胆"},{"name":"固执"},{"name":"调皮"},
            {"name":"勇敢"},{"name":"逞强"},{"name":"稳重"},{"name":"天真"},{"name":"懒散"},{"name":"悠闲"},
            {"name":"坦率"},{"name":"聪明"},{"name":"专注"},{"name":"偏执"},{"name":"冷静"},{"name":"理性"},
            {"name":"警惕"},{"name":"温顺"},{"name":"害羞"},{"name":"慎重"},{"name":"焦虑"},{"name":"胆小"},
            {"name":"急躁"},{"name":"开朗"},{"name":"莽撞"},{"name":"热情"},{"name":"沉默"},{"name":"忧郁"},
            {"name":"平和"},{"name":"粗心"},{"name":"踏实"} ] });

        let recognizer = LineupRecognizer::new(
            &serde_json::to_string(&serde_json::json!({ "pets": flat })).unwrap(),
            &serde_json::to_string(&serde_json::json!({ "skills": sk })).unwrap(),
            &natures.to_string(),
            &sd("resonance_magics.json"),
            &sd("sprite_phash.json"),
            &sd("bloodline_phash.json"),
            &sd("skill_icon_phash.json"),
        )
        .expect("装配失败");

        let input = LineupScanInput {
            image_width: 1695,
            image_height: 915,
            image_rgba: rgba,
            ocr_blocks: blocks,
        };
        let result = recognizer.recognize(&input);
        println!("overall={} anchors-warn={:?}", result.overall_status, result.warnings);
        for s in &result.slots {
            let skills: Vec<String> = s.skills.iter()
                .map(|k| format!("{}({:?}{})", k.recognized_name.clone().unwrap_or_default(), k.match_source.clone().unwrap_or_default(), k.match_confidence))
                .collect();
            println!(
                "slot{} [{}] name={:?} nature={:?} blood={:?} skills={}",
                s.slot_index, s.status, s.recognized_pet_name, s.nature, s.bloodline, skills.join(",")
            );
        }
        // 断言：6 卡名字全部识别（顺序 = 行优先排序：奇丽花/友爱星飞/绒光优优/乌拉塔/鸡麻麻/星光狮）
        let names: Vec<Option<String>> = result.slots.iter().map(|s| s.recognized_pet_name.clone()).collect();
        for expect in ["奇丽花", "友爱星飞", "绒光优优", "乌拉塔", "鸡麻麻", "星光狮"] {
            assert!(
                names.iter().any(|n| n.as_deref() == Some(expect)),
                "{expect} 未识别到：{names:?}"
            );
        }
        // B2 主断言：技能总命中 ≥18/24（基线 det-only 9/24；精扫救回 det 漏检/误读槽）。
        let total_skills: usize = result
            .slots
            .iter()
            .map(|s| s.skills.iter().filter(|k| k.recognized_name.is_some()).count())
            .sum();
        assert!(
            total_skills >= 18,
            "技能命中 {total_skills}/24 < 18（B2 目标）：{:?}",
            result
                .slots
                .iter()
                .map(|s| (
                    s.recognized_pet_name.clone().unwrap_or_default(),
                    s.skills.iter().map(|k| k.recognized_name.clone().unwrap_or_default()).collect::<Vec<_>>()
                ))
                .collect::<Vec<_>>()
        );
        // 技能抽查（v2 精扫实测 conf ≥0.8 的稳定命中；未被库收录/多候选拒猜槽不列）：
        // 奇丽花 4/4；友爱星飞 甜心续航/无风；绒光优优 虹光冲击/流沙；乌拉塔 下注；
        // 鸡麻麻 赤子之心/击鼓传花/飞羽；星光狮 闪光弹/光之矛/加大功率。
        let by_name = |nm: &str| result.slots.iter().find(|s| s.recognized_pet_name.as_deref() == Some(nm)).unwrap();
        for (pet, expect) in [
            ("奇丽花", "纤维化"), ("奇丽花", "花炮"), ("奇丽花", "叶绿光束"), ("奇丽花", "光能聚集"),
            ("友爱星飞", "甜心续航"), ("友爱星飞", "无风"),
            ("绒光优优", "虹光冲击"), ("绒光优优", "流沙"),
            ("乌拉塔", "下注"),
            ("鸡麻麻", "赤子之心"), ("鸡麻麻", "击鼓传花"), ("鸡麻麻", "飞羽"),
            ("星光狮", "闪光弹"), ("星光狮", "光之矛"), ("星光狮", "加大功率"),
        ] {
            let slot = by_name(pet);
            assert!(
                slot.skills.iter().any(|k| k.recognized_name.as_deref() == Some(expect)),
                "{pet} 技能 {expect} 未命中：{:?}",
                slot.skills.iter().map(|k| &k.recognized_name).collect::<Vec<_>>()
            );
        }
    }

    /// B3 验收：真实「空间队」卡的**形态识别**（内容归一 + 锚点约束 + 异色）。
    ///
    /// 基线（v1 整块 pHash + 全库最近邻）：形态 0/6，且 6 张卡的名字被错误视觉覆盖。
    /// 目标：6/6 精灵名（锚点）不被动摇；形态能给出即给对、不可分即留空：
    /// - 奇丽花 / 友爱星飞 / 绒光优优：单形态 ⇒ form_name 空 + 置信度 > 0（确有命中）
    /// - 乌拉塔：极昼的样子（卡面美术 = 极昼；极夜为另一套美术）
    /// - 星光狮：月光能量的样子（卡面为银白「月光」，非金黄「星光」）
    /// - 鸡麻麻：卡面是**异色**美术 ⇒ `variant = shiny`，form_name 空（默认形态无异色名）
    ///
    /// 前置：repo 根 `_tmp_space_team.rgba` + det 块 JSON（`_tmp_space_team_blocks*.json`，
    /// 优先 v2 合并块）；`assets/seed_data` 7 件齐（含 v2 立绘索引）。
    #[test]
    #[ignore = "本机取证用：依赖真实截图转储与种子数据，不进 CI"]
    fn real_space_team_form_replay() {
        let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../..")
            .canonicalize()
            .unwrap();
        let rgba = std::fs::read(root.join("_tmp_space_team.rgba"))
            .unwrap_or_else(|e| panic!("读 RGBA 失败（先跑转储脚本）: {e}"));
        // 形态识别只用名称锚点：v2（det+模板精扫）优先，回退 det-only 块
        let blocks_path = ["_tmp_space_team_blocks_v2.json", "_tmp_space_team_blocks.json"]
            .iter()
            .map(|n| root.join(n))
            .find(|p| p.is_file())
            .expect("缺少 det 块 JSON（_tmp_space_team_blocks*.json）");
        let blocks: Vec<OcrTextBox> =
            serde_json::from_str(&std::fs::read_to_string(&blocks_path).unwrap()).unwrap();

        // 只需 pets 目录 + 3 个 pHash 索引；技能/性格/共鸣用空目录（形态识别不消费）
        let sd = |n: &str| std::fs::read_to_string(root.join("assets/seed_data").join(n)).unwrap();
        let pets_raw: serde_json::Value = serde_json::from_str(&sd("pets.json")).unwrap();
        let mut flat = Vec::new();
        for fam in pets_raw["pets"].as_array().unwrap() {
            for f in fam["forms"].as_array().unwrap() {
                let mut e = serde_json::json!({
                    "pet_name": f["pet_name"], "form_name": f["form_name"],
                    "form_type": f["form_type"], "primary_type": f["primary_type"],
                });
                if let Some(s) = f["secondary_type"].as_str() {
                    if !s.is_empty() {
                        e["secondary_type"] = serde_json::json!(s);
                    }
                }
                flat.push(e);
            }
        }
        let recognizer = LineupRecognizer::new(
            &serde_json::json!({ "pets": flat }).to_string(),
            r#"{"skills":[]}"#,
            r#"{"natures":[]}"#,
            r#"{"resonance_magics":[]}"#,
            &sd("sprite_phash.json"),
            &sd("bloodline_phash.json"),
            &sd("skill_icon_phash.json"),
        )
        .expect("装配失败");
        assert!(
            recognizer.sprite_normalized,
            "立绘索引必须是 v2（normalize=content）；请先 cargo run -p battle-ai --example gen_sprite_phash"
        );

        let input = LineupScanInput {
            image_width: 1695,
            image_height: 915,
            image_rgba: rgba,
            ocr_blocks: blocks,
        };
        let result = recognizer.recognize(&input);

        // 诊断输出（阈值标定依据）
        for s in &result.slots {
            let form = s.form.as_ref();
            println!(
                "slot{} [{}] pet={:?} form={:?} variant={:?} conf={:.3} warn={:?}",
                s.slot_index,
                s.status,
                s.recognized_pet_name,
                form.map(|f| f.form_name.clone()),
                form.and_then(|f| f.variant.clone()),
                s.form_match_confidence,
                s.warnings
            );
        }

        let slot_of = |name: &str| {
            result
                .slots
                .iter()
                .find(|s| s.recognized_pet_name.as_deref() == Some(name))
                .unwrap_or_else(|| panic!("{name} 未识别到名称锚点"))
        };
        let form_of = |name: &str| slot_of(name).form.as_ref().expect("form 必须存在");

        // 6/6 名称锚点仍在（视觉不得改写名字）
        assert_eq!(
            result
                .slots
                .iter()
                .filter(|s| s.recognized_pet_name.is_some())
                .count(),
            6,
            "名称锚点应 6/6：{:?}",
            result.slots.iter().map(|s| &s.recognized_pet_name).collect::<Vec<_>>()
        );

        // 单形态：形态名为空，但置信度 > 0.3（证明真命中，而不是「什么都没匹配也留空」）
        for name in ["奇丽花", "友爱星飞", "绒光优优"] {
            assert_eq!(form_of(name).form_name, "", "{name} 单形态不应有形态名");
            assert!(
                slot_of(name).form_match_confidence > 0.3,
                "{name} 形态置信度过低（{:.3}），立绘未命中",
                slot_of(name).form_match_confidence
            );
        }

        // 多形态：卡面美术可分辨时必须给出形态
        assert_eq!(form_of("乌拉塔").form_name, "极昼的样子", "乌拉塔卡面为极昼美术");
        assert_eq!(
            form_of("星光狮").form_name,
            "月光能量的样子",
            "星光狮卡面为月光（银白）美术"
        );

        // 异色：鸡麻麻 卡面 = JL_jimama_yise，应命中 shiny 条目（异色不是形态名）
        let jm = form_of("鸡麻麻");
        assert_eq!(jm.form_name, "", "异色不是形态名，form_name 应为空");
        assert_eq!(jm.variant.as_deref(), Some("shiny"), "鸡麻麻 卡面应为异色");
    }

    /// 白底 + 中央色块（构造查询图）。
    fn synth_card(w: u32, h: u32, rgb: [u8; 3]) -> Vec<u8> {
        let mut img = vec![255u8; (w * h * 4) as usize];
        for y in (h * 3 / 10)..(h * 7 / 10) {
            for x in (w * 3 / 10)..(w * 7 / 10) {
                let i = ((y * w + x) * 4) as usize;
                img[i] = rgb[0];
                img[i + 1] = rgb[1];
                img[i + 2] = rgb[2];
                img[i + 3] = 255;
            }
        }
        img
    }

    /// P1-3：同图多形态（索引共用同一 hash/配色）⇒ 形态名留空 + 「不可分」告警，不猜。
    #[test]
    fn form_ambiguous_same_art_leaves_form_empty() {
        let (w, h) = (200u32, 200u32);
        let img = synth_card(w, h, [200, 60, 60]);
        let cands = sprite_normalize::query_features(&img, w, h);
        let c = cands.iter().find(|c| c.source == "bg").expect("应有 bg 候选");
        let phash = format!("{:016x}", c.phash);
        let entry = |form: &str| {
            serde_json::json!({
                "pet_name": "测试兽", "form_name": form, "form_type": "variant",
                "variant": "normal", "phash": phash,
                "hue_hist": c.hue_hist.to_vec(), "mean_rgb": c.mean_rgb.to_vec(),
            })
        };
        let sprite_json = serde_json::json!({
            "version": 2, "normalize": "content",
            "sprites": [entry(""), entry("红形态")],
        })
        .to_string();
        let rec = LineupRecognizer::new(
            r#"{"pets":[{"pet_name":"测试兽","form_name":"","form_type":"default","primary_type":"火"}]}"#,
            r#"{"skills":[]}"#,
            r#"{"natures":[]}"#,
            r#"{"resonance_magics":[]}"#,
            &sprite_json,
            r#"{"icons":[]}"#,
            r#"{"icons":[]}"#,
        )
        .expect("装配失败");

        let mut warnings = Vec::new();
        let (shape, matched) = rec.match_form_normalized(&img, w, h, "测试兽", &mut warnings);
        assert_eq!(shape, 0, "同图条目距离应为 0");
        assert!(matched.is_none(), "同图多形态必须留空（不猜）");
        assert!(
            warnings.iter().any(|w| w.contains("不可分")),
            "应给出不可分告警：{warnings:?}"
        );
    }

    /// 锚点约束：索引里没有该精灵 ⇒ 形态不猜（且不会误取别的精灵）。
    #[test]
    fn form_anchor_without_index_entry_stays_empty() {
        let (w, h) = (200u32, 200u32);
        let img = synth_card(w, h, [60, 120, 220]);
        let rec = LineupRecognizer::new(
            r#"{"pets":[{"pet_name":"无图兽","form_name":"","form_type":"default"}]}"#,
            r#"{"skills":[]}"#,
            r#"{"natures":[]}"#,
            r#"{"resonance_magics":[]}"#,
            r#"{"version":2,"normalize":"content","sprites":[]}"#,
            r#"{"icons":[]}"#,
            r#"{"icons":[]}"#,
        )
        .expect("装配失败");
        let mut warnings = Vec::new();
        let (shape, matched) = rec.match_form_normalized(&img, w, h, "无图兽", &mut warnings);
        assert_eq!(shape, u32::MAX);
        assert!(matched.is_none());
        assert!(
            warnings.iter().any(|w| w.contains("无立绘索引")),
            "应提示缺索引：{warnings:?}"
        );
    }
}
