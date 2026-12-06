//! 一次性搜索的种子态基线探针（ADR-460 P1「`search_with_stats*` 行为保持」的验收工具）。
//!
//! **默认忽略**：它不断言任何数值，只把固定种子下一次搜索的根层统计逐值打印出来。
//! 用途 = 比较两版实现在**同一台机器**上的输出是否逐字节相等：
//!
//! ```text
//! # 新实现所在检出
//! cargo test -p battle-ai --test mcts_seeded_baseline -- --ignored --nocapture > new.txt
//! # 把本文件原样拷到旧实现所在检出（它只用两版都有的公开接口），同样跑一遍
//! cargo test -p battle-ai --test mcts_seeded_baseline -- --ignored --nocapture > old.txt
//! diff old.txt new.txt      # 无输出 = 逐值不变；末行 DIGEST 是全部行的指纹
//! ```
//!
//! 为什么不把数值硬编码成普通断言：UCB 选择含浮点比较，`ln` 等库函数在不同平台的
//! 最后一两位可能不同，极小概率翻转一次近似平局，进而改变访问分布。跨机器逐位相等
//! 不是本仓库的承诺，所以基线只在同一台机器上比。
//!
//! 打印的是「访问次数 + 累计回报的位模式」，不是十进制近似——差一个 ulp 也会现形。

use battle_ai::opponent_sampler::{AggressiveOpponentSampler, RandomOpponentSampler};
use battle_ai::rollout_policy::{HeuristicRolloutPolicy, RandomRolloutPolicy};
use battle_ai::{MctsAgent, OpponentSampler, RolloutPolicy};
use battle_core::models::battle_pet_spec::BattlePetSpec;
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::{BattleSide, BattleState};
use battle_core::models::pet_battle_state::PetBattleState;

/// 探针格式版本：打印格式或用例矩阵变了就升号，避免拿两份不同格式的输出硬比。
/// v2：新增「小预算」用例（预算 ≤ 根层动作数）与每次搜索后的迭代计数 `count=`。
const FORMAT: &str = "v2";
/// 种子态迭代预算 = `time_limit_ms / 4`，故 2000ms ⇒ 每次 500 次模拟。
const TIME_LIMIT_MS: u64 = 2000;
const SEEDS: [u64; 6] = [1, 7, 99, 460, 2026, 20_261_106];
/// 小预算用例的 `time_limit_ms`：对应预算 1 / 5 / 6 / 15 / 25 次模拟。夹具我方根层有 5 个
/// 合法动作——预算 1 与 5 落在「根层铺满即耗尽」的边界上（铺满后主循环一次都不该跑），
/// 6 恰好多出一次，15 / 25 是主循环只跑几轮的窄域。
const TINY_TIME_LIMITS_MS: [u64; 5] = [4, 20, 24, 60, 100];

/// 与 `mcts_agent.rs` 单测同构的多合法动作局面（3 技能 + 2 换人 + 共鸣 / 等待）。
fn multi_action_state() -> BattleState {
    let skill = |name: &str, power: i32| BattleSkillSpec {
        name: name.to_string(),
        power,
        r#type: "normal".to_string(),
        category: "physical".to_string(),
        energy_cost: 1,
        ..Default::default()
    };
    let pet = |name: &str, skills: Vec<BattleSkillSpec>| {
        let spec = BattlePetSpec {
            name: name.to_string(),
            skills,
            ..Default::default()
        };
        PetBattleState {
            spec,
            current_hp: 100,
            max_hp: 100,
            energy: 10,
            energy_cap: 10,
            ..Default::default()
        }
    };
    BattleState {
        sides: vec![
            BattleSide {
                pets: vec![
                    pet(
                        "我方A",
                        vec![skill("撞击", 40), skill("猛击", 50), skill("重压", 60)],
                    ),
                    pet("我方B", vec![skill("撞击", 40)]),
                    pet("我方C", vec![skill("撞击", 40)]),
                ],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
            BattleSide {
                pets: vec![pet("敌方", vec![skill("撞击", 40)])],
                current_idx: 0,
                lives: 4,
                ..Default::default()
            },
        ],
        turn: 1,
        ..Default::default()
    }
}

fn type_resolver(_atk: &str, _defs: &[String]) -> f64 {
    1.0
}

/// FNV-1a 64：对整段输出取指纹，末行单独打印，方便只比一行。
fn fnv1a(text: &str, acc: &mut u64) {
    for byte in text.bytes() {
        *acc ^= byte as u64;
        *acc = acc.wrapping_mul(0x0000_0100_0000_01B3);
    }
}

/// 一台搜索机器的配置（覆盖军师路径与对弈路径各自的采样 / rollout 选择）。
struct Machine {
    name: &'static str,
    heuristics: bool,
    sampler: fn() -> Box<dyn OpponentSampler>,
    rollout: fn() -> Box<dyn RolloutPolicy>,
}

fn plain(_atk: &str, _defs: &[String]) -> f64 {
    1.0
}

fn machines() -> Vec<Machine> {
    vec![
        Machine {
            name: "random+random/heur_on",
            heuristics: true,
            sampler: || Box::new(RandomOpponentSampler::new()),
            rollout: || Box::new(RandomRolloutPolicy),
        },
        Machine {
            name: "random+heuristic/heur_off",
            heuristics: false,
            sampler: || Box::new(RandomOpponentSampler::new()),
            rollout: || Box::new(HeuristicRolloutPolicy::new(plain)),
        },
        Machine {
            name: "aggressive+heuristic/heur_off",
            heuristics: false,
            sampler: || Box::new(AggressiveOpponentSampler::new(plain)),
            rollout: || Box::new(HeuristicRolloutPolicy::new(plain)),
        },
    ]
}

fn build(m: &Machine, seed: u64) -> MctsAgent {
    build_with_limit(m, seed, TIME_LIMIT_MS)
}

fn build_with_limit(m: &Machine, seed: u64, time_limit_ms: u64) -> MctsAgent {
    let mut agent = MctsAgent::new(
        (m.sampler)(),
        Some((m.rollout)()),
        time_limit_ms,
        10,
        type_resolver,
    );
    if !m.heuristics {
        agent = agent.without_frontier_heuristics();
    }
    agent.with_seed(seed)
}

/// `search_with_stats_with_baseline` 一次调用的根层统计，逐值转成规范文本行
/// （按动作的 Debug 文本排序，消除 HashMap 迭代顺序的影响）。
fn stats_lines(state: &BattleState, side: usize, agent: &MctsAgent, out: &mut String) {
    let mut sorted: Vec<(String, u32, u64)> =
        match agent.search_with_stats_with_baseline(state, side) {
            Some((stats, _)) => stats
                .iter()
                .map(|(a, s)| (format!("{a:?}"), s.visits, s.total_reward.to_bits()))
                .collect(),
            None => vec![],
        };
    sorted.sort_by(|x, y| x.0.cmp(&y.0));
    for (i, (action, visits, reward_bits)) in sorted.iter().enumerate() {
        out.push_str(&format!("  a{i} {action} visits={visits} reward={reward_bits}\n"));
    }
    let total_visits: u32 = sorted.iter().map(|x| x.1).sum();
    out.push_str(&format!("  rows={} total_visits={total_visits}\n", sorted.len()));
    // 搜索返回后的迭代计数（种子态预算按它判定；旧实现把根层铺满计入其中）。
    out.push_str(&format!(
        "  count={}\n",
        agent.last_simulation_count.get()
    ));
}

/// `search_with_value` 一次调用（未被本次重构触及的对照路径）。
fn value_line(state: &BattleState, side: usize, agent: &MctsAgent, out: &mut String) {
    let (best, value) = agent.search_with_value(state, side);
    out.push_str(&format!(
        "  search_with_value best={best:?} value_bits={}\n",
        value.to_bits()
    ));
}

#[test]
#[ignore = "基线探针：不断言数值，仅打印；比较两版输出用（见文件头）"]
fn print_seeded_baseline() {
    let state = multi_action_state();
    let mut all = String::new();
    for m in machines() {
        for seed in SEEDS {
            // 同一个 agent 连续调用：第 2 次走不同的调用序号 ⇒ 不同的派生随机流。
            let agent = build(&m, seed);
            for call in 1..=2u32 {
                for side in [0usize, 1usize] {
                    all.push_str(&format!(
                        "case={} seed={seed} call={call} side={side}\n",
                        m.name
                    ));
                    stats_lines(&state, side, &agent, &mut all);
                }
            }
        }
    }
    // 对照路径：search_with_value（实现未改，输出理应相同；不同则说明环境变了）。
    for seed in SEEDS {
        let agent = build(&machines()[0], seed);
        all.push_str(&format!("case=search_with_value seed={seed} call=1 side=0\n"));
        value_line(&state, 0, &agent, &mut all);
    }
    // 小预算：预算 ≤ 根层动作数的边界——根层铺满是否计入预算、铺满后主循环还跑不跑。
    // 只取前两台机器（启发式开 / 关各一），敌方侧只有 1 个合法动作（走短路分支），不重复。
    for m in machines().into_iter().take(2) {
        for ms in TINY_TIME_LIMITS_MS {
            for seed in [460u64, 7] {
                let agent = build_with_limit(&m, seed, ms);
                all.push_str(&format!(
                    "case=tiny/{} ms={ms} seed={seed} side=0\n",
                    m.name
                ));
                stats_lines(&state, 0, &agent, &mut all);
            }
        }
    }

    let mut acc = 0xcbf2_9ce4_8422_2325;
    fnv1a(&all, &mut acc);
    print!("{all}FORMAT={FORMAT} time_limit_ms={TIME_LIMIT_MS} tiny_ms={TINY_TIME_LIMITS_MS:?}\nDIGEST {acc:016x}\n");
}

/// 不忽略的自检：同一种子、两台新建的机器各搜一次，输出逐字节相同——
/// 否则上面的探针没有比较意义（也顺带守住「同种子 ⇒ 同决策」的既有口径）。
#[test]
fn seeded_search_is_reproducible_on_this_machine() {
    let state = multi_action_state();
    for m in machines() {
        let mut first = String::new();
        let mut second = String::new();
        stats_lines(&state, 0, &build(&m, 460), &mut first);
        stats_lines(&state, 0, &build(&m, 460), &mut second);
        assert!(!first.is_empty(), "{} 未产生根层统计", m.name);
        assert_eq!(first, second, "{} 同种子两次搜索的根层统计不同", m.name);
    }
}
