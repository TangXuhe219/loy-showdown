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

use battle_core::models::battle_action::BattleAction;
use battle_core::models::battle_state::BattleState;
use serde::{Deserialize, Serialize};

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
}
