//! 最终属性/速度解析（60 级 5 星口径）与环境速度分位。
//!
//! 实际实现效果：
//! - 确切配置（性格 + 个体）→ 单一 `StatBlock`；
//! - 缺性格/个体 → 逐属性理论区间（每属性独立枚举 IV 0/7..10 + 性格升/降）；
//! - 环境分位 = 662 形态在「速度+ 性格 + 速度 IV 10」下的速度分布；
//!   这是图鉴口径、未按使用率加权（DBT-ANALYSIS-002）。
//!
//! 数值唯一来源 = `damage_core`（L1-018）；本模块只做枚举与展示口径。

use std::sync::OnceLock;

use crate::model::{AnalysisConfig, IvsInput, LineupPetInput, NatureInput, StatBlock, StatRange};
use crate::tags;

const ENV_LEVEL: i32 = 60;
const ENV_STAGE: i32 = 5;

pub fn stat_type_from_nature_key(key: &str) -> Option<damage_core::StatType> {
    use damage_core::StatType;
    match key {
        "hp" => Some(StatType::Hp),
        "attack" => Some(StatType::Attack),
        "magicAttack" | "magic_attack" => Some(StatType::MagicAttack),
        "defense" => Some(StatType::Defense),
        "magicDefense" | "magic_defense" => Some(StatType::MagicDefense),
        "speed" => Some(StatType::Speed),
        _ => None,
    }
}

pub fn nature_modifier(nature: &NatureInput) -> Option<damage_core::NatureModifier> {
    let id = loy_showdown_lineup_code::nature_name_to_id(&nature.name)?;
    let (up, down) = loy_showdown_lineup_code::nature_id_to_modifier(id)?;
    let up = stat_type_from_nature_key(&up)?;
    let down = stat_type_from_nature_key(&down)?;
    Some(damage_core::NatureModifier::new(Some(up), Some(down)))
}

fn base_stats(base: &team_advisor::StatsLite) -> damage_core::PetBaseStats {
    damage_core::PetBaseStats::new(
        base.hp as i32,
        base.attack as i32,
        base.magic_attack as i32,
        base.defense as i32,
        base.magic_defense as i32,
        base.speed as i32,
    )
}

fn has_base(base: &team_advisor::StatsLite) -> bool {
    base.hp != 0
        || base.attack != 0
        || base.magic_attack != 0
        || base.defense != 0
        || base.magic_defense != 0
        || base.speed != 0
}

fn level_of(pet: &LineupPetInput, cfg: &AnalysisConfig) -> i32 {
    pet.level_or(cfg) as i32
}

pub fn stats_exact(
    pet: &LineupPetInput,
    cfg: &AnalysisConfig,
    nature: &damage_core::NatureModifier,
    ivs: &IvsInput,
) -> Option<StatBlock> {
    if !has_base(&pet.base_stats) || !ivs.is_valid() {
        return None;
    }
    let stats = damage_core::calculate_pet_stats_at(
        &base_stats(&pet.base_stats),
        &ivs.to_individual_values(),
        nature,
        damage_core::Cultivation::new(level_of(pet, cfg), ENV_STAGE),
        damage_core::RoundingMode::Normal,
    );
    Some(StatBlock {
        hp: stats.hp as i64,
        attack: stats.attack as i64,
        magic_attack: stats.magic_attack as i64,
        defense: stats.defense as i64,
        magic_defense: stats.magic_defense as i64,
        speed: stats.speed as i64,
    })
}

fn nature_for_stat_up(stat: damage_core::StatType) -> Option<damage_core::NatureModifier> {
    loy_showdown_lineup_code::nature_table()
        .iter()
        .find(|(_, _, up, _)| stat_type_from_nature_key(up) == Some(stat))
        .and_then(|(_, _, up, down)| {
            Some(damage_core::NatureModifier::new(
                stat_type_from_nature_key(up),
                stat_type_from_nature_key(down),
            ))
        })
}

fn nature_for_stat_down(stat: damage_core::StatType) -> Option<damage_core::NatureModifier> {
    loy_showdown_lineup_code::nature_table()
        .iter()
        .find(|(_, _, _, down)| stat_type_from_nature_key(down) == Some(stat))
        .and_then(|(_, _, up, down)| {
            Some(damage_core::NatureModifier::new(
                stat_type_from_nature_key(up),
                stat_type_from_nature_key(down),
            ))
        })
}

fn neutral_nature() -> damage_core::NatureModifier {
    damage_core::NatureModifier::new(None, None)
}

fn empty_ivs() -> IvsInput {
    IvsInput::default()
}

/// 逐属性 min/max：只枚举该属性的 IV 与「该属性升/降」性格，避免 30×1545 全交叉。
fn stat_bounds(pet: &LineupPetInput, cfg: &AnalysisConfig) -> Option<StatRange> {
    if !has_base(&pet.base_stats) {
        return None;
    }
    let known_nature = pet.nature.as_ref().and_then(nature_modifier);
    let known_ivs = pet.ivs.clone().filter(IvsInput::is_valid);

    let mut min = StatBlock {
        hp: i64::MAX,
        attack: i64::MAX,
        magic_attack: i64::MAX,
        defense: i64::MAX,
        magic_defense: i64::MAX,
        speed: i64::MAX,
    };
    let mut max = StatBlock {
        hp: i64::MIN,
        attack: i64::MIN,
        magic_attack: i64::MIN,
        defense: i64::MIN,
        magic_defense: i64::MIN,
        speed: i64::MIN,
    };

    let stats = [
        ("hp", damage_core::StatType::Hp),
        ("attack", damage_core::StatType::Attack),
        ("magic_attack", damage_core::StatType::MagicAttack),
        ("defense", damage_core::StatType::Defense),
        ("magic_defense", damage_core::StatType::MagicDefense),
        ("speed", damage_core::StatType::Speed),
    ];

    for (key, stat) in stats {
        let iv_values: Vec<u8> = if let Some(ivs) = &known_ivs {
            vec![iv_value(ivs, key)]
        } else {
            vec![0, 7, 8, 9, 10]
        };
        let natures: Vec<damage_core::NatureModifier> = if let Some(n) = &known_nature {
            vec![n.clone()]
        } else {
            let mut list = vec![neutral_nature()];
            if let Some(n) = nature_for_stat_up(stat) {
                list.push(n);
            }
            if let Some(n) = nature_for_stat_down(stat) {
                list.push(n);
            }
            list
        };

        for nature in &natures {
            for raw in &iv_values {
                let ivs = known_ivs
                    .clone()
                    .unwrap_or_else(empty_ivs)
                    .with(key, *raw);
                if let Some(block) = stats_exact(pet, cfg, nature, &ivs) {
                    let value = stat_value(&block, key);
                    let slot_min = stat_slot_mut(&mut min, key);
                    let slot_max = stat_slot_mut(&mut max, key);
                    *slot_min = (*slot_min).min(value);
                    *slot_max = (*slot_max).max(value);
                }
            }
        }
    }

    if min.hp == i64::MAX {
        return None;
    }
    Some(StatRange { min, max })
}

fn iv_value(ivs: &IvsInput, key: &str) -> u8 {
    match key {
        "hp" => ivs.hp,
        "attack" => ivs.attack,
        "magic_attack" => ivs.magic_attack,
        "defense" => ivs.defense,
        "magic_defense" => ivs.magic_defense,
        "speed" => ivs.speed,
        _ => 0,
    }
}

fn stat_value(block: &StatBlock, key: &str) -> i64 {
    match key {
        "hp" => block.hp,
        "attack" => block.attack,
        "magic_attack" => block.magic_attack,
        "defense" => block.defense,
        "magic_defense" => block.magic_defense,
        "speed" => block.speed,
        _ => 0,
    }
}

fn stat_slot_mut<'a>(block: &'a mut StatBlock, key: &str) -> &'a mut i64 {
    match key {
        "hp" => &mut block.hp,
        "attack" => &mut block.attack,
        "magic_attack" => &mut block.magic_attack,
        "defense" => &mut block.defense,
        "magic_defense" => &mut block.magic_defense,
        "speed" => &mut block.speed,
        _ => &mut block.hp,
    }
}

/// 解析某只精灵的最终属性：完整配置给单值，缺失给区间。
pub fn resolve_stats(
    pet: &LineupPetInput,
    cfg: &AnalysisConfig,
) -> (Option<StatBlock>, Option<StatRange>) {
    let nature = pet.nature.as_ref().and_then(nature_modifier);
    let ivs = pet.ivs.clone().filter(IvsInput::is_valid);
    match (nature, ivs) {
        (Some(n), Some(i)) => {
            let block = stats_exact(pet, cfg, &n, &i);
            (block, None)
        }
        _ => (None, stat_bounds(pet, cfg)),
    }
}

pub fn speed_bounds(pet: &LineupPetInput, cfg: &AnalysisConfig) -> (Option<i64>, Option<i64>) {
    if !has_base(&pet.base_stats) {
        return (None, None);
    }
    let nature = pet.nature.as_ref().and_then(nature_modifier);
    let ivs = pet.ivs.clone().filter(IvsInput::is_valid);
    let speeds: Vec<u8> = if let Some(i) = &ivs {
        vec![i.speed]
    } else {
        vec![0, 7, 8, 9, 10]
    };
    let natures: Vec<damage_core::NatureModifier> = if let Some(n) = &nature {
        vec![n.clone()]
    } else {
        let mut list = vec![neutral_nature()];
        if let Some(n) = nature_for_stat_up(damage_core::StatType::Speed) {
            list.push(n);
        }
        if let Some(n) = nature_for_stat_down(damage_core::StatType::Speed) {
            list.push(n);
        }
        list
    };

    let mut min: Option<i64> = None;
    let mut max: Option<i64> = None;
    for nature in &natures {
        for raw in &speeds {
            let mut candidate = ivs.clone().unwrap_or_else(empty_ivs);
            candidate.speed = *raw;
            if let Some(block) = stats_exact(pet, cfg, nature, &candidate) {
                min = Some(min.map_or(block.speed, |v: i64| v.min(block.speed)));
                max = Some(max.map_or(block.speed, |v: i64| v.max(block.speed)));
            }
        }
    }
    (min, max)
}

// ──────────────────────────────────────────────────────────────
// 环境速度分位（图鉴口径，DBT-ANALYSIS-002）
// ──────────────────────────────────────────────────────────────

#[derive(Debug, Clone, Copy)]
pub struct EnvSpeeds {
    pub p50: i64,
    pub p75: i64,
    pub p90: i64,
    pub p95: i64,
    pub sorted: &'static [i64],
}

static ENV_SPEEDS: OnceLock<EnvSpeeds> = OnceLock::new();

fn compute_env_speeds() -> EnvSpeeds {
    let mut speeds: Vec<i64> = Vec::new();
    // 只遍历已内嵌的形态表；每个形态取「速度+ 性格 + 速度 IV 10」的最大速度。
    for (uid, form) in tags::form_iter() {
        if form.base_stats.speed <= 0 {
            continue;
        }
        let pet = LineupPetInput {
            slot: 0,
            form_uid: uid.to_string(),
            pet_name: form.pet_name.clone(),
            types: form.types.clone(),
            base_stats: team_advisor::StatsLite {
                hp: form.base_stats.hp,
                attack: form.base_stats.attack,
                magic_attack: form.base_stats.magic_attack,
                defense: form.base_stats.defense,
                magic_defense: form.base_stats.magic_defense,
                speed: form.base_stats.speed,
            },
            level: Some(ENV_LEVEL as u32),
            nature: None,
            ivs: None,
            bloodline: None,
            trait_name: None,
            skills: Vec::new(),
            learnable_skills: Vec::new(),
            available_bloodlines: Vec::new(),
            provenance: Default::default(),
        };
        let cfg = AnalysisConfig::default();
        if let Some(block) = stats_exact(
            &pet,
            &cfg,
            &nature_for_stat_up(damage_core::StatType::Speed).unwrap_or_else(neutral_nature),
            &IvsInput {
                speed: 10,
                ..Default::default()
            },
        ) {
            speeds.push(block.speed);
        }
    }
    speeds.sort_unstable();
    let pct = |p: f64| -> i64 {
        if speeds.is_empty() {
            return 0;
        }
        let idx = ((speeds.len() as f64 - 1.0) * p).round() as usize;
        speeds[idx.min(speeds.len() - 1)]
    };
    EnvSpeeds {
        p50: pct(0.50),
        p75: pct(0.75),
        p90: pct(0.90),
        p95: pct(0.95),
        sorted: Box::leak(speeds.into_boxed_slice()),
    }
}

pub fn env_speeds() -> &'static EnvSpeeds {
    ENV_SPEEDS.get_or_init(compute_env_speeds)
}

/// 速度在环境中的分位（0..1）；空表返回 None。
pub fn speed_percentile(speed: i64) -> Option<f64> {
    let env = env_speeds();
    if env.sorted.is_empty() {
        return None;
    }
    let pos = env.sorted.partition_point(|v| *v <= speed);
    Some(pos as f64 / env.sorted.len() as f64)
}
