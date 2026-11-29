//! PVE 单回合会话 DTO（↔ `damage_core::pve_turn_sim`），供 wasm/FFI 以 JSON 消费。
//!
//! 口径：先手顺序 + 特性叠层 + 觉醒极化/钝化比值乘区（2026-11-07 官方表 72 格定案；
//! 见 `damage_core::pve_turn_sim` 模块注释与 CORR-BATTLE-058）。

use serde::{Deserialize, Serialize};

/// 单侧配置（面板六维 + 等级 + 觉醒层数）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PveTurnSideDto {
    /// 面板六维（调用方用 calculate_pet_stats_at 算好，含培养/性格/高星封顶）。
    pub hp: i32,
    pub attack: i32,
    pub magic_attack: i32,
    pub defense: i32,
    pub magic_defense: i32,
    pub speed: i32,
    pub level: i32,
    /// 觉醒层数 0~5（决定极化/钝化/本系强化档位）。
    #[serde(default)]
    pub awaken: i32,
}

/// 技能描述（威力 / 类别 / 是否本系）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PveTurnSkillDto {
    pub power: i32,
    /// `physical` / `magical`
    pub category: String,
    pub same_type: bool,
}

/// 单回合输入。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PveTurnInputDto {
    pub our: PveTurnSideDto,
    pub wild: PveTurnSideDto,
    /// 我方先手。
    pub our_first: bool,
    #[serde(default)]
    pub our_stacks_start: i32,
    #[serde(default)]
    pub wild_stacks_start: i32,
    pub our_skill: PveTurnSkillDto,
    pub wild_skill: PveTurnSkillDto,
    /// 我方技能对野怪的克制判定（1.0 中性 / >1 克制 / <1 抵抗，由克制表给出）。
    pub our_type_relation: f64,
    pub wild_type_relation: f64,
    /// 迪莫类特性：造成克制伤害后触发。
    #[serde(default)]
    pub our_trait_on_se: bool,
    #[serde(default)]
    pub wild_trait_on_se: bool,
}

/// 单回合输出。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct PveTurnOutputDto {
    pub our_damage: i32,
    pub wild_damage: i32,
    pub our_stacks_at_our_hit: i32,
    pub our_stacks_at_their_hit: i32,
    pub our_stacks_end: i32,
    pub wild_stacks_end: i32,
    pub our_effective_se: f64,
    pub wild_effective_se: f64,
}

fn stats_of(s: &PveTurnSideDto) -> damage_core::damage_core::PetStats {
    damage_core::damage_core::PetStats::new(
        s.hp,
        s.attack,
        s.magic_attack,
        s.defense,
        s.magic_defense,
        s.speed,
    )
}

fn category_of(c: &str) -> damage_core::damage_core::SkillCategory {
    if c == "magical" {
        damage_core::damage_core::SkillCategory::Magical
    } else {
        damage_core::damage_core::SkillCategory::Physical
    }
}

impl From<PveTurnInputDto> for damage_core::pve_turn_sim::PveTurnInput {
    fn from(d: PveTurnInputDto) -> Self {
        Self {
            our: damage_core::pve_turn_sim::PveSide {
                stats: stats_of(&d.our),
                level: d.our.level,
                awaken: d.our.awaken,
            },
            wild: damage_core::pve_turn_sim::PveSide {
                stats: stats_of(&d.wild),
                level: d.wild.level,
                awaken: d.wild.awaken,
            },
            our_first: d.our_first,
            our_stacks_start: d.our_stacks_start,
            wild_stacks_start: d.wild_stacks_start,
            our_skill: (d.our_skill.power, category_of(&d.our_skill.category), d.our_skill.same_type),
            wild_skill: (
                d.wild_skill.power,
                category_of(&d.wild_skill.category),
                d.wild_skill.same_type,
            ),
            our_type_relation: d.our_type_relation,
            wild_type_relation: d.wild_type_relation,
            our_trait_on_se: d.our_trait_on_se,
            wild_trait_on_se: d.wild_trait_on_se,
            awakening: damage_core::pve_turn_sim::DEFAULT_AWAKENING,
        }
    }
}

impl From<damage_core::pve_turn_sim::PveTurnOutput> for PveTurnOutputDto {
    fn from(o: damage_core::pve_turn_sim::PveTurnOutput) -> Self {
        Self {
            our_damage: o.our_damage,
            wild_damage: o.wild_damage,
            our_stacks_at_our_hit: o.our_stacks_at_our_hit,
            our_stacks_at_their_hit: o.our_stacks_at_their_hit,
            our_stacks_end: o.our_stacks_end,
            wild_stacks_end: o.wild_stacks_end,
            our_effective_se: o.our_effective_se,
            wild_effective_se: o.wild_effective_se,
        }
    }
}
