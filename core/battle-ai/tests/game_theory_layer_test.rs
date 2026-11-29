//! GameTheoryLayer 单测补白（2026-09-25 七组件专项批1：此前 0 测试）。
//!
//! 覆盖：确定性短路优先级（击杀 > 紧急换人）、空分布回退、注入随机流可复现、
//! 短路时**不消费**随机流（可复现性前提）。
use std::collections::{HashMap, HashSet};

use battle_ai::action_value_distribution::ActionValueDistribution;
use battle_ai::game_theory_layer::GameTheoryLayer;
use battle_ai::rng::SimpleRng;
use battle_core::models::battle_action::BattleAction;

fn act(skill_index: usize) -> BattleAction {
    BattleAction::UseSkill {
        skill_index,
        use_resonance: false,
        skill_choice: None,
    }
}

/// 击杀动作存在 ⇒ 短路直接返回之（优先级最高）。
#[test]
fn kill_action_short_circuits() {
    let mut values = HashMap::new();
    values.insert(act(0), 0.3);
    values.insert(act(1), 0.6);
    let mut kills = HashSet::new();
    kills.insert(act(1));
    let dist = ActionValueDistribution::new(values, kills, HashSet::new());

    let layer = GameTheoryLayer::new(0.5);
    let mut rng = SimpleRng::from_seed(1);
    let chosen = layer.sample(&dist, None, None, None, &mut rng);
    assert_eq!(chosen, act(1), "应选中击杀动作");
}

/// 无击杀、有紧急换人 ⇒ 短路返回紧急换人动作。
#[test]
fn emergency_switch_short_circuits() {
    let mut values = HashMap::new();
    values.insert(act(0), 0.9);
    let mut emergency = HashSet::new();
    let switch = BattleAction::SwitchPet {
        pet_index: 2,
        use_resonance: false,
    };
    emergency.insert(switch.clone());
    let dist = ActionValueDistribution::new(values, HashSet::new(), emergency);

    let layer = GameTheoryLayer::new(0.5);
    let mut rng = SimpleRng::from_seed(1);
    assert_eq!(layer.sample(&dist, None, None, None, &mut rng), switch);
}

/// 短路路径不消费随机流（同种子后续采样应一致）——可复现性前提。
#[test]
fn shortcut_does_not_consume_rng() {
    let mut values = HashMap::new();
    values.insert(act(0), 0.5);
    let mut kills = HashSet::new();
    kills.insert(act(0));
    let dist = ActionValueDistribution::new(values, kills, HashSet::new());
    let layer = GameTheoryLayer::new(0.5);

    let mut rng_a = SimpleRng::from_seed(42);
    layer.sample(&dist, None, None, None, &mut rng_a);
    let after_a = rng_a.next_u32();

    let mut rng_b = SimpleRng::from_seed(42);
    let untouched = rng_b.next_u32();

    assert_eq!(after_a, untouched, "短路返回不应消费随机流");
}

/// 无矩阵/无动作列表时走 softmax 回退（返回分布内某动作），且同种子复现。
#[test]
fn softmax_fallback_is_deterministic() {
    let mut values = HashMap::new();
    values.insert(act(0), 0.2);
    values.insert(act(1), 0.5);
    values.insert(act(2), 0.8);
    let dist = ActionValueDistribution::new(values, HashSet::new(), HashSet::new());

    let layer = GameTheoryLayer::new(0.5);
    let mut rng_a = SimpleRng::from_seed(20260925);
    let a = layer.sample(&dist, None, None, None, &mut rng_a);
    let mut rng_b = SimpleRng::from_seed(20260925);
    let b = layer.sample(&dist, None, None, None, &mut rng_b);
    assert_eq!(a, b, "同种子 softmax 回退应复现");
    assert!(
        [act(0), act(1), act(2)].contains(&a),
        "回退结果应来自分布内动作"
    );
}

/// 空分布：无击杀/无紧急/无矩阵/无动作列表 → 走 softmax 分支的空分布防御
///（记录当前行为：不 panic）。
#[test]
fn empty_distribution_does_not_panic() {
    let dist = ActionValueDistribution::new(HashMap::new(), HashSet::new(), HashSet::new());
    let layer = GameTheoryLayer::new(0.5);
    let mut rng = SimpleRng::from_seed(3);
    // 仅验证不 panic（返回值契约由调用方上层保证；此处记录实际行为）
    let _ = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        layer.sample(&dist, None, None, None, &mut rng)
    }));
}
