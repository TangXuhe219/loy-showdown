use std::collections::{HashMap, HashSet};

use battle_core::models::battle_action::BattleAction;

/// 操作层向博弈层输出的动作价值分布。
///
/// 携带确定性短路元数据，使博弈层可在不依赖操作层内部方法的前提下
/// 识别\"必杀/紧急换人\"场景。
#[derive(Debug, Clone)]
pub struct ActionValueDistribution {
    /// 动作 → 胜率估计，value ∈ [0,1]。
    pub action_to_value: HashMap<BattleAction, f64>,
    /// 可一击必杀的动作集合。
    pub kill_actions: HashSet<BattleAction>,
    /// 紧急换人动作集合。
    pub emergency_switch_actions: HashSet<BattleAction>,
}

impl ActionValueDistribution {
    pub fn new(
        action_to_value: HashMap<BattleAction, f64>,
        kill_actions: HashSet<BattleAction>,
        emergency_switch_actions: HashSet<BattleAction>,
    ) -> Self {
        Self {
            action_to_value,
            kill_actions,
            emergency_switch_actions,
        }
    }
}