//! TeamBelief 单测补白（2026-09-25 七组件专项批1：此前 0 测试；该组件挂
//! ADR-014 P1 扩展，消费端未移植）。
//!
//! 覆盖：已揭示后验确定、未知队按先验归一化采样补满 6 只、采样确定性、
//! 候选池非空断言契约。
use std::collections::{HashMap, HashSet};

use battle_ai::perception::belief::team_belief::TeamBelief;
use battle_ai::rng::SimpleRng;

fn pool() -> HashMap<String, f64> {
    let mut m = HashMap::new();
    m.insert("sp_a".to_string(), 0.5);
    m.insert("sp_b".to_string(), 0.3);
    m.insert("sp_c".to_string(), 0.2);
    m
}

/// 已揭示精灵在候选概率中权重确定（1.0）；未知队按先验归一化。
#[test]
fn candidate_probs_revealed_then_prior_normalized() {
    let mut belief = TeamBelief::new(pool(), false, None);
    assert_eq!(belief.unrevealed_slots(), 6, "初始未知 6 槽");
    belief.on_pet_revealed("sp_a".to_string());
    assert_eq!(belief.unrevealed_slots(), 5, "揭示一只后剩 5 槽");

    let probs = belief.candidate_probs();
    assert_eq!(probs.get("sp_a"), Some(&1.0), "已揭示概率确定为 1");
    // 未揭示候选按先验归一化（池内其他种类，和 ≈ 1 - 1.0*1 已揭示权重后仍为概率域）
    let b = probs.get("sp_b").copied().unwrap_or(0.0);
    let c = probs.get("sp_c").copied().unwrap_or(0.0);
    assert!(b > 0.0 && c > 0.0, "未揭示候选应保有先验概率");
    assert!(b > c, "先验高者概率应更高（0.3 > 0.2）");
}

/// 队伍已知：候选概率仅含已揭示种类、采样即已揭示集合。
#[test]
fn known_team_short_circuits() {
    let mut revealed = HashSet::new();
    revealed.insert("sp_x".to_string());
    let belief = TeamBelief::new(HashMap::new(), true, Some(revealed));
    let probs = belief.candidate_probs();
    assert_eq!(probs.len(), 1);
    assert_eq!(probs.get("sp_x"), Some(&1.0));

    let mut rng = SimpleRng::from_seed(7);
    let team = belief.sample_team(&mut rng);
    assert_eq!(team, vec!["sp_x".to_string()], "已知队采样 = 已揭示集合");
}

/// 未知队采样：候选池不足 6 时返回可填最大数（不抛异常）、含已揭示、
/// 同种子逐位一致；池足够时补满 6 只。
#[test]
fn sample_team_fills_up_to_pool_and_is_deterministic() {
    let mut belief = TeamBelief::new(pool(), false, None);
    belief.on_pet_revealed("sp_a".to_string());

    let mut rng_a = SimpleRng::from_seed(20260925);
    let a = belief.sample_team(&mut rng_a);
    let mut rng_b = SimpleRng::from_seed(20260925);
    let b = belief.sample_team(&mut rng_b);
    assert_eq!(a, b, "同种子采样应逐位一致");
    // 池仅 3 种（含已揭示 1）⇒ 最多 3 只（契约：不足时返回可填最大数，不抛异常）
    assert_eq!(a.len(), 3, "池不足 6 时应返回可填最大数（实际 {}）", a.len());
    assert!(a.contains(&"sp_a".to_string()), "采样应包含已揭示种类");
    assert!(
        a.iter().all(|s| pool().contains_key(s)),
        "采样种类应来自候选池"
    );

    // 池足够（≥6 种）→ 补满 6 只
    let mut big = HashMap::new();
    for i in 0..8 {
        big.insert(format!("sp_{i}"), 1.0 / 8.0);
    }
    let belief_big = TeamBelief::new(big, false, None);
    let mut rng_c = SimpleRng::from_seed(11);
    assert_eq!(
        belief_big.sample_team(&mut rng_c).len(),
        6,
        "池足够时应补满 6 只"
    );
}
