//! 对位结算矩阵（ADR-068 P1 · 胜路求解器段一 MVP）。
//!
//! 对每个（阵容对 × 精灵对）跑一场**引擎全真 1v1 单挑**（双规则 agent）：
//! 特性 / 状态 / 天气 / 能量 / 冷却 / 速度序全部走引擎结算，零公式复刻
//! （L1-016 / L1-018：数值单一真相源 = 引擎；本模块只做编排与聚合）。
//!
//! - **确定性**：单挑种子 = `game_seed(seed, pair_idx * slots² + a * slots + b)`，
//!   与执行线程无关 ⇒ 同 seed + 同输入 ⇒ 报告逐字节一致（不含时间戳）。
//! - **超时局归类**：`run_game` 对回合上限局 `winner_idx` 缺省 0（不可信），
//!   本模块按 `end_reason == "max_turns"` 归类 timeout，不计入任一方胜场。
//! - **镜像歧义**：同名单挑（事件 id `"{name}_{槽位}"` 撞键）无法区分侧别，
//!   该对标记 `mirror_ambiguous` 并跳过伤害聚合（L1-019 显式近似，与 stress 同纪律）。
//!
//! 序列化结构一律用排序 Vec，保证 JSON 字节级可复现。

use std::collections::HashMap;

use boundary_common::snapshot::SnapSide;
use serde::Serialize;

use battle_core::models::battle_event::BattleEvent;

use crate::db::GameData;
use crate::manifest::hash_file;
use crate::recorder::TurnRecorder;
use crate::runner::{default_type_resolver, game_seed, run_game_guarded, SelfPlayAgent};
use crate::sampler::SourcedSide;

/// 单挑对局数上限保护（防病态配置跑飞）。
const MAX_DUELS: usize = 1 << 20;

pub struct MatchupConfig {
    pub seed: u32,
    pub threads: usize,
}

pub struct MatchupInputs {
    pub db_path: std::path::PathBuf,
    pub pool_path: std::path::PathBuf,
}

/// 对位结算报告（`matchup_report.json`）。
#[derive(Debug, Serialize)]
pub struct MatchupReport {
    pub version: u32,
    pub meta: MatchupMeta,
    pub summary: MatchupSummary,
    /// 阵容对聚合（升序按 i 再 j）。
    pub team_pairs: Vec<TeamPairSummary>,
}

/// 口径戳（L1-019 / stress 同纪律）。不含时间戳。
#[derive(Debug, Serialize)]
pub struct MatchupMeta {
    pub engine_rev: String,
    pub db_hash: String,
    pub pool_hash: String,
    pub pool_size: usize,
    pub pets_per_team: usize,
    pub seed: u32,
    pub threads: usize,
    pub agent: String,
    pub approximation_flags: Vec<String>,
    /// `gold` = 无近似标记；`silver` = 任一近似标记（禁入 gold 训练集）。
    pub training_tier: String,
}

#[derive(Debug, Serialize)]
pub struct MatchupSummary {
    pub team_pair_count: usize,
    pub duels_total: usize,
    pub duels_ok: usize,
    pub engine_errors: usize,
    pub timeouts: usize,
}

/// 阵容对聚合：i 方 vs j 方的全部精灵对单挑胜负账。
#[derive(Debug, Serialize)]
pub struct TeamPairSummary {
    pub i: usize,
    pub j: usize,
    pub label_i: String,
    pub label_j: String,
    /// i 方单挑胜场（不含 timeout/error）。
    pub wins_i: usize,
    pub wins_j: usize,
    pub timeouts: usize,
    /// 净胜差（>0 = 阵容 i 对位占优）。
    pub margin: i64,
    /// i 方最占优 / 最吃亏的对位（按胜方残损比近似 = turns 与伤害差排序）。
    pub best_for_i: Option<DuelDigest>,
    pub worst_for_i: Option<DuelDigest>,
}

/// 单挑摘要（人审样本行）。
#[derive(Debug, Serialize)]
pub struct DuelDigest {
    pub a: usize,
    pub b: usize,
    pub pet_a: String,
    pub pet_b: String,
    pub trait_a: String,
    pub trait_b: String,
    pub winner: i32,
    pub turns: i32,
    pub damage_a: i64,
    pub damage_b: i64,
    pub top_skill_a: String,
    pub top_skill_b: String,
}

/// 单挑明细 CSV 行（人审与下游分析的数据面）。
#[derive(Debug, Clone)]
pub struct DuelRow {
    pub pair_index: usize,
    pub i: usize,
    pub j: usize,
    pub label_i: String,
    pub label_j: String,
    pub a: usize,
    pub b: usize,
    pub pet_a: String,
    pub pet_b: String,
    pub trait_a: String,
    pub trait_b: String,
    /// 0 / 1 / -1（timeout）/ -2（engine_error）。
    pub winner: i32,
    pub end_reason: String,
    pub turns: i32,
    pub damage_a: i64,
    pub damage_b: i64,
    pub top_skill_a: String,
    pub top_skill_b: String,
    pub mirror_ambiguous: bool,
}

/// 1 只精灵的参战侧（从池队抽取单槽）。
fn duel_side(team: &SourcedSide, slot: usize) -> SourcedSide {
    SourcedSide {
        side: SnapSide {
            pets: vec![team.side.pets[slot].clone()],
            resonance_magic: None,
            current_idx: None,
            // ADR-113：命格覆写缺省 None = PVP 默认 4（自对弈域无 2 命格模式）
            lives: None,
        },
        source: team.source.clone(),
        slot_pools: vec![team.slot_pools[slot].clone()],
        label: team.label.clone(),
        targets: team.targets.clone(),
    }
}

/// Damage / Faint 事件聚合：按侧伤害总量 + 最高伤技能。
/// 镜像歧义（同 form_uid 双侧参战）时**跳过聚合**（宁可空缺不可错账，L1-019）。
struct DuelAgg {
    damage: [i64; 2],
    skill_damage: [HashMap<String, i64>; 2],
}

impl DuelAgg {
    fn new() -> Self {
        Self {
            damage: [0, 0],
            skill_damage: [HashMap::new(), HashMap::new()],
        }
    }

    fn top_skill(&self, side: usize) -> String {
        self.skill_damage[side]
            .iter()
            .max_by_key(|(_, v)| **v)
            .map(|(k, _)| k.clone())
            .unwrap_or_default()
    }
}

fn accumulate(events: &[BattleEvent], id_side: &HashMap<String, usize>, agg: &mut DuelAgg) {
    for e in events {
        if let BattleEvent::Damage {
            attacker_id,
            skill_name,
            damage,
            ..
        } = e
        {
            if *damage <= 0 {
                continue; // 回复型事件（负伤害）不入攻击账
            }
            let Some(&att) = id_side.get(attacker_id.as_str()) else {
                continue;
            };
            agg.damage[att] += *damage as i64;
            *agg.skill_damage[att].entry(skill_name.clone()).or_default() += *damage as i64;
        }
    }
}

/// 全池两两对位结算（并行按阵容对区间分片；种子与线程布局无关）。
pub fn run_matchup(
    pool: &[SourcedSide],
    data: &GameData,
    cfg: &MatchupConfig,
    inputs: &MatchupInputs,
) -> (MatchupReport, Vec<DuelRow>) {
    let slots = pool.first().map(|t| t.side.pets.len()).unwrap_or(0);
    assert!(slots > 0, "池队为空");
    let pair_count = pool.len() * (pool.len() - 1) / 2;
    let per_pair = slots * slots;
    assert!(
        pair_count * per_pair <= MAX_DUELS,
        "单挑总数 {} 超保护上限（缩池或分批）",
        pair_count * per_pair
    );

    let threads = cfg.threads.max(1);
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for t in 0..threads {
        let from = pair_count * t / threads;
        let to = pair_count * (t + 1) / threads;
        if from < to {
            ranges.push((from, to));
        }
    }

    struct ShardOut {
        rows: Vec<DuelRow>,
        errors: usize,
        timeouts: usize,
    }

    let partials: Vec<ShardOut> = std::thread::scope(|scope| {
        let handles: Vec<_> = ranges
            .into_iter()
            .map(|(from, to)| {
                let pool = &pool;
                let data = &data;
                scope.spawn(move || {
                    let mut rows: Vec<DuelRow> = Vec::with_capacity((to - from) * per_pair);
                    let (mut errors, mut timeouts) = (0usize, 0usize);
                    for pair_index in from..to {
                        // 有序枚举 (i<j) 的下三角展开：pair_index → (i, j)
                        let (i, j) = nth_pair(pair_index, pool.len());
                        for a in 0..slots {
                            for b in 0..slots {
                                let side0 = duel_side(&pool[i], a);
                                let side1 = duel_side(&pool[j], b);
                                let pet0 = &side0.side.pets[0];
                                let pet1 = &side1.side.pets[0];
                                let mirror = pet0.name == pet1.name;
                                let seed =
                                    game_seed(cfg.seed, (pair_index * per_pair + a * slots + b) as u64);
                                let mut rng =
                                    battle_ai::rng::SimpleRng::from_seed(seed);
                                let mut rec = TurnRecorder::new();
                                let mut agent0 = SelfPlayAgent::rule(default_type_resolver);
                                let mut agent1 = SelfPlayAgent::rule(default_type_resolver);
                                let outcome = run_game_guarded(
                                    pair_index,
                                    &side0,
                                    &side1,
                                    &data.global_skill_pool,
                                    &mut rng,
                                    &mut rec,
                                    &mut agent0,
                                    &mut agent1,
                                    None,
                                );

                                let (winner, end_reason) = if outcome.error_message.is_some() {
                                    errors += 1;
                                    (-2, "engine_error".to_string())
                                } else if outcome.end_reason == "max_turns" {
                                    timeouts += 1;
                                    (-1, outcome.end_reason.clone())
                                } else {
                                    (outcome.winner_idx as i32, outcome.end_reason.clone())
                                };

                                // 侧归属表：事件 pet_id = "{name}_{槽位}"（stress id_map 同口径）；
                                // 同名精灵（双侧 "_0" 撞 id）跳过聚合（空缺优于错账）
                                let mut agg = DuelAgg::new();
                                if !mirror {
                                    let mut id_side: HashMap<String, usize> = HashMap::new();
                                    id_side.insert(format!("{}_0", pet0.name), 0);
                                    id_side.insert(format!("{}_0", pet1.name), 1);
                                    accumulate(&outcome.events, &id_side, &mut agg);
                                }

                                rows.push(DuelRow {
                                    pair_index,
                                    i,
                                    j,
                                    label_i: pool[i].label.clone().unwrap_or_default(),
                                    label_j: pool[j].label.clone().unwrap_or_default(),
                                    a,
                                    b,
                                    pet_a: pet0.name.clone(),
                                    pet_b: pet1.name.clone(),
                                    trait_a: pet0.trait_name.clone().unwrap_or_default(),
                                    trait_b: pet1.trait_name.clone().unwrap_or_default(),
                                    winner,
                                    end_reason,
                                    turns: outcome.total_turns,
                                    damage_a: agg.damage[0],
                                    damage_b: agg.damage[1],
                                    top_skill_a: agg.top_skill(0),
                                    top_skill_b: agg.top_skill(1),
                                    mirror_ambiguous: mirror,
                                });
                            }
                        }
                    }
                    ShardOut { rows, errors, timeouts }
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().expect("对位结算分片线程 panic"))
            .collect()
    });

    // 行按 pair_index 稳定归并（分片内已有序）
    let errors: usize = partials.iter().map(|p| p.errors).sum();
    let timeouts: usize = partials.iter().map(|p| p.timeouts).sum();
    let mut all_rows: Vec<DuelRow> = Vec::with_capacity(pair_count * per_pair);
    for mut p in partials {
        all_rows.append(&mut p.rows);
    }
    all_rows.sort_by_key(|r| (r.pair_index, r.a, r.b));

    // 阵容对聚合
    let mut team_pairs: Vec<TeamPairSummary> = Vec::with_capacity(pair_count);
    let mut cursor = 0usize;
    for pair_index in 0..pair_count {
        let (i, j) = nth_pair(pair_index, pool.len());
        let end = cursor + per_pair;
        let slice = &all_rows[cursor..end];
        cursor = end;
        let wins_i = slice.iter().filter(|r| r.winner == 0).count();
        let wins_j = slice.iter().filter(|r| r.winner == 1).count();
        let pair_timeouts = slice.iter().filter(|r| r.winner == -1).count();
        // i 方最佳/最差：胜局按伤害差降序取最优；败局按伤害差升序取最差
        let mut scored: Vec<(&DuelRow, i64)> = slice
            .iter()
            .filter(|r| r.winner == 0 || r.winner == 1)
            .map(|r| (r, r.damage_a - r.damage_b))
            .collect();
        scored.sort_by(|x, y| y.1.cmp(&x.1).then(x.0.a.cmp(&y.0.a)).then(x.0.b.cmp(&y.0.b)));
        let best_for_i = scored.first().map(|(r, _)| digest_of(r));
        let worst_for_i = scored.last().map(|(r, _)| digest_of(r));
        team_pairs.push(TeamPairSummary {
            i,
            j,
            label_i: pool[i].label.clone().unwrap_or_default(),
            label_j: pool[j].label.clone().unwrap_or_default(),
            wins_i,
            wins_j,
            timeouts: pair_timeouts,
            margin: wins_i as i64 - wins_j as i64,
            best_for_i,
            worst_for_i,
        });
    }

    // 近似标记（复用 stress 纪律；镜像歧义按 form_uid 重复标记）
    let mut approximation_flags = Vec::new();
    crate::sampler::collect_approximation_flags(pool.iter(), &mut approximation_flags);
    if all_rows.iter().any(|r| r.mirror_ambiguous) {
        approximation_flags.push("mirror_names".into());
    }
    approximation_flags.sort();
    approximation_flags.dedup();
    let training_tier = if approximation_flags.is_empty() {
        "gold"
    } else {
        "silver"
    };

    let duels_total = all_rows.len();
    let report = MatchupReport {
        version: 1,
        meta: MatchupMeta {
            engine_rev: crate::manifest::git_rev(),
            db_hash: hash_file(&inputs.db_path).unwrap_or_else(|_| "unreadable".into()),
            pool_hash: hash_file(&inputs.pool_path).unwrap_or_else(|_| "unreadable".into()),
            pool_size: pool.len(),
            pets_per_team: slots,
            seed: cfg.seed,
            threads,
            agent: "rule".into(),
            approximation_flags,
            training_tier: training_tier.into(),
        },
        summary: MatchupSummary {
            team_pair_count: pair_count,
            duels_total,
            duels_ok: duels_total - errors - timeouts,
            engine_errors: errors,
            timeouts,
        },
        team_pairs,
    };
    (report, all_rows)
}

/// 单挑行 → 人审摘要。
fn digest_of(r: &DuelRow) -> DuelDigest {
    DuelDigest {
        a: r.a,
        b: r.b,
        pet_a: r.pet_a.clone(),
        pet_b: r.pet_b.clone(),
        trait_a: r.trait_a.clone(),
        trait_b: r.trait_b.clone(),
        winner: r.winner,
        turns: r.turns,
        damage_a: r.damage_a,
        damage_b: r.damage_b,
        top_skill_a: r.top_skill_a.clone(),
        top_skill_b: r.top_skill_b.clone(),
    }
}

/// 有序对 (i<j) 的第 n 个：下三角行优先展开。
fn nth_pair(mut n: usize, len: usize) -> (usize, usize) {
    let mut i = 0usize;
    while i < len {
        let row = len - i - 1;
        if n < row {
            return (i, i + 1 + n);
        }
        n -= row;
        i += 1;
    }
    (len - 2, len - 1) // 不可达（n < pair_count 保护）；防御性返回
}

/// CSV 表头（`matchup_pairs.csv`）。
pub const DUEL_CSV_HEADER: &str = "pair_index,i,j,label_i,label_j,a,b,pet_a,pet_b,trait_a,trait_b,winner,end_reason,turns,damage_a,damage_b,top_skill_a,top_skill_b,mirror_ambiguous";

/// 单挑行 → CSV 行（无内嵌逗号字段风险：名称含逗号时按 CSV 转义）。
pub fn duel_row_csv(r: &DuelRow) -> String {
    fn esc(s: &str) -> String {
        if s.contains(',') || s.contains('"') {
            format!("\"{}\"", s.replace('"', "\"\""))
        } else {
            s.to_string()
        }
    }
    format!(
        "{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{},{}",
        r.pair_index,
        r.i,
        r.j,
        esc(&r.label_i),
        esc(&r.label_j),
        r.a,
        r.b,
        esc(&r.pet_a),
        esc(&r.pet_b),
        esc(&r.trait_a),
        esc(&r.trait_b),
        r.winner,
        r.end_reason,
        r.turns,
        r.damage_a,
        r.damage_b,
        esc(&r.top_skill_a),
        esc(&r.top_skill_b),
        r.mirror_ambiguous,
    )
}
