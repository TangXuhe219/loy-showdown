//! goal_layer/v1 · 目标层资源账本（RM-AI-031 剩余批 B）。
//!
//! ## 当前实际实现效果
//! - `ResourceLedger`（契约 `docs/contracts/goal_layer_v1.md` §2）：能量（双方）/
//!   技能冷却 / 共鸣剩余次数 / 命格与存活 / 防御技可用窗口——**全部来自公开观测**
//!   （`BattleState` 公开字段 + 合法集），缺的显式 `None`（L1-019 不伪造）。
//! - `build_resource_ledger` 纯读函数（无 IO、无随机、不写任何状态）：本批只供
//!   评估/消费方按需取账本；不接决策路径（契约红线：目标层无决策权）。
//! - 与 RM-AI-021 牺牲/资源估值、`team_plan.rs` 的 goal 层共享同一 `BattleState`
//!   单源（L1-016），不另建第二套资源读取。
//! - 口径登记：`my_defense_ready` = 当前合法集含 `category == "defense"` 的 `UseSkill`
//!   （防御技可用窗口的 v1 定义；冷却/未解锁由合法集枚举天然排除）。
//! - `goal_conflict_pairs`：互斥翻车对判定（`on_conflict = strict_order`，按词表
//!   `GoalEntry.priority`；缺省等权 0 ⇒ 退化为同回合不同目标 Completed+Lost 代理）。
//! - `estimate_rounds_window`：回合窗估计（契约 §2 `eta_rounds_est` / §5 `estimate`
//!   口径）——直接搬运引擎 K 段杀线快照（同源伤害估算，不另算公式、不做跨命格外推）；
//!   显式 `estimate = true` 标签（非真值）。

use battle_core::gamescript::{GoalTransition, TransitionKind};
use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;
use battle_core::state_encoder::StateEncoder;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashMap};

/// goal_layer/v1 资源账本（契约 §2 ResourceLedger）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize, Default)]
pub struct ResourceLedger {
    /// 我方在场精灵能量（None = 无在场合计/死亡状态）。
    pub my_energy: Option<i32>,
    pub my_energy_cap: Option<i32>,
    /// 敌方在场精灵能量（公开观测：协议真值口径）。
    pub opp_energy: Option<i32>,
    pub opp_energy_cap: Option<i32>,
    /// 我方在场技能冷却（技能名 → 剩余回合；排序稳定，空表 = 无冷却）。
    pub my_cooldowns: Vec<(String, i32)>,
    /// 共鸣魔法剩余次数（`BattleSide.resonance_uses_left`）。
    pub my_resonance_uses_left: Option<i32>,
    pub opp_resonance_uses_left: Option<i32>,
    /// 命格（`BattleSide.lives`）。
    pub my_lives: Option<i32>,
    pub opp_lives: Option<i32>,
    /// 存活可战精灵数（非占位且未阵亡）。
    pub my_alive: Option<u32>,
    pub opp_alive: Option<u32>,
    /// 在场精灵 HP 比例（0..=1）。
    pub my_hp_pct: Option<f64>,
    pub opp_hp_pct: Option<f64>,
    /// 我方防御技可用窗口：当前合法集含 `category == "defense"` 的 `UseSkill`。
    pub my_defense_ready: bool,
}

/// 构造资源账本（纯函数，不修改任何状态）。
///
/// `my_side`：我方阵营索引（通常 0）；`legal`：我方当前合法动作集
/// （`LegalActionGenerator` 产物，防御技窗口由它判定）。任一侧缺失/越界 ⇒ 该侧字段
/// 显式 `None`（不伪造）；`state.sides` 少于 2 时敌方字段全 `None`。
pub fn build_resource_ledger(
    state: &BattleState,
    my_side: usize,
    legal: &[BattleAction],
) -> ResourceLedger {
    let opp_side = if my_side == 0 { 1 } else { 0 };
    let my = state.sides.get(my_side);
    let opp = state.sides.get(opp_side);

    let my_pet = my.map(|s| s.current_pet());
    let opp_pet = opp.map(|s| s.current_pet());

    let hp_pct = |pet: Option<&battle_core::models::pet_battle_state::PetBattleState>| {
        pet.and_then(|p| {
            (p.max_hp > 0).then(|| (p.current_hp as f64 / p.max_hp as f64).clamp(0.0, 1.0))
        })
    };

    let cooldowns: Vec<(String, i32)> = my_pet
        .map(|p| {
            let mut v: Vec<(String, i32)> =
                p.skill_cooldowns.iter().map(|(k, c)| (k.clone(), *c)).collect();
            v.sort_by(|a, b| a.0.cmp(&b.0));
            v
        })
        .unwrap_or_default();

    let alive_count = |side: Option<&battle_core::models::battle_state::BattleSide>| {
        side.map(|s| {
            s.pets
                .iter()
                .filter(|p| p.is_active_combatant())
                .count() as u32
        })
    };

    let my_defense_ready = my
        .map(|s| {
            let runtime = s.current_pet().runtime_skills();
            legal.iter().any(|a| match a {
                BattleAction::UseSkill { skill_index, .. } => runtime
                    .get(*skill_index)
                    .map(|sk| sk.category == "defense")
                    .unwrap_or(false),
                _ => false,
            })
        })
        .unwrap_or(false);

    ResourceLedger {
        my_energy: my_pet.map(|p| p.energy),
        my_energy_cap: my_pet.map(|p| p.energy_cap),
        opp_energy: opp_pet.map(|p| p.energy),
        opp_energy_cap: opp_pet.map(|p| p.energy_cap),
        my_cooldowns: cooldowns,
        my_resonance_uses_left: my.map(|s| s.resonance_uses_left),
        opp_resonance_uses_left: opp.map(|s| s.resonance_uses_left),
        my_lives: my.map(|s| s.lives),
        opp_lives: opp.map(|s| s.lives),
        my_alive: alive_count(my),
        opp_alive: alive_count(opp),
        my_hp_pct: hp_pct(my_pet),
        opp_hp_pct: hp_pct(opp_pet),
        my_defense_ready,
    }
}

/// 回合窗估计（goal_layer/v1 契约 §2 `eta_rounds_est` / §5 `estimate` 口径）。
///
/// ## 当前实际实现效果
/// - 直接搬运引擎 K 段杀线快照（`StateEncoder::kill_race_snapshot`，与特征编码
///   `KillRaceSnapshot` 同源伤害估算，**不另写伤害公式**——L1-018/L1-016）。
/// - **不做跨命格/跨后备外推**（外推需经校准的模型估计，缺验证前不编造——L1-019）；
///   命格字段只搬运公开观测 `BattleSide.lives`（与 `ResourceLedger` 同源）。
/// - 杀不动（伤害 ≤ 0 / 对侧缺失）字段显式 `None`，不填 0 冒充。
/// - `estimate` 恒 `true`：消费方必须按「模型估计非真值」透传（契约 §5）。
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RoundsWindowEstimate {
    /// 我方在场宠击倒敌方在场宠所需回合（`KillRaceSnapshot.my_hit_to_kill_turns`）。
    pub my_ko_active_rounds: Option<u32>,
    /// 敌方在场宠击倒我方在场宠所需回合（`enemy_hit_to_kill_turns`）。
    pub opp_ko_active_rounds: Option<u32>,
    /// 我方最快后备宠上手击倒敌方在场宠所需回合。
    pub my_backup_ko_rounds: Option<u32>,
    /// 敌方最快后备宠上手击倒我方在场宠所需回合。
    pub opp_backup_ko_rounds: Option<u32>,
    /// 杀线差（my − opp；正 = 我先杀；任一方杀不动 → None）。
    pub race_margin_rounds: Option<i32>,
    /// 我方剩余命格（公开观测）。
    pub my_lives: Option<i32>,
    /// 对手剩余命格（公开观测）。
    pub opp_lives: Option<i32>,
    /// 显式估计标签（契约 §5：estimate 不冒充真值；恒 true）。
    pub estimate: bool,
}

/// 构造回合窗估计（纯读，不修改任何状态；目标层无决策权）。
pub fn estimate_rounds_window(state: &BattleState, my_side: usize) -> RoundsWindowEstimate {
    let snap = StateEncoder::kill_race_snapshot(state, my_side);
    let opp_side = if my_side == 0 { 1 } else { 0 };
    RoundsWindowEstimate {
        my_ko_active_rounds: snap.my_hit_to_kill_turns,
        opp_ko_active_rounds: snap.enemy_hit_to_kill_turns,
        my_backup_ko_rounds: snap.my_backup_best_hit_to_kill_turns,
        opp_backup_ko_rounds: snap.enemy_backup_best_hit_to_kill_turns,
        race_margin_rounds: snap.kill_race_margin_turns(),
        my_lives: state.sides.get(my_side).map(|s| s.lives),
        opp_lives: state.sides.get(opp_side).map(|s| s.lives),
        estimate: true,
    }
}

/// 互斥翻车对判定（goal_layer/v1 `on_conflict = strict_order`）。
///
/// 语义：同一回合内，若某 goal `L` 发生 `Lost`、另一 goal `C` 发生 `Completed`，且
/// `priority(L) >= priority(C)` ⇒ 记 `(L, C)` 翻车对（低优先或等权目标达成，同时
/// 高优先目标失守——违背 strict_order 取舍）；`priority(L) < priority(C)` 表示高优先
/// 目标达成、低优先目标失守，符合 strict_order，不计翻车。
///
/// 边界：同一 goal 自身的 Lost + Completed 不计（互斥对是两个不同目标；维护型目标
/// 失守后同回合再达成不是翻车）。词表未声明 `priority` 时一律 0（等权）⇒ 退化为
/// 「同回合不同目标 Completed+Lost 并存」代理口径（较 v1 代理少算同 goal 自失守）。
/// 返回 `(lost_goal, completed_goal)` 集合（BTreeSet 字典序稳定）。
pub fn goal_conflict_pairs(
    transitions: &[GoalTransition],
    priorities: &HashMap<String, i32>,
) -> Vec<(String, String)> {
    let mut by_turn: BTreeMap<u32, (Vec<&str>, Vec<&str>)> = BTreeMap::new();
    for t in transitions {
        let e = by_turn.entry(t.turn).or_default();
        match t.kind {
            TransitionKind::Completed => e.0.push(t.goal.as_str()),
            TransitionKind::Lost => e.1.push(t.goal.as_str()),
        }
    }
    let prio = |g: &str| priorities.get(g).copied().unwrap_or(0);
    let mut pairs: BTreeSet<(String, String)> = BTreeSet::new();
    for (_turn, (completed, lost)) in by_turn {
        for l in &lost {
            for c in &completed {
                if l == c {
                    continue;
                }
                if prio(l) >= prio(c) {
                    pairs.insert(((*l).to_string(), (*c).to_string()));
                }
            }
        }
    }
    pairs.into_iter().collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use battle_core::engine::legal_action_generator::LegalActionGenerator;
    use battle_core::models::battle_pet_spec::BattlePetSpec;
    use battle_core::models::battle_skill_spec::BattleSkillSpec;
    use battle_core::models::battle_state::BattleSide;
    use battle_core::models::battle_team_spec::BattleTeamSpec;
    use battle_core::models::pet_battle_state::PetBattleState;

    fn skill(name: &str, category: &str, cost: i32) -> BattleSkillSpec {
        BattleSkillSpec {
            name: name.to_string(),
            power: 40,
            r#type: "normal".to_string(),
            category: category.to_string(),
            energy_cost: cost,
            ..Default::default()
        }
    }

    fn pet(name: &str, hp: i32, max_hp: i32, skills: Vec<BattleSkillSpec>) -> PetBattleState {
        let spec = BattlePetSpec {
            name: name.to_string(),
            skills,
            ..Default::default()
        };
        let mut p = PetBattleState::new(spec, 1, hp, 10, 10);
        p.max_hp = max_hp;
        p.current_hp = hp;
        p
    }

    fn fixture_state(with_defense: bool) -> BattleState {
        let mut my_skills = vec![skill("撞击", "physical", 2)];
        if with_defense {
            my_skills.push(skill("铁壁", "defense", 1));
        }
        let my_spec = BattlePetSpec {
            name: "我方A".to_string(),
            skills: my_skills.clone(),
            ..Default::default()
        };
        let my_pet = pet("我方A", 80, 160, my_skills);
        let opp_spec = BattlePetSpec {
            name: "敌方X".to_string(),
            skills: vec![skill("敌攻", "physical", 2)],
            ..Default::default()
        };
        let opp_pet = pet("敌方X", 100, 200, vec![skill("敌攻", "physical", 2)]);
        let side0 = BattleSide::new(
            BattleTeamSpec {
                player_id: "p0".into(),
                player_name: "p0".into(),
                pets: vec![my_spec, BattlePetSpec { name: "我方B".into(), ..Default::default() }],
                ..Default::default()
            },
            vec![my_pet],
        );
        let side1 = BattleSide::new(
            BattleTeamSpec {
                player_id: "p1".into(),
                player_name: "p1".into(),
                pets: vec![opp_spec],
                ..Default::default()
            },
            vec![opp_pet],
        );
        let mut st = BattleState::new(vec![side0, side1]);
        st.sides[0].lives = 3;
        st.sides[1].lives = 2;
        st.sides[0].resonance_uses_left = 2;
        st.sides[1].resonance_uses_left = 1;
        st
    }

    #[test]
    fn ledger_reflects_public_state_fields() {
        let st = fixture_state(true);
        let legal = LegalActionGenerator.generate_actions(&st, 0);
        let l = build_resource_ledger(&st, 0, &legal);
        assert_eq!(l.my_energy, Some(10));
        assert_eq!(l.my_energy_cap, Some(10));
        assert_eq!(l.opp_energy, Some(10));
        assert_eq!(l.my_lives, Some(3));
        assert_eq!(l.opp_lives, Some(2));
        assert_eq!(l.my_resonance_uses_left, Some(2));
        assert_eq!(l.opp_resonance_uses_left, Some(1));
        assert_eq!(l.my_alive, Some(1), "1 只在场 1 只未构造（非 active）");
        assert_eq!(l.opp_alive, Some(1));
        assert!((l.my_hp_pct.unwrap() - 0.5).abs() < 1e-9, "80/160");
        assert!((l.opp_hp_pct.unwrap() - 0.5).abs() < 1e-9, "100/200");
        assert!(l.my_defense_ready, "带防御技且有能量 ⇒ 窗口开");
        assert!(l.my_cooldowns.is_empty());
    }

    #[test]
    fn defense_ready_false_without_defense_skill() {
        let st = fixture_state(false);
        let legal = LegalActionGenerator.generate_actions(&st, 0);
        let l = build_resource_ledger(&st, 0, &legal);
        assert!(!l.my_defense_ready, "无防御技 ⇒ 窗口关");
    }

    #[test]
    fn missing_side_fields_are_none_not_fake() {
        let st = fixture_state(true);
        // 仅 1 侧的状态（构造半状态）：敌方字段全 None（不伪造）。
        let mut half = st.clone();
        half.sides.truncate(1);
        let legal = LegalActionGenerator.generate_actions(&half, 0);
        let l = build_resource_ledger(&half, 0, &legal);
        assert_eq!(l.opp_energy, None);
        assert_eq!(l.opp_lives, None);
        assert_eq!(l.opp_alive, None);
        assert_eq!(l.opp_hp_pct, None);
        assert!(l.my_energy.is_some());
    }

    // ── 互斥翻车对判定（on_conflict = strict_order）─────────────────────────

    fn tr(goal: &str, kind: TransitionKind, turn: u32) -> GoalTransition {
        GoalTransition { goal: goal.to_string(), kind, turn, actor: None }
    }

    #[test]
    fn conflict_pairs_equal_priority_counts_different_goals_same_turn() {
        let ts = vec![
            tr("a", TransitionKind::Completed, 3),
            tr("b", TransitionKind::Lost, 3),
        ];
        let prios = HashMap::new(); // 缺省全 0 等权
        let p = goal_conflict_pairs(&ts, &prios);
        assert_eq!(p, vec![("b".to_string(), "a".to_string())], "等权同回合不同目标 ⇒ 翻车");
    }

    #[test]
    fn conflict_pairs_strict_order_respects_priority() {
        // b 高优先（2），a 低优先（1）：a 达成 + b 失守 = 违反 strict_order ⇒ 翻车。
        let prios = HashMap::from([("b".to_string(), 2), ("a".to_string(), 1)]);
        let flip = vec![
            tr("a", TransitionKind::Completed, 5),
            tr("b", TransitionKind::Lost, 5),
        ];
        assert_eq!(
            goal_conflict_pairs(&flip, &prios),
            vec![("b".to_string(), "a".to_string())],
        );
        // b 达成 + a 失守 = 高优先达成、低优先失守 ⇒ 符合 strict_order，不记翻车。
        let ok = vec![
            tr("b", TransitionKind::Completed, 5),
            tr("a", TransitionKind::Lost, 5),
        ];
        assert!(goal_conflict_pairs(&ok, &prios).is_empty());
    }

    #[test]
    fn conflict_pairs_ignore_same_goal_and_cross_turn() {
        let prios = HashMap::new();
        // 同 goal 失守后同回合再达成（维护型）不计翻车。
        let same = vec![
            tr("m", TransitionKind::Lost, 2),
            tr("m", TransitionKind::Completed, 2),
        ];
        assert!(goal_conflict_pairs(&same, &prios).is_empty());
        // 跨回合不构成互斥对。
        let cross = vec![
            tr("a", TransitionKind::Completed, 2),
            tr("b", TransitionKind::Lost, 3),
        ];
        assert!(goal_conflict_pairs(&cross, &prios).is_empty());
    }

    // ── 回合窗估计（eta_rounds_est / estimate 口径）────────────────────────

    #[test]
    fn rounds_window_estimate_mirrors_kill_race_snapshot_with_estimate_flag() {
        let st = fixture_state(true);
        let snap = StateEncoder::kill_race_snapshot(&st, 0);
        let e = estimate_rounds_window(&st, 0);
        assert!(e.estimate, "显式 estimate 标签恒 true（非真值）");
        assert_eq!(e.my_ko_active_rounds, snap.my_hit_to_kill_turns);
        assert_eq!(e.opp_ko_active_rounds, snap.enemy_hit_to_kill_turns);
        assert_eq!(e.my_backup_ko_rounds, snap.my_backup_best_hit_to_kill_turns);
        assert_eq!(e.opp_backup_ko_rounds, snap.enemy_backup_best_hit_to_kill_turns);
        assert_eq!(e.race_margin_rounds, snap.kill_race_margin_turns());
        assert_eq!(e.my_lives, Some(3));
        assert_eq!(e.opp_lives, Some(2));
    }

    #[test]
    fn rounds_window_estimate_missing_side_is_none_not_fake() {
        let mut half = fixture_state(true);
        half.sides.truncate(1);
        let e = estimate_rounds_window(&half, 0);
        assert_eq!(e.opp_lives, None, "缺侧不伪造");
        assert_eq!(e.opp_ko_active_rounds, None);
        assert_eq!(e.my_lives, Some(3));
        assert!(e.estimate);
    }
}
