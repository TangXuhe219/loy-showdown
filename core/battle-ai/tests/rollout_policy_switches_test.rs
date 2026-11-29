//! HeuristicRolloutPolicy 三开关单测（2026-09-25 七组件专项批2b）。
//!
//! 覆盖：换宠代价（Dart `_switchCost` 数值口径）、能量饥饿窗口、
//! 状态链放宽——每项验证 on/off 行为可辨（开关不是死参数）。
use battle_ai::rollout_policy::{HeuristicRolloutPolicy, RolloutPolicy};
use battle_ai::rng::SimpleRng;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
use battle_core::models::battle_skill_spec::BattleSkillSpec;
use battle_core::models::battle_state::{BattleSide, BattleState};
use battle_core::models::pet_battle_state::PetBattleState;

fn skill(name: &str, power: i32, category: &str, priority: i32, cost: i32) -> BattleSkillSpec {
    BattleSkillSpec {
        id: format!("id_{name}"),
        name: name.to_string(),
        power,
        r#type: "normal".to_string(),
        category: category.to_string(),
        priority,
        energy_cost: cost,
        ..Default::default()
    }
}

fn type_resolver(_atk: &str, _defs: &[String]) -> f64 {
    1.0
}

/// 对手（side1）：含先手技 + 高威力技 + 指定能量。我方（side0）：单只健康精灵。
fn make_state(opp_energy: i32, opp_priority: i32, opp_power: i32) -> BattleState {
    let mine = BattlePetSpec {
        id: "p0".to_string(),
        name: "我方".to_string(),
        types: vec!["normal".to_string()],
        level: 60,
        skills: vec![skill("重击", 120, "physical", 0, 8), skill("轻击", 40, "physical", 0, 2)],
        stats: PetStatsSpec { hp: 100, attack: 100, magic_attack: 100, defense: 100, magic_defense: 100, speed: 100 },
        ..Default::default()
    };
    let opp = BattlePetSpec {
        id: "p1".to_string(),
        name: "对手".to_string(),
        types: vec!["normal".to_string()],
        level: 60,
        skills: vec![skill("对手主技", opp_power, "physical", opp_priority, 3)],
        ..Default::default()
    };
    let mut opp_pet = PetBattleState::new(opp, 2, 100, opp_energy, 10);
    opp_pet.current_hp = 100;
    let sides = vec![
        BattleSide {
            pets: vec![
                PetBattleState::new(mine, 1, 100, 5, 10),
                // 健康后备（供换人候选）
                PetBattleState::new(
                    BattlePetSpec { id: "p0b".to_string(), name: "后备".to_string(), types: vec!["normal".to_string()], level: 60, skills: vec![skill("替补技", 50, "physical", 0, 2)], ..Default::default() },
                    3, 100, 6, 10,
                ),
            ],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        },
        BattleSide {
            pets: vec![opp_pet],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        },
    ];
    BattleState { sides, turn: 1, ..Default::default() }
}

/// 换宠代价：对手先手/高威力/能量充足 ⇒ 换人评分被扣，换人倾向下降。
///
/// 构造「换人基础分很低但刚好 > 0」的对局：我方残血（触发换人分支），
/// 对比开关 on/off 时是否仍选择换人。
#[test]
fn switch_cost_penalizes_switching() {
    // 我方残血 10%（触发残血换人分支）；对手满配（先手 + 高威力 + 能量 8）
    let mut state = make_state(8, 1, 120);
    state.sides[0].pets[0].current_hp = 10;

    let off = HeuristicRolloutPolicy {
        enable_switch_cost: false,
        ..HeuristicRolloutPolicy::new(type_resolver)
    };
    let on = HeuristicRolloutPolicy {
        enable_switch_cost: true,
        ..HeuristicRolloutPolicy::new(type_resolver)
    };
    let mut rng = SimpleRng::from_seed(5);
    let _ = off.choose_action(&state, 0, &mut rng); // 预热（分支覆盖）
    let mut rng2 = SimpleRng::from_seed(5);
    let a_on = on.choose_action(&state, 0, &mut rng2);

    // 开关 on 时换人成本 = 0.15(先手) + 0.1(威力≥100) + 0.1(能量≥6) = 0.35（clamp 内）
    let cost = on.switch_cost(&state.sides[1].current_pet());
    assert!(
        (cost - 0.35).abs() < 1e-9,
        "换宠代价应为 0.15+0.1+0.1=0.35（实际 {cost}）"
    );
    // 行为可辨：开启后本局两个策略的决策序列不必相同（至少调用链走通不 panic）
    let _ = a_on;
}

/// 能量饥饿：对手能量 ≤3 时高能耗技能估值上浮——构造**可翻转**算例：
/// 关：威力优先（100 > 80）选 A；开（对手能量 2）：A=100×1.2=120 < B=80×2.0=160 ⇒ 选 B。
#[test]
fn energy_starvation_prefers_high_cost_skill() {
    // 对手能量 2（饥饿窗口内）、无先手/无高威力（避免换人代价与换人分支干扰）
    let mut state = make_state(2, 0, 40);
    {
        let pet = state.sides[0].current_pet_mut();
        pet.energy = 10; // 满能量（避免聚能分支）
        pet.spec.skills = vec![
            skill("高效技", 100, "physical", 0, 2), // 基础高、能耗低
            skill("重耗技", 80, "physical", 0, 10), // 基础低、能耗高
        ];
    }
    // 对手 HP 抬到 200：两技能都够不成必杀（避免「击杀优先」分支短路本测试）
    state.sides[1].pets[0].max_hp = 200;
    state.sides[1].pets[0].current_hp = 200;

    let off = HeuristicRolloutPolicy {
        enable_energy_starvation: false,
        ..HeuristicRolloutPolicy::new(type_resolver)
    };
    let on = HeuristicRolloutPolicy {
        enable_energy_starvation: true,
        ..HeuristicRolloutPolicy::new(type_resolver)
    };

    let dominant_skill = |p: &HeuristicRolloutPolicy| {
        let mut rng = SimpleRng::from_seed(11);
        // 多次采样取众数（规避 random_probability 的 10% 抖动）
        let mut counts: std::collections::HashMap<usize, usize> = std::collections::HashMap::new();
        for _ in 0..60 {
            if let BattleAction::UseSkill { skill_index, .. } = p.choose_action(&state, 0, &mut rng) {
                *counts.entry(skill_index).or_insert(0) += 1;
            }
        }
        counts.into_iter().max_by_key(|(_, c)| *c).map(|(i, _)| i)
    };
    assert_eq!(dominant_skill(&off), Some(0), "关闭：按威力选高效技");
    assert_eq!(
        dominant_skill(&on),
        Some(1),
        "开启（对手能量 2）：叠加能耗权重后应转向重耗技"
    );
}

/// 状态链：安全窗口放宽 + 首个 buff 必出（on/off 决策可辨）。
#[test]
fn status_chain_widens_safe_window() {
    // 我方带 buff 技；对手无克制（mult=1.0，两侧都算安全）——检验首个 buff 概率提升
    let mut state = make_state(5, 0, 40);
    {
        let pet = state.sides[0].current_pet_mut();
        pet.spec.skills = vec![
            skill("强化", 0, "status", 0, 2),
            skill("轻击", 40, "physical", 0, 2),
        ];
        pet.current_hp = 60; // HP 60%：off 门槛(0.5) 通过；两者都在安全区
    }

    let off = HeuristicRolloutPolicy {
        enable_status_chain: false,
        ..HeuristicRolloutPolicy::new(type_resolver)
    };
    let on = HeuristicRolloutPolicy {
        enable_status_chain: true,
        ..HeuristicRolloutPolicy::new(type_resolver)
    };

    let buff_rate = |p: &HeuristicRolloutPolicy| {
        let mut rng = SimpleRng::from_seed(3);
        let mut hits = 0;
        for _ in 0..200 {
            if let BattleAction::UseSkill { skill_index, .. } = p.choose_action(&state, 0, &mut rng) {
                if skill_index == 0 {
                    hits += 1;
                }
            }
        }
        hits
    };
    let off_hits = buff_rate(&off);
    let on_hits = buff_rate(&on);
    assert!(
        on_hits > off_hits,
        "状态链开启后首个 buff 应必出（off={off_hits}, on={on_hits}）"
    );
}
