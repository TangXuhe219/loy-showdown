//! 身份锚点（勿以拼音文件名猜特性名）：官方名「护犊」。
//! 来源：S5 爆料图鉴·蛋包蛋家族（鸡麻麻），2026-10-27 用户核对定稿
//! （`docs/data/S5赛季图鉴_技能特性_解析草稿_20261027.md` §5）。
//! 官方文本：「队伍中存在被萌化的精灵时，自己获得双防+50%。」
//!
//! 实现（ADR-202 B1）：条件查询型（对齐「保守派/壮胆」模式）——
//! [Trait::get_conditional_stat_bonus_with_state] 实时判定己方队伍（含场下）
//! 是否存在 `moe_stacks > 0` 的精灵，命中则 `defense` 双防通道 +0.5。
//! 用户备注「大概是入场时触发」：按官方文本字面实现为持续条件式
//! （萌化消失即失去加成）；若实装证实为入场一次性 buff，收敛时改
//! `on_switch_in` 一次性施加（DBT-ENGINE-028 之外的低风险分歧）。
use crate::abilities::r#trait::Trait;
use crate::abilities::rule_capability::RuleCapability;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

pub struct HuDuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub HuDuTrait);

impl HuDuTrait {
    /// 双防加成（+50%）。
    pub const BONUS: f64 = 0.50;
}

impl HuDuTrait {
    /// 己方队伍（含场下）是否存在被萌化的精灵。
    fn team_has_moe(state: &BattleState, side_idx: usize) -> bool {
        state
            .sides
            .get(side_idx)
            .map(|side| side.pets.iter().any(|p| p.moe_stacks > 0))
            .unwrap_or(false)
    }
}

impl Trait for HuDuTrait {
    crate::balance::bind_handler!();
    /// 双防加成通道（`defense` 双防）：队伍存在萌化精灵时 +50%。
    fn get_conditional_stat_bonus_with_state(
        &self,
        state: &BattleState,
        side_idx: usize,
        _pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        if stat != "defense" {
            return 0.0;
        }
        if Self::team_has_moe(state, side_idx) {
            self.bound_rules().param_f64(154, Self::BONUS)
        } else {
            0.0
        }
    }

    fn get_passive_bonus_label(
        &self,
        state: &BattleState,
        side_idx: usize,
        _pet: &PetBattleState,
    ) -> Option<String> {
        if Self::team_has_moe(state, side_idx) {
            Some(format!("双防+{}%（队伍存在萌化）", ((self.bound_rules().param_f64(154, Self::BONUS)) * 100.0).round() as i64))
        } else {
            None
        }
    }

    /// ADR-368 批 1.3：把「队伍存在萌化 → 双防 +50%」导出为分析层可消费的规则能力。
    /// `resource=team_moe` 是布尔条件（不是层数），`channels=["defense"]` 为本引擎的
    /// **双防通道**（effective_stats 同时乘到物防/魔防）。
    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        vec![RuleCapability::StatScaling {
            resource: "team_moe".to_string(),
            per_stack: self.bound_rules().param_f64(154, Self::BONUS),
            channels: vec!["defense".to_string()],
            at_start: "needs_setup".to_string(),
        }]
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BattleSide;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};

    fn make_pet(name: &str) -> PetBattleState {
        let spec = BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: vec!["normal".to_string()],
            level: 60,
            stats: PetStatsSpec {
                hp: 100,
                attack: 100,
                magic_attack: 100,
                defense: 100,
                magic_defense: 100,
                speed: 100,
            },
            ..Default::default()
        };
        PetBattleState::new(spec, 0, 100, 10, 10)
    }

    fn make_state_with_bench(bench_moe: i32) -> BattleState {
        let mut bench = make_pet("场下萌化精灵");
        bench.moe_stacks = bench_moe;
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![make_pet("鸡麻麻"), bench],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![make_pet("靶子")],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
            ],
            turn: 1,
            ..Default::default()
        }
    }

    #[test]
    fn defense_bonus_when_any_ally_moe() {
        let state = make_state_with_bench(1);
        let pet = state.sides[0].current_pet();
        assert_eq!(
            HuDuTrait.get_conditional_stat_bonus_with_state(&state, 0, pet, "defense"),
            0.5,
            "场下队友萌化也应满足「队伍中存在」"
        );
        // 仅双防通道：单防/双攻不受影响。
        assert_eq!(HuDuTrait.get_conditional_stat_bonus_with_state(&state, 0, pet, "magicDefense"), 0.0);
        assert_eq!(HuDuTrait.get_conditional_stat_bonus_with_state(&state, 0, pet, "attack"), 0.0);
    }

    #[test]
    fn no_bonus_without_moe() {
        let state = make_state_with_bench(0);
        let pet = state.sides[0].current_pet();
        assert_eq!(HuDuTrait.get_conditional_stat_bonus_with_state(&state, 0, pet, "defense"), 0.0);
        assert!(HuDuTrait.get_passive_bonus_label(&state, 0, pet).is_none());
    }

    #[test]
    fn current_pet_moe_also_counts() {
        let mut state = make_state_with_bench(0);
        state.sides[0].current_pet_mut().moe_stacks = 2;
        let pet = state.sides[0].current_pet().clone();
        assert_eq!(
            HuDuTrait.get_conditional_stat_bonus_with_state(&state, 0, &pet, "defense"),
            0.5
        );
    }

    #[test]
    fn rule_capability_exports_team_moe_defense_bonus() {
        let caps = HuDuTrait.rule_capabilities();
        assert!(matches!(
            caps.first(),
            Some(RuleCapability::StatScaling {
                resource,
                channels,
                at_start,
                ..
            }) if resource == "team_moe"
                && channels == &vec!["defense".to_string()]
                && at_start == "needs_setup"
        ));
    }
}
