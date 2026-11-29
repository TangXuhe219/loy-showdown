/// 首发选择策略。
///
/// 控制首发精灵选择时的决策算法。
/// 不同档位 AI 使用不同策略，模拟不同段位的首发选择行为。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StarterStrategy {
    /// 我方阵容最短路径分析（大师以下双盲场景）。
    SelfAnalysis,
    /// 多维伤害矩阵 + 混合策略概率分布（大师以上）。
    DamageMatrix,
}

/// AI 付费等级。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum AiGrade {
    /// 免费层：本地轻量 AI。
    /// 1-2 秒搜索，单 world，纯随机 rollout。
    /// 不使用对手建模。成本 ≈ 0（本地算力）。
    Free,
    /// 标准付费层：云端 MCTS + 对手建模。
    /// 3-5 秒搜索，3 world ISMCTS，启发式 rollout。
    /// 使用 ExperienceDB 对手建模。成本可控。
    Standard,
    /// 精英层：最大化搜索算力，无成本控制。
    /// 15 秒搜索，8 world ISMCTS，启发式 rollout。
    /// 用于本地 PVE 对战，提供最强 AI 对手体验。
    Elite,
}

/// AI 算力配置。
#[derive(Debug, Clone)]
pub struct AiConfig {
    /// 付费等级。
    pub grade: AiGrade,
    /// 搜索时间上限（毫秒）。
    pub time_limit_ms: u64,
    /// Possible world 数量。
    pub world_count: usize,
    /// 是否使用启发式 rollout。
    pub use_heuristic_rollout: bool,
    /// 是否使用对手建模。
    pub use_opponent_model: bool,
    /// Rollout 最大回合数。
    pub max_rollout_turns: u32,
    /// 启发式 rollout 的随机概率。
    pub random_probability: f64,
    /// 混合采样的模型概率。
    pub model_probability: f64,
    /// MLP 估值截断深度（默认 4）。
    pub mlp_cutoff_depth: u32,
    /// MLP 叶子批推理大小（默认 1 = 逐叶评估）。
    pub value_net_batch_size: usize,
    /// 首发选择策略。
    pub starter_strategy: StarterStrategy,
    /// 是否启用能量饥饿管理。
    pub enable_energy_starvation: bool,
    /// 是否启用状态链预测。
    pub enable_status_chain: bool,
    /// 是否启用换宠代价评估。
    pub enable_switch_cost: bool,
}

impl AiConfig {
    /// 档位数值口径（2026-09-25 批3 收编，**零行为变更**）：
    ///
    /// `time_limit_ms` / `max_rollout_turns` 与生产既有口径逐值一致
    ///（原 `boundary-common::snapshot::grade_config` 的 (2000,1500)/(800,600)/(200,200)
    /// 三者同源；此处收编为本文件单点，`grade_config` 改为从本表派生）。
    /// 旧值（Free 2000ms/30、Standard 5000/60、Elite 15000/100）是未接线的
    /// PC 级想象值，从未生效，已按生产口径收敛。
    ///
    /// 仍**未接线**的维度（保留设计意图，待 ADR-059 V8 / 价值网灰度）：
    /// `world_count`（ISMCTS，搜索器已就绪于 `IsmctsAgent`）、
    /// `value_net_batch_size` / `mlp_cutoff_depth`（价值网批量推理）、
    /// `starter_strategy`（首发策略，[battle_ai::starter_selector] 待接）。

    /// 免费层配置。
    pub const FREE: AiConfig = AiConfig {
        grade: AiGrade::Free,
        time_limit_ms: 200,
        world_count: 1,
        use_heuristic_rollout: false,
        use_opponent_model: false,
        max_rollout_turns: 200,
        random_probability: 0.1,
        model_probability: 0.7,
        mlp_cutoff_depth: 4,
        value_net_batch_size: 1,
        starter_strategy: StarterStrategy::SelfAnalysis,
        enable_energy_starvation: false,
        enable_status_chain: false,
        enable_switch_cost: false,
    };

    /// 标准付费层配置。
    pub const STANDARD: AiConfig = AiConfig {
        grade: AiGrade::Standard,
        time_limit_ms: 800,
        world_count: 3,
        use_heuristic_rollout: true,
        use_opponent_model: true,
        max_rollout_turns: 600,
        random_probability: 0.1,
        model_probability: 0.7,
        mlp_cutoff_depth: 4,
        value_net_batch_size: 8,
        starter_strategy: StarterStrategy::DamageMatrix,
        enable_energy_starvation: false,
        enable_status_chain: false,
        enable_switch_cost: false,
    };

    /// 精英层配置（本地 PVE 最强 AI）。
    pub const ELITE: AiConfig = AiConfig {
        grade: AiGrade::Elite,
        time_limit_ms: 2000,
        world_count: 8,
        use_heuristic_rollout: true,
        use_opponent_model: true,
        max_rollout_turns: 1500,
        random_probability: 0.03,
        model_probability: 0.85,
        mlp_cutoff_depth: 4,
        value_net_batch_size: 32,
        starter_strategy: StarterStrategy::DamageMatrix,
        enable_energy_starvation: true,
        enable_status_chain: true,
        enable_switch_cost: true,
    };

    /// 根据 [grade] 获取默认配置。
    pub fn for_grade(grade: AiGrade) -> Self {
        match grade {
            AiGrade::Free => Self::FREE,
            AiGrade::Standard => Self::STANDARD,
            AiGrade::Elite => Self::ELITE,
        }
    }
}

/// 根据 world_count 计算各 world 的权重。
///
/// - world_count=1：[1.0]
/// - world_count=3：[0.4, 0.3, 0.3]
/// - world_count>3：World 0-2 各 0.2，额外 world 均分剩余 0.4
pub fn compute_world_weights(world_count: usize) -> Vec<f64> {
    if world_count <= 1 {
        return vec![1.0];
    }
    if world_count == 2 {
        return vec![0.6, 0.4];
    }
    if world_count == 3 {
        return vec![0.4, 0.3, 0.3];
    }
    // world_count > 3：前 3 个各 0.2，剩余均分 0.4
    let extra_count = world_count - 3;
    let extra_weight = 0.4 / extra_count as f64;
    let mut weights = vec![0.2, 0.2, 0.2];
    weights.extend(std::iter::repeat(extra_weight).take(extra_count));
    weights
}