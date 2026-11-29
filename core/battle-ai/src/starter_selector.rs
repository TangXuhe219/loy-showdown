use std::collections::HashMap;

use crate::rng::SimpleRng;

use crate::ai_config::StarterStrategy;
use crate::starter_heuristic::{StarterScoreWeights, StarterScorer};

/// 首发评估器：对一组 (我方首发, 敌方首发) 运行短模拟，返回我方胜率估算。
///
/// [my_form_id] 我方首发精灵 ID，[opp_form_id] 敌方首发精灵 ID。
/// 返回 [0,1] 胜率估算。
/// 由调用方提供（需要 battle_state_initializer 等应用层能力）。
pub type StarterEvaluator = fn(my_form_id: &str, opp_form_id: &str) -> f64;

/// 首发选择器。
///
/// 核心入口 [select_starter] 接收双方阵容，返回选中的首发精灵 ID。
/// P0 阶段使用 [StarterStrategy::DamageMatrix] 策略：
/// 多维伤害矩阵评分 → softmax 概率分布 → 随机采样。
pub struct StarterSelector {
    /// 属性克制解析器（与引擎使用相同的解析逻辑）。
    pub type_resolver: fn(&str, &[String]) -> f64,
    /// 首发选择策略。
    pub strategy: StarterStrategy,
    /// 首发评估器（P1 短模拟用）。
    ///
    /// 为 None 时回退到 P0 启发式评分。
    pub starter_evaluator: Option<StarterEvaluator>,
    /// softmax 温度参数，控制概率分布的集中程度。
    pub temperature: f64,
    /// 评分权重配置。
    pub weights: StarterScoreWeights,
}

impl StarterSelector {
    pub fn new(
        type_resolver: fn(&str, &[String]) -> f64,
        strategy: StarterStrategy,
        starter_evaluator: Option<StarterEvaluator>,
        temperature: f64,
        weights: StarterScoreWeights,
    ) -> Self {
        Self {
            type_resolver,
            strategy,
            starter_evaluator,
            temperature,
            weights,
        }
    }

    /// 选择首发精灵，返回 pet_id。
    ///
    /// 根据 [strategy] 选择不同的决策策略：
    /// - [StarterStrategy::SelfAnalysis]：随机选择（模拟大师以下双盲场景）
    /// - [StarterStrategy::DamageMatrix]：多维伤害矩阵 + softmax 采样
    pub fn select_starter(
        &self,
        my_team: &[StarterPetSpec],
        enemy_team: &[StarterPetSpec],
        rng: &mut SimpleRng,
    ) -> String {
        if my_team.len() == 1 {
            return my_team[0].id.clone();
        }

        // P1 短模拟：枚举 (s,o) 组合，用 starter_evaluator 评估
        if let Some(evaluator) = self.starter_evaluator {
            if !enemy_team.is_empty() {
                return self.select_by_short_simulation(my_team, enemy_team, evaluator);
            }
        }

        if matches!(self.strategy, StarterStrategy::SelfAnalysis) || enemy_team.is_empty() {
            let probs = self.compute_self_probability_distribution(my_team);
            return self.sample(&probs, rng);
        }

        let probs = self.compute_probability_distribution(my_team, enemy_team);
        self.sample(&probs, rng)
    }

    /// P1 短模拟选择：枚举 (s,o) 组合，用 [starter_evaluator] 评估。
    fn select_by_short_simulation(
        &self,
        my_team: &[StarterPetSpec],
        enemy_team: &[StarterPetSpec],
        evaluator: StarterEvaluator,
    ) -> String {
        let opp_count = enemy_team.len();
        let opp_prob = 1.0 / opp_count as f64;

        let mut best_starter: Option<String> = None;
        let mut best_score = f64::NEG_INFINITY;

        for my_pet in my_team {
            let mut total_value = 0.0;
            for opp_pet in enemy_team {
                let value = evaluator(&my_pet.id, &opp_pet.id);
                total_value += opp_prob * value;
            }
            if total_value > best_score {
                best_score = total_value;
                best_starter = Some(my_pet.id.clone());
            }
        }

        best_starter.unwrap_or_else(|| my_team[0].id.clone())
    }

    /// 从概率分布中采样一个 pet_id。
    fn sample(&self, probs: &HashMap<String, f64>, rng: &mut SimpleRng) -> String {
        let r: f64 = rng.next_f64();
        let mut cum_prob = 0.0;
        let pet_ids: Vec<&String> = probs.keys().collect();
        for pet_id in &pet_ids {
            cum_prob += probs[*pet_id];
            if r <= cum_prob {
                return (*pet_id).clone();
            }
        }
        // 浮点精度兜底：返回最后一个
        pet_ids.last().unwrap().to_string()
    }

    /// 计算每只精灵的首发概率分布（仅我方阵容分析）。
    fn compute_self_probability_distribution(
        &self,
        my_team: &[StarterPetSpec],
    ) -> HashMap<String, f64> {
        let scorer = StarterScorer::new(self.type_resolver, self.weights.clone());
        let scores = scorer.compute_self_scores(my_team);
        crate::starter_heuristic::softmax_scores(&scores, self.temperature)
    }

    /// 计算每只精灵的首发概率分布。
    fn compute_probability_distribution(
        &self,
        my_team: &[StarterPetSpec],
        enemy_team: &[StarterPetSpec],
    ) -> HashMap<String, f64> {
        let scorer = StarterScorer::new(self.type_resolver, self.weights.clone());
        let scores = scorer.compute_scores(my_team, enemy_team);
        crate::starter_heuristic::softmax_scores(&scores, self.temperature)
    }
}

/// 首发选择用的精灵规格（简化版，对应 proto.PetSpec）。
#[derive(Debug, Clone)]
pub struct StarterPetSpec {
    /// 精灵 ID。
    pub id: String,
    /// 速度种族值。
    pub speed: i32,
    /// 攻击种族值。
    pub attack: i32,
    /// 魔法攻击种族值。
    pub magic_attack: i32,
    /// 防御种族值。
    pub defense: i32,
    /// 魔法防御种族值。
    pub magic_defense: i32,
    /// 最大 HP。
    pub max_hp: i32,
    /// 属性1。
    pub type1: String,
    /// 属性2（可选）。
    pub type2: Option<String>,
    /// 技能列表。
    pub skills: Vec<StarterSkillSpec>,
}

/// 首发选择用的技能规格（简化版）。
#[derive(Debug, Clone)]
pub struct StarterSkillSpec {
    /// 技能属性。
    pub skill_type: String,
    /// 技能威力。
    pub power: i32,
    /// 技能类别。
    pub category: StarterSkillCategory,
}

/// 技能类别（简化版）。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StarterSkillCategory {
    Physical,
    Magical,
    Defense,
    Status,
}