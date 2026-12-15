//! 隐藏信息对抗池的世界采样（ADR-486 Batch B · 仅评估层）。
//!
//! ## 当前实际实现效果
//! - **世界维度**（`HiddenWorldConfig.dimensions`，默认全开）：
//!   - `nature`：`damage_core::stat_reverse::all_natures()`（中性 + 30 个一升一降，共 31）均匀采样；
//!   - `iv`：原始个体域 `RAW_IV_VALUES={0,7,8,9,10}`，遵守「单只最多 3 维非零」：先均匀取
//!     非零维数 k∈0..=3，再取 k 个属性各赋值 7..=10，其余 0；5 星标准换算公式个体（×6）；
//!   - `skills`：从该槽位形态学习面 `db.skills_all_for_form` 去重后均匀不放回抽 4 个
//!     （学习面不足 4 则全取；空学习面回退原携带技并登记 fallback）；
//!   - `lead`：从 0..n_pets 均匀取首发槽位写入 `SnapSide.current_idx`。
//! - **培养口径**固定 `pvp_standard`：`Cultivation::pvp()`（60 级 / 5 星 / 成长 50）。
//! - **面板六维**一律经引擎单源公式
//!   `calculate_pet_stats_at(base_stats, effective_ivs, nature, Cultivation::pvp(), Normal)`
//!   写入 `SnapPet.hp/attack/magic_attack/defense/magic_defense/speed`，同时回填
//!   `ivs`（公式个体）与 `nature_name`（可被 `parse_nature_modifier` 解析）；不手写公式。
//! - **先验**：`legal_uniform_v1`（各维均匀、每世界原始权重 1.0；规范化在报告侧做），
//!   使用率/元数据先验未注入由报告显式登记降级。
//! - **确定性**：世界 seed = `game_seed(game_seed(base_seed, opp_key(opp_index)), world_index)`；
//!   每槽位 RNG 由 `fnv1a64("{world_seed}:{slot}")` 派生 ⇒ 与 self 臂/线程/顺序无关。
//! - 只用于评估编排（不改引擎规则/数值、不进产品运行路径）。
//!
//! 合规：✅ L1-016 / L1-018（公式只来自引擎）/ L1-019（未知/回退显式）/ L1-020（无视觉）。

use anyhow::{bail, Result};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

use battle_ai::perception::belief::world_sampler::{BeliefWorldDomain, FormDomain};
use battle_ai::rng::SimpleRng;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use boundary_common::snapshot::{SnapBaseStats, SnapPet};
use damage_core::cultivation::{effective_ivs, Cultivation, PVP_LEVEL, PVP_STANDARD_STAGE, RAW_IV_VALUES};
use damage_core::damage_core::{
    calculate_pet_stats_at, IndividualValues, NatureModifier, PetBaseStats, RoundingMode, StatType,
};
use damage_core::stat_reverse::all_natures;

use crate::ai_bench::BuiltTeam;
use crate::convert;
use crate::db::Db;
use crate::manifest;
use crate::runner::game_seed;
use crate::sampler::SourcedSide;

/// 先验名（版本化）；
pub const PRIOR_LEGAL_UNIFORM_V1: &str = "legal_uniform_v1";
/// 培养口径名。
pub const CULTIVATION_PVP_STANDARD: &str = "pvp_standard";
/// 技能采样口径名。
pub const SKILLS_LEARNABLE_UNIFORM_V1: &str = "learnable_uniform_v1";

fn default_k() -> u32 {
    3
}
fn default_single_world_index() -> u32 {
    0
}
fn default_prior() -> String {
    PRIOR_LEGAL_UNIFORM_V1.to_string()
}
fn default_dimensions() -> Vec<String> {
    vec![
        "nature".into(),
        "iv".into(),
        "skills".into(),
        "lead".into(),
    ]
}
fn default_cultivation() -> String {
    CULTIVATION_PVP_STANDARD.to_string()
}
fn default_skills_mode() -> String {
    SKILLS_LEARNABLE_UNIFORM_V1.to_string()
}

#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
pub struct HiddenWorldConfig {
    #[serde(default = "default_k")]
    pub k: u32,
    #[serde(default = "default_single_world_index")]
    pub single_world_index: u32,
    #[serde(default = "default_prior")]
    pub prior: String,
    #[serde(default = "default_dimensions")]
    pub dimensions: Vec<String>,
    #[serde(default = "default_cultivation")]
    pub cultivation: String,
    #[serde(default = "default_skills_mode")]
    pub skills_mode: String,
}

impl Default for HiddenWorldConfig {
    fn default() -> Self {
        Self {
            k: default_k(),
            single_world_index: default_single_world_index(),
            prior: default_prior(),
            dimensions: default_dimensions(),
            cultivation: default_cultivation(),
            skills_mode: default_skills_mode(),
        }
    }
}

impl HiddenWorldConfig {
    pub fn validate(&self) -> Result<()> {
        if self.k == 0 || self.k > 32 {
            bail!("hidden_world.k 必须在 1..=32（实际 {}）", self.k);
        }
        if self.single_world_index >= self.k {
            bail!(
                "hidden_world.single_world_index {} 必须 < k {}",
                self.single_world_index,
                self.k
            );
        }
        if self.prior != PRIOR_LEGAL_UNIFORM_V1 {
            bail!(
                "hidden_world.prior 未知: `{}`（当前支持 `{PRIOR_LEGAL_UNIFORM_V1}`）",
                self.prior
            );
        }
        if self.cultivation != CULTIVATION_PVP_STANDARD {
            bail!(
                "hidden_world.cultivation 未知: `{}`（当前支持 `{CULTIVATION_PVP_STANDARD}`）",
                self.cultivation
            );
        }
        if self.skills_mode != SKILLS_LEARNABLE_UNIFORM_V1 {
            bail!(
                "hidden_world.skills_mode 未知: `{}`（当前支持 `{SKILLS_LEARNABLE_UNIFORM_V1}`）",
                self.skills_mode
            );
        }
        let mut seen = std::collections::HashSet::new();
        for d in &self.dimensions {
            if !matches!(d.as_str(), "nature" | "iv" | "skills" | "lead") {
                bail!(
                    "hidden_world.dimensions 含未知维度 `{d}`（合法: nature/iv/skills/lead）"
                );
            }
            if !seen.insert(d.as_str()) {
                bail!("hidden_world.dimensions 重复维度 `{d}`");
            }
        }
        Ok(())
    }

    pub fn has_dim(&self, dim: &str) -> bool {
        self.dimensions.iter().any(|d| d == dim)
    }
}

/// 世界 seed 的确定性派生：由 `(base_seed, opponent_index, world_index)` 唯一决定，
/// 与 self arm 编号、线程、完成顺序无关（所有 self 臂面对同一对手的同一批世界）。
pub fn derive_world_seed(base_seed: u32, opponent_index: usize, world_index: u32) -> u32 {
    let opp_key = 0x574F_524C_4400_0000u64 | (opponent_index as u64 & 0xFF_FFFF);
    let stage1 = game_seed(base_seed, opp_key);
    game_seed(stage1, world_index as u64)
}

fn pet_rng(world_seed: u32, slot: usize) -> SimpleRng {
    let h = manifest::fnv1a64(format!("{world_seed}:{slot}").as_bytes());
    SimpleRng::from_seed((h ^ (h >> 32)) as u32)
}

fn lead_rng(world_seed: u32, n_pets: usize) -> SimpleRng {
    let h = manifest::fnv1a64(format!("{world_seed}:lead:{n_pets}").as_bytes());
    SimpleRng::from_seed((h ^ (h >> 32)) as u32)
}

fn stat_cn(stat: StatType) -> &'static str {
    match stat {
        StatType::Hp => "生命",
        StatType::Attack => "物攻",
        StatType::MagicAttack => "魔攻",
        StatType::Defense => "物防",
        StatType::MagicDefense => "魔防",
        StatType::Speed => "速度",
    }
}

/// 可读的性格标签（如「速度+ 物攻-」/「无修正」）；`SnapPet.nature_name` 用 `采样 {label}`。
pub fn nature_display(nature: &NatureModifier) -> String {
    match (nature.increased_stat, nature.decreased_stat) {
        (Some(up), Some(down)) => format!("{}+ {}-", stat_cn(up), stat_cn(down)),
        _ => "无修正".to_string(),
    }
}

fn nature_snap_name(nature: &NatureModifier) -> String {
    let label = nature_display(nature);
    if label == "无修正" {
        label
    } else {
        format!("采样 {label}")
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SampledPetWorld {
    pub slot: usize,
    pub species: String,
    pub form_uid: Option<String>,
    /// 性格标签（「无修正」或「速度+ 物攻-」）。
    pub nature: String,
    /// 原始个体六维（0 / 7..=10；单只最多 3 维非零）。
    pub iv_raw: [i32; 6],
    /// 公式个体六维（5 星标准 ×6）。
    pub iv_effective: [i32; 6],
    pub skills: Vec<String>,
    /// 按 HP/物攻/魔攻/物防/魔防/速度 排序的最终面板（引擎公式计算）。
    pub stats: [i32; 6],
}

/// 一个采样世界的可审计摘要 + 物化后的对手队伍。
#[derive(Debug, Clone)]
pub struct SampledWorld {
    pub world_index: u32,
    pub seed: u32,
    /// 先验原始权重（`legal_uniform_v1` 恒为 1.0，报告侧按 K 归一化）。
    pub weight: f64,
    pub lead: usize,
    pub pets: Vec<SampledPetWorld>,
    pub hash: String,
    pub fallbacks: Vec<String>,
}

pub struct SampledWorldTeam {
    pub world: SampledWorld,
    pub sourced: SourcedSide,
}

fn base_stats_of(pet: &SnapPet, slot: usize, fallbacks: &mut Vec<String>) -> PetBaseStats {
    match &pet.base_stats {
        Some(b) => PetBaseStats::new(
            b.hp,
            b.attack,
            b.magic_attack,
            b.defense,
            b.magic_defense,
            b.speed,
        ),
        None => {
            fallbacks.push(format!("slot{slot}:base_stats_missing_fallback_to_panel"));
            PetBaseStats::new(
                pet.hp,
                pet.attack,
                pet.magic_attack,
                pet.defense,
                pet.magic_defense,
                pet.speed,
            )
        }
    }
}

fn arr_to_iv(v: [i32; 6]) -> IndividualValues {
    IndividualValues::new(v[0], v[1], v[2], v[3], v[4], v[5])
}

fn iv_to_arr(v: &IndividualValues) -> [i32; 6] {
    [v.hp, v.attack, v.magic_attack, v.defense, v.magic_defense, v.speed]
}

fn stats_to_arr(s: &damage_core::damage_core::PetStats) -> [i32; 6] {
    [s.hp, s.attack, s.magic_attack, s.defense, s.magic_defense, s.speed]
}

fn snap_base_stats(s: [i32; 6]) -> SnapBaseStats {
    SnapBaseStats {
        hp: s[0],
        attack: s[1],
        magic_attack: s[2],
        defense: s[3],
        magic_defense: s[4],
        speed: s[5],
    }
}

/// 为给定基础队伍采样指定世界：返回采样摘要与已物化的对手 `SourcedSide`。
///
/// 注意：无论 `dimensions` 是否包含 nature/iv，面板都按 `pvp_standard` 口径重算
/// （隐藏变体的既定面板口径）；未选中的维度取中性/零个体（不额外随机）。
pub fn sample_world(
    base: &BuiltTeam,
    db: &Db,
    cfg: &HiddenWorldConfig,
    world_seed: u32,
    world_index: u32,
) -> Result<SampledWorldTeam> {
    cfg.validate()?;
    let mut sourced = base.sourced.clone();
    let mut pets_out: Vec<SampledPetWorld> = Vec::with_capacity(sourced.side.pets.len());
    let mut fallbacks: Vec<String> = Vec::new();
    let natures = all_natures();
    let cultivation = Cultivation::pvp();

    for (slot, pet) in sourced.side.pets.iter_mut().enumerate() {
        let mut rng = pet_rng(world_seed, slot);
        let base_stats = base_stats_of(pet, slot, &mut fallbacks);

        // 1) 性格
        let nature = if cfg.has_dim("nature") {
            natures[rng.gen_index(natures.len())].clone()
        } else {
            NatureModifier::neutral()
        };

        // 2) 原始个体（单只最多 3 维非零）
        let mut iv_raw = [0i32; 6];
        if cfg.has_dim("iv") {
            let mut dims = [0usize, 1, 2, 3, 4, 5];
            for i in (1..dims.len()).rev() {
                let j = rng.gen_index(i + 1);
                dims.swap(i, j);
            }
            let nonzero_count = rng.gen_index(4); // 0..=3
            for dim in dims.iter().take(nonzero_count) {
                // RAW_IV_VALUES = [0, 7, 8, 9, 10]；非零抽 7..=10
                iv_raw[*dim] = RAW_IV_VALUES[1 + rng.gen_index(RAW_IV_VALUES.len() - 1)];
            }
        }
        let raw_ivs = arr_to_iv(iv_raw);
        let effective = effective_ivs(&raw_ivs, PVP_STANDARD_STAGE);
        let iv_effective = iv_to_arr(&effective);

        // 3) 六维面板：引擎公式单点计算
        let computed = calculate_pet_stats_at(
            &base_stats,
            &effective,
            &nature,
            cultivation,
            RoundingMode::Normal,
        );
        let stats_arr = stats_to_arr(&computed);

        // 4) 技能组合：学习面均匀不放回抽 4（不足 4 全取；空回退原携带技）
        let mut skills_names: Vec<String> = pet.skills.iter().map(|s| s.name.clone()).collect();
        if cfg.has_dim("skills") {
            match pet.form_uid.as_deref() {
                Some(form_uid) => {
                    let rows = db.skills_all_for_form(form_uid)?;
                    let mut unique = Vec::new();
                    let mut seen = std::collections::HashSet::new();
                    for row in rows {
                        if seen.insert(row.name.clone()) {
                            unique.push(row);
                        }
                    }
                    if unique.is_empty() {
                        fallbacks.push(format!("slot{slot}:skill_pool_empty_fallback_carried"));
                    } else {
                        let all = unique;
                        let target = all.len().min(4);
                        let mut order: Vec<usize> = (0..all.len()).collect();
                        // 部分 Fisher–Yates 不放回抽样
                        for i in 0..target {
                            let j = i + rng.gen_index(order.len() - i);
                            order.swap(i, j);
                        }
                        let mut sampled: Vec<crate::db::SkillRow> = order
                            .iter()
                            .take(target)
                            .map(|&idx| all[idx].clone())
                            .collect();
                        // 防止退化世界：若抽到的 4 技能全无伤害（power_value<=0），从学习面
                        // 有伤害技能池替换一个（合法域内仍成立；显式 fallback 登记）。
                        let damaging: Vec<&crate::db::SkillRow> = all
                            .iter()
                            .filter(|r| r.power_value.unwrap_or(0) > 0)
                            .collect();
                        if !damaging.is_empty()
                            && !sampled.iter().any(|r| r.power_value.unwrap_or(0) > 0)
                        {
                            let pick = damaging[rng.gen_index(damaging.len())].clone();
                            let at = rng.gen_index(sampled.len());
                            sampled[at] = pick;
                            fallbacks.push(format!(
                                "slot{slot}:skill_set_no_damage_injected_damage_skill"
                            ));
                        }
                        let chosen: Vec<_> = sampled
                            .iter()
                            .map(convert::skill_row_to_snap)
                            .collect();
                        skills_names = chosen.iter().map(|s| s.name.clone()).collect();
                        pet.skills = chosen;
                    }
                }
                None => {
                    fallbacks.push(format!("slot{slot}:form_uid_missing_skills_carried"));
                }
            }
        }

        // 5) 写回快照字段（面板/公式个体/性格/等级）
        pet.level = PVP_LEVEL;
        pet.hp = stats_arr[0];
        pet.attack = stats_arr[1];
        pet.magic_attack = stats_arr[2];
        pet.defense = stats_arr[3];
        pet.magic_defense = stats_arr[4];
        pet.speed = stats_arr[5];
        pet.base_stats = Some(snap_base_stats([
            base_stats.hp,
            base_stats.attack,
            base_stats.magic_attack,
            base_stats.defense,
            base_stats.magic_defense,
            base_stats.speed,
        ]));
        pet.ivs = Some(snap_base_stats(iv_effective));
        pet.nature_name = Some(nature_snap_name(&nature));

        pets_out.push(SampledPetWorld {
            slot,
            species: pet.name.clone(),
            form_uid: pet.form_uid.clone(),
            nature: nature_display(&nature),
            iv_raw,
            iv_effective,
            skills: skills_names,
            stats: stats_arr,
        });
    }

    // 6) 首发槽位（世界级一步）
    let n_pets = sourced.side.pets.len();
    let lead = if cfg.has_dim("lead") && n_pets > 0 {
        lead_rng(world_seed, n_pets).gen_index(n_pets)
    } else {
        base.sourced
            .side
            .current_idx
            .map(|v| v.max(0) as usize)
            .unwrap_or(0)
            .min(n_pets.saturating_sub(1))
    };
    sourced.side.current_idx = Some(lead as i32);

    let digest = serde_json::json!({
        "world_index": world_index,
        "seed": world_seed,
        "lead": lead,
        "pets": pets_out,
    });
    let hash = format!(
        "{:016x}",
        manifest::fnv1a64(serde_json::to_string(&digest)?.as_bytes())
    );

    Ok(SampledWorldTeam {
        world: SampledWorld {
            world_index,
            seed: world_seed,
            weight: 1.0,
            lead,
            pets: pets_out,
            hash,
            fallbacks,
        },
        sourced,
    })
}

/// ADR-487 Batch B：从种子库构建信念世界合法域（形态/种族值/学习面/特性候选 +
/// 引擎特性能量/生命规则单点，L1-018 不手写规则数值）。供隐藏池 `belief_mcts` 臂与
/// 冻结集 `belief` 臂共用（单一构建实现）。
pub fn build_belief_domain(db: &Db, version: &str) -> Result<BeliefWorldDomain> {
    let forms_rows = db.all_forms()?;
    let learnable_by_form = db.all_form_skill_names()?;
    let all_skills = db.all_skills()?;
    let skills: BTreeMap<String, BattleSkillSpec> = all_skills
        .iter()
        .map(|r| (r.name.clone(), convert::skill_row_to_spec(r)))
        .collect();
    let registry = battle_core::abilities::TraitRegistry::default_registry();
    let mut forms: BTreeMap<String, FormDomain> = BTreeMap::new();
    let mut by_species: BTreeMap<String, String> = BTreeMap::new();
    for f in forms_rows {
        let trait_name = f.trait_name.clone().filter(|s| !s.is_empty());
        let initial_energy = registry.initial_energy_for(trait_name.as_deref());
        let energy_cap = registry.energy_cap_for(trait_name.as_deref());
        let initial_hp_percent = registry.initial_hp_percent_for(trait_name.as_deref());
        let learnable_skills = learnable_by_form
            .get(&f.form_uid)
            .cloned()
            .unwrap_or_default();
        by_species
            .entry(f.pet_name.clone())
            .or_insert_with(|| f.form_uid.clone());
        let mut types = Vec::new();
        if let Some(p) = f.primary_type.clone().filter(|s| !s.is_empty()) {
            types.push(p);
        }
        if let Some(s) = f.secondary_type.clone().filter(|s| !s.is_empty()) {
            types.push(s);
        }
        forms.insert(
            f.form_uid.clone(),
            FormDomain {
                form_uid: f.form_uid.clone(),
                species: f.pet_name.clone(),
                base_stats: [
                    f.hp as i32,
                    f.attack as i32,
                    f.magic_attack as i32,
                    f.defense as i32,
                    f.magic_defense as i32,
                    f.speed as i32,
                ],
                types,
                trait_name: trait_name.clone(),
                trait_candidates: trait_name.into_iter().collect(),
                learnable_skills,
                initial_energy,
                energy_cap,
                initial_hp_percent,
            },
        );
    }
    Ok(BeliefWorldDomain {
        version: version.to_string(),
        forms,
        by_species,
        skills,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ai_bench::{AgentDef, PetDef, PoolConfig, TeamDef};

    fn test_pool() -> PoolConfig {
        let pets = vec![
            PetDef {
                name: "草苗".into(),
                form_uid: None,
                form_name: None,
                trait_name: None,
                skills: vec!["飞叶快刀".into(), "撞击".into(), "护盾".into()],
                leader_forms: vec![],
                leader_trait_name: None,
            },
            PetDef {
                name: "水苗".into(),
                form_uid: None,
                form_name: None,
                trait_name: None,
                skills: vec!["水枪".into(), "撞击".into()],
                leader_forms: vec![],
                leader_trait_name: None,
            },
        ];
        let team = TeamDef {
            id: "t".into(),
            label: Some("测试队".into()),
            source: Some("hand".into()),
            note: None,
            resonance_magic: None,
            pets,
        };
        let mk = |id: &str| AgentDef {
            id: id.into(),
            kind: "rule_based".into(),
            label: None,
            tier: None,
            epsilon: None,
            iterations: None,
            of: None,
            team: None,
            template: None,
            variant: None,
            script_turns: None,
            batch_len: None,
            rollout_turns: None,
            world_policy: None,
            category: None,
            model: None,
            skeleton: None,
            rollout_policy: None,
            frontier_heuristics: None,
            belief_k: None,
            belief_visibility: None,
        };
        PoolConfig {
            version: 1,
            name: Some("world-sampler-test".into()),
            db: None,
            notes: vec![],
            corpus: None,
            teams: vec![team],
            self_agents: vec![mk("self")],
            opponents: vec![mk("opp")],
            bench_teams: vec!["t".into()],
            rollout_turns: Some(5),
            hidden_world: None,
        }
    }

    fn test_db() -> (tempfile::TempDir, Db) {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("seed.sqlite");
        crate::db::test_support::write_test_db(&path);
        let db = Db::open(&path).unwrap();
        (dir, db)
    }

    #[test]
    fn deterministic_legal_and_engine_formula_stats() {
        let (_dir, db) = test_db();
        let cfg_pool = test_pool();
        let base = crate::ai_bench::build_team(&cfg_pool.teams[0], &db).unwrap();
        let cfg = HiddenWorldConfig::default();
        let seed = derive_world_seed(20261215, 3, 1);
        let a = sample_world(&base, &db, &cfg, seed, 1).unwrap();
        let b = sample_world(&base, &db, &cfg, seed, 1).unwrap();
        assert_eq!(a.world.hash, b.world.hash, "同 seed/world_index 世界必须一致");
        assert_eq!(a.world.pets, b.world.pets);
        assert_eq!(a.sourced.side.current_idx, b.sourced.side.current_idx);

        let c = sample_world(&base, &db, &cfg, derive_world_seed(20261215, 3, 2), 2).unwrap();
        assert_ne!(a.world.hash, c.world.hash, "不同 world_index 应产生不同世界");
        assert_ne!(
            derive_world_seed(20261215, 3, 1),
            derive_world_seed(20261215, 4, 1),
            "不同对手的世界 seed 应分离"
        );

        for pet in &a.world.pets {
            assert!(pet.iv_effective.iter().all(|v| [0, 42, 48, 54, 60].contains(v)));
            assert_eq!(pet.iv_effective[0], pet.iv_raw[0] * (PVP_STANDARD_STAGE + 1));
            assert_eq!(pet.iv_effective[5], pet.iv_raw[5] * (PVP_STANDARD_STAGE + 1));
            assert!(
                pet.iv_raw.iter().filter(|v| **v != 0).count() <= 3,
                "单只最多 3 维非零个体: {:?}",
                pet.iv_raw
            );
            assert!(!pet.skills.is_empty());
            assert!(pet.stats.iter().all(|v| *v > 0), "面板六维应为正: {:?}", pet.stats);
        }
        // 性格名可被引擎解析（选中的性格与快照 nature_name 一致）
        let nat_name = a.sourced.side.pets[0].nature_name.as_deref();
        let parsed = damage_core::parse_nature_modifier(nat_name);
        let expected_label = &a.world.pets[0].nature;
        if expected_label == "无修正" {
            assert_eq!(parsed, NatureModifier::neutral());
        } else {
            assert_ne!(parsed, NatureModifier::neutral());
        }
        assert!(a.world.lead < a.world.pets.len());
    }

    #[test]
    fn config_validation_and_dimensions_toggle() {
        let cfg = HiddenWorldConfig {
            k: 0,
            ..Default::default()
        };
        assert!(cfg.validate().is_err());
        let cfg = HiddenWorldConfig {
            dimensions: vec!["nope".into()],
            ..Default::default()
        };
        assert!(cfg.validate().is_err());

        let (_dir, db) = test_db();
        let cfg_pool = test_pool();
        let base = crate::ai_bench::build_team(&cfg_pool.teams[0], &db).unwrap();
        let only_lead = HiddenWorldConfig {
            dimensions: vec!["lead".into()],
            ..Default::default()
        };
        let out = sample_world(&base, &db, &only_lead, 42, 0).unwrap();
        for p in &out.world.pets {
            assert_eq!(p.nature, "无修正");
            assert!(p.iv_raw.iter().all(|v| *v == 0));
        }
        assert_eq!(
            out.world.pets[0].skills,
            base.pets[0].skills.iter().map(|s| s.name.clone()).collect::<Vec<_>>()
        );
    }
}
