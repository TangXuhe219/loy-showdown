use crate::abilities::r#trait::Trait;
use crate::models::battle_state::BattleState;
use crate::models::buff::BuffPolarity;
use crate::models::pet_battle_state::PetBattleState;

/// 守护之心 — 双方场上每有 1 种不同的增益，自己获得物防 +20%（官方文本）。
pub struct ShouHuZhiXinTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub ShouHuZhiXinTrait);

impl ShouHuZhiXinTrait {
    pub const DEFENSE_BONUS_PER_BUFF_TYPE: f64 = 0.2;
}

impl Trait for ShouHuZhiXinTrait {
    crate::balance::bind_handler!();
    fn get_conditional_stat_bonus_with_state(
        &self,
        state: &BattleState,
        _side_idx: usize,
        _pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        if stat != "physicalDefense" {
            return 0.0;
        }
        let mut labels: Vec<String> = Vec::new();
        for side in 0..2 {
            let pet = state.sides[side].current_pet();
            for (key, entry) in pet.buffs.iter() {
                if !matches!(
                    entry.polarity,
                    BuffPolarity::Positive | BuffPolarity::Permanent
                ) || entry.stacks <= 0
                {
                    continue;
                }
                let label = match key {
                    crate::models::buff::BuffKey::Typed { buff_type, .. } => {
                        format!("{:?}", buff_type)
                    }
                    other => format!("{:?}", other),
                };
                if !labels.contains(&label) {
                    labels.push(label);
                }
            }
            for key in pet.permanent_buffs.keys() {
                let label = match key {
                    crate::models::buff::BuffKey::Typed { buff_type, .. } => {
                        format!("{:?}", buff_type)
                    }
                    other => format!("{:?}", other),
                };
                if !labels.contains(&label) {
                    labels.push(label);
                }
            }
        }
        self.bound_rules().param_f64(215, Self::DEFENSE_BONUS_PER_BUFF_TYPE) * labels.len() as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::{EffectContext, EngineContext};
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn counts_distinct_positive_buff_types_both_sides() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ctx.apply_buff(0, "attack", 1);
            ctx.apply_buff(1, "defense", 1);
        }
        let pet = state.sides[0].current_pet().clone();
        let bonus = ShouHuZhiXinTrait.get_conditional_stat_bonus_with_state(
            &state,
            0,
            &pet,
            "physicalDefense",
        );
        assert!((bonus - 0.4).abs() < 1e-9, "2 种增益 × 20% = +40%");
    }

    #[test]
    fn other_stat_no_bonus() {
        let state = create_test_battle_state();
        let pet = state.sides[0].current_pet().clone();
        assert_eq!(
            ShouHuZhiXinTrait.get_conditional_stat_bonus_with_state(
                &state,
                0,
                &pet,
                "physicalAttack"
            ),
            0.0
        );
    }
}
