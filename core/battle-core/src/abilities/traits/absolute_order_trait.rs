use crate::abilities::ability_hooks::DamageSource;
use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;

/// 绝对秩序 — 受到非敌方系别的技能攻击时伤害-50%。
///
/// 纯查询型特性，不依赖 traitBuffs。仅主技能通道生效。
/// "敌方系别"指攻击方精灵自身的系别（[BattlePetSpec.types]）。
pub struct AbsoluteOrderTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub AbsoluteOrderTrait);

impl AbsoluteOrderTrait {
    /// 独立减伤倍率：0.5（-50%）。
        const DAMAGE_REDUCE_MODIFIER: f64 = 0.5;
}

impl Trait for AbsoluteOrderTrait {
    crate::balance::bind_handler!();
    fn get_incoming_damage_modifier(
        &self,
        state: &BattleState,
        defender_idx: usize,
        attack_type: &str,
        source: DamageSource,
        _effective_cost: i32,
    ) -> f64 {
        // (trait condition)
        if source != DamageSource::MainSkill {
            return 1.0;
        }

        // 查询攻击方精灵自身的系别集合
        let attacker_idx = state.opponent_index(defender_idx);
        let attacker = state.sides[attacker_idx].current_pet();

        // 攻击技能的系别属于攻击方自身系别 → 不触发减伤
        if attacker.spec.types.contains(&attack_type.to_string()) {
            return 1.0;
        }

        // 非本系攻击 → -50% 减伤
        self.bound_rules().param_f64(125, Self::DAMAGE_REDUCE_MODIFIER)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::battle_pet_spec::{BattlePetSpec, PetStatsSpec};
    use crate::models::pet_battle_state::PetBattleState;
    use crate::BattleSide;

    /// 攻击方 = 水系/翼系；防守方 = 秩序鱿墨（幽冥/可爱）。
    fn make_state() -> BattleState {
        let spec = |name: &str, types: Vec<&str>, trait_name: Option<&str>| BattlePetSpec {
            id: name.to_string(),
            name: name.to_string(),
            types: types.into_iter().map(str::to_string).collect(),
            level: 60,
            trait_name: trait_name.map(str::to_string),
            stats: PetStatsSpec::default(),
            ..Default::default()
        };
        BattleState {
            sides: vec![
                BattleSide {
                    pets: vec![PetBattleState::new(
                        spec("攻击方", vec!["water", "flying"], None),
                        0,
                        100,
                        10,
                        10,
                    )],
                    current_idx: 0,
                    lives: 4,
                    ..Default::default()
                },
                BattleSide {
                    pets: vec![PetBattleState::new(
                        spec("秩序鱿墨", vec!["ghost", "cute"], Some("绝对秩序")),
                        1,
                        100,
                        10,
                        10,
                    )],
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
    fn stab_attack_is_not_reduced() {
        let state = make_state();
        assert_eq!(
            AbsoluteOrderTrait.get_incoming_damage_modifier(
                &state,
                1,
                "water",
                DamageSource::MainSkill,
                3
            ),
            1.0,
            "攻击方水系 × 水系技能 = 本系，不触发减伤"
        );
    }

    #[test]
    fn off_type_attack_is_halved() {
        let state = make_state();
        assert_eq!(
            AbsoluteOrderTrait.get_incoming_damage_modifier(
                &state,
                1,
                "fire",
                DamageSource::MainSkill,
                3
            ),
            0.5,
            "非本系（火）攻击 → -50%"
        );
    }

    #[test]
    fn non_main_skill_source_is_not_reduced() {
        let state = make_state();
        assert_eq!(
            AbsoluteOrderTrait.get_incoming_damage_modifier(
                &state,
                1,
                "fire",
                DamageSource::CounterAttack,
                0
            ),
            1.0,
            "仅主技能通道生效"
        );
    }
}
