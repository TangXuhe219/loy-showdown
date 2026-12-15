//! 校准臂（ADR-486 Batch B）：种子态 MCTS 搜索并记录每决策「局势分」根节点基线。
//!
//! ## 当前实际实现效果
//! - 机体：`MctsAgent`（随机对手采样 + 启发式 rollout + 关前置启发式 + 根层全铺），
//!   种子态迭代预算 = `iterations`；`search_with_stats_for_display` 返回根层动作统计
//!   与根节点回传均值 `baseline`（己方视角 [0,1] 的局面估值，**不是校准后的胜率**）。
//! - 动作选择：根层统计里挑 `Q` 最高者（同 Q 比访问数、再比 `action_id` 字典序），
//!   与 `advisor_eval::run_mcts_eval` 的 oracle 排序口径一致；每次成功产出统计记一条
//!   `CalibDecisionRecord`（turn / side / baseline / chosen_q / legal_actions / action_id）。
//! - 只用于隐藏信息池的校准数据采集（`self_cal_mcts_100`）；不参与产品建议路径，不改
//!   既有 `ProbeAgent`/三档行为。
//! - 确定性：同一 `seed` + 状态序列下逐值一致（MctsAgent 内部 seed/turn/call 派生）。
//!
//! 合规：✅ L1-001 / L1-016（复用 MctsAgent，不造第二套搜索）/ L1-018 / L1-019。

use std::collections::HashMap;

use serde::{Deserialize, Serialize};

use battle_ai::deep_advisor::action_id_for;
use battle_ai::mcts_agent::{ActionStats, MctsAgent};
use battle_ai::opponent_sampler::RandomOpponentSampler;
use battle_ai::rollout_policy::HeuristicRolloutPolicy;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

use crate::runner::default_type_resolver;

/// 单次决策的校准观测（对决结束后由隐藏池评估侧按局汇总）。
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct CalibDecisionRecord {
    pub turn: i32,
    pub side: usize,
    /// 根节点回传均值（「局势分」，己方视角 [0,1]）；None = 本次无真实统计。
    pub baseline: Option<f64>,
    /// 所选动作的根层 Q（无统计时 None）。
    pub chosen_q: Option<f64>,
    pub legal_actions: usize,
    pub chosen_action_id: Option<String>,
}

/// 校准专用 MCTS 机体。
pub struct CalibMctsAgent {
    pub inner: MctsAgent,
    pub records: Vec<CalibDecisionRecord>,
}

impl CalibMctsAgent {
    /// 构造：`iterations` 为种子态迭代预算（缺省见隐藏池配置），`rollout_turns` 为 rollout 深度。
    pub fn new(iterations: u32, rollout_turns: u32) -> Self {
        let mut inner = MctsAgent::new(
            Box::new(RandomOpponentSampler::new()),
            Some(Box::new(HeuristicRolloutPolicy::new(default_type_resolver))),
            0,
            rollout_turns.max(1),
            default_type_resolver,
        )
        .with_seed(0)
        .without_frontier_heuristics();
        inner.seeded_iteration_budget = iterations.max(1);
        Self {
            inner,
            records: Vec::new(),
        }
    }

    pub fn set_seed(&mut self, seed: Option<u64>) {
        self.inner.set_seed(seed);
    }

    /// 清空已采集记录（每局开始前由调用方决定；正常一局一个实例）。
    pub fn take_records(&mut self) -> Vec<CalibDecisionRecord> {
        std::mem::take(&mut self.records)
    }

    /// 搜索并记录：返回与既有 MCTS 相同语义的动作，同时保存根节点基线。
    pub fn search(&mut self, state: &BattleState, side_idx: usize) -> Option<BattleAction> {
        let (stats, baseline) = self.inner.search_with_stats_for_display(state, side_idx)?;
        let mut ranked: Vec<(BattleAction, ActionStats)> = stats
            .into_iter()
            .filter(|(_, s)| s.visits > 0)
            .collect();
        ranked.sort_by(|(a, sa), (b, sb)| {
            let qa = if sa.visits > 0 {
                sa.total_reward / f64::from(sa.visits)
            } else {
                0.0
            };
            let qb = if sb.visits > 0 {
                sb.total_reward / f64::from(sb.visits)
            } else {
                0.0
            };
            qb.total_cmp(&qa)
                .then_with(|| sb.visits.cmp(&sa.visits))
                .then_with(|| action_id_for(a).cmp(&action_id_for(b)))
        });
        let legal_actions = ranked.len();
        let chosen = ranked.first().map(|(a, _)| a.clone());
        let chosen_q = ranked.first().map(|(_, s)| {
            if s.visits > 0 {
                s.total_reward / f64::from(s.visits)
            } else {
                0.0
            }
        });
        self.records.push(CalibDecisionRecord {
            turn: state.turn,
            side: side_idx,
            baseline,
            chosen_q,
            legal_actions,
            chosen_action_id: chosen.as_ref().map(action_id_for),
        });
        chosen
    }
}

/// 供测试/调用方从根层统计选最优动作（与 `CalibMctsAgent::search` 同口径）。
#[allow(dead_code)]
pub fn pick_best_from_stats(
    stats: &HashMap<BattleAction, ActionStats>,
) -> Option<(BattleAction, f64)> {
    stats
        .iter()
        .filter(|(_, s)| s.visits > 0)
        .max_by(|(a, sa), (b, sb)| {
            let qa = sa.total_reward / f64::from(sa.visits);
            let qb = sb.total_reward / f64::from(sb.visits);
            qa.total_cmp(&qb)
                .then_with(|| sa.visits.cmp(&sb.visits))
                .then_with(|| action_id_for(b).cmp(&action_id_for(a)))
        })
        .map(|(a, s)| {
            (
                a.clone(),
                s.total_reward / f64::from(s.visits.max(1)),
            )
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::pet_battle_state::PetBattleState;

    fn state() -> BattleState {
        let skill = |name: &str, power: i32| BattleSkillSpec {
            name: name.to_string(),
            power,
            r#type: "normal".to_string(),
            category: "physical".to_string(),
            energy_cost: 1,
            ..Default::default()
        };
        let pet = |name: &str, skills: Vec<BattleSkillSpec>| {
            let spec = BattlePetSpec {
                name: name.to_string(),
                skills,
                ..Default::default()
            };
            PetBattleState {
                spec,
                current_hp: 200,
                max_hp: 200,
                energy: 10,
                energy_cap: 10,
                ..Default::default()
            }
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![
                        pet("我方A", vec![skill("撞击", 40), skill("猛击", 50)]),
                        pet("我方B", vec![skill("撞击", 40)]),
                    ],
                    current_idx: 0,
                    lives: 2,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![
                        pet("敌方A", vec![skill("水枪", 40)]),
                        pet("敌方B", vec![skill("撞击", 40)]),
                    ],
                    current_idx: 0,
                    lives: 2,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        }
    }

    #[test]
    fn deterministic_and_records_baseline() {
        let s = state();
        let run = || {
            let mut a = CalibMctsAgent::new(20, 3);
            a.set_seed(Some(42));
            let pick = a.search(&s, 0).expect("有合法动作");
            let recs = a.take_records();
            (action_id_for(&pick), recs)
        };
        let (p1, r1) = run();
        let (p2, r2) = run();
        assert_eq!(p1, p2, "同 seed 同状态动作必须逐值一致");
        assert_eq!(r1, r2, "同 seed 同状态记录必须逐值一致");
        assert_eq!(r1.len(), 1);
        assert!(r1[0].legal_actions >= 2);
        assert!(r1[0].baseline.is_some(), "根层全铺后应产出根节点基线");
        let b = r1[0].baseline.unwrap();
        assert!((0.0..=1.0).contains(&b), "基线在 [0,1]");
        assert!(r1[0].chosen_action_id.is_some());
    }
}
