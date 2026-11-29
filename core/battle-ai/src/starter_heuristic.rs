use std::collections::HashMap;

use crate::starter_selector::{StarterPetSpec, StarterSkillCategory, StarterSkillSpec};

/// 首发选择评分权重。
///
/// 这些权重控制各项评分在总评分中的占比。
#[derive(Debug, Clone)]
pub struct StarterScoreWeights {
    /// 进攻分权重：我方对敌方的伤害输出能力。
    pub offensive: f64,
    /// 防守分权重：我方承受敌方伤害的生存能力。
    pub defensive: f64,
    /// 覆盖率分权重：我方能针对多少敌方精灵（属性克制广度）。
    pub coverage: f64,
    /// 速度分权重：先手优势（决定输出/控制先后）。
    pub speed: f64,
}

impl StarterScoreWeights {
    pub const fn new(offensive: f64, defensive: f64, coverage: f64, speed: f64) -> Self {
        Self {
            offensive,
            defensive,
            coverage,
            speed,
        }
    }
}

impl Default for StarterScoreWeights {
    fn default() -> Self {
        Self {
            offensive: 0.35,
            defensive: 0.35,
            coverage: 0.15,
            speed: 0.15,
        }
    }
}

/// 单只精灵首发评分四维分量（ADR-032 首发分析呈现依据，均归一化 [0,1]）。
///
/// 与 [StarterScoreWeights] 四维一一对应；总分 = 各分量按权重加权。
#[derive(Debug, Clone, Copy, Default, PartialEq, serde::Serialize)]
pub struct StarterScoreBreakdown {
    /// 进攻分：我方对敌方阵容的平均最大伤害占比。
    pub offensive: f64,
    /// 防守分：1 - 敌方对我平均最大伤害占比（越高越耐打）。
    pub defensive: f64,
    /// 覆盖分：对敌方阵容 >1x 属性克制的比例。
    pub coverage: f64,
    /// 速度分：相对敌方平均速度（决定先手）。
    pub speed: f64,
}

/// softmax：评分 → 概率分布（温度控制集中度）。
///
/// 由 [StarterSelector] 采样与 FFI `starter_analysis`（ADR-032）共用，禁复制实现（L2-011）。
pub fn softmax_scores(scores: &HashMap<String, f64>, temp: f64) -> HashMap<String, f64> {
    if scores.is_empty() {
        return HashMap::new();
    }

    let temperature = if temp <= 0.0 { 1e-8 } else { temp };
    let max_val = scores.values().cloned().fold(f64::NEG_INFINITY, f64::max);
    let mut exp_sum = 0.0;
    let mut exp_map = HashMap::new();

    for (key, &score) in scores {
        let exp_val = ((score - max_val) / temperature).exp();
        exp_sum += exp_val;
        exp_map.insert(key.clone(), exp_val);
    }

    if exp_sum <= 0.0 {
        let uniform_prob = 1.0 / scores.len() as f64;
        return scores.keys().map(|k| (k.clone(), uniform_prob)).collect();
    }

    exp_map
        .into_iter()
        .map(|(k, v)| (k, v / exp_sum))
        .collect()
}

/// 首发选择评分器。
///
/// 核心方法 [compute_scores] 接收双方阵容，返回每只我方精灵的首发评分。
/// 评分基于多维伤害矩阵，包含进攻/防守/覆盖率/速度四个维度。
#[derive(Clone)]
pub struct StarterScorer {
    /// 属性克制解析器（与引擎使用相同的解析逻辑）。
    pub type_resolver: fn(&str, &[String]) -> f64,
    /// 评分权重配置。
    pub weights: StarterScoreWeights,
}

impl StarterScorer {
    pub fn new(type_resolver: fn(&str, &[String]) -> f64, weights: StarterScoreWeights) -> Self {
        Self {
            type_resolver,
            weights,
        }
    }

    /// 计算每只我方精灵的首发评分。
    ///
    /// 返回 Map<pet_id, score>，分数越高越适合首发。
    /// 所有评分已归一化到 [0, 1] 区间，便于 softmax 概率分布计算。
    pub fn compute_scores(
        &self,
        my_team: &[StarterPetSpec],
        enemy_team: &[StarterPetSpec],
    ) -> HashMap<String, f64> {
        // 委托 detailed 版本取总分，消除两份相同遍历逻辑（L2-011）。
        self.compute_scores_detailed(my_team, enemy_team)
            .into_iter()
            .map(|(k, (score, _))| (k, score))
            .collect()
    }

    /// 仅基于我方阵容计算首发评分（大师以下双盲场景）。
    pub fn compute_self_scores(&self, my_team: &[StarterPetSpec]) -> HashMap<String, f64> {
        let mut scores = HashMap::new();

        if my_team.is_empty() {
            return scores;
        }
        if my_team.len() == 1 {
            scores.insert(my_team[0].id.clone(), 1.0);
            return scores;
        }

        // 预计算队伍内速度范围（用于相对速度评分）
        let speeds: Vec<f64> = my_team.iter().map(|p| p.speed as f64).collect();
        let max_speed = speeds.iter().cloned().fold(f64::NEG_INFINITY, f64::max);
        let min_speed = speeds.iter().cloned().fold(f64::INFINITY, f64::min);
        let speed_range = (max_speed - min_speed).max(1.0);

        // 常见属性列表（用于覆盖率评分）
        let common_types = vec!["fire", "water", "grass", "electric", "normal"];

        for my_pet in my_team {
            scores.insert(
                my_pet.id.clone(),
                self.score_pet_self(my_pet, min_speed, speed_range, &common_types),
            );
        }

        scores
    }

    /// 评估单只精灵作为首发（仅我方阵容分析）的综合评分。
    fn score_pet_self(
        &self,
        my_pet: &StarterPetSpec,
        min_speed: f64,
        speed_range: f64,
        common_types: &[&str],
    ) -> f64 {
        // ── 速度先手优势：队伍内相对速度排名 ──
        let speed_norm = ((my_pet.speed as f64 - min_speed) / speed_range).clamp(0.0, 1.0);

        // ── 属性覆盖广度：对常见属性的克制面 ──
        let mut covered_types = 0;
        let mut total_type_mult = 0.0;
        let mut my_skill_types: Vec<String> = Vec::new();
        for skill in &my_pet.skills {
            if matches!(skill.category, StarterSkillCategory::Defense | StarterSkillCategory::Status) {
                continue;
            }
            if !my_skill_types.contains(&skill.skill_type) {
                my_skill_types.push(skill.skill_type.clone());
            }
        }

        for target_type in common_types {
            let mut best_mult = 0.0;
            for skill_type in &my_skill_types {
                let mult = (self.type_resolver)(skill_type, &[target_type.to_string()]);
                if mult > best_mult {
                    best_mult = mult;
                }
            }
            total_type_mult += best_mult;
            if best_mult > 1.0 {
                covered_types += 1;
            }
        }
        let coverage_score = covered_types as f64 / common_types.len() as f64;
        let type_advantage_score = (total_type_mult / common_types.len() as f64 / 2.0).clamp(0.0, 1.0);

        // ── 技能威力：最高伤害技能的威力 ──
        let mut max_power = 0;
        let mut has_damage_skill = false;
        for skill in &my_pet.skills {
            if matches!(skill.category, StarterSkillCategory::Defense | StarterSkillCategory::Status) {
                continue;
            }
            has_damage_skill = true;
            if skill.power > max_power {
                max_power = skill.power;
            }
        }
        let power_score = if has_damage_skill {
            (max_power as f64 / 80.0).clamp(0.0, 1.0)
        } else {
            0.3
        };

        // ── 生存能力：HP + 防御综合 ──
        let approx_hp = (my_pet.max_hp * 2 + 100) as f64;
        let avg_def = ((my_pet.defense + my_pet.magic_defense) / 2) as f64;
        let hp_score = (approx_hp / 600.0).clamp(0.0, 1.0);
        let def_score = (avg_def / 150.0).clamp(0.0, 1.0);
        let survival_score = hp_score * 0.5 + def_score * 0.5;

        // 加权综合评分（自我阵容分析专用权重）
        0.30 * speed_norm
            + 0.25 * coverage_score
            + 0.15 * type_advantage_score
            + 0.20 * power_score
            + 0.10 * survival_score
    }

    /// 计算评分 + 四维分量（总分与 [compute_scores] 完全一致；ADR-032 FFI `starter_analysis` 消费）。
    pub fn compute_scores_detailed(
        &self,
        my_team: &[StarterPetSpec],
        enemy_team: &[StarterPetSpec],
    ) -> HashMap<String, (f64, StarterScoreBreakdown)> {
        let mut scores = HashMap::new();

        // 预计算敌方平均速度（所有我方精灵共用）；
        // 非正值兜底为 1.0——缺省输入（speed 未填全 0）会除零产出 NaN，
        // 且 NaN 经 serde 序列化为 null 破坏契约（ADR-032 V5 容错路径实测教训）。
        let enemy_speeds: Vec<f64> = enemy_team.iter().map(|e| e.speed as f64).collect();
        let avg_enemy_speed = if enemy_speeds.is_empty() {
            1.0
        } else {
            (enemy_speeds.iter().sum::<f64>() / enemy_speeds.len() as f64).max(1.0)
        };

        for my_pet in my_team {
            let (score, breakdown) =
                self.score_pet_detailed(my_pet, enemy_team, avg_enemy_speed);
            scores.insert(my_pet.id.clone(), (score, breakdown));
        }

        scores
    }

    /// 评估单只精灵作为首发的综合评分与四维分量。
    ///
    /// 回退路径（全状态/防御技，无伤害技能）走 [type_based_score]，此时 coverage 恒 0。
    fn score_pet_detailed(
        &self,
        my_pet: &StarterPetSpec,
        enemy_team: &[StarterPetSpec],
        avg_enemy_speed: f64,
    ) -> (f64, StarterScoreBreakdown) {
        if enemy_team.is_empty() {
            return (0.5, StarterScoreBreakdown::default()); // 无敌方信息时中性评分
        }

        let mut offensive_sum = 0.0;
        let mut defensive_sum = 0.0;
        let mut coverage_count = 0;
        let mut has_damage_skill = false;

        for enemy_pet in enemy_team {
            // ── 进攻维度：我方对敌方的最大伤害百分比 ──
            let my_max_damage = self.max_damage_to(my_pet, enemy_pet);
            if my_max_damage > 0.0 {
                has_damage_skill = true;
            }
            let enemy_approx_hp = (enemy_pet.max_hp * 2 + 100) as f64;
            let damage_pct = (my_max_damage / enemy_approx_hp).clamp(0.0, 2.0);
            offensive_sum += damage_pct;

            // ── 防守维度：敌方对我的最大伤害百分比 ──
            let enemy_max_damage = self.max_damage_to(enemy_pet, my_pet);
            let my_approx_hp = (my_pet.max_hp * 2 + 100) as f64;
            let received_pct = (enemy_max_damage / my_approx_hp).clamp(0.0, 2.0);
            defensive_sum += received_pct;

            // ── 覆盖率维度：能否对该精灵造成 >1x 属性克制伤害 ──
            if self.best_type_multiplier(my_pet, enemy_pet) > 1.0 {
                coverage_count += 1;
            }
        }

        // 检查是否所有技能都是非伤害技能（状态/防御）
        if !has_damage_skill {
            return self.type_based_score(my_pet, enemy_team, avg_enemy_speed);
        }

        // 归一化各维度评分到 [0, 1]
        let offensive_score = (offensive_sum / enemy_team.len() as f64).clamp(0.0, 1.0);
        let defensive_score = 1.0 - (defensive_sum / enemy_team.len() as f64).clamp(0.0, 1.0);
        let coverage_score = coverage_count as f64 / enemy_team.len() as f64;
        let speed_score = ((my_pet.speed as f64 / avg_enemy_speed).clamp(0.1, 2.0) / 2.0).clamp(0.0, 1.0);

        let breakdown = StarterScoreBreakdown {
            offensive: offensive_score,
            defensive: defensive_score,
            coverage: coverage_score,
            speed: speed_score,
        };

        // 加权综合评分
        let total = self.weights.offensive * offensive_score
            + self.weights.defensive * defensive_score
            + self.weights.coverage * coverage_score
            + self.weights.speed * speed_score;
        (total, breakdown)
    }

    /// 计算攻击方对防守方的最大伤害估计值。
    fn max_damage_to(&self, attacker: &StarterPetSpec, defender: &StarterPetSpec) -> f64 {
        let mut max_damage = 0.0;
        for skill in &attacker.skills {
            if matches!(skill.category, StarterSkillCategory::Defense | StarterSkillCategory::Status) {
                continue;
            }
            let damage = self.estimate_damage(attacker, defender, skill);
            if damage > max_damage {
                max_damage = damage;
            }
        }
        max_damage
    }

    /// 估算技能伤害（简化版公式）。
    ///
    /// 公式：power * (atkStat / defStat) * typeMultiplier * stab * 0.5
    fn estimate_damage(
        &self,
        attacker: &StarterPetSpec,
        defender: &StarterPetSpec,
        skill: &StarterSkillSpec,
    ) -> f64 {
        let is_physical = matches!(skill.category, StarterSkillCategory::Physical);
        let atk_stat = if is_physical {
            attacker.attack as f64
        } else {
            attacker.magic_attack as f64
        };
        let def_stat = if is_physical {
            defender.defense as f64
        } else {
            defender.magic_defense as f64
        };

        // 属性克制倍率
        let mut defender_types = vec![defender.type1.clone()];
        if let Some(ref t2) = defender.type2 {
            defender_types.push(t2.clone());
        }
        let type_mult = (self.type_resolver)(&skill.skill_type, &defender_types);

        // STAB：本系技能加成 1.5x
        let stab = if skill.skill_type == attacker.type1
            || Some(&skill.skill_type) == attacker.type2.as_ref()
        {
            1.5
        } else {
            1.0
        };

        // 简化伤害公式
        skill.power as f64 * (atk_stat / def_stat.max(1.0)) * type_mult * stab * 0.5
    }

    /// 计算攻击方对防守方的最佳属性克制倍率。
    fn best_type_multiplier(&self, attacker: &StarterPetSpec, defender: &StarterPetSpec) -> f64 {
        let mut best_mult = 0.0;
        let mut defender_types = vec![defender.type1.clone()];
        if let Some(ref t2) = defender.type2 {
            defender_types.push(t2.clone());
        }
        for skill in &attacker.skills {
            if matches!(skill.category, StarterSkillCategory::Defense | StarterSkillCategory::Status) {
                continue;
            }
            let mult = (self.type_resolver)(&skill.skill_type, &defender_types);
            if mult > best_mult {
                best_mult = mult;
            }
        }
        best_mult
    }

    /// 纯属性克制评分（回退方案；分量口径：进攻/防守按克制面，速度同主路径，coverage 无意义置 0）。
    fn type_based_score(
        &self,
        my_pet: &StarterPetSpec,
        enemy_team: &[StarterPetSpec],
        avg_enemy_speed: f64,
    ) -> (f64, StarterScoreBreakdown) {
        let mut offensive_sum = 0.0;
        let mut defensive_sum = 0.0;

        for enemy_pet in enemy_team {
            let my_types = vec![
                my_pet.type1.clone(),
                my_pet.type2.clone().unwrap_or_default(),
            ]
            .into_iter()
            .filter(|t| !t.is_empty())
            .collect::<Vec<_>>();

            let enemy_types = vec![
                enemy_pet.type1.clone(),
                enemy_pet.type2.clone().unwrap_or_default(),
            ]
            .into_iter()
            .filter(|t| !t.is_empty())
            .collect::<Vec<_>>();

            // 我方精灵属性对敌方精灵的克制
            let mut best_offense = 1.0;
            for my_type in &my_types {
                let mult = (self.type_resolver)(my_type, &enemy_types);
                if mult > best_offense {
                    best_offense = mult;
                }
            }
            offensive_sum += (best_offense / 4.0).clamp(0.0, 1.0);

            // 敌方精灵属性对我方的克制（取反：越低越好）
            let mut best_defense = 1.0;
            for enemy_type in &enemy_types {
                let mult = (self.type_resolver)(enemy_type, &my_types);
                if mult > best_defense {
                    best_defense = mult;
                }
            }
            defensive_sum += 1.0 - (best_defense / 4.0).clamp(0.0, 1.0);
        }

        let offensive_score = offensive_sum / enemy_team.len() as f64;
        let defensive_score = defensive_sum / enemy_team.len() as f64;
        let speed_score = ((my_pet.speed as f64 / avg_enemy_speed).clamp(0.1, 2.0) / 2.0).clamp(0.0, 1.0);

        // 纯属性克制模式下，进攻和防守各占 40%，速度占 20%
        let total = 0.4 * offensive_score + 0.4 * defensive_score + 0.2 * speed_score;
        let breakdown = StarterScoreBreakdown {
            offensive: offensive_score,
            defensive: defensive_score,
            coverage: 0.0,
            speed: speed_score,
        };
        (total, breakdown)
    }
}