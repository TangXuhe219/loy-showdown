// Loy Showdown · 桌面端（Tauri）边界 DTO 模块
//
// 与 core/wasm（wasm-bindgen → Web）同模式：damage-core 的类型未派生 serde，
// 为避免给核心 crate 增加序列化依赖，本模块定义等价 DTO 并实现 From/Into 转换。
//
// 字段命名 snake_case（对齐 core/wasm 的 Wasm* DTO），JS 侧 tauri.ts 按此契约传参。
//
// ✅ 符合 L1-001（core 纯逻辑层不依赖平台 crate）、L1-012（跨语言边界收敛于平台层）

use serde::{Deserialize, Serialize};

// ══════════════════════════════════════════
//  DTO 类型（Tauri 命令入参/出参）
// ══════════════════════════════════════════

/// 精灵实际六项属性（JS 对象 ↔ damage_core::PetStats）。
#[derive(Serialize, Deserialize)]
pub struct DtoPetStats {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}

/// 精灵种族值（JS 对象 ↔ damage_core::PetBaseStats）。
#[derive(Serialize, Deserialize)]
pub struct DtoPetBaseStats {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}

/// 个体值（JS 对象 ↔ damage_core::IndividualValues）。
#[derive(Serialize, Deserialize)]
pub struct DtoIndividualValues {
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
}

/// 性格修正（JS 对象 ↔ damage_core::NatureModifier）。
/// 属性名为英文枚举名（"hp"/"attack"/"magic_attack"/"defense"/"magic_defense"/"speed"），null 表示无修正。
#[derive(Serialize, Deserialize)]
pub struct DtoNatureModifier {
    pub increased: Option<String>,
    pub decreased: Option<String>,
}

/// 技能信息（JS 对象 ↔ damage_core::Skill）。
#[derive(Serialize, Deserialize)]
pub struct DtoSkill {
    pub name: String,
    pub base_power: i32,
    /// "physical" / "magical"
    pub category: String,
}

/// 伤害计算上下文（JS 对象 ↔ damage_core::BattleContext）。
#[derive(Serialize, Deserialize)]
pub struct DtoBattleContext {
    pub attacker_level: i32,
    pub fixed_power_delta: i32,
    pub power_percent_delta: f64,
    pub trait_power_percent_delta: f64,
    pub same_type_modifier: f64,
    pub type_modifier: f64,
    pub attack_defense_rank_modifier: f64,
    pub final_modifier: f64,
    /// "normal" / "floor" / "ceil"
    pub rounding_mode: String,
}

/// 伤害分步结果（JS 对象 ↔ damage_core::DamageBreakdown）。
#[derive(Serialize, Deserialize)]
pub struct DtoDamageBreakdown {
    pub base_power_zone: i32,
    pub effective_power: i32,
    pub display_power: f64,
    pub attack_value: i32,
    pub defense_value: i32,
    pub level_coefficient: f64,
    pub raw_damage: f64,
}

/// 伤害结果（JS 对象 ↔ damage_core::DamageResult）。
#[derive(Serialize, Deserialize)]
pub struct DtoDamageResult {
    pub damage: i32,
    pub hp_percent: f64,
    pub breakdown: DtoDamageBreakdown,
}

/// 窗口客户区截图结果（Tauri `capture_window` 出参）。
///
/// 对齐 Flutter `WindowCaptureResult`：
/// - `path`：已落盘的 PNG 绝对路径（标定页可据此记录来源）
/// - `title`：目标窗口标题（用于加载后提示，如「窗口截图:xxx」）
/// - `width` / `height`：截图像素尺寸（客户区，不含标题栏/边框）
/// - `data_url`：`data:image/png;base64,...`，前端直接用于 `<img>` 展示（大图走 base64，
///   避免依赖 Tauri asset protocol 的 scope 配置，跨环境更稳）
#[derive(Serialize)]
pub struct DtoWindowCapture {
    pub path: String,
    pub title: String,
    pub width: u32,
    pub height: u32,
    pub data_url: String,
}

// ══════════════════════════════════════════
//  解析辅助（对齐 core/wasm 的 parse_*）
// ══════════════════════════════════════════

/// 属性英文名 → StatType（未知返回 None，调用方兜底为中性）。
fn parse_stat_type(name: &str) -> Option<damage_core::StatType> {
    use damage_core::StatType::*;
    match name {
        "hp" => Some(Hp),
        "attack" => Some(Attack),
        "magic_attack" => Some(MagicAttack),
        "defense" => Some(Defense),
        "magic_defense" => Some(MagicDefense),
        "speed" => Some(Speed),
        _ => None,
    }
}

/// 技能分类字符串 → SkillCategory（未知兜底 Physical）。
fn parse_skill_category(name: &str) -> damage_core::SkillCategory {
    match name {
        "magical" => damage_core::SkillCategory::Magical,
        _ => damage_core::SkillCategory::Physical,
    }
}

/// 取整模式字符串 → RoundingMode（未知兜底 Normal）。
fn parse_rounding_mode(name: &str) -> damage_core::RoundingMode {
    match name {
        "floor" => damage_core::RoundingMode::Floor,
        "ceil" => damage_core::RoundingMode::Ceil,
        _ => damage_core::RoundingMode::Normal,
    }
}

// ══════════════════════════════════════════
//  转换（DTO ↔ damage-core 原生类型）
// ══════════════════════════════════════════

impl From<DtoPetStats> for damage_core::PetStats {
    fn from(s: DtoPetStats) -> Self {
        damage_core::PetStats::new(s.hp, s.attack, s.magic_attack, s.defense, s.magic_defense, s.speed)
    }
}

impl From<damage_core::PetStats> for DtoPetStats {
    fn from(s: damage_core::PetStats) -> Self {
        Self {
            hp: s.hp,
            attack: s.attack,
            magic_attack: s.magic_attack,
            defense: s.defense,
            magic_defense: s.magic_defense,
            speed: s.speed,
        }
    }
}

impl From<DtoPetBaseStats> for damage_core::PetBaseStats {
    fn from(s: DtoPetBaseStats) -> Self {
        damage_core::PetBaseStats::new(s.hp, s.attack, s.magic_attack, s.defense, s.magic_defense, s.speed)
    }
}

impl From<DtoIndividualValues> for damage_core::IndividualValues {
    fn from(v: DtoIndividualValues) -> Self {
        damage_core::IndividualValues::new(v.hp, v.attack, v.magic_attack, v.defense, v.magic_defense, v.speed)
    }
}

impl From<DtoNatureModifier> for damage_core::NatureModifier {
    fn from(n: DtoNatureModifier) -> Self {
        damage_core::NatureModifier::new(
            n.increased.as_deref().and_then(parse_stat_type),
            n.decreased.as_deref().and_then(parse_stat_type),
        )
    }
}

impl From<DtoSkill> for damage_core::Skill {
    fn from(s: DtoSkill) -> Self {
        damage_core::Skill::new(&s.name, s.base_power, parse_skill_category(&s.category))
    }
}

impl From<DtoBattleContext> for damage_core::BattleContext {
    fn from(c: DtoBattleContext) -> Self {
        damage_core::BattleContext::new(
            c.attacker_level,
            c.fixed_power_delta,
            c.power_percent_delta,
            c.trait_power_percent_delta,
            c.same_type_modifier,
            c.type_modifier,
            c.attack_defense_rank_modifier,
            c.final_modifier,
            parse_rounding_mode(&c.rounding_mode),
        )
    }
}

impl From<damage_core::DamageBreakdown> for DtoDamageBreakdown {
    fn from(b: damage_core::DamageBreakdown) -> Self {
        Self {
            base_power_zone: b.base_power_zone,
            effective_power: b.effective_power,
            display_power: b.display_power,
            attack_value: b.attack_value,
            defense_value: b.defense_value,
            level_coefficient: b.level_coefficient,
            raw_damage: b.raw_damage,
        }
    }
}

impl From<damage_core::DamageResult> for DtoDamageResult {
    fn from(r: damage_core::DamageResult) -> Self {
        Self {
            damage: r.damage,
            hp_percent: r.hp_percent,
            breakdown: r.breakdown.into(),
        }
    }
}
