//! S1 前置测量（ADR-070 AD-1.1 / AD-1.3 · 只读实验，不改任何生产路径）。
//!
//! 用法（core/ 目录）：
//!   cargo run --release -p self-play --example s1_measure -- \
//!     --pool <60队json> --db <sqlite> --value-net <v8 onnx> --out <json> \
//!     [--samples 500] [--forks 20] [--seed 424242] [--mcts-ms 100]
//!
//! Phase A 采样：rule-vs-rule 完整对局 → 总回合 ≥8 者取中局回合（total/2），
//!           确定性重放到该回合（pre_action 已执行、待决策）快照 BattleState。
//! Phase B floor（AD-1.1）：每个快照分叉 K 个配对种子继续到终局，rule / mcts
//!           双 policy 各测一遍；p_i = 我方胜率，floor = mean(2·p·(1−p))。
//! Phase C 一致率（AD-1.3）：军师（mcts_value 100ms，v8）与 rule 基线各自的
//!           top-1 动作，vs 深搜索纯 MCTS 5×/10×/20×（500/1000/2000ms）top-1。
//!
//! 口径注记（R4）：rule 与 mcts 两 policy 各测 floor，报告取包络；军师 value
//! 特征按现行对弈闸协议（provider=None，见闸日志无 embedding 载入行）——该
//! 「闸协议无 embedding 注入 vs 训练数据有」的特征漂移为既有协议债，S1 报告登记。
//!
//! 主循环为 runner::run_game_opts 的只读镜像（实验隔离，不共用私有件）；
//! 暂停换人恢复经 `runner::paused_switch_restore` 公共包装。

use battle_core::models::battle_action::BattleAction;
use battle_core::{BattleEngine, LegalActionGenerator};
use boundary_common::snapshot::{build_state_with_registry, SnapBattle};
use self_play::db::{Db, GameData};
use self_play::runner::{default_type_resolver, game_seed, ScriptedOpts, SelfPlayAgent};
use self_play::sampler::TeamSampler;

#[derive(clap::Parser)]
struct Args {
    /// 阵容池 JSON（TeamsFileEntry 数组）。
    #[arg(long)]
    pool: String,
    /// 种子库 SQLite。
    #[arg(long)]
    db: String,
    /// v8 ONNX（军师配置 mcts_value 用）。
    #[arg(long)]
    value_net: String,
    /// 输出 JSON。
    #[arg(long)]
    out: String,
    /// 采样的中局局面数（≥500）。
    #[arg(long, default_value_t = 500)]
    samples: usize,
    /// 每局面配对分叉种子数（≥20）。
    #[arg(long, default_value_t = 20)]
    forks: usize,
    #[arg(long, default_value_t = 424242)]
    seed: u32,
    /// 军师 MCTS 预算（ms）。
    #[arg(long, default_value_t = 100)]
    mcts_ms: u64,
    /// 采样过采样倍率（候选对局数 = samples×oversample，过滤后取前 samples 个）。
    #[arg(long, default_value_t = 3)]
    oversample: usize,
}

/// 主循环（runner::run_game_opts 的只读镜像；stop_at_turn = Some(t) 时在
/// 「回合 t 的 pre_action 已执行、双方待决策」处返回 None）。
fn play_loop(
    state: &mut battle_core::BattleState,
    agent0: &mut SelfPlayAgent,
    agent1: &mut SelfPlayAgent,
    engine: &BattleEngine,
    rng: &mut battle_ai::rng::SimpleRng,
    stop_at_turn: Option<i32>,
) -> Option<usize> {
    let opts = ScriptedOpts::default();
    let mut cursor = 0usize;
    loop {
        if engine.execute_pre_action(state) {
            return Some(state.winner.unwrap_or(0));
        }
        if self_play::runner::paused_switch_restore(state) {
            continue;
        }
        if stop_at_turn == Some(state.turn) {
            return None; // 快照点：pre_action 已执行，待决策
        }
        let mut cur0 = agent0
            .search(state, 0, rng)
            .unwrap_or_else(|| fallback_action(state, 0));
        let mut cur1 = agent1
            .search(state, 1, rng)
            .unwrap_or_else(|| fallback_action(state, 1));
        let mut winner = engine.execute_turn(state, cur0.clone(), cur1.clone());
        while winner.is_none() {
            if state.winner.is_some() {
                winner = state.winner;
                break;
            }
            if let Some(req) = state.pending_evolution_direction.as_mut() {
                if req.choice.is_none() {
                    req.choice = Some(0);
                    winner = engine.execute_turn(state, cur0.clone(), cur1.clone());
                    continue;
                }
            }
            if state.needs_skill_reselection {
                cur0 = agent0
                    .search(state, 0, rng)
                    .unwrap_or_else(|| fallback_action(state, 0));
                cur1 = agent1
                    .search(state, 1, rng)
                    .unwrap_or_else(|| fallback_action(state, 1));
                winner = engine.execute_turn(state, cur0.clone(), cur1.clone());
                continue;
            }
            if self_play::runner::paused_switch_restore(state) {
                winner = engine.execute_turn(state, cur0.clone(), cur1.clone());
                continue;
            }
            break;
        }
        if let Some(w) = winner {
            return Some(w);
        }
    }
    #[allow(unreachable_code)]
    {
        let _ = (&opts, &mut cursor);
        None
    }
}

fn fallback_action(state: &battle_core::BattleState, side_idx: usize) -> BattleAction {
    LegalActionGenerator
        .generate_actions(state, side_idx)
        .into_iter()
        .next()
        .unwrap_or(BattleAction::UseSkill {
            skill_index: 0,
            use_resonance: false,
            skill_choice: None,
        })
}

/// Arc 共享的 ONNX 客户端（StateValueEvaluator 非 Clone，每线程一次加载）。
struct SharedClient(std::sync::Arc<battle_ai::value_network::TractValueNetClient>);
impl battle_ai::value_network::ValueNetClient for SharedClient {
    fn evaluate(&self, features: &[f64]) -> f64 {
        self.0.evaluate(features)
    }
    fn evaluate_batch(&self, features_batch: &[Vec<f64>]) -> Vec<f64> {
        self.0.evaluate_batch(features_batch)
    }
}

fn main() {
    let args: Args = clap::Parser::parse();
    eprintln!(
        "[s1] samples={} forks={} seed={} mcts_ms={}",
        args.samples, args.forks, args.seed, args.mcts_ms
    );

    let pool = TeamSampler::load_teams_file(std::path::Path::new(&args.pool)).expect("池加载失败");
    let db = Db::open(std::path::Path::new(&args.db)).expect("db 打开失败");
    let data: GameData = GameData::load(&db).expect("GameData 加载失败");

    let build_state_for = |i: usize, j: usize| -> battle_core::BattleState {
        let registry = battle_core::abilities::TraitRegistry::default_registry();
        let snap = SnapBattle {
            my: pool[i].side.clone(),
            enemy: pool[j].side.clone(),
            random_pet_pool: Vec::new(),
            my_current_idx: None,
            enemy_current_idx: None,
            home_side_idx: None,
            my_resonance_magic: None,
            enemy_resonance_magic: None,
            rng_seed: Some(42), // 确定性种子（测量工具跨进程可复现）
        };
        let mut state = build_state_with_registry(&snap, &registry);
        for (side_idx, team) in [(0usize, &pool[i]), (1usize, &pool[j])] {
            for (slot, spool) in team.slot_pools.iter().enumerate() {
                if let Some(pet) = state.sides[side_idx].pets.get(slot) {
                    state.skill_pools.insert(pet.spec.id.clone(), spool.clone());
                }
            }
        }
        for (name, spec) in &data.global_skill_pool {
            state.global_skill_pool.insert(name.clone(), spec.clone());
        }
        state
    };

    // ── Phase A：采样中局快照 ──
    let snapshots: Vec<(usize, usize, i32, battle_core::BattleState)> = {
        let mut out = Vec::with_capacity(args.samples);
        let mut attempt = 0usize;
        while out.len() < args.samples && attempt < args.samples * args.oversample {
            attempt += 1;
            let (i, j) = {
                let mut rng =
                    battle_ai::rng::SimpleRng::from_seed(game_seed(args.seed, attempt as u64));
                let n = pool.len();
                let a = rng.next_f64();
                let b = rng.next_f64();
                let i = (a * n as f64) as usize % n;
                let mut j = (b * (n - 1) as f64) as usize % (n - 1);
                if j >= i {
                    j += 1;
                }
                (i, j)
            };
            // 首跑（rule-vs-rule）取总回合
            let total = {
                let mut state = build_state_for(i, j);
                let engine = BattleEngine::new(None, None, default_type_resolver);
                let mut rng = battle_ai::rng::SimpleRng::from_seed(game_seed(
                    args.seed ^ 0xA11CE,
                    attempt as u64,
                ));
                let mut a0 = SelfPlayAgent::rule(default_type_resolver);
                let mut a1 = SelfPlayAgent::rule(default_type_resolver);
                match play_loop(&mut state, &mut a0, &mut a1, &engine, &mut rng, None) {
                    Some(_) => state.turn,
                    None => 0,
                }
            };
            if total < 8 {
                continue; // 过短对局无中局
            }
            let target = (total / 2).max(4);
            // 二跑重放到 target（确定性 ⇒ 与首跑逐回合一致）
            let mut state = build_state_for(i, j);
            let engine = BattleEngine::new(None, None, default_type_resolver);
            let mut rng = battle_ai::rng::SimpleRng::from_seed(game_seed(
                args.seed ^ 0xA11CE,
                attempt as u64,
            ));
            let mut a0 = SelfPlayAgent::rule(default_type_resolver);
            let mut a1 = SelfPlayAgent::rule(default_type_resolver);
            play_loop(&mut state, &mut a0, &mut a1, &engine, &mut rng, Some(target));
            out.push((i, j, target, state));
            if out.len() % 100 == 0 {
                eprintln!("[s1] 采样进度 {}/{}", out.len(), args.samples);
            }
        }
        out
    };
    eprintln!("[s1] Phase A 完成：{} 个中局快照", snapshots.len());

    // ── Phase B/C：分片并行（MCTS 非 Send ⇒ 线程内构造） ──
    let n = snapshots.len();
    let threads = 8usize.min(n.max(1));
    let mut ranges: Vec<(usize, usize)> = Vec::new();
    for t in 0..threads {
        let from = n * t / threads;
        let to = n * (t + 1) / threads;
        if from < to {
            ranges.push((from, to));
        }
    }
    let budgets: [u64; 3] = [500, 1000, 2000];

    struct ShardResult {
        floor_rule: (f64, usize),
        floor_mcts: (f64, usize),
        /// [budget] → (advisor 一致数, rule 一致数, 样本数)
        agreement: Vec<(usize, usize, usize)>,
    }

    let shard_results: Vec<ShardResult> = std::thread::scope(|scope| {
        let handles: Vec<_> = ranges
            .into_iter()
            .map(|(from, to)| {
                let snapshots = &snapshots;
                let args = &args;
                scope.spawn(move || {
                    let client = std::sync::Arc::new(
                        battle_ai::value_network::TractValueNetClient::load_checked(
                            &args.value_net,
                            battle_core::state_encoder::StateEncoder::K_TOTAL_DIMENSION,
                        )
                        .expect("ONNX 加载失败"),
                    );
                    let mut floor_rule = (0.0f64, 0usize);
                    let mut floor_mcts = (0.0f64, 0usize);
                    let mut agreement: Vec<(usize, usize, usize)> =
                        budgets.iter().map(|_| (0, 0, 0)).collect();

                    for (idx, (i, j, turn, snap_state)) in snapshots[from..to].iter().enumerate() {
                        let global_idx = from + idx;
                        let _ = (i, j, turn);

                        // —— Phase B：分叉重放 floor ——
                        let mut wins0 = 0usize;
                        for k in 0..args.forks {
                            let mut st = snap_state.clone();
                            let engine = BattleEngine::new(None, None, default_type_resolver);
                            let mut rng = battle_ai::rng::SimpleRng::from_seed(game_seed(
                                args.seed ^ 0xB0B,
                                (global_idx * 4096 + k) as u64,
                            ));
                            let mut a0 = SelfPlayAgent::rule(default_type_resolver);
                            let mut a1 = SelfPlayAgent::rule(default_type_resolver);
                            if let Some(w) = play_loop(
                                &mut st, &mut a0, &mut a1, &engine, &mut rng, None,
                            ) {
                                if w == 0 {
                                    wins0 += 1;
                                }
                            }
                        }
                        let p = wins0 as f64 / args.forks as f64;
                        floor_rule.0 += 2.0 * p * (1.0 - p);
                        floor_rule.1 += 1;

                        let mut wins0 = 0usize;
                        for k in 0..args.forks {
                            let mut st = snap_state.clone();
                            let engine = BattleEngine::new(None, None, default_type_resolver);
                            let mut rng = battle_ai::rng::SimpleRng::from_seed(game_seed(
                                args.seed ^ 0xB1C7,
                                (global_idx * 4096 + k) as u64,
                            ));
                            let fseed = Some(((global_idx * 4096 + k) as u64) | 1);
                            let mut a0 = SelfPlayAgent::mcts(
                                default_type_resolver,
                                args.mcts_ms,
                                20,
                                None,
                                battle_ai::mcts_agent::ValueMode::LeafOnly,
                                fseed,
                            );
                            let mut a1 = SelfPlayAgent::mcts(
                                default_type_resolver,
                                args.mcts_ms,
                                20,
                                None,
                                battle_ai::mcts_agent::ValueMode::LeafOnly,
                                fseed.map(|s| s ^ 0x55),
                            );
                            if let Some(w) = play_loop(
                                &mut st, &mut a0, &mut a1, &engine, &mut rng, None,
                            ) {
                                if w == 0 {
                                    wins0 += 1;
                                }
                            }
                        }
                        let p = wins0 as f64 / args.forks as f64;
                        floor_mcts.0 += 2.0 * p * (1.0 - p);
                        floor_mcts.1 += 1;

                        // —— Phase C：一致率（只搜不执行） ——
                        let advisor_seed = Some(((global_idx as u64) | 1) ^ 0xC0DE);
                        let mut advisor = SelfPlayAgent::mcts(
                            default_type_resolver,
                            args.mcts_ms,
                            20,
                            Some(battle_ai::value_network::StateValueEvaluator::new(
                                Box::new(SharedClient(client.clone())),
                                None,
                            )),
                            battle_ai::mcts_agent::ValueMode::LeafOnly,
                            advisor_seed,
                        );
                        let mut rule_a = SelfPlayAgent::rule(default_type_resolver);
                        let mut rng =
                            battle_ai::rng::SimpleRng::from_seed(game_seed(args.seed ^ 0xC0DE, global_idx as u64));
                        let adv_action = advisor.search(snap_state, 0, &mut rng);
                        let rule_action = rule_a.search(snap_state, 0, &mut rng);
                        for (bi, &budget) in budgets.iter().enumerate() {
                            let mut rng2 = battle_ai::rng::SimpleRng::from_seed(game_seed(
                                args.seed ^ 0xDEE9,
                                global_idx as u64,
                            ));
                            let mut deep = SelfPlayAgent::mcts(
                                default_type_resolver,
                                budget,
                                20,
                                None,
                                battle_ai::mcts_agent::ValueMode::LeafOnly,
                                Some(((global_idx as u64) | 1) ^ 0x77),
                            );
                            if let Some(d) = deep.search(snap_state, 0, &mut rng2) {
                                if adv_action.as_ref() == Some(&d) {
                                    agreement[bi].0 += 1;
                                }
                                if rule_action.as_ref() == Some(&d) {
                                    agreement[bi].1 += 1;
                                }
                                agreement[bi].2 += 1;
                            }
                        }
                    }
                    ShardResult { floor_rule, floor_mcts, agreement }
                })
            })
            .collect();
        handles
            .into_iter()
            .map(|h| h.join().expect("s1 分片线程 panic"))
            .collect()
    });

    // ── 汇总 ──
    let mut floor_rule = (0.0, 0usize);
    let mut floor_mcts = (0.0, 0usize);
    let mut agreement = budgets.iter().map(|_| (0usize, 0usize, 0usize)).collect::<Vec<_>>();
    for s in &shard_results {
        floor_rule.0 += s.floor_rule.0;
        floor_rule.1 += s.floor_rule.1;
        floor_mcts.0 += s.floor_mcts.0;
        floor_mcts.1 += s.floor_mcts.1;
        for (bi, a) in s.agreement.iter().enumerate() {
            agreement[bi].0 += a.0;
            agreement[bi].1 += a.1;
            agreement[bi].2 += a.2;
        }
    }
    let floor_rule_v = if floor_rule.1 > 0 { floor_rule.0 / floor_rule.1 as f64 } else { f64::NAN };
    let floor_mcts_v = if floor_mcts.1 > 0 { floor_mcts.0 / floor_mcts.1 as f64 } else { f64::NAN };

    let report = serde_json::json!({
        "version": 1,
        "meta": {
            "engine_rev": self_play::manifest::git_rev(),
            "seed": args.seed,
            "samples": snapshots.len(),
            "forks": args.forks,
            "advisor_mcts_ms": args.mcts_ms,
            "advisor_model": args.value_net,
            "advisor_provider": "none（现行对弈闸协议；embedding 注入漂移为既有协议债，见报告）",
            "budgets_ms": budgets,
            "midgame_definition": "rule-vs-rule 总回合>=8 对局取 total/2（>=4）回合 pre_action 后快照",
            "notes": "R4 口径：rule 与 mcts 双 policy 各测 floor 取包络；mcts=种子态确定性搜索",
        },
        "floor": {
            "rule": { "value": floor_rule_v, "snapshots": floor_rule.1 },
            "mcts": { "value": floor_mcts_v, "snapshots": floor_mcts.1 },
            "envelope": format!("{} ~ {}", floor_rule_v.min(floor_mcts_v), floor_rule_v.max(floor_mcts_v)),
            "v8_val_mae_reference": 0.2494,
        },
        "agreement": budgets
            .iter()
            .enumerate()
            .map(|(bi, &b)| {
                let (adv, rule, total) = agreement[bi];
                serde_json::json!({
                    "budget_ms": b,
                    "advisor_agree": adv,
                    "rule_agree": rule,
                    "total": total,
                    "advisor_rate": if total > 0 { adv as f64 / total as f64 } else { f64::NAN },
                    "rule_rate": if total > 0 { rule as f64 / total as f64 } else { f64::NAN },
                })
            })
            .collect::<Vec<_>>(),
    });
    std::fs::write(&args.out, serde_json::to_string_pretty(&report).unwrap()).expect("写报告失败");
    eprintln!("[s1] 完成 → {}", args.out);
    eprintln!("[s1] floor rule={:.4} mcts={:.4}（v8 val_mae=0.2494 对照）", floor_rule_v, floor_mcts_v);
    for (bi, &b) in budgets.iter().enumerate() {
        let (adv, rule, total) = agreement[bi];
        if total > 0 {
            eprintln!(
                "[s1] 一致率 @{:4}ms：advisor {:.1}% vs rule {:.1}%（n={}）",
                b,
                100.0 * adv as f64 / total as f64,
                100.0 * rule as f64 / total as f64,
                total
            );
        }
    }
}
