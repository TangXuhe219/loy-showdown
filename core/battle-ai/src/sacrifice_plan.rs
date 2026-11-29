//! ADR-244 D4②（可验证的第一步）：**牺牲计划枚举**。
//!
//! 用户 2026-10-31 原话：「有时候需要**活切一个丝血的送掉**，然后通过强制阵亡换上
//! 另一个精灵」——这类跨回合计划此前**结构上不可表达**（阵亡点搜索终止）。本模块
//! 不做搜索树改造（树内决策节点需在节点里存「被打断回合的原始动作对」，另行实施），
//! 而是把这类计划**显式枚举 + 引擎真值模拟**：
//!
//! ```text
//! 计划 = (本回合主动换上 A) → 对手行动 → A 阵亡 → 强制补位接 B
//! ```
//!
//! 对每个 `(A, B)` 组合：克隆状态 → 执行本回合（我方 = 换 A，对手 = 最高威力技能，
//! 确定性对抗口径）→ 强制补位时**指定接 B** → 用与会话同源的价值网评估局面。
//! 只返回「A 确实阵亡」的计划（否则不叫牺牲），并按胜率降序。
//!
//! 诚实边界：
//! - 对手动作 = **最高威力技能**（1 层对抗近似，不是对手模型/均衡）；
//! - 估值 = 价值网单点前向（不是 rollout/MCTS 深搜）；
//! - 无价值网 ⇒ 返回空（**不编胜率**，L1-019）。
//!
//! 合规：✅ L1-003 / L1-016（规则在 Rust，前端只展示）、L1-018（引擎真值）、
//! L1-019（近似显式声明）、L2-004（纯函数可脱平台单测）。

use battle_core::engine::battle_engine::BattleEngine;
use battle_core::engine::legal_action_generator::LegalActionGenerator;
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;

use crate::forced_switch::{pick_highest_hp, step_turn_resolving};
use crate::value_network::StateValueEvaluator;

/// 一条牺牲计划。
#[derive(Debug, Clone, PartialEq)]
pub struct SacrificePlan {
    /// 主动换上「送掉」的替补索引。
    pub sacrifice_index: usize,
    /// 该替补阵亡后接位的替补索引。
    pub successor_index: usize,
    /// 计划完成后的局面胜率（价值网，我方视角）。
    pub win_rate: f64,
}

/// 对手动作（确定性对抗近似）：合法动作里**威力最高**的 UseSkill；无则共鸣。
///
/// 为什么不用 `OpponentSampler`：采样需要会话的敌方倾向后验（本模块是脱离会话的
/// 纯函数）；而且牺牲计划的评估天然希望「对手打出威胁」，取最高威力是保守口径。
fn deterministic_opp_action(state: &BattleState, opp_side: usize) -> BattleAction {
    let generator = LegalActionGenerator;
    let actions = generator.generate_actions(state, opp_side);
    let Some(side) = state.sides.get(opp_side) else {
        return BattleAction::ResonanceOnly;
    };
    let runtime = battle_core::engine::runtime_skills_for_side(state, opp_side);
    let mut best: Option<(i32, usize)> = None;
    for action in actions {
        let BattleAction::UseSkill { skill_index, .. } = action else { continue };
        let power = side
            .pets
            .get(side.current_idx)
            .and_then(|p| {
                p.skill_replacements
                    .as_ref()
                    .and_then(|r| r.get(&(skill_index as i32)))
            })
            .map(|s| s.power)
            .or_else(|| runtime.get(skill_index).map(|s| s.power))
            .unwrap_or(0);
        best = match best {
            Some((bp, _)) if bp >= power => best,
            _ => Some((power, skill_index)),
        };
    }
    match best {
        Some((_, index)) => BattleAction::UseSkill {
            skill_index: index,
            use_resonance: false,
            skill_choice: None,
        },
        None => BattleAction::ResonanceOnly,
    }
}


/// 交互口径引擎（`auto_switch=false`）：阵亡时**暂停**等驱动层选人。
///
/// 必须与实机交互会话（wasm/FFI 的 `FaintHandler{auto_switch:false}`）一致——
/// 默认引擎是 `auto_switch=true`，会自己按 `alive_indices[0]` 补位，
/// 暂停永不发生，「指定接位」也就无从生效（本模块曾因此产出 0 条计划）。
fn interactive_engine() -> BattleEngine {
    use battle_core::abilities::trait_aware_hooks::TraitAwareHooks;
    use battle_core::abilities::trait_registry::TraitRegistry;
    use battle_core::engine::FaintHandler;
    let mut handler = FaintHandler::new(Box::new(TraitAwareHooks::new(
        TraitRegistry::default_registry(),
    )));
    handler.auto_switch = false;
    BattleEngine::new(None, Some(handler), |_atk: &str, _defs: &[String]| 1.0)
}

/// 枚举牺牲计划（见模块文档）。`max_plans` 为返回上限（按胜率降序截断）。
///
/// 无价值网 / 无替补 / 对手无法行动 ⇒ 返回空。**任何情况下都不返回估算胜率**。
pub fn enumerate_sacrifice_plans(
    state: &BattleState,
    my_side: usize,
    evaluator: Option<&StateValueEvaluator>,
    max_plans: usize,
) -> Vec<SacrificePlan> {
    let Some(evaluator) = evaluator else {
        return Vec::new();
    };
    let mirror = BattleEngine::new(None, None, |_atk: &str, _defs: &[String]| 1.0);
    let _ = &mirror; // 占位：引擎实例按计划逐个构建（无状态，构建廉价）
    let opp_side = 1 - my_side;
    let Some(my) = state.sides.get(my_side) else {
        return Vec::new();
    };
    let sacrifices: Vec<usize> = (0..my.pets.len())
        .filter(|&i| i != my.current_idx && my.pets[i].is_active_combatant())
        .collect();
    if sacrifices.is_empty() {
        return Vec::new();
    }
    // 接位候选 = 除牺牲候选外的存活替补（含本回合前的场下其余精灵）。
    let mut plans: Vec<SacrificePlan> = Vec::new();
    for &a in &sacrifices {
        let successors: Vec<usize> = sacrifices.iter().copied().filter(|&i| i != a).collect();
        // 若没有其它替补，接位只能是「本回合换下的原出战」（它还活着时才可能）。
        let mut candidates = successors.clone();
        if candidates.is_empty() {
            candidates.push(my.current_idx);
        }
        for &b in &candidates {
            let mut st = state.clone();
            if st.winner.is_some() {
                return plans;
            }
            // 本回合：我方换 A 上场（主动换人，占用本回合动作）。
            let my_action = BattleAction::SwitchPet { pet_index: a, use_resonance: false };
            let opp_action = deterministic_opp_action(&st, opp_side);
            let (a0, a1) = if my_side == 0 {
                (my_action, opp_action)
            } else {
                (opp_action, my_action)
            };
            // 强制补位时**指定接 B**（这就是「透过强制阵亡换 B」的表达）。
            let chooser = |s: &BattleState, side: usize, alive: &[usize]| -> usize {
                if side == my_side && alive.contains(&b) {
                    b
                } else {
                    pick_highest_hp(s, side, alive)
                }
            };
            let engine = interactive_engine();
            // 准备阶段（传动/回合开始特性）：阵亡则由引擎判负或暂停，交解析器处理。
            if engine.execute_pre_action(&mut st) {
                continue; // 已分胜负：该计划无意义
            }
            let _ = crate::forced_switch::resolve_pre_action_pause(&engine, &mut st, chooser);
            if st.winner.is_some() {
                continue;
            }
            step_turn_resolving(&engine, &mut st, a0, a1, chooser);
            if st.winner.is_some() {
                continue;
            }
            // 只保留「A 确实阵亡」的计划——否则不是牺牲。
            let a_died = st
                .sides
                .get(my_side)
                .and_then(|s| s.pets.get(a))
                .map(|p| p.fainted)
                .unwrap_or(false);
            if !a_died {
                continue;
            }
            // 接位必须是 B（若被规则拒绝/其它宠顶替，则该计划无效）。
            let landed = st
                .sides
                .get(my_side)
                .map(|s| s.current_idx == b)
                .unwrap_or(false);
            if !landed {
                continue;
            }
            let win_rate = evaluator.evaluate_state(&st, my_side);
            plans.push(SacrificePlan {
                sacrifice_index: a,
                successor_index: b,
                win_rate,
            });
        }
    }
    plans.sort_by(|x, y| y.win_rate.partial_cmp(&x.win_rate).unwrap_or(std::cmp::Ordering::Equal));
    plans.truncate(max_plans.max(1));
    plans
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::pet_battle_state::PetBattleState;
    use super::test_support_const_net::ConstNet;

    fn mk_pet(name: &str, hp: i32, max_hp: i32, power: i32) -> PetBattleState {
        use battle_core::models::battle_pet_spec::PetStatsSpec;
        let spec = BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: vec!["normal".to_string()],
            // 真实量级数值：攻击/防御非 0，否则伤害公式恒 0，饵打不死（测试会误判）
            stats: PetStatsSpec {
                hp: max_hp,
                attack: 200,
                magic_attack: 200,
                defense: 80,
                magic_defense: 80,
                speed: 100,
            },
            skills: vec![BattleSkillSpec {
                id: format!("{name}-skill"),
                name: "重击".to_string(),
                power,
                r#type: "normal".to_string(),
                category: "physical".to_string(),
                energy_cost: 0,
                ..Default::default()
            }],
            ..Default::default()
        };
        let mut pet = PetBattleState::new(spec, 1, max_hp, 10, 10);
        pet.current_hp = hp;
        pet
    }

    /// 我方：出战「主力」+ 替补「丝血饵」+「接位者」；对手 1 只高威力（能把饵打死）。
    fn state_with_fragile_bench() -> BattleState {
        let my = BattleSide {
            pets: vec![
                mk_pet("主力", 300, 300, 10),
                mk_pet("丝血饵", 20, 300, 10),
                mk_pet("接位者", 280, 300, 30),
            ],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        let opp = BattleSide {
            pets: vec![mk_pet("对手", 300, 300, 120)],
            current_idx: 0,
            lives: 4,
            ..Default::default()
        };
        BattleState {
            sides: vec![my, opp],
            turn: 4,
            ..Default::default()
        }
    }

    /// 无价值网 ⇒ 空（不编胜率）。
    #[test]
    fn no_evaluator_yields_no_plans() {
        let state = state_with_fragile_bench();
        assert!(enumerate_sacrifice_plans(&state, 0, None, 5).is_empty());
    }

    /// 核心能力：换丝血饵送掉 → 强制阵亡接位者 必须出现在计划里。
    #[test]
    fn sacrifice_then_successor_is_enumerated() {
        let state = state_with_fragile_bench();
        let net = ConstNet(0.5);
        let ev = StateValueEvaluator::new(Box::new(net), None);
        let plans = enumerate_sacrifice_plans(&state, 0, Some(&ev), 8);
        assert!(!plans.is_empty(), "应至少产出一条牺牲计划");
        let hit = plans
            .iter()
            .find(|p| p.sacrifice_index == 1 && p.successor_index == 2);
        assert!(hit.is_some(), "缺少「换丝血饵(1) → 接接位者(2)」计划: {plans:?}");
    }
}

// 让测试能构造一个恒定价值网（仅在测试编译期需要）
#[cfg(test)]
pub(crate) mod test_support_const_net {
    use crate::value_network::ValueNetClient;

    pub struct ConstNet(pub f64);
    impl ValueNetClient for ConstNet {
        fn evaluate(&self, _features: &[f64]) -> f64 {
            self.0
        }
        fn evaluate_batch(&self, features_batch: &[Vec<f64>]) -> Vec<f64> {
            vec![self.0; features_batch.len()]
        }
    }
}
