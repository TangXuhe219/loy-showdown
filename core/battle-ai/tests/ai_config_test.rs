//! AiConfig 单测补白（2026-09-25 七组件专项批1：此前 0 测试）。
//!
//! 覆盖：三档常量与 for_grade 一致性、档位单调性（算力递增）、世界权重表契约。
use battle_ai::ai_config::{compute_world_weights, AiConfig, AiGrade};

/// for_grade 与三档常量一一对应。
#[test]
fn for_grade_matches_presets() {
    assert_eq!(AiConfig::for_grade(AiGrade::Free).grade, AiGrade::Free);
    assert_eq!(AiConfig::for_grade(AiGrade::Standard).grade, AiGrade::Standard);
    assert_eq!(AiConfig::for_grade(AiGrade::Elite).grade, AiGrade::Elite);
    assert_eq!(AiConfig::for_grade(AiGrade::Free).time_limit_ms, AiConfig::FREE.time_limit_ms);
    assert_eq!(
        AiConfig::for_grade(AiGrade::Elite).world_count,
        AiConfig::ELITE.world_count
    );
}

/// 档位单调性：算力（时限/世界数/rollout 回合）随档位递增；对手建模信度亦递增。
#[test]
fn grade_strength_is_monotonic() {
    let (f, s, e) = (AiConfig::FREE, AiConfig::STANDARD, AiConfig::ELITE);
    assert!(f.time_limit_ms < s.time_limit_ms, "时限应递增");
    assert!(s.time_limit_ms < e.time_limit_ms);
    assert!(f.world_count <= s.world_count, "世界数应非降");
    assert!(s.world_count <= e.world_count);
    assert!(f.max_rollout_turns < s.max_rollout_turns, "rollout 回合应递增");
    assert!(s.max_rollout_turns < e.max_rollout_turns);
    // 对手建模信度（model_probability）随档位增强
    assert!(f.model_probability <= s.model_probability);
    assert!(s.model_probability <= e.model_probability);
    // Free 档不启用启发式 rollout / 对手建模
    assert!(!f.use_heuristic_rollout);
    assert!(!f.use_opponent_model);
    assert!(s.use_heuristic_rollout && s.use_opponent_model);
}

/// 世界权重表契约：各档和为 1、长度 = world_count、非负。
#[test]
fn world_weights_sum_to_one() {
    for count in 1..=8usize {
        let w = compute_world_weights(count);
        assert_eq!(w.len(), count, "权重数应等于 world_count（count={count}）");
        let sum: f64 = w.iter().sum();
        assert!(
            (sum - 1.0).abs() < 1e-9,
            "权重和应为 1（count={count}, sum={sum}）"
        );
        assert!(w.iter().all(|v| *v >= 0.0), "权重非负");
    }
    // 具体档位值（iswcts 三世界标准型）
    assert_eq!(compute_world_weights(1), vec![1.0]);
    assert_eq!(compute_world_weights(3), vec![0.4, 0.3, 0.3]);
}
