//! 队伍采样器（Dart `team_sampler.dart` + `random_team_generator.dart` 移植）。
//!
//! 来源比例（用户 2026-07-31 确认）：plaza 70% / random 20% / user 10% / ranked 0%；
//! 某来源池为空时该比例自动降级为随机生成（服务端不可用不断批），对齐 Dart
//! 「优雅降级」语义。快照池由 `--teams-file` 离线提供（P0 不接服务端，
//! ADR-058 AD-2「读队伍快照 JSON」等价实现）。

use anyhow::{bail, Context, Result};
use battle_ai::rng::SimpleRng;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use boundary_common::snapshot::{SnapPet, SnapSide, SnapSkill};
use serde::Deserialize;
use std::collections::{HashMap, HashSet};

use crate::convert;
use crate::db::{GameData, SkillRow};

/// 队伍来源标签（训练数据统计维度，Dart `TeamSource`）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TeamSource {
    Random,
    User,
    Ranked,
    Plaza,
    /// ADR-141：由热更新先验包（队伍模板 + 常见配装）生成，区别于纯随机探索。
    Prior,
}

impl std::fmt::Display for TeamSource {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(match self {
            TeamSource::Random => "random",
            TeamSource::User => "user",
            TeamSource::Ranked => "ranked",
            TeamSource::Plaza => "plaza",
            TeamSource::Prior => "prior",
        })
    }
}

impl TeamSource {
    pub fn parse(s: &str) -> Result<Self> {
        Ok(match s {
            "random" => TeamSource::Random,
            "user" => TeamSource::User,
            "ranked" => TeamSource::Ranked,
            "plaza" => TeamSource::Plaza,
            "prior" => TeamSource::Prior,
            other => bail!(
                "未知队伍来源标签: {}（合法: random/user/ranked/plaza/prior）",
                other
            ),
        })
    }
}

/// 带来源标签的队伍（快照侧 + 各槽「夺目」技能池）。
#[derive(Clone)]
pub struct SourcedSide {
    pub side: SnapSide,
    pub source: TeamSource,
    /// 每槽技能池（「夺目」授予面：随机队伍 = base+stone 学习面；
    /// 快照队伍 = 携带技能）。
    pub slot_pools: Vec<Vec<BattleSkillSpec>>,
    /// 审查用标签（阵容名/覆盖目标;T2′ 左右互搏审查平台,CORR-BATTLE-010）。
    pub label: Option<String>,
    pub targets: Option<String>,
}

/// `--teams-file` 条目（SnapPet 复用边界层反序列化契约）。
#[derive(Debug, Deserialize)]
pub struct TeamsFileEntry {
    pub source: String,
    pub pets: Vec<SnapPet>,
    #[serde(default)]
    pub resonance_magic: Option<String>,
    /// 审查用标签（阵容名;缺省兼容旧快照文件）。
    #[serde(default)]
    pub label: Option<String>,
    /// 覆盖目标注记（技能/特性名列表,供人工审日志时对照）。
    #[serde(default)]
    pub targets: Option<String>,
}

/// 先验队伍模板（ADR-141）：`prior_bundle.teams.templates` 的一条。
#[derive(Debug, Clone)]
pub struct PriorTeamTemplate {
    pub species: Vec<String>,
    pub weight: f64,
}

/// 先验驱动的配队源（ADR-141）。
///
/// 数据全部来自热更新先验包，不在本模块做任何统计推断：
/// - `templates`：观测到的成队阵容（按 share 加权）；
/// - `builds`：物种 → 常见技能组（按 share 加权），用于替身随机抽技能；
/// - `usage`：物种使用率权重，用于模板缺口补位；
/// - `template_mix`：用模板的概率，其余保留纯随机探索。
#[derive(Debug, Clone)]
pub struct PriorTeamSource {
    pub templates: Vec<PriorTeamTemplate>,
    pub builds: HashMap<String, Vec<(Vec<String>, f64)>>,
    pub usage: HashMap<String, f64>,
    pub template_mix: f64,
}

/// 先验模板采样占比（其余保留随机探索，防止自对弈在观测模板上自锁）。
const PRIOR_TEMPLATE_MIX: f64 = 0.6;

impl PriorTeamSource {
    /// 从全局热更新仓库读取（未安装先验包返回 None）。
    pub fn from_store() -> Option<Self> {
        let snapshot = battle_ai::perception::belief::PriorStore::global().snapshot()?;
        Self::from_bundle(&snapshot.bundle)
    }

    /// 从先验包构建；没有队伍模板时返回 None（调用方保持纯随机口径）。
    pub fn from_bundle(bundle: &battle_ai::perception::belief::PriorBundle) -> Option<Self> {
        let mut templates: Vec<PriorTeamTemplate> = bundle
            .teams
            .templates
            .iter()
            .filter(|t| !t.species.is_empty())
            .map(|t| PriorTeamTemplate {
                species: t.species.clone(),
                weight: t.share.max(0.0),
            })
            .collect();
        if templates.is_empty() {
            return None;
        }
        if templates.iter().map(|t| t.weight).sum::<f64>() <= 0.0 {
            for t in &mut templates {
                t.weight = 1.0;
            }
        }
        let mut builds: HashMap<String, Vec<(Vec<String>, f64)>> = HashMap::new();
        for (name, sp) in &bundle.species {
            if sp.builds.is_empty() {
                continue;
            }
            builds.insert(
                name.clone(),
                sp.builds
                    .iter()
                    .map(|b| (b.skills.clone(), b.share.max(1e-9)))
                    .collect(),
            );
        }
        let usage = bundle
            .species
            .keys()
            .map(|name| (name.clone(), bundle.usage_weight(name)))
            .collect();
        Some(Self {
            templates,
            builds,
            usage,
            template_mix: PRIOR_TEMPLATE_MIX,
        })
    }
}

pub struct TeamSampler {
    /// 快照池（plaza/user/ranked 来源；空 = 全部降级随机）。
    pub cache: Vec<SourcedSide>,
    pub team_size: usize,
    pub skills_per_pet: usize,
    /// ADR-141：先验队伍模板（None = 纯随机口径，行为与旧版一致）。
    pub prior: Option<PriorTeamSource>,
}

impl TeamSampler {
    /// 采样一支队伍：按比例选来源，池空降级随机（降级后标签 = random，
    /// 对齐 Dart `generateRandomTeam` 返回 `TeamSource.random` 的口径）。
    pub fn sample(&self, data: &GameData, rng: &mut SimpleRng) -> Result<SourcedSide> {
        // 比例（用户 2026-07-31）：plaza 70% / random 20% / user 10% / ranked 0%
        let roll = rng.next_f64();
        let want = if roll < 0.7 {
            TeamSource::Plaza
        } else if roll < 0.9 {
            TeamSource::Random
        } else {
            TeamSource::User
        };
        if want != TeamSource::Random {
            let pool: Vec<&SourcedSide> =
                self.cache.iter().filter(|t| t.source == want).collect();
            if !pool.is_empty() {
                let pick = pool[rng.gen_index(pool.len())];
                return Ok(clone_sourced(pick));
            }
        }
        self.sample_random_team(data, rng)
    }

    /// 随机生成队伍（Dart `generateRandomTeam`）：
    /// - 候选池 = 非 leader 形态按 pokedex_no 去重（主形态优先，见 `Db::candidate_forms`）
    /// - 每只精灵从全部可学技能中随机抽 `skills_per_pet` 个（不足取全部）
    /// - 无性格/血脉/共鸣魔法（默认值）
    /// - 退化链 = 同物种非 leader 形态按阶构建（化茧等特性用）
    ///
    /// ADR-141：安装过热更新先验包时，按 `template_mix` 概率改用「队伍模板 +
    /// 常见配装」采样（新赛季全新队伍直接进入自对弈）；其余概率保留纯随机
    /// 探索。未安装先验包时**不消耗额外 RNG**，输出与旧版逐字节一致。
    pub fn sample_random_team(&self, data: &GameData, rng: &mut SimpleRng) -> Result<SourcedSide> {
        if let Some(prior) = &self.prior {
            if rng.next_f64() < prior.template_mix {
                return self.sample_prior_team(data, prior, rng);
            }
        }
        let n = data.candidates.len();
        if n == 0 {
            bail!("随机队伍生成失败：种子库无可用精灵形态");
        }
        let take = self.team_size.min(n);
        // 部分 Fisher-Yates：仅洗前 take 位，O(take)
        let mut order: Vec<usize> = (0..n).collect();
        for i in 0..take {
            let j = i + rng.gen_index(n - i);
            order.swap(i, j);
        }
        Ok(self.build_side(
            data,
            order[..take].to_vec(),
            None,
            rng,
            TeamSource::Random,
            None,
        ))
    }

    /// 先验驱动队伍：模板物种优先，缺口按使用率加权补位；技能优先用常见配装。
    fn sample_prior_team(
        &self,
        data: &GameData,
        prior: &PriorTeamSource,
        rng: &mut SimpleRng,
    ) -> Result<SourcedSide> {
        let n = data.candidates.len();
        if n == 0 {
            bail!("先验队伍生成失败：种子库无可用精灵形态");
        }
        let want = self.team_size.min(n);
        let mut chosen: Vec<usize> = Vec::with_capacity(want);
        let mut used: HashSet<usize> = HashSet::new();

        if let Some(tpl) = pick_weighted(&prior.templates, |t| t.weight, rng) {
            for name in &tpl.species {
                if chosen.len() >= want {
                    break;
                }
                if let Some(idx) = data.candidates.iter().position(|f| &f.pet_name == name) {
                    if used.insert(idx) {
                        chosen.push(idx);
                    }
                }
            }
        }

        // 缺口补位：按先验使用率加权；先验里没有的物种给「中位数的 10%」——
        // 既跟随环境倾向，又保留新宠探索面（不静默归零）。
        let mut usages: Vec<f64> = prior
            .usage
            .values()
            .copied()
            .filter(|v| *v > 0.0)
            .collect();
        usages.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let floor = usages
            .get(usages.len() / 2)
            .map(|v| v * 0.1)
            .unwrap_or(1.0);
        let mut pool: Vec<(usize, f64)> = data
            .candidates
            .iter()
            .enumerate()
            .filter(|(idx, _)| !used.contains(idx))
            .map(|(idx, f)| {
                (
                    idx,
                    prior
                        .usage
                        .get(&f.pet_name)
                        .copied()
                        .unwrap_or(floor)
                        .max(1e-9),
                )
            })
            .collect();
        while chosen.len() < want && !pool.is_empty() {
            let Some(&(idx, _)) = pick_weighted(&pool, |x| x.1, rng) else {
                break;
            };
            let pos = pool.iter().position(|x| x.0 == idx).unwrap_or(0);
            pool.swap_remove(pos);
            if used.insert(idx) {
                chosen.push(idx);
            }
        }

        Ok(self.build_side(
            data,
            chosen,
            Some(prior),
            rng,
            TeamSource::Prior,
            Some("prior_template".to_string()),
        ))
    }

    /// 由候选下标构建快照侧（随机与先验两条路径共用，退化链/夺目池口径一致）。
    fn build_side(
        &self,
        data: &GameData,
        chosen: Vec<usize>,
        prior: Option<&PriorTeamSource>,
        rng: &mut SimpleRng,
        source: TeamSource,
        label: Option<String>,
    ) -> SourcedSide {
        let mut pets = Vec::with_capacity(chosen.len());
        let mut slot_pools = Vec::with_capacity(chosen.len());
        for fi in chosen {
            let form = &data.candidates[fi];
            let rows = data
                .skills_all_by_form
                .get(&form.form_uid)
                .map(|v| v.as_slice())
                .unwrap_or(&[]);
            let snap_skills = match prior.and_then(|p| p.builds.get(&form.pet_name)) {
                Some(builds) if !rows.is_empty() => {
                    let names = pick_weighted(builds, |b| b.1, rng)
                        .map(|b| b.0.as_slice())
                        .unwrap_or(&[]);
                    skills_from_names(rows, names, self.skills_per_pet, rng)
                }
                _ => random_skills(rows, self.skills_per_pet, rng),
            };
            let family = data
                .family_by_pokedex
                .get(&form.pokedex_no)
                .map(|v| v.as_slice())
                .unwrap_or(&[]);
            pets.push(convert::form_to_snap_pet(form, snap_skills, family));
            // 「夺目」技能池 = base+stone 学习面（Dart skill_pool_loader 口径）
            let pool = data
                .pools_by_form
                .get(&form.form_uid)
                .map(|rows| rows.iter().map(|s| convert::skill_row_to_spec(s)).collect())
                .unwrap_or_default();
            slot_pools.push(pool);
        }

        SourcedSide {
            side: SnapSide {
                pets,
                resonance_magic: None,
                current_idx: None,
                // ADR-113：命格覆写缺省 None = PVP 默认 4（自对弈域无 2 命格模式）
                lives: None,
            },
            source,
            slot_pools,
            label,
            targets: None,
        }
    }

    /// 加载队伍快照 JSON（`[{"source":"plaza","pets":[SnapPet...],"resonance_magic":null}]`）。
    pub fn load_teams_file(path: &std::path::Path) -> Result<Vec<SourcedSide>> {
        let raw = std::fs::read_to_string(path)
            .with_context(|| format!("读取队伍快照失败: {}", path.display()))?;
        let entries: Vec<TeamsFileEntry> =
            serde_json::from_str(&raw).context("队伍快照 JSON 解析失败")?;
        let mut out = Vec::with_capacity(entries.len());
        for e in entries {
            out.push(sourced_from_entry(e)?);
        }
        Ok(out)
    }
}

/// 按权重采样一个元素（权重 ≤0 视为不可选；全 0 返回 None）。
fn pick_weighted<'a, T>(
    items: &'a [T],
    weight: impl Fn(&T) -> f64,
    rng: &mut SimpleRng,
) -> Option<&'a T> {
    let total: f64 = items.iter().map(|i| weight(i).max(0.0)).sum();
    if !total.is_finite() || total <= 0.0 {
        return None;
    }
    let mut roll = rng.next_f64() * total;
    for item in items {
        roll -= weight(item).max(0.0);
        if roll <= 0.0 {
            return Some(item);
        }
    }
    items.last()
}

/// 随机抽 `max` 个可学技能（不足取全部；与旧实现同 RNG 消耗）。
fn random_skills(rows: &[SkillRow], max: usize, rng: &mut SimpleRng) -> Vec<SnapSkill> {
    fill_random_skills(rows, Vec::new(), max, rng)
}

/// 先验配装优先：按名字命中学习面，命中不足再用随机技能补位。
fn skills_from_names(
    rows: &[SkillRow],
    names: &[String],
    max: usize,
    rng: &mut SimpleRng,
) -> Vec<SnapSkill> {
    let mut chosen: Vec<SnapSkill> = Vec::new();
    for name in names {
        if chosen.len() >= max {
            break;
        }
        if chosen.iter().any(|s| &s.name == name) {
            continue;
        }
        if let Some(row) = rows.iter().find(|r| &r.name == name) {
            chosen.push(convert::skill_row_to_snap(row));
        }
    }
    fill_random_skills(rows, chosen, max, rng)
}

fn fill_random_skills(
    rows: &[SkillRow],
    mut chosen: Vec<SnapSkill>,
    max: usize,
    rng: &mut SimpleRng,
) -> Vec<SnapSkill> {
    if chosen.len() >= max {
        return chosen;
    }
    let mut rest: Vec<&SkillRow> = rows
        .iter()
        .filter(|r| !chosen.iter().any(|c| c.name == r.name))
        .collect();
    let need = (max - chosen.len()).min(rest.len());
    for i in 0..need {
        let j = i + rng.gen_index(rest.len() - i);
        rest.swap(i, j);
        chosen.push(convert::skill_row_to_snap(rest[i]));
    }
    chosen
}

/// 快照条目 → 带来源队伍（黄金回放件与 --teams-file 共用同一构建路径）。
pub fn sourced_from_entry(e: TeamsFileEntry) -> Result<SourcedSide> {
    let source = TeamSource::parse(&e.source)?;
    let slot_pools = e
        .pets
        .iter()
        .map(|p| p.skills.iter().map(convert::snap_skill_to_spec).collect())
        .collect();
    Ok(SourcedSide {
        side: SnapSide {
            pets: e.pets,
            resonance_magic: e.resonance_magic,
            current_idx: None,
            // ADR-113：命格覆写缺省 None = PVP 默认 4（自对弈域无 2 命格模式）
            lives: None,
        },
        source,
        slot_pools,
        label: e.label,
        targets: e.targets,
    })
}

fn clone_sourced(t: &SourcedSide) -> SourcedSide {
    SourcedSide {
        side: t.side.clone(),
        source: t.source,
        slot_pools: t.slot_pools.clone(),
        label: t.label.clone(),
        targets: t.targets.clone(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::db::test_support::test_db;
    use crate::db::{Db, GameData};
    use std::collections::HashMap;

    fn load_data() -> GameData {
        let db: Db = test_db();
        GameData::load(&db).unwrap()
    }

    #[test]
    fn random_team_shape_and_pools() {
        let data = load_data();
        let sampler = TeamSampler {
            cache: vec![],
            team_size: 3,
            skills_per_pet: 4,
            prior: None,
        };
        let mut rng = SimpleRng::from_seed(42);
        let team = sampler.sample_random_team(&data, &mut rng).unwrap();
        assert_eq!(team.side.pets.len(), 3);
        assert_eq!(team.source, TeamSource::Random);
        // 无重复物种（pokedex_no 去重）
        let mut names: Vec<&str> = team.side.pets.iter().map(|p| p.name.as_str()).collect();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), 3);
        for (i, pet) in team.side.pets.iter().enumerate() {
            // 技能不足 4 时取全部
            assert!(pet.skills.len() <= 4);
            assert!(!pet.skills.is_empty());
            // 「夺目」池 = base+stone 学习面（测试库各形态均有）
            assert!(!team.slot_pools[i].is_empty());
        }
    }

    #[test]
    fn sampling_is_deterministic_per_seed() {
        let data = load_data();
        let sampler = TeamSampler {
            cache: vec![],
            team_size: 3,
            skills_per_pet: 4,
            prior: None,
        };
        let a = sampler.sample_random_team(&data, &mut SimpleRng::from_seed(7)).unwrap();
        let b = sampler.sample_random_team(&data, &mut SimpleRng::from_seed(7)).unwrap();
        let c = sampler.sample_random_team(&data, &mut SimpleRng::from_seed(8)).unwrap();
        let names = |t: &SourcedSide| -> Vec<String> {
            t.side.pets.iter().map(|p| p.name.clone()).collect()
        };
        assert_eq!(names(&a), names(&b));
        let skill_names = |t: &SourcedSide| -> Vec<Vec<String>> {
            t.side
                .pets
                .iter()
                .map(|p| p.skills.iter().map(|s| s.name.clone()).collect())
                .collect()
        };
        assert_eq!(skill_names(&a), skill_names(&b));
        // 不同种子大概率不同（4 物种池 3 选 + 技能抽选，碰撞概率低；允许相等但记录）
        let _ = names(&c);
    }

    #[test]
    fn empty_cache_degrades_to_random() {
        let data = load_data();
        let sampler = TeamSampler {
            cache: vec![],
            team_size: 2,
            skills_per_pet: 4,
            prior: None,
        };
        for seed in 0..16u32 {
            // 每个来源都可能被抽中，但全部降级为 random
            let t = sampler.sample(&data, &mut SimpleRng::from_seed(seed)).unwrap();
            assert_eq!(t.source, TeamSource::Random);
            assert_eq!(t.side.pets.len(), 2);
        }
    }

    fn prior_source() -> PriorTeamSource {
        let mut usage = HashMap::new();
        usage.insert("草苗".to_string(), 0.5);
        usage.insert("水苗".to_string(), 0.3);
        usage.insert("火苗".to_string(), 0.2);
        let mut builds = HashMap::new();
        builds.insert(
            "水苗".to_string(),
            vec![(vec!["撞击".to_string(), "重击".to_string()], 1.0)],
        );
        PriorTeamSource {
            templates: vec![PriorTeamTemplate {
                species: vec!["水苗".to_string(), "火苗".to_string()],
                weight: 1.0,
            }],
            builds,
            usage,
            template_mix: 1.0,
        }
    }

    /// ADR-141：模板物种优先 + 先验配装替换随机技能。
    #[test]
    fn prior_template_team_uses_species_and_builds() {
        let data = load_data();
        let sampler = TeamSampler {
            cache: vec![],
            team_size: 3,
            skills_per_pet: 2,
            prior: Some(prior_source()),
        };
        let team = sampler
            .sample_random_team(&data, &mut SimpleRng::from_seed(11))
            .unwrap();
        assert_eq!(team.source, TeamSource::Prior);
        assert_eq!(team.label.as_deref(), Some("prior_template"));
        assert_eq!(team.side.pets.len(), 3);
        assert_eq!(team.side.pets[0].name, "水苗");
        assert_eq!(team.side.pets[1].name, "火苗");

        let mut skills: Vec<&str> = team.side.pets[0]
            .skills
            .iter()
            .map(|s| s.name.as_str())
            .collect();
        skills.sort();
        assert_eq!(skills, vec!["撞击", "重击"], "水苗应使用先验配装");

        let mut names: Vec<&str> = team.side.pets.iter().map(|p| p.name.as_str()).collect();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), 3, "不得出现重复物种");
    }

    /// 模板含未知物种时不崩：保留已知物种，缺口按使用率池补满。
    #[test]
    fn prior_unknown_species_falls_back_to_usage_pool() {
        let data = load_data();
        let mut prior = prior_source();
        prior.templates[0].species = vec!["不存在".to_string(), "水苗".to_string()];
        let sampler = TeamSampler {
            cache: vec![],
            team_size: 4,
            skills_per_pet: 1,
            prior: Some(prior),
        };
        let team = sampler
            .sample_random_team(&data, &mut SimpleRng::from_seed(3))
            .unwrap();
        assert_eq!(team.side.pets.len(), 4, "候选池 4 只应全部填满");
        assert!(team.side.pets.iter().any(|p| p.name == "水苗"));
        assert!(team.side.pets.iter().all(|p| p.name != "不存在"));
    }

    #[test]
    fn prior_sampling_is_deterministic() {
        let data = load_data();
        let sampler = TeamSampler {
            cache: vec![],
            team_size: 3,
            skills_per_pet: 2,
            prior: Some(prior_source()),
        };
        let a = sampler
            .sample_random_team(&data, &mut SimpleRng::from_seed(9))
            .unwrap();
        let b = sampler
            .sample_random_team(&data, &mut SimpleRng::from_seed(9))
            .unwrap();
        let names = |t: &SourcedSide| -> Vec<String> {
            t.side.pets.iter().map(|p| p.name.clone()).collect()
        };
        assert_eq!(names(&a), names(&b));
    }
}

/// 池近似标记收集（L1-019/stress 同纪律；matchup/kill_graph 共用）。
pub(crate) fn collect_approximation_flags<'a>(
    teams: impl IntoIterator<Item = &'a SourcedSide>,
    flags: &mut Vec<String>,
) {
    for t in teams {
        let mut nature_missing = false;
        let mut blood_missing = false;
        for p in &t.side.pets {
            nature_missing |= p.nature_name.is_none();
            blood_missing |= p.bloodline_element.is_none();
        }
        if nature_missing {
            flags.push("nature_missing".into());
        }
        if blood_missing {
            flags.push("bloodline_missing".into());
        }
    }
}
