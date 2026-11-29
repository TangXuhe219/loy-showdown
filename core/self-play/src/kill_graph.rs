//! 杀伤图规划器（ADR-068 P2 段二 · 胜路求解器段二 MVP）。
//!
//! 对每个阵容对：以**单挑原始数据**（胜方 / 回合 / 双方伤害）为转移原语，
//! 在宏模拟层做**顺序规划**——关键变量是 **HP 结转**（上一场赢了但残血的精灵
//! 下一场以残血参战），这正是「静态单挑净胜差」朴素基线（方向一致率 64.7%）
//! 看不到的变量。
//!
//! - **转移模型**：TTK（击杀所需回合）= 对方剩余血比 ÷ 我方每回合剥血比；
//!   每回合剥血比 = 单挑总伤 ÷ 单挑回合 ÷ 对方最大 HP。胜负 = TTK 小者胜，
//!   胜方按败方速率掉血进入下一场。
//! - **搜索**：交替最优响应（敌方固定序 → 我方 720 枚举取最优 → 敌方 720 枚举
//!   取最优 → 我方再取最优）近似双方博弈均衡；预测胜方 = 终局配对下模拟结果。
//! - **近似债（L1-019 显式登记）**：①宏模拟忽略能量 / 技能循环 / 状态时序
//!   （单挑原始数据已含其平均效应）；②敌人策略建模为「顺序可枚举」而非
//!   规则 AI 全真策略；③互灭钳制为胜方残 5% 血。收敛路径 = T2′ 专项批用
//!   6v6 全真模拟对账校准。
//! - **确定性**：单挑原语种子与 matchup v2 完全同构（pair_index*36+a*6+b）
//!   ⇒ 规划输入与已发布矩阵逐字节一致。

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use boundary_common::snapshot::SnapSide;

use battle_core::models::battle_skill_spec::BattleSkillSpec;
use crate::runner::{default_type_resolver, game_seed, run_game_guarded, SelfPlayAgent};
use crate::sampler::SourcedSide;

pub struct KillGraphConfig {
    pub seed: u32,
    pub threads: usize,
    /// 宏模拟防无限循环的回合上限。
    pub sim_turn_cap: i32,
}

/// 单挑转移原语（来自引擎全真 1v1，与矩阵 v2 同种子同结果）。
#[derive(Debug, Clone, Copy)]
struct DuelPrim {
    /// 0 / 1 / -1（超时）。
    winner: i32,
    turns: i32,
    /// 我方 / 敌方总伤（绝对 HP 点）。
    dmg: [f64; 2],
    /// 双方最大 HP（绝对点）。
    max_hp: [f64; 2],
}

impl DuelPrim {
    /// 每回合剥对方血比（占对方最大 HP 比例）。超时局速率按实际伤害计。
    fn rate(&self, side: usize) -> f64 {
        if self.turns <= 0 {
            return 0.0;
        }
        let opp = 1 - side;
        self.dmg[side] / self.turns as f64 / self.max_hp[opp].max(1.0)
    }
}

/// 宏模拟单步结果。
struct StepOutcome {
    /// 败方侧（0=我方当前精灵败，1=敌方当前精灵败）；-1=超时平局。
    loser: i32,
    turns: i32,
    /// 胜方剩余血比（双方都可能掉血）。
    survivor_frac: f64,
}

/// 一步宏对决：我方当前精灵（血比 my_frac）vs 敌方当前精灵（血比 en_frac）。
fn macro_duel(prim: &DuelPrim, my_frac: f64, en_frac: f64, turn_cap: i32) -> StepOutcome {
    let my_rate = prim.rate(0); // 我每回合剥敌血比
    let en_rate = prim.rate(1); // 敌每回合剥我血比
    if my_rate <= 1e-9 && en_rate <= 1e-9 {
        return StepOutcome { loser: -1, turns: turn_cap, survivor_frac: my_frac.max(en_frac) };
    }
    let ttk_enemy = if my_rate > 1e-9 { en_frac / my_rate } else { f64::INFINITY };
    let ttk_me = if en_rate > 1e-9 { my_frac / en_rate } else { f64::INFINITY };
    let (loser, ttk) = if ttk_enemy < ttk_me {
        (1, ttk_enemy)
    } else {
        (0, ttk_me)
    };
    if !ttk.is_finite() || ttk.ceil() as i32 >= turn_cap {
        return StepOutcome { loser: -1, turns: turn_cap, survivor_frac: my_frac.min(en_frac) };
    }
    let turns = (ttk.ceil() as i32).max(1);
    // 胜方在 TTK 内挨败方速率的打（近似：败方全程输出）
    let frac_lost = if loser == 1 { en_rate * ttk } else { my_rate * ttk };
    let survivor_frac = (1.0 - frac_lost).max(0.05);
    StepOutcome { loser, turns, survivor_frac }
}

/// 宏模拟整场 6v6：我方按 order 出场（各自携带血比），敌方按 en_order 出场。
fn macro_sim(prims: &[DuelPrim; 36], slots: usize, my_order: &[usize], en_order: &[usize], turn_cap: i32) -> (i32, i32, [f64; 6]) {
    let mut my_frac = [1.0f64; 6];
    let mut en_frac = [1.0f64; 6];
    let (mut mi, mut ei) = (0usize, 0usize);
    let mut total_turns = 0i32;
    while mi < slots && ei < slots {
        let a = my_order[mi];
        let b = en_order[ei];
        let prim = &prims[a * slots + b];
        let out = macro_duel(prim, my_frac[a], en_frac[b], turn_cap);
        total_turns += out.turns;
        match out.loser {
            0 => {
                my_frac[a] = 0.0;
                mi += 1;
                // 敌方胜者带伤存活
                en_frac[b] = out.survivor_frac;
            }
            1 => {
                en_frac[b] = 0.0;
                ei += 1;
                my_frac[a] = out.survivor_frac;
            }
            _ => {
                // 超时平局：双方存活，强推双进一步防死循环
                en_frac[b] = (en_frac[b] * 0.5).max(0.05);
                my_frac[a] = (my_frac[a] * 0.5).max(0.05);
                if my_frac[a] <= 0.06 && en_frac[b] <= 0.06 {
                    // 双方都磨到钳制下限：判先耗尽者败（我方视作败，保守）
                    return (1, total_turns, my_frac);
                }
            }
        }
        if total_turns > turn_cap * 36 {
            return (1, total_turns, my_frac);
        }
    }
    let winner = if ei >= slots && mi >= slots { 1 } else if ei >= slots { 0 } else { 1 };
    (winner, total_turns, my_frac)
}

/// 评估某出场序的得分（先看胜负，再看剩余总血比，最后看回合数省优先）。
fn order_score(winner: i32, turns: i32, my_frac: &[f64; 6], slots: usize) -> (i32, i64, i32) {
    let hp_rem: i64 = (my_frac[..slots].iter().sum::<f64>() * 1000.0).round() as i64;
    let win = if winner == 0 { 1 } else { 0 };
    (win, hp_rem, -turns)
}

/// 交替最优响应：给对方固定序，枚举本方全部排列取最优。
fn best_response(prims: &[DuelPrim; 36], slots: usize, opp_order: &[usize], mine: bool, turn_cap: i32) -> (Vec<usize>, (i32, i64, i32)) {
    let mut perm: Vec<usize> = (0..slots).collect();
    let mut best: Option<(Vec<usize>, (i32, i64, i32))> = None;
    // Heap 算法太重，slots ≤ 6 直接 next_permutation 语义（720 次）
    perm.sort_unstable();
    loop {
        let (winner, turns, frac) = if mine {
            macro_sim(prims, slots, &perm, opp_order, turn_cap)
        } else {
            let (w, t, f) = macro_sim(prims, slots, opp_order, &perm, turn_cap);
            // 敌方视角：winner 翻转、剩余血比取敌侧——简化：只翻 winner
            (1 - w, t, f)
        };
        let score = if mine {
            order_score(winner, turns, &frac, slots)
        } else {
            // 敌方最优 = 让我方输 + 我方剩余血比最少
            let hp_rem: i64 = (frac[..slots].iter().sum::<f64>() * 1000.0).round() as i64;
            (1 - (winner == 0) as i32, -hp_rem, -turns)
        };
        if best.as_ref().map(|b| score > b.1).unwrap_or(true) {
            best = Some((perm.clone(), score));
        }
        // 下一排列（字典序）
        if !next_permutation(&mut perm) {
            break;
        }
    }
    best.unwrap()
}

fn next_permutation(v: &mut [usize]) -> bool {
    if v.len() < 2 {
        return false;
    }
    let mut i = v.len() - 1;
    while i > 0 && v[i - 1] >= v[i] {
        i -= 1;
    }
    if i == 0 {
        return false;
    }
    let mut j = v.len() - 1;
    while v[j] <= v[i - 1] {
        j -= 1;
    }
    v.swap(i - 1, j);
    v[i..].reverse();
    true
}

/// 剧本（单阵容对）。
#[derive(Debug, Serialize)]
pub struct Playbook {
    pub i: usize,
    pub j: usize,
    pub label_i: String,
    pub label_j: String,
    /// 预测胜方（0=阵容 i / 1=阵容 j）。
    pub predicted_winner: i32,
    /// 预测总回合（宏模拟口径，近似值）。
    pub est_turns: i32,
    /// 我方最优出场序（槽位索引）。
    pub my_order: Vec<usize>,
    /// 敌方最优出场序（槽位索引）。
    pub en_order: Vec<usize>,
    /// 我方是否保持先手优势（= 我方存在全排列压制，敌不可反制）。
    pub i_dominant: bool,
    /// 最优链（模拟终局时双方出场序列下的逐场结果）。
    pub chain: Vec<ChainStep>,
    /// 36 场单挑原语（行 = 我方槽 a，列 = 敌方槽 b；归因实验用）。
    pub duels: Vec<SerialPrim>,
}

/// 单挑原语序列化形态（Python 归因实验消费）。
#[derive(Debug, Serialize)]
pub struct SerialPrim {
    pub a: usize,
    pub b: usize,
    pub winner: i32,
    pub turns: i32,
    pub dmg: [f64; 2],
    pub max_hp: [f64; 2],
}

#[derive(Debug, Serialize)]
pub struct ChainStep {
    pub pet_i: String,
    pub pet_j: String,
    pub winner_side: i32,
    pub turns: i32,
    pub i_frac_after: f64,
}

/// 规划报告。
#[derive(Debug, Serialize)]
pub struct KillGraphReport {
    pub version: u32,
    pub meta: KillGraphMeta,
    pub summary: KillGraphSummary,
    pub playbooks: Vec<Playbook>,
}

#[derive(Debug, Serialize)]
pub struct KillGraphMeta {
    pub engine_rev: String,
    pub seed: u32,
    pub threads: usize,
    pub pool_size: usize,
    pub pets_per_team: usize,
    pub sim_turn_cap: i32,
    pub approximation_flags: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct KillGraphSummary {
    pub pair_count: usize,
    pub predicted_i_wins: usize,
    pub predicted_j_wins: usize,
    pub i_dominant_count: usize,
}

/// 全池规划（并行按阵容对分片；单挑原语与矩阵 v2 同种子）。
pub fn run_kill_graph(
    pool: &[SourcedSide],
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    cfg: &KillGraphConfig,
) -> KillGraphReport {
    let slots = pool.first().map(|t| t.side.pets.len()).unwrap_or(0);
    assert!(slots > 0, "池队为空");
    let pair_count = pool.len() * (pool.len() - 1) / 2;

    let threads = cfg.threads.max(1);
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for t in 0..threads {
        let from = pair_count * t / threads;
        let to = pair_count * (t + 1) / threads;
        if from < to {
            ranges.push((from, to));
        }
    }

    let all_playbooks: Vec<Playbook> = std::thread::scope(|scope| {
        let handles: Vec<_> = ranges
            .into_iter()
            .map(|(from, to)| {
                let pool = &pool;
                let cfg = &cfg;
                scope.spawn(move || {
                    let mut out = Vec::with_capacity(to - from);
                    for pair_index in from..to {
                        let (i, j) = nth_pair(pair_index, pool.len());
                        // 36 场单挑原语（与 matchup v2 同种子逐字节一致）
                        let mut prims: [DuelPrim; 36] = [DuelPrim {
                            winner: -1,
                            turns: 0,
                            dmg: [0.0; 2],
                            max_hp: [1.0; 2],
                        }; 36];
                        for a in 0..slots {
                            for b in 0..slots {
                                prims[a * slots + b] = run_duel(pool, global_skill_pool, i, j, a, b, pair_index, slots, cfg.seed);
                            }
                        }
                        out.push(plan_pair(pool, &prims, i, j, slots, cfg));
                    }
                    out
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().expect("杀伤图分片线程 panic"))
            .flatten()
            .collect()
    });

    let predicted_i_wins = all_playbooks.iter().filter(|p| p.predicted_winner == 0).count();
    let predicted_j_wins = all_playbooks.iter().filter(|p| p.predicted_winner == 1).count();
    let i_dominant_count = all_playbooks.iter().filter(|p| p.i_dominant).count();

    KillGraphReport {
        version: 1,
        meta: KillGraphMeta {
            engine_rev: crate::manifest::git_rev(),
            seed: cfg.seed,
            threads,
            pool_size: pool.len(),
            pets_per_team: slots,
            sim_turn_cap: cfg.sim_turn_cap,
            approximation_flags: vec![
                "macro_sim_no_energy_status_dynamics".into(),
                "enemy_policy_order_enumerable".into(),
                "mutual_ko_clamped_5pct".into(),
            ],
        },
        summary: KillGraphSummary {
            pair_count,
            predicted_i_wins,
            predicted_j_wins,
            i_dominant_count,
        },
        playbooks: all_playbooks,
    }
}

/// 跑一场单挑原语（与 matchup v2 完全同种子）。
#[allow(clippy::too_many_arguments)]
fn run_duel(
    pool: &[SourcedSide],
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    i: usize,
    j: usize,
    a: usize,
    b: usize,
    pair_index: usize,
    slots: usize,
    seed: u32,
) -> DuelPrim {
    let side0 = duel_side(&pool[i], a);
    let side1 = duel_side(&pool[j], b);
    let pet0 = &side0.side.pets[0];
    let pet1 = &side1.side.pets[0];
    let duel_idx = (pair_index * slots + a) * slots + b;
    let s = game_seed(seed, duel_idx as u64);
    let mut rng = battle_ai::rng::SimpleRng::from_seed(s);
    let mut rec = crate::recorder::TurnRecorder::new();
    let mut agent0 = SelfPlayAgent::rule(default_type_resolver);
    let mut agent1 = SelfPlayAgent::rule(default_type_resolver);
    let outcome = run_game_guarded(
        pair_index,
        &side0,
        &side1,
        global_skill_pool,
        &mut rng,
        &mut rec,
        &mut agent0,
        &mut agent1,
        None,
    );
    // 侧归属：事件 pet_id = "{name}_0"（stress id_map 口径）；同名局伤害计 0（不计入速率）
    let (mut d0, mut d1) = (0.0f64, 0.0f64);
    if pet0.name != pet1.name {
        let id0 = format!("{}_0", pet0.name);
        let id1 = format!("{}_0", pet1.name);
        for e in &outcome.events {
            if let battle_core::models::battle_event::BattleEvent::Damage {
                attacker_id,
                damage,
                ..
            } = e
            {
                if *damage <= 0 {
                    continue;
                }
                if attacker_id == &id0 {
                    d0 += *damage as f64;
                } else if attacker_id == &id1 {
                    d1 += *damage as f64;
                }
            }
        }
    }
    let winner = if outcome.error_message.is_some() || outcome.end_reason == "max_turns" {
        -1
    } else {
        outcome.winner_idx as i32
    };
    DuelPrim {
        winner,
        turns: outcome.total_turns.max(1),
        dmg: [d0, d1],
        max_hp: [pet0.hp.max(1) as f64, pet1.hp.max(1) as f64],
    }
}

/// 单对规划：交替最优响应 ×2，输出剧本。
fn plan_pair(
    pool: &[SourcedSide],
    prims: &[DuelPrim; 36],
    i: usize,
    j: usize,
    slots: usize,
    cfg: &KillGraphConfig,
) -> Playbook {
    let en_slot_order: Vec<usize> = (0..slots).collect();
    // R1: 敌方槽序 → 我方最优
    let (my_best, _) = best_response(prims, slots, &en_slot_order, true, cfg.sim_turn_cap);
    // R2: 我方最优固定 → 敌方最优
    let (en_best, _) = best_response(prims, slots, &my_best, false, cfg.sim_turn_cap);
    // R3: 敌方最优固定 → 我方再最优（均衡近似收敛）
    let (my_final, _) = best_response(prims, slots, &en_best, true, cfg.sim_turn_cap);
    let (winner, turns, my_frac) = macro_sim(prims, slots, &my_final, &en_best, cfg.sim_turn_cap);

    // 链重放（记录每场宏对决）
    let mut chain = Vec::new();
    {
        let mut my_frac_s = [1.0f64; 6];
        let mut en_frac_s = [1.0f64; 6];
        let (mut mi, mut ei) = (0usize, 0usize);
        while mi < slots && ei < slots {
            let a = my_final[mi];
            let b = en_best[ei];
            let prim = &prims[a * slots + b];
            let out = macro_duel(prim, my_frac_s[a], en_frac_s[b], cfg.sim_turn_cap);
            chain.push(ChainStep {
                pet_i: pool[i].side.pets[a].name.clone(),
                pet_j: pool[j].side.pets[b].name.clone(),
                winner_side: 1 - out.loser,
                turns: out.turns,
                i_frac_after: my_frac_s[a],
            });
            match out.loser {
                0 => {
                    my_frac_s[a] = 0.0;
                    mi += 1;
                    en_frac_s[b] = out.survivor_frac;
                }
                1 => {
                    en_frac_s[b] = 0.0;
                    ei += 1;
                    my_frac_s[a] = out.survivor_frac;
                }
                _ => break,
            }
        }
    }

    // 先手优势判定：敌方任一排列都无法击败我方最优序（720 全扫）
    let mut i_dominant = winner == 0;
    if i_dominant {
        let mut perm: Vec<usize> = (0..slots).collect();
        loop {
            let (w, _, _) = macro_sim(prims, slots, &my_final, &perm, cfg.sim_turn_cap);
            if w != 0 {
                i_dominant = false;
                break;
            }
            if !next_permutation(&mut perm) {
                break;
            }
        }
    }

    Playbook {
        i,
        j,
        label_i: pool[i].label.clone().unwrap_or_default(),
        label_j: pool[j].label.clone().unwrap_or_default(),
        predicted_winner: winner,
        est_turns: turns,
        my_order: my_final,
        en_order: en_best,
        i_dominant,
        chain,
        duels: prims
            .iter()
            .enumerate()
            .map(|(k, p)| SerialPrim {
                a: k / slots,
                b: k % slots,
                winner: p.winner,
                turns: p.turns,
                dmg: p.dmg,
                max_hp: p.max_hp,
            })
            .collect(),
    }
}

/// 1 只精灵的参战侧（与 matchup.rs duel_side 同构）。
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
    (len - 2, len - 1)
}

/// 剧本先验消融对弈（ADR-068 β④ · P2 +5pp 闸正式判定）。
///
/// 对每个阵容对的剧本序（best_order）：同种子跑两局 mcts(100ms) 对弈——
/// 局 A 我方挂**动态剧本先验**（每回合按序推导推荐出场槽 → 根层虚拟访问），
/// 局 B 不挂（对照）；其余（双方 agent/种子/预算）完全一致。
/// Δ = winrate(A) − winrate(B)，配对设计消除对手方差。
pub struct AblationConfig {
    pub seed: u32,
    pub threads: usize,
    pub seeds_per_pair: usize,
    pub prior_visits: u32,
    pub mcts_ms: u64,
    /// v2：先验仅在阵亡强制换人后挂（正确剧本语义）。
    pub prior_on_forced_switch_only: bool,
}

#[derive(Debug, Serialize)]
pub struct AblationReport {
    pub version: u32,
    pub meta: AblationMeta,
    pub summary: AblationSummary,
}

#[derive(Debug, Serialize)]
pub struct AblationMeta {
    pub engine_rev: String,
    pub seed: u32,
    pub threads: usize,
    pub seeds_per_pair: usize,
    pub prior_visits: u32,
    pub mcts_ms: u32,
    pub pair_count: usize,
    pub agent: String,
}

#[derive(Debug, Serialize)]
pub struct AblationSummary {
    pub pairs: usize,
    pub games_total: usize,
    /// 带先验我方总胜局 / 总局数（对池平均）。
    pub win_rate_with_prior: f64,
    pub win_rate_baseline: f64,
    pub mean_delta: f64,
    pub pairs_delta_gt_5pp: usize,
    pub pairs_delta_lt_0: usize,
}

/// 报告 JSON 的最小反序列化面（kill_graph 引擎规划产物）。
#[derive(Debug, Clone, Deserialize)]
pub struct EnginePlanInput {
    pub playbooks: Vec<EnginePlanInputPlaybook>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct EnginePlanInputPlaybook {
    pub i: usize,
    pub j: usize,
    pub best_order: Vec<usize>,
}

pub fn run_kg_ablation(
    pool: &[SourcedSide],
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    plan_input: &EnginePlanInput,
    cfg: &AblationConfig,
) -> AblationReport {
    let playbooks: Vec<EnginePlanInputPlaybook> = plan_input
        .playbooks
        .iter()
        .filter(|pb| pb.i < pool.len() && pb.j < pool.len() && pb.best_order.len() <= pool.first().map(|t| t.side.pets.len()).unwrap_or(0))
        .cloned()
        .collect();
    let skipped = plan_input.playbooks.len() - playbooks.len();
    if skipped > 0 {
        eprintln!("[kgablation] 过滤越界剧本 {} 条（报告池与当前池大小不一致）", skipped);
    }
    let n = playbooks.len();
    if n == 0 {
        panic!("过滤后无可消融剧本");
    }
    let threads = cfg.threads.max(1);
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for t in 0..threads {
        let from = n * t / threads;
        let to = n * (t + 1) / threads;
        if from < to {
            ranges.push((from, to));
        }
    }

    struct ShardAgg {
        wins_a: usize,
        wins_b: usize,
        games: usize,
        pair_deltas: Vec<(usize, usize, f64, f64)>, // (i, j, wa, wb) 比例
    }

    let shards: Vec<ShardAgg> = std::thread::scope(|scope| {
        let handles: Vec<_> = ranges
            .into_iter()
            .map(|(from, to)| {
                let pool = &pool;
                let playbooks = &playbooks;
                let cfg = &cfg;
                scope.spawn(move || {
                    let mut wins_a = 0usize;
                    let mut wins_b = 0usize;
                    let mut games = 0usize;
                    let mut pair_deltas = Vec::with_capacity(to - from);
                    for pb in &playbooks[from..to] {
                        let (i, j, order) = (pb.i, pb.j, &pb.best_order);
                        let team0 = &pool[i];
                        let team1 = &pool[j];
                        let mut wa = 0usize;
                        let mut wb = 0usize;
                        let seeds = cfg.seeds_per_pair.max(1);
                        for k in 0..seeds {
                            let base_seed = game_seed(cfg.seed ^ 0xAB1E, (pb_i_id(i, j) * 1000 + k) as u64);
                            for with_prior in [true, false] {
                                let mut rng = battle_ai::rng::SimpleRng::from_seed(base_seed);
                                let fseed = Some((base_seed as u64) | 1);
                                let mut a0 = SelfPlayAgent::mcts(
                                    default_type_resolver,
                                    cfg.mcts_ms,
                                    20,
                                    None,
                                    battle_ai::mcts_agent::ValueMode::LeafOnly,
                                    fseed,
                                );
                                let mut a1 = SelfPlayAgent::mcts(
                                    default_type_resolver,
                                    cfg.mcts_ms,
                                    20,
                                    None,
                                    battle_ai::mcts_agent::ValueMode::LeafOnly,
                                    fseed.map(|s| s ^ 0x55),
                                );
                                let opts = ScriptedOpts {
                                    lead0: None,
                                    switch_order0: None,
                                    prior_order0: if with_prior { Some(order) } else { None },
                                    prior_visits: cfg.prior_visits,
                                    prior_on_forced_switch_only: cfg.prior_on_forced_switch_only,
                                };
                                // 消融主循环：opts.prior_order0 驱动每回合先验挂载（runner 内）
                                let outcome = run_game_guarded_opts(
                                    pb_i_id(i, j) * 1000 + k,
                                    team0,
                                    team1,
                                    global_skill_pool,
                                    &mut rng,
                                    &mut crate::recorder::TurnRecorder::new(),
                                    &mut a0,
                                    &mut a1,
                                    None,
                                    &opts,
                                );
                                if outcome.error_message.is_none() {
                                    let win = outcome.winner_idx == 0;
                                    games += 1;
                                    if with_prior {
                                        wa += win as usize;
                                        wins_a += win as usize;
                                    } else {
                                        wb += win as usize;
                                        wins_b += win as usize;
                                    }
                                }
                            }
                        }
                        pair_deltas.push((i, j, wa as f64 / seeds as f64, wb as f64 / seeds as f64));
                    }
                    ShardAgg { wins_a, wins_b, games, pair_deltas }
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().expect("消融分片线程 panic"))
            .collect()
    });

    let games: usize = shards.iter().map(|s| s.games).sum();
    let wins_a: usize = shards.iter().map(|s| s.wins_a).sum();
    let wins_b: usize = shards.iter().map(|s| s.wins_b).sum();
    let all_deltas: Vec<(usize, usize, f64, f64)> =
        shards.into_iter().flat_map(|s| s.pair_deltas).collect();
    let mean_delta = if all_deltas.is_empty() {
        0.0
    } else {
        all_deltas.iter().map(|(_, _, a, b)| a - b).sum::<f64>() / all_deltas.len() as f64
    };
    let pairs_delta_gt_5pp = all_deltas.iter().filter(|(_, _, a, b)| a - b > 0.05).count();
    let pairs_delta_lt_0 = all_deltas.iter().filter(|(_, _, a, b)| a - b < -1e-9).count();

    AblationReport {
        version: 1,
        meta: AblationMeta {
            engine_rev: crate::manifest::git_rev(),
            seed: cfg.seed,
            threads,
            seeds_per_pair: cfg.seeds_per_pair.max(1),
            prior_visits: cfg.prior_visits,
            mcts_ms: u32::try_from(cfg.mcts_ms).unwrap_or(u32::MAX),
            pair_count: n,
            agent: "mcts(100ms,种子态) 双方；局A我方挂动态剧本先验".into(),
        },
        summary: AblationSummary {
            pairs: n,
            games_total: games,
            win_rate_with_prior: if games > 0 { wins_a as f64 / (games / 2) as f64 } else { 0.0 },
            win_rate_baseline: if games > 0 { wins_b as f64 / (games / 2) as f64 } else { 0.0 },
            mean_delta,
            pairs_delta_gt_5pp,
            pairs_delta_lt_0,
        },
    }
}

/// (i,j) → 稳定整数 id（种子/局号用）。
fn pb_i_id(i: usize, j: usize) -> usize {
    i * 4096 + j
}

// ───────────────────────────────────────────────────────────────
// β③ 产品底座：运行时剧本建议（任意双阵容现场规划）
// ───────────────────────────────────────────────────────────────

/// 剧本建议（军师「敌方首发 X → 建议首发槽 N」的消费形态）。
#[derive(Debug, Serialize)]
pub struct LeadSuggestion {
    /// 建议出场序（[0] = 首发，其余 = 阵亡换人序，槽位索引）。
    pub best_order: Vec<usize>,
    /// 建议首发槽位（便捷字段 = best_order[0]）。
    pub lead_slot: usize,
    /// 建议序评估胜率（eval_seeds 配对种子样本外）。
    pub best_win_rate: f64,
    /// 槽序基线胜率（同种子）。
    pub slot_win_rate: f64,
    /// 剧本净贡献（Δ；>0 = 有建议价值）。
    pub delta: f64,
    /// 扫描局回合数（对局时长感）。
    pub sweep_turns: i32,
    /// 规划耗时（毫秒；产品可行性指标）。
    pub elapsed_ms: u64,
}

/// 运行时剧本建议：任意双阵容现场贪心规划（引擎接地，敌方规则策略）。
///
/// 典型耗时：~200 局 6v6 引擎局（贪心 3 种子 + 邻域精修 + eval_seeds×2 评估），
/// 单线程数秒级——军师赛前一次性调用可接受。
pub fn suggest_lead(
    team0: &SourcedSide,
    team1: &SourcedSide,
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    cfg: &EnginePlanConfig,
) -> LeadSuggestion {
    let t0 = web_time::Instant::now();
    let pool = [team0.clone(), team1.clone()];
    let pb = plan_pair_engine(&pool, global_skill_pool, 0, 1, 0, pool[0].side.pets.len(), cfg);
    LeadSuggestion {
        best_order: pb.best_order.clone(),
        lead_slot: pb.best_order[0],
        best_win_rate: pb.best_win_rate,
        slot_win_rate: pb.slot_win_rate,
        delta: pb.delta,
        sweep_turns: pb.sweep_turns,
        elapsed_ms: t0.elapsed().as_millis() as u64,
    }
}

// ───────────────────────────────────────────────────────────────
// v2 · 引擎接地规划（2026-09-26 宏模型负结果后的转向）
// ───────────────────────────────────────────────────────────────

use crate::runner::{run_game_guarded_opts, ScriptedOpts};

pub struct EnginePlanConfig {
    pub seed: u32,
    pub threads: usize,
    /// best/slot 对比评估的种子数（配对同种子）。
    pub eval_seeds: usize,
}

/// 引擎接地剧本（单阵容对）。
#[derive(Debug, Serialize)]
pub struct EnginePlaybook {
    pub i: usize,
    pub j: usize,
    pub label_i: String,
    pub label_j: String,
    /// 扫描胜出的出场序（perm[0] = 首发，其余 = 阵亡换人序）。
    pub best_order: Vec<usize>,
    /// 扫描局（seed A）的胜方与回合。
    pub sweep_winner: i32,
    pub sweep_turns: i32,
    /// 评估阶段（N 配对种子）：best / slot 的我方胜率与 Δ。
    pub best_win_rate: f64,
    pub slot_win_rate: f64,
    pub delta: f64,
}

#[derive(Debug, Serialize)]
pub struct EnginePlanReport {
    pub version: u32,
    pub meta: EnginePlanMeta,
    pub summary: EnginePlanSummary,
    pub playbooks: Vec<EnginePlaybook>,
}

#[derive(Debug, Serialize)]
pub struct EnginePlanMeta {
    pub engine_rev: String,
    pub seed: u32,
    pub threads: usize,
    pub pool_size: usize,
    pub pets_per_team: usize,
    pub eval_seeds: usize,
    /// 扫描口径：贪心构造 + 邻域精修的每候选配对种子数。
    pub sweep_k_seeds: usize,
    pub approximation_flags: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct EnginePlanSummary {
    pub pair_count: usize,
    /// Δ = best − slot 胜率（0~1）；正值 = 剧本有 prescription 价值。
    pub mean_delta: f64,
    pub best_better: usize,
    pub best_equal: usize,
    pub best_worse: usize,
}

/// 引擎接地规划：逐出场序真实引擎评估（敌方全程规则策略，我方技能规则决策、
/// 首发与阵亡换人按剧本序）。
pub fn run_kill_graph_engine(
    pool: &[SourcedSide],
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    cfg: &EnginePlanConfig,
) -> EnginePlanReport {
    let slots = pool.first().map(|t| t.side.pets.len()).unwrap_or(0);
    assert!(slots > 0, "池队为空");
    let pair_count = pool.len() * (pool.len() - 1) / 2;

    let threads = cfg.threads.max(1);
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for t in 0..threads {
        let from = pair_count * t / threads;
        let to = pair_count * (t + 1) / threads;
        if from < to {
            ranges.push((from, to));
        }
    }

    let all: Vec<EnginePlaybook> = std::thread::scope(|scope| {
        let handles: Vec<_> = ranges
            .into_iter()
            .map(|(from, to)| {
                let pool = &pool;
                let cfg = &cfg;
                scope.spawn(move || {
                    let mut out = Vec::with_capacity(to - from);
                    for pair_index in from..to {
                        let (i, j) = nth_pair(pair_index, pool.len());
                        out.push(plan_pair_engine(pool, global_skill_pool, i, j, pair_index, slots, cfg));
                    }
                    out
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().expect("引擎接地规划分片线程 panic"))
            .flatten()
            .collect()
    });
    let mut playbooks = all;
    playbooks.sort_by_key(|p| (p.i, p.j));

    let n = playbooks.len().max(1) as f64;
    let mean_delta = playbooks.iter().map(|p| p.delta).sum::<f64>() / n;
    let best_better = playbooks.iter().filter(|p| p.delta > 1e-9).count();
    let best_worse = playbooks.iter().filter(|p| p.delta < -1e-9).count();
    let best_equal = playbooks.len() - best_better - best_worse;

    EnginePlanReport {
        version: 1,
        meta: EnginePlanMeta {
            engine_rev: crate::manifest::git_rev(),
            seed: cfg.seed,
            threads,
            pool_size: pool.len(),
            pets_per_team: slots,
            eval_seeds: cfg.eval_seeds,
            sweep_k_seeds: 3,
            approximation_flags: vec![
                "sweep_greedy_not_full_perm".into(),
                "enemy_rule_policy_full".into(),
                "proactive_switch_unscripted".into(),
            ],
        },
        summary: EnginePlanSummary {
            pair_count: playbooks.len(),
            mean_delta,
            best_better,
            best_equal,
            best_worse,
        },
        playbooks,
    }
}

/// 单对引擎接地规划：贪心构造 + 邻域精修 → best/slot 配对种子评估。
///
/// 扫描口径（成本控制，720 全排列不可行）：逐位贪心构造（每候选用 K 个固定
/// 种子配对评估，K=3）+ 相邻交换精修至不再改进；最终 best vs slot 用 N 个
/// 配对种子评估（Δ = 剧本净贡献）。
fn plan_pair_engine(
    pool: &[SourcedSide],
    global_skill_pool: &HashMap<String, BattleSkillSpec>,
    i: usize,
    j: usize,
    pair_index: usize,
    slots: usize,
    cfg: &EnginePlanConfig,
) -> EnginePlaybook {
    let team0 = &pool[i];
    let team1 = &pool[j];

    // 单序评估：K 个固定种子（与序无关 ⇒ 跨序配对可比），返回我方胜场
    let eval_order = |order: &[usize], k: usize, salt: u32| -> (usize, i32, i32) {
        let mut wins = 0usize;
        let (mut first_winner, mut first_turns) = (0i32, 0i32);
        for s in 0..k {
            let seed = game_seed(
                cfg.seed ^ salt,
                pair_index as u64 * 4096 + s as u64,
            );
            let mut rng = battle_ai::rng::SimpleRng::from_seed(seed);
            let mut rec = crate::recorder::TurnRecorder::new();
            let mut a0 = SelfPlayAgent::rule(default_type_resolver);
            let mut a1 = SelfPlayAgent::rule(default_type_resolver);
            let opts = ScriptedOpts {
                lead0: Some(order[0]),
                switch_order0: Some(order),
                prior_order0: None,
                prior_visits: 0,
                prior_on_forced_switch_only: false,
            };
            let outcome = run_game_guarded_opts(
                pair_index * 4096 + s,
                team0,
                team1,
                global_skill_pool,
                &mut rng,
                &mut rec,
                &mut a0,
                &mut a1,
                None,
                &opts,
            );
            if s == 0 {
                first_winner = outcome.winner_idx as i32;
                first_turns = outcome.total_turns;
            }
            if outcome.error_message.is_none() && outcome.winner_idx == 0 {
                wins += 1;
            }
        }
        (wins, first_winner, first_turns)
    };

    // 贪心构造：逐位在剩余槽中选「补全序后胜场最多」者
    let k_scan = 3usize;
    let mut order: Vec<usize> = Vec::with_capacity(slots);
    let mut remaining: Vec<usize> = (0..slots).collect();
    while !remaining.is_empty() {
        let mut best_slot = remaining[0];
        let mut best_wins = usize::MIN;
        for &cand in &remaining {
            let mut trial: Vec<usize> = order.clone();
            trial.push(cand);
            trial.extend(remaining.iter().copied().filter(|&r| r != cand));
            let (w, _, _) = eval_order(&trial, k_scan, 0xE206);
            if w > best_wins {
                best_wins = w;
                best_slot = cand;
            }
        }
        order.push(best_slot);
        remaining.retain(|&r| r != best_slot);
    }

    // 邻域精修：相邻交换直至不再改进（各轮同种子集，配对可比）
    loop {
        let mut improved = false;
        for pos in 0..slots.saturating_sub(1) {
            let mut trial = order.clone();
            trial.swap(pos, pos + 1);
            let (w_trial, _, _) = eval_order(&trial, k_scan, 0xE206);
            let (w_cur, _, _) = eval_order(&order, k_scan, 0xE206);
            if w_trial > w_cur {
                order = trial;
                improved = true;
            }
        }
        if !improved {
            break;
        }
    }

    let (_, sweep_winner, sweep_turns) = eval_order(&order, 1, 0xE206);

    // 最终评估：best vs slot，N 配对种子（同种子同对手，胜率差 = 剧本净贡献）
    let slot_order: Vec<usize> = (0..slots).collect();
    let mut best_wins = 0usize;
    let mut slot_wins = 0usize;
    let eval_n = cfg.eval_seeds.max(1);
    for k in 0..eval_n {
        let seed = game_seed(cfg.seed ^ 0x5EED, (pair_index * 4096 + k) as u64);
        for (ord, counter) in [
            (order.as_slice(), &mut best_wins),
            (slot_order.as_slice(), &mut slot_wins),
        ] {
            let mut rng = battle_ai::rng::SimpleRng::from_seed(seed);
            let mut rec = crate::recorder::TurnRecorder::new();
            let mut a0 = SelfPlayAgent::rule(default_type_resolver);
            let mut a1 = SelfPlayAgent::rule(default_type_resolver);
            let opts = ScriptedOpts {
                lead0: Some(ord[0]),
                switch_order0: Some(ord),
                prior_order0: None,
                prior_visits: 0,
                prior_on_forced_switch_only: false,
            };
            let outcome = run_game_guarded_opts(
                pair_index * 4096 + k,
                team0,
                team1,
                global_skill_pool,
                &mut rng,
                &mut rec,
                &mut a0,
                &mut a1,
                None,
                &opts,
            );
            if outcome.error_message.is_none() && outcome.winner_idx == 0 {
                *counter += 1;
            }
        }
    }
    let best_win_rate = best_wins as f64 / eval_n as f64;
    let slot_win_rate = slot_wins as f64 / eval_n as f64;

    EnginePlaybook {
        i,
        j,
        label_i: pool[i].label.clone().unwrap_or_default(),
        label_j: pool[j].label.clone().unwrap_or_default(),
        best_order: order,
        sweep_winner,
        sweep_turns,
        best_win_rate,
        slot_win_rate,
        delta: best_win_rate - slot_win_rate,
    }
}

/// 宏模拟暴露（对账与单测）。
#[allow(dead_code)]
pub(crate) fn sim_for_test(prims: &[DuelPrim; 36], slots: usize, my: &[usize], en: &[usize], cap: i32) -> (i32, i32, [f64; 6]) {
    macro_sim(prims, slots, my, en, cap)
}

/// HashMap 别名消除未用导入告警。
#[allow(dead_code)]
type _Unused = HashMap<String, String>;
