//! 1v1 **完整对决模拟**（「常见配置 + 引擎推演」对位问答的引擎侧执行器）。
//!
//! ## 与 [`super::SimulatedEstimator`] 的区别（勿混用）
//! - 估算器只跑**最多 3 回合**并返回「防守方累计伤害 / 折算击杀回合数」——用于对位列表的
//!   精度升级，**不判胜负**；
//! - 本模块跑到**分出胜负**或规则回合上限（[`crate::models::match_format::RULE_MAX_TURNS`]），
//!   返回胜者、实际回合数、双方剩余 HP —— 用于「A 能不能打过 B」这类需要结论的对位问答。
//!
//! ## 实际实现效果（口径必须随结果一起转述）
//! - 输入是调用方已构好的 `BattleState`（常见配置：性格 / 个体 / 四技能，见服务端
//!   `duel_build`），本模块只负责推进引擎，**不做取数、不做随机采样**；
//! - 双方行动策略 = **确定性启发式**：每回合选「期望伤害最高且能量足够」的攻击技能
//!   （`power × 克制倍率 × 攻防比`，多段技按段数计），无可用攻击技能时用「聚能」。
//!   这**不是**玩家决策或 MCTS——是「双方都按最优攻击打」的对照推演，结论应表述为
//!   「模拟结果」而非「真实胜率」；
//! - `rng_seed` 由调用方设置（默认 0 = 固定种子，暴击/同速先后可复现）；同输入同结果。
//!
//! ## 暂停恢复
//! 与估算器逐条同构：回合前阵亡换人 → 首个存活替补（不消耗回合）；回合内换人 / 技能重选 /
//! 分支进化方向（选第 0 项）→ 处理后重放本回合；内循环设安全上限防病态死循环。

use crate::engine::battle_engine::{BattleEngine, TypeEffectivenessResolverFn};
use crate::models::battle_action::BattleAction;
use crate::models::battle_state::BattleState;

use super::{first_attack_action, handle_paused_switch, MAX_RESUME_ITERATIONS};

/// 1v1 模拟默认回合上限：直接取规则上限（50，ADR-298 D1）。
///
/// 超过该回合数引擎会在 `execute_pre_action` 内按生命格 / HP 比例判定胜负，
/// 因此本模块无需自己造一个更小的上限（造小了会把「打不完」误报成平局）。
pub const DUEL_MAX_TURNS: i32 = crate::models::match_format::RULE_MAX_TURNS;

/// 完整对决模拟结果。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DuelOutcome {
    /// 胜者侧索引（0 = 先手方 / 1 = 后手方）；`None` = 未分胜负（病态暂停或超上限仍未判）。
    pub winner: Option<usize>,
    /// 实际推进的回合数。
    pub turns: i32,
    /// 双方当前（结束时）HP，索引同 `sides`。
    pub hp_left: [i32; 2],
    /// 双方最大 HP（用于换算剩余百分比）。
    pub max_hp: [i32; 2],
    /// 是否因回合上限结束（true 时 `winner` 可能由生命格/HP 比例裁出）。
    pub timed_out: bool,
}

impl DuelOutcome {
    /// 某侧剩余 HP 百分比（0..100，保留一位小数）。
    pub fn hp_percent(&self, side: usize) -> f64 {
        let hp = self.hp_left.get(side).copied().unwrap_or(0);
        let max = self.max_hp.get(side).copied().unwrap_or(0).max(1);
        (hp as f64 / max as f64 * 1000.0).round() / 10.0
    }
}

/// 运行完整 1v1 对决模拟。
///
/// `state` 会被就地推进。返回 `None` 表示无法模拟（缺边 / 任一方无技能）——
/// 调用方应如实说明「模拟不可用」，不得编造胜负。
pub fn simulate_duel(
    state: &mut BattleState,
    type_resolver: TypeEffectivenessResolverFn,
) -> Option<DuelOutcome> {
    simulate_duel_with_limit(state, type_resolver, DUEL_MAX_TURNS)
}

/// 带显式回合上限的 [`simulate_duel`]（测试用；生产走规则上限）。
pub fn simulate_duel_with_limit(
    state: &mut BattleState,
    type_resolver: TypeEffectivenessResolverFn,
    max_turns: i32,
) -> Option<DuelOutcome> {
    if state.sides.len() < 2 {
        return None;
    }
    let engine = BattleEngine::new(None, None, type_resolver);
    let mut turns_run: i32 = 0;

    while turns_run < max_turns {
        // 回合开始：已分胜负 / 规则回合上限 → 结束
        if engine.execute_pre_action(state) {
            break;
        }
        // 回合前阵亡-换人暂停：首个存活替补，不消耗回合
        if handle_paused_switch(state) {
            continue;
        }

        let action0 = best_attack_action(state, 0, type_resolver)?;
        let action1 = best_attack_action(state, 1, type_resolver)?;
        let mut winner = engine.execute_turn(state, action0.clone(), action1.clone());

        // 回合内暂停恢复：换人 / 技能重选 / 分支进化方向 → 处理后重放本回合
        let mut guard = 0;
        while winner.is_none() && state.winner.is_none() {
            guard += 1;
            if guard > MAX_RESUME_ITERATIONS {
                // 病态状态（暂停反复产生）：中止，交由调用方如实说明
                return None;
            }
            if handle_paused_switch(state) {
                winner = engine.execute_turn(state, action0.clone(), action1.clone());
                continue;
            }
            if state.needs_skill_reselection {
                winner = engine.execute_turn(state, action0.clone(), action1.clone());
                continue;
            }
            let need_evolution_choice = state
                .pending_evolution_direction
                .as_ref()
                .map(|d| d.choice.is_none())
                .unwrap_or(false);
            if need_evolution_choice {
                if let Some(d) = state.pending_evolution_direction.as_mut() {
                    d.choice = Some(0);
                }
                winner = engine.execute_turn(state, action0.clone(), action1.clone());
                continue;
            }
            break;
        }

        turns_run += 1;
        if winner.is_some() || state.winner.is_some() {
            break;
        }
    }

    let final_winner = state.winner.or_else(|| {
        // 内循环 break 但未写 winner：极少数病态态；按双方 HP 百分比兜底不猜胜负
        None
    });
    let timed_out = final_winner.is_none() && state.turn > DUEL_MAX_TURNS;
    let mut hp_left = [0, 0];
    let mut max_hp = [0, 0];
    for (i, side) in state.sides.iter().take(2).enumerate() {
        hp_left[i] = side.current_pet().current_hp.max(0);
        max_hp[i] = side.current_pet().max_hp.max(1);
    }

    Some(DuelOutcome {
        winner: final_winner,
        turns: turns_run,
        hp_left,
        max_hp,
        timed_out,
    })
}

/// 选「期望伤害最高的可用攻击技能」；无可用攻击技能 → 聚能兜底。
///
/// 评分 = `power × max_hits × 克制倍率 × (攻/防)`，priority 只作为同分加分项
/// （先手收益存在但不是主目标——本模拟不是 MCTS）。
fn best_attack_action(
    state: &BattleState,
    side_idx: usize,
    type_resolver: TypeEffectivenessResolverFn,
) -> Option<BattleAction> {
    let side = state.sides.get(side_idx)?;
    let pet = side.current_pet();
    let defender = state.sides.get(1 - side_idx)?.current_pet();
    if pet.spec.skills.is_empty() {
        return None;
    }

    let mut best: Option<(f64, usize)> = None;
    for (i, skill) in pet.spec.skills.iter().enumerate() {
        let is_attack = skill.category == "physical" || skill.category == "magical";
        if !is_attack || pet.energy < skill.energy_cost {
            continue;
        }
        let eff = type_resolver(&skill.r#type, &defender.spec.types);
        let hits = skill.max_hits.unwrap_or(1).max(1) as f64;
        let offense = if skill.category == "physical" {
            pet.spec.stats.attack as f64
        } else {
            pet.spec.stats.magic_attack as f64
        };
        let defense = if skill.category == "physical" {
            defender.spec.stats.defense as f64
        } else {
            defender.spec.stats.magic_defense as f64
        };
        let ratio = offense / defense.max(1.0);
        // priority 同分加分：先手在单挑里确实能改变结果，但权重小于一发伤害差
        let score = skill.power as f64 * hits * eff * ratio + skill.priority as f64 * 5.0;
        if best.map(|(s, _)| score > s).unwrap_or(true) {
            best = Some((score, i));
        }
    }

    if let Some((_, index)) = best {
        return Some(BattleAction::UseSkill {
            skill_index: index,
            use_resonance: false,
            skill_choice: None,
        });
    }

    // 无可用攻击技能：沿用估算器口径（优先聚能，其次末位技能）
    first_attack_action(state, side_idx)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_state::Weather;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn flat_resolver(_attack: &str, _defenders: &[String]) -> f64 {
        1.0
    }

    #[test]
    fn duel_runs_until_winner_or_rule_limit() {
        let mut state = create_test_battle_state();
        let outcome = simulate_duel(&mut state, flat_resolver).expect("应能完成模拟");
        assert!(outcome.turns >= 1, "至少推演一个回合，实际 {}", outcome.turns);
        assert!(
            outcome.turns <= DUEL_MAX_TURNS,
            "不得超过规则回合上限，实际 {}",
            outcome.turns
        );
        assert!(
            outcome.winner.is_some() || outcome.timed_out,
            "结束时应分出胜负或明确超时（不得静默无结论）"
        );
    }

    #[test]
    fn duel_is_deterministic_for_same_input() {
        let mut a = create_test_battle_state();
        let mut b = create_test_battle_state();
        let ea = simulate_duel(&mut a, flat_resolver).unwrap();
        let eb = simulate_duel(&mut b, flat_resolver).unwrap();
        assert_eq!(ea, eb, "同输入应产出同结果（固定种子、无采样）");
    }

    #[test]
    fn finished_state_yields_zero_turns() {
        let mut state = create_test_battle_state();
        state.winner = Some(0);
        let outcome = simulate_duel(&mut state, flat_resolver).unwrap();
        assert_eq!(outcome.turns, 0);
        assert_eq!(outcome.winner, Some(0));
    }

    #[test]
    fn hp_percent_is_bounded() {
        let mut state = create_test_battle_state();
        let outcome = simulate_duel(&mut state, flat_resolver).unwrap();
        for side in 0..2 {
            let pct = outcome.hp_percent(side);
            assert!((0.0..=100.0).contains(&pct), "hp_percent={pct}");
        }
    }

    #[test]
    fn no_skills_returns_none() {
        let mut state = create_test_battle_state();
        for side in state.sides.iter_mut() {
            side.pets[0].spec.skills.clear();
        }
        assert!(simulate_duel(&mut state, flat_resolver).is_none());
    }

    #[test]
    fn weather_none_state_is_simulatable() {
        let mut state = create_test_battle_state();
        state.weather = Weather::None;
        assert!(simulate_duel(&mut state, flat_resolver).is_some());
    }
}
