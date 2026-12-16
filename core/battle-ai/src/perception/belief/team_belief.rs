use std::collections::{HashMap, HashSet};

use crate::rng::SimpleRng;

/// 队伍组成信念：P(enemy_team | observations)。
///
/// 分层：battle_ai 纯 Rust（无 IO），候选池先验（天梯使用率）由宿主 App 注入。
#[derive(Debug, Clone)]
pub struct TeamBelief {
    /// 队伍是否已知（大师以上 = true，直接返回已知队伍，不采样）。
    pub team_known: bool,
    /// 候选精灵池：species_id → 先验概率（天梯使用率，需归一化）。
    pub candidate_pool: HashMap<String, f64>,
    /// 已揭示的精灵（出场后加入）。
    revealed_species: HashSet<String>,
}

impl TeamBelief {
    pub fn new(
        candidate_pool: HashMap<String, f64>,
        team_known: bool,
        revealed_species: Option<HashSet<String>>,
    ) -> Self {
        assert!(
            !candidate_pool.is_empty() || team_known,
            "队伍未知时候选池不可为空"
        );
        Self {
            team_known,
            candidate_pool,
            revealed_species: revealed_species.unwrap_or_default(),
        }
    }

    /// 已揭示精灵集合（只读视图）。
    pub fn revealed_species(&self) -> &HashSet<String> {
        &self.revealed_species
    }

    /// 未揭示槽位数（6 只 - 已揭示数）。
    pub fn unrevealed_slots(&self) -> usize {
        6usize.saturating_sub(self.revealed_species.len())
    }

    /// 精灵出场：将该种类标记为已揭示概率（后验概率更新）。
    pub fn on_pet_revealed(&mut self, species_id: String) {
        self.revealed_species.insert(species_id);
    }

    /// 候选池后验概率：已揭示精灵概率确定（权重 1），未揭示按先验归一化。
    ///
    /// 实际实现效果：
    /// - 已揭示种类概率 = 1（确定在场）
    /// - 未揭示种类概率 ∝ 先验使用率（排除已揭示）
    /// - 返回归一化后的分布，供采样 / 权重计算
    pub fn candidate_probs(&self) -> HashMap<String, f64> {
        if self.team_known {
            return self.revealed_species.iter().map(|s| (s.clone(), 1.0)).collect();
        }

        let mut probs: HashMap<String, f64> = self
            .revealed_species
            .iter()
            .map(|s| (s.clone(), 1.0))
            .collect();

        let prior_total: f64 = self
            .candidate_pool
            .iter()
            .filter(|(k, _)| !self.revealed_species.contains(*k))
            .map(|(_, v)| v)
            .sum();

        if prior_total > 0.0 {
            for (key, &value) in &self.candidate_pool {
                if !self.revealed_species.contains(key) {
                    probs.insert(key.clone(), value / prior_total);
                }
            }
        }

        probs
    }

    /// 采样完整 6 只队伍（含已揭示 + 从候选池采样补足）。
    ///
    /// 返回按「已揭示在前、采样在后」排列的 species_id 列表；
    /// 候选池不足以补满 6 只时返回可填满的最大数量（不抛异常）。
    pub fn sample_team(&self, rng: &mut SimpleRng) -> Vec<String> {
        if self.team_known {
            return self.revealed_species.iter().cloned().collect();
        }

        let mut team: Vec<String> = self.revealed_species.iter().cloned().collect();
        let mut pool: Vec<&String> = self
            .candidate_pool
            .keys()
            .filter(|s| !self.revealed_species.contains(*s))
            .collect();

        // 随机打乱候选池（Fisher-Yates shuffle）
        for i in (1..pool.len()).rev() {
            let j = rng.gen_index(i + 1);
            pool.swap(i, j);
        }

        for s in pool {
            if team.len() >= 6 {
                break;
            }
            team.push(s.clone());
        }

        team
    }
}