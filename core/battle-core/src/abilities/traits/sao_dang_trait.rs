use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;
use crate::models::battle_state::BattleState;
use crate::models::pet_battle_state::PetBattleState;

/// 扫荡 — 敌方每使用 1 次「聚能」技能或更换精灵，自己入场时获得
/// 魔攻 +20% / 魔防 +10% × 计数（官方文本）。
///
/// 计数在**场下**监听敌方事件（`on_opponent_*_from_bench`），按 pet_idx
/// 写入该精灵自己的 trait_buffs；入场后由条件属性通道读取。
pub struct SaoDangTrait { bound: Option<std::sync::Arc<crate::balance::BattleRules>> }
crate::balance::bound_handler!(pub SaoDangTrait);

impl SaoDangTrait {
    pub const KEY: &'static str = "扫荡";
    pub const MAGIC_ATTACK_PER_STACK: f64 = 0.2;
    pub const MAGIC_DEFENSE_PER_STACK: f64 = 0.1;
    const CHARGE_SKILL: &'static str = "聚能";

    fn bump(ctx: &mut dyn EffectContext, side_idx: usize, pet_idx: usize) {
        let current = ctx.get_trait_buff_stacks_by_pet_idx(side_idx, pet_idx, Self::KEY);
        ctx.set_trait_buff_by_pet_idx(side_idx, pet_idx, Self::KEY, current + ctx.battle_rules().param_i32(666, 1));
    }
}

impl Trait for SaoDangTrait {
    crate::balance::bind_handler!();
    fn on_opponent_skill_used_from_bench(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        my_pet_idx: usize,
        _opponent_side_idx: usize,
        skill: &BattleSkillSpec,
    ) {
        if skill.name == Self::CHARGE_SKILL {
            Self::bump(ctx, my_side_idx, my_pet_idx);
        }
    }

    fn on_opponent_switch_in_from_bench(
        &self,
        ctx: &mut dyn EffectContext,
        my_side_idx: usize,
        my_pet_idx: usize,
        _opponent_side_idx: usize,
    ) {
        Self::bump(ctx, my_side_idx, my_pet_idx);
    }

    fn get_conditional_stat_bonus_with_state(
        &self,
        _state: &BattleState,
        _side_idx: usize,
        pet: &PetBattleState,
        stat: &str,
    ) -> f64 {
        let count = pet.trait_buffs.get(Self::KEY).copied().unwrap_or(0).max(0);
        match stat {
            "magicAttack" => self.bound_rules().param_f64(206, Self::MAGIC_ATTACK_PER_STACK) * count as f64,
            "magicDefense" => self.bound_rules().param_f64(207, Self::MAGIC_DEFENSE_PER_STACK) * count as f64,
            _ => 0.0,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    fn charge_skill() -> BattleSkillSpec {
        BattleSkillSpec {
            name: "聚能".to_string(),
            category: "status".to_string(),
            ..Default::default()
        }
    }

    #[test]
    fn counts_enemy_charge_and_switch() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            SaoDangTrait.on_opponent_skill_used_from_bench(&mut ctx, 0, 0, 1, &charge_skill());
            SaoDangTrait.on_opponent_switch_in_from_bench(&mut ctx, 0, 0, 1);
        }
        assert_eq!(
            state.sides[0]
                .current_pet()
                .trait_buffs
                .get(SaoDangTrait::KEY)
                .copied(),
            Some(2)
        );
        let pet = state.sides[0].current_pet().clone();
        assert!((SaoDangTrait.get_conditional_stat_bonus_with_state(
            &state, 0, &pet, "magicAttack"
        ) - 0.4)
            .abs()
            < 1e-9);
        assert!((SaoDangTrait.get_conditional_stat_bonus_with_state(
            &state, 0, &pet, "magicDefense"
        ) - 0.2)
            .abs()
            < 1e-9);
    }

    #[test]
    fn ignores_non_charge_skill() {
        let mut state = create_test_battle_state();
        let skill = BattleSkillSpec {
            name: "撞击".to_string(),
            ..Default::default()
        };
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            SaoDangTrait.on_opponent_skill_used_from_bench(&mut ctx, 0, 0, 1, &skill);
        }
        assert!(state.sides[0]
            .current_pet()
            .trait_buffs
            .get(SaoDangTrait::KEY)
            .is_none());
    }
}
