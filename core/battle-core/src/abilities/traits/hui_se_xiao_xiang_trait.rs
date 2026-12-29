use crate::abilities::r#trait::Trait;
use crate::engine::effect_context::EffectContext;
use crate::models::battle_skill_spec::BattleSkillSpec;

/// 灰色肖像 — 攻击会使敌方已有的减益层数 +3（官方文本）。
pub struct HuiSeXiaoXiangTrait;

impl HuiSeXiaoXiangTrait {
    pub const AMPLIFY_AMOUNT: i32 = 3;
}

impl Trait for HuiSeXiaoXiangTrait {
    fn on_after_skill_damage(
        &self,
        ctx: &mut dyn EffectContext,
        _attacker_idx: usize,
        defender_idx: usize,
        _skill: &BattleSkillSpec,
        _type_modifier: f64,
        _effective_cost: i32,
        defender_defeated: bool,
        _actual_damage: i32,
    ) {
        if defender_defeated {
            return;
        }
        let count = ctx.amplify_negative_buffs(defender_idx, ctx.battle_rules().param_i32(531, Self::AMPLIFY_AMOUNT));
        if count > 0 {
            ctx.add_log(format!(
                "    [灰色肖像] 敌方 {} 条减益各 +{} 层",
                count,
                ctx.battle_rules().param_i32(531, Self::AMPLIFY_AMOUNT)
            ));
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engine::effect_context::EngineContext;
    use crate::test_helpers::test_helpers::create_test_battle_state;

    #[test]
    fn amplifies_existing_negative_buffs() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new_status(&mut state, 0);
            ctx.apply_buff(1, "attack", -1);
        }
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            HuiSeXiaoXiangTrait.on_after_skill_damage(
                &mut ctx,
                0,
                1,
                &BattleSkillSpec::default(),
                1.0,
                2,
                false,
                10,
            );
        }
        let stacks: i32 = state.sides[1]
            .current_pet()
            .buffs
            .values()
            .map(|e| e.stacks)
            .sum();
        assert_eq!(stacks, -4, "-1 层 → -4 层");
    }

    #[test]
    fn no_negative_buff_noop() {
        let mut state = create_test_battle_state();
        {
            let mut ctx = EngineContext::new(&mut state, 0, 1);
            HuiSeXiaoXiangTrait.on_after_skill_damage(
                &mut ctx,
                0,
                1,
                &BattleSkillSpec::default(),
                1.0,
                2,
                false,
                10,
            );
        }
        assert!(state.sides[1].current_pet().buffs.is_empty());
    }
}
