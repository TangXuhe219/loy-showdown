use crate::abilities::r#trait::{EntryType, Trait};
use crate::engine::effect_context::EffectContext;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 猫精灵的礼物 — 己方精灵每完整使用 1 次「选择」技能（「明」「暗」各 1 次），
/// 自己入场时获得物攻 +40%（官方文本）。
pub struct MaoJingLingDeLiWuTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub MaoJingLingDeLiWuTrait);

impl MaoJingLingDeLiWuTrait {
    pub const KEY: &'static str = "猫精灵的礼物";
    pub const ATTACK_BONUS_PER_USE: f64 = 0.4;
}

impl Trait for MaoJingLingDeLiWuTrait {
    crate::balance::bind_handler!();
    fn on_switch_in(
        &self,
        ctx: &mut dyn EffectContext,
        side_idx: usize,
        _pet_idx: usize,
        _entry_type: EntryType,
    ) {
        let count = ctx.count_complete_choice_uses(side_idx);
        ctx.add_trait_buff(side_idx, Self::KEY, count);
        if count > 0 {
            ctx.add_log(format!(
                "    [猫精灵的礼物] 己方完整使用选择技能 {} 次 → 物攻 +{}%",
                count,
                (ctx.battle_rules().param_f64(159, Self::ATTACK_BONUS_PER_USE) * count as f64 * 100.0) as i32
            ));
        }
    }

    fn get_conditional_stat_bonus_with_state(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        if stat != "physicalAttack" {
            return 0.0;
        }
        let count = pet.trait_buffs.get(Self::KEY).copied().unwrap_or(0);
        self.bound_rules().param_f64(159, Self::ATTACK_BONUS_PER_USE) * count.max(0) as f64
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::models::skill_choice::SkillChoice;
    use crate::test_helpers::test_helpers::create_test_battle_state;
    use std::collections::HashMap;

    #[test]
    fn locks_attack_bonus_from_complete_choice_uses() {
        let mut state = create_test_battle_state();
        let mut history = HashMap::new();
        history.insert(SkillChoice::Light, 2);
        history.insert(SkillChoice::Dark, 1);
        state.sides[0]
            .current_pet_mut()
            .skill_choice_history
            .insert("skill_1".to_string(), history);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            MaoJingLingDeLiWuTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        assert_eq!(
            state.sides[0]
                .current_pet()
                .trait_buffs
                .get(MaoJingLingDeLiWuTrait::KEY)
                .copied(),
            Some(1)
        );
        let pet = state.sides[0].current_pet().clone();
        let bonus = MaoJingLingDeLiWuTrait.get_conditional_stat_bonus_with_state(
            &state,
            0,
            &pet,
            "physicalAttack",
        );
        assert!((bonus - 0.4).abs() < 1e-9);
    }

    #[test]
    fn no_complete_pair_no_bonus() {
        let mut state = create_test_battle_state();
        let mut history = HashMap::new();
        history.insert(SkillChoice::Light, 2);
        state.sides[0]
            .current_pet_mut()
            .skill_choice_history
            .insert("skill_1".to_string(), history);
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            MaoJingLingDeLiWuTrait.on_switch_in(&mut ctx, 0, 0, EntryType::Active);
        }
        let pet = state.sides[0].current_pet().clone();
        assert_eq!(
            MaoJingLingDeLiWuTrait.get_conditional_stat_bonus_with_state(
                &state,
                0,
                &pet,
                "physicalAttack"
            ),
            0.0
        );
    }
}
