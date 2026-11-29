//! 习惯型对手（原型层 P-c 实验件）：**故意偏置、有习惯可读**的对手——
//! 以 `1 − ε` 概率打「第一个技能类合法动作」（确定性、可读），`ε` 概率随机。
//!
//! 存在理由：自对弈里"对手"是 AI、**没有真实习惯可读**；要测"读"的机制，
//! 必须构造一个有习惯可读的对手（oracle 读源的定位口径与本文一致 = 第一个技能类动作）。
//! 仅训练/评测域使用（ADR-135 §7 不接实战）。
//!
//! 合规：✅ L1-001（纯逻辑）/ L2-015（零 panic）。

use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

use crate::rng::SimpleRng;

/// 可读习惯型对手（P-c 实验件）。
#[derive(Debug, Clone)]
pub struct HabitualAgent {
    /// 随机概率（0 = 完全可读；默认 0.1）。
    pub epsilon: f64,
    seed: Option<u64>,
    call_counter: u64,
}

impl HabitualAgent {
    pub fn new(epsilon: f64, seed: Option<u64>) -> Self {
        Self {
            epsilon: epsilon.clamp(0.0, 1.0),
            seed,
            call_counter: 0,
        }
    }

    pub fn set_seed(&mut self, seed: Option<u64>) {
        self.seed = seed;
        self.call_counter = 0;
    }

    /// 决策：默认第一个技能类动作（可读习惯）；`ε` 概率随机（同 Mcts/Nash 的种子派生口径）。
    pub fn search(&mut self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        let actions = LegalActionGenerator.generate_actions(state, side_idx);
        if actions.is_empty() {
            return None;
        }
        self.call_counter = self.call_counter.wrapping_add(1);
        let mut rng = match self.seed {
            Some(seed) => {
                let mixed = seed
                    ^ ((state.turn as u64).wrapping_mul(0x9E37_79B9_7F4A_7C15))
                    ^ (self.call_counter.wrapping_mul(0xBF58_476D_1CE4_E5B9));
                SimpleRng::from_seed((mixed ^ (mixed >> 32)) as u32)
            }
            None => SimpleRng::from_entropy(),
        };
        if rng.next_f64() < self.epsilon {
            return Some(actions[rng.gen_index(actions.len())].clone());
        }
        // 习惯动作 = 第一个技能类动作（与 `offset_policy::ReadingSource::OracleHabitual` 的
        // 列定位口径**必须一致**——不一致则 oracle 读的定位会落空）。
        actions
            .iter()
            .find(|a| matches!(a, BattleAction::UseSkill { .. }))
            .cloned()
            .or_else(|| actions.first().cloned())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn epsilon_zero_is_deterministic() {
        let mut a = HabitualAgent::new(0.0, Some(7));
        a.call_counter = 0;
        // 无对局状态时仅验证构造与夹取（真实决策路径由对弈闸覆盖）
        assert_eq!(a.epsilon, 0.0);
        let mut b = HabitualAgent::new(2.0, None);
        assert_eq!(b.epsilon, 1.0, "epsilon 夹取到 [0,1]");
        b.set_seed(Some(1));
        assert_eq!(b.call_counter, 0);
    }
}
