use crate::abilities::r#trait::Trait;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::{BattleState, Weather};
use crate::models::status_effect::StatusType;

/// 冰雪魂魄 — 天气为暴风雪（雪天）时，冰系技能威力 +100%。
///
/// 官方文本（`assets/seed_data/pets.json` 冰雪魂魄 trait 300004）：
/// 「天气为暴风雪时，冰系技能威力+100%。」旧实现按 Flutter 参考端误写为
/// 「敌方每层冻结 +10%」，导致 144236 T6 雪天雪原狩猎 90 vs 观测 181
/// （正好差 ×2）。走 [`Trait::get_power_percent_delta`] 通道。
pub struct BingXueHunPoTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub BingXueHunPoTrait);

/// 雪天冰系技能威力加成（1.0 = +100%）。
pub const SNOW_ICE_POWER_BONUS: f64 = 1.0;

impl Trait for BingXueHunPoTrait {
    crate::balance::bind_handler!();
    fn get_power_percent_delta(
        &self,
        state: &BattleState,
        side_idx: usize,
        skill: &BattleSkillSpec,
    ) -> f64 {
        if state.weather == Weather::Snow && skill.r#type == "ice" {
            let rules = self.bound_rules();
            if rules.param_i32(923, 0) == 0 {
                rules.param_f64(267, SNOW_ICE_POWER_BONUS)
            } else {
                let stacks: f64 = state.sides[1 - side_idx].pets.iter()
                    .filter(|pet| !pet.fainted)
                    .map(|pet| f64::from(pet.status_stacks(StatusType::Freeze)))
                    .sum();
                rules.param_f64(277, 0.0) * stacks
            }
        } else {
            0.0
        }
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
    fn snow_doubles_ice_power_regardless_of_freeze_stacks() {
        let state = make_state(Weather::Snow, 0, [2, 3, 4], Some(2));
        let delta = BingXueHunPoTrait.get_power_percent_delta(
            &state, 0, &ice_skill(),
        );
        assert!((delta - 1.0).abs() < 1e-9, "雪天冰系 +100%，实际 {delta}");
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
    fn versioned_snow_counts_only_live_opponents_in_legacy_mode() {
        let mut effect = BingXueHunPoTrait;
        let (mut ints, mut rates) = crate::parameters::tests::inputs();
        ints[923].1 = 1;
        rates[277].1 = 0.125;
        let p = crate::parameters::Parameters::load(crate::parameters::SCHEMA, &ints, &rates).unwrap();
        let rules = crate::balance::sample("old", 3, "", 0.0, 0).with_parameters(p).unwrap();
        effect.bind_parameters(&std::sync::Arc::new(rules));
        let state = make_state(Weather::Snow, 9, [2, 3, 4], Some(2));
        assert_eq!(effect.get_power_percent_delta(&state, 0, &ice_skill()), 0.625);
    }

}
