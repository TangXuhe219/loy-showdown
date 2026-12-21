//! 赛前阵容压力测试（ADR-060 S0/M1/M2）。
//!
//! 固定我方（side 0）vs 对手池逐队 N 局，产出 per-opponent 胜率与败因归因报告
//! （`stress_report.json`，契约见 ADR-060 §4.2）。
//!
//! - **确定性**：每局种子 = `game_seed(seed, opp_idx * games_per + game_idx)`，
//!   与执行线程无关 ⇒ 同 seed + 同输入 ⇒ 报告逐字节一致（不含时间戳）。
//! - **归因数据源 = 引擎结构化事件**（`BattleEvent::Damage/Faint/StatusTick`），
//!   零文本解析（ADR-060 AD-5）；归因聚合为确定性代码，非 LLM。
//! - **镜像近似**：敌我同名同槽（pet_id 冲突）时伤害归属无法从事件区分侧别，
//!   该局标记 `mirror_ambiguity`，伤害按「敌方攻击我方」口径累计（L1-019 显式近似）。
//!
//! 序列化结构一律用 BTreeMap/排序 Vec，保证 JSON 字节级可复现。

use std::collections::{BTreeMap, HashMap};

use battle_ai::rng::SimpleRng;
use serde::Serialize;

use battle_core::models::battle_event::BattleEvent;

use crate::db::GameData;
use crate::manifest::hash_file;
use crate::recorder::TurnRecorder;
use crate::runner::{build_agent, game_seed, run_game_guarded, GatePlan};
use crate::sampler::SourcedSide;

// ───────────────────────────────────────────────────────────────
// 报告契约（ADR-060 §4.2，M1 冻结）
// ───────────────────────────────────────────────────────────────

/// 压力测试报告（`stress_report.json`）。
#[derive(Debug, Serialize)]
pub struct StressReport {
    pub version: u32,
    pub meta: StressMeta,
    pub summary: StressSummary,
    pub per_opponent: Vec<OpponentReport>,
}

/// 口径戳（强制流通，L1-019 / ADR-060 AD-9）。不含时间戳（字节级复现契约）。
#[derive(Debug, Serialize)]
pub struct StressMeta {
    pub engine_rev: String,
    pub db_hash: String,
    pub stress_a_hash: String,
    pub pool_hash: String,
    pub pool_size: usize,
    pub games_per_opponent: usize,
    pub seed: u32,
    pub threads: usize,
    pub agent0: String,
    pub agent1: String,
    /// 近似口径标记（如 `nature_missing` / `bloodline_missing` / `mirror_names`）。
    pub approximation_flags: Vec<String>,
    /// ADR-059 训练回流分道（DBT-ANALYSIS-001 纪律机器化）：
    /// `gold` = approximation_flags 为空（配置齐全的精确口径样本，可入训练集）；
    /// `silver` = 任一近似标记（观察通道，**禁入 gold 训练集**）。
    pub training_tier: String,
}

#[derive(Debug, Serialize)]
pub struct StressSummary {
    pub games_total: usize,
    pub games_ok: usize,
    pub engine_errors: usize,
    /// 全池平均胜率（我方视角）。
    pub avg_win_rate: f64,
    /// 天敌 Top-N（胜率最低的对手，升序）。
    pub nemesis_top: Vec<NemesisEntry>,
}

#[derive(Debug, Serialize)]
pub struct NemesisEntry {
    pub opponent_index: usize,
    pub opponent_id: String,
    pub label: String,
    pub win_rate: f64,
    pub games: usize,
    /// 主要败因一行摘要（击杀数最多的 击杀者·技能 组合）。
    pub top_loss_reason: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct OpponentReport {
    pub opponent_index: usize,
    pub opponent_id: String,
    pub label: String,
    pub source: String,
    pub games: usize,
    pub wins: usize,
    pub losses: usize,
    /// 我方胜率（胜局 / 非异常局）。
    pub win_rate: f64,
    pub avg_turns: f64,
    pub end_reasons: BTreeMap<String, usize>,
    /// 败因归因（按击杀数降序，其次伤害降序）。
    pub loss_attribution: Vec<LossAttribution>,
}

/// 单条败因归因：敌方某精灵的某技能对我方的击杀/伤害贡献。
#[derive(Debug, Clone, Serialize)]
pub struct LossAttribution {
    pub killer_pet: String,
    pub killer_skill: String,
    pub kills: usize,
    pub damage_total: i64,
    /// 该组合伤害占「对我方总伤害」比例（0~1）。
    pub damage_share: f64,
    /// 最常被该组合击杀的我方精灵。
    pub primary_target: String,
    pub primary_target_kills: usize,
}

// ───────────────────────────────────────────────────────────────
// 运行配置与编排
// ───────────────────────────────────────────────────────────────

pub struct StressConfig {
    pub games_per_opponent: usize,
    pub seed: u32,
    pub threads: usize,
    /// 天敌 Top-N 条数。
    pub top_n: usize,
    pub dump_logs: Option<String>,
}

/// 我方/对手池输入文件路径（内容哈希入口径戳）。
pub struct StressInputs {
    pub db_path: std::path::PathBuf,
    pub stress_a_path: std::path::PathBuf,
    pub pool_path: std::path::PathBuf,
}

/// 固定我方 vs 对手池批量对抗（并行按对手分片；种子与线程布局无关）。
pub fn run_stress(
    my_team: &SourcedSide,
    pool: &[SourcedSide],
    data: &GameData,
    plan: &GatePlan,
    provider: Option<std::sync::Arc<battle_core::state_encoder::EmbeddingProvider>>,
    cfg: &StressConfig,
    inputs: &StressInputs,
) -> StressReport {
    let threads = cfg.threads.max(1);
    let games_per = cfg.games_per_opponent.max(1);

    // 对手连续区间分片（与自对弈 shards 同布局语义）
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for t in 0..threads {
        let from = pool.len() * t / threads;
        let to = pool.len() * (t + 1) / threads;
        if from < to {
            ranges.push((from, to));
        }
    }

    let partials: Vec<Vec<OpponentPartial>> = std::thread::scope(|scope| {
        let handles: Vec<_> = ranges
            .into_iter()
            .map(|(from, to)| {
                let provider = provider.clone();
                let my_team = &my_team;
                let pool = &pool[from..to];
                let base = from;
                scope.spawn(move || {
                    run_stress_shard(my_team, pool, base, data, plan, provider, cfg)
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().expect("压力测试分片线程 panic"))
            .collect()
    });

    let mut all: Vec<OpponentPartial> = partials.into_iter().flatten().collect();
    all.sort_by_key(|p| p.opponent_index);

    // 汇总 + 报告化
    let mut approximation_flags = Vec::new();
    crate::sampler::collect_approximation_flags(std::iter::once(my_team), &mut approximation_flags);
    crate::sampler::collect_approximation_flags(pool.iter(), &mut approximation_flags);
    if all.iter().any(|p| p.mirror_ambiguity) {
        approximation_flags.push("mirror_names".into());
    }
    approximation_flags.sort();
    approximation_flags.dedup();

    let per_opponent: Vec<OpponentReport> = all.iter().map(|p| p.to_report()).collect();

    let games_ok_total: usize = per_opponent.iter().map(|r| r.wins + r.losses).sum();
    let wins_total: usize = per_opponent.iter().map(|r| r.wins).sum();
    let engine_errors: usize = all.iter().map(|p| p.engine_errors).sum();
    let avg_win_rate = if games_ok_total > 0 {
        wins_total as f64 / games_ok_total as f64
    } else {
        0.0
    };

    // 天敌 Top-N：胜率升序（仅非异常局 > 0 的对手），平手按 opponent_index 稳定序
    let mut ranked: Vec<&OpponentReport> = per_opponent
        .iter()
        .filter(|r| r.wins + r.losses > 0)
        .collect();
    ranked.sort_by(|a, b| {
        a.win_rate
            .partial_cmp(&b.win_rate)
            .unwrap_or(std::cmp::Ordering::Equal)
            .then(a.opponent_index.cmp(&b.opponent_index))
    });
    let nemesis_top: Vec<NemesisEntry> = ranked
        .into_iter()
        .take(cfg.top_n)
        .map(|r| {
            let top_loss_reason = r
                .loss_attribution
                .first()
                .map(|a| format!("{}·{} ×{}击杀", a.killer_pet, a.killer_skill, a.kills));
            NemesisEntry {
                opponent_index: r.opponent_index,
                opponent_id: r.opponent_id.clone(),
                label: r.label.clone(),
                win_rate: r.win_rate,
                games: r.wins + r.losses,
                top_loss_reason,
            }
        })
        .collect();

    StressReport {
        version: 1,
        meta: StressMeta {
            engine_rev: crate::manifest::git_rev(),
            db_hash: hash_file(&inputs.db_path).unwrap_or_else(|_| "unreadable".into()),
            stress_a_hash: hash_file(&inputs.stress_a_path).unwrap_or_else(|_| "unreadable".into()),
            pool_hash: hash_file(&inputs.pool_path).unwrap_or_else(|_| "unreadable".into()),
            pool_size: pool.len(),
            games_per_opponent: games_per,
            seed: cfg.seed,
            threads,
            agent0: plan.kind0.label().to_string(),
            agent1: plan.kind1.label().to_string(),
            approximation_flags: approximation_flags.clone(),
            // ADR-059 回流纪律机器化：有近似标记即 silver（禁入 gold 训练集）
            training_tier: if approximation_flags.is_empty() { "gold".into() } else { "silver".into() },
        },
        summary: StressSummary {
            games_total: pool.len() * games_per,
            games_ok: games_ok_total,
            engine_errors,
            avg_win_rate,
            nemesis_top,
        },
        per_opponent,
    }
}

/// 单分片：连续对手区间串行跑（每对手 N 局）。
fn run_stress_shard(
    my_team: &SourcedSide,
    pool_slice: &[SourcedSide],
    base_index: usize,
    data: &GameData,
    plan: &GatePlan,
    provider: Option<std::sync::Arc<battle_core::state_encoder::EmbeddingProvider>>,
    cfg: &StressConfig,
) -> Vec<OpponentPartial> {
    let mut agent0 = build_agent(plan.kind0, plan, plan.mcts_rollout_turns, provider.clone());
    let mut agent1 = build_agent(
        plan.kind1,
        plan,
        plan.rollout_turns1.unwrap_or(plan.mcts_rollout_turns),
        provider,
    );

    // pet_id 映射（spec.id = "{name}_{slot}"，见 boundary_common::snapshot::build_pet）
    let my_ids = id_map(my_team);
    let mut mirror = false;

    let mut out = Vec::with_capacity(pool_slice.len());
    for (rel, opp) in pool_slice.iter().enumerate() {
        let opp_index = base_index + rel;
        let enemy_ids = id_map(opp);
        let local_mirror = my_ids.keys().any(|k| enemy_ids.contains_key(k));
        mirror = mirror || local_mirror;

        let mut partial = OpponentPartial::new(opp_index, opp);
        for g in 0..cfg.games_per_opponent {
            let global_idx = opp_index * cfg.games_per_opponent + g;
            let mut rng = SimpleRng::from_seed(game_seed(cfg.seed, global_idx as u64));
            // MCTS 侧逐局派生可复现种子（审计 P1-确定性，与对弈闸同口径）
            agent0.set_seed(game_seed(cfg.seed, global_idx as u64) as u64);
            agent1.set_seed(game_seed(cfg.seed ^ 0xA5A5_5A5A, global_idx as u64) as u64);
            // CSV 不采集（rows 立即丢弃；recorder 仅满足 run_game_guarded 签名）
            let mut rec = TurnRecorder::new();
            let outcome = run_game_guarded(
                global_idx,
                my_team,
                opp,
                &data.global_skill_pool,
                &mut rng,
                &mut rec,
                &mut agent0,
                &mut agent1,
                None,
            );

            if outcome.end_reason == "engine_error" {
                partial.engine_errors += 1;
                *partial.end_reasons.entry("engine_error".into()).or_insert(0) += 1;
                if let Some(d) = &outcome.error_message {
                    if !partial.error_details.contains(d) {
                        partial.error_details.push(d.clone());
                    }
                }
            } else {
                partial.games_ok += 1;
                partial.turns_sum += outcome.total_turns as i64;
                *partial
                    .end_reasons
                    .entry(outcome.end_reason.clone())
                    .or_insert(0) += 1;
                if outcome.winner_idx == 0 {
                    partial.wins += 1;
                } else {
                    partial.losses += 1;
                }
                accumulate_attribution(&outcome.events, &my_ids, &enemy_ids, &mut partial.agg);
            }

            // 黄金回放件（与自对弈同契约：base_seed + game_index ⇒ --replay 可复现）
            if let Some(dir) = &cfg.dump_logs {
                let d = std::path::Path::new(dir);
                let _ = std::fs::create_dir_all(d);
                let stem = format!("stress_opp{:03}_g{:03}", opp_index, g);
                let _ = std::fs::write(d.join(format!("{stem}.log")), outcome.log.join("\n"));
                let replay = serde_json::json!({
                    "base_seed": cfg.seed,
                    "game_index": global_idx,
                    "team0": side_replay_json(my_team),
                    "team1": side_replay_json(opp),
                });
                let _ = std::fs::write(
                    d.join(format!("{stem}.replay.json")),
                    serde_json::to_string_pretty(&replay).unwrap_or_default(),
                );
            }
        }
        out.push(partial);
    }
    if mirror {
        // 镜像近似标记由 run_stress 汇总（flag 收敛在 approximation_flags）
        for p in out.iter_mut() {
            p.mirror_ambiguity = true;
        }
    }
    out
}

fn side_replay_json(side: &SourcedSide) -> serde_json::Value {
    serde_json::json!({
        "source": side.source.to_string(),
        "pets": side.side.pets,
        "resonance_magic": side.side.resonance_magic,
        "label": side.label,
        "targets": side.targets,
    })
}

fn id_map(side: &SourcedSide) -> HashMap<String, String> {
    side.side
        .pets
        .iter()
        .enumerate()
        .map(|(i, p)| (format!("{}_{}", p.name, i), p.name.clone()))
        .collect()
}

/// 单对手局内聚合（分片线程私有，报告化前合并）。
struct OpponentPartial {
    opponent_index: usize,
    opponent_id: String,
    label: String,
    source: String,
    games_ok: usize,
    wins: usize,
    losses: usize,
    engine_errors: usize,
    turns_sum: i64,
    end_reasons: BTreeMap<String, usize>,
    error_details: Vec<String>,
    agg: AttributionAgg,
    mirror_ambiguity: bool,
}

impl OpponentPartial {
    fn new(index: usize, opp: &SourcedSide) -> Self {
        Self {
            opponent_index: index,
            opponent_id: format!("op{index:03}"),
            label: opp
                .label
                .clone()
                .unwrap_or_else(|| opp.side.pets.first().map(|p| p.name.clone()).unwrap_or_default()),
            source: opp.source.to_string(),
            games_ok: 0,
            wins: 0,
            losses: 0,
            engine_errors: 0,
            turns_sum: 0,
            end_reasons: BTreeMap::new(),
            error_details: Vec::new(),
            agg: AttributionAgg::default(),
            mirror_ambiguity: false,
        }
    }

    fn to_report(&self) -> OpponentReport {
        let decided = self.wins + self.losses;
        let win_rate = if decided > 0 {
            self.wins as f64 / decided as f64
        } else {
            0.0
        };
        let avg_turns = if self.games_ok > 0 {
            self.turns_sum as f64 / self.games_ok as f64
        } else {
            0.0
        };
        let mut loss_attribution = self.agg.to_vec();
        loss_attribution.sort_by(|a, b| {
            b.kills
                .cmp(&a.kills)
                .then(b.damage_total.cmp(&a.damage_total))
                .then(a.killer_pet.cmp(&b.killer_pet))
        });
        OpponentReport {
            opponent_index: self.opponent_index,
            opponent_id: self.opponent_id.clone(),
            label: self.label.clone(),
            source: self.source.clone(),
            games: self.games_ok,
            wins: self.wins,
            losses: self.losses,
            win_rate,
            avg_turns,
            end_reasons: self.end_reasons.clone(),
            loss_attribution,
        }
    }
}

// ───────────────────────────────────────────────────────────────
// 败因归因（ADR-060 AD-5：结构化事件 → 确定性聚合，零 LLM / 零文本解析）
// ───────────────────────────────────────────────────────────────

/// 归因聚合器（线程私有 → 报告化时转排序 Vec）。
#[derive(Default)]
pub struct AttributionAgg {
    /// (killer_pet, killer_skill) → 击杀/伤害/目标分布。
    killers: HashMap<(String, String), KillerAgg>,
    /// 对我方总伤害（damage_share 分母）。
    damage_total: i64,
}

#[derive(Default)]
struct KillerAgg {
    kills: usize,
    damage: i64,
    targets: HashMap<String, usize>,
}

impl KillerAgg {
    fn primary_target(&self) -> Option<(&String, &usize)> {
        self.targets
            .iter()
            .max_by(|a, b| a.1.cmp(b.1).then(a.0.cmp(b.0)))
    }
}

impl AttributionAgg {
    fn to_vec(&self) -> Vec<LossAttribution> {
        self.killers
            .iter()
            .map(|((pet, skill), k)| {
                let (target, count) = k
                    .primary_target()
                    .map(|(t, c)| (t.clone(), *c))
                    .unwrap_or_else(|| ("-".to_string(), 0));
                LossAttribution {
                    killer_pet: pet.clone(),
                    killer_skill: skill.clone(),
                    kills: k.kills,
                    damage_total: k.damage,
                    damage_share: if self.damage_total > 0 {
                        k.damage as f64 / self.damage_total as f64
                    } else {
                        0.0
                    },
                    primary_target: target,
                    primary_target_kills: count,
                }
            })
            .collect()
    }
}

/// 单局事件流累计进归因器。
///
/// 规则：
/// - `Faint{pet_id}`：pet_id 属我方（`my_ids`）→ 记一次击杀；击杀者 = 该精灵
///   阵亡前**最后一次** `Damage` 事件的攻击者+技能；无前置伤害 → 查
///   `StatusTick`（状态伤害）；再无 → 「（间接伤害）」。
/// - `Damage{defender_id ∈ 我方}` → 按攻击者+技能累计伤害。
/// - 宠物 id 属敌方或未知（非我方目标）的伤害/倒下不入败因聚合。
pub fn accumulate_attribution(
    events: &[BattleEvent],
    my_ids: &HashMap<String, String>,
    enemy_ids: &HashMap<String, String>,
    agg: &mut AttributionAgg,
) {
    // pet_id → 最后一次受击记录（attacker_id, skill_name）
    let mut last_damage: HashMap<&str, (&str, &str)> = HashMap::new();

    for event in events {
        match event {
            BattleEvent::Damage {
                attacker_id,
                defender_id,
                skill_name,
                damage,
                ..
            } => {
                last_damage.insert(defender_id, (attacker_id, skill_name));
                // 只统计「打到我家」的伤害（伤害为负的回复型事件跳过）
                let defender_is_mine = my_ids.contains_key(defender_id);
                let ambiguous = defender_is_mine && enemy_ids.contains_key(defender_id);
                if (defender_is_mine || ambiguous) && *damage > 0 {
                    let attacker_name = enemy_ids
                        .get(attacker_id)
                        .cloned()
                        .unwrap_or_else(|| attacker_id.clone());
                    let k = agg
                        .killers
                        .entry((attacker_name, skill_name.clone()))
                        .or_default();
                    k.damage += *damage as i64;
                    agg.damage_total += *damage as i64;
                }
            }
            BattleEvent::Faint { pet_id, .. } => {
                if !my_ids.contains_key(pet_id) {
                    continue; // 敌方倒下不入败因
                }
                let (killer, skill) = if let Some(&(attacker, skill)) = last_damage.get(pet_id.as_str())
                {
                    (
                        enemy_ids
                            .get(attacker)
                            .cloned()
                            .unwrap_or_else(|| attacker.to_string()),
                        skill.to_string(),
                    )
                } else if let Some(status) =
                    events
                        .iter()
                        .rev()
                        .find_map(|e| match e {
                            BattleEvent::StatusTick {
                                pet_id: pid,
                                status_type,
                                ..
                            } if pid == pet_id => Some(status_type.clone()),
                            _ => None,
                        })
                {
                    ("（状态伤害）".to_string(), status)
                } else {
                    ("（间接伤害）".to_string(), "-".to_string())
                };
                let target = my_ids.get(pet_id).cloned().unwrap_or_else(|| pet_id.clone());
                let k = agg.killers.entry((killer, skill)).or_default();
                k.kills += 1;
                *k.targets.entry(target).or_insert(0) += 1;
            }
            _ => {}
        }
    }
}

// ───────────────────────────────────────────────────────────────
// 测试
// ───────────────────────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_event::BattleEvent;

    fn ids(pairs: &[(&str, &str)]) -> HashMap<String, String> {
        pairs
            .iter()
            .map(|(k, v)| (k.to_string(), v.to_string()))
            .collect()
    }

    fn dmg(attacker: &str, defender: &str, skill: &str, amount: i32) -> BattleEvent {
        BattleEvent::Damage {
            attacker_id: attacker.into(),
            defender_id: defender.into(),
            skill_id: skill.into(),
            skill_name: skill.into(),
            damage: amount,
            defender_hp_after: 0,
            hit_count: 1,
            is_counter_success: false,
            // ADR-373：压力测试桩不产被应对类别。
            countered_skill_category: None,
            // ADR-334（2026-11-10）新增：压力测试桩不产推演明细。
            derivation: None,
        }
    }

    fn faint(player: &str, pet: &str) -> BattleEvent {
        BattleEvent::Faint {
            player_id: player.into(),
            pet_id: pet.into(),
        }
    }

    #[test]
    fn attribution_counts_kills_damage_and_target() {
        let my = ids(&[("影狸_1", "影狸"), ("黑羽夫人_2", "黑羽夫人")]);
        let enemy = ids(&[("龙息帕尔_0", "龙息帕尔")]);
        let events = vec![
            dmg("龙息帕尔_0", "影狸_1", "蝙蝠", 100),
            dmg("龙息帕尔_0", "影狸_1", "火云车", 50),
            faint("p1", "影狸_1"), // 击杀者 = 最后一次伤害（火云车）
            dmg("龙息帕尔_0", "黑羽夫人_2", "蝙蝠", 30),
            faint("p1", "黑羽夫人_2"),
        ];
        let mut agg = AttributionAgg::default();
        accumulate_attribution(&events, &my, &enemy, &mut agg);
        let mut rows = agg.to_vec();
        rows.sort_by(|a, b| b.damage_total.cmp(&a.damage_total));
        // 伤害：蝙蝠 100+30=130 / 火云车 50；击杀：火云车 1（影狸）/ 蝙蝠 1（黑羽夫人）
        assert_eq!(rows.len(), 2);
        let bat = rows.iter().find(|r| r.killer_skill == "蝙蝠").unwrap();
        assert_eq!(bat.killer_pet, "龙息帕尔");
        assert_eq!(bat.kills, 1);
        assert_eq!(bat.damage_total, 130);
        assert_eq!(bat.primary_target, "黑羽夫人");
        let fire = rows.iter().find(|r| r.killer_skill == "火云车").unwrap();
        assert_eq!(fire.kills, 1);
        assert_eq!(fire.primary_target, "影狸");
        assert_eq!(fire.damage_share, 50.0 / 180.0);
    }

    #[test]
    fn attribution_status_kill_and_indirect() {
        let my = ids(&[("骨龙_0", "寂灭骨龙")]);
        let enemy = ids(&[("狼_3", "银月狼王")]);
        let events = vec![
            BattleEvent::StatusTick {
                pet_id: "骨龙_0".into(),
                status_type: "poison".into(),
                damage: 7,
            },
            faint("p1", "骨龙_0"), // 无前置伤害 → 状态伤害
        ];
        let mut agg = AttributionAgg::default();
        accumulate_attribution(&events, &my, &enemy, &mut agg);
        let rows = agg.to_vec();
        assert_eq!(rows.len(), 1);
        assert_eq!(rows[0].killer_pet, "（状态伤害）");
        assert_eq!(rows[0].killer_skill, "poison");

        // 完全无来源 → 间接伤害
        let mut agg2 = AttributionAgg::default();
        accumulate_attribution(&[faint("p1", "骨龙_0")], &my, &enemy, &mut agg2);
        assert_eq!(agg2.to_vec()[0].killer_pet, "（间接伤害）");
    }

    #[test]
    fn attribution_ignores_enemy_faints_and_self_side_damage() {
        let my = ids(&[("影狸_1", "影狸")]);
        let enemy = ids(&[("龙息帕尔_0", "龙息帕尔")]);
        let events = vec![
            dmg("影狸_1", "龙息帕尔_0", "踩", 80), // 我方打敌方：不计入败因伤害
            faint("p2", "龙息帕尔_0"),             // 敌方倒下：不计击杀
        ];
        let mut agg = AttributionAgg::default();
        accumulate_attribution(&events, &my, &enemy, &mut agg);
        assert!(agg.to_vec().is_empty());
        assert_eq!(agg.damage_total, 0);
    }

    /// 端到端：真实引擎小批量压力测试（2 对手 × 2 局）确定性 + 报告形状。
    #[test]
    fn stress_run_is_deterministic_and_shaped() {
        use crate::db::test_support::test_db;
        use crate::db::{Db, GameData};
        use crate::runner::AgentKind;
        use crate::sampler::{TeamSampler, TeamSource};

        let db: Db = test_db();
        let data = GameData::load(&db).unwrap();
        let sampler = TeamSampler {
            cache: vec![],
            team_size: 3,
            skills_per_pet: 4,
            prior: None,
        };
        let mut rng = SimpleRng::from_seed(3);
        let mut pool_sides = Vec::new();
        for _ in 0..2 {
            pool_sides.push(sampler.sample_random_team(&data, &mut rng).unwrap());
        }
        let my_team = sampler.sample_random_team(&data, &mut rng).unwrap();
        // 池副本：SourcedSide 非 Clone（pets 可 clone），深拷贝一份供第二次运行
        let clone_side = |s: &SourcedSide| SourcedSide {
            side: s.side.clone(),
            source: TeamSource::Random,
            slot_pools: s.slot_pools.clone(),
            label: s.label.clone(),
            targets: s.targets.clone(),
        };
        let pool2: Vec<SourcedSide> = pool_sides.iter().map(clone_side).collect();
        let my2 = clone_side(&my_team);

        let plan = GatePlan {
            // ADR-242：policy 先验未启用（None / 占位值不进执行路径）
            policy_net: None,
            policy_prior_weight: 1.25,
            policy_prune_max_actions: 64,
            policy_prune_gather_threshold: 8.0,
            kind0: AgentKind::Rule,
            kind1: AgentKind::Rule,
            mcts_time_ms: 50,
            mcts_rollout_turns: 10,
            rollout_turns1: None,
            value_mode: battle_ai::mcts_agent::ValueMode::LeafOnly,
            value_net: None,
            value_net_gateway: None,
            value_net_backend: crate::runner::ValueNetBackend::default(),
            expert_labels: false,
            teacher_time_ms: 0,
            dump_logs: None,
            nash_rollouts_per_cell: 8,
            value_net_features_mode: battle_ai::value_network::ValueNetFeatureMode::Omniscient,
        };
        let cfg = StressConfig {
            games_per_opponent: 2,
            seed: 77,
            threads: 2,
            top_n: 2,
            dump_logs: None,
        };
        let tmp = std::env::temp_dir().join(format!("self_play_stress_test_{}", std::process::id()));
        std::fs::create_dir_all(&tmp).unwrap();
        let inputs = StressInputs {
            db_path: tmp.join("db.bin"),
            stress_a_path: tmp.join("a.json"),
            pool_path: tmp.join("pool.json"),
        };
        std::fs::write(&inputs.db_path, b"x").unwrap();
        std::fs::write(&inputs.stress_a_path, b"a").unwrap();
        std::fs::write(&inputs.pool_path, b"p").unwrap();

        let r1 = run_stress(&my_team, &pool_sides, &data, &plan, None, &cfg, &inputs);
        let r2 = run_stress(&my2, &pool2, &data, &plan, None, &cfg, &inputs);
        let j1 = serde_json::to_string(&r1).unwrap();
        let j2 = serde_json::to_string(&r2).unwrap();
        assert_eq!(j1, j2, "同 seed 双跑报告必须逐字节一致");

        assert_eq!(r1.version, 1);
        assert_eq!(r1.meta.pool_size, 2);
        assert_eq!(r1.summary.games_total, 4);
        assert_eq!(r1.per_opponent.len(), 2);
        assert_eq!(r1.per_opponent[0].opponent_id, "op000");
        for r in &r1.per_opponent {
            assert_eq!(r.wins + r.losses + count_engine_errors(r), 2);
            assert!((0.0..=1.0).contains(&r.win_rate));
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    fn count_engine_errors(r: &OpponentReport) -> usize {
        r.end_reasons.get("engine_error").copied().unwrap_or(0)
    }
}
