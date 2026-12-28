use crate::abilities::r#trait::Trait;
use crate::abilities::rule_capability::RuleCapability;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 悼亡 — 双方队伍中每有 1 只力竭精灵，自己双攻 +30%（条件型被动）。
///
/// 对齐 Flutter `131_daowang_trait.dart`：效果由
/// [`Trait::get_conditional_stat_bonus_with_state`] 实时查询（无触发逻辑、
/// 不依赖 traitBuffs）。仅 `attack` 通道返回加成（to_pet_stats 中 attack 通道
/// 同时应用到物攻与魔攻）；统计**双方**阵亡精灵（与"悲悯"的核心区别）。
pub struct DaoWangTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub DaoWangTrait);

impl DaoWangTrait {
    /// 每只力竭精灵提供的双攻加成倍率（0.3 = +30%）。
    pub const PER_FAINTED_BONUS_RATE: f64 = 0.3;
}

impl Trait for DaoWangTrait {
    crate::balance::bind_handler!();
    fn rule_capabilities(&self) -> Vec<RuleCapability> {
        vec![RuleCapability::StatScaling {
            resource: "any_fainted".to_string(),
            per_stack: self.bound_rules().param_f64(138, Self::PER_FAINTED_BONUS_RATE),
            channels: vec!["attack".to_string()],
            at_start: "late_game".to_string(),
        }]
    }

    fn get_conditional_stat_bonus_with_state(
        &self,
        state: &BattleState,
        _side_idx: usize,
        _pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        if stat != "attack" {
            return 0.0;
        }
        let fainted_count = state
            .sides
            .iter()
            .map(|side| side.pets.iter().filter(|p| p.fainted).count())
            .sum::<usize>();
        self.bound_rules().param_f64(138, Self::PER_FAINTED_BONUS_RATE) * fainted_count as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BattleSide;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};

    /// 构造双方各 `per_side` 只精灵的战场，`fainted_in` 指定每侧阵亡数。
    fn make_state(per_side: usize, fainted_in: [usize; 2]) -> BattleState {
        let make_spec = |id: &str| BattlePetSpec {
            id: id.to_string(),
            name: format!("精灵{id}"),
            types: vec!["normal".to_string()],
            level: 60,
            trait_name: None,
            skills: vec![],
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
        let mut sides = Vec::with_capacity(2);
        for side_idx in 0..2 {
            let pets: Vec<PetBattleState> = (0..per_side)
                .map(|i| PetBattleState {
                    spec: make_spec(&format!("pet_{side_idx}_{i}")),
                    instance_id: (side_idx * 10 + i) as i32,
                    max_hp: 100,
                    current_hp: 100,
                    energy: 10,
                    energy_cap: 10,
                    ..Default::default()
                })
                .collect();
            sides.push(BattleSide {
                pets,
                current_idx: 0,
                lives: 4,
                ..Default::default()
            });
        }
        let mut state = BattleState {
            sides,
            turn: 1,
            ..Default::default()
        };
        for (side_idx, n) in fainted_in.iter().enumerate() {
            for pet in state.sides[side_idx].pets.iter_mut().take(*n) {
                pet.fainted = true;
            }
        }
        state
    }

    #[test]
    fn bonus_counts_both_sides_fainted() {
        let state = make_state(3, [1, 2]);
        let pet = state.sides[0].current_pet();
        // 双方共 3 只阵亡 → +90%
        let bonus = DaoWangTrait.get_conditional_stat_bonus_with_state(
            &state, 0, pet, "attack",
        );
        assert!((bonus - 0.9).abs() < 1e-9, "实际 {bonus}");
    }

    #[test]
    fn other_stat_channels_untouched() {
        let state = make_state(3, [1, 1]);
        let pet = state.sides[0].current_pet();
        for stat in ["defense", "speed", "magic_attack"] {
            let bonus = DaoWangTrait.get_conditional_stat_bonus_with_state(
                &state, 0, pet, stat,
            );
            assert_eq!(bonus, 0.0, "{stat} 通道不应受影响");
        }
    }
}
