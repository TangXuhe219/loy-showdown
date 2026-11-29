use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::{BattleState, Weather};
use crate::models::status_effect::StatusType;

/// 冰雪魂魄 — 天气为暴风雪（雪天）时，敌方队伍中的精灵每有 1 层冻结，
/// 冰系技能威力 +10%。
///
/// 对齐 Flutter `new_version_traits.dart` 的 `BingXueHunPoTrait`：
/// 走 [`Trait::get_power_percent_delta`] 通道（与蓄势/风起印记同通道累加）；
/// 统计敌方队伍中所有存活精灵的冻结层数总和（阵亡精灵不计）。
pub struct BingXueHunPoTrait;

/// 每层冻结提供的威力百分比加成（0.10 = +10%）。
pub const PER_FREEZE_STACK_RATE: f64 = 0.10;

impl Trait for BingXueHunPoTrait {
    fn get_power_percent_delta(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        if state.weather != Weather::Snow {
            return 0.0;
        }
        if skill.r#type != "ice" {
            return 0.0;
        }
        let opponent_idx = 1 - side_idx;
        let total_freeze_stacks: i32 = state.sides[opponent_idx]
            .pets
            .iter()
            .filter(|pet| !pet.fainted)
            .map(|pet| pet.status_stacks(StatusType::Freeze))
            .sum();
        PER_FREEZE_STACK_RATE * total_freeze_stacks as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::BattleSide;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::pet_battle_state::PetBattleState;
    use crate::models::status_effect::StatusEffect;

    /// 构造战场：双方各 3 只；`own_freeze`＝己方1号位冻结层数，
    /// `opp_freezes`＝敌方三只各自的冻结层数，`opp_fainted_idx`＝指定敌方阵亡位。
    fn make_state(
        weather: Weather,
        own_freeze: i32,
        opp_freezes: [i32; 3],
        opp_fainted_idx: Option<usize>,
    ) -> BattleState {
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
        let make_pet = |side_idx: usize, i: usize| PetBattleState {
            spec: make_spec(&format!("pet_{side_idx}_{i}")),
            instance_id: (side_idx * 10 + i) as i32,
            max_hp: 100,
            current_hp: 100,
            energy: 10,
            energy_cap: 10,
            ..Default::default()
        };
        let mut my_pets: Vec<PetBattleState> =
            (0..3).map(|i| make_pet(0, i)).collect();
        if own_freeze > 0 {
            my_pets[0].status_effects.push(StatusEffect {
                r#type: StatusType::Freeze,
                stacks: own_freeze,
                parasited_by: None,
            });
        }
        let mut opp_pets: Vec<PetBattleState> =
            (0..3).map(|i| make_pet(1, i)).collect();
        for (i, stacks) in opp_freezes.iter().enumerate() {
            if *stacks > 0 {
                opp_pets[i].status_effects.push(StatusEffect {
                    r#type: StatusType::Freeze,
                    stacks: *stacks,
                    parasited_by: None,
                });
            }
        }
        if let Some(idx) = opp_fainted_idx {
            opp_pets[idx].fainted = true;
        }
        BattleState {
            sides: vec![
                BattleSide { pets: my_pets, current_idx: 0, lives: 4, ..Default::default() },
                BattleSide { pets: opp_pets, current_idx: 0, lives: 4, ..Default::default() },
            ],
            turn: 1,
            weather,
            ..Default::default()
        }
    }

    fn ice_skill() -> BattleSkillSpec {
        BattleSkillSpec {
            name: "冰击".to_string(),
            r#type: "ice".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn bonus_scales_with_opponent_freeze_stacks_in_snow() {
        // 敌方 2+3 层、第 3 只阵亡带 4 层（不计）→ 5 层 × 10% = +50%
        let state = make_state(Weather::Snow, 0, [2, 3, 4], Some(2));
        let delta = BingXueHunPoTrait.get_power_percent_delta(
            &state, 0, &ice_skill(),
        );
        assert!((delta - 0.5).abs() < 1e-9, "实际 {delta}");
    }

    #[test]
    fn non_snow_weather_or_non_ice_skill_noop() {
        let state = make_state(Weather::None, 0, [3, 3, 0], None);
        assert_eq!(
            BingXueHunPoTrait.get_power_percent_delta(&state, 0, &ice_skill()),
            0.0,
            "非雪天不生效"
        );
        let mut fire = ice_skill();
        fire.r#type = "fire".to_string();
        let snowy = make_state(Weather::Snow, 0, [3, 3, 0], None);
        assert_eq!(
            BingXueHunPoTrait.get_power_percent_delta(&snowy, 0, &fire),
            0.0,
            "非冰系技能不生效"
        );
    }

    #[test]
    fn own_freeze_stacks_not_counted() {
        // 己方有冻结层数、敌方无 → 0
        let state = make_state(Weather::Snow, 5, [0, 0, 0], None);
        let delta = BingXueHunPoTrait.get_power_percent_delta(
            &state, 0, &ice_skill(),
        );
        assert_eq!(delta, 0.0, "己方冻结层数不应计入");
    }
}
