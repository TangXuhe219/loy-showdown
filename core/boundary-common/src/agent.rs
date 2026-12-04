// MCTS Agent 构造（共享单点）
//
// 历史：ffi / wasm 各有一份逐字相同的 build_mcts_agent（算力档位 + 克制
// 解析器注入）。本模块为唯一实现（L2-011）。
//
// 2026-09-25 七组件专项批2b：rollout 策略由「恒 None（随机）」改为**按档位**注入
// HeuristicRolloutPolicy——Free 保持随机（算力最省），Standard 启用启发式 rollout，
// Elite 额外开启能量饥饿/状态链/换宠代价三开关（取值见 `AiConfig` 三档预设）。
// 快照搜索与会话态搜索共用本函数，故两条链路一致。

/// 构造 MCTS Agent（搜索算力由 [ai_grade] 决定，属性克制解析器与 damage-core
/// 全类型表一致，rollout 策略按档位取启发式）。
pub fn build_mcts_agent(ai_grade: &str) -> battle_ai::MctsAgent {
    let (time_ms, max_turns) = crate::snapshot::grade_config(ai_grade);
    battle_ai::MctsAgent::new(
        Box::new(battle_ai::RandomOpponentSampler),
        build_rollout_policy(ai_grade),
        time_ms,
        max_turns,
        |attack: &str, defend_types: &[String]| crate::parse::type_multiplier(attack, defend_types),
    )
}

/// 按档位构造 rollout 策略（[battle_ai::ai_config::AiConfig] 三档预设为档位语义真相源）。
///
/// - Free：`use_heuristic_rollout = false` → `None`（MctsAgent 内部退化为随机 rollout）
/// - Standard：启发式 rollout（三开关均关）
/// - Elite：启发式 rollout + 能量饥饿 / 状态链 / 换宠代价三开关
pub fn build_rollout_policy(
    ai_grade: &str,
) -> Option<Box<dyn battle_ai::rollout_policy::RolloutPolicy>> {
    let config = battle_ai::ai_config::AiConfig::for_grade(grade_of(ai_grade));
    if !config.use_heuristic_rollout {
        return None;
    }
    let mut policy = battle_ai::rollout_policy::HeuristicRolloutPolicy::new(
        |attack: &str, defend_types: &[String]| crate::parse::type_multiplier(attack, defend_types),
    );
    policy.enable_energy_starvation = config.enable_energy_starvation;
    policy.enable_status_chain = config.enable_status_chain;
    policy.enable_switch_cost = config.enable_switch_cost;
    Some(Box::new(policy))
}

/// 档位字符串 → [battle_ai::ai_config::AiGrade]（未知/空 → Standard，与
/// [`crate::snapshot::grade_config`] 的缺省口径一致）。
///
/// ADR-453 D11（2026-12-03 用户拍板）：付费点不在 LLM，LLM 体验必须保证；
/// `Free` 只作显式降级，未知/空档位不得静默落 Free。
fn grade_of(ai_grade: &str) -> battle_ai::ai_config::AiGrade {
    match ai_grade {
        "Elite" => battle_ai::ai_config::AiGrade::Elite,
        "Free" => battle_ai::ai_config::AiGrade::Free,
        _ => battle_ai::ai_config::AiGrade::Standard,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_ai::ai_config::{AiConfig, AiGrade};

    /// 档位 → rollout 策略存在性（Free 随机 / Standard 与 Elite 启发式）。
    #[test]
    fn rollout_policy_by_grade() {
        assert!(build_rollout_policy("Free").is_none(), "Free 档应为随机 rollout");
        assert!(build_rollout_policy("").is_some(), "未知档位缺省 Standard");
        assert!(build_rollout_policy("Standard").is_some(), "Standard 应启用启发式");
        assert!(build_rollout_policy("Elite").is_some(), "Elite 应启用启发式");
    }

    /// Elite 三开关开启、Standard 关闭（与 AiConfig 预设一致）——接线取值的契约锁。
    #[test]
    fn elite_enables_three_switches() {
        let elite = AiConfig::for_grade(grade_of("Elite"));
        assert!(elite.enable_energy_starvation);
        assert!(elite.enable_status_chain);
        assert!(elite.enable_switch_cost);
        let standard = AiConfig::for_grade(grade_of("Standard"));
        assert!(!standard.enable_energy_starvation);
        assert!(!standard.enable_status_chain);
        assert!(!standard.enable_switch_cost);
        assert!(standard.use_heuristic_rollout);
        let free = AiConfig::for_grade(AiGrade::Free);
        assert!(!free.use_heuristic_rollout);
    }

    /// 档位算力口径单点真相源（批3 收编）：`grade_config` 必须与 `AiConfig` 逐值一致
    /// ——防两处再分叉（历史教训：grade_config 与 AiConfig 数字全面分叉）。
    #[test]
    fn grade_config_derives_from_ai_config() {
        for (grade, expect) in [
            ("Elite", (2000u64, 1500u32)),
            ("Standard", (800, 600)),
            ("Free", (200, 200)),
            ("", (800, 600)), // 未知档缺省 Standard（ADR-453 D11）
        ] {
            let got = crate::snapshot::grade_config(grade);
            assert_eq!(got, expect, "档位 {grade} 算力口径漂移");
            let cfg = AiConfig::for_grade(match grade {
                "Elite" => AiGrade::Elite,
                "Free" => AiGrade::Free,
                _ => AiGrade::Standard,
            });
            assert_eq!(
                (cfg.time_limit_ms, cfg.max_rollout_turns),
                expect,
                "AiConfig 与 grade_config 应逐值一致（单点真相源）"
            );
        }
    }
}
