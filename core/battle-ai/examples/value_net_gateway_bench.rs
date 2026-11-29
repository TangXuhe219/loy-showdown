//! 价值网推理吞吐基准（ADR-224 实测工具，需 `--features value-net,value-net-ort`）。
//!
//! 量化三件事，为 ADR-224（GPU-ready 批量推理网关）提供实测依据：
//!
//! 1. **前向批规模效应**：所选后端 batch=1/8/64/256 的单条前向成本
//!    （batch-1 的固定开销占比 = 跨线程聚合的理论收益上限）；
//! 2. **特征编码成本**：StateEncoder v8-3008 单次编码耗时（叶评估中与
//!    前向并列的非批成分）;
//! 3. **端到端搜索吞吐**：多线程 MCTS（LeafOnly 叶估值）在三种客户端形态下
//!    的迭代吞吐——
//!    - `per-thread`：每线程独立客户端（**self-play 现状形态**）；
//!    - `shared`：全线程共享一个客户端（前向在客户端锁上串行）；
//!    - `gateway`：共享 BatchGateway 微批聚合（ADR-224 提案形态）；
//!    - `rollout`：无价值网纯 rollout（基线，网络成分 = 0）。
//!
//! 后端（`--backend`）：`tract`（纯 Rust CPU，缺省）| `ort-cuda`（ONNX Runtime
//! CUDA EP，需 `ORT_DYLIB_PATH` 指向 GPU 版 onnxruntime.dll + CUDA/cuDNN DLL
//! 在 PATH）| `ort-cpu`（同 dylib 纯 CPU，作同机对照）。
//!
//! 运行（release 必需，debug 数字无意义）：
//! ```text
//! cargo run -p battle-ai --features value-net,value-net-ort --release \
//!   --example value_net_gateway_bench -- [--backend ort-cuda] [--model PATH] \
//!   [--threads 8] [--time-ms 300] [--searches 4]
//! ```

use std::sync::Arc;
use std::time::{Duration, Instant};

use battle_ai::mcts_agent::{MctsAgent, ValueMode};
use battle_ai::opponent_sampler::RandomOpponentSampler;
use battle_ai::value_network::{
    BatchGateway, BatchGatewayConfig, StateValueEvaluator, TractValueNetClient, ValueNetClient,
};
#[cfg(feature = "value-net-ort")]
use battle_ai::value_network::OrtValueNetClient;
use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::{BattleSide, BattleState};
use battle_core::models::pet_battle_state::PetBattleState;
use battle_core::state_encoder::StateEncoder;

const DEFAULT_MODEL: &str = "teacher_student_v2_3008_a/value_net.onnx";

#[derive(Clone, Copy, PartialEq)]
enum Backend {
    Tract,
    OrtCuda,
    OrtCpu,
}

fn load_client(
    model: &str,
    dim: usize,
    backend: Backend,
) -> Box<dyn ValueNetClient + Send + Sync> {
    match backend {
        Backend::Tract => Box::new(
            TractValueNetClient::load_checked(model, dim)
                .unwrap_or_else(|e| panic!("tract 模型加载失败: {e}")),
        ),
        #[cfg(feature = "value-net-ort")]
        Backend::OrtCuda => Box::new(
            OrtValueNetClient::load_checked(model, dim, true)
                .unwrap_or_else(|e| panic!("ort-cuda 模型加载失败: {e}")),
        ),
        #[cfg(feature = "value-net-ort")]
        Backend::OrtCpu => Box::new(
            OrtValueNetClient::load_checked(model, dim, false)
                .unwrap_or_else(|e| panic!("ort-cpu 模型加载失败: {e}")),
        ),
        #[cfg(not(feature = "value-net-ort"))]
        _ => panic!("ort 后端需要 --features value-net-ort"),
    }
}

fn main() {
    let manifest = env!("CARGO_MANIFEST_DIR");
    let mut model = format!("{manifest}/../../tools/ml/models/{DEFAULT_MODEL}");
    let mut threads = 8usize;
    let mut time_ms = 300u64;
    let mut searches = 4u32;
    let mut backend = Backend::Tract;
    let mut args = std::env::args().skip(1);
    while let Some(flag) = args.next() {
        match flag.as_str() {
            "--model" => model = args.next().expect("--model 需要 PATH"),
            "--backend" => {
                backend = match args.next().expect("--backend 需要 NAME").as_str() {
                    "tract" => Backend::Tract,
                    #[cfg(feature = "value-net-ort")]
                    "ort-cuda" => Backend::OrtCuda,
                    #[cfg(feature = "value-net-ort")]
                    "ort-cpu" => Backend::OrtCpu,
                    other => panic!("未知后端 {other}（tract|ort-cuda|ort-cpu）"),
                }
            }
            "--threads" => threads = args.next().expect("--threads 需要 N").parse().expect("线程数须为整数"),
            "--time-ms" => time_ms = args.next().expect("--time-ms 需要 N").parse().expect("毫秒须为整数"),
            "--searches" => searches = args.next().expect("--searches 需要 N").parse().expect("次数须为整数"),
            other => panic!("未知参数 {other}（--backend/--model/--threads/--time-ms/--searches）"),
        }
    }
    let backend_name = match backend {
        Backend::Tract => "tract(CPU)",
        Backend::OrtCuda => "ort-cuda",
        Backend::OrtCpu => "ort-cpu",
    };

    println!("== ADR-224 价值网推理基准 ==");
    println!("后端: {backend_name} · 模型: {model}");
    println!("线程: {threads} · 单搜索预算: {time_ms}ms · 每线程搜索次数: {searches}");
    println!();

    let state = fixture_state();

    // ── A. 前向批规模效应 ─────────────────────────────────────────────
    let dim = StateEncoder::K_TOTAL_DIMENSION;
    let client = load_client(&model, dim, backend);
    println!("[A] 前向批规模效应（{backend_name}，{dim} 维输入）");
    println!("    {:>8} {:>12} {:>14}", "batch", "µs/前向", "µs/条");
    for &bs in &[1usize, 8, 64, 256, 1024] {
        let batch: Vec<Vec<f64>> = (0..bs).map(|i| vec![i as f64 % 2.0; dim]).collect();
        client.evaluate_batch(&batch); // 预热（首次含惰性初始化/CUDA 上下文）
        let rounds = (4096 / bs).max(4);
        let t = Instant::now();
        for _ in 0..rounds {
            client.evaluate_batch(&batch);
        }
        let per_fwd = t.elapsed().as_secs_f64() / rounds as f64 * 1e6;
        println!("    {:>8} {:>12.1} {:>14.2}", bs, per_fwd, per_fwd / bs as f64);
    }
    println!();

    // ── B. 特征编码成本 ──────────────────────────────────────────────
    {
        StateEncoder.encode(&state, 0); // 预热
        let n = 500;
        let t = Instant::now();
        for _ in 0..n {
            std::hint::black_box(StateEncoder.encode(&state, 0));
        }
        let per = t.elapsed().as_secs_f64() / n as f64 * 1e6;
        println!("[B] 特征编码: {per:.1} µs/次（StateEncoder v8-{dim}）");
        println!();
    }

    // ── C. 端到端搜索吞吐 ────────────────────────────────────────────
    println!("[C] MCTS LeafOnly 搜索吞吐（每线程 {searches} 次 × {time_ms}ms 预算）");
    println!("    {:>18} {:>10} {:>18}", "形态", "总迭代", "迭代/秒/线程");
    for threads in [1usize, threads] {
        let rollout = run_search_config(SearchNet::None, threads, searches, time_ms, &state, &model, dim, None, backend);
        let per_thread = run_search_config(SearchNet::PerThread, threads, searches, time_ms, &state, &model, dim, None, backend);
        let shared = run_search_config(SearchNet::Shared, threads, searches, time_ms, &state, &model, dim, None, backend);
        let gw_0 = run_search_config(SearchNet::Gateway, threads, searches, time_ms, &state, &model, dim, Some(Duration::ZERO), backend);
        let gw_200 = run_search_config(SearchNet::Gateway, threads, searches, time_ms, &state, &model, dim, Some(Duration::from_micros(200)), backend);
        let gw_2ms = run_search_config(SearchNet::Gateway, threads, searches, time_ms, &state, &model, dim, Some(Duration::from_millis(2)), backend);
        let wall = gw_0.1.as_secs_f64().max(1e-9);
        println!("    ── threads={threads} ──");
        for (name, iters) in [
            ("rollout(无网)", rollout.0),
            ("per-thread(现状)", per_thread.0),
            ("shared(共享客户端)", shared.0),
            ("gateway w=0", gw_0.0),
            ("gateway w=200µs", gw_200.0),
            ("gateway w=2ms", gw_2ms.0),
        ] {
            println!(
                "    {:>18} {:>10} {:>18.1}",
                name,
                iters,
                iters as f64 / threads as f64 / wall
            );
        }
        for (label, r) in [("w=0", gw_0), ("w=200µs", gw_200), ("w=2ms", gw_2ms)] {
            if let Some(gw) = &r.2 {
                println!(
                "    gateway[{label}] 统计: 前向 {} 次 · 条数 {} · 实测最大批 {} · 平均批 {:.1}",
                gw.0,
                gw.1,
                gw.2,
                gw.1 as f64 / gw.0 as f64
            );
            }
        }
        println!();
    }
}

#[derive(Clone, Copy)]
enum SearchNet {
    None,
    PerThread,
    Shared,
    Gateway,
}

/// 跑一组配置：返回（总迭代数，墙钟, gateway 统计 (forwards, items, max_batch)）。
/// [window] 仅 Gateway 形态使用（None = 默认窗口）。
fn run_search_config(
    net: SearchNet,
    threads: usize,
    searches: u32,
    time_ms: u64,
    state: &BattleState,
    model: &str,
    dim: usize,
    window: Option<Duration>,
    backend: Backend,
) -> (u64, std::time::Duration, Option<(u64, u64, u64)>) {
    use std::sync::atomic::Ordering;

    let shared_client: Option<Arc<dyn ValueNetClient + Send + Sync>> = match net {
        SearchNet::Shared | SearchNet::Gateway => Some(Arc::from(load_client(model, dim, backend))),
        _ => None,
    };
    let shared_eval = shared_client
        .as_ref()
        .map(|c| StateValueEvaluator::from_shared(Arc::clone(c), None));
    let gateway = match net {
        SearchNet::Gateway => Some(BatchGateway::new(
            Arc::clone(shared_client.as_ref().unwrap()),
            BatchGatewayConfig {
                max_batch: 256,
                gather_window: window.unwrap_or_default(),
            },
        )),
        _ => None,
    };
    let gateway_eval = gateway
        .as_ref()
        .map(|g| StateValueEvaluator::new(Box::new(g.clone()), None));

    let t = Instant::now();
    let net = net;
    let shared_eval = shared_eval.as_ref();
    let gateway_eval = gateway_eval.as_ref();
    let total: u64 = std::thread::scope(|s| {
        let handles: Vec<_> = (0..threads)
            .map(|_| {
                s.spawn(move || {
                    let mut agent = MctsAgent::new(
                        Box::new(RandomOpponentSampler::new()),
                        None,
                        time_ms,
                        600,
                        |_a, _t| 1.0,
                    )
                    // 军师搜索同款（ADR-122 P3-1）：关掉击杀优先/紧急换人短路，
                    // 否则 fixture 状态会在首轮迭代前直接返回，吞吐恒 0。
                    .without_frontier_heuristics();
                    let eval = match (net, shared_eval, gateway_eval) {
                        (SearchNet::None, _, _) => None,
                        (SearchNet::PerThread, _, _) => Some(StateValueEvaluator::new(
                            load_client(model, dim, backend),
                            None,
                        )),
                        (SearchNet::Shared, Some(e), _) => Some(e.clone()),
                        (SearchNet::Gateway, _, Some(g)) => Some(g.clone()),
                        _ => unreachable!(),
                    };
                    if let Some(e) = eval {
                        agent = agent.with_value_evaluator(e).with_value_mode(ValueMode::LeafOnly);
                    }
                    let mut iters = 0u64;
                    for _ in 0..searches {
                        std::hint::black_box(agent.search(state, 0));
                        iters += agent.last_simulation_count.get() as u64;
                    }
                    iters
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().expect("搜索线程 panic")).sum()
    });
    let gw_stats = gateway.as_ref().map(|g| {
        (
            g.stats().forwards.load(Ordering::Relaxed),
            g.stats().items.load(Ordering::Relaxed),
            g.stats().max_batch_observed.load(Ordering::Relaxed),
        )
    });
    (total, t.elapsed(), gw_stats)
}

/// 3v3 对局状态（与 value_network::tests 同构，扩到 3 只/侧 + 4 技能）。
fn fixture_state() -> BattleState {
    let mk = |id: &str| PetBattleState {
        spec: BattlePetSpec {
            id: id.into(),
            name: id.into(),
            types: vec!["fire".into()],
            skills: (1..=4)
                .map(|k| BattleSkillSpec {
                    name: format!("技能{k}"),
                    power: 60 + k * 10,
                    category: "physical".into(),
                    r#type: "normal".into(),
                    ..Default::default()
                })
                .collect(),
            stats: PetStatsSpec {
                hp: 500,
                attack: 500,
                magic_attack: 400,
                defense: 300,
                magic_defense: 300,
                speed: 200,
            },
            ..Default::default()
        },
        instance_id: id.to_string().parse().unwrap_or(1),
        max_hp: 500,
        current_hp: 500,
        energy: 10,
        energy_cap: 10,
        ..Default::default()
    };
    BattleState {
        sides: vec![
            BattleSide {
                pets: vec![mk("a1"), mk("a2"), mk("a3")],
                current_idx: 0,
                // lives = 侧的剩余命数（is_alive() 判据；默认 0 会导致零合法动作）
                lives: 2,
                ..Default::default()
            },
            BattleSide {
                pets: vec![mk("b1"), mk("b2"), mk("b3")],
                current_idx: 0,
                lives: 2,
                ..Default::default()
            },
        ],
        ..Default::default()
    }
}
