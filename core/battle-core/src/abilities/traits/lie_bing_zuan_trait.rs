//! 身份锚点（勿以拼音文件名猜特性名）：官方名「烈冰钻」。
//! 来源：种子库 `traits` 300072（uid=32435b511a1331e1，圣冠布鲁斯）。
//! 官方文本：「敌方携带技能总能耗每有1点，自己攻击时威力+10%，若敌方总能耗大于15，
//! 自己获得速度+75。」
//!
//! 实现（ADR-304 · 直读语义，待实机验证 [TODO·DBT-ENGINE-041]）：
//! - **威力**：查询型 `get_power_percent_delta` = 0.10 × 敌方当前出战精灵
//!   `spec.skills`（携带面）能耗总和；「自己攻击时」= 该钩子仅在己方攻击结算时被
//!   消费（skill_phase_resolver 威力 % 通道）。
//! - **速度 +75（固定值）**：携带面 = `spec.skills`（逐宠静态，变形技只改 runtime
//!   面不改 spec）→ 条件只随「敌方当前是哪只」变化 ⇒ 由 `on_switch_in` 分发器在
//!   己方入场 + 对手换入两个时点调用 [`Self::refresh_speed_flag_state`] 写/清
//!   自身 trait_buff `烈冰钻_速度`（赋值语义），消费点 = `effective_stats`
//!   速度固定值通道（+75/层，与预警/先知/哨兵同通道族）。
//! - 直读歧义 [TODO]：①「携带技能总能耗」是否含未携带槽位（现按携带面实际
//!   技能求和）；②威力通道对状态/防御技是否无效（状态技无伤害，天然无效）。
use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;

pub struct LieBingZuanTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub LieBingZuanTrait);

impl LieBingZuanTrait {
    /// 特性展示名。
    pub const TRAIT_NAME: &'static str = "烈冰钻";
    /// 速度固定值 trait_buff key（effective_stats 消费，+75/层）。
    pub const SPEED_KEY: &'static str = "烈冰钻_速度";
    /// 每点敌方携带总能耗的威力增幅。
    pub const POWER_PER_COST: f64 = 0.10;
    /// 敌方总能耗阈值（>15 时获得速度 +75）。
    pub const SPEED_COST_THRESHOLD: i32 = 15;
    /// 速度固定值增量。
    pub const SPEED_FLAT_BONUS: i64 = 75;

    /// 敌方当前出战精灵的携带技能总能耗（实际装备 4 战斗技求和，负能耗钳 0；
    /// 排除特性伪技/聚能与回放补入的应对变体副本，与冰钻同口径）。
    pub fn enemy_carried_cost(state: &BattleState, my_side_idx: usize) -> i32 {
        let opp = state.opponent_index(my_side_idx);
        state.sides[opp]
            .current_pet()
            .carried_skills()
            .into_iter()
            .filter(BattleSkillSpec::is_carried_combat_skill)
            .take(4)
            .map(|s| s.energy_cost.max(0))
            .sum()
    }

    /// 评估并写/清自身速度标记（state 侧，分发器在己方入场/对手换入时调用）。
    ///
    /// 敌方携带总能耗 > [`Self::SPEED_COST_THRESHOLD`] → 置 1 层（+75 固定值）；
    /// 否则移除标记。spec.skills 静态 ⇒ 无需回合内重估（变形改 runtime 面不改 spec）。
    pub fn refresh_speed_flag_state(state: &mut BattleState, my_side_idx: usize) {
        let holder = state.sides[my_side_idx].current_pet();
        if holder.spec.trait_name.as_deref() != Some(Self::TRAIT_NAME) {
            return;
        }
        let cost = Self::enemy_carried_cost(state, my_side_idx);
        let pet = state.sides[my_side_idx].current_pet_mut();
        let threshold = pet.parameter_rules().param_i32(888, Self::SPEED_COST_THRESHOLD);
        let speed = pet.parameter_rules().param_i32(847, 75);
        if cost > threshold {
            if pet.trait_buffs.insert(Self::SPEED_KEY.to_string(), 1).is_none() {
                state.add_log(format!(
                    "  [{}] 敌方携带总能耗 {cost} > {threshold}：自己速度 +{speed}",
                    Self::TRAIT_NAME
                ));
            }
        } else {
            pet.trait_buffs.remove(Self::SPEED_KEY);
        }
    }
}

impl Trait for LieBingZuanTrait {
    crate::balance::bind_handler!();
    fn get_power_percent_delta(
        &self,
        state: &BattleState,
        side_idx: usize,
        _skill: &BattleSkillSpec,
    ) -> f64 {
        self.bound_rules().param_f64(158, Self::POWER_PER_COST) * Self::enemy_carried_cost(state, side_idx) as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::battle_state::{BattleSide, BattleState};
    use crate::models::pet_battle_state::PetBattleState;

    fn pet_with_costs(id: &str, name: &str, costs: &[i32], trait_name: Option<&str>) -> (BattlePetSpec, PetBattleState) {
        let stats = PetStatsSpec {
            hp: 100,
            attack: 100,
            magic_attack: 100,
            defense: 100,
            magic_defense: 100,
            speed: 100,
        };
        let spec = BattlePetSpec {
            id: id.to_string(),
            name: name.to_string(),
            types: vec!["ice".to_string()],
            trait_name: trait_name.map(|s| s.to_string()),
            skills: costs
                .iter()
                .enumerate()
                .map(|(i, c)| BattleSkillSpec {
                    id: format!("s{i}"),
                    name: format!("技{i}"),
                    power: 40,
                    r#type: "water".to_string(),
                    category: "magical".to_string(),
                    energy_cost: *c,
                    ..Default::default()
                })
                .collect(),
            stats,
            base_stats: stats,
            ..Default::default()
        };
        let state = PetBattleState::new(spec.clone(), 1, 100, 10, 10);
        (spec, state)
    }

    fn make_state(my_costs: &[i32], enemy_costs: &[i32]) -> BattleState {
        let (s0, p0) = pet_with_costs("d1", "圣冠布鲁斯", my_costs, Some("烈冰钻"));
        let (s1, p1) = pet_with_costs("e1", "靶子", enemy_costs, None);
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![p0],
                    current_idx: 0,
                    lives: 4,
                    team_spec: crate::models::battle_team_spec::BattleTeamSpec {
                        player_id: "p1".into(),
                        player_name: "p1".into(),
                        pets: vec![s0],
                        ..Default::default()
                    },
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![p1],
                    current_idx: 0,
                    lives: 4,
                    team_spec: crate::models::battle_team_spec::BattleTeamSpec {
                        player_id: "p2".into(),
                        player_name: "p2".into(),
                        pets: vec![s1],
                        ..Default::default()
                    },
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        }
    }

    #[test]
    fn power_delta_is_ten_percent_per_cost_point() {
        let state = make_state(&[2, 3, 2, 3], &[3, 3, 4, 2]);
        // 敌方携带总能耗 = 12 → +120%
        let delta = LieBingZuanTrait.get_power_percent_delta(&state, 0, &skill_stub());
        assert!((delta - 1.2).abs() < 1e-9, "12 点能耗 → +120%：{delta}");
    }

    #[test]
    fn enemy_cost_reads_current_pet_only() {
        let state = make_state(&[2, 3, 2, 3], &[1, 1, 1, 1]);
        let delta = LieBingZuanTrait.get_power_percent_delta(&state, 0, &skill_stub());
        assert!((delta - 0.4).abs() < 1e-9, "敌方当前宠 4 点 → +40%：{delta}");
    }

    #[test]
    fn speed_threshold_flag_via_effective_stats() {
        let mut state = make_state(&[2, 3, 2, 3], &[4, 4, 4, 4]);
        // 敌方总能耗 16 > 15 → 分发器级刷新置标记
        LieBingZuanTrait::refresh_speed_flag_state(&mut state, 0);
        assert!(state.sides[0].current_pet().trait_buffs.contains_key(LieBingZuanTrait::SPEED_KEY));
        let stats = state.sides[0].current_pet().effective_stats(&|_| 0.0);
        assert_eq!(stats.speed, 175, "基础 100 + 75 固定值");
        // 换低耗敌方（4 点）→ 清标记
        state.sides[1].current_idx = 0; // 单宠，模拟对手换成低成本需要重建；直接改能耗验证清路径
        state.sides[1].current_pet_mut().spec.skills[0].energy_cost = 1;
        state.sides[1].current_pet_mut().spec.skills[1].energy_cost = 1;
        state.sides[1].current_pet_mut().spec.skills[2].energy_cost = 1;
        state.sides[1].current_pet_mut().spec.skills[3].energy_cost = 1;
        LieBingZuanTrait::refresh_speed_flag_state(&mut state, 0);
        assert!(!state.sides[0].current_pet().trait_buffs.contains_key(LieBingZuanTrait::SPEED_KEY));
        let stats = state.sides[0].current_pet().effective_stats(&|_| 0.0);
        assert_eq!(stats.speed, 100);
    }

    #[test]
    fn refresh_noop_for_non_holder() {
        let mut state = make_state(&[2, 3, 2, 3], &[4, 4, 4, 4]);
        // 方 1 无该特性 → 刷新不改方 1
        LieBingZuanTrait::refresh_speed_flag_state(&mut state, 1);
        assert!(!state.sides[1].current_pet().trait_buffs.contains_key(LieBingZuanTrait::SPEED_KEY));
    }

    fn skill_stub() -> BattleSkillSpec {
        BattleSkillSpec {
            id: "s".to_string(),
            name: "技0".to_string(),
            power: 40,
            r#type: "ice".to_string(),
            category: "magical".to_string(),
            energy_cost: 2,
            ..Default::default()
        }
    }
}
