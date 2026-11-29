//! 对位「截断模拟」估算器（对齐 Flutter `battle_core` 的 `SimulatedEstimator`）。
//!
//! **实际实现效果**：把「我方 1 只 vs 敌方 1 只」的 `BattleState` 交给**完整战斗引擎**
//! 真跑最多 [`SimulatedEstimator::max_turns`]（默认 3）个回合，返回敌方累计损失生命、
//! 每回合平均伤害折算的击杀回合数等真实推演结果——不是公式估算、不做随机采样。
//!
//! 用途：对位分析「实战模式」对 top-10 关键对位做精度升级（参考端
//! `matchup_analyzer.upgradeKeyMatchupsWithSimulation`）。
//!
//! **与参考端逐条对齐的语义**（参考端 `simulated_estimator.dart:75-145`）：
//! 1. 主循环：`execute_pre_action` → 已分胜负/超回合则跳出；
//! 2. 回合前「阵亡-换人」暂停：默认选**第一个存活替补**（对齐 `_defaultPetChooser`），
//!    处理该暂停**不消耗回合数**；
//! 3. 双方行动：取**第一个可用攻击技能**（攻击 = physical/magical，且能量足够）；
//!    无可用攻击技能则用「聚能」；
//! 4. 回合内暂停依次处理：换人 → 技能重选（首领化夺目）→ 分支进化方向（强制选第 0 项）；
//! 5. 结算：`totalDamage = 初始HP - 当前HP`（clamp 0..999999）；
//!    `damagePercent = totalDamage / maxHp * 100`；
//!    `koHits = ceil(maxHp / (totalDamage / turnsRun.clamp(1,999)))`（totalDamage 为 0 → None）。
//!
//! **实现差异（已记录，勿当成等价）**：
//! - 技能索引空间：参考端用 `runtimeSkills`，Rust 引擎 `resolve_skill_at` 走 `spec.skills`
//!   （`skill_phase_resolver.rs:494`），故本实现按 `spec.skills` 取索引（裸状态下两者一致）。
//! - 「无可用攻击技能」兜底：参考端直接取末位索引；本实现在末位之前**优先按名查找「聚能」**，
//!   避免技能池未含聚能时打出非法技能（结果上仍是「打一个 0 消耗技能」的同一语义）。
//! - 增加回合内暂停恢复的内循环安全上限（[`MAX_RESUME_ITERATIONS`]），防病态状态下死循环；
//!   参考端无此保护。触发时中止本次模拟并由调用方保留静态结果。

use crate::engine::battle_engine::{BattleEngine, TypeEffectivenessResolverFn};
use crate::models::battle_action::BattleAction;
use crate::models::battle_state::BattleState;

/// 1v1 完整对决模拟（跑到分出胜负 / 规则回合上限）——「常见配置 + 引擎推演」对位问答用。
pub mod duel;

/// 默认模拟回合上限（对齐参考端 `SimulatedEstimator.defaultMaxTurns`，用户确认 2026-08-02 = 3）。
pub const DEFAULT_MAX_TURNS: i32 = 3;

/// 回合内暂停恢复的最大迭代次数（防死循环；超出即中止本次模拟）。
pub const MAX_RESUME_ITERATIONS: i32 = 20;

/// 模拟结果（对齐参考端 `DamageEstimate`）。
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct DamageEstimate {
    /// 模拟期内防守方（sides[1]）累计损失生命。
    pub damage: i32,
    /// 实际推演回合数（< = max_turns）。
    pub hit_count: i32,
    /// 防守方最大生命（不是当前生命）。
    pub defender_hp: i32,
    /// 按每回合平均伤害折算的击杀回合数；无法击杀（伤害为 0）→ None。
    pub ko_hits: Option<i32>,
    /// 累计伤害占防守方最大生命的百分比。
    pub damage_percent: f64,
}

/// 截断模拟估算器。
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct SimulatedEstimator {
    /// 模拟回合上限。
    pub max_turns: i32,
}

impl Default for SimulatedEstimator {
    fn default() -> Self {
        Self {
            max_turns: DEFAULT_MAX_TURNS,
        }
    }
}

impl SimulatedEstimator {
    pub const fn new(max_turns: i32) -> Self {
        Self { max_turns }
    }

    /// 运行截断模拟。
    ///
    /// `state` 会被就地推进（调用方如需保留原局面请先 clone）。
    /// 返回 `None` 表示无法模拟（缺边、双方无可用技能等），调用方应保留静态估算结果
    /// （对齐参考端 `catch (_) { return originalResult; }`）。
    pub fn simulate(
        &self,
        state: &mut BattleState,
        type_resolver: TypeEffectivenessResolverFn,
    ) -> Option<DamageEstimate> {
        let defender_initial_hp = state.sides.get(1)?.current_pet().current_hp;
        let engine = BattleEngine::new(None, None, type_resolver);

        let mut turns_run: i32 = 0;
        while turns_run < self.max_turns {
            // 1.x 回合开始：已分胜负 / 超最大回合 → 结束
            if engine.execute_pre_action(state) {
                break;
            }
            // 回合前阵亡-换人暂停：默认选首个存活替补，处理该暂停不消耗回合数
            if handle_paused_switch(state) {
                continue;
            }

            let action0 = first_attack_action(state, 0)?;
            let action1 = first_attack_action(state, 1)?;
            let mut winner = engine.execute_turn(state, action0.clone(), action1.clone());

            // 回合内暂停恢复循环：换人 / 技能重选 / 分支进化方向 → 处理后重放本回合
            let mut guard = 0;
            while winner.is_none() && state.winner.is_none() {
                guard += 1;
                if guard > MAX_RESUME_ITERATIONS {
                    // 病态状态（暂停反复产生）：中止模拟，交由调用方保留静态结果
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
                // 分支进化方向：强制选第 0 项（对齐参考端 choice = 0）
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
            if winner.is_some() {
                break;
            }
        }

        let defender = state.sides.get(1)?.current_pet();
        let defender_max_hp = defender.max_hp;
        let total_damage = (defender_initial_hp - defender.current_hp).clamp(0, 999_999);
        let damage_percent = if defender_max_hp == 0 {
            0.0
        } else {
            total_damage as f64 / defender_max_hp as f64 * 100.0
        };
        let turns_for_ko = turns_run.clamp(1, 999);
        let ko_hits = if total_damage > 0 {
            let per_turn = total_damage as f64 / turns_for_ko as f64;
            if per_turn > 0.0 {
                Some((defender_max_hp as f64 / per_turn).ceil() as i32)
            } else {
                None
            }
        } else {
            None
        };

        Some(DamageEstimate {
            damage: total_damage,
            hit_count: turns_run,
            defender_hp: defender_max_hp,
            ko_hits,
            damage_percent,
        })
    }
}

/// 处理「阵亡-换人」暂停：默认选该侧**第一个存活替补**（对齐参考端 `_defaultPetChooser`）。
/// 返回 true 表示本次处理了暂停（调用方需重跑当前阶段）。
fn handle_paused_switch(state: &mut BattleState) -> bool {
    let Some(req) = state.pending_switch.as_mut() else {
        return false;
    };
    if req.choice.is_some() {
        return false;
    }
    // alive_indices 为空（单精灵队全灭等病态局面）→ 退化为 0，交由引擎自行判定胜负
    let choice = req.alive_indices.first().copied().unwrap_or(0);
    req.choice = Some(choice);
    true
}

/// 取该侧「第一个可用攻击技能」行动；无可用攻击技能时用「聚能」。
///
/// 攻击技能判定：`category` 为 `physical` / `magical`；可用：`energy >= energy_cost`。
fn first_attack_action(state: &BattleState, side_idx: usize) -> Option<BattleAction> {
    let pet = state.sides.get(side_idx)?.current_pet();
    let skills = &pet.spec.skills;
    if skills.is_empty() {
        return None;
    }
    for (i, skill) in skills.iter().enumerate() {
        let is_attack = skill.category == "physical" || skill.category == "magical";
        if is_attack && pet.energy >= skill.energy_cost {
            return Some(BattleAction::UseSkill {
                skill_index: i,
                use_resonance: false,
                skill_choice: None,
            });
        }
    }
    // 兜底：优先取「聚能」（无消耗回能），否则退到末位
    let index = skills
        .iter()
        .position(|s| s.name == "聚能")
        .unwrap_or(skills.len() - 1);
    Some(BattleAction::UseSkill {
        skill_index: index,
        use_resonance: false,
        skill_choice: None,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_skill_spec::BattleSkillSpec;
    use crate::models::battle_state::Weather;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    /// 测试用属性克制解析器：恒 1.0（不做克制加权），保证结果可预期。
    fn flat_resolver(_attack: &str, _defenders: &[String]) -> f64 {
        1.0
    }

    #[test]
    fn simulate_deals_damage_and_reports_ko_hits() {
        let mut state = create_test_battle_state();
        let estimate = SimulatedEstimator::default()
            .simulate(&mut state, flat_resolver)
            .expect("应能完成模拟");
        assert!(estimate.hit_count >= 1, "至少推演一个回合");
        assert!(estimate.hit_count <= DEFAULT_MAX_TURNS, "不得超过回合上限");
        assert!(estimate.damage > 0, "双方均持攻击技能时应造成伤害");
        assert_eq!(estimate.defender_hp, 100, "defender_hp 取最大生命");
        assert!(estimate.ko_hits.is_some(), "有伤害即应给出击杀回合数");
        assert!(estimate.damage_percent > 0.0);
    }

    #[test]
    fn simulate_is_deterministic_for_same_input() {
        let mut a = create_test_battle_state();
        let mut b = create_test_battle_state();
        let ea = SimulatedEstimator::default().simulate(&mut a, flat_resolver).unwrap();
        let eb = SimulatedEstimator::default().simulate(&mut b, flat_resolver).unwrap();
        assert_eq!(ea, eb, "同输入应产出同结果（无随机采样）");
    }

    #[test]
    fn finished_state_yields_zero_damage() {
        let mut state = create_test_battle_state();
        state.winner = Some(0);
        let estimate = SimulatedEstimator::default()
            .simulate(&mut state, flat_resolver)
            .expect("已分胜负也应返回结果");
        assert_eq!(estimate.hit_count, 0);
        assert_eq!(estimate.damage, 0);
        assert_eq!(estimate.ko_hits, None, "无伤害时不给击杀回合数");
    }

    #[test]
    fn max_turns_is_respected() {
        let mut state = create_test_battle_state();
        // 单回合上限 1：hit_count 不超过 1
        let estimate = SimulatedEstimator::new(1)
            .simulate(&mut state, flat_resolver)
            .expect("应能完成模拟");
        assert!(estimate.hit_count <= 1, "hit_count={}", estimate.hit_count);
    }

    #[test]
    fn falls_back_to_gather_energy_skill_when_no_attack_available() {
        let mut state = create_test_battle_state();
        for side in state.sides.iter_mut() {
            let pet = side.pets.get_mut(0).unwrap();
            pet.energy = 0;
            // 攻击技能耗能拉到 99：3 回合内（聚能每回合 +5）永远凑不够 → 全程只能聚能
            pet.spec.skills[0].energy_cost = 99;
            pet.spec.skills.push(BattleSkillSpec {
                id: "gather".to_string(),
                name: "聚能".to_string(),
                power: 0,
                r#type: "normal".to_string(),
                category: "status".to_string(),
                energy_cost: 0,
                ..Default::default()
            });
        }
        let estimate = SimulatedEstimator::default()
            .simulate(&mut state, flat_resolver)
            .expect("有聚能兜底时应能完成模拟");
        // 全程聚能不打伤害 → 零伤害、无击杀回合数，且仍完成推演
        assert_eq!(estimate.damage, 0);
        assert_eq!(estimate.ko_hits, None);
        assert!(estimate.hit_count >= 1);
    }

    #[test]
    fn no_skills_returns_none() {
        let mut state = create_test_battle_state();
        for side in state.sides.iter_mut() {
            side.pets[0].spec.skills.clear();
        }
        assert!(
            SimulatedEstimator::default()
                .simulate(&mut state, flat_resolver)
                .is_none(),
            "无任何技能应放弃模拟（调用方保留静态结果）"
        );
    }

    #[test]
    fn weather_none_state_is_simulatable() {
        // 冒烟：确保默认天气/无印记局面不触发引擎 panic
        let mut state = create_test_battle_state();
        state.weather = Weather::None;
        assert!(SimulatedEstimator::default()
            .simulate(&mut state, flat_resolver)
            .is_some());
    }
}
