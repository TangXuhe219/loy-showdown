use battle_core::models::battle_action::BattleAction;

use crate::action_value_distribution::ActionValueDistribution;
use crate::rng::SimpleRng;

/// 混合策略采样器（算法工具，纯函数式）。
///
/// softmax(value/temperature) → 按概率采样；不持有 RNG。
/// 用于大状态空间（>2 动作）的混合策略近似。
#[derive(Clone)]
pub struct MixedStrategySampler;

impl MixedStrategySampler {
    pub const fn new() -> Self {
        Self
    }

    /// 从动作价值分布中按 softmax 概率采样一个动作。
    ///
    /// [dist] 操作层产出的动作价值分布。
    /// [rng] 随机数生成器。
    /// [temperature] 温度参数，控制探索强度。
    pub fn sample(
        &self,
        dist: &ActionValueDistribution,
        rng: &mut SimpleRng,
        temperature: f64,
    ) -> BattleAction {
        if dist.action_to_value.is_empty() {
            panic!("ActionValueDistribution 不能为空");
        }

        // softmax 转换为概率分布
        let probs = self.softmax_sample(&dist.action_to_value, temperature);

        // 按概率采样。
        // 确定性（2026-09-25 批3 修复）：先按稳定键排序再累积——HashMap 迭代序
        // 跨进程随机，直接遍历会使「roll → 动作」映射不可复现（决策层确定性缺口）。
        let mut ordered: Vec<(&BattleAction, &f64)> = probs.iter().collect();
        ordered.sort_by(|a, b| Self::action_sort_key(a.0).cmp(&Self::action_sort_key(b.0)));
        let roll: f64 = rng.next_f64();
        let mut cumulative = 0.0;
        for (action, prob) in ordered.iter() {
            cumulative += **prob;
            if roll < cumulative {
                return (*action).clone();
            }
        }

        // 浮点误差兜底：返回排序后最后一个动作（确定性）
        ordered
            .last()
            .map(|(a, _)| (*a).clone())
            .expect("probs 不应为空")
    }

    /// 动作的稳定排序键（确定性采样用；`Debug` 形态覆盖全部变体字段）。
    fn action_sort_key(a: &BattleAction) -> String {
        format!("{:?}", a)
    }

    /// softmax 函数：将评分转换为概率分布。
    fn softmax_sample(
        &self,
        scores: &std::collections::HashMap<BattleAction, f64>,
        temperature: f64,
    ) -> std::collections::HashMap<BattleAction, f64> {
        if scores.is_empty() {
            return std::collections::HashMap::new();
        }

        let temp = if temperature <= 0.0 { 1e-8 } else { temperature };
        let max_val = scores
            .values()
            .cloned()
            .fold(f64::NEG_INFINITY, f64::max);
        let mut exp_sum = 0.0;
        let mut exp_map = std::collections::HashMap::new();

        for (action, &score) in scores {
            let exp_val = ((score - max_val) / temp).exp();
            exp_sum += exp_val;
            exp_map.insert(action.clone(), exp_val);
        }

        if exp_sum <= 0.0 {
            // 兜底：均匀分布
            let uniform_prob = 1.0 / scores.len() as f64;
            return scores
                .keys()
                .map(|a| (a.clone(), uniform_prob))
                .collect();
        }

        exp_map
            .into_iter()
            .map(|(a, v)| (a, v / exp_sum))
            .collect()
    }
}